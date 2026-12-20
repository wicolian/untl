//! Workspace members and roles. A workspace is the account that created it
//! (its `owners.id`); every Studio record is keyed by that id. Other accounts
//! join by a one-time invite link and act on the workspace with a role:
//! owner, builder or viewer. End users of published apps never join: they use
//! links, assigned access or own-domain sign-in, and never reach Studio.
//!
//! Two parts, used everywhere:
//! - `access` resolves the session to (user, workspace, role). `api::owner`
//!   returns its workspace, so every route reads the shared workspace data.
//! - `permitted` is the one route policy. `api::guard` calls it for every
//!   request from a member session. Owners pass; other roles are denied for
//!   any route the policy does not map.
//!
//! Matrix: docs/roles.md. Demo workspaces stay single-owner: the member
//! routes refuse there. Hosted workspaces (one database per account) share
//! through the operator: it routes a member's session to the shared database
//! and passes the member's verified email as a `HostedMember` request
//! extension, which an HTTP client can never set. The member then exists in
//! the shared database as a guest user (`guests` table) with a session row,
//! so `access` and `permitted` enforce the role exactly as on self-host.
use crate::{
    api::{Error, Outcome},
    db::Database,
    model::token,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

type Reply = Outcome<Json<Value>>;

/// How long an invite link works.
pub const INVITE_MS: i64 = 7 * 24 * 3600 * 1000;
const MAX_MEMBERS: i64 = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Owner,
    Builder,
    Viewer,
}
impl Role {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "owner" => Some(Self::Owner),
            "builder" => Some(Self::Builder),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Builder => "builder",
            Self::Viewer => "viewer",
        }
    }
}

/// The member's email, verified by the hosted operator: the session's own
/// account scope is `account:<hash(email)>`. Only `hosted::invoke` inserts
/// it, as a request extension, so no HTTP client can claim it.
#[derive(Clone, Debug)]
pub struct HostedMember(pub String);

#[derive(Clone, Copy, Debug)]
pub struct Access {
    pub user: i64,
    pub workspace: i64,
    pub role: Role,
    /// Signed in by SSO: the session reaches only the workspace whose
    /// identity provider issued it, never the account's other workspaces.
    pub pinned: bool,
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS members(
            workspace INTEGER NOT NULL REFERENCES owners(id),
            user INTEGER NOT NULL REFERENCES owners(id),
            role TEXT NOT NULL CHECK(role IN ('owner','builder','viewer')),
            added INTEGER NOT NULL, PRIMARY KEY(workspace,user));
        CREATE INDEX IF NOT EXISTS member_of ON members(user);
        CREATE TABLE IF NOT EXISTS invites(
            digest BLOB PRIMARY KEY,
            workspace INTEGER NOT NULL REFERENCES owners(id),
            email TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner','builder','viewer')),
            created INTEGER NOT NULL, expires INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS invites_by_workspace ON invites(workspace);
        CREATE TABLE IF NOT EXISTS guests(user INTEGER PRIMARY KEY REFERENCES owners(id));
        CREATE TABLE IF NOT EXISTS audit(
            id INTEGER PRIMARY KEY, workspace INTEGER NOT NULL, at INTEGER NOT NULL,
            actor TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS audit_by_time ON audit(workspace, at);",
    )?;
    let has_workspace = conn
        .prepare("PRAGMA table_info(sessions)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "workspace");
    if !has_workspace {
        conn.execute("ALTER TABLE sessions ADD COLUMN workspace INTEGER", [])?;
    }
    crate::sso::init(conn)
}

fn digest(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn session_digest(h: &HeaderMap) -> Option<Vec<u8>> {
    h.get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|s| s.trim().strip_prefix("untl_session="))
        .map(digest)
}

/// The session's user, the workspace it acts on, and the role there. A
/// session with no chosen workspace, or whose membership was removed, acts
/// on the user's own workspace as its owner. Membership is read on every
/// request, so a removed member loses the shared workspace at once.
pub fn access(db: &Connection, h: &HeaderMap) -> Outcome<Access> {
    let key = session_digest(h).ok_or_else(Error::signed_out)?;
    let (user, chosen, pinned): (i64, Option<i64>, Option<i64>) = db
        .query_row(
            "SELECT owner, workspace, sso FROM sessions WHERE digest=?1",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(Error::signed_out)?;
    let Some(pinned) = pinned else {
        return resolve(db, user, chosen);
    };
    // An SSO session acts on its workspace only. Without that membership it
    // is signed out; it never falls back to the account's own workspace.
    let a = resolve(db, user, Some(pinned))?;
    if a.workspace != pinned {
        return Err(Error::signed_out());
    }
    Ok(Access { pinned: true, ..a })
}

/// True when this request's session was issued by SSO.
fn pinned_session(db: &Connection, session: &[u8]) -> Outcome<bool> {
    Ok(db
        .query_row("SELECT sso IS NOT NULL FROM sessions WHERE digest=?1", [session], |r| r.get(0))
        .optional()?
        .unwrap_or(false))
}

fn is_guest(db: &Connection, user: i64) -> Outcome<bool> {
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM guests WHERE user=?1)", [user], |r| r.get(0))?)
}

fn resolve(db: &Connection, user: i64, chosen: Option<i64>) -> Outcome<Access> {
    // A hosted guest exists in a shared database only to act on it. Without
    // a membership it has no workspace of its own: signed out, never owner.
    let own = || -> Outcome<Access> {
        if is_guest(db, user)? {
            return Err(Error::signed_out());
        }
        Ok(Access { user, workspace: user, role: Role::Owner, pinned: false })
    };
    let Some(workspace) = chosen.filter(|w| *w != user) else {
        return own();
    };
    let role: Option<String> = db
        .query_row(
            "SELECT role FROM members WHERE workspace=?1 AND user=?2",
            params![workspace, user],
            |r| r.get(0),
        )
        .optional()?;
    match role.as_deref().and_then(Role::parse) {
        Some(role) => Ok(Access { user, workspace, role, pinned: false }),
        None => own(),
    }
}

/// The role `user` holds in `workspace`, independent of the workspace the
/// session is currently acting on. The creator is always an owner; anyone
/// else must have a membership row. No row means no access.
pub fn role_of(db: &Connection, workspace: i64, user: i64) -> Outcome<Option<Role>> {
    if user == workspace {
        return Ok(Some(Role::Owner));
    }
    let role: Option<String> = db
        .query_row(
            "SELECT role FROM members WHERE workspace=?1 AND user=?2",
            params![workspace, user],
            |r| r.get(0),
        )
        .optional()?;
    Ok(role.as_deref().and_then(Role::parse))
}

/// True when `token` is an open invite for exactly this email. Sign-up uses it
/// so an invited person can make an account on a server whose sign-up is
/// closed. The email alone is never enough: whoever signs up must hold the
/// invite link.
pub fn invited(db: &Connection, token: Option<&str>, email: &str, time: i64) -> Outcome<bool> {
    let Some(token) = token else {
        return Ok(false);
    };
    match open_invite(db, token, time) {
        Ok((_, invited, _)) => Ok(invited == email),
        Err(_) => Ok(false),
    }
}

/// Demo guests are short-lived, so demo workspaces stay single-owner.
/// Hosted workspaces share through the operator (see the module comment).
fn available(db: &Connection, workspace: i64) -> Outcome<()> {
    let demo: bool = db.query_row(
        "SELECT email LIKE '%@demo.invalid' FROM owners WHERE id=?1",
        [workspace],
        |r| r.get(0),
    )?;
    if demo {
        return Err(Error::new(
            StatusCode::NOT_FOUND,
            "Demo workspaces have one owner.",
            Some("MEMBERS_UNAVAILABLE"),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------- policy

/// Routes every role may call. They are either outside a Studio workspace
/// (sign-in, invites, switching workspace) or use their own token, not the
/// session (guest links, shared apps, own-domain sites, webhooks, agents).
const ANY_ROLE: &[&str] = &[
    "/api/login",
    "/api/logout",
    "/api/signup",
    "/api/health",
    "/api/invites/",
    "/api/workspaces",
    "/api/workspaces/switch",
    "/api/workspaces/attach",
    "/api/sso/start",
    "/api/sso/callback",
    "/api/guest/",
    "/api/share/",
    "/api/site/",
    "/api/record/",
    "/api/record-own/",
    "/api/record-offer/",
    "/api/limited/",
    "/api/participate/",
    "/api/assist/",
    "/api/steps/",
    "/api/voice/",
    "/api/webhooks/",
    "/api/github/hook",
    "/api/slack",
    "/api/products/sync",
    "/api/agent/apps",
    "/api/agent/apps/",
    "/api/agent/drafts/",
    "/api/agent/projects/",
    "/api/agent/work",
    "/api/agent/work/submit",
];

/// Reads that stay with owners even though they are GET: they change state
/// or show access tokens.
const READ_OWNER_ONLY: &[&str] = &[
    "/api/connections/github/callback",
    "/api/connections/github/dev-link",
    "/api/agent",
    "/api/sso",
];

/// What a builder may change: apps, results, lists and the map. Anything not
/// listed here is owner-only (members, billing, domains, shared-object
/// grants, access tokens, retention, Slack pairing, app delete).
const BUILDER_WRITES: &[&str] = &[
    "/api/assist/preview",
    "/api/steps/preview",
    // Every connected-source route: connect, pull, schema (POST
    // /api/connected/{source}/schema) and the database sources in warehouses.
    "/api/connected",
    "/api/apps",
    "/api/builds",
    "/api/agui",
    // Plan mode and the intent step run before a build, so a builder who can
    // build can plan too.
    "/api/builder/plan",
    "/api/builder/intent",
    "/api/runs",
    "/api/sources",
    "/api/edges",
    "/api/datasets/",
    "/api/projects",
    "/api/templates/",
    "/api/skills/",
    "/api/connect",
    "/api/connections",
    "/api/generate",
    "/api/guide",
    "/api/plan",
    "/api/plans/",
    "/api/search",
    "/api/checks",
    "/api/hands/preview/",
    "/api/job",
    "/api/standins",
    "/api/commitments",
    "/api/evidence",
    "/api/voice",
    "/api/recall",
    "/api/agent-jobs",
    "/api/agent-drafts/",
    "/api/referral/start",
    "/api/import",
    "/api/market/save",
    "/api/market/open",
    "/api/map/rename",
    "/api/map/layout",
    "/api/map/link/preview",
    "/api/oauth/check",
    "/api/oauth/google/start",
    "/api/oauth/google/disconnect",
    "/api/workspace/job",
];

/// Session routes under the token prefixes `/api/assist/` and `/api/steps/`.
const SESSION_PREVIEWS: &[&str] = &["/api/assist/preview", "/api/steps/preview"];

/// Owner-only paths inside builder areas.
fn builder_denied(path: &str) -> bool {
    let app = path.strip_prefix("/api/apps/").unwrap_or("");
    app.ends_with("/domain")
        || app.ends_with("/delete")
        || app.ends_with("/rows")
        // The embed key signs end users into the app: creating, rotating,
        // repointing or revoking it stays with owners.
        || app.contains("/embed-auth")
        // Sites allowed to frame the app decide who can embed it.
        || app.ends_with("/embed-origins")
        || path.starts_with("/api/connections/github/install")
        || path.starts_with("/api/connections/github/disconnect")
}

/// `prefix` matches the path itself, or a sub-path when the prefix ends in
/// `/`, or the path followed by `/...`.
fn matches(prefix: &str, path: &str) -> bool {
    if prefix.ends_with('/') {
        return path.starts_with(prefix);
    }
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// `entry` matches the path exactly, or any sub-path when it ends in `/`.
fn exact(entry: &str, path: &str) -> bool {
    if entry.ends_with('/') {
        path.starts_with(entry)
    } else {
        path == entry
    }
}

/// The one route policy. Owners may call everything. Viewers read. Builders
/// read and change the mapped builder areas. Unmapped routes are denied.
pub fn permitted(role: Role, method: &Method, path: &str) -> bool {
    if role == Role::Owner || !path.starts_with("/api/") {
        return true;
    }
    if path == "/api/agent/revoke" {
        return false;
    }
    // Leaving: the handler lets a member remove only themself.
    if path == "/api/members/remove" {
        return method == Method::POST;
    }
    // These two sit under token-route prefixes but run on the session and
    // make paid model calls, so they follow the builder rule.
    let session_preview = SESSION_PREVIEWS.contains(&path);
    if !session_preview && ANY_ROLE.iter().any(|p| exact(p, path)) {
        return true;
    }
    let read = method == Method::GET || method == Method::HEAD;
    if read {
        return !READ_OWNER_ONLY.iter().any(|p| exact(p, path)) && !path.starts_with("/api/billing");
    }
    if role == Role::Viewer {
        // Search reads closed results and recall reads the workspace's lists; neither changes anything.
        return method == Method::POST && (path == "/api/search" || path == "/api/recall");
    }
    method == Method::POST
        && BUILDER_WRITES.iter().any(|p| matches(p, path))
        && !builder_denied(path)
}

/// Called by `api::guard` for every API request that carries a session.
pub async fn check(db: &Database, h: &HeaderMap, method: &Method, path: &str) -> Option<Error> {
    if !path.starts_with("/api/") || session_digest(h).is_none() {
        return None;
    }
    let headers = h.clone();
    let access = db
        .transact(move |db, _| Ok(access(db, &headers).ok()))
        .await
        .ok()
        .flatten()?;
    (!permitted(access.role, method, path)).then(|| {
        Error::new(
            StatusCode::FORBIDDEN,
            "Your role in this workspace cannot do this. Ask a workspace owner.",
            Some("ROLE_FORBIDDEN"),
        )
    })
}

// ---------------------------------------------------------------- routes

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/members", get(list))
        .route("/api/members/invite", post(invite))
        .route("/api/members/invites/revoke", post(revoke_invite))
        .route("/api/members/role", post(set_role))
        .route("/api/members/remove", post(remove))
        .route("/api/invites/{token}", get(show_invite))
        .route("/api/invites/{token}/accept", post(accept))
        .route("/api/workspaces", get(workspaces))
        .route("/api/workspaces/switch", post(switch))
        .route("/api/workspaces/attach", post(attach))
        .route("/api/members/audit", post(audit_export))
}

/// Owner-only routes check the role here too, so the rule holds even if the
/// route policy changes.
pub(crate) fn require_owner(a: &Access) -> Outcome<()> {
    if a.role != Role::Owner {
        return Err(Error::new(
            StatusCode::FORBIDDEN,
            "Your role in this workspace cannot do this. Ask a workspace owner.",
            Some("ROLE_FORBIDDEN"),
        ));
    }
    Ok(())
}

fn email_address(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    let (user, domain) = email.split_once('@')?;
    (email.len() <= 254
        && !user.is_empty()
        && domain.contains('.')
        && !domain.contains('@')
        && !email.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then_some(email)
}

fn member_view(db: &Connection, a: &Access) -> Outcome<Value> {
    let (name, email): (String, String) = db.query_row(
        "SELECT name,email FROM owners WHERE id=?1",
        [a.workspace],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut people = vec![json!({"user":a.workspace,"name":name,"email":email,"role":"owner","creator":true})];
    let mut q = db.prepare(
        "SELECT o.id,o.name,o.email,m.role FROM members m JOIN owners o ON o.id=m.user
         WHERE m.workspace=?1 ORDER BY m.added,o.id",
    )?;
    let rows = q.query_map([a.workspace], |r| {
        Ok(json!({"user":r.get::<_, i64>(0)?,"name":r.get::<_, String>(1)?,
            "email":r.get::<_, String>(2)?,"role":r.get::<_, String>(3)?,"creator":false}))
    })?;
    for row in rows {
        people.push(row?);
    }
    let mut invites = Vec::new();
    if a.role == Role::Owner {
        let mut q = db.prepare(
            "SELECT email,role,expires FROM invites WHERE workspace=?1 AND used=0 ORDER BY created",
        )?;
        let rows = q.query_map([a.workspace], |r| {
            Ok(json!({"email":r.get::<_, String>(0)?,"role":r.get::<_, String>(1)?,
                "expires":r.get::<_, i64>(2)?}))
        })?;
        for row in rows {
            invites.push(row?);
        }
    }
    Ok(json!({"workspace":{"id":a.workspace,"name":name},"you":a.user,
        "role":a.role.name(),"members":people,"invites":invites}))
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |db, _| member_view(db, &access(db, &h)?).map(Json))
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invite {
    email: String,
    role: String,
}
async fn invite(State(db): State<Database>, h: HeaderMap, Json(input): Json<Invite>) -> Reply {
    let email = email_address(&input.email).ok_or_else(|| Error::bad("Enter a valid email address."))?;
    let role = Role::parse(&input.role).ok_or_else(|| Error::bad("Pick owner, builder or viewer."))?;
    let key = token();
    let stored = digest(&key);
    db.transact(move |db, time| {
        let a = access(db, &h)?;
        require_owner(&a)?;
        available(db, a.workspace)?;
        let already: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM owners WHERE id=?1 AND email=?2)
                OR EXISTS(SELECT 1 FROM members m JOIN owners o ON o.id=m.user
                          WHERE m.workspace=?1 AND o.email=?2)",
            params![a.workspace, email],
            |r| r.get(0),
        )?;
        if already {
            return Err(Error::conflict("This person is already in the workspace."));
        }
        let count: i64 = db.query_row(
            "SELECT (SELECT COUNT(*) FROM members WHERE workspace=?1)
                  + (SELECT COUNT(*) FROM invites WHERE workspace=?1 AND used=0 AND expires>?2)",
            params![a.workspace, time],
            |r| r.get(0),
        )?;
        if count >= MAX_MEMBERS {
            return Err(Error::limit("A workspace has at most 50 members and invites.", "MEMBERS_LIMIT"));
        }
        // A new invite replaces any older open invite for the same email.
        db.execute(
            "DELETE FROM invites WHERE workspace=?1 AND email=?2 AND used=0",
            params![a.workspace, email],
        )?;
        let expires = time + INVITE_MS;
        db.execute(
            "INSERT INTO invites(digest,workspace,email,role,created,expires) VALUES(?1,?2,?3,?4,?5,?6)",
            params![stored, a.workspace, email, role.name(), time, expires],
        )?;
        record(db, a.workspace, time, &actor(db, a.user)?, "member.invited", &format!("{email} as {}", role.name()))?;
        // The name the invite email uses: the workspace brand, else its name.
        let name: String = db.query_row("SELECT name FROM owners WHERE id=?1", [a.workspace], |r| r.get(0))?;
        let brand = crate::brand::load(db, a.workspace)?
            .and_then(|b| b["name"].as_str().filter(|n| !n.is_empty()).map(str::to_owned));
        // The link is shown once to the owner, who sends it to the person.
        Ok(Json(json!({"email":email,"role":role.name(),"expires":expires,
            "token":key,"link":format!("/invite/{key}"),"workspace":name,"brand":brand})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Email {
    email: String,
}
async fn revoke_invite(State(db): State<Database>, h: HeaderMap, Json(input): Json<Email>) -> Reply {
    let email = input.email.trim().to_lowercase();
    db.transact(move |db, time| {
        let a = access(db, &h)?;
        require_owner(&a)?;
        let gone = db.execute(
            "DELETE FROM invites WHERE workspace=?1 AND email=?2 AND used=0",
            params![a.workspace, email],
        )?;
        if gone > 0 {
            record(db, a.workspace, time, &actor(db, a.user)?, "invite.revoked", &email)?;
        }
        member_view(db, &a).map(Json)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetRole {
    user: i64,
    role: String,
}
async fn set_role(State(db): State<Database>, h: HeaderMap, Json(input): Json<SetRole>) -> Reply {
    let role = Role::parse(&input.role).ok_or_else(|| Error::bad("Pick owner, builder or viewer."))?;
    db.transact(move |db, time| {
        let a = access(db, &h)?;
        require_owner(&a)?;
        if input.user == a.workspace {
            return Err(Error::conflict("The person who created the workspace stays an owner."));
        }
        let changed = db.execute(
            "UPDATE members SET role=?1 WHERE workspace=?2 AND user=?3",
            params![role.name(), a.workspace, input.user],
        )?;
        if changed == 0 {
            return Err(Error::not_found());
        }
        record(db, a.workspace, time, &actor(db, a.user)?, "member.role",
            &format!("{} is now {}", actor(db, input.user)?, role.name()))?;
        member_view(db, &a).map(Json)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remove {
    user: i64,
}
async fn remove(State(db): State<Database>, h: HeaderMap, Json(input): Json<Remove>) -> Reply {
    db.transact(move |db, time| {
        let a = access(db, &h)?;
        // A member may leave on their own; only owners remove others.
        if input.user != a.user {
            require_owner(&a)?;
        }
        if input.user == a.workspace {
            return Err(Error::new(
                StatusCode::CONFLICT,
                "A workspace keeps at least one owner. The person who created it cannot be removed.",
                Some("LAST_OWNER"),
            ));
        }
        let removed = db.execute(
            "DELETE FROM members WHERE workspace=?1 AND user=?2",
            params![a.workspace, input.user],
        )?;
        if removed == 0 {
            return Err(Error::not_found());
        }
        db.execute(
            "UPDATE sessions SET workspace=NULL WHERE owner=?1 AND workspace=?2",
            params![input.user, a.workspace],
        )?;
        // A hosted guest has nothing else in this database: end its sessions
        // here, so access ends on the next request even before the operator
        // drops its session mapping.
        if is_guest(db, input.user)? {
            db.execute("DELETE FROM sessions WHERE owner=?1", [input.user])?;
        }
        let who = actor(db, input.user)?;
        if input.user == a.user {
            record(db, a.workspace, time, &who, "member.left", &who)?;
        } else {
            record(db, a.workspace, time, &actor(db, a.user)?, "member.removed", &who)?;
        }
        if input.user == a.user {
            return Ok(Json(json!({"left":true})));
        }
        member_view(db, &a).map(Json)
    })
    .await
}

fn open_invite(db: &Connection, key: &str, time: i64) -> Outcome<(i64, String, Role)> {
    let row: Option<(i64, String, String, i64, i64)> = db
        .query_row(
            "SELECT workspace,email,role,expires,used FROM invites WHERE digest=?1",
            [digest(key)],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((workspace, email, role, expires, used)) = row else {
        return Err(Error::gone());
    };
    if used != 0 || expires <= time {
        return Err(Error::gone());
    }
    Ok((workspace, email, Role::parse(&role).ok_or_else(Error::internal)?))
}

async fn show_invite(State(db): State<Database>, Path(key): Path<String>) -> Reply {
    db.transact(move |db, time| {
        let (workspace, email, role) = open_invite(db, &key, time)?;
        let name: String =
            db.query_row("SELECT name FROM owners WHERE id=?1", [workspace], |r| r.get(0))?;
        Ok(Json(json!({"workspace":name,"email":email,"role":role.name()})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AcceptInput {
    /// Display name for a hosted member, who has no account row in the
    /// shared database yet. Ignored when the account already exists.
    #[serde(default)]
    name: Option<String>,
}

/// The guest user for a hosted member in this shared database, made on
/// first join. Its password hash is not a valid hash, so it can never sign
/// in with a password; it acts only through operator-mapped sessions.
fn guest_user(db: &Connection, email: &str, name: Option<&str>) -> Outcome<i64> {
    let existing: Option<i64> = db
        .query_row("SELECT id FROM owners WHERE email=?1", [email], |r| r.get(0))
        .optional()?;
    if let Some(id) = existing {
        if !is_guest(db, id)? {
            return Err(Error::conflict("This is your own workspace."));
        }
        return Ok(id);
    }
    let fallback = email.split('@').next().unwrap_or("Member");
    let name: String = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(fallback)
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    db.execute("INSERT INTO owners(name,email,hash) VALUES(?1,?2,'!guest')", params![name, email])?;
    let id = db.last_insert_rowid();
    db.execute("INSERT INTO guests(user) VALUES(?1)", [id])?;
    Ok(id)
}

async fn accept(
    State(db): State<Database>,
    h: HeaderMap,
    member: Option<Extension<HostedMember>>,
    Path(key): Path<String>,
    Json(input): Json<AcceptInput>,
) -> Reply {
    db.transact(move |db, time| {
        let session = session_digest(&h).ok_or_else(Error::signed_out)?;
        if pinned_session(db, &session)? {
            return Err(Error::forbidden(
                "You signed in with single sign-on for one workspace. Sign in with your email to join another.",
            ));
        }
        let existing: Option<i64> = db
            .query_row("SELECT owner FROM sessions WHERE digest=?1", [&session], |r| r.get(0))
            .optional()?;
        let (workspace, email, role) = open_invite(db, &key, time)?;
        available(db, workspace)?;
        // Hosted: the operator verified the session's own account is the
        // invited email and passed it here; the person has no row yet.
        let hosted = existing.is_none();
        let user = match (existing, member.as_ref()) {
            (Some(user), _) => user,
            (None, Some(Extension(HostedMember(verified)))) => {
                if *verified != email {
                    return Err(Error::forbidden(
                        "This invite is for another email. Sign in with the invited email.",
                    ));
                }
                guest_user(db, &email, input.name.as_deref())?
            }
            (None, None) => return Err(Error::signed_out()),
        };
        let signed_in: String =
            db.query_row("SELECT email FROM owners WHERE id=?1", [user], |r| r.get(0))?;
        if signed_in != email {
            return Err(Error::forbidden(
                "This invite is for another email. Sign in with the invited email.",
            ));
        }
        if user == workspace {
            return Err(Error::conflict("This is your own workspace."));
        }
        db.execute("UPDATE invites SET used=1 WHERE digest=?1", [digest(&key)])?;
        db.execute(
            "INSERT INTO members(workspace,user,role,added) VALUES(?1,?2,?3,?4)
             ON CONFLICT(workspace,user) DO UPDATE SET role=excluded.role",
            params![workspace, user, role.name(), time],
        )?;
        if hosted {
            db.execute(
                "INSERT INTO sessions(digest,owner,expires,workspace) VALUES(?1,?2,?3,?4)",
                params![session, user, time + crate::api::SESSION_MS, workspace],
            )?;
        } else {
            db.execute(
                "UPDATE sessions SET workspace=?1 WHERE digest=?2",
                params![workspace, session],
            )?;
        }
        record(db, workspace, time, &email, "member.joined", &format!("{email} as {}", role.name()))?;
        let a = resolve(db, user, Some(workspace))?;
        member_view(db, &a).map(Json)
    })
    .await
}

fn workspace_list(db: &Connection, a: &Access) -> Outcome<Value> {
    let mut out = Vec::new();
    if a.pinned {
        let name: String = db.query_row("SELECT name FROM owners WHERE id=?1", [a.workspace], |r| r.get(0))?;
        let role = a.role.name();
        out.push(json!({"id":a.workspace,"name":name,"role":role,"active":true}));
        return Ok(json!({"workspaces":out}));
    }
    // A hosted guest has no workspace of its own in this database.
    if !is_guest(db, a.user)? {
        let own: String = db.query_row("SELECT name FROM owners WHERE id=?1", [a.user], |r| r.get(0))?;
        out.push(json!({"id":a.user,"name":own,"role":"owner","active":a.workspace==a.user}));
    }
    let mut q = db.prepare(
        "SELECT m.workspace,o.name,m.role FROM members m JOIN owners o ON o.id=m.workspace
         WHERE m.user=?1 ORDER BY m.added",
    )?;
    let rows = q.query_map([a.user], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
    })?;
    for row in rows {
        let (id, name, role) = row?;
        out.push(json!({"id":id,"name":name,"role":role,"active":a.workspace==id}));
    }
    Ok(json!({"workspaces":out}))
}

async fn workspaces(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |db, _| workspace_list(db, &access(db, &h)?).map(Json))
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Switch {
    workspace: i64,
}
async fn switch(State(db): State<Database>, h: HeaderMap, Json(input): Json<Switch>) -> Reply {
    db.transact(move |db, _| {
        let session = session_digest(&h).ok_or_else(Error::signed_out)?;
        let a = access(db, &h)?;
        if a.pinned && input.workspace != a.workspace {
            return Err(Error::not_found());
        }
        let chosen = if input.workspace == a.user {
            None
        } else {
            let member: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM members WHERE workspace=?1 AND user=?2)",
                params![input.workspace, a.user],
                |r| r.get(0),
            )?;
            if !member {
                return Err(Error::not_found());
            }
            Some(input.workspace)
        };
        db.execute(
            "UPDATE sessions SET workspace=?1 WHERE digest=?2",
            params![chosen, session],
        )?;
        let a = resolve(db, a.user, chosen)?;
        workspace_list(db, &a).map(Json)
    })
    .await
}

/// Hosted only: the operator maps a member's session to this shared database
/// (switching to the workspace, or signing in to it) and asks for a session
/// row for it. The member must already be a member here.
async fn attach(
    State(db): State<Database>,
    h: HeaderMap,
    member: Option<Extension<HostedMember>>,
    Json(_): Json<AcceptInput>,
) -> Reply {
    let Some(Extension(HostedMember(email))) = member else {
        return Err(Error::not_found());
    };
    db.transact(move |db, time| {
        let session = session_digest(&h).ok_or_else(Error::signed_out)?;
        let found: Option<(i64, i64)> = db
            .query_row(
                "SELECT m.user,m.workspace FROM members m JOIN owners o ON o.id=m.user
                 JOIN guests g ON g.user=o.id WHERE o.email=?1 ORDER BY m.added DESC LIMIT 1",
                [&email],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (user, workspace) = found.ok_or_else(Error::not_found)?;
        db.execute(
            "INSERT INTO sessions(digest,owner,expires,workspace) VALUES(?1,?2,?3,?4)
             ON CONFLICT(digest) DO UPDATE SET owner=excluded.owner, workspace=excluded.workspace",
            params![session, user, time + crate::api::SESSION_MS, workspace],
        )?;
        record(db, workspace, time, &email, "signin", "Opened the shared workspace")?;
        member_view(db, &resolve(db, user, Some(workspace))?).map(Json)
    })
    .await
}

/// After a hosted members change: every guest with its current role, and the
/// guests that no longer belong, so the operator can update or drop their
/// session mappings at once.
pub fn hosted_roster(db: &Connection) -> Outcome<Value> {
    let mut q = db.prepare(
        "SELECT o.email, m.role FROM guests g JOIN owners o ON o.id=g.user
         LEFT JOIN members m ON m.user=g.user ORDER BY o.id",
    )?;
    let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?;
    let (mut members, mut revoked) = (Vec::new(), Vec::new());
    for row in rows {
        match row? {
            (email, Some(role)) => members.push(json!({"email":email,"role":role})),
            (email, None) => revoked.push(Value::String(email)),
        }
    }
    Ok(json!({"members":members,"revoked":revoked}))
}

/// The workspace state as the signed-in person sees it: their own name and
/// email (not the workspace owner's), their role, and the workspace name.
pub(crate) fn personal(db: &Connection, user: i64, workspace: i64, mut state: Value) -> Outcome<Value> {
    let a = resolve(db, user, Some(workspace))?;
    let (name, email): (String, String) =
        db.query_row("SELECT name,email FROM owners WHERE id=?1", [a.user], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let space: String = db.query_row("SELECT name FROM owners WHERE id=?1", [a.workspace], |r| r.get(0))?;
    state["user"] = json!({"name":name,"email":email});
    state["role"] = json!(a.role.name());
    state["workspace"] = json!({"id":a.workspace,"name":space,"shared":a.workspace != a.user});
    Ok(state)
}

// ---------------------------------------------------------------- audit

/// How a person shows in the audit: their email.
pub(crate) fn actor(db: &Connection, user: i64) -> Outcome<String> {
    Ok(db
        .query_row("SELECT email FROM owners WHERE id=?1", [user], |r| r.get(0))
        .optional()?
        .unwrap_or_else(|| format!("user {user}")))
}

/// One audit line: member changes, sign-ins and access changes. Kept for a
/// year; the owner downloads a date range as CSV or JSON.
pub(crate) fn record(db: &Connection, workspace: i64, at: i64, actor: &str, kind: &str, detail: &str) -> Outcome<()> {
    db.execute(
        "INSERT INTO audit(workspace,at,actor,kind,detail) VALUES(?1,?2,?3,?4,?5)",
        params![workspace, at, actor, kind, detail],
    )?;
    db.execute(
        "DELETE FROM audit WHERE workspace=?1 AND at<?2",
        params![workspace, at - 366 * 24 * 3600 * 1000],
    )?;
    Ok(())
}

/// A sign-in by password or SSO, written to the workspace it opens.
pub(crate) fn record_signin(db: &Connection, user: i64, workspace: i64, at: i64, how: &str) -> Outcome<()> {
    let who = actor(db, user)?;
    record(db, workspace, at, &who, "signin", how)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Range {
    from: i64,
    to: i64,
}

fn csv_cell(raw: &str) -> String {
    // A leading formula sign would run in a spreadsheet: prefix it.
    let safe = if raw.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{raw}") } else { raw.to_owned() };
    format!("\"{}\"", safe.replace('"', "\"\""))
}

async fn audit_export(State(db): State<Database>, h: HeaderMap, Json(range): Json<Range>) -> Reply {
    if range.to < range.from || range.to - range.from > 400 * 24 * 3600 * 1000 {
        return Err(Error::bad("Pick a date range of up to 400 days."));
    }
    db.transact(move |db, _| {
        let a = access(db, &h)?;
        require_owner(&a)?;
        let mut q = db.prepare(
            "SELECT at,actor,kind,detail FROM audit WHERE workspace=?1 AND at>=?2 AND at<=?3 ORDER BY at,id LIMIT 50000",
        )?;
        let rows = q.query_map(params![a.workspace, range.from, range.to], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        })?;
        let mut events = Vec::new();
        let mut csv = String::from("time,actor,event,detail\n");
        for row in rows {
            let (at, who, kind, detail) = row?;
            let when = chrono::DateTime::from_timestamp_millis(at)
                .map(|t| t.format("%Y-%m-%dT%H:%M:%SZ").to_string())
                .unwrap_or_default();
            csv.push_str(&format!("{},{},{},{}\n", csv_cell(&when), csv_cell(&who), csv_cell(&kind), csv_cell(&detail)));
            events.push(json!({"at":at,"time":when,"actor":who,"event":kind,"detail":detail}));
        }
        Ok(Json(json!({"from":range.from,"to":range.to,"events":events,"csv":csv})))
    })
    .await
}
