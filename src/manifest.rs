//! The app manifest (`untl.json`): the app as code. One strict JSON file names
//! the app, its entry HTML (or files), the map objects and fields it reads, the
//! actions it may call, who may sign in, the row rule and the end condition.
//! Schema: docs/manifest.md. `GET /api/apps/{id}/manifest` exports it for any app.
use crate::api::{Error, Outcome, owner};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub const VERSION: i64 = 1;
pub const MAX_NAME: usize = 120;
pub const MAX_HTML_BYTES: usize = 1_000_000;
pub const MAX_FILES: usize = 64;
pub const MAX_FILES_BYTES: usize = 1_000_000;
pub const MAX_DATA: usize = crate::tables::MAX_TABLES;
pub const MAX_FIELDS: usize = crate::tables::MAX_COLUMNS;
pub const MAX_ACTIONS: usize = crate::tables::MAX_FUNCTIONS;
pub const MAX_LABEL: usize = 40;
pub const MAX_CODE: usize = crate::tables::MAX_CODE_BYTES;
pub const MAX_PATH: usize = 200;
pub const MAX_EMAILS: usize = 200;
const MANIFEST_EXTS: [&str; 7] = ["html", "htm", "css", "js", "mjs", "json", "svg"];

#[derive(Clone, Debug, PartialEq)]
pub struct Binding {
    pub object: String,
    pub fields: Vec<String>,
    pub access: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Action {
    pub name: String,
    pub label: String,
    pub owner_only: bool,
    pub code: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Manifest {
    pub name: String,
    pub html: Option<String>,
    /// Entry path and the files it sits in, for a manifest that names files.
    pub files: Option<(String, BTreeMap<String, String>)>,
    pub data: Vec<Binding>,
    pub actions: Vec<Action>,
    pub sign_in: Value,
    pub row_rule: Value,
    pub until: i64,
}

fn bad(message: impl Into<String>) -> Error {
    Error::bad_text(message.into())
}

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= crate::tables::MAX_NAME
        && name.as_bytes()[0].is_ascii_lowercase()
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// A relative path inside an import: `/` separators, no `..`, no absolute
/// path, no backslash, no control characters, at most 200 characters.
pub fn safe_path(path: &str) -> bool {
    if path.is_empty() || path.len() > MAX_PATH || path.starts_with('/') || path.ends_with('/') {
        return false;
    }
    if path
        .chars()
        .any(|c| c.is_control() || c == '\\' || c == ':' || !c.is_ascii())
    {
        return false;
    }
    path.split('/').all(|part| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && !part.starts_with('~')
            && part.bytes().all(|b| (0x20..0x7f).contains(&b))
    })
}

fn extension(path: &str) -> String {
    path.rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn keys_only(map: &Map<String, Value>, allowed: &[&str], key: &str) -> Outcome<()> {
    for name in map.keys() {
        if !allowed.contains(&name.as_str()) {
            return Err(bad(format!(
                "Unknown key \"{key}.{name}\". Allowed keys: {}.",
                allowed.join(", ")
            )));
        }
    }
    Ok(())
}

fn text(value: &Value, key: &str, max: usize) -> Outcome<String> {
    let Some(text) = value.as_str() else {
        return Err(bad(format!("{key} must be text.")));
    };
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > max || trimmed.chars().any(char::is_control)
    {
        return Err(bad(format!(
            "{key} must be 1 to {max} characters of plain text."
        )));
    }
    Ok(trimmed.to_owned())
}

fn email_address(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    let (user, domain) = email.split_once('@')?;
    let labels = domain.split('.').count() >= 2
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    (email.len() <= 254
        && !user.is_empty()
        && !domain.contains('@')
        && labels
        && !email.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then_some(email)
}

/// Who may sign in: anyone with an email, one email domain, or listed emails.
/// The same shape as the own-domain sign-in plan in site.rs.
pub fn parse_sign_in(value: &Value) -> Outcome<Value> {
    let Some(map) = value.as_object() else {
        return Err(bad(
            "roles.signIn must be an object with a mode: open, domain or emails.",
        ));
    };
    match map.get("mode").and_then(Value::as_str) {
        Some("open") => {
            keys_only(map, &["mode"], "roles.signIn")?;
            Ok(json!({"mode": "open"}))
        }
        Some("domain") => {
            keys_only(map, &["mode", "domain"], "roles.signIn")?;
            let domain = map
                .get("domain")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .trim_start_matches('@')
                .to_ascii_lowercase();
            let valid = domain.len() <= 253
                && domain.split('.').count() >= 2
                && domain.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                });
            if !valid {
                return Err(bad("roles.signIn.domain must be an email domain such as example.com."));
            }
            Ok(json!({"mode": "domain", "domain": domain}))
        }
        Some("emails") => {
            keys_only(map, &["mode", "emails"], "roles.signIn")?;
            let Some(list) = map.get("emails").and_then(Value::as_array) else {
                return Err(bad("roles.signIn.emails must be a list of email addresses."));
            };
            let mut emails: Vec<String> = Vec::new();
            for item in list {
                let email = item
                    .as_str()
                    .and_then(email_address)
                    .ok_or_else(|| bad("Check each email in roles.signIn.emails."))?;
                if !emails.contains(&email) {
                    emails.push(email);
                }
            }
            if emails.is_empty() || emails.len() > MAX_EMAILS {
                return Err(bad(format!(
                    "roles.signIn.emails must list 1 to {MAX_EMAILS} emails."
                )));
            }
            Ok(json!({"mode": "emails", "emails": emails}))
        }
        _ => Err(bad("roles.signIn.mode must be open, domain or emails.")),
    }
}

fn parse_row_rule(value: &Value) -> Outcome<Value> {
    let Some(map) = value.as_object() else {
        return Err(bad("rowRule must be an object with mode: all, assigned or match."));
    };
    match map.get("mode").and_then(Value::as_str) {
        Some("all") => {
            keys_only(map, &["mode"], "rowRule")?;
            Ok(json!({"mode": "all"}))
        }
        Some("assigned") => {
            keys_only(map, &["mode"], "rowRule")?;
            Ok(json!({"mode": "assigned"}))
        }
        Some("match") => {
            keys_only(map, &["mode", "field"], "rowRule")?;
            let Some(field) = map.get("field").and_then(Value::as_str) else {
                return Err(bad("rowRule.field is required when rowRule.mode is match."));
            };
            if !valid_name(field) {
                return Err(bad(
                    "rowRule.field must be lowercase letters, digits or _ and at most 32 characters.",
                ));
            }
            Ok(json!({"mode": "match", "field": field}))
        }
        _ => Err(bad("rowRule.mode must be all, assigned or match.")),
    }
}

fn parse_data(value: &Value) -> Outcome<Vec<Binding>> {
    let Some(items) = value.as_array() else {
        return Err(bad("data must be a list of map object bindings."));
    };
    if items.len() > MAX_DATA {
        return Err(bad(format!("data allows at most {MAX_DATA} bindings.")));
    }
    let mut out: Vec<Binding> = Vec::new();
    for item in items {
        let Some(map) = item.as_object() else {
            return Err(bad("Each data binding must be an object."));
        };
        keys_only(map, &["object", "fields", "access"], "data")?;
        let Some(object) = map.get("object").and_then(Value::as_str) else {
            return Err(bad("data.object is required."));
        };
        if !valid_name(object) {
            return Err(bad(format!(
                "data.object \"{object}\" must be lowercase letters, digits or _ and at most 32 characters."
            )));
        }
        if out.iter().any(|b| b.object == object) {
            return Err(bad(format!("data lists the object \"{object}\" more than once.")));
        }
        let Some(fields) = map.get("fields").and_then(Value::as_array) else {
            return Err(bad(format!("data.{object}.fields must be a list of field names.")));
        };
        if fields.is_empty() || fields.len() > MAX_FIELDS {
            return Err(bad(format!(
                "data.{object}.fields must list 1 to {MAX_FIELDS} fields."
            )));
        }
        let mut names: BTreeSet<String> = BTreeSet::new();
        for field in fields {
            let Some(name) = field.as_str() else {
                return Err(bad(format!("data.{object}.fields must be text.")));
            };
            if !valid_name(name) || name == "id" {
                return Err(bad(format!(
                    "Field \"{name}\" in data.{object} must be lowercase letters, digits or _ and not id."
                )));
            }
            if !names.insert(name.to_owned()) {
                return Err(bad(format!(
                    "data.{object}.fields lists \"{name}\" more than once."
                )));
            }
        }
        let access = match map.get("access") {
            None => "read".to_owned(),
            Some(Value::String(a)) if a == "read" || a == "write" => a.clone(),
            Some(_) => return Err(bad(format!("data.{object}.access must be read or write."))),
        };
        out.push(Binding {
            object: object.to_owned(),
            fields: names.into_iter().collect(),
            access,
        });
    }
    out.sort_by(|a, b| a.object.cmp(&b.object));
    Ok(out)
}

fn parse_actions(value: &Value) -> Outcome<Vec<Action>> {
    let Some(items) = value.as_array() else {
        return Err(bad("actions must be a list of named actions."));
    };
    if items.len() > MAX_ACTIONS {
        return Err(bad(format!("actions allows at most {MAX_ACTIONS} actions.")));
    }
    let mut out: Vec<Action> = Vec::new();
    for item in items {
        let Some(map) = item.as_object() else {
            return Err(bad("Each action must be an object."));
        };
        keys_only(map, &["name", "label", "ownerOnly", "code"], "actions")?;
        let Some(name) = map.get("name").and_then(Value::as_str) else {
            return Err(bad("actions.name is required."));
        };
        if !valid_name(name) {
            return Err(bad(format!(
                "Action name \"{name}\" must be lowercase letters, digits or _ and at most 32 characters."
            )));
        }
        if out.iter().any(|a| a.name == name) {
            return Err(bad("Action names must be unique."));
        }
        let label = match map.get("label") {
            Some(v) => text(v, &format!("actions.{name}.label"), MAX_LABEL)?,
            None => name.to_owned(),
        };
        let owner_only = match map.get("ownerOnly") {
            None => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => return Err(bad(format!("actions.{name}.ownerOnly must be true or false."))),
        };
        let code = match map.get("code") {
            None | Some(Value::Null) => None,
            Some(Value::String(code)) => {
                if code.trim().is_empty() {
                    return Err(bad(format!("actions.{name}.code cannot be empty.")));
                }
                if code.len() > MAX_CODE {
                    return Err(bad(format!(
                        "actions.{name}.code is over {} KB.",
                        MAX_CODE / 1000
                    )));
                }
                Some(code.clone())
            }
            Some(_) => return Err(bad(format!("actions.{name}.code must be text."))),
        };
        out.push(Action {
            name: name.to_owned(),
            label,
            owner_only,
            code,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

fn parse_files(map: &Map<String, Value>) -> Outcome<(String, BTreeMap<String, String>)> {
    let Some(files) = map.get("files").and_then(Value::as_object) else {
        return Err(bad("files must be an object of path to text."));
    };
    if files.is_empty() || files.len() > MAX_FILES {
        return Err(bad(format!(
            "files must list 1 to {MAX_FILES} files."
        )));
    }
    let entry = match map.get("entry") {
        None => "index.html".to_owned(),
        Some(v) => text(v, "entry", MAX_PATH)?,
    };
    if !safe_path(&entry) || !matches!(extension(&entry).as_str(), "html" | "htm") {
        return Err(bad("entry must be a relative path to an .html file."));
    }
    let mut out = BTreeMap::new();
    let mut total = 0usize;
    for (path, value) in files {
        if !safe_path(path) || !MANIFEST_EXTS.contains(&extension(path).as_str()) {
            return Err(bad(format!(
                "files path \"{path}\" must be a relative path to an html, css, js, mjs, json or svg file."
            )));
        }
        let Some(content) = value.as_str() else {
            return Err(bad(format!("files.{path} must be text.")));
        };
        total += content.len();
        if total > MAX_FILES_BYTES {
            return Err(bad(format!(
                "files is over {} KB of text.",
                MAX_FILES_BYTES / 1000
            )));
        }
        out.insert(path.clone(), content.to_owned());
    }
    if !out.contains_key(&entry) {
        return Err(bad(format!("entry \"{entry}\" is not listed in files.")));
    }
    Ok((entry, out))
}

fn html_doc(text: &str, key: &str) -> Outcome<String> {
    if text.len() > MAX_HTML_BYTES {
        return Err(bad(format!(
            "{key} is over {} KB.",
            MAX_HTML_BYTES / 1000
        )));
    }
    let trimmed = text.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("<!doctype html") || lower.starts_with("<html"))
        || !lower.ends_with("</html>")
    {
        return Err(bad(format!(
            "{key} must be a complete HTML document starting with <!doctype html> and ending with </html>."
        )));
    }
    Ok(trimmed.to_owned())
}

/// Validate and canonicalise a manifest. Unknown keys, wrong types and
/// over-limit values are refused with a plain message.
pub fn parse(value: &Value) -> Outcome<Manifest> {
    let Some(map) = value.as_object() else {
        return Err(bad("A manifest must be a JSON object."));
    };
    keys_only(
        map,
        &[
            "version", "name", "html", "files", "entry", "data", "actions", "roles", "rowRule",
            "until",
        ],
        "manifest",
    )?;
    match map.get("version") {
        Some(v) if v.as_i64() == Some(VERSION) => {}
        _ => return Err(bad("version must be 1.")),
    }
    let Some(name_value) = map.get("name") else {
        return Err(bad("name is required."));
    };
    let name = text(name_value, "name", MAX_NAME)?;
    let has_html = map.get("html").is_some_and(|v| !v.is_null());
    let has_files = map.get("files").is_some_and(|v| !v.is_null());
    if has_html == has_files {
        return Err(bad("A manifest needs exactly one of html or files."));
    }
    let (html, files) = if has_html {
        if map.contains_key("entry") {
            return Err(bad("entry is only allowed with files."));
        }
        (Some(html_doc(map["html"].as_str().unwrap_or_default(), "html")?), None)
    } else {
        let (entry, files) = parse_files(map)?;
        (None, Some((entry, files)))
    };
    let data = match map.get("data") {
        None | Some(Value::Null) => Vec::new(),
        Some(v) => parse_data(v)?,
    };
    let actions = match map.get("actions") {
        None | Some(Value::Null) => Vec::new(),
        Some(v) => parse_actions(v)?,
    };
    let Some(roles) = map.get("roles").and_then(Value::as_object) else {
        return Err(bad("roles is required and must have signIn."));
    };
    keys_only(roles, &["signIn"], "roles")?;
    let Some(sign_in) = roles.get("signIn") else {
        return Err(bad("roles.signIn is required."));
    };
    let sign_in = parse_sign_in(sign_in)?;
    let Some(row_rule) = map.get("rowRule") else {
        return Err(bad("rowRule is required."));
    };
    let row_rule = parse_row_rule(row_rule)?;
    let Some(until) = map.get("until").and_then(Value::as_object) else {
        return Err(bad("until is required and must be {kind: \"date\", at: <ms>}."));
    };
    keys_only(until, &["kind", "at"], "until")?;
    if until.get("kind").and_then(Value::as_str) != Some("date") {
        return Err(bad("until.kind must be date."));
    }
    let Some(at) = until.get("at").and_then(Value::as_i64) else {
        return Err(bad("until.at must be a whole number of milliseconds."));
    };
    if at <= 0 {
        return Err(bad("until.at must be a future time in milliseconds."));
    }
    Ok(Manifest {
        name,
        html,
        files,
        data,
        actions,
        sign_in,
        row_rule,
        until: at,
    })
}

/// The manifest as JSON, without the entry page: the part stored with an app.
pub fn meta(manifest: &Manifest) -> Value {
    json!({
        "version": VERSION,
        "name": manifest.name,
        "data": manifest.data.iter().map(|b| json!({
            "object": b.object, "fields": b.fields, "access": b.access
        })).collect::<Vec<_>>(),
        "actions": manifest.actions.iter().map(|a| {
            let mut value = json!({"name": a.name, "label": a.label});
            if a.owner_only {
                value["ownerOnly"] = json!(true);
            }
            if let Some(code) = &a.code {
                value["code"] = json!(code);
            }
            value
        }).collect::<Vec<_>>(),
        "roles": {"signIn": manifest.sign_in},
        "rowRule": manifest.row_rule,
        "until": {"kind": "date", "at": manifest.until},
    })
}

/// The full canonical manifest, with the entry page included.
pub fn value(manifest: &Manifest) -> Value {
    let mut out = meta(manifest);
    if let Some(html) = &manifest.html {
        out["html"] = json!(html);
    } else if let Some((entry, files)) = &manifest.files {
        out["entry"] = json!(entry);
        out["files"] = json!(files);
    }
    out
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_manifests(
            app TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            manifest TEXT NOT NULL, updated INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS manifest_by_owner ON app_manifests(owner, updated);",
    )?;
    Ok(())
}

/// Remember the manifest contract of an app (name, bindings, actions, roles,
/// row rule and end condition; the page stays in the app itself).
pub fn save(conn: &Connection, owner: i64, app: &str, manifest: &Manifest, now: i64) -> Outcome<()> {
    conn.execute(
        "INSERT INTO app_manifests(app,owner,manifest,updated) VALUES(?1,?2,?3,?4)
         ON CONFLICT(app) DO UPDATE SET owner=excluded.owner, manifest=excluded.manifest, updated=excluded.updated",
        params![app, owner, meta(manifest).to_string(), now],
    )?;
    Ok(())
}

pub fn stored(conn: &Connection, owner: i64, app: &str) -> Outcome<Option<Value>> {
    let text: Option<String> = conn
        .query_row(
            "SELECT manifest FROM app_manifests WHERE app=?1 AND owner=?2",
            params![app, owner],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
}

/// The manifest of an existing app, built from its stored page, bindings and
/// actions. A manifest stored at import keeps its roles, row rule, action
/// labels and end condition.
pub fn export(conn: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let row = conn
        .query_row(
            "SELECT title,html,snapshot,deadline FROM custom_apps WHERE id=?1 AND owner=?2",
            params![id, user],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    let (title, html, snapshot_text, deadline) = row;
    let snapshot: Value = serde_json::from_str(&snapshot_text).unwrap_or(Value::Null);
    let saved = stored(conn, user, id)?;

    let mut data: Vec<Binding> = Vec::new();
    if let Some(tables) = snapshot["tables"].as_object() {
        for table in tables.values() {
            let Some(object) = table["object"].as_str() else {
                continue;
            };
            let mut fields: Vec<String> = table["columns"]
                .as_object()
                .map(|cols| cols.keys().cloned().collect())
                .unwrap_or_default();
            fields.sort();
            fields.dedup();
            if fields.is_empty() {
                fields.push("name".into());
            }
            let access = if table["access"].as_str() == Some("read") {
                "read"
            } else {
                "write"
            };
            data.push(Binding {
                object: object.to_owned(),
                fields,
                access: access.to_owned(),
            });
        }
    }
    data.sort_by(|a, b| a.object.cmp(&b.object));

    let mut functions: BTreeMap<String, (bool, String)> = BTreeMap::new();
    if let Some(items) = snapshot["functions"].as_object() {
        for (name, spec) in items {
            let code = spec["code"].as_str().unwrap_or_default().to_owned();
            let owner_only = spec["ownerOnly"].as_bool().unwrap_or(false);
            functions.insert(name.clone(), (owner_only, code));
        }
    }
    let mut actions: BTreeMap<String, Action> = BTreeMap::new();
    if let Some(items) = saved.as_ref().and_then(|m| m["actions"].as_array()) {
        for item in items {
            let Some(name) = item["name"].as_str() else {
                continue;
            };
            let label = item["label"].as_str().unwrap_or(name).to_owned();
            let owner_only = item["ownerOnly"].as_bool().unwrap_or(false);
            let code = item["code"].as_str().map(str::to_owned);
            // A label-only action stays; a coded action must still exist in the app.
            if code.is_some() && !functions.contains_key(name) {
                continue;
            }
            actions.insert(
                name.to_owned(),
                Action {
                    name: name.to_owned(),
                    label,
                    owner_only,
                    code,
                },
            );
        }
    }
    for (name, (owner_only, code)) in &functions {
        let entry = actions.entry(name.clone()).or_insert_with(|| Action {
            name: name.clone(),
            label: name.clone(),
            owner_only: *owner_only,
            code: None,
        });
        entry.owner_only = *owner_only;
        entry.code = Some(code.clone());
    }
    let actions: Vec<Action> = actions.into_values().collect();

    let sign_in = match saved.as_ref().and_then(|m| m.get("roles")) {
        Some(roles) => parse_sign_in(&roles["signIn"]).unwrap_or_else(|_| json!({"mode": "open"})),
        None => {
            let plan: Option<String> = conn
                .query_row(
                    "SELECT sign_in FROM site_domains WHERE app=?1 AND owner=?2 ORDER BY rowid LIMIT 1",
                    params![id, user],
                    |r| r.get(0),
                )
                .optional()?;
            plan.and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .and_then(|v| parse_sign_in(&v).ok())
                .unwrap_or_else(|| json!({"mode": "open"}))
        }
    };
    let row_rule = match saved.as_ref().and_then(|m| m.get("rowRule")) {
        Some(rule) => parse_row_rule(rule).unwrap_or_else(|_| json!({"mode": "all"})),
        None if snapshot["accessPlan"].is_object() => json!({"mode": "assigned"}),
        None => json!({"mode": "all"}),
    };
    let until = saved
        .as_ref()
        .and_then(|m| m["until"]["at"].as_i64())
        .unwrap_or(deadline);
    let manifest = Manifest {
        name: title,
        html: Some(html),
        files: None,
        data,
        actions,
        sign_in,
        row_rule,
        until,
    };
    Ok(value(&manifest))
}

pub fn routes() -> Router<Database> {
    Router::new().route("/api/apps/{id}/manifest", get(get_manifest))
}

use crate::db::Database;

async fn get_manifest(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        export(conn, user, &id).map(Json)
    })
    .await
}
