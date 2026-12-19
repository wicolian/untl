//! The template market. Any app can be saved as a template: the manifest
//! (bindings by object name, actions, function roles, row rule shape and end
//! condition kind) and the UI, with rows, secrets, connection ids, emails and
//! the workspace's own domains removed. Templates are private to the workspace
//! until an owner publishes one to the public gallery, which needs a title, a
//! description and a clean no-data check. Opening a template creates a draft
//! bound to the opener's own map objects by name; missing objects are asked
//! for, and no rows are ever copied between workspaces.
//!
//! One app kind is the stand-in: an app that covers a broken or missing tool,
//! with a gap (what it covers), a slot (where it plugs in), an until (a date,
//! or until the tool is back) and a scorecard (what it did, what it cost,
//! whether it was good enough). The built-in example is the Code review
//! stand-in, which uses the existing GitHub tools (github.pulls, github.pull
//! and the github.review action), so it needs no new GitHub permission.
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    db::Database,
    members::{self, Role},
    model::{label, token},
    projects, store,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// The built-in stand-in template. It lives in code, not in the table, so
/// every workspace sees it and nobody owns it.
pub const STANDIN_ID: &str = "standin-code-review";
const MAX_TITLE: usize = 120;
const MAX_DESCRIPTION: usize = 2000;
const MIN_DESCRIPTION: usize = 10;
const MAX_SAMPLE_ROWS: usize = 20;
const MAX_SAMPLE_BYTES: usize = 4_000;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS market_templates(
            id TEXT PRIMARY KEY,
            workspace INTEGER NOT NULL REFERENCES owners(id),
            kind TEXT NOT NULL CHECK(kind IN ('app','standin')),
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            file TEXT NOT NULL,
            sample TEXT NOT NULL DEFAULT '{}',
            manifest TEXT NOT NULL DEFAULT '{}',
            source TEXT,
            published INTEGER,
            publisher INTEGER,
            created INTEGER NOT NULL,
            updated INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS market_by_workspace ON market_templates(workspace,created);
         CREATE INDEX IF NOT EXISTS market_published ON market_templates(published) WHERE published IS NOT NULL;",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/market/templates", get(list_workspace))
        .route("/api/market/gallery", get(list_gallery))
        .route("/api/market/save", post(save))
        .route("/api/market/publish", post(publish))
        .route("/api/market/unpublish", post(unpublish))
        .route("/api/market/remove", post(remove))
        .route("/api/market/open", post(open))
        .route("/api/apps/{id}/template", post(save_app_template))
}

// ---------------------------------------------------------------- redaction

/// What the cleaner removed from a saved template.
#[derive(Default, Debug, PartialEq, Eq)]
struct Removed {
    emails: usize,
    domains: usize,
    secrets: usize,
    connections: usize,
}

impl Removed {
    fn any(&self) -> bool {
        self.emails + self.domains + self.secrets + self.connections > 0
    }
    fn to_value(&self) -> Value {
        json!({
            "emails": self.emails,
            "domains": self.domains,
            "secrets": self.secrets,
            "connections": self.connections,
        })
    }
}

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-')
}

/// A secret prefix: its text, the shortest run that counts, and the
/// characters the run takes.
type Prefix = (&'static str, usize, fn(char) -> bool);

/// The workspace's own email domain, lowercased. The cleaner treats it as a
/// private domain and removes every occurrence from a template.
fn own_domain(conn: &Connection, workspace: i64) -> Outcome<String> {
    let email: String = conn
        .query_row("SELECT email FROM owners WHERE id=?1", [workspace], |r| r.get(0))
        .optional()?
        .unwrap_or_default();
    Ok(email
        .rsplit_once('@')
        .map(|(_, d)| d.trim().to_ascii_lowercase())
        .unwrap_or_default())
}

/// True when the text contains an email address, a secret, a connection
/// string or the workspace's own domain. Used by the publish gate, which must
/// never publish a template that still carries private data.
fn private_data(text: &str, domain: &str) -> Vec<&'static str> {
    let mut found = Vec::new();
    let cleaned = redact(text, domain);
    let r = cleaned.1;
    if r.emails > 0 {
        found.push("an email address");
    }
    if r.domains > 0 {
        found.push("the workspace domain");
    }
    if r.secrets > 0 {
        found.push("a secret");
    }
    if r.connections > 0 {
        found.push("a connection string");
    }
    found
}

/// Remove emails, secrets, connection strings and the workspace's own domain
/// from text. Plain scanning, no regex crate.
fn redact(text: &str, domain: &str) -> (String, Removed) {
    let mut removed = Removed::default();
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;

    let starts_with = |at: usize, word: &str| -> bool {
        let w: Vec<char> = word.chars().collect();
        at + w.len() <= n && chars[at..at + w.len()] == w[..]
    };
    let boundary_before = |at: usize| -> bool {
        at == 0 || !(chars[at - 1].is_ascii_alphanumeric() || chars[at - 1] == '_')
    };
    let boundary_after = |at: usize| -> bool {
        at >= n || !(chars[at].is_ascii_alphanumeric() || chars[at] == '_')
    };
    // Length of a run of characters accepted by `take`, starting at `at`.
    let run = |at: usize, take: &dyn Fn(char) -> bool| -> usize {
        let mut k = at;
        while k < n && take(chars[k]) {
            k += 1;
        }
        k - at
    };
    let eat_until = |at: usize, stop: &dyn Fn(char) -> bool| -> usize {
        let mut k = at;
        while k < n && !stop(chars[k]) {
            k += 1;
        }
        k
    };

    while i < n {
        // Any URL with a user:password pair in its authority is removed whole.
        if boundary_before(i) && chars[i].is_ascii_alphabetic() {
            let mut k = i;
            while k < n
                && (chars[k].is_ascii_alphanumeric() || matches!(chars[k], '+' | '.' | '-'))
            {
                k += 1;
            }
            if k + 3 <= n && chars[k] == ':' && chars[k + 1] == '/' && chars[k + 2] == '/' {
                let end = eat_until(k + 3, &|c| {
                    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ')' | '>' | '<')
                });
                let authority: String = chars[k + 3..end]
                    .iter()
                    .take_while(|&&c| c != '/')
                    .collect();
                if authority.contains('@') && authority.contains(':') {
                    out.push_str("[removed]");
                    removed.connections += 1;
                    i = end;
                    continue;
                }
            }
        }
        // Connection strings: postgres://, postgresql://, mysql://, mongodb://.
        if boundary_before(i) {
            let scheme = ["postgres://", "postgresql://", "mysql://", "mongodb://"]
                .iter()
                .find(|s| starts_with(i, s));
            if let Some(scheme) = scheme {
                let end = eat_until(i + scheme.len(), &|c| {
                    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ')' | '>' | '<')
                });
                out.push_str("[removed]");
                removed.connections += 1;
                i = end;
                continue;
            }
        }
        // Secret prefixes: GitHub, OpenAI-style keys, AWS, Slack, Bearer tokens.
        if boundary_before(i) {
            let prefixed: &[Prefix] = &[
                ("ghp_", 16, |c| c.is_ascii_alphanumeric()),
                ("gho_", 16, |c| c.is_ascii_alphanumeric()),
                ("ghu_", 16, |c| c.is_ascii_alphanumeric()),
                ("ghs_", 16, |c| c.is_ascii_alphanumeric()),
                ("ghr_", 16, |c| c.is_ascii_alphanumeric()),
                ("github_pat_", 16, is_token_char),
                ("sk-", 16, is_token_char),
                ("xoxb-", 10, is_token_char),
                ("xoxp-", 10, is_token_char),
                ("xoxa-", 10, is_token_char),
                ("xoxr-", 10, is_token_char),
                ("xoxs-", 10, is_token_char),
                ("AKIA", 16, |c| c.is_ascii_uppercase() || c.is_ascii_digit()),
                ("Bearer ", 16, |c| is_token_char(c) || c == '.'),
                // Stripe live keys, Google API keys, HubSpot private app tokens.
                ("sk_live_", 10, is_token_char),
                ("rk_live_", 10, is_token_char),
                ("AIza", 30, is_token_char),
                ("pat-na1-", 20, is_token_char),
                ("pat-eu1-", 20, is_token_char),
                // A JWT: header, claims and signature, all base64url.
                ("eyJ", 30, |c| is_token_char(c) || c == '.'),
                // A Slack incoming webhook URL posts as the workspace.
                ("https://hooks.slack.com/services/", 10, |c| is_token_char(c) || c == '/'),
                // A key passed in a query string.
                ("api_key=", 8, is_token_char),
                ("apikey=", 8, is_token_char),
            ];
            let mut hit = None;
            for (prefix, min, take) in prefixed {
                if starts_with(i, prefix) {
                    let len = run(i + prefix.chars().count(), take);
                    if len >= *min {
                        hit = Some(i + prefix.chars().count() + len);
                        break;
                    }
                }
            }
            if let Some(end) = hit {
                out.push_str("[removed]");
                removed.secrets += 1;
                i = end;
                continue;
            }
            // A long hex run is a token or a key (Untl access links are 64 hex).
            let hex = run(i, &|c: char| c.is_ascii_hexdigit());
            if hex >= 32 && boundary_after(i + hex) {
                out.push_str("[removed]");
                removed.secrets += 1;
                i += hex;
                continue;
            }
        }
        // Email addresses: local@domain.tld.
        if chars[i] == '@' {
            let mut start = i;
            while start > 0
                && (chars[start - 1].is_ascii_alphanumeric()
                    || matches!(chars[start - 1], '.' | '_' | '%' | '+' | '-'))
            {
                start -= 1;
            }
            let mut host =
                run(i + 1, &|c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'));
            while host > 0 && matches!(chars[i + host], '.' | '-') {
                host -= 1;
            }
            let valid_host = host > 0
                && chars[i + 1..i + 1 + host]
                    .iter()
                    .collect::<String>()
                    .split('.')
                    .count()
                    >= 2
                && chars[i + host - 1].is_ascii_alphabetic();
            if start < i && valid_host {
                // Trim the already-written local part from the output.
                let local: String = chars[start..i].iter().collect();
                if out.ends_with(&local) {
                    let cut = out.len() - local.len();
                    out.truncate(cut);
                }
                out.push_str("[email]");
                removed.emails += 1;
                i = i + 1 + host;
                continue;
            }
        }
        // The workspace's own domain, bounded by non-word characters.
        if !domain.is_empty() && chars[i].is_ascii_alphabetic() && boundary_before(i) {
            let dl = domain.chars().count();
            if i + dl <= n {
                let slice: String = chars[i..i + dl].iter().collect();
                if slice.eq_ignore_ascii_case(domain) && boundary_after(i + dl) {
                    out.push_str("[domain]");
                    removed.domains += 1;
                    i += dl;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    (out, removed)
}

/// The cleaned file text for a template: strips the parts that never belong in
/// a template (embed origins and assistant settings), writes the app file and
/// removes emails, secrets, connection strings and the workspace domain.
fn clean_parts(mut parts: appfile::Parts, domain: &str) -> (String, Removed) {
    parts.assistant = None;
    parts.embed = None;
    let text = appfile::write(&parts);
    redact(&text, domain)
}

// ---------------------------------------------------------------- sample rows

fn sample_bytes(sample: &Value) -> usize {
    serde_json::to_string(sample)
        .map(|s| s.len())
        .unwrap_or(usize::MAX)
}

/// Sample rows are synthetic only: plain values on the app's own tables (never
/// a table bound to a map object), small, and free of emails, secrets,
/// connection strings and the workspace domain.
fn check_sample(tables: &Value, sample: &Value, domain: &str) -> Outcome<()> {
    let Some(sample_map) = sample.as_object() else {
        return Err(Error::bad("Sample rows must be an object of table names."));
    };
    if sample_map.is_empty() {
        return Ok(());
    }
    if sample_bytes(sample) > MAX_SAMPLE_BYTES {
        return Err(Error::bad(
            "Keep sample rows under 4 KB so a template stays small.",
        ));
    }
    for (table, rows) in sample_map {
        let Some(body) = tables.get(table) else {
            return Err(Error::bad_text(format!(
                "Sample rows name table \"{table}\", which the app does not declare."
            )));
        };
        if body.get("object").is_some_and(|o| !o.is_null()) {
            return Err(Error::bad_text(format!(
                "Table \"{table}\" uses a map object, so it cannot carry sample rows. Samples fill only the app's own tables."
            )));
        }
        let Some(list) = rows.as_array() else {
            return Err(Error::bad_text(format!(
                "Sample rows for \"{table}\" must be a list."
            )));
        };
        if list.len() > MAX_SAMPLE_ROWS {
            return Err(Error::bad_text(format!(
                "Keep sample rows for \"{table}\" to {MAX_SAMPLE_ROWS} or fewer."
            )));
        }
        let columns = body["columns"].as_object().cloned().unwrap_or_default();
        for (n, row) in list.iter().enumerate() {
            let Some(obj) = row.as_object() else {
                return Err(Error::bad_text(format!(
                    "Sample row {} of \"{table}\" must be an object.",
                    n + 1
                )));
            };
            for (key, value) in obj {
                if !columns.contains_key(key) {
                    return Err(Error::bad_text(format!(
                        "Sample row {} of \"{table}\" has \"{key}\", which is not a column. Columns: {}.",
                        n + 1,
                        columns.keys().cloned().collect::<Vec<_>>().join(", ")
                    )));
                }
                let ok = match value {
                    Value::String(text) => {
                        if text.chars().count() > 200 {
                            return Err(Error::bad_text(format!(
                                "Sample row {} of \"{table}\" has text over 200 characters.",
                                n + 1
                            )));
                        }
                        let found = private_data(text, domain);
                        if !found.is_empty() {
                            return Err(Error::bad_text(format!(
                                "Sample row {} of \"{table}\" must be synthetic: it contains {}. Replace it with made up values.",
                                n + 1,
                                found.join(" and ")
                            )));
                        }
                        true
                    }
                    Value::Number(_) | Value::Bool(_) | Value::Null => true,
                    _ => false,
                };
                if !ok {
                    return Err(Error::bad_text(format!(
                        "Sample row {} of \"{table}\" must use plain text, numbers or yes/no values.",
                        n + 1
                    )));
                }
            }
        }
    }
    Ok(())
}

/// The server function that loads a template's sample rows into the app's own
/// tables, one click from the app, the same way the starters do it.
fn sample_function(sample: &Value) -> Option<(String, Value)> {
    let map = sample.as_object()?;
    if map.is_empty() {
        return None;
    }
    let mut code = String::from("function (input, db) {\n");
    let mut first = true;
    for (table, rows) in map {
        let literal = rows.to_string().replace("</", "<\\/");
        let table_literal = table.replace('\'', "\\'");
        if first {
            code.push_str(&format!(
                "  if (db.list('{table_literal}', {{limit: 1}}).length) throw new Error('Sample rows are already loaded.');\n"
            ));
            first = false;
        }
        code.push_str(&format!(
            "  {literal}.forEach((row) => db.insert('{table_literal}', row));\n"
        ));
    }
    code.push_str("  return {loaded: true};\n}");
    Some(("load_sample".into(), json!({"ownerOnly": true, "code": code})))
}

// ---------------------------------------------------------------- manifest

/// What a template keeps of an app: bindings by object name, actions, which
/// functions only the owner may run, the row rule shape and the end condition
/// kind. No values, no rows.
fn manifest(parts: &appfile::Parts, row_rule: &str) -> Value {
    let mut bindings = Map::new();
    for (table, object, mode, _) in store::declared(&parts.tables) {
        bindings.insert(
            table,
            json!({"object": object, "access": if mode == store::Mode::Read { "read" } else { "write" }}),
        );
    }
    let owner_only: Vec<String> = parts
        .functions
        .as_object()
        .map(|m| {
            m.iter()
                .filter(|(_, f)| f["ownerOnly"] == true)
                .map(|(name, _)| name.clone())
                .collect()
        })
        .unwrap_or_default();
    json!({
        "bindings": Value::Object(bindings),
        "actions": parts.actions,
        "roles": {"ownerOnly": owner_only},
        "rowRule": {"kind": row_rule},
        "end": {"kind": "date"},
    })
}

/// Object names a template's tables bind to, in table order.
fn needed_objects(parts: &appfile::Parts) -> Vec<String> {
    let mut out = Vec::new();
    for (_, object, _, _) in store::declared(&parts.tables) {
        if !out.contains(&object) {
            out.push(object);
        }
    }
    out
}

// ---------------------------------------------------------------- rows

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let published: Option<i64> = row.get("published")?;
    let file: String = row.get("file")?;
    let sample: String = row.get("sample")?;
    let manifest: String = row.get("manifest")?;
    let objects = appfile::parse(&file)
        .map(|parts| needed_objects(&parts))
        .unwrap_or_default();
    let sample_count: Value = serde_json::from_str::<Value>(&sample)
        .ok()
        .and_then(|s| {
            s.as_object().map(|m| {
                Value::Object(
                    m.iter()
                        .map(|(k, v)| (k.clone(), json!(v.as_array().map(|a| a.len()).unwrap_or(0))))
                        .collect(),
                )
            })
        })
        .unwrap_or_else(|| json!({}));
    Ok(json!({
        "id": row.get::<_, String>("id")?,
        "kind": row.get::<_, String>("kind")?,
        "title": row.get::<_, String>("title")?,
        "description": row.get::<_, String>("description")?,
        "published": published.is_some(),
        "publishedAt": published,
        "createdAt": row.get::<_, i64>("created")?,
        "updatedAt": row.get::<_, i64>("updated")?,
        "manifest": serde_json::from_str::<Value>(&manifest).unwrap_or_else(|_| json!({})),
        "objects": objects,
        "sample": sample_count,
        "builtin": false,
    }))
}

fn find(conn: &Connection, id: &str) -> Outcome<Option<Value>> {
    Ok(conn
        .query_row(
            "SELECT * FROM market_templates WHERE id=?1",
            [id],
            read_row,
        )
        .optional()?)
}

/// A template's stored file and sample rows, checked for visibility.
fn load_visible(conn: &Connection, workspace: i64, id: &str) -> Outcome<(Value, String, Value)> {
    let row: Option<(i64, String, String, String)> = conn
        .query_row(
            "SELECT workspace,file,sample,manifest FROM market_templates WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((owner_workspace, file, sample, _)) = row else {
        return Err(Error::missing());
    };
    let visible: bool = conn.query_row(
        "SELECT published IS NOT NULL FROM market_templates WHERE id=?1",
        [id],
        |r| r.get(0),
    )?;
    if owner_workspace != workspace && !visible {
        return Err(Error::missing());
    }
    let summary = find(conn, id)?.ok_or_else(Error::missing)?;
    let sample: Value = serde_json::from_str(&sample).unwrap_or_else(|_| json!({}));
    Ok((summary, file, sample))
}

// ---------------------------------------------------------------- built-in stand-in

fn builtin_manifest() -> Value {
    json!({
        "gap": "The paid code reviewer is down. Pull requests are waiting for a review comment on the GitHub check.",
        "slot": {"kind": "github-check", "example": "github:<owner>/<repo>:review"},
        "until": {
            "kind": "recovery",
            "detail": "A date, or until the tool is back",
            "url": "https://www.githubstatus.com/api/v2/status.json"
        },
        "scorecard": {
            "shows": ["runs", "matched", "cost", "verdict"],
            "question": "What it did, what it cost, whether it was good enough"
        }
    })
}

fn builtin_sample() -> Value {
    json!({
        "reviews": [
            {"number": "101", "verdict": "request_changes", "summary": "The token check skips expired sessions.", "at": "2026-12-01T09:00"},
            {"number": "102", "verdict": "approve", "summary": "Small refactor, tests cover the new path.", "at": "2026-12-01T11:30"}
        ]
    })
}

/// The example stand-in as an app file. It uses only the GitHub tools that
/// already exist: the github.pulls feed, the github.pull read tool before the
/// review step, and the github.review write action that posts a review
/// comment on the pull request (the GitHub check).
fn builtin_file() -> String {
    let config = json!({
        "gap": "The paid code reviewer is down. Pull requests are waiting for a review comment on the GitHub check.",
        "slot": "github:<owner>/<repo>:review",
        "until": "A date, or until GitHub reports the tool is back",
        "scorecard": "What it did, what it cost, whether it was good enough"
    });
    let html = PAGE
        .replace("{{title}}", "Code review stand-in")
        .replace(
            "{{gap}}",
            "The paid code reviewer is down. This stand-in reviews pull requests and posts a review comment on the GitHub check.",
        )
        .replace("{{config}}", &config.to_string().replace("</", "<\\/"));
    let steps = json!([{
        "name": "review",
        "label": "Review the pull request",
        "kind": "record",
        "auto": false,
        "use": [
            {"tool": "github.pull", "with": {"number": "number"}},
            {"tool": "notes.read", "with": {}}
        ],
        "instruction": "You are standing in for the paid code reviewer while it is down. Read the pull request diff and the notes. Check correctness, safety and missing tests. Return a verdict, a one line summary and a review comment the author can act on.",
        "input": ["number", "title"],
        "output": {"verdict": ["approve", "request_changes"], "summary": "text", "comment": "long"}
    }]);
    let feeds = json!([{
        "name": "pulls",
        "label": "Open pull requests",
        "tool": "github.pulls",
        "with": {},
        "key": "number",
        "every": 120
    }]);
    let actions = json!([{
        "name": "post_review",
        "label": "Post review on the pull request",
        "tool": "github.review",
        "with": {"number": "number", "verdict": "review.verdict", "body": "review.comment"},
        "mode": "ask"
    }]);
    let tables = json!({
        "reviews": {"columns": {
            "number": {"type": "text", "required": true},
            "verdict": {"type": "text"},
            "summary": {"type": "text"},
            "at": {"type": "text"}
        }}
    });
    appfile::write(&appfile::Parts {
        title: "Code review stand-in".into(),
        html,
        steps,
        ai_limit: 200,
        tables,
        feeds,
        actions,
        ..Default::default()
    })
}

fn builtin_template() -> Value {
    let file = builtin_file();
    let parts = appfile::parse(&file).unwrap_or_default();
    json!({
        "id": STANDIN_ID,
        "kind": "standin",
        "title": "Code review stand-in",
        "description": "Posts a review comment on a pull request when the paid reviewer is down. Ends on a date, or when the tool is back.",
        "published": true,
        "publishedAt": Value::Null,
        "createdAt": 0,
        "updatedAt": 0,
        "manifest": builtin_manifest(),
        "objects": needed_objects(&parts),
        "sample": {"reviews": 2},
        "builtin": true,
    })
}

// ---------------------------------------------------------------- handlers

async fn list_workspace(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let workspace = owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT * FROM market_templates WHERE workspace=?1 ORDER BY updated DESC, rowid DESC",
        )?;
        let mut items = vec![builtin_template()];
        for row in stmt.query_map([workspace], read_row)? {
            items.push(row?);
        }
        Ok(Json(json!({"templates": items})))
    })
    .await
}

async fn list_gallery(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let workspace = owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT * FROM market_templates WHERE published IS NOT NULL ORDER BY published DESC, rowid DESC",
        )?;
        let mut items = vec![builtin_template()];
        for row in stmt.query_map([], read_row)? {
            let mut item = row?;
            // The public gallery shows the template, never who published it.
            let id = item["id"].as_str().unwrap_or("").to_owned();
            let mine: bool = conn
                .query_row(
                    "SELECT workspace=?1 FROM market_templates WHERE id=?2",
                    params![workspace, id],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(false);
            item["mine"] = json!(mine);
            items.push(item);
        }
        Ok(Json(json!({"templates": items})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    #[serde(default)]
    app_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    sample_rows: Option<Value>,
    #[serde(default)]
    confirm_synthetic: bool,
}

/// The canonical app file of a workspace app or project, read-only. Never
/// touches the app's saved rows or state.
fn source_file(conn: &Connection, workspace: i64, save: &Save) -> Outcome<(String, String, String)> {
    let (title, file, row_rule) = match (&save.app_id, &save.project_id) {
        (Some(app_id), None) => {
            let row: Option<(String, String, String, Option<String>)> = conn
                .query_row(
                    "SELECT title,html,snapshot,project FROM custom_apps WHERE id=?1 AND owner=?2",
                    params![app_id, workspace],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?;
            let Some((title, html, snapshot, project)) = row else {
                return Err(Error::missing());
            };
            let snap: Value = serde_json::from_str(&snapshot).unwrap_or_else(|_| json!({}));
            let row_rule = if snap["accessPlan"].is_object() {
                "assigned"
            } else {
                "link"
            };
            let mut from_project = None;
            if let Some(p) = project.as_deref().filter(|p| !p.is_empty()) {
                let owned: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND owner=?2)",
                    params![p, workspace],
                    |r| r.get(0),
                )?;
                if owned {
                    from_project = conn
                        .query_row(
                            "SELECT file FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
                            [p],
                            |r| r.get::<_, String>(0),
                        )
                        .optional()?;
                }
            }
            let file = match from_project {
                Some(file) => file,
                None => {
                    let parsed = appfile::parse(&html).ok();
                    let theme = parsed.as_ref().and_then(|p| p.theme.clone());
                    let (steps, ai_limit) = conn
                        .query_row(
                            "SELECT steps,ai_limit FROM live_apps WHERE app=?1",
                            [app_id],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                        )
                        .optional()?
                        .map(|(s, l)| (serde_json::from_str(&s).unwrap_or_else(|_| json!([])), l))
                        .unwrap_or((json!([]), crate::steps::DEFAULT_AI_LIMIT));
                    let parts = appfile::Parts {
                        title: title.clone(),
                        html: appfile::strip_blocks(&html),
                        server: snap["server"].as_str().unwrap_or("").to_owned(),
                        steps,
                        ai_limit,
                        theme,
                        tables: snap["tables"].clone(),
                        functions: snap["functions"].clone(),
                        ..Default::default()
                    };
                    appfile::write(&parts)
                }
            };
            (title, file, row_rule.to_owned())
        }
        (None, Some(project_id)) => {
            let title: String = conn
                .query_row(
                    "SELECT title FROM projects WHERE id=?1 AND owner=?2",
                    params![project_id, workspace],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            let file: String = conn
                .query_row(
                    "SELECT file FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
                    [project_id],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            (title, file, "link".to_owned())
        }
        _ => {
            return Err(Error::bad(
                "Save from one app or one project: send appId or projectId.",
            ));
        }
    };
    Ok((title, file, row_rule))
}

async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Save>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, time| {
        let workspace = owner(conn, &h)?;
        Ok(Json(save_template(conn, workspace, &input, time)?))
    })
    .await
}

/// The Close page's "Save as a template": save a closed app with its own title
/// when the request names none, so one click works.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AppTemplate {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    sample_rows: Option<Value>,
    #[serde(default)]
    confirm_synthetic: bool,
}

async fn save_app_template(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<AppTemplate>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, time| {
        let workspace = owner(conn, &h)?;
        let app_title: String = conn
            .query_row(
                "SELECT title FROM custom_apps WHERE id=?1 AND owner=?2",
                params![id, workspace],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        let title = input
            .title
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| app_title.clone());
        let description = input
            .description
            .map(|d| d.trim().to_owned())
            .filter(|d| !d.is_empty())
            .unwrap_or_else(|| format!("Saved from {app_title} when it closed."));
        let save = Save {
            app_id: Some(id),
            project_id: None,
            title,
            description,
            sample_rows: input.sample_rows,
            confirm_synthetic: input.confirm_synthetic,
        };
        Ok(Json(save_template(conn, workspace, &save, time)?))
    })
    .await
}

fn save_template(
    conn: &Connection,
    workspace: i64,
    input: &Save,
    time: i64,
) -> Outcome<Value> {
    {
        let title = input.title.trim().to_owned();
        label(&title)?;
        if title.chars().count() > MAX_TITLE {
            return Err(Error::bad("Keep the title to 120 characters."));
        }
        let description = input.description.trim().to_owned();
        if description.chars().count() > MAX_DESCRIPTION {
            return Err(Error::bad("Keep the description to 2,000 characters."));
        }
        let (_source_title, file, row_rule) = source_file(conn, workspace, input)?;
        let parts = appfile::parse(&file)?;
        let domain = own_domain(conn, workspace)?;
        let (cleaned, removed) = clean_parts(parts, &domain);
        let parsed = appfile::parse(&cleaned)?;
        let sample = match &input.sample_rows {
            None | Some(Value::Null) => json!({}),
            Some(rows) => {
                if rows.as_object().is_some_and(|m| m.is_empty()) {
                    json!({})
                } else {
                    if !input.confirm_synthetic {
                        return Err(Error::bad(
                            "Confirm the sample rows are made up before including them. Only synthetic rows belong in a template.",
                        ));
                    }
                    check_sample(&parsed.tables, rows, &domain)?;
                    rows.clone()
                }
            }
        };
        let manifest = manifest(&parsed, &row_rule);
        let id = token();
        let source = input
            .app_id
            .clone()
            .or_else(|| input.project_id.clone())
            .unwrap_or_default();
        conn.execute(
            "INSERT INTO market_templates(id,workspace,kind,title,description,file,sample,manifest,source,created,updated)
             VALUES(?1,?2,'app',?3,?4,?5,?6,?7,?8,?9,?9)",
            params![
                id,
                workspace,
                title,
                description,
                cleaned,
                sample.to_string(),
                manifest.to_string(),
                source,
                time
            ],
        )?;
        let view = find(conn, &id)?.ok_or_else(Error::internal)?;
        Ok(json!({"template": view, "removed": removed.to_value(), "cleaned": removed.any()}))
    }
}

fn require_owner(conn: &Connection, h: &HeaderMap) -> Outcome<members::Access> {
    let access = members::access(conn, h)?;
    if access.role != Role::Owner {
        return Err(Error::forbidden(
            "Your role in this workspace cannot do this. Ask a workspace owner.",
        ));
    }
    Ok(access)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Publish {
    id: String,
    title: String,
    description: String,
}

async fn publish(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Publish>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, time| {
        let access = require_owner(conn, &h)?;
        let title = input.title.trim().to_owned();
        label(&title)?;
        if title.chars().count() > MAX_TITLE {
            return Err(Error::bad("Keep the title to 120 characters."));
        }
        let description = input.description.trim().to_owned();
        if description.chars().count() < MIN_DESCRIPTION {
            return Err(Error::bad(
                "Write a description of at least 10 characters before publishing.",
            ));
        }
        if description.chars().count() > MAX_DESCRIPTION {
            return Err(Error::bad("Keep the description to 2,000 characters."));
        }
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT file,sample FROM market_templates WHERE id=?1 AND workspace=?2",
                params![input.id, access.workspace],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((file, sample_text)) = row else {
            return Err(Error::missing());
        };
        let sample: Value = serde_json::from_str(&sample_text).unwrap_or_else(|_| json!({}));
        let domain = own_domain(conn, access.workspace)?;
        // The no-data check: the file and the sample rows must be clean, and
        // the file must still be a valid app file with no rows of its own.
        let found = private_data(&file, &domain);
        if !found.is_empty() {
            return Err(Error::bad_text(format!(
                "This template still contains {}. Save it again from the app so the data is removed, then publish.",
                found.join(" and ")
            )));
        }
        let parsed = appfile::parse(&file)?;
        if parsed.tables.as_object().is_some_and(|tables| {
            tables.values().any(|t| t.get("rows").is_some())
        }) {
            return Err(Error::bad(
                "This template contains rows. Templates carry no record data.",
            ));
        }
        check_sample(&parsed.tables, &sample, &domain)?;
        conn.execute(
            "UPDATE market_templates SET title=?1, description=?2, published=?3, publisher=?4, updated=?3
             WHERE id=?5 AND workspace=?6",
            params![
                title,
                description,
                time,
                access.user,
                input.id,
                access.workspace
            ],
        )?;
        find(conn, &input.id)?.map(Json).ok_or_else(Error::missing)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ById {
    id: String,
}

async fn unpublish(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<ById>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, time| {
        let access = require_owner(conn, &h)?;
        let changed = conn.execute(
            "UPDATE market_templates SET published=NULL, publisher=NULL, updated=?1
             WHERE id=?2 AND workspace=?3",
            params![time, input.id, access.workspace],
        )?;
        if changed == 0 {
            return Err(Error::missing());
        }
        find(conn, &input.id)?.map(Json).ok_or_else(Error::missing)
    })
    .await
}

async fn remove(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<ById>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let access = require_owner(conn, &h)?;
        let count = conn.execute(
            "DELETE FROM market_templates WHERE id=?1 AND workspace=?2",
            params![input.id, access.workspace],
        )?;
        if count == 0 {
            return Err(Error::missing());
        }
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    id: String,
    /// Where to bind a needed object when the workspace's object has another
    /// name: template object name to workspace object name.
    #[serde(default)]
    objects: Option<Map<String, Value>>,
}

async fn open(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Open>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, time| {
        let workspace = owner(conn, &h)?;
        let (template, file, sample) = if input.id == STANDIN_ID {
            (
                builtin_template(),
                builtin_file(),
                builtin_sample(),
            )
        } else {
            load_visible(conn, workspace, &input.id)?
        };
        let title = template["title"].as_str().unwrap_or("Template").to_owned();
        let mut parts = appfile::parse(&file)?;
        let needed = needed_objects(&parts);
        let mut available: Vec<String> = conn
            .prepare("SELECT name FROM map_objects WHERE owner=?1 ORDER BY created, name")?
            .query_map([workspace], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        available.sort();
        let overrides = input.objects.unwrap_or_default();
        for (needed_name, target) in &overrides {
            let Some(target) = target.as_str() else {
                return Err(Error::bad(
                    "Map each object name to one of your own map objects.",
                ));
            };
            if !available.iter().any(|name| name == target) {
                return Err(Error::bad_text(format!(
                    "Your map has no object called \"{target}\" to bind \"{needed_name}\" to."
                )));
            }
        }
        let mut missing = Vec::new();
        let mut bound = Map::new();
        for name in &needed {
            let target = overrides
                .get(name)
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| available.iter().find(|o| *o == name).cloned());
            match target {
                Some(target) => {
                    bound.insert(name.clone(), json!(target));
                }
                None => missing.push(name.clone()),
            }
        }
        if !missing.is_empty() {
            return Ok(Json(json!({
                "opened": false,
                "missing": missing,
                "objects": available,
                "title": title,
                "bindings": bound,
            })));
        }
        // Bind the tables to the opener's own objects by name. No rows are
        // copied: a table bound to an object reads the opener's map store.
        let declared = store::declared(&parts.tables);
        if let Some(tables) = parts.tables.as_object_mut() {
            for (table, object, _, _) in declared {
                if let Some(target) = bound.get(&object).and_then(Value::as_str)
                    && let Some(body) = tables.get_mut(&table).and_then(Value::as_object_mut)
                {
                    body.insert("object".into(), json!(target));
                }
            }
        }
        // Sample rows load only into the app's own tables, on one click, and
        // only when the template does not already bring its own function.
        if let Some((name, function)) = sample_function(&sample) {
            let mut map = parts.functions.as_object().cloned().unwrap_or_default();
            if !map.contains_key(&name) && map.len() < crate::tables::MAX_FUNCTIONS {
                map.insert(name, function);
                parts.functions = Value::Object(map);
            }
        }
        let opened = appfile::write(&parts);
        appfile::parse(&opened)?;
        let (project_id, project) = projects::new_project(
            conn,
            workspace,
            &title,
            &opened,
            "Opened from a template",
            "You",
            time,
        )?;
        Ok(Json(json!({
            "opened": true,
            "project": project,
            "projectId": project_id,
            "title": title,
            "bindings": bound,
        })))
    })
    .await
}

/// The page of the Code review stand-in. Light and dark from the host theme.
const PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
:root{--background:var(--untl-background,#ffffff);--foreground:var(--untl-text,#1b1a17);--card:var(--untl-surface,#ffffff);--primary:var(--untl-accent,#1c5a43);--primary-foreground:#ffffff;--muted:color-mix(in oklab,var(--foreground) 5%,var(--background));--muted-foreground:color-mix(in oklab,var(--foreground) 62%,var(--background));--border:color-mix(in oklab,var(--foreground) 12%,var(--background));--destructive:#c0392b;--radius:var(--untl-radius,12px);--font:var(--untl-font,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--background:oklch(.16 .004 286);--foreground:oklch(.96 .003 286);--card:oklch(.2 .005 286);--destructive:oklch(.65 .19 25);color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:color-mix(in oklab,var(--foreground) 2.5%,var(--background));color:var(--foreground);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
main{max-width:880px;margin:0 auto;padding:32px 20px 48px;display:grid;gap:20px}
header h1{font-size:24px;line-height:1.2;font-weight:600;letter-spacing:-.02em;margin:0}
header p{margin:6px 0 0;color:var(--muted-foreground)}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:20px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}
dt{color:var(--muted-foreground)}
dd{margin:0}
h2{font-size:15px;font-weight:600;margin:0 0 12px}
.wrap{overflow-x:auto;border:1px solid var(--border);border-radius:calc(var(--radius) * .7)}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:0 12px;border-bottom:1px solid var(--border)}
th{height:40px;font-size:12px;font-weight:500;color:var(--muted-foreground);background:var(--muted)}
td{height:44px}
tbody tr:last-child td{border-bottom:0}
.muted{color:var(--muted-foreground)}
button{font:inherit;font-size:14px;font-weight:500;height:34px;padding:0 14px;border-radius:calc(var(--radius) * .7);border:1px solid var(--border);background:var(--card);color:var(--foreground);cursor:pointer}
button:hover{background:var(--muted)}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.err{margin:0;padding:10px 12px;border-radius:calc(var(--radius) * .7);color:var(--destructive);background:color-mix(in oklab,var(--destructive) 8%,var(--card))}
.ok{margin:0;padding:10px 12px;border-radius:calc(var(--radius) * .7);background:color-mix(in oklab,var(--primary) 10%,var(--card))}
.empty{padding:24px;border:1px dashed var(--border);border-radius:calc(var(--radius) * .7);text-align:center}
@media (max-width:480px){main{padding:20px 12px 32px}.card{padding:16px}}
</style>
</head>
<body>
<main>
<header>
<h1>{{title}}</h1>
<p>{{gap}}</p>
</header>
<section class="card" aria-label="Contract">
<dl>
<dt>Slot</dt><dd id="slot"></dd>
<dt>Until</dt><dd id="until"></dd>
<dt>Scorecard</dt><dd id="scorecard"></dd>
</dl>
</section>
<p id="note" role="status" hidden></p>
<section class="card">
<h2>Open pull requests</h2>
<div id="pulls" aria-live="polite"><p class="muted">Loading pull requests...</p></div>
</section>
<section class="card">
<h2>What it did</h2>
<div id="reviews" aria-live="polite"><p class="muted">No reviews yet.</p></div>
</section>
</main>
<script>
(function () {
  const cfg = {{config}};
  document.getElementById('slot').textContent = cfg.slot;
  document.getElementById('until').textContent = cfg.until;
  document.getElementById('scorecard').textContent = cfg.scorecard;
  const note = document.getElementById('note');
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const R = window.untl && window.untl.records;
  const T = window.untl && window.untl.tables;
  if (!R) {
    note.hidden = false;
    note.className = 'muted';
    note.textContent = 'Publish this app from Studio and connect GitHub. The feed, the review step and the review action are already declared.';
    document.getElementById('pulls').innerHTML = '';
    return;
  }
  let records = [];
  function say(text, bad) {
    note.hidden = !text;
    note.className = text ? (bad ? 'err' : 'ok') : '';
    note.textContent = text || '';
  }
  function drawPulls() {
    const root = document.getElementById('pulls');
    if (!records.length) {
      root.innerHTML = '<div class="empty"><p>No open pull requests yet.</p><p class="muted">Connect GitHub in Studio, then the feed fills this list every two minutes.</p></div>';
      return;
    }
    root.innerHTML = '<div class="wrap"><table><thead><tr><th>Pull request</th><th>Verdict</th><th></th></tr></thead><tbody>' +
      records.map((r) => {
        const f = r.fields || {};
        const out = r.ai && r.ai.review && r.ai.review.status === 'done' ? r.ai.review.output : null;
        const verdict = out && out.verdict ? esc(out.verdict) : '<span class="muted">Not reviewed</span>';
        return '<tr><td>#' + esc(f.number) + ' ' + esc(f.title) + '</td><td>' + verdict + '</td><td class="row">' +
          '<button data-review="' + esc(r.id) + '">Review</button>' +
          '<button class="primary" data-post="' + esc(r.id) + '">Post review comment</button></td></tr>';
      }).join('') + '</tbody></table></div>';
    root.querySelectorAll('[data-review]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        say('Reviewing pull request...', false);
        try { await R.run('review', b.dataset.review); say('Review ready. Post it to the GitHub check when you agree.', false); }
        catch (e) { say(e && e.message ? e.message : 'The review did not finish.', true); }
        b.disabled = false;
      };
    });
    root.querySelectorAll('[data-post]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try { await window.untl.act('post_review', b.dataset.post); say('Review comment posted on the pull request.', false); }
        catch (e) { say(e && e.message ? e.message : 'The review comment was not posted.', true); }
        b.disabled = false;
      };
    });
  }
  async function drawReviews() {
    if (!T) return;
    const root = document.getElementById('reviews');
    try {
      const rows = await T.read('reviews');
      if (!rows.length) {
        root.innerHTML = '<div class="empty"><p>No reviews logged yet.</p><p class="muted">Load two sample rows to see the scorecard.</p><button id="sample">Load sample reviews</button></div>';
      } else {
        root.innerHTML = '<div class="wrap"><table><thead><tr><th>Pull request</th><th>Verdict</th><th>Summary</th><th>When</th></tr></thead><tbody>' +
          rows.map((r) => '<tr><td>#' + esc(r.number) + '</td><td>' + esc(r.verdict) + '</td><td>' + esc(r.summary) + '</td><td>' + esc(r.at) + '</td></tr>').join('') +
          '</tbody></table></div>';
      }
      const s = root.querySelector('#sample');
      if (s) s.onclick = async () => { try { await T.call('load_sample', {}); await drawReviews(); } catch (e) { say(e && e.message ? e.message : 'Sample rows were not loaded.', true); } };
    } catch (e) {
      root.innerHTML = '<p class="muted">Reviews show here once the app is published.</p>';
    }
  }
  R.onChange((list) => { records = list; drawPulls(); });
  drawReviews();
})();
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::router, db::Database, model::token};
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, header},
    };
    use serde_json::{Value, json};
    use std::path::PathBuf;
    use tower::ServiceExt;

    struct Fixture {
        path: PathBuf,
        db: Database,
        app: Router,
    }
    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from("target")
                .join(format!("test-{}", token()))
                .join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self {
                app: router(db.clone(), path.with_extension("dist")),
                db,
                path,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(self.path.parent().unwrap()).unwrap();
        }
    }

    async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
        let req = if body.is_null() {
            Request::get(path)
        } else {
            Request::post(path)
        }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn signup_as(app: &Router, name: &str, email: &str) -> String {
        let req = Request::post("/api/signup")
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"name":name,"email":email,"password":"test-password"}).to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        cookie.split(';').next().unwrap().into()
    }

    async fn signup(app: &Router, name: &str) -> String {
        signup_as(app, name, &format!("{name}@example.test")).await
    }

    async fn user_id(app: &Router, cookie: &str) -> i64 {
        let (_, out) = call(app, cookie, "/api/workspaces", Value::Null).await;
        out["workspaces"][0]["id"].as_i64().unwrap()
    }

    /// Owner invites `name` with `role`; `name` signs up and accepts.
    async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
        let (code, out) = call(
            app,
            owner,
            "/api/members/invite",
            json!({"email":format!("{name}@example.test"),"role":role}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let link = out["token"].as_str().unwrap().to_owned();
        let member = signup(app, name).await;
        let (code, out) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        member
    }

    const HTML: &str = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Customer desk</title>\n</head>\n<body>\n<h1>Customer desk</h1>\n<p>Contact sales@acme-corp.test or visit https://acme-corp.test/portal</p>\n</body>\n</html>";

    fn app_file(html: &str, server: &str, with_object: bool) -> String {
        let mut tables = json!({
            "notes": {"columns": {"body": {"type": "text", "required": true}}}
        });
        if with_object {
            tables["customers"] = json!({
                "object": "customer",
                "columns": {"name": {"type": "text", "required": true}, "email": {"type": "text"}}
            });
        }
        let functions = json!({
            "score": {"ownerOnly": true, "code": "function (input, db) { return {ok: true}; }"}
        });
        appfile::write(&appfile::Parts {
            title: "Customer desk".into(),
            html: html.into(),
            server: server.into(),
            steps: json!([]),
            ai_limit: 200,
            tables,
            functions,
            ..Default::default()
        })
    }

    async fn template_row(db: &Database, id: &str) -> (String, String) {
        let id = id.to_owned();
        db.transact(move |conn, _| {
            Ok(conn.query_row(
                "SELECT file,sample FROM market_templates WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .await
        .unwrap()
    }

    #[test]
    fn redaction_removes_live_keys_jwts_slack_hooks_and_query_keys() {
        // Built from parts so no scanner mistakes the fixture for a real key.
        let tail = "abcdefghijKLMNOP0123456789";
        let text = [
            format!("stripe {}{tail}", "sk_live_"),
            format!("restricted {}{tail}", "rk_live_"),
            format!("google {}{tail}{tail}", "AIza"),
            format!("hubspot {}{}-2222-3333-4444-{}", "pat-na1-", "1".repeat(8), "5".repeat(12)),
            format!("jwt {}J9.{}In0.{tail}", "eyJhbGciOiJIUzI1Ni", "eyJzdWIiOiIxMjM0NTY3ODkw"),
            format!("hook {}T000/B000/{tail}", "https://hooks.slack.com/services/"),
            format!("url https://api.example.test/v1?{}{tail}", "api_key="),
        ]
        .join("\n");
        let (out, removed) = redact(&text, "");
        for secret in ["sk_live_", "rk_live_", "AIza", "pat-na1-", "eyJhbGci", "hooks.slack.com/services/T000", "abcdefghijKLMNOP"] {
            assert!(!out.contains(secret), "{secret} left in {out}");
        }
        assert!(removed.secrets >= 7, "{out}");
    }

    #[test]
    fn redaction_removes_emails_secrets_connections_and_the_workspace_domain() {
        let text = "Contact sales@acme-corp.test, open https://acme-corp.test/portal, key ghp_ABCDEFGHIJKLMNOPQRSTUV0123456789, db postgres://user:hunter2@db.internal/app, token aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let (out, removed) = redact(text, "acme-corp.test");
        assert!(!out.contains("sales@acme-corp.test"), "{out}");
        assert!(!out.contains("acme-corp.test"), "{out}");
        assert!(!out.contains("ghp_"), "{out}");
        assert!(!out.contains("hunter2"), "{out}");
        assert!(!out.contains("aaaaaaaaaaaaaaaa"), "{out}");
        assert_eq!(removed.emails, 1);
        assert_eq!(removed.secrets, 2);
        assert_eq!(removed.connections, 1);
        assert!(removed.domains >= 1);
        let (hidden, userinfo) = redact("see https://bot:s3cret@internal.acme-corp.test/hook", "acme-corp.test");
        assert!(!hidden.contains("s3cret") && !hidden.contains("internal"), "{hidden}");
        assert_eq!(userinfo.connections, 1);
        assert_eq!(userinfo.domains, 0);
        assert!(out.contains("[email]") && out.contains("[domain]"));
        // A public example domain is left alone.
        let (clean, none) = redact("see https://example.com/help", "acme-corp.test");
        assert_eq!(clean, "see https://example.com/help");
        assert!(!none.any());
    }

    #[test]
    fn builtin_standin_is_a_valid_app_file_using_existing_github_tools() {
        let file = builtin_file();
        let parts = appfile::parse(&file).unwrap();
        assert_eq!(parts.title, "Code review stand-in");
        let tools: Vec<&str> = parts.actions.as_array().unwrap().iter()
            .map(|a| a["tool"].as_str().unwrap()).collect();
        assert_eq!(tools, vec!["github.review"]);
        let feeds: Vec<&str> = parts.feeds.as_array().unwrap().iter()
            .map(|f| f["tool"].as_str().unwrap()).collect();
        assert_eq!(feeds, vec!["github.pulls"]);
        let manifest = builtin_manifest();
        for key in ["gap", "slot", "until", "scorecard"] {
            assert!(manifest.get(key).is_some(), "{key}");
        }
    }

    #[tokio::test]
    async fn saved_template_strips_rows_secrets_emails_and_domains() {
        let fx = Fixture::new();
        let alice = signup_as(&fx.app, "alice", "alice@acme-corp.test").await;
        let alice_id = user_id(&fx.app, &alice).await;
        let server = "const key = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWX0123456789';\nconst url = 'postgres://user:hunter2@db.internal/app';\nfunction handle() { return {}; }";
        let file = app_file(HTML, server, true);
        let (code, out) = call(&fx.app, &alice, "/api/projects", json!({"title":"Customer desk","file":file})).await;
        assert_eq!(code, 200, "{out}");
        let project = out["project"]["id"].as_str().unwrap().to_owned();

        // Sample rows need the owner's confirmation and must be synthetic.
        let sample = json!({"notes": [{"body": "Follow up about the renewal."}]});
        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "projectId": project, "title": "Customer desk template",
            "sampleRows": sample, "confirmSynthetic": false
        })).await;
        assert_eq!(code, 400, "{out}");
        let bad_sample = json!({"notes": [{"body": "Email leak@customer.io"}]});
        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "projectId": project, "title": "Customer desk template",
            "sampleRows": bad_sample, "confirmSynthetic": true
        })).await;
        assert_eq!(code, 400, "{out}");
        // Sample rows never go on a table bound to a map object.
        let object_sample = json!({"customers": [{"name": "Northwind"}]});
        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "projectId": project, "title": "Customer desk template",
            "sampleRows": object_sample, "confirmSynthetic": true
        })).await;
        assert_eq!(code, 400, "{out}");

        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "projectId": project, "title": "Customer desk template",
            "description": "A desk for customers.", "sampleRows": sample, "confirmSynthetic": true
        })).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["cleaned"], true);
        assert!(out["removed"]["emails"].as_u64().unwrap() >= 1);
        assert!(out["removed"]["secrets"].as_u64().unwrap() >= 1);
        assert!(out["removed"]["connections"].as_u64().unwrap() >= 1);
        let id = out["template"]["id"].as_str().unwrap().to_owned();
        assert_eq!(out["template"]["published"], false);
        let manifest = &out["template"]["manifest"];
        assert_eq!(manifest["bindings"]["customers"]["object"], "customer");
        assert_eq!(manifest["roles"]["ownerOnly"], json!(["score"]));
        assert_eq!(manifest["rowRule"]["kind"], "link");
        assert_eq!(manifest["end"]["kind"], "date");

        let (stored_file, stored_sample) = template_row(&fx.db, &id).await;
        for forbidden in [
            "sales@acme-corp.test",
            "acme-corp.test",
            "ghp_",
            "hunter2",
            "postgres://",
        ] {
            assert!(!stored_file.contains(forbidden), "{forbidden} in {stored_file}");
            assert!(!stored_sample.contains(forbidden), "{forbidden} in {stored_sample}");
        }
        assert!(stored_file.contains("[email]"));
        assert!(stored_file.contains("[domain]"));
        assert!(stored_file.contains("[removed]"));
        // The manifest keeps the shape, not the data.
        assert!(stored_file.contains("\"object\": \"customer\""));
        assert!(stored_sample.contains("Follow up about the renewal."));

        // Saving from a launched app with saved rows never copies the rows.
        let app_id = token();
        let snapshot = json!({
            "data": {"customers": [{"name": "Secret Customer Row"}]},
            "links": [],
            "tables": {"customers": {"object": "customer", "columns": {"name": {"type": "text"}}}},
            "accessPlan": {"sourceId": "s", "assignments": [{"member": "m", "label": "Maya", "deadline": 1}]}
        });
        let saved_db = fx.db.clone();
        let app_id_saved = app_id.clone();
        let alice_for_save = alice_id;
        saved_db
            .transact(move |conn, now| {
                conn.execute(
                    "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access,version,state) VALUES(?1,?2,'Desk',?3,?4,?5,?6,NULL,0,'{}')",
                    params![app_id_saved, alice_for_save, HTML, snapshot.to_string(), now, now + 120_000],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "appId": app_id, "title": "Desk from app"
        })).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["template"]["manifest"]["rowRule"]["kind"], "assigned");
        let id = out["template"]["id"].as_str().unwrap().to_owned();
        let (stored_file, _) = template_row(&fx.db, &id).await;
        assert!(!stored_file.contains("Secret Customer Row"));
        assert!(!stored_file.contains("sales@acme-corp.test"));
    }

    #[tokio::test]
    async fn publishing_requires_owner_and_passes_the_no_data_check() {
        let fx = Fixture::new();
        let alice = signup_as(&fx.app, "alice", "alice@acme-corp.test").await;
        let builder = join(&fx.app, &alice, "bella", "builder").await;
        let viewer = join(&fx.app, &alice, "vera", "viewer").await;
        let bob = signup_as(&fx.app, "bob", "bob@other.test").await;

        let file = app_file(HTML, "", true);
        let (code, out) = call(&fx.app, &alice, "/api/projects", json!({"title":"Customer desk","file":file})).await;
        assert_eq!(code, 200, "{out}");
        let project = out["project"]["id"].as_str().unwrap().to_owned();
        // A builder may save a workspace template.
        let (code, out) = call(&fx.app, &builder, "/api/market/save", json!({
            "projectId": project, "title": "Desk template", "description": "A desk for customers."
        })).await;
        assert_eq!(code, 200, "{out}");
        let id = out["template"]["id"].as_str().unwrap().to_owned();
        // A viewer may neither save nor open.
        let (code, _) = call(&fx.app, &viewer, "/api/market/save", json!({
            "projectId": project, "title": "Viewer template"
        })).await;
        assert_eq!(code, 403);
        let (code, _) = call(&fx.app, &viewer, "/api/market/open", json!({"id": id})).await;
        assert_eq!(code, 403);

        // Publishing is owner-only, and needs a title and a description.
        let (code, _) = call(&fx.app, &viewer, "/api/market/publish", json!({
            "id": id, "title": "Desk", "description": "A desk for customers."
        })).await;
        assert_eq!(code, 403);
        let (code, _) = call(&fx.app, &builder, "/api/market/publish", json!({
            "id": id, "title": "Desk", "description": "A desk for customers."
        })).await;
        assert_eq!(code, 403);
        let (code, out) = call(&fx.app, &alice, "/api/market/publish", json!({
            "id": id, "title": "Desk", "description": ""
        })).await;
        assert_eq!(code, 400, "{out}");
        let (code, out) = call(&fx.app, &alice, "/api/market/publish", json!({
            "id": id, "title": "  ", "description": "A desk for customers."
        })).await;
        assert_eq!(code, 400, "{out}");

        // The no-data check refuses a template that still carries an email.
        let dirty = token();
        let dirty_id = dirty.clone();
        let alice_workspace = user_id(&fx.app, &alice).await;
        fx.db
            .transact(move |conn, now| {
                conn.execute(
                    "INSERT INTO market_templates(id,workspace,kind,title,description,file,sample,manifest,created,updated) VALUES(?1,?2,'app','Leaky','Leaky template',?3,'{}','{}',?4,?4)",
                    params![dirty_id, alice_workspace, app_file(HTML, "", false), now],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let (code, out) = call(&fx.app, &alice, "/api/market/publish", json!({
            "id": dirty, "title": "Leaky", "description": "A leaky template."
        })).await;
        assert_eq!(code, 400, "{out}");
        let (_, gallery) = call(&fx.app, &bob, "/api/market/gallery", Value::Null).await;
        assert!(!gallery["templates"].as_array().unwrap().iter().any(|t| t["id"] == dirty.as_str()));

        // The clean template publishes and shows in another workspace's gallery.
        let (code, out) = call(&fx.app, &alice, "/api/market/publish", json!({
            "id": id, "title": "Customer desk", "description": "A desk for customers with notes."
        })).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["published"], true);
        let (_, gallery) = call(&fx.app, &bob, "/api/market/gallery", Value::Null).await;
        let item = gallery["templates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id.as_str())
            .unwrap();
        assert_eq!(item["title"], "Customer desk");
        assert_eq!(item["mine"], false);
        assert!(item.get("workspace").is_none() && item.get("publisher").is_none());
        // Another workspace's private listing does not show it.
        let (_, bob_list) = call(&fx.app, &bob, "/api/market/templates", Value::Null).await;
        assert!(!bob_list["templates"].as_array().unwrap().iter().any(|t| t["id"] == id.as_str()));
        // Unpublish takes it out of the gallery again.
        let (code, out) = call(&fx.app, &alice, "/api/market/unpublish", json!({"id": id})).await;
        assert_eq!(code, 200, "{out}");
        let (_, gallery) = call(&fx.app, &bob, "/api/market/gallery", Value::Null).await;
        assert!(!gallery["templates"].as_array().unwrap().iter().any(|t| t["id"] == id.as_str()));
    }

    #[tokio::test]
    async fn opening_a_template_binds_own_objects_and_copies_no_data() {
        let fx = Fixture::new();
        let alice = signup_as(&fx.app, "alice", "alice@acme-corp.test").await;
        let bob = signup_as(&fx.app, "bob", "bob@other.test").await;
        let bob_id = user_id(&fx.app, &bob).await;
        let file = app_file(HTML, "", true);
        let (code, out) = call(&fx.app, &alice, "/api/projects", json!({"title":"Customer desk","file":file})).await;
        assert_eq!(code, 200, "{out}");
        let project = out["project"]["id"].as_str().unwrap().to_owned();
        let (code, out) = call(&fx.app, &alice, "/api/market/save", json!({
            "projectId": project, "title": "Customer desk template",
            "description": "A desk for customers.",
            "sampleRows": {"notes": [{"body": "Follow up about the renewal."}]},
            "confirmSynthetic": true
        })).await;
        assert_eq!(code, 200, "{out}");
        let id = out["template"]["id"].as_str().unwrap().to_owned();

        // A private template of another workspace cannot be opened or seen.
        let (code, _) = call(&fx.app, &bob, "/api/market/open", json!({"id": id})).await;
        assert_eq!(code, 404);
        let (_, bob_list) = call(&fx.app, &bob, "/api/market/templates", Value::Null).await;
        assert!(!bob_list["templates"].as_array().unwrap().iter().any(|t| t["id"] == id.as_str()));

        let (code, _) = call(&fx.app, &alice, "/api/market/publish", json!({
            "id": id, "title": "Customer desk", "description": "A desk for customers with notes."
        })).await;
        assert_eq!(code, 200);

        // Bob has no "customer" object yet: opening asks for it.
        let (code, out) = call(&fx.app, &bob, "/api/market/open", json!({"id": id})).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["opened"], false);
        assert_eq!(out["missing"], json!(["customer"]));

        // Bob creates his own customer object, with his own row.
        let bob_for_db = bob_id;
        fx.db
            .transact(move |conn, now| {
                conn.execute(
                    "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(?1,'customer','{\"name\":{\"type\":\"text\"}}',?2,?2)",
                    params![bob_for_db, now],
                )?;
                crate::store::seed_object(
                    conn,
                    bob_for_db,
                    "customer",
                    &Map::from_iter([("name".to_owned(), json!({"type": "text"}))]),
                    &[json!({"name": "Bob Own Row"})],
                    now,
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let (code, out) = call(&fx.app, &bob, "/api/market/open", json!({"id": id})).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["opened"], true);
        assert_eq!(out["bindings"]["customer"], "customer");
        let project_id = out["projectId"].as_str().unwrap().to_owned();
        let (code, project_view) = call(&fx.app, &bob, &format!("/api/projects/{project_id}/versions/1"), Value::Null).await;
        assert_eq!(code, 200, "{project_view}");
        let opened_file = project_view["file"].as_str().unwrap();
        let parts = appfile::parse(opened_file).unwrap();
        assert_eq!(parts.tables["customers"]["object"], "customer");
        // The sample rows load only into the app's own table, on one click.
        assert!(parts.functions.get("load_sample").is_some());
        assert!(parts.functions["load_sample"]["code"].as_str().unwrap().contains("notes"));
        assert!(!parts.functions["load_sample"]["code"].as_str().unwrap().contains("customers"));
        // No rows were copied into Bob's workspace: only his own seeded row exists.
        let bob_for_db = bob_id;
        let rows: i64 = fx
            .db
            .transact(move |conn, _| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM app_rows WHERE app=?1 AND tbl='customer'",
                    [crate::store::key_of(bob_for_db)],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(rows, 1);
        let bob_for_db = bob_id;
        let notes_rows: i64 = fx
            .db
            .transact(move |conn, _| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM app_rows WHERE app=?1 AND tbl='notes'",
                    [crate::store::key_of(bob_for_db)],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(notes_rows, 0);
        assert!(!opened_file.contains("Bob Own Row"));

        // Opening with an object mapping binds to the chosen workspace object.
        let bob_for_db = bob_id;
        fx.db
            .transact(move |conn, now| {
                conn.execute(
                    "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(?1,'account','{\"name\":{\"type\":\"text\"}}',?2,?2)",
                    params![bob_for_db, now],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let (code, out) = call(&fx.app, &bob, "/api/market/open", json!({
            "id": id, "objects": {"customer": "account"}
        })).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["opened"], true);
        assert_eq!(out["bindings"]["customer"], "account");
        let mapped = out["projectId"].as_str().unwrap().to_owned();
        let (_, view) = call(&fx.app, &bob, &format!("/api/projects/{mapped}/versions/1"), Value::Null).await;
        let parts = appfile::parse(view["file"].as_str().unwrap()).unwrap();
        assert_eq!(parts.tables["customers"]["object"], "account");
        // A mapping to an object Bob does not have is refused.
        let (code, _) = call(&fx.app, &bob, "/api/market/open", json!({
            "id": id, "objects": {"customer": "nope"}
        })).await;
        assert_eq!(code, 400);

        // The built-in stand-in opens as a draft with the GitHub review action.
        let (code, out) = call(&fx.app, &bob, "/api/market/open", json!({"id": STANDIN_ID})).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["opened"], true);
        let standin_project = out["projectId"].as_str().unwrap().to_owned();
        let (_, view) = call(&fx.app, &bob, &format!("/api/projects/{standin_project}/versions/1"), Value::Null).await;
        let parts = appfile::parse(view["file"].as_str().unwrap()).unwrap();
        assert_eq!(parts.actions[0]["tool"], "github.review");
        assert_eq!(parts.feeds[0]["tool"], "github.pulls");
    }
}
