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
//! Matrix: docs/roles.md. Hosted workspaces (one database per account) and
//! demo workspaces stay single-owner: the member routes refuse there.
use crate::{
    api::{Error, Outcome},
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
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

#[derive(Clone, Copy, Debug)]
pub struct Access {
    pub user: i64,
    pub workspace: i64,
    pub role: Role,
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
        CREATE INDEX IF NOT EXISTS invites_by_workspace ON invites(workspace);",
    )?;
    let has_workspace = conn
        .prepare("PRAGMA table_info(sessions)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "workspace");
    if !has_workspace {
        conn.execute("ALTER TABLE sessions ADD COLUMN workspace INTEGER", [])?;
    }
    Ok(())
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
    let (user, chosen): (i64, Option<i64>) = db
        .query_row(
            "SELECT owner, workspace FROM sessions WHERE digest=?1",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(Error::signed_out)?;
    resolve(db, user, chosen)
}

fn resolve(db: &Connection, user: i64, chosen: Option<i64>) -> Outcome<Access> {
    let own = Access { user, workspace: user, role: Role::Owner };
    let Some(workspace) = chosen.filter(|w| *w != user) else {
        return Ok(own);
    };
    let role: Option<String> = db
        .query_row(
            "SELECT role FROM members WHERE workspace=?1 AND user=?2",
            params![workspace, user],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match role.as_deref().and_then(Role::parse) {
        Some(role) => Access { user, workspace, role },
        None => own,
    })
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

/// Team workspaces need one shared database. Hosted accounts each have their
/// own database, and demo guests are short-lived, so both stay single-owner.
fn available(db: &Connection, workspace: i64) -> Outcome<()> {
    if std::env::var("UNTL_WORKSPACE_SCOPE").is_ok() {
        return Err(Error::new(
            StatusCode::NOT_FOUND,
            "Team members are not available on hosted workspaces yet.",
            Some("MEMBERS_UNAVAILABLE"),
        ));
    }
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
    "/api/oauth/",
    "/api/workspace",
];

/// Session routes under the token prefixes `/api/assist/` and `/api/steps/`.
const SESSION_PREVIEWS: &[&str] = &["/api/assist/preview", "/api/steps/preview"];

/// Owner-only paths inside builder areas.
fn builder_denied(path: &str) -> bool {
    let app = path.strip_prefix("/api/apps/").unwrap_or("");
    app.ends_with("/domain")
        || app.ends_with("/delete")
        || app.ends_with("/rows")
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
}

/// Owner-only routes check the role here too, so the rule holds even if the
/// route policy changes.
fn require_owner(a: &Access) -> Outcome<()> {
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
        // The link is shown once to the owner, who sends it to the person.
        Ok(Json(json!({"email":email,"role":role.name(),"expires":expires,
            "token":key,"link":format!("/invite/{key}")})))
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
    db.transact(move |db, _| {
        let a = access(db, &h)?;
        require_owner(&a)?;
        db.execute(
            "DELETE FROM invites WHERE workspace=?1 AND email=?2 AND used=0",
            params![a.workspace, email],
        )?;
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
    db.transact(move |db, _| {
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
    db.transact(move |db, _| {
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
struct Empty {}
async fn accept(
    State(db): State<Database>,
    h: HeaderMap,
    Path(key): Path<String>,
    Json(_): Json<Empty>,
) -> Reply {
    db.transact(move |db, time| {
        let session = session_digest(&h).ok_or_else(Error::signed_out)?;
        let user: i64 = db
            .query_row("SELECT owner FROM sessions WHERE digest=?1", [&session], |r| r.get(0))
            .optional()?
            .ok_or_else(Error::signed_out)?;
        let (workspace, email, role) = open_invite(db, &key, time)?;
        available(db, workspace)?;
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
        db.execute(
            "UPDATE sessions SET workspace=?1 WHERE digest=?2",
            params![workspace, session],
        )?;
        let a = resolve(db, user, Some(workspace))?;
        member_view(db, &a).map(Json)
    })
    .await
}

fn workspace_list(db: &Connection, a: &Access) -> Outcome<Value> {
    let mut out = Vec::new();
    let own: String = db.query_row("SELECT name FROM owners WHERE id=?1", [a.user], |r| r.get(0))?;
    out.push(json!({"id":a.user,"name":own,"role":"owner","active":a.workspace==a.user}));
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
