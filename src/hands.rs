//! Hands for live apps: the workspace's GitHub link, each app's private
//! binding (which repository, which Slack channel), company notes, feeds that
//! fill records, read tools before a step, and write actions.
//! Secrets never leave this server: no token is stored, sent to a page,
//! written to a record or given to the model.
use crate::{
    api::{Error, Outcome, owner},
    connectors::{self, CError, Conns},
    db::Database,
    github::{self, Access, GhError},
    steps::{self, Step},
    tools::{self, Action, Feed, Source},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

pub const DRAFT: &str = "draft";
pub const MAX_NOTES: usize = 20_000;
const MAX_LIST_ROWS: usize = 200;
const STATE_MS: i64 = 15 * 60_000;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS hand_links(
            owner INTEGER PRIMARY KEY, installation INTEGER NOT NULL, login TEXT NOT NULL,
            account TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS hand_states(
            state TEXT PRIMARY KEY, owner INTEGER NOT NULL, until INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS hand_notes(owner INTEGER PRIMARY KEY, notes TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS hand_bindings(
            owner INTEGER NOT NULL, scope TEXT NOT NULL, connections TEXT NOT NULL,
            PRIMARY KEY(owner,scope));
        CREATE TABLE IF NOT EXISTS hand_tools(app TEXT PRIMARY KEY, tools TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS hand_syncs(
            app TEXT NOT NULL, feed TEXT NOT NULL, at INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '',
            PRIMARY KEY(app,feed));
        CREATE TABLE IF NOT EXISTS hand_writes(
            app TEXT NOT NULL, action TEXT NOT NULL, record TEXT NOT NULL, head TEXT NOT NULL,
            status TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
            PRIMARY KEY(app,action,record,head));",
    )?;
    crate::connectors::init(conn)?;
    Ok(())
}

// ---------- stored settings ----------

#[derive(Clone, Default)]
pub struct Binding {
    pub github_mode: String,
    pub repo: String,
    pub slack_channel: String,
    /// Actions the owner lets run by themselves. The app file cannot set this.
    pub auto: Vec<String>,
}

fn parse_binding(value: &Value) -> Outcome<Binding> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the connections as an object."))?;
    let mut binding = Binding::default();
    if obj.keys().any(|k| !matches!(k.as_str(), "github" | "slack" | "auto")) {
        return Err(Error::bad("Connections can name github, slack and auto only."));
    }
    if let Some(auto) = obj.get("auto").filter(|v| !v.is_null()) {
        let list = auto.as_array().filter(|a| a.len() <= tools::MAX_ACTIONS).ok_or_else(|| Error::bad("auto must list at most 4 action names."))?;
        for name in list {
            let name = name.as_str().filter(|n| !n.is_empty() && n.len() <= 24 && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'))
                .ok_or_else(|| Error::bad("auto must list action names."))?;
            binding.auto.push(name.to_string());
        }
    }
    if let Some(gh) = obj.get("github").filter(|v| !v.is_null()) {
        let gh = gh.as_object().ok_or_else(|| Error::bad("github must be an object."))?;
        if gh.keys().any(|k| !matches!(k.as_str(), "mode" | "repo")) {
            return Err(Error::bad("github takes mode and repo."));
        }
        let mode = gh.get("mode").and_then(Value::as_str).unwrap_or("app");
        if !matches!(mode, "app" | "public") {
            return Err(Error::bad("GitHub mode must be app or public."));
        }
        let repo = gh.get("repo").and_then(Value::as_str).unwrap_or("").trim().trim_start_matches("https://github.com/").trim_end_matches('/');
        if !github::valid_repo(repo) {
            return Err(Error::bad("Name the repository as owner/name."));
        }
        binding.github_mode = mode.into();
        binding.repo = repo.into();
    }
    if let Some(slack) = obj.get("slack").filter(|v| !v.is_null()) {
        let channel = slack.get("channel").and_then(Value::as_str).unwrap_or("");
        if channel.len() > 20 || !channel.bytes().all(|b| b.is_ascii_alphanumeric()) || channel.is_empty() {
            return Err(Error::bad("Choose a Slack channel id such as C0123ABCD."));
        }
        binding.slack_channel = channel.into();
    }
    Ok(binding)
}

fn binding_value(b: &Binding) -> Value {
    let mut v = json!({});
    if !b.repo.is_empty() {
        v["github"] = json!({"mode": b.github_mode, "repo": b.repo});
    }
    if !b.slack_channel.is_empty() {
        v["slack"] = json!({"channel": b.slack_channel});
    }
    if !b.auto.is_empty() {
        v["auto"] = json!(b.auto);
    }
    v
}

fn load_binding(conn: &Connection, owner: i64, scope: &str) -> Outcome<Binding> {
    let text: Option<String> = conn
        .query_row(
            "SELECT connections FROM hand_bindings WHERE owner=?1 AND scope=?2",
            params![owner, scope],
            |r| r.get(0),
        )
        .optional()?;
    match text {
        Some(t) => parse_binding(&serde_json::from_str(&t).unwrap_or_else(|_| json!({}))),
        None => Ok(Binding::default()),
    }
}

fn save_binding(conn: &Connection, owner: i64, scope: &str, b: &Binding) -> Outcome<()> {
    conn.execute(
        "INSERT INTO hand_bindings(owner,scope,connections) VALUES(?1,?2,?3)
         ON CONFLICT(owner,scope) DO UPDATE SET connections=excluded.connections",
        params![owner, scope, binding_value(b).to_string()],
    )?;
    Ok(())
}

/// At launch an app takes the draft's binding, so the preview's repository stays.
pub fn launch(conn: &Connection, owner: i64, app: &str, feeds: &Value, actions: &Value) -> Outcome<()> {
    let has = |v: &Value| v.as_array().is_some_and(|a| !a.is_empty());
    let uses = crate::live::app_steps(conn, app)?.iter().any(|s| !s.uses.is_empty());
    if !has(feeds) && !has(actions) && !uses {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO hand_tools(app,tools) VALUES(?1,?2) ON CONFLICT(app) DO UPDATE SET tools=excluded.tools",
        params![app, json!({"feeds": feeds, "actions": actions}).to_string()],
    )?;
    let mut draft = load_binding(conn, owner, DRAFT)?;
    // Auto actions are switched on per launched app by its owner, never carried over.
    draft.auto.clear();
    save_binding(conn, owner, app, &draft)?;
    Ok(())
}

/// A new release of a launched app brings its own feeds and actions. The
/// owner's binding stays as it was.
pub fn retool(conn: &Connection, app: &str, feeds: &Value, actions: &Value, steps: &Value) -> Outcome<()> {
    let has = |v: &Value| v.as_array().is_some_and(|a| !a.is_empty());
    let uses = steps.as_array().is_some_and(|a| a.iter().any(|s| has(&s["use"])));
    if !has(feeds) && !has(actions) && !uses {
        conn.execute("DELETE FROM hand_tools WHERE app=?1", [app])?;
        return Ok(());
    }
    conn.execute(
        "INSERT INTO hand_tools(app,tools) VALUES(?1,?2) ON CONFLICT(app) DO UPDATE SET tools=excluded.tools",
        params![app, json!({"feeds": feeds, "actions": actions}).to_string()],
    )?;
    Ok(())
}

struct AppTools {
    feeds: Vec<Feed>,
    actions: Vec<Action>,
}

fn app_tools(conn: &Connection, app: &str, steps: &[Step]) -> Outcome<AppTools> {
    let text: Option<String> = conn
        .query_row("SELECT tools FROM hand_tools WHERE app=?1", [app], |r| r.get(0))
        .optional()?;
    let v: Value = text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}));
    Ok(AppTools {
        feeds: tools::parse_feeds(v.get("feeds"))?,
        actions: tools::parse_actions(v.get("actions"), steps)?,
    })
}

/// True when the signed-in caller owns this app.
pub fn is_owner(conn: &Connection, app: &str, h: &HeaderMap) -> Outcome<bool> {
    let Ok(user) = owner(conn, h) else { return Ok(false) };
    Ok(app_owner(conn, app)? == Some(user))
}

fn app_owner(conn: &Connection, app: &str) -> Outcome<Option<i64>> {
    Ok(conn
        .query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| r.get(0))
        .optional()?)
}

pub(crate) fn link_of(conn: &Connection, owner: i64) -> Outcome<Option<(i64, String, String)>> {
    Ok(conn
        .query_row(
            "SELECT installation,login,account FROM hand_links WHERE owner=?1",
            [owner],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
}

fn notes_of(conn: &Connection, owner: i64) -> Outcome<String> {
    Ok(conn
        .query_row("SELECT notes FROM hand_notes WHERE owner=?1", [owner], |r| r.get(0))
        .optional()?
        .unwrap_or_default())
}

/// Everything a tool call needs, read in one transaction.
#[derive(Clone)]
pub struct Ctx {
    binding: Binding,
    installation: Option<i64>,
    notes: String,
    lists: HashMap<String, Value>,
    /// The connected GitHub login, for review requests and @-mentions.
    login: String,
    /// The workspace's own connections, decrypted. Never sent to a page.
    conns: Conns,
    /// True when this step runs for a hosted app without the workspace database.
    hosted: bool,
    /// The workspace owner, for the limit on concurrent connector calls.
    owner: i64,
    /// False when a failure lands in a record guests can read: connector
    /// errors are then one plain sentence without detail.
    detail: bool,
}

fn load_ctx(conn: &Connection, owner: i64, scope: &str, lists: &[String]) -> Outcome<Ctx> {
    let mut found = HashMap::new();
    for name in lists {
        let body: Option<String> = conn
            .query_row(
                "SELECT body FROM datasets WHERE owner=?1 AND name=?2",
                params![owner, name],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);
        if let Some(body) = body.and_then(|b| serde_json::from_str::<Value>(&b).ok()) {
            found.insert(name.clone(), body["rows"].clone());
        }
    }
    let link = link_of(conn, owner)?;
    Ok(Ctx {
        binding: load_binding(conn, owner, scope)?,
        installation: link.as_ref().map(|l| l.0),
        notes: notes_of(conn, owner)?,
        lists: found,
        login: link.map(|l| l.1).unwrap_or_default(),
        conns: Conns::load(conn, owner)?,
        hosted: hosted(conn, scope)?,
        owner,
        detail: true,
    })
}

fn list_names(step: &Step) -> Vec<String> {
    step.uses
        .iter()
        .filter(|u| u.tool == "list.rows")
        .filter_map(|u| match u.with.get("list") {
            Some(Source::Literal(l)) => Some(l.clone()),
            _ => None,
        })
        .collect()
}

/// What to click when GitHub is not connected for this repository.
pub const CONNECT_GITHUB: &str = "Connect GitHub to read this repository. Open Connections, click Connect GitHub, \
choose the account that owns the repository, pick it, and click Install.";

/// GitHub answered "not found" for a repository the installation cannot see.
fn explain(ctx: &Ctx, repo: &str, e: GhError) -> String {
    match &e {
        GhError::Refused(m) if ctx.installation.is_some() && m.contains("Check that Untl can see") => format!(
            "The Untl GitHub app cannot see {repo}. Open Connections, click Change, and add {repo} to the app's repositories on GitHub."
        ),
        _ => e.message(),
    }
}

/// GitHub access for this binding, or the plain sentence to show.
async fn github_for(ctx: &Ctx, write: bool) -> Result<(Access, String), String> {
    let repo = ctx.binding.repo.clone();
    if repo.is_empty() {
        return Err("Choose a GitHub repository for this app.".into());
    }
    if ctx.binding.github_mode == "public" {
        if write {
            return Err("Connect GitHub to post on this repository.".into());
        }
        return match github::is_public(&repo).await {
            Ok(true) => Ok((Access::Public, repo)),
            Ok(false) => Err(CONNECT_GITHUB.into()),
            Err(e) => Err(e.message()),
        };
    }
    if let Some(installation) = ctx.installation {
        return github::installation_token(installation)
            .await
            .map(|t| (Access::Token(t), repo))
            .map_err(|e| e.message());
    }
    if let Some(token) = github::dev_token() {
        return Ok((Access::Token(token), repo));
    }
    Err(CONNECT_GITHUB.into())
}

// ---------- connector tools ----------

/// The plain sentence when a connection is missing or out of reach.
fn conn_error(ctx: &Ctx, kind: &str) -> String {
    let name = match kind {
        "postgres" => "Postgres",
        "http" => "the HTTP API",
        _ => "Jira",
    };
    if ctx.hosted {
        format!("This hosted app's steps cannot reach {name}. Connect it and run the app on your own Untl server.")
    } else {
        format!("Connect {name} in Connections to use this tool.")
    }
}

fn conn_err(e: CError) -> GhError {
    match e {
        CError::Refused(m) => GhError::Refused(m),
        CError::Unreachable => GhError::Unknown("The service did not answer. Check whether it ran before trying again.".into()),
    }
}

/// A connector read's failure: the full sentence for the owner, one plain
/// sentence where guests can read it.
fn read_error(ctx: &Ctx, name: &str, e: CError) -> String {
    if ctx.detail {
        e.message()
    } else {
        format!("This step could not read {name}. The app's owner can run the step in the editor to see why.")
    }
}

/// arg1 to arg4 in order, from a step's or action's resolved values.
fn args_of(values: &BTreeMap<String, Value>) -> Vec<Value> {
    ["arg1", "arg2", "arg3", "arg4"].iter().filter_map(|k| values.get(*k).cloned()).collect()
}

// ---------- read tools before a step ----------

fn source_value(source: &Source, fields: &Value, ai: &Value) -> Value {
    match source {
        Source::Field(f) => fields.get(f).cloned().unwrap_or(Value::Null),
        Source::Output(s, o) => ai[s]["output"][o].clone(),
        Source::Literal(l) => json!(l),
    }
}

fn number_of(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))
        .or_else(|| v.as_str()?.trim().trim_start_matches('#').parse().ok())
        .filter(|n| *n > 0)
}

/// Run a step's read tools. Returns the marked untrusted text and the
/// reviewed head commit when a pull request was read.
pub async fn gather(ctx: &Ctx, step: &Step, fields: &Value, ai: &Value) -> Result<(String, Option<String>), String> {
    let mut out = String::new();
    let mut head = None;
    for use_ in &step.uses {
        let arg = |name: &str| use_.with.get(name).map(|s| source_value(s, fields, ai)).unwrap_or(Value::Null);
        match use_.tool.as_str() {
            "github.pull" => {
                let number = number_of(&arg("number")).ok_or("This record has no pull request number.")?;
                let (access, repo) = github_for(ctx, false).await?;
                let pull = github::pull(&access, &repo, number).await.map_err(|e| explain(ctx, &repo, e))?;
                head = Some(pull.head_sha.clone());
                out.push_str(&steps::tool_block(&format!("github.pull {repo}#{number}"), &pull.text));
            }
            "notes.read" => {
                let notes = if ctx.notes.trim().is_empty() { "(No company notes yet.)" } else { &ctx.notes };
                out.push_str(&steps::tool_block("notes.read", notes));
            }
            "list.rows" => {
                let name = arg("list").as_str().unwrap_or("").to_string();
                let rows = ctx.lists.get(&name).and_then(Value::as_array).cloned();
                let text = match rows {
                    Some(rows) => {
                        let mut lines: Vec<String> = rows.iter().take(MAX_LIST_ROWS).map(Value::to_string).collect();
                        if rows.len() > MAX_LIST_ROWS {
                            lines.push(format!("(Cut at {MAX_LIST_ROWS} of {} rows.)", rows.len()));
                        }
                        lines.join("\n")
                    }
                    None => format!("(No list named {name:?} is attached.)"),
                };
                out.push_str(&steps::tool_block(&format!("list.rows {name}"), &text));
            }
            "slack.messages" => {
                out.push_str(&steps::tool_block("slack.messages", "(Slack is not connected for this app.)"));
            }
            "postgres.read" => {
                let pg = ctx.conns.pg.as_ref().ok_or_else(|| conn_error(ctx, "postgres"))?;
                let sql = arg("sql").as_str().unwrap_or("").to_string();
                let args = ["arg1", "arg2", "arg3", "arg4"].iter().filter_map(|k| use_.with.get(*k).map(|s| source_value(s, fields, ai))).collect::<Vec<_>>();
                let _slot = connectors::permit(ctx.owner).await.map_err(|e| e.message())?;
                let text = connectors::pg_text(pg, &sql, &args).await.map_err(|e| read_error(ctx, "Postgres", e))?;
                out.push_str(&steps::tool_block("postgres.read", &text));
            }
            "http.read" => {
                let http = ctx.conns.http.as_ref().ok_or_else(|| conn_error(ctx, "http"))?;
                let endpoint = arg("endpoint").as_str().unwrap_or("").to_string();
                let args = ["arg1", "arg2", "arg3", "arg4"].iter().filter_map(|k| use_.with.get(*k).map(|s| source_value(s, fields, ai))).collect::<Vec<_>>();
                let _slot = connectors::permit(ctx.owner).await.map_err(|e| e.message())?;
                let text = connectors::http_read(http, &endpoint, &args).await.map_err(|e| read_error(ctx, "the HTTP API", e))?;
                out.push_str(&steps::tool_block("http.read", &text));
            }
            _ => return Err("This step uses a tool this server does not have.".into()),
        }
    }
    Ok((out, head))
}

/// Context for a live app's step, read before the model call.
pub fn ctx_for_app(conn: &Connection, app: &str, step: &Step) -> Outcome<Option<Ctx>> {
    if step.uses.is_empty() {
        return Ok(None);
    }
    let Some(owner) = app_owner(conn, app)? else {
        return Ok(None);
    };
    let mut ctx = load_ctx(conn, owner, app, &list_names(step))?;
    // A live app's step result is stored on a record anyone with the link sees.
    ctx.detail = false;
    Ok(Some(ctx))
}

pub fn ctx_for_draft(conn: &Connection, owner: i64, step: &Step) -> Outcome<Ctx> {
    load_ctx(conn, owner, DRAFT, &list_names(step))
}

// ---------- hosted apps ----------
// A launched hosted app keeps its records in the guest runtime. The runtime
// also keeps a copy of the owner's tool settings, so a step started from any
// page can read GitHub and the notes. The copy holds the installation id and
// the repository, never a token, and the runtime never serves it to a guest.

fn hosted(conn: &Connection, app: &str) -> Outcome<bool> {
    Ok(crate::cloud::origin().is_some() && crate::cloud::deployment(conn, app)?.is_some_and(|d| !d.2))
}

fn hosted_value(conn: &Connection, owner: i64, app: &str, steps: &[Step]) -> Outcome<Value> {
    let lists: Vec<String> = steps.iter().flat_map(list_names).collect();
    let ctx = load_ctx(conn, owner, app, &lists)?;
    Ok(json!({
        "github": {"mode": ctx.binding.github_mode, "repo": ctx.binding.repo},
        "installation": ctx.installation,
        "notes": ctx.notes,
        "lists": ctx.lists,
    }))
}

/// The context a hosted step gets from the runtime.
pub fn ctx_from_hosted(v: &Value) -> Ctx {
    let lists = v["lists"].as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
    // No connector secrets travel with a hosted step: the runtime copy holds
    // the GitHub binding and notes only, so connector tools say so plainly.
    Ctx {
        binding: Binding {
            github_mode: v["github"]["mode"].as_str().unwrap_or("").to_string(),
            repo: v["github"]["repo"].as_str().unwrap_or("").to_string(),
            ..Binding::default()
        },
        installation: v["installation"].as_i64(),
        notes: v["notes"].as_str().unwrap_or("").to_string(),
        lists,
        login: String::new(),
        conns: Conns::default(),
        hosted: true,
        owner: 0,
        detail: false,
    }
}

/// Send a hosted app's tool settings to the runtime after a launch or a change.
pub async fn push(db: &Database, app: &str) -> Outcome<()> {
    let id = app.to_string();
    let value = db
        .transact(move |conn, now| {
            let has: bool = conn.query_row("SELECT 1 FROM hand_tools WHERE app=?1", [&id], |_| Ok(true)).optional()?.unwrap_or(false);
            if !has || !hosted(conn, &id)? || crate::live::active_app_id(conn, &id, now).is_err() {
                return Ok(None);
            }
            let Some(owner) = app_owner(conn, &id)? else { return Ok(None) };
            let steps = crate::live::app_steps(conn, &id)?;
            hosted_value(conn, owner, &id, &steps).map(Some)
        })
        .await?;
    if let Some(hands) = value {
        crate::cloud::call(json!({"op": "hands-set", "id": app, "hands": hands})).await?;
    }
    Ok(())
}

/// After the link or the notes change, every hosted app of the owner gets the new copy.
async fn push_owner(db: &Database, owner: i64) -> Outcome<()> {
    let apps = db
        .transact(move |conn, _| {
            let mut stmt = conn.prepare("SELECT t.app FROM hand_tools t JOIN custom_apps c ON c.id=t.app WHERE c.owner=?1 AND c.closed IS NULL")?;
            let rows = stmt.query_map([owner], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    for app in apps {
        push(db, &app).await?;
    }
    Ok(())
}

/// The records of an app, from the runtime when it is hosted.
async fn records_now(db: &Database, app: &str, remote: bool) -> Outcome<Vec<Value>> {
    if remote {
        let reply = crate::cloud::call(json!({"op": "records", "id": app})).await?;
        return Ok(reply["records"].as_array().cloned().unwrap_or_default());
    }
    let id = app.to_string();
    db.transact(move |conn, _| crate::live::records_of(conn, &id)).await
}

async fn record_now(db: &Database, app: &str, rid: &str, remote: bool) -> Outcome<(Value, Value, Value)> {
    if !remote {
        let (id, r) = (app.to_string(), rid.to_string());
        return db.transact(move |conn, _| crate::live::record_parts(conn, &id, &r)?.ok_or_else(Error::not_found)).await;
    }
    let found = records_now(db, app, true).await?.into_iter().find(|r| r["id"].as_str() == Some(rid)).ok_or_else(Error::not_found)?;
    Ok((found["fields"].clone(), found["ai"].clone(), found))
}

// ---------- feeds ----------

static SYNCING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn claim_sync(app: &str) -> bool {
    SYNCING.lock().unwrap().get_or_insert_with(HashSet::new).insert(app.to_string())
}

fn release_sync(app: &str) {
    if let Some(set) = SYNCING.lock().unwrap().as_mut() {
        set.remove(app);
    }
}

async fn feed_rows(ctx: &Ctx, feed: &Feed, known: &HashMap<i64, (String, Value)>) -> Result<Vec<Value>, String> {
    let literal = |name: &str| -> Result<String, String> {
        match feed.with.get(name) {
            Some(Source::Literal(l)) => Ok(l.clone()),
            _ => Err("A feed's with values must be fixed text starting with =.".into()),
        }
    };
    let args = ["arg1", "arg2", "arg3", "arg4"].iter().filter_map(|k| feed.with.get(*k).map(|s| match s {
        Source::Literal(l) => json!(l),
        _ => Value::Null,
    })).collect::<Vec<_>>();
    match feed.tool.as_str() {
        "github.pulls" | "github.issues" => {
            let (access, repo) = github_for(ctx, false).await?;
            let rows = match feed.tool.as_str() {
                "github.pulls" => github::pulls(&access, &repo, known, &ctx.login).await,
                _ => github::issues(&access, &repo).await,
            };
            rows.map_err(|e| explain(ctx, &repo, e))
        }
        "postgres.query" => {
            let pg = ctx.conns.pg.as_ref().ok_or_else(|| conn_error(ctx, "postgres"))?;
            let _slot = connectors::permit(ctx.owner).await.map_err(|e| e.message())?;
            connectors::pg_rows(pg, &literal("sql")?, &args).await.map_err(|e| e.message())
        }
        "http.fetch" => {
            let http = ctx.conns.http.as_ref().ok_or_else(|| conn_error(ctx, "http"))?;
            let _slot = connectors::permit(ctx.owner).await.map_err(|e| e.message())?;
            connectors::http_rows(http, &literal("endpoint")?, &args).await.map_err(|e| e.message())
        }
        "jira.issues" => {
            let jira = ctx.conns.jira.as_ref().ok_or_else(|| conn_error(ctx, "jira"))?;
            let _slot = connectors::permit(ctx.owner).await.map_err(|e| e.message())?;
            connectors::jira_issues(jira, &literal("jql")?).await.map_err(|e| e.message())
        }
        _ => Err("This feed uses a tool this server does not have.".into()),
    }
}

/// Rows for a draft preview: real data, nothing stored.
async fn preview_feed(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let feeds = tools::parse_feeds(body.get("feeds"))?;
    let ctx = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            load_ctx(conn, user, DRAFT, &[])
        })
        .await?;
    let mut records = Vec::new();
    let mut errors = Vec::new();
    for feed in &feeds {
        match feed_rows(&ctx, feed, &HashMap::new()).await {
            Ok(rows) => {
                for mut row in rows {
                    row["_feed"] = json!(feed.name);
                    row["open"] = json!(true);
                    records.push(json!({"id": format!("r{}", records.len() + 1), "fields": row}));
                }
            }
            Err(e) => errors.push(json!({"feed": feed.name, "error": e})),
        }
    }
    Ok(Json(json!({"records": records, "errors": errors})))
}

/// What changed in one sync: records whose auto steps should run.
pub struct Synced {
    pub run: Vec<String>,
    pub changed: usize,
    pub errors: Vec<String>,
}

/// Pull the feeds of one app into its records. `force` skips the every check.
pub async fn sync_app(db: &Database, app: &str, force: bool) -> Outcome<Synced> {
    let mut result = Synced { run: Vec::new(), changed: 0, errors: Vec::new() };
    if !claim_sync(app) {
        return Ok(result);
    }
    let outcome = sync_inner(db, app, force, &mut result).await;
    release_sync(app);
    outcome.map(|_| result)
}

async fn sync_inner(db: &Database, app: &str, force: bool, result: &mut Synced) -> Outcome<()> {
    let app_id = app.to_string();
    type Plan = (Ctx, Vec<Feed>, bool);
    let plan: Option<Plan> = db
        .transact(move |conn, now| {
            let Ok(app) = crate::live::active_app_id(conn, &app_id, now) else {
                return Ok(None);
            };
            let steps = crate::live::app_steps(conn, &app)?;
            let tools = app_tools(conn, &app, &steps)?;
            let Some(owner) = app_owner(conn, &app)? else { return Ok(None) };
            let mut due = Vec::new();
            for feed in tools.feeds {
                let last: Option<i64> = conn
                    .query_row("SELECT at FROM hand_syncs WHERE app=?1 AND feed=?2", params![app, feed.name], |r| r.get(0))
                    .optional()?;
                if force || last.is_none_or(|at| now - at >= feed.every * 1000) {
                    conn.execute(
                        "INSERT INTO hand_syncs(app,feed,at) VALUES(?1,?2,?3) ON CONFLICT(app,feed) DO UPDATE SET at=excluded.at",
                        params![app, feed.name, now],
                    )?;
                    due.push(feed);
                }
            }
            if due.is_empty() {
                return Ok(None);
            }
            Ok(Some((load_ctx(conn, owner, &app, &[])?, due, hosted(conn, &app)?)))
        })
        .await?;
    let Some((ctx, feeds, remote)) = plan else { return Ok(()) };
    let before = records_now(db, app, remote).await?;
    let mut known = HashMap::new();
    for record in &before {
        let f = &record["fields"];
        if let (Some(feed), Some(n)) = (f["_feed"].as_str(), f["number"].as_i64()) {
            known.insert((feed.to_string(), n), (f["updated_at"].as_str().unwrap_or("").to_string(), f.clone()));
        }
    }
    let mut fetched = Vec::new();
    for feed in feeds {
        let mine: HashMap<i64, (String, Value)> = known
            .iter()
            .filter(|((f, _), _)| *f == feed.name)
            .map(|((_, n), v)| (*n, v.clone()))
            .collect();
        match feed_rows(&ctx, &feed, &mine).await {
            Ok(rows) => fetched.push((feed, rows)),
            Err(e) => result.errors.push(e),
        }
    }
    let app_id = app.to_string();
    let errors = result.errors.clone();
    db.transact(move |conn, _| {
        for e in &errors {
            conn.execute("UPDATE hand_syncs SET error=?1 WHERE app=?2", params![e, app_id])?;
        }
        Ok(())
    })
    .await?;
    if remote {
        let changes = plan_changes(&before, &fetched);
        result.changed = changes.add.len() + changes.update.len();
        if result.changed == 0 {
            return Ok(());
        }
        let reply = crate::cloud::call(json!({
            "op": "hands-apply", "id": app,
            "add": changes.add.iter().take(100).collect::<Vec<_>>(),
            "update": changes.update.iter().map(|(id, f, _)| json!({"id": id, "fields": f})).collect::<Vec<_>>(),
        }))
        .await?;
        result.run = changes.update.iter().filter(|u| u.2).map(|u| u.0.clone()).collect();
        result.run.extend(reply["added"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)));
        return Ok(());
    }
    let app_id = app.to_string();
    let (run, changed) = db
        .transact(move |conn, now| {
            let records = crate::live::records_of(conn, &app_id)?;
            let changes = plan_changes(&records, &fetched);
            let mut run = Vec::new();
            let mut changed = 0;
            for (id, fields, moved) in &changes.update {
                crate::live::replace_fields(conn, &app_id, id, fields, now)?;
                changed += 1;
                if *moved {
                    run.push(id.clone());
                }
            }
            for fields in &changes.add {
                match crate::live::insert_record(conn, &app_id, fields, now) {
                    Ok(id) => {
                        changed += 1;
                        run.push(id);
                    }
                    Err(_) => break,
                }
            }
            Ok((run, changed))
        })
        .await?;
    result.run = run;
    result.changed = changed;
    Ok(())
}

struct Changes {
    add: Vec<Value>,
    /// Record id, new fields, and whether the pull request head moved.
    update: Vec<(String, Value, bool)>,
}

/// What a sync changes: new rows are added, changed rows replace their record,
/// and a row that left the open list stays, marked closed.
fn plan_changes(records: &[Value], fetched: &[(Feed, Vec<Value>)]) -> Changes {
    let mut out = Changes { add: Vec::new(), update: Vec::new() };
    for (feed, rows) in fetched {
        let key = feed.key.clone();
        let mut seen = HashSet::new();
        for row in rows {
            let mut fields = row.as_object().cloned().unwrap_or_default();
            fields.insert("_feed".into(), json!(feed.name));
            fields.insert("open".into(), json!(true));
            let fields = Value::Object(fields);
            let key_value = key.as_ref().map(|k| fields[k].clone());
            if let Some(k) = &key_value {
                seen.insert(k.to_string());
            }
            let existing = key_value.as_ref().and_then(|value| {
                let k = key.as_deref().unwrap_or("");
                records.iter().find(|r| r["fields"]["_feed"].as_str() == Some(feed.name.as_str()) && r["fields"].get(k) == Some(value))
            });
            match existing {
                Some(record) => {
                    let old = &record["fields"];
                    if *old == fields {
                        continue;
                    }
                    let moved = old["head_sha"] != fields["head_sha"];
                    out.update.push((record["id"].as_str().unwrap_or("").to_string(), fields, moved));
                }
                None => out.add.push(fields),
            }
        }
        if let Some(k) = &key {
            for record in records {
                let f = &record["fields"];
                if f["_feed"].as_str() == Some(feed.name.as_str()) && f["open"] != json!(false) && !seen.contains(&f[k].to_string()) {
                    let mut closed = f.clone();
                    closed["open"] = json!(false);
                    out.update.push((record["id"].as_str().unwrap_or("").to_string(), closed, false));
                }
            }
        }
    }
    out
}

/// Sync, then run auto steps and auto actions on what changed. Runs in the background.
pub async fn sync_and_run(db: Database, app: String, force: bool) -> Option<Synced> {
    let synced = sync_app(&db, &app, force).await.ok()?;
    run_auto(&db, &app, &synced.run).await;
    Some(synced)
}

pub async fn run_auto(db: &Database, app: &str, records: &[String]) {
    if records.is_empty() {
        return;
    }
    let app_id = app.to_string();
    let Ok((auto_steps, auto_actions)) = db.transact(move |conn, _| auto_lists(conn, &app_id)).await else {
        return;
    };
    for id in records {
        for step in &auto_steps {
            let _ = crate::live::run_step_for_app(db, app, step, id).await;
        }
        for action in &auto_actions {
            let _ = act(db, app, action, id, None, None).await;
        }
    }
}

/// The automatic steps of an app, and the actions its owner lets run by themselves.
fn auto_lists(conn: &Connection, app: &str) -> Outcome<(Vec<String>, Vec<String>)> {
    let steps = crate::live::app_steps(conn, app)?;
    let tools = app_tools(conn, app, &steps)?;
    let allowed = match app_owner(conn, app)? {
        Some(owner) => load_binding(conn, owner, app)?.auto,
        None => Vec::new(),
    };
    Ok((
        steps.iter().filter(|s| s.auto && s.kind == "record").map(|s| s.name.clone()).collect(),
        // An action runs by itself only when the file asks and the owner allowed it.
        tools.actions.iter().filter(|a| a.auto && allowed.contains(&a.name)).map(|a| a.name.clone()).collect(),
    ))
}

/// `--hands`: the hosted webhook task, run by the operator after a signed
/// GitHub event. No HTTP route reaches this mode. With `installation` and
/// `repo` it syncs the apps that watch the repository and says which steps to
/// run on which records; with `act` it runs the owner's automatic actions.
pub async fn task() -> Result<(), Box<dyn std::error::Error>> {
    let input: Value = serde_json::from_reader(std::io::stdin().lock())?;
    let file = std::path::PathBuf::from(std::env::var_os("UNTL_DB").ok_or("Database required")?);
    let db = Database::open(file)?;
    if let Some(list) = input["act"].as_array() {
        let mut done = Vec::new();
        for item in list.iter().take(60) {
            let (Some(app), Some(action), Some(record)) = (item["app"].as_str(), item["action"].as_str(), item["record"].as_str()) else {
                continue;
            };
            let outcome = act(&db, app, action, record, None, None).await;
            done.push(json!({"app": app, "action": action, "record": record, "ok": outcome.is_ok()}));
        }
        println!("{}", json!({"done": done}));
        return Ok(());
    }
    let installation = input["installation"].as_i64().ok_or("Invalid task")?;
    let repo = input["repo"].as_str().filter(|r| github::valid_repo(r)).ok_or("Invalid task")?.to_string();
    let apps = db.transact(move |conn, _| apps_for(conn, installation, &repo)).await.map_err(|_| "Invalid task")?;
    let mut out = Vec::new();
    for app in apps {
        let Ok(synced) = sync_app(&db, &app, true).await else { continue };
        let id = app.clone();
        let Ok((token, steps, actions)) = db
            .transact(move |conn, _| {
                let token: String = conn.query_row("SELECT access FROM custom_apps WHERE id=?1", [&id], |r| r.get(0))?;
                let (steps, actions) = auto_lists(conn, &id)?;
                Ok((token, steps, actions))
            })
            .await
        else {
            continue;
        };
        out.push(json!({"app": app, "token": token, "run": synced.run, "steps": steps, "actions": actions}));
    }
    println!("{}", json!({"apps": out}));
    Ok(())
}

/// Called on every records poll: start a sync in the background when one is due.
pub fn poll_hook(db: &Database, app: &str) {
    let db = db.clone();
    let app = app.to_string();
    tokio::spawn(async move {
        let _ = sync_and_run(db, app, false).await;
    });
}

/// Local servers keep feeds fresh even when nobody looks.
pub async fn sweep(db: Database) {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
    loop {
        interval.tick().await;
        let apps = db
            .transact(|conn, now| {
                let mut stmt = conn.prepare(
                    "SELECT h.app FROM hand_tools h JOIN custom_apps c ON c.id=h.app WHERE c.closed IS NULL AND c.deadline>?1",
                )?;
                let rows = stmt.query_map([now], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            })
            .await
            .unwrap_or_default();
        for app in apps {
            let _ = sync_and_run(db.clone(), app, false).await;
        }
    }
}

async fn sync_route(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Outcome<Json<Value>> {
    let ident = id.clone();
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        if app_owner(conn, &ident)? != Some(user) {
            return Err(Error::missing());
        }
        Ok(())
    })
    .await?;
    let started = std::time::Instant::now();
    let synced = sync_app(&db, &id, true).await?;
    let ms = started.elapsed().as_millis() as u64;
    let ident = id.clone();
    let remote = db.transact(move |conn, _| hosted(conn, &ident)).await?;
    if remote {
        // A hosted request ends with its reply: the owner's page runs the
        // automatic steps on these records through the step route.
        return Ok(Json(json!({"changed": synced.changed, "run": synced.run, "errors": synced.errors, "ms": ms})));
    }
    let run = synced.run.clone();
    let db2 = db.clone();
    let app = id.clone();
    tokio::spawn(async move { run_auto(&db2, &app, &run).await });
    Ok(Json(json!({"changed": synced.changed, "run": [], "running": synced.run.len(), "errors": synced.errors, "ms": ms})))
}

// ---------- write actions ----------

struct Resolved {
    tool: String,
    number: Option<i64>,
    verdict: Option<&'static str>,
    body: String,
    head: String,
    /// Every parameter of the action, resolved against the record.
    values: BTreeMap<String, Value>,
}

/// Resolve an action against a record: values, the reviewed head, and refusals.
fn resolve(action: &Action, fields: &Value, ai: &Value) -> Result<Resolved, String> {
    let mut values = BTreeMap::new();
    for (name, source) in &action.with {
        values.insert(name.clone(), source_value(source, fields, ai));
    }
    let value = |name: &str| values.get(name).cloned().unwrap_or(Value::Null);
    // Every step this action reads must have finished on this record.
    let mut head = String::new();
    for source in action.with.values() {
        if let Source::Output(step, _) = source {
            let entry = &ai[step];
            if entry["status"] != json!("done") {
                return Err("Run the review on this record first.".into());
            }
            if let Some(h) = entry["head"].as_str() {
                head = h.to_string();
            }
        }
    }
    let github = action.tool.starts_with("github.");
    let number = match action.with.get("number") {
        Some(_) if github => Some(number_of(&value("number")).ok_or("This record has no pull request number.")?),
        _ => None,
    };
    if number.is_some() && action.tool.starts_with("github.review") {
        let now_head = fields["head_sha"].as_str().unwrap_or("");
        if head.is_empty() {
            head = now_head.to_string();
        }
        if !now_head.is_empty() && now_head != head {
            return Err("This pull request changed. Review again.".into());
        }
    }
    let verdict = match action.with.get("verdict") {
        Some(_) if github => Some(tools::verdict_word(value("verdict").as_str().unwrap_or("")).ok_or("The review has no verdict.")?),
        _ => None,
    };
    let body_key = match action.tool.as_str() {
        "slack.post" => "text",
        "postgres.write" => "sql",
        "http.send" => "endpoint",
        "jira.create" => "summary",
        "jira.transition" => "transition",
        _ => "body",
    };
    let body = value(body_key).as_str().unwrap_or("").trim().to_string();
    if body.is_empty() && verdict != Some("APPROVE") {
        return Err("There is nothing to post yet.".into());
    }
    Ok(Resolved { tool: action.tool.clone(), number, verdict, body: body.chars().take(60_000).collect(), head, values })
}

/// A short fingerprint of exactly what an action sends: its tool, its text
/// and every resolved value. The dry run gives it to the confirm panel; a
/// confirm that carries it runs only when nothing changed since.
fn check_of(r: &Resolved) -> String {
    use sha2::{Digest, Sha256};
    let text = json!({"tool": r.tool, "body": r.body, "values": r.values, "head": r.head, "number": r.number, "verdict": r.verdict}).to_string();
    Sha256::digest(text.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// The "head" part of an action's write key. A database, API or Jira write
/// has no pull request head, so it is keyed on what it sends: the same values
/// run once, and new values on the same record can run again.
fn write_head(r: &Resolved) -> String {
    if tools::connector_write(&r.tool) {
        format!("v:{}", check_of(r))
    } else if r.head.is_empty() {
        "-".to_string()
    } else {
        r.head.clone()
    }
}

const CHANGED: &str = "What this action sends changed after you looked. Look at it again before confirming.";

fn footer(body: &str) -> String {
    format!("{body}\n\n<sub>Posted by an Untl app.</sub>")
}

async fn perform(ctx: &Ctx, r: &Resolved) -> Result<String, GhError> {
    let args = args_of(&r.values);
    let _slot = if tools::connector_write(&r.tool) {
        Some(connectors::permit(ctx.owner).await.map_err(conn_err)?)
    } else {
        None
    };
    match r.tool.as_str() {
        "github.review" | "github.comment" => {
            let (access, repo) = github_for(ctx, true).await.map_err(GhError::Refused)?;
            let number = r.number.ok_or_else(|| GhError::Refused("This record has no pull request number.".into()))?;
            if r.tool == "github.review" {
                let (now_head, open) = github::head_of(&access, &repo, number).await?;
                if !open {
                    return Err(GhError::Refused("This pull request is closed.".into()));
                }
                if now_head != r.head {
                    return Err(GhError::Refused("This pull request changed. Review again.".into()));
                }
                github::review(&access, &repo, number, r.verdict.unwrap_or("COMMENT"), &footer(&r.body), &r.head).await
            } else {
                github::comment(&access, &repo, number, &footer(&r.body)).await
            }
        }
        "slack.post" => Err(GhError::Refused("Slack posting is not connected for this app.".into())),
        "postgres.write" => {
            let pg = ctx.conns.pg.as_ref().ok_or_else(|| GhError::Refused(conn_error(ctx, "postgres")))?;
            connectors::pg_write(pg, &r.body, &args).await.map(|_| String::new()).map_err(conn_err)
        }
        "http.send" => {
            let http = ctx.conns.http.as_ref().ok_or_else(|| GhError::Refused(conn_error(ctx, "http")))?;
            connectors::http_send(http, &r.body, &args).await.map(|_| String::new()).map_err(conn_err)
        }
        "jira.create" | "jira.comment" | "jira.transition" => {
            let jira = ctx.conns.jira.as_ref().ok_or_else(|| GhError::Refused(conn_error(ctx, "jira")))?;
            let s = |k: &str| r.values.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            match r.tool.as_str() {
                "jira.create" => connectors::jira_create(jira, &s("project"), &s("issuetype"), &s("summary"), &s("description")).await,
                "jira.comment" => connectors::jira_comment(jira, &s("issue"), &s("body")).await,
                _ => connectors::jira_transition(jira, &s("issue"), &s("transition")).await,
            }
            .map_err(conn_err)
        }
        _ => Err(GhError::Refused("This action is not connected for this app.".into())),
    }
}

/// Run one action on one live record. `user` is Some for an owner click,
/// None for an auto action the owner set. Guests never reach this.
pub async fn act(db: &Database, app: &str, name: &str, record: &str, user: Option<i64>, check: Option<&str>) -> Outcome<Value> {
    let app_id = app.to_string();
    let name_ = name.to_string();
    let (action, ctx, remote) = db
        .transact(move |conn, now| {
            let app = crate::live::active_app_id(conn, &app_id, now)?;
            let owner_id = app_owner(conn, &app)?.ok_or_else(Error::missing)?;
            if let Some(user) = user
                && user != owner_id
            {
                return Err(Error::missing());
            }
            let steps = crate::live::app_steps(conn, &app)?;
            let tools = app_tools(conn, &app, &steps)?;
            let action = tools
                .actions
                .into_iter()
                .find(|a| a.name == name_)
                .ok_or_else(|| Error::bad("This action is not in the app."))?;
            if user.is_none() && !(action.auto && load_binding(conn, owner_id, &app)?.auto.contains(&action.name)) {
                return Err(Error::bad("Only the owner can run this action."));
            }
            if user.is_none() && tools::connector_write(&action.tool) {
                return Err(Error::bad(tools::CONNECTOR_AUTO));
            }
            Ok((action, load_ctx(conn, owner_id, &app, &[])?, hosted(conn, &app)?))
        })
        .await?;
    let (fields, ai, _) = record_now(db, app, record, remote).await?;
    let resolved = resolve(&action, &fields, &ai).map_err(Error::bad_text)?;
    if check.is_some_and(|c| c != check_of(&resolved)) {
        return Err(Error::conflict(CHANGED));
    }
    let key_head = write_head(&resolved);
    let write_key = format!("{name}:{record}:{key_head}");
    // The key is stored before the call, so a second click cannot post twice.
    if remote {
        let held = crate::cloud::call(json!({"op": "hands-claim", "id": app, "key": write_key})).await?;
        refuse_held(held["held"].as_str())?;
        crate::cloud::call(json!({"op": "hands-done", "id": app, "rid": record, "action": name, "key": write_key,
            "status": "running", "entry": {"status": "running", "at": crate::model::now()}}))
        .await?;
    } else {
        let (app_id, name_, rid, key_head) = (app.to_string(), name.to_string(), record.to_string(), key_head.clone());
        db.transact(move |conn, now| {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT status FROM hand_writes WHERE app=?1 AND action=?2 AND record=?3 AND head=?4",
                    params![app_id, name_, rid, key_head],
                    |r| r.get(0),
                )
                .optional()?;
            refuse_held(existing.as_deref().filter(|s| *s != "failed"))?;
            conn.execute(
                "INSERT INTO hand_writes(app,action,record,head,status,at) VALUES(?1,?2,?3,?4,'running',?5)
                 ON CONFLICT(app,action,record,head) DO UPDATE SET status='running', at=excluded.at",
                params![app_id, name_, rid, key_head, now],
            )?;
            crate::live::set_done(conn, &app_id, &rid, &name_, json!({"status": "running", "at": now}), now)
        })
        .await?;
    }
    let outcome = perform(&ctx, &resolved).await;
    let now = crate::model::now();
    let (status, entry) = match &outcome {
        Ok(url) => ("done", json!({"status": "done", "at": now, "url": url})),
        Err(GhError::Refused(m)) => ("failed", json!({"status": "failed", "at": now, "error": m})),
        Err(GhError::Unreachable) => (
            "unknown",
            json!({"status": "failed", "at": now, "error": "GitHub did not answer. Check the pull request before trying again."}),
        ),
        Err(GhError::Unknown(m)) => ("unknown", json!({"status": "failed", "at": now, "error": m})),
    };
    if remote {
        let reply = crate::cloud::call(json!({"op": "hands-done", "id": app, "rid": record, "action": name, "key": write_key,
            "status": status, "entry": entry}))
        .await?;
        return Ok(json!({"record": reply["record"]}));
    }
    let (app_id, name_, rid) = (app.to_string(), name.to_string(), record.to_string());
    db.transact(move |conn, now| {
        let url = entry["url"].as_str().unwrap_or("").to_string();
        conn.execute(
            "UPDATE hand_writes SET status=?1, url=?2, at=?3 WHERE app=?4 AND action=?5 AND record=?6 AND head=?7",
            params![status, url, now, app_id, name_, rid, key_head],
        )?;
        crate::live::set_done(conn, &app_id, &rid, &name_, entry, now)?;
        let record = crate::live::record_parts(conn, &app_id, &rid)?.map(|p| p.2).unwrap_or(Value::Null);
        Ok(json!({"record": record}))
    })
    .await
}

fn refuse_held(held: Option<&str>) -> Outcome<()> {
    match held {
        Some("done") => Err(Error::conflict("This action already ran for this version of the record.")),
        Some(_) => Err(Error::conflict("This action is already running, or the service did not confirm it. Check there before trying again.")),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActBody {
    action: String,
    id: String,
    /// Only say what would be posted and where; post nothing.
    #[serde(default)]
    dry: bool,
    /// The fingerprint the dry run gave. When sent, the action runs only if
    /// the record still resolves to exactly the values the owner saw.
    #[serde(default)]
    check: Option<String>,
}

async fn act_route(State(db): State<Database>, h: HeaderMap, Path(app): Path<String>, Json(body): Json<ActBody>) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if body.dry {
        let (action, ident) = (body.action.clone(), app.clone());
        let (found, binding, conns, remote) = db
            .transact(move |conn, now| {
                let app = crate::live::active_app_id(conn, &ident, now)?;
                if app_owner(conn, &app)? != Some(user) {
                    return Err(Error::missing());
                }
                let steps = crate::live::app_steps(conn, &app)?;
                let found = app_tools(conn, &app, &steps)?
                    .actions
                    .into_iter()
                    .find(|a| a.name == action)
                    .ok_or_else(|| Error::bad("This action is not in the app."))?;
                Ok((found, load_binding(conn, user, &app)?, Conns::load(conn, user)?, hosted(conn, &app)?))
            })
            .await?;
        let (fields, ai, _) = record_now(&db, &app, &body.id, remote).await?;
        return Ok(Json(describe(&found, &fields, &ai, &binding, &conns)));
    }
    act(&db, &app, &body.action, &body.id, Some(user), body.check.as_deref()).await.map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewAct {
    steps: Value,
    actions: Value,
    action: String,
    fields: Value,
    #[serde(default)]
    ai: Value,
    #[serde(default)]
    dry: bool,
    #[serde(default)]
    check: Option<String>,
}

/// An action from the draft preview: real, owner only, once per pull request version.
async fn preview_act(State(db): State<Database>, h: HeaderMap, Json(body): Json<PreviewAct>) -> Outcome<Json<Value>> {
    let steps = steps::parse_optional(Some(&body.steps))?;
    let actions = tools::parse_actions(Some(&body.actions), &steps)?;
    let action = actions
        .into_iter()
        .find(|a| a.name == body.action)
        .ok_or_else(|| Error::bad("This action is not in the app."))?;
    if body.dry {
        return db
            .transact(move |conn, _| {
                let user = owner(conn, &h)?;
                let conns = Conns::load(conn, user)?;
                Ok(Json(describe(&action, &body.fields, &body.ai, &load_binding(conn, user, DRAFT)?, &conns)))
            })
            .await;
    }
    let resolved = resolve(&action, &body.fields, &body.ai).map_err(Error::bad_text)?;
    if body.check.as_deref().is_some_and(|c| c != check_of(&resolved)) {
        return Err(Error::conflict(CHANGED));
    }
    let number = resolved.number.unwrap_or(0);
    let head = write_head(&resolved);
    let name = action.name.clone();
    let (ctx, scope) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let ctx = load_ctx(conn, user, DRAFT, &[])?;
            let scope = format!("draft:{user}:{}", ctx.binding.repo);
            let record = format!("#{number}");
            let existing: Option<String> = conn
                .query_row(
                    "SELECT status FROM hand_writes WHERE app=?1 AND action=?2 AND record=?3 AND head=?4",
                    params![scope, name, record, head],
                    |r| r.get(0),
                )
                .optional()?;
            if matches!(existing.as_deref(), Some("done" | "running" | "unknown")) {
                return Err(Error::conflict("This action already ran for this version of the record."));
            }
            conn.execute(
                "INSERT INTO hand_writes(app,action,record,head,status,at) VALUES(?1,?2,?3,?4,'running',?5)
                 ON CONFLICT(app,action,record,head) DO UPDATE SET status='running', at=excluded.at",
                params![scope, name, record, head, now],
            )?;
            Ok((ctx, scope))
        })
        .await?;
    let outcome = perform(&ctx, &resolved).await;
    let name = action.name.clone();
    let head = write_head(&resolved);
    db.transact(move |conn, now| {
        let (status, entry) = match &outcome {
            Ok(url) => ("done", json!({"status": "done", "at": now, "url": url})),
            Err(GhError::Refused(m)) => ("failed", json!({"status": "failed", "at": now, "error": m})),
            Err(GhError::Unreachable) => ("unknown", json!({"status": "failed", "at": now, "error": "GitHub did not answer. Check the pull request before trying again."})),
            Err(GhError::Unknown(m)) => ("unknown", json!({"status": "failed", "at": now, "error": m})),
        };
        conn.execute(
            "UPDATE hand_writes SET status=?1, url=?2, at=?3 WHERE app=?4 AND action=?5 AND record=?6 AND head=?7",
            params![status, entry["url"].as_str().unwrap_or(""), now, scope, name, format!("#{number}"), head],
        )?;
        Ok(Json(json!({"done": entry})))
    })
    .await
}

/// What an action will post and where, for the host's confirm panel.
pub fn describe(action: &Action, fields: &Value, ai: &Value, binding: &Binding, conns: &Conns) -> Value {
    match resolve(action, fields, ai) {
        Ok(r) => match action_preview(&r, binding, conns) {
            Ok((where_, body)) => json!({
                "ok": true, "label": action.label, "tool": r.tool,
                "where": where_, "verdict": r.verdict, "body": body, "check": check_of(&r),
            }),
            Err(e) => json!({"ok": false, "error": e}),
        },
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// The confirm panel's text: exactly what will be sent, and where.
fn action_preview(r: &Resolved, binding: &Binding, conns: &Conns) -> Result<(String, String), String> {
    let args = args_of(&r.values);
    let args_text = if args.is_empty() {
        String::new()
    } else {
        format!("\nParameters: {}", serde_json::to_string(&args).unwrap_or_default())
    };
    let field = |k: &str| r.values.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    match r.tool.as_str() {
        "github.review" | "github.comment" => Ok((
            match r.number {
                Some(n) => format!("{}#{n}", binding.repo),
                None => binding.slack_channel.clone(),
            },
            r.body.clone(),
        )),
        "slack.post" => Ok((binding.slack_channel.clone(), r.body.clone())),
        "postgres.write" => {
            let pg = conns.pg.as_ref().ok_or("Connect Postgres in Connections first.")?;
            Ok((pg.label(), format!("{}{args_text}", r.body)))
        }
        "http.send" => {
            let http = conns.http.as_ref().ok_or("Connect the HTTP API in Connections first.")?;
            let (label, _, _) = connectors::http_request(http, &r.body, &args).map_err(|e| e.message())?;
            Ok((label, format!("Endpoint: {}{args_text}", r.body)))
        }
        "jira.create" => {
            let jira = conns.jira.as_ref().ok_or("Connect Jira in Connections first.")?;
            let kind = if field("issuetype").trim().is_empty() { "Task".to_string() } else { field("issuetype").trim().to_string() };
            Ok((
                jira.host(),
                format!("Project {} · {kind}\n\n{}\n\n{}", field("project"), field("summary"), field("description")),
            ))
        }
        "jira.comment" => {
            let jira = conns.jira.as_ref().ok_or("Connect Jira in Connections first.")?;
            Ok((format!("{} · {}", jira.host(), field("issue")), r.body.clone()))
        }
        "jira.transition" => {
            let jira = conns.jira.as_ref().ok_or("Connect Jira in Connections first.")?;
            let issue = field("issue");
            Ok((format!("{} · {issue}", jira.host()), format!("Move {issue} to {}.", r.body)))
        }
        _ => Ok((binding.repo.clone(), r.body.clone())),
    }
}

// ---------- connections ----------

async fn connections(State(db): State<Database>, h: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Outcome<Json<Value>> {
    let scope = q.get("scope").cloned().unwrap_or_else(|| DRAFT.to_string());
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        if scope != DRAFT && app_owner(conn, &scope)? != Some(user) {
            return Err(Error::missing());
        }
        let binding = load_binding(conn, user, &scope)?;
        let link = link_of(conn, user)?;
        let app = github::app_config();
        let status = if !binding.repo.is_empty() && binding.github_mode == "public" {
            "public"
        } else if link.is_some() || github::dev_token().is_some() {
            "connected"
        } else {
            "missing"
        };
        let label = match (&link, binding.repo.is_empty()) {
            (_, false) => binding.repo.clone(),
            (Some(l), true) => format!("@{}", l.1),
            (None, true) => String::new(),
        };
        let notes = notes_of(conn, user)?;
        let conns = connectors::status(conn, user)?;
        // Actions the file lets run by themselves; the owner turns each one on here.
        let automatic: Vec<Value> = if scope == DRAFT {
            Vec::new()
        } else {
            let steps = crate::live::app_steps(conn, &scope)?;
            app_tools(conn, &scope, &steps)?
                .actions
                .iter()
                .filter(|a| a.auto)
                .map(|a| json!({"name": a.name, "label": a.label, "on": binding.auto.contains(&a.name)}))
                .collect()
        };
        Ok(Json(json!({
            "automatic": automatic,
            "github": {"status": status, "label": label, "login": link.as_ref().map(|l| l.1.clone()),
                       "account": link.as_ref().map(|l| l.2.clone()), "app": app.is_some()},
            "slack": {"status": if binding.slack_channel.is_empty() { "missing" } else { "connected" }, "label": binding.slack_channel},
            "notes": {"status": if notes.trim().is_empty() { "missing" } else { "connected" }, "label": format!("{} characters", notes.chars().count())},
            "postgres": conns["postgres"].clone(),
            "http": conns["http"].clone(),
            "jira": conns["jira"].clone(),
            "binding": binding_value(&binding),
        })))
    })
    .await
}

async fn put_binding(State(db): State<Database>, h: HeaderMap, Query(q): Query<HashMap<String, String>>, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let scope = q.get("scope").cloned().unwrap_or_else(|| DRAFT.to_string());
    let binding = parse_binding(&body)?;
    let (scope_, binding_) = (scope.clone(), binding.clone());
    db.transact(move |conn, _| {
        let (scope, binding) = (scope_, binding_);
        let user = owner(conn, &h)?;
        if scope != DRAFT && app_owner(conn, &scope)? != Some(user) {
            return Err(Error::missing());
        }
        save_binding(conn, user, &scope, &binding)?;
        Ok(())
    })
    .await?;
    if scope != DRAFT {
        push(&db, &scope).await?;
    }
    Ok(Json(json!({"binding": binding_value(&binding)})))
}

async fn get_notes(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        Ok(Json(json!({"notes": notes_of(conn, user)?})))
    })
    .await
}

async fn put_notes(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let notes = body
        .get("notes")
        .and_then(Value::as_str)
        .filter(|_| body.as_object().is_some_and(|o| o.len() == 1))
        .ok_or_else(|| Error::bad("Send the notes as text."))?
        .to_string();
    if notes.chars().count() > MAX_NOTES {
        return Err(Error::bad("Company notes can be at most 20,000 characters."));
    }
    let user = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            conn.execute(
                "INSERT INTO hand_notes(owner,notes) VALUES(?1,?2) ON CONFLICT(owner) DO UPDATE SET notes=excluded.notes",
                params![user, notes],
            )?;
            Ok(user)
        })
        .await?;
    push_owner(&db, user).await?;
    Ok(Json(json!({"ok": true})))
}

fn not_set_up() -> Error {
    Error::new(StatusCode::SERVICE_UNAVAILABLE, "GitHub is not set up on this server. Name a public repository instead.", None)
}

async fn install(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let app = github::app_config().ok_or_else(not_set_up)?;
    let state = crate::model::token();
    let s2 = state.clone();
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        conn.execute("DELETE FROM hand_states WHERE until<?1 OR owner=?2", params![now, user])?;
        conn.execute("INSERT INTO hand_states(state,owner,until) VALUES(?1,?2,?3)", params![s2, user, now + STATE_MS])?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"url": format!("https://github.com/apps/{}/installations/new?state={state}", app.slug)})))
}

#[derive(Deserialize)]
struct Callback {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    installation_id: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    setup_action: Option<String>,
}

/// A plain page that sends the person back to Studio. (A redirect status would
/// be rewritten by the API guard, which turns every non-JSON failure into JSON.)
fn back(result: &str) -> Response {
    let url = format!("/?github={result}");
    let page = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url={url}\"><title>GitHub</title><a href=\"{url}\">Back to Untl</a>"
    );
    ([(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")], page).into_response()
}

/// GitHub sends the person back here. The installation id can be forged, so it
/// is accepted only when the code exchange shows this GitHub user can see it,
/// and only for the session that started the install.
async fn callback(State(db): State<Database>, h: HeaderMap, Query(q): Query<Callback>) -> Response {
    match callback_inner(&db, h, q).await {
        Ok(()) => back("connected"),
        Err(reason) => back(reason),
    }
}

async fn callback_inner(db: &Database, h: HeaderMap, q: Callback) -> Result<(), &'static str> {
    let _ = q.setup_action;
    let state = q.state.unwrap_or_default();
    let user = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let found: Option<i64> = conn
                .query_row(
                    "SELECT owner FROM hand_states WHERE state=?1 AND until>?2",
                    params![state, now],
                    |r| r.get(0),
                )
                .optional()?;
            conn.execute("DELETE FROM hand_states WHERE state=?1", [&state])?;
            if found != Some(user) {
                return Err(Error::bad("state"));
            }
            Ok(user)
        })
        .await
        .map_err(|_| "expired")?;
    let installation: i64 = q.installation_id.as_deref().and_then(|s| s.parse().ok()).ok_or("missing")?;
    let code = q.code.ok_or("missing")?;
    let token = github::user_token(&code).await.map_err(|_| "refused")?;
    link_with_user_token(db, user, installation, &token).await
}

/// Store the installation for this workspace only if the GitHub user can see it.
pub async fn link_with_user_token(db: &Database, user: i64, installation: i64, token: &str) -> Result<(), &'static str> {
    let (login, visible) = github::user_installations(token).await.map_err(|_| "refused")?;
    let Some((_, account)) = visible.into_iter().find(|(id, _)| *id == installation) else {
        return Err("forbidden");
    };
    db.transact(move |conn, now| {
        conn.execute(
            "INSERT INTO hand_links(owner,installation,login,account,at) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(owner) DO UPDATE SET installation=excluded.installation, login=excluded.login, account=excluded.account, at=excluded.at",
            params![user, installation, login, account, now],
        )?;
        Ok(())
    })
    .await
    .map_err(|_| "failed")?;
    push_owner(db, user).await.map_err(|_| "failed")
}

/// Local development only: UNTL_GITHUB_TOKEN stands in for the person. The
/// installation must be on that token's own account.
async fn dev_link(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let token = github::dev_token().ok_or_else(|| Error::bad("This server has no development GitHub token."))?;
    github::app_config().ok_or_else(not_set_up)?;
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let me = github::get(&Access::Token(token), "/user").await.map_err(|e| Error::bad_text(e.message()))?;
    let login = me["login"].as_str().unwrap_or("").to_string();
    let installation = github::installation_for_account(&login)
        .await
        .map_err(|e| {
            Error::bad_text(format!(
                "The Untl GitHub app is not installed on @{login}. Install it at https://github.com/apps/{}/installations/new and pick the repository, then try again. ({})",
                github::app_config().map(|a| a.slug).unwrap_or_default(),
                e.message()
            ))
        })?;
    let shown = login.clone();
    db.transact(move |conn, now| {
        conn.execute(
            "INSERT INTO hand_links(owner,installation,login,account,at) VALUES(?1,?2,?3,?3,?4)
             ON CONFLICT(owner) DO UPDATE SET installation=excluded.installation, login=excluded.login, account=excluded.account, at=excluded.at",
            params![user, installation, login, now],
        )?;
        Ok(())
    })
    .await?;
    push_owner(&db, user).await?;
    Ok(Json(json!({"ok": true, "login": shown})))
}

async fn repos(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let link = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            link_of(conn, user)
        })
        .await?
        .ok_or_else(|| Error::bad("Connect GitHub first."))?;
    let list = github::installation_repos(link.0).await.map_err(|e| Error::bad_text(e.message()))?;
    Ok(Json(json!({"repos": list.into_iter().map(|(name, private)| json!({"name": name, "private": private})).collect::<Vec<_>>()})))
}

async fn disconnect(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let user = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            conn.execute("DELETE FROM hand_links WHERE owner=?1", [user])?;
            Ok(user)
        })
        .await?;
    push_owner(&db, user).await?;
    Ok(Json(json!({"ok": true})))
}

/// What the page may know: statuses and labels, never tokens or ids.
pub fn page_connections(conn: &Connection, app: &str) -> Outcome<Value> {
    let Some(owner) = app_owner(conn, app)? else { return Ok(json!({})) };
    let binding = load_binding(conn, owner, app)?;
    let linked = link_of(conn, owner)?.is_some() || github::dev_token().is_some();
    let mut out = json!({
        "github": {
            "status": if binding.repo.is_empty() { "missing" } else if binding.github_mode == "public" { "public" } else if linked { "connected" } else { "missing" },
            "label": binding.repo,
        },
        "slack": {"status": "missing", "label": ""},
        "notes": {"status": if notes_of(conn, owner)?.trim().is_empty() { "missing" } else { "connected" }, "label": "Company notes"},
    });
    // Anyone with the link reads this: connected or missing only, never the
    // database host, API address or Jira site.
    let conns = connectors::status(conn, owner)?;
    for key in ["postgres", "http", "jira"] {
        out[key] = json!({"status": conns[key]["status"].clone(), "label": ""});
    }
    Ok(out)
}

/// Every GitHub installation linked in this workspace.
pub fn installations(conn: &Connection) -> Outcome<Vec<i64>> {
    let mut stmt = conn.prepare("SELECT DISTINCT installation FROM hand_links")?;
    let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Apps that watch this repository through this installation.
fn apps_for(conn: &Connection, installation: i64, repo: &str) -> Outcome<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT b.scope, b.connections FROM hand_bindings b JOIN hand_links l ON l.owner=b.owner
         JOIN hand_tools t ON t.app=b.scope WHERE l.installation=?1",
    )?;
    let rows = stmt
        .query_map([installation], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter(|(_, c)| {
            serde_json::from_str::<Value>(c)
                .ok()
                .and_then(|v| v["github"]["repo"].as_str().map(|r| r.eq_ignore_ascii_case(repo)))
                .unwrap_or(false)
        })
        .map(|(app, _)| app)
        .collect())
}

/// What a webhook asks for, after the signature check. None when it is not for us.
pub fn hook_target(event: &str, body: &[u8]) -> Option<(i64, String)> {
    if !matches!(event, "pull_request" | "issues") {
        return None;
    }
    let v: Value = serde_json::from_slice(body).ok()?;
    let installation = v["installation"]["id"].as_i64()?;
    let repo = v["repository"]["full_name"].as_str()?.to_string();
    github::valid_repo(&repo).then_some((installation, repo))
}

/// GitHub calls this when a pull request or issue changes. The signature is
/// checked first; the answer comes at once and the work runs after it.
async fn hook(State(db): State<Database>, h: HeaderMap, body: axum::body::Bytes) -> Response {
    let Some(app) = github::app_config() else {
        return (StatusCode::SERVICE_UNAVAILABLE, "not set up").into_response();
    };
    let signature = h.get("x-hub-signature-256").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !github::signature_ok(&app.webhook_secret, &body, signature) {
        return (StatusCode::UNAUTHORIZED, "bad signature").into_response();
    }
    let event = h.get("x-github-event").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if let Some((installation, repo)) = hook_target(&event, &body) {
        let db = db.clone();
        tokio::spawn(async move {
            let apps = db.transact(move |conn, _| apps_for(conn, installation, &repo)).await.unwrap_or_default();
            for app in apps {
                let _ = sync_and_run(db.clone(), app, true).await;
            }
        });
    }
    (StatusCode::ACCEPTED, "ok").into_response()
}

// ---------- connector settings ----------

fn is_remove(body: &Value) -> bool {
    body.get("remove").and_then(Value::as_bool) == Some(true)
}

/// Save the Postgres connection: verify it reaches a database and keep only
/// table and column names in the clear metadata.
async fn put_postgres(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if is_remove(&body) {
        return db
            .transact(move |conn, now| connectors::remove(conn, user, "postgres").map(|_| Json(json!({"ok": true, "at": now}))))
            .await;
    }
    let config = connectors::parse_pg(&body)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let schema = connectors::check_pg(&config).await?;
    let (body_value, meta) = (connectors::pg_body(&config), connectors::pg_meta(&config, schema));
    let tables = meta["schema"].as_array().map(Vec::len).unwrap_or(0);
    let label = meta["label"].clone();
    db.transact(move |conn, now| connectors::save(conn, user, "postgres", &body_value, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label, "tables": tables})))
}

/// The declared endpoints of the HTTP API connection (names, methods, paths
/// and parameters; never the secret), so the panel can show them.
async fn http_endpoints(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let meta = connectors::meta_of(conn, user, "http")?;
        let list = meta.map(|m| m["endpoints"].clone()).unwrap_or_else(|| json!([]));
        Ok(Json(json!({"endpoints": list})))
    })
    .await
}

async fn put_http(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if is_remove(&body) {
        return db
            .transact(move |conn, now| connectors::remove(conn, user, "http").map(|_| Json(json!({"ok": true, "at": now}))))
            .await;
    }
    let config = connectors::parse_http(&body)?;
    connectors::ready()?;
    let (body_value, meta) = (connectors::http_body(&config), connectors::http_meta(&config));
    let label = meta["label"].clone();
    db.transact(move |conn, now| connectors::save(conn, user, "http", &body_value, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QuickHttp {
    url: String,
    secret: String,
    #[serde(default)]
    header: Option<String>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    label: Option<String>,
}

/// The API card in the build chat: one base address and one sealed secret make
/// a one-endpoint HTTP connector. The secret is sealed at once and never returned.
async fn put_http_quick(State(db): State<Database>, h: HeaderMap, Json(input): Json<QuickHttp>) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if !crate::tables::http_actions_available() {
        return Err(Error::bad(crate::tables::HTTP_ACTIONS_OFF));
    }
    let method = input.method.as_deref().unwrap_or("GET").trim().to_ascii_uppercase();
    let path = input.path.as_deref().unwrap_or("/").trim().to_owned();
    let path = if path.is_empty() { "/".to_owned() } else { path };
    let mut params: Vec<String> = Vec::new();
    let bytes = path.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' && let Some(end) = path[i..].find('}') {
            let name = &path[i + 1..i + end];
            if !name.is_empty() && !params.iter().any(|p| p == name) {
                params.push(name.to_string());
            }
            i += end + 1;
            continue;
        }
        i += 1;
    }
    let body = json!({
        "url": input.url,
        "header": input.header.filter(|h| !h.trim().is_empty()).unwrap_or_else(|| "Authorization".into()),
        "secret": input.secret,
        "internal": false,
        "endpoints": [{"name": "call", "method": method, "path": path, "params": params}],
    });
    let config = connectors::parse_http(&body)?;
    connectors::ready()?;
    let (body_value, mut meta) = (connectors::http_body(&config), connectors::http_meta(&config));
    if let Some(label) = input.label.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) {
        let short: String = label.chars().take(60).collect();
        meta["label"] = json!(short);
    }
    let label = meta["label"].clone();
    let params_value = meta["endpoints"][0]["params"].clone();
    db.transact(move |conn, now| connectors::save(conn, user, "http", &body_value, &meta, now)).await?;
    Ok(Json(json!({
        "ok": true, "label": label, "endpoint": "call",
        "method": config.endpoints[0].method, "path": config.endpoints[0].path, "params": params_value,
    })))
}

async fn put_jira(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if is_remove(&body) {
        return db
            .transact(move |conn, now| connectors::remove(conn, user, "jira").map(|_| Json(json!({"ok": true, "at": now}))))
            .await;
    }
    let config = connectors::parse_jira(&body)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    connectors::check_jira(&config).await?;
    let (body_value, meta) = (connectors::jira_body(&config), connectors::jira_meta(&config));
    let label = meta["label"].clone();
    db.transact(move |conn, now| connectors::save(conn, user, "jira", &body_value, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label})))
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/connections", get(connections).put(put_binding).post(put_binding))
        .route("/api/connections/postgres", post(put_postgres))
        .route("/api/connections/http", post(put_http))
        .route("/api/connections/http/quick", post(put_http_quick))
        .route("/api/connections/http/endpoints", get(http_endpoints))
        .route("/api/connections/jira", post(put_jira))
        .route("/api/connections/notes", get(get_notes).put(put_notes).post(put_notes))
        .route("/api/connections/github/install", post(install))
        .route("/api/connections/github/callback", get(callback))
        .route("/api/connections/github/repos", get(repos))
        .route("/api/connections/github/disconnect", post(disconnect))
        .route("/api/connections/github/dev-link", post(dev_link))
        .route("/api/hands/preview/feed", post(preview_feed))
        .route("/api/hands/preview/act", post(preview_act))
        .route("/api/apps/{id}/feeds/sync", post(sync_route))
        .route("/api/apps/{id}/act", post(act_route))
        .route("/api/github/hook", post(hook))
}
