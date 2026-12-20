//! Agents through MCP, confirmed action calls and write-back to source systems.
//!
//! Agent tokens (the same 24-hour workspace tokens issued in Studio) can read
//! the map and call the named actions the owner granted them. Every call runs
//! through the server action path (the hosted runtime for cloud apps, the
//! QuickJS runner for local apps), so role checks, declared tables and the
//! audit log apply. A confirm-required action returns a pending confirmation
//! the owner approves in Studio (or in the ops console) unless the token was
//! granted auto-confirm for that action.
//!
//! Write-back is off by default per connection. When the owner turns it on,
//! an action that changes a mapped table also writes the changed row to the
//! source: Postgres with one parameterised UPDATE by key, Jira with a
//! transition or field set, HubSpot with a deal or contact property update.
//! Each source write is a job recorded with its result. A failed source write
//! leaves the map change in place, marks the job failed and can be retried.
//! Design: docs/writeback.md and docs/agents.md.

use crate::{
    api::{Error, Outcome},
    connectors::{self, CError, JiraConfig, PgConfig},
    context, db::Database, model, rows, store, tables,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::Html,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
#[cfg(test)]
use std::sync::Mutex;
use std::time::Duration;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_scopes (
            owner INTEGER PRIMARY KEY REFERENCES owners(id),
            name TEXT NOT NULL DEFAULT 'agent',
            objects TEXT NOT NULL DEFAULT '*',
            actions TEXT NOT NULL DEFAULT '[]',
            auto_confirm TEXT NOT NULL DEFAULT '[]',
            as_email TEXT,
            updated INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS writeback_rules (
            owner INTEGER NOT NULL REFERENCES owners(id),
            source TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 0,
            rules TEXT NOT NULL DEFAULT '[]',
            updated INTEGER NOT NULL,
            PRIMARY KEY(owner, source));
         CREATE TABLE IF NOT EXISTS writeback_jobs (
            id TEXT PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id),
            audit_id INTEGER,
            app TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            caller TEXT NOT NULL,
            object TEXT NOT NULL,
            row_id TEXT NOT NULL,
            source TEXT NOT NULL,
            op TEXT NOT NULL,
            status TEXT NOT NULL,
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            created INTEGER NOT NULL,
            updated INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS writeback_jobs_owner ON writeback_jobs(owner, created DESC);
         CREATE TABLE IF NOT EXISTS action_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            caller TEXT NOT NULL,
            role TEXT NOT NULL,
            reason TEXT,
            ok INTEGER NOT NULL,
            error TEXT,
            changes TEXT NOT NULL DEFAULT '[]',
            source_writes TEXT NOT NULL DEFAULT '[]',
            at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS action_audit_owner ON action_audit(owner, at DESC);
         CREATE TABLE IF NOT EXISTS action_confirmations (
            id TEXT PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL,
            action TEXT NOT NULL,
            input TEXT NOT NULL,
            reason TEXT,
            caller TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            result TEXT,
            created INTEGER NOT NULL,
            decided INTEGER);",
    )?;
    // Fingerprint of the connection the rules were saved against. Empty on rows saved before it
    // existed; those keep working until the rules are saved again.
    let has_fp = conn
        .prepare("PRAGMA table_info(writeback_rules)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "conn_fp");
    if !has_fp {
        conn.execute(
            "ALTER TABLE writeback_rules ADD COLUMN conn_fp TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    Ok(())
}

// ---------------------------------------------------------------- agent scope

#[derive(Clone, Debug)]
enum ScopeSet {
    All,
    Only(Vec<String>),
}

impl ScopeSet {
    fn parse(value: &Value, fallback_all: bool) -> Self {
        match value {
            Value::String(s) if s == "*" => Self::All,
            Value::Array(items) => {
                if items.iter().any(|v| v.as_str() == Some("*")) {
                    return Self::All;
                }
                Self::Only(items.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
            }
            _ if fallback_all => Self::All,
            _ => Self::Only(Vec::new()),
        }
    }
    fn allows(&self, value: &str) -> bool {
        match self {
            Self::All => true,
            Self::Only(list) => list.iter().any(|v| v == value),
        }
    }
    fn to_json(&self) -> Value {
        match self {
            Self::All => json!("*"),
            Self::Only(list) => json!(list),
        }
    }
}

#[derive(Clone, Debug)]
struct AgentToken {
    owner: i64,
    name: String,
    objects: ScopeSet,
    actions: ScopeSet,
    auto_confirm: ScopeSet,
    as_email: Option<String>,
}

fn token_digest(h: &HeaderMap) -> Outcome<Vec<u8>> {
    let auth = h.get("authorization").ok_or_else(Error::signed_out)?;
    let token = auth
        .to_str()
        .ok()
        .and_then(|s| s.strip_prefix("Bearer untl_"))
        .filter(|s| s.len() == 64)
        .ok_or_else(Error::signed_out)?;
    Ok(Sha256::digest(token.as_bytes()).to_vec())
}

fn agent_token(conn: &Connection, h: &HeaderMap, now: i64) -> Outcome<AgentToken> {
    let digest = token_digest(h)?;
    let owner: i64 = conn
        .query_row(
            "SELECT owner FROM agent_grants WHERE digest=?1 AND expires>?2",
            params![digest, now],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(Error::signed_out)?;
    let scope: Option<(String, String, String, String, Option<String>)> = conn
        .query_row(
            "SELECT name, objects, actions, auto_confirm, as_email FROM agent_scopes WHERE owner=?1",
            [owner],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let (name, objects, actions, auto_confirm, as_email) = match scope {
        Some((name, objects, actions, auto_confirm, as_email)) => (
            name,
            serde_json::from_str::<Value>(&objects)
                .map(|v| ScopeSet::parse(&v, true))
                .unwrap_or(ScopeSet::All),
            serde_json::from_str::<Value>(&actions)
                .map(|v| ScopeSet::parse(&v, false))
                .unwrap_or_else(|_| ScopeSet::Only(Vec::new())),
            serde_json::from_str::<Value>(&auto_confirm)
                .map(|v| ScopeSet::parse(&v, false))
                .unwrap_or_else(|_| ScopeSet::Only(Vec::new())),
            as_email,
        ),
        None => (
            "agent".to_owned(),
            ScopeSet::All,
            ScopeSet::Only(Vec::new()),
            ScopeSet::Only(Vec::new()),
            None,
        ),
    };
    Ok(AgentToken {
        owner,
        name,
        objects,
        actions,
        auto_confirm,
        as_email,
    })
}

fn session_owner(conn: &Connection, h: &HeaderMap) -> Outcome<i64> {
    let access = crate::members::access(conn, h)?;
    if access.role != crate::members::Role::Owner {
        return Err(Error::forbidden(
            "Only a workspace owner can manage agents, confirmations and write-back.",
        ));
    }
    Ok(access.workspace)
}

fn valid_agent_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn valid_action_id(id: &str) -> bool {
    let Some((app, name)) = id.split_once('/') else {
        return false;
    };
    app.len() == 64
        && app.bytes().all(|b| b.is_ascii_hexdigit())
        && valid_ident(name)
}

fn clean_scope_list(value: &Value, kind: &str) -> Outcome<ScopeSet> {
    if value.as_str() == Some("*") {
        return Ok(ScopeSet::All);
    }
    let Some(list) = value.as_array() else {
        return Err(Error::bad_text(format!(
            "{kind} must be \"*\" or a list of names."
        )));
    };
    if list.iter().any(|v| v.as_str() == Some("*")) {
        return Ok(ScopeSet::All);
    }
    if list.len() > 200 {
        return Err(Error::bad_text(format!("{kind} lists at most 200 entries.")));
    }
    let mut out = Vec::new();
    for item in list {
        let Some(text) = item.as_str() else {
            return Err(Error::bad_text(format!("{kind} entries must be text.")));
        };
        let ok = match kind {
            "actions" | "autoConfirm" => valid_action_id(text),
            _ => !text.is_empty() && text.len() <= 100 && !text.chars().any(char::is_control),
        };
        if !ok {
            return Err(Error::bad_text(format!("Check the {kind} entries.")));
        }
        if !out.contains(&text.to_owned()) {
            out.push(text.to_owned());
        }
    }
    Ok(ScopeSet::Only(out))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScopeInput {
    name: String,
    #[serde(default)]
    objects: Option<Value>,
    #[serde(default)]
    actions: Option<Value>,
    #[serde(default)]
    auto_confirm: Option<Value>,
    #[serde(default)]
    as_email: Option<String>,
}

fn scope_view(name: &str, objects: &ScopeSet, actions: &ScopeSet, auto: &ScopeSet, as_email: Option<&str>) -> Value {
    json!({
        "name": name,
        "objects": objects.to_json(),
        "actions": actions.to_json(),
        "autoConfirm": auto.to_json(),
        "asEmail": as_email,
    })
}

async fn get_scope(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let row: Option<(String, String, String, String, Option<String>)> = conn
            .query_row(
                "SELECT name, objects, actions, auto_confirm, as_email FROM agent_scopes WHERE owner=?1",
                [user],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let active: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_grants WHERE owner=?1)",
                [user],
                |r| r.get(0),
            )?;
        let (name, objects, actions, auto, email) = match row {
            Some((n, o, a, c, e)) => (
                n,
                serde_json::from_str::<Value>(&o).map(|v| ScopeSet::parse(&v, true)).unwrap_or(ScopeSet::All),
                serde_json::from_str::<Value>(&a).map(|v| ScopeSet::parse(&v, false)).unwrap_or_else(|_| ScopeSet::Only(vec![])),
                serde_json::from_str::<Value>(&c).map(|v| ScopeSet::parse(&v, false)).unwrap_or_else(|_| ScopeSet::Only(vec![])),
                e,
            ),
            None => (
                "agent".to_owned(),
                ScopeSet::All,
                ScopeSet::Only(vec![]),
                ScopeSet::Only(vec![]),
                None,
            ),
        };
        let mut out = scope_view(&name, &objects, &actions, &auto, email.as_deref());
        out["tokenActive"] = json!(active);
        Ok(Json(out))
    })
    .await
}

async fn set_scope(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<ScopeInput>,
) -> Outcome<Json<Value>> {
    let name = input.name.trim().to_ascii_lowercase();
    if !valid_agent_name(&name) {
        return Err(Error::bad(
            "Use a token name of 1 to 32 lowercase letters, digits, dashes or underscores.",
        ));
    }
    let objects = match &input.objects {
        Some(v) => clean_scope_list(v, "objects")?,
        None => ScopeSet::All,
    };
    let actions = match &input.actions {
        Some(v) => clean_scope_list(v, "actions")?,
        None => ScopeSet::Only(vec![]),
    };
    let auto = match &input.auto_confirm {
        Some(v) => clean_scope_list(v, "autoConfirm")?,
        None => ScopeSet::Only(vec![]),
    };
    let as_email = match input.as_email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(email) => {
            let lower = email.to_ascii_lowercase();
            let valid = lower.len() <= 254
                && lower.split_once('@').is_some_and(|(u, d)| {
                    !u.is_empty() && d.contains('.') && !d.contains('@')
                })
                && !lower.chars().any(|c| c.is_control() || c.is_whitespace());
            if !valid {
                return Err(Error::bad("Enter a valid email to apply row rules as."));
            }
            Some(lower)
        }
        None => None,
    };
    let out = db
        .transact(move |conn, now| {
            let user = session_owner(conn, &h)?;
            conn.execute(
                "INSERT INTO agent_scopes(owner,name,objects,actions,auto_confirm,as_email,updated)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)
                 ON CONFLICT(owner) DO UPDATE SET name=?2, objects=?3, actions=?4, auto_confirm=?5, as_email=?6, updated=?7",
                params![
                    user,
                    name,
                    objects.to_json().to_string(),
                    actions.to_json().to_string(),
                    auto.to_json().to_string(),
                    as_email,
                    now
                ],
            )?;
            Ok(scope_view(&name, &objects, &actions, &auto, as_email.as_deref()))
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------- map describe and query

async fn map_describe(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let token = agent_token(conn, &h, now)?;
        let built = crate::map::build(conn, token.owner, now)?;
        let objects = built["objects"].as_array().cloned().unwrap_or_default();
        let links = built["links"].as_array().cloned().unwrap_or_default();
        let allowed = |id: &str, name: &str| {
            token.objects.allows(id) || token.objects.allows(name)
        };
        let mut names = BTreeMap::new();
        for object in &objects {
            let id = object["id"].as_str().unwrap_or("");
            let name = object["name"].as_str().unwrap_or("");
            names.insert(id.to_owned(), name.to_owned());
        }
        let mut out_objects = Vec::new();
        let mut sentences = Vec::new();
        for object in &objects {
            let id = object["id"].as_str().unwrap_or("");
            let name = object["name"].as_str().unwrap_or("");
            if !allowed(id, name) {
                continue;
            }
            let fields: Vec<Value> = object["fields"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let mut parts = Vec::new();
            for field in &fields {
                let fname = field["name"].as_str().unwrap_or("");
                let ftype = field["type"].as_str().unwrap_or("text");
                let mut extra = Vec::new();
                if field["required"] == true {
                    extra.push("required");
                }
                if field["unique"] == true {
                    extra.push("unique");
                }
                if extra.is_empty() {
                    parts.push(format!("{fname} ({ftype})"));
                } else {
                    parts.push(format!("{fname} ({ftype}, {})", extra.join(", ")));
                }
            }
            let kind = object["kind"].as_str().unwrap_or("table");
            let sentence = if parts.is_empty() {
                format!("{name} ({kind}) has no fields yet.")
            } else {
                format!("{name} ({kind}) has {}.", parts.join(", "))
            };
            sentences.push(sentence.clone());
            let mut view = object.clone();
            view["sentence"] = json!(sentence);
            out_objects.push(view);
        }
        let mut out_links = Vec::new();
        for link in &links {
            let from = link["from"].as_str().unwrap_or("");
            let to = link["to"].as_str().unwrap_or("");
            let from_name = names.get(from).cloned().unwrap_or_else(|| from.to_owned());
            let to_name = names.get(to).cloned().unwrap_or_else(|| to.to_owned());
            if !(allowed(from, &from_name) && allowed(to, &to_name)) {
                continue;
            }
            let field = link["field"].as_str().unwrap_or("link");
            let kind = link["kind"].as_str().unwrap_or("ref");
            let sentence = match link["label"].as_str().filter(|l| !l.is_empty()) {
                Some(label) => format!("{from_name} links to {to_name} through {field} ({label})."),
                None => format!("{from_name} links to {to_name} through {field} ({kind})."),
            };
            sentences.push(sentence.clone());
            let mut view = link.clone();
            view["sentence"] = json!(sentence);
            out_links.push(view);
        }
        Ok(Json(json!({
            "objects": out_objects,
            "links": out_links,
            "sentences": sentences,
            "token": token.name,
        })))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QueryInput {
    object: String,
    #[serde(default, rename = "where")]
    filter: Option<Value>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    offset: Option<i64>,
}

fn column_table(name: &str, columns: &Value) -> tables::Table {
    let mut cols = Vec::new();
    if let Some(map) = columns.as_object() {
        for (col, spec) in map {
            let kind = match spec["type"].as_str().unwrap_or("text") {
                "number" => tables::ColType::Number,
                "yesno" => tables::ColType::Yesno,
                "date" => tables::ColType::Date,
                "ref" => tables::ColType::Ref(spec["table"].as_str().unwrap_or("").to_owned()),
                _ => tables::ColType::Text,
            };
            cols.push(tables::Column {
                name: col.clone(),
                kind,
                required: spec["required"] == true,
                unique: spec["unique"] == true,
            });
        }
    }
    cols.sort_by(|a, b| a.name.cmp(&b.name));
    tables::Table {
        name: name.to_owned(),
        columns: cols,
        indexes: Vec::new(),
        object: Some(name.to_owned()),
    }
}

fn compare_values(a: &Value, b: &Value) -> std::cmp::Ordering {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&y.as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal),
        (Value::String(x), Value::String(y)) => x.cmp(y),
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        (Value::Null, Value::Null) => std::cmp::Ordering::Equal,
        (Value::Null, _) => std::cmp::Ordering::Less,
        (_, Value::Null) => std::cmp::Ordering::Greater,
        _ => std::cmp::Ordering::Equal,
    }
}

fn matches_value(actual: &Value, filter: &Value) -> bool {
    if let Some(obj) = filter.as_object()
        && obj.len() == 1
        && let Some((op, expected)) = obj.iter().next()
    {
        match op.as_str() {
            "eq" => return actual == expected,
            "ne" => return actual != expected,
            "lt" => return compare_values(actual, expected) == std::cmp::Ordering::Less,
            "lte" => return compare_values(actual, expected) != std::cmp::Ordering::Greater,
            "gt" => return compare_values(actual, expected) == std::cmp::Ordering::Greater,
            "gte" => return compare_values(actual, expected) != std::cmp::Ordering::Less,
            _ => {}
        }
    }
    actual == filter
}

fn apply_query(
    object: &str,
    fields: Vec<String>,
    mut rows: Vec<Value>,
    input: &QueryInput,
) -> Outcome<Json<Value>> {
    let known: BTreeSet<String> = fields.iter().cloned().chain(["id".to_owned()]).collect();
    if let Some(filter) = &input.filter {
        let Some(map) = filter.as_object() else {
            return Err(Error::bad("where must be an object of column filters."));
        };
        for key in map.keys() {
            if !known.contains(key) {
                return Err(Error::bad_text(format!(
                    "Unknown column \"{key}\" in \"{object}\"."
                )));
            }
        }
        rows.retain(|row| {
            map.iter().all(|(key, filter)| {
                let actual = row.get(key).cloned().unwrap_or(Value::Null);
                matches_value(&actual, filter)
            })
        });
    }
    if let Some(sort) = &input.sort {
        let desc = sort.starts_with('-');
        let col = if desc { &sort[1..] } else { sort.as_str() };
        if !known.contains(col) {
            return Err(Error::bad_text(format!(
                "Unknown column \"{col}\" in \"{object}\"."
            )));
        }
        rows.sort_by(|a, b| {
            let ord = compare_values(
                a.get(col).unwrap_or(&Value::Null),
                b.get(col).unwrap_or(&Value::Null),
            );
            if desc { ord.reverse() } else { ord }
        });
    }
    let total = rows.len();
    let offset = input.offset.unwrap_or(0);
    if !(0..=2000).contains(&offset) {
        return Err(Error::bad("offset must be a whole number from 0 to 2000."));
    }
    let limit = input.limit.unwrap_or(50);
    if !(0..=200).contains(&limit) {
        return Err(Error::bad("limit must be a whole number from 0 to 200."));
    }
    let page: Vec<Value> = rows.into_iter().skip(offset as usize).take(limit as usize).collect();
    Ok(Json(json!({
        "object": object,
        "fields": fields,
        "rows": page,
        "count": page.len(),
        "total": total,
        "truncated": offset as usize + page.len() < total,
    })))
}

fn present_map_row(table: &tables::Table, id: &str, data: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    for col in &table.columns {
        out.insert(
            col.name.clone(),
            data.get(&col.name).cloned().unwrap_or(Value::Null),
        );
    }
    Value::Object(out)
}

fn map_object_columns(conn: &Connection, owner: i64, name: &str) -> Outcome<Option<Value>> {
    Ok(conn
        .query_row(
            "SELECT columns FROM map_objects WHERE owner=?1 AND name=?2",
            params![owner, name],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .and_then(|text| serde_json::from_str::<Value>(&text).ok()))
}

async fn map_query(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<QueryInput>,
) -> Outcome<Json<Value>> {
    if input.object.is_empty() || input.object.len() > 200 {
        return Err(Error::bad("Name the object to read."));
    }
    let token = db
        .transact({
            let h = h.clone();
            move |conn, now| agent_token(conn, &h, now)
        })
        .await?;
    let object = input.object.clone();
    if let Some(rest) = object.strip_prefix("map/") {
        let name = rest.to_owned();
        if !valid_ident(&name) {
            return Err(Error::bad("Check the map object name."));
        }
        if !(token.objects.allows(&object) || token.objects.allows(&name)) {
            return Err(Error::forbidden("This agent token may not read that object."));
        }
        let email = token.as_email.clone();
        // Find a binding app for this object, hosted first, so row rules and
        // hosted store rows can be read.
        let info = db
            .transact({
                let name = name.clone();
                move |conn, _| {
                    let row: Option<(String, String, Option<i64>)> = conn
                        .query_row(
                            "SELECT b.app, b.tbl, d.id FROM map_bindings b
                             JOIN custom_apps a ON a.id=b.app
                             LEFT JOIN deployments d ON d.id=b.app
                             WHERE b.owner=?1 AND b.object=?2
                             ORDER BY (d.id IS NOT NULL) DESC, a.created LIMIT 1",
                            params![token.owner, name],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()?;
                    let columns = map_object_columns(conn, token.owner, &name)?;
                    Ok((row, columns))
                }
            })
            .await?;
        let (binding, columns) = info;
        let Some(columns) = columns else {
            return Err(Error::missing_text(format!("No map object named \"{name}\".")));
        };
        let table = column_table(&name, &columns);
        let fields: Vec<String> = table.columns.iter().map(|c| c.name.clone()).collect();
        let hosted = binding.as_ref().is_some_and(|(_, _, d)| d.is_some());
        let rows: Vec<Value> = if hosted {
            let (app, tbl, _) = binding.clone().unwrap();
            let rule = db
                .transact({
                    let app = app.clone();
                    move |conn, _| {
                        let rule = crate::rows::hosted_rule(conn, &app)?;
                        Ok(rule)
                    }
                })
                .await?;
            let reply = match &email {
                Some(email) => {
                    crate::cloud::owner_call(json!({
                        "op": "view-as", "id": app, "email": email, "rule": rule
                    }))
                    .await?
                }
                None => {
                    crate::cloud::owner_call(json!({"op": "table", "id": app, "table": tbl}))
                        .await?
                }
            };
            if email.is_some() {
                reply["tables"][tbl.as_str()]["rows"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            } else {
                reply["rows"].as_array().cloned().unwrap_or_default()
            }
        } else {
            db.transact({
                let name = name.clone();
                let email = email.clone();
                let table = table.clone();
                move |conn, _| {
                    let mut filter = rows::Filter::All;
                    if let Some(email) = &email {
                        // The app's row rule decides what this person sees. No
                        // rule means no rows for someone outside.
                        let app: Option<String> = conn
                            .query_row(
                                "SELECT b.app FROM map_bindings b JOIN row_rules r ON r.app=b.app
                                 WHERE b.owner=?1 AND b.object=?2 ORDER BY b.updated DESC LIMIT 1",
                                params![token.owner, name],
                                |r| r.get(0),
                            )
                            .optional()?;
                        filter = match app {
                            Some(app) => {
                                let view = crate::rows::view_for(
                                    conn,
                                    &app,
                                    crate::rows::Viewer::Person(email.clone()),
                                )?;
                                rows::filter_for(&view, &table)
                            }
                            None => rows::Filter::Nothing,
                        };
                    }
                    let mut stmt = conn.prepare(
                        "SELECT id,data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq ASC",
                    )?;
                    let list = stmt
                        .query_map(params![store::key_of(token.owner), name], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    let mut out = Vec::new();
                    for (id, text) in list {
                        let data = serde_json::from_str::<Value>(&text)
                            .ok()
                            .and_then(|v| v.as_object().cloned())
                            .unwrap_or_default();
                        if filter.allows(&data) {
                            out.push(present_map_row(&table, &id, &data));
                        }
                    }
                    Ok(out)
                }
            })
            .await?
        };
        return apply_query(&object, fields, rows, &input);
    }
    if let Some(rest) = object.strip_prefix("list/") {
        if !token.objects.allows(&object) {
            return Err(Error::forbidden("This agent token may not read that object."));
        }
        let id = rest.to_owned();
        return db
            .transact(move |conn, _| {
                let data = context::read(conn, token.owner)?;
                let Some(dataset) = data["datasets"]
                    .as_array()
                    .and_then(|list| list.iter().find(|d| d["id"].as_str() == Some(id.as_str())))
                else {
                    return Err(Error::missing_text(format!("No list named \"{id}\".")));
                };
                let fields: Vec<String> = dataset["fields"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|f| f.as_str().map(str::to_owned))
                    .collect();
                let rows = dataset["rows"].as_array().cloned().unwrap_or_default();
                apply_query(&object, fields, rows, &input)
            })
            .await;
    }
    let Some((app_id, table_name)) = object.rsplit_once('/') else {
        return Err(Error::bad(
            "Name an object as map/<name>, <app id>/<table> or list/<id>.",
        ));
    };
    if !token.objects.allows(&object) {
        return Err(Error::forbidden("This agent token may not read that object."));
    }
    let app_id = app_id.to_owned();
    let table_name = table_name.to_owned();
    let email = token.as_email.clone();
    let owner_id = token.owner;
    let info = db
        .transact({
            let app_id = app_id.clone();
            let table_name_tx = table_name.clone();
            move |conn, now| {
                let app = load_app(conn, owner_id, &app_id, now)?;
                let schema = tables::schema_from(&app.snapshot["tables"])
                    .map_err(|e| Error::bad_text(e.message().to_owned()))?;
                let Some(table) = schema.table(&table_name_tx) else {
                    return Err(Error::missing_text(format!(
                        "No table named \"{table_name_tx}\" in this app."
                    )));
                };
                let fields: Vec<String> = table.columns.iter().map(|c| c.name.clone()).collect();
                let rule = crate::rows::hosted_rule(conn, &app.id)?;
                Ok((app, schema, fields, rule))
            }
        })
        .await?;
    let (app, schema, fields, hosted_rule) = info;
    let rows: Vec<Value> = if app.hosted {
        match &email {
            Some(email) => {
                let reply = crate::cloud::owner_call(json!({
                    "op": "view-as", "id": app.id, "email": email, "rule": hosted_rule
                }))
                .await?;
                reply["tables"][table_name.as_str()]["rows"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            }
            None => {
                let reply = crate::cloud::owner_call(json!({
                    "op": "table", "id": app.id, "table": table_name
                }))
                .await?;
                reply["rows"].as_array().cloned().unwrap_or_default()
            }
        }
    } else {
        db.transact(move |conn, _| {
            let viewer = match &email {
                Some(email) => crate::rows::Viewer::Person(email.clone()),
                None => crate::rows::Viewer::Owner,
            };
            let scope = crate::rows::scope_as(conn, &app.id, viewer)?;
            tables::table_rows(conn, &scope, &schema, &table_name)
        })
        .await?
    };
    apply_query(&object, fields, rows, &input)
}

// ---------------------------------------------------------------- action metadata

#[derive(Clone, Debug)]
struct ActionMeta {
    name: String,
    label: Option<String>,
    who: Option<Vec<String>>,
    owner_only: bool,
    writes: Option<Vec<String>>,
    confirm: Option<String>,
    reason: bool,
    code: String,
}

impl ActionMeta {
    fn who_allows(&self, role: &str) -> bool {
        if role == "owner" {
            return true;
        }
        match &self.who {
            Some(list) => list.iter().any(|w| w == "anyone" || w == role),
            None => !self.owner_only,
        }
    }
    fn inputs(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut rest = self.code.as_str();
        while let Some(at) = rest.find("input.") {
            rest = &rest[at + 6..];
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty()
                && !out.contains(&name)
                && name.as_bytes()[0].is_ascii_lowercase()
                && out.len() < 20
            {
                out.push(name);
            }
        }
        out.sort();
        out
    }
    fn as_functions(&self) -> tables::Functions {
        tables::Functions {
            items: vec![tables::Function {
                name: self.name.clone(),
                code: self.code.clone(),
                http: None,
                owner_only: self.owner_only,
                label: self.label.clone(),
                writes: self.writes.clone(),
                who: self.who.clone(),
                confirm: self.confirm.clone(),
                reason: self.reason,
            }],
        }
    }
}

fn action_metas(snapshot: &Value) -> Vec<ActionMeta> {
    let Some(map) = snapshot["functions"].as_object() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (name, spec) in map {
        if !valid_ident(name) {
            continue;
        }
        let Some(code) = spec["code"].as_str().filter(|c| !c.trim().is_empty()) else {
            continue;
        };
        let who = match &spec["who"] {
            Value::String(s) => Some(vec![s.clone()]),
            Value::Array(items) => Some(
                items
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect(),
            ),
            _ => None,
        };
        let writes = spec["writes"].as_array().map(|items| {
            let mut list: Vec<String> = items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            list.sort();
            list.dedup();
            list
        });
        out.push(ActionMeta {
            name: name.clone(),
            label: spec["label"].as_str().map(str::to_owned),
            who,
            owner_only: spec["ownerOnly"] == true,
            writes,
            confirm: spec["confirm"].as_str().map(str::to_owned),
            reason: spec["reason"] == true,
            code: code.to_owned(),
        });
    }
    out
}

struct AppRow {
    id: String,
    snapshot: Value,
    hosted: bool,
    closed: bool,
    deadline: i64,
}

fn load_app(conn: &Connection, owner_id: i64, app_id: &str, now: i64) -> Outcome<AppRow> {
    let row: Option<(String, Option<i64>, i64, Option<String>)> = conn
        .query_row(
            "SELECT a.snapshot, a.closed, a.deadline, d.id FROM custom_apps a
             LEFT JOIN deployments d ON d.id=a.id WHERE a.id=?1 AND a.owner=?2",
            params![app_id, owner_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((snapshot, closed, deadline, deployed)) = row else {
        return Err(Error::missing_text(format!("No app with id \"{app_id}\".")));
    };
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
    let app = AppRow {
        id: app_id.to_owned(),
        snapshot,
        hosted: deployed.is_some(),
        closed: closed.is_some(),
        deadline,
    };
    if app.closed || app.deadline <= now {
        return Err(Error::gone());
    }
    Ok(app)
}

fn valid_ident(s: &str) -> bool {
    let mut bytes = s.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z'))
        && s.len() <= 63
        && bytes.all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

fn valid_qualified_table(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    (parts.len() == 1 || parts.len() == 2) && parts.iter().all(|p| valid_ident(p))
}

fn validate_input(input: &Value) -> Outcome<()> {
    if !input.is_object() {
        return Err(Error::bad("Function input must be a JSON object."));
    }
    let text = input.to_string();
    if text.len() > 32_000 {
        return Err(Error::bad("Keep function input under 32 KB."));
    }
    fn walk(value: &Value, depth: usize) -> Outcome<()> {
        if depth > 100 {
            return Err(Error::bad("Function input is nested too deeply."));
        }
        if let Value::Number(n) = value
            && !n.as_f64().is_some_and(f64::is_finite)
        {
            return Err(Error::bad("Numbers must be finite."));
        }
        match value {
            Value::Array(items) => {
                for item in items {
                    walk(item, depth + 1)?;
                }
            }
            Value::Object(map) => {
                for (key, item) in map {
                    if key.contains('\0') {
                        return Err(Error::bad("Function input has an invalid key."));
                    }
                    walk(item, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    walk(input, 0)
}

// ---------------------------------------------------------------- write-back rules

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transition {
    field: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    object: String,
    #[serde(default)]
    table: Option<String>,
    #[serde(default)]
    key: Option<String>,
    #[serde(default, rename = "keyColumn")]
    key_column: Option<String>,
    #[serde(default)]
    columns: BTreeMap<String, String>,
    #[serde(default)]
    issue: Option<String>,
    transition: Option<Transition>,
    #[serde(default)]
    fields: BTreeMap<String, String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    properties: BTreeMap<String, String>,
}

const SOURCES: [&str; 3] = ["postgres", "jira", "hubspot"];

fn validate_rule(source: &str, value: &Value) -> Result<Rule, String> {
    let rule: Rule =
        serde_json::from_value(value.clone()).map_err(|e| format!("Invalid rule: {e}"))?;
    if !valid_ident(&rule.object) {
        return Err("Rule object must be lowercase letters, digits or _.".into());
    }
    match source {
        "postgres" => {
            let table = rule.table.as_deref().ok_or("A Postgres rule needs table.")?;
            if !valid_qualified_table(table) {
                return Err("Postgres table must be name or schema.name in lowercase letters, digits or _.".into());
            }
            let key = rule.key.as_deref().ok_or("A Postgres rule needs key (the map column holding the row key).")?;
            if key != "id" && !valid_ident(key) {
                return Err("Postgres key must be id or a lowercase column name.".into());
            }
            let key_col = rule.key_column.as_deref().unwrap_or(key);
            if !valid_ident(key_col) {
                return Err("Postgres keyColumn must be a lowercase column name.".into());
            }
            if rule.columns.is_empty() {
                return Err("A Postgres rule needs columns: map column to database column.".into());
            }
            for (map_col, db_col) in &rule.columns {
                if map_col != "id" && !valid_ident(map_col) {
                    return Err("Rule columns must be lowercase map column names.".into());
                }
                if !valid_ident(db_col) {
                    return Err("Rule database columns must be lowercase names.".into());
                }
            }
        }
        "jira" => {
            let issue = rule.issue.as_deref().ok_or("A Jira rule needs issue (the map column holding the issue key).")?;
            if issue != "id" && !valid_ident(issue) {
                return Err("Jira issue must be id or a lowercase column name.".into());
            }
            if let Some(t) = &rule.transition
                && !valid_ident(&t.field)
            {
                return Err("Jira transition field must be a lowercase column name.".into());
            }
            if rule.transition.is_none() && rule.fields.is_empty() {
                return Err("A Jira rule needs transition or fields.".into());
            }
            for (map_col, jira_field) in &rule.fields {
                if map_col != "id" && !valid_ident(map_col) {
                    return Err("Jira field map columns must be lowercase names.".into());
                }
                if !jira_field_ok(jira_field) {
                    return Err("Jira field names must be letters, digits, _ or -.".into());
                }
            }
        }
        "hubspot" => {
            let kind = rule.kind.as_deref().ok_or("A HubSpot rule needs kind: deal or contact.")?;
            if kind != "deal" && kind != "contact" {
                return Err("HubSpot kind must be deal or contact.".into());
            }
            let id = rule.id.as_deref().ok_or("A HubSpot rule needs id (the map column holding the record id).")?;
            if id != "id" && !valid_ident(id) {
                return Err("HubSpot id must be id or a lowercase column name.".into());
            }
            if rule.properties.is_empty() {
                return Err("A HubSpot rule needs properties: map column to property name.".into());
            }
            for (map_col, prop) in &rule.properties {
                if map_col != "id" && !valid_ident(map_col) {
                    return Err("HubSpot map columns must be lowercase names.".into());
                }
                if !jira_field_ok(prop) {
                    return Err("HubSpot property names must be letters, digits, _ or -.".into());
                }
            }
        }
        _ => return Err("Unknown source.".into()),
    }
    Ok(rule)
}

fn jira_field_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn connection_available(conn: &Connection, owner_id: i64, source: &str) -> bool {
    match source {
        "hubspot" => {
            connectors::load(conn, owner_id, "hubspot").ok().flatten().is_some()
                || connectors::load(conn, owner_id, "crm").ok().flatten().is_some()
        }
        _ => connectors::load(conn, owner_id, source).ok().flatten().is_some(),
    }
}

/// Where write-back for a source lands, as a hash: the Postgres host, port and database, the
/// Jira site and account, or the HubSpot token. Passwords are left out, so a new Postgres
/// password keeps the same fingerprint. Empty when the source is not connected.
fn conn_fingerprint(conn: &Connection, owner_id: i64, source: &str) -> String {
    let body = match source {
        "hubspot" => connectors::load(conn, owner_id, "hubspot")
            .ok()
            .flatten()
            .or_else(|| connectors::load(conn, owner_id, "crm").ok().flatten()),
        _ => connectors::load(conn, owner_id, source).ok().flatten(),
    };
    let Some(body) = body else {
        return String::new();
    };
    let target = match source {
        "postgres" => {
            let url = body["url"].as_str().unwrap_or_default();
            match url.parse::<tokio_postgres::Config>() {
                Ok(cfg) => format!(
                    "pg|{:?}|{:?}|{}",
                    cfg.get_hosts(),
                    cfg.get_ports(),
                    cfg.get_dbname().unwrap_or_default()
                ),
                Err(_) => format!("pg|{url}"),
            }
        }
        "jira" => format!(
            "jira|{}|{}",
            body["site"].as_str().unwrap_or_default().trim().trim_end_matches('/').to_lowercase(),
            body["email"].as_str().unwrap_or_default().trim().to_lowercase()
        ),
        _ => format!(
            "hubspot|{}",
            body["token"].as_str().or_else(|| body["apiKey"].as_str()).unwrap_or_default()
        ),
    };
    Sha256::digest(target.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Refuses a write when the connection changed after the rules were saved, so rows never go to
/// a database or account nobody set write-back up for.
fn check_fingerprint(conn: &Connection, owner_id: i64, source: &str) -> Result<(), String> {
    let saved: String = conn
        .query_row(
            "SELECT conn_fp FROM writeback_rules WHERE owner=?1 AND source=?2",
            params![owner_id, source],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    // An empty fingerprint was saved before the source was connected (or by
    // an older server). Once a connection exists it names no target, so the
    // write waits until the rules are saved again against that connection.
    if saved == conn_fingerprint(conn, owner_id, source) {
        return Ok(());
    }
    Err("The connection changed after write-back was set up. Save the write-back rules again to send changes to the new connection.".into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RulesInput {
    enabled: bool,
    #[serde(default)]
    rules: Vec<Value>,
}

async fn put_rules(
    State(db): State<Database>,
    h: HeaderMap,
    Path(source): Path<String>,
    Json(input): Json<RulesInput>,
) -> Outcome<Json<Value>> {
    if !SOURCES.contains(&source.as_str()) {
        return Err(Error::bad("Source must be postgres, jira or hubspot."));
    }
    if input.rules.len() > 50 {
        return Err(Error::bad("Keep at most 50 write-back rules per source."));
    }
    let mut cleaned = Vec::new();
    for value in &input.rules {
        let rule = validate_rule(&source, value).map_err(Error::bad_text)?;
        cleaned.push(serde_json::to_value(rule)?);
    }
    let source_name = source.clone();
    db.transact(move |conn, now| {
        let user = session_owner(conn, &h)?;
        if input.enabled && !connection_available(conn, user, &source_name) {
            let label = match source_name.as_str() {
                "postgres" => "Postgres",
                "jira" => "Jira",
                _ => "HubSpot",
            };
            return Err(Error::bad_text(format!(
                "Connect {label} before turning on write-back for it."
            )));
        }
        conn.execute(
            "INSERT INTO writeback_rules(owner,source,enabled,rules,updated,conn_fp) VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(owner,source) DO UPDATE SET enabled=?3, rules=?4, updated=?5, conn_fp=?6",
            params![
                user,
                source_name,
                if input.enabled { 1 } else { 0 },
                Value::Array(cleaned).to_string(),
                now,
                conn_fingerprint(conn, user, &source_name)
            ],
        )?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"ok": true, "source": source})))
}

async fn get_rules(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let mut out = Map::new();
        for source in SOURCES {
            let row: Option<(i64, String)> = conn
                .query_row(
                    "SELECT enabled, rules FROM writeback_rules WHERE owner=?1 AND source=?2",
                    params![user, source],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (enabled, rules) = match row {
                Some((e, text)) => (
                    e != 0,
                    serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!([])),
                ),
                None => (false, json!([])),
            };
            out.insert(
                source.to_owned(),
                json!({
                    "enabled": enabled,
                    "rules": rules,
                    "connected": connection_available(conn, user, source),
                }),
            );
        }
        Ok(Json(Value::Object(out)))
    })
    .await
}

fn enabled_rules(conn: &Connection, owner_id: i64) -> Outcome<Vec<(String, Rule)>> {
    let mut out = Vec::new();
    for source in SOURCES {
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT enabled, rules FROM writeback_rules WHERE owner=?1 AND source=?2",
                params![owner_id, source],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((enabled, text)) = row else {
            continue;
        };
        if enabled == 0 {
            continue;
        }
        if let Ok(list) = serde_json::from_str::<Value>(&text)
            && let Some(items) = list.as_array()
        {
            for item in items {
                if let Ok(rule) = serde_json::from_value::<Rule>(item.clone()) {
                    out.push((source.to_owned(), rule));
                }
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- changes and jobs

#[derive(Clone, Debug)]
struct Change {
    op: &'static str,
    table: String,
    id: String,
    before: Map<String, Value>,
    after: Map<String, Value>,
    changed: BTreeMap<String, Value>,
}

fn rows_map(rows: &[Value]) -> BTreeMap<String, Map<String, Value>> {
    let mut out = BTreeMap::new();
    for row in rows {
        let Some(obj) = row.as_object() else { continue };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        let data: Map<String, Value> = obj
            .iter()
            .filter(|(k, _)| k.as_str() != "id")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        out.insert(id.to_owned(), data);
    }
    out
}

fn diff_tables(
    before: &BTreeMap<String, Vec<Value>>,
    after: &BTreeMap<String, Vec<Value>>,
    only: &BTreeSet<String>,
) -> Vec<Change> {
    let mut out = Vec::new();
    for table in only {
        let b = rows_map(before.get(table).map(Vec::as_slice).unwrap_or(&[]));
        let a = rows_map(after.get(table).map(Vec::as_slice).unwrap_or(&[]));
        let mut ids: BTreeSet<String> = b.keys().cloned().collect();
        ids.extend(a.keys().cloned());
        for id in ids {
            match (b.get(&id), a.get(&id)) {
                (None, Some(new)) => out.push(Change {
                    op: "insert",
                    table: table.clone(),
                    id: id.clone(),
                    before: Map::new(),
                    after: new.clone(),
                    changed: new.clone().into_iter().collect(),
                }),
                (Some(old), None) => out.push(Change {
                    op: "delete",
                    table: table.clone(),
                    id: id.clone(),
                    before: old.clone(),
                    after: Map::new(),
                    changed: BTreeMap::new(),
                }),
                (Some(old), Some(new)) if old != new => {
                    let mut changed = BTreeMap::new();
                    for (k, v) in new {
                        if old.get(k) != Some(v) {
                            changed.insert(k.clone(), v.clone());
                        }
                    }
                    out.push(Change {
                        op: "update",
                        table: table.clone(),
                        id: id.clone(),
                        before: old.clone(),
                        after: new.clone(),
                        changed,
                    });
                }
                _ => {}
            }
        }
    }
    out
}

fn audit_changes(changes: &[Change]) -> Value {
    let list: Vec<Value> = changes
        .iter()
        .take(20)
        .map(|c| match c.op {
            "update" => json!({
                "op": "update", "table": c.table, "id": c.id,
                "before": c.changed.keys().map(|k| (k.clone(), c.before.get(k).cloned().unwrap_or(Value::Null))).collect::<Map<_, _>>(),
                "after": c.changed.clone(),
            }),
            "insert" => json!({"op": "insert", "table": c.table, "id": c.id, "after": c.after}),
            _ => json!({"op": "delete", "table": c.table, "id": c.id, "before": c.before}),
        })
        .collect();
    json!(list)
}

fn scalar_key(value: &Value) -> Option<Value> {
    match value {
        Value::String(s) if !s.is_empty() && s.len() <= 500 => Some(Value::String(s.clone())),
        Value::Number(n) => Some(Value::Number(n.clone())),
        _ => None,
    }
}

fn row_key(
    key: &str,
    row_id: &str,
    before: &Map<String, Value>,
    after: &Map<String, Value>,
    prefer_before: bool,
) -> Option<Value> {
    if key == "id" {
        return Some(json!(row_id));
    }
    let value = if prefer_before {
        before.get(key).or_else(|| after.get(key))
    } else {
        after.get(key).or_else(|| before.get(key))
    };
    scalar_key(value.unwrap_or(&Value::Null))
}

fn unsupported(message: &str) -> Value {
    json!({"op": "unsupported", "message": message})
}

fn build_ops(source: &str, rule: &Rule, change: &Change) -> Vec<Result<Value, String>> {
    let mut out = Vec::new();
    match source {
        "postgres" => {
            let table = rule.table.clone().unwrap_or_default();
            let key = rule.key.clone().unwrap_or_default();
            let key_col = rule.key_column.clone().unwrap_or_else(|| key.clone());
            let Some(key_value) = row_key(&key, &change.id, &change.before, &change.after, change.op != "insert") else {
                out.push(Err(format!(
                    "The row has no value for key column \"{key}\"."
                )));
                return out;
            };
            let quote_table = table
                .split('.')
                .map(|p| format!("\"{p}\""))
                .collect::<Vec<_>>()
                .join(".");
            match change.op {
                "update" => {
                    let mut sets = Vec::new();
                    let mut args = Vec::new();
                    for (map_col, db_col) in &rule.columns {
                        if let Some(value) = change.changed.get(map_col) {
                            sets.push(format!("\"{db_col}\" = ${}", args.len() + 1));
                            args.push(value.clone());
                        }
                    }
                    if sets.is_empty() {
                        return out;
                    }
                    args.push(key_value);
                    let sql = format!(
                        "UPDATE {quote_table} SET {} WHERE \"{key_col}\" = ${}",
                        sets.join(", "),
                        args.len()
                    );
                    out.push(Ok(json!({"op": "pg_update", "sql": sql, "args": args})));
                }
                "insert" => {
                    let mut cols = Vec::new();
                    let mut args = Vec::new();
                    for (map_col, db_col) in &rule.columns {
                        if let Some(value) = change.after.get(map_col)
                            && !value.is_null()
                        {
                            cols.push(format!("\"{db_col}\""));
                            args.push(value.clone());
                        }
                    }
                    if cols.is_empty() {
                        return out;
                    }
                    let marks: Vec<String> =
                        (1..=args.len()).map(|i| format!("${i}")).collect();
                    let sql = format!(
                        "INSERT INTO {quote_table} ({}) VALUES ({})",
                        cols.join(", "),
                        marks.join(", ")
                    );
                    out.push(Ok(json!({"op": "pg_insert", "sql": sql, "args": args})));
                }
                _ => out.push(Ok(unsupported(
                    "Delete write-back is not supported. Remove the row in the source.",
                ))),
            }
        }
        "jira" => {
            let issue_col = rule.issue.clone().unwrap_or_default();
            let Some(issue_value) = row_key(&issue_col, &change.id, &change.before, &change.after, change.op != "insert") else {
                out.push(Err(format!(
                    "The row has no value for issue column \"{issue_col}\"."
                )));
                return out;
            };
            let issue = match &issue_value {
                Value::String(s) => s.trim().to_ascii_uppercase(),
                _ => String::new(),
            };
            if !connectors::valid_key(&issue) {
                out.push(Err("The issue key must look like KEY-123.".into()));
                return out;
            }
            let changed: BTreeMap<String, Value> = if change.op == "insert" {
                change.after.clone().into_iter().collect()
            } else {
                change.changed.clone()
            };
            if change.op == "delete" {
                out.push(Ok(unsupported(
                    "Delete write-back is not supported for Jira.",
                )));
                return out;
            }
            if let Some(t) = &rule.transition
                && let Some(value) = changed.get(&t.field)
            {
                match value.as_str().filter(|s| !s.trim().is_empty()) {
                    Some(to) => out.push(Ok(json!({
                        "op": "jira_transition", "issue": issue, "to": to.trim()
                    }))),
                    None => out.push(Err(format!(
                        "The row has no status for \"{}\".",
                        t.field
                    ))),
                }
            }
            for (map_col, jira_field) in &rule.fields {
                if let Some(value) = changed.get(map_col) {
                    out.push(Ok(json!({
                        "op": "jira_field", "issue": issue, "field": jira_field, "value": value
                    })));
                }
            }
        }
        "hubspot" => {
            let kind = rule.kind.clone().unwrap_or_default();
            let id_col = rule.id.clone().unwrap_or_default();
            if change.op != "update" {
                out.push(Ok(unsupported(
                    "HubSpot write-back updates existing deals or contacts only.",
                )));
                return out;
            }
            let Some(id_value) = row_key(&id_col, &change.id, &change.before, &change.after, true) else {
                out.push(Err(format!(
                    "The row has no value for HubSpot id column \"{id_col}\"."
                )));
                return out;
            };
            let id = match &id_value {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                out.push(Err("The HubSpot record id is not valid.".into()));
                return out;
            }
            let mut properties = Map::new();
            for (map_col, prop) in &rule.properties {
                if let Some(value) = change.changed.get(map_col) {
                    properties.insert(prop.clone(), value.clone());
                }
            }
            if properties.is_empty() {
                return out;
            }
            out.push(Ok(json!({
                "op": "hubspot_update", "kind": kind, "id": id, "properties": properties
            })));
        }
        _ => {}
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn insert_job(
    conn: &Connection,
    owner_id: i64,
    audit_id: i64,
    app: &str,
    action: &str,
    caller: &str,
    object: &str,
    row_id: &str,
    source: &str,
    op: &Value,
    initial_error: Option<&str>,
    now: i64,
) -> Outcome<String> {
    let id = model::token();
    let status = if initial_error.is_some() { "failed" } else { "pending" };
    conn.execute(
        "INSERT INTO writeback_jobs(id,owner,audit_id,app,action,caller,object,row_id,source,op,status,error,attempts,created,updated)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,0,?13,?13)",
        params![
            id,
            owner_id,
            audit_id,
            app,
            action,
            caller,
            object,
            row_id,
            source,
            op.to_string(),
            status,
            initial_error,
            now
        ],
    )?;
    Ok(id)
}

/// Turn changes into write-back jobs for the matching enabled rules.
#[allow(clippy::too_many_arguments)]
fn enqueue_jobs(
    conn: &Connection,
    owner_id: i64,
    audit_id: i64,
    app: &str,
    action: &str,
    caller: &str,
    table_rules: &[(String, String, Rule)],
    changes: &[Change],
    now: i64,
) -> Outcome<Vec<String>> {
    let mut ids = Vec::new();
    for change in changes {
        for (table, source, rule) in table_rules {
            if table != &change.table {
                continue;
            }
            for built in build_ops(source, rule, change) {
                match built {
                    Ok(op) => {
                        let id = insert_job(
                            conn,
                            owner_id,
                            audit_id,
                            app,
                            action,
                            caller,
                            &rule.object,
                            &change.id,
                            source,
                            &op,
                            None,
                            now,
                        )?;
                        ids.push(id);
                    }
                    Err(message) => {
                        let id = insert_job(
                            conn,
                            owner_id,
                            audit_id,
                            app,
                            action,
                            caller,
                            &rule.object,
                            &change.id,
                            source,
                            &unsupported(&message),
                            Some(&message),
                            now,
                        )?;
                        ids.push(id);
                    }
                }
            }
        }
    }
    Ok(ids)
}

fn table_rules_for(
    snapshot: &Value,
    rules: &[(String, Rule)],
) -> Vec<(String, String, Rule)> {
    let mut out = Vec::new();
    let Some(tables_map) = snapshot["tables"].as_object() else {
        return out;
    };
    for (table_name, spec) in tables_map {
        let object = spec["object"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| table_name.clone());
        for (source, rule) in rules {
            if rule.object == object {
                out.push((table_name.clone(), source.clone(), rule.clone()));
            }
        }
    }
    out
}

// ---------------------------------------------------------------- executing source writes

enum ConnCfg {
    Pg(PgConfig),
    Jira(JiraConfig),
    Hubspot(String),
}

#[cfg(test)]
static TEST_HUBSPOT_BASE: Mutex<Option<String>> = Mutex::new(None);

#[cfg(test)]
fn set_test_hubspot_base(url: Option<&str>) {
    *TEST_HUBSPOT_BASE.lock().unwrap() = url.map(str::to_owned);
}

fn hubspot_base() -> String {
    #[cfg(test)]
    if let Some(url) = TEST_HUBSPOT_BASE.lock().unwrap().clone() {
        return url.trim_end_matches('/').to_owned();
    }
    "https://api.hubapi.com".to_owned()
}

fn load_conn(conn: &Connection, owner_id: i64, source: &str) -> Result<ConnCfg, String> {
    match source {
        "postgres" => {
            let body = connectors::load(conn, owner_id, "postgres")
                .map_err(|e| e.message().to_owned())?
                .ok_or("Postgres is not connected in this workspace.")?;
            let cfg = connectors::parse_pg(&body).map_err(|e| e.message().to_owned())?;
            Ok(ConnCfg::Pg(cfg))
        }
        "jira" => {
            let body = connectors::load(conn, owner_id, "jira")
                .map_err(|e| e.message().to_owned())?
                .ok_or("Jira is not connected in this workspace.")?;
            let cfg = connectors::parse_jira(&body).map_err(|e| e.message().to_owned())?;
            Ok(ConnCfg::Jira(cfg))
        }
        "hubspot" => {
            let body = connectors::load(conn, owner_id, "hubspot")
                .ok()
                .flatten()
                .or_else(|| connectors::load(conn, owner_id, "crm").ok().flatten())
                .ok_or("HubSpot is not connected in this workspace.")?;
            let token = body["token"]
                .as_str()
                .or_else(|| body["apiKey"].as_str())
                .filter(|t| !t.trim().is_empty())
                .ok_or("The HubSpot connection has no token.")?;
            Ok(ConnCfg::Hubspot(token.to_owned()))
        }
        _ => Err("Unknown write-back source.".into()),
    }
}

fn pg_changed_count(text: &str) -> Option<i64> {
    text.split_whitespace().next()?.parse().ok()
}

async fn execute_op(cfg: &ConnCfg, op: &Value) -> Result<String, String> {
    let kind = op["op"].as_str().unwrap_or("");
    match (cfg, kind) {
        (ConnCfg::Pg(cfg), "pg_update" | "pg_insert") => {
            let sql = op["sql"].as_str().ok_or("The write-back job has no SQL.")?;
            let args: Vec<Value> = op["args"].as_array().cloned().unwrap_or_default();
            let reply = connectors::pg_write(cfg, sql, &args)
                .await
                .map_err(|e: CError| e.message())?;
            let changed = pg_changed_count(&reply).unwrap_or(0);
            if changed != 1 {
                return Err(format!(
                    "Postgres changed {changed} rows. Write-back expects exactly one row by key."
                ));
            }
            Ok(format!("{changed} row changed"))
        }
        (ConnCfg::Jira(cfg), "jira_transition") => {
            let issue = op["issue"].as_str().unwrap_or("");
            let to = op["to"].as_str().unwrap_or("");
            connectors::jira_transition(cfg, issue, to)
                .await
                .map_err(|e: CError| e.message())
        }
        (ConnCfg::Jira(cfg), "jira_field") => {
            let issue = op["issue"].as_str().unwrap_or("");
            let field = op["field"].as_str().unwrap_or("");
            let value = op.get("value").cloned().unwrap_or(Value::Null);
            connectors::jira_set_field(cfg, issue, field, &value)
                .await
                .map_err(|e: CError| e.message())
        }
        (ConnCfg::Hubspot(token), "hubspot_update") => {
            let kind = match op["kind"].as_str().unwrap_or("deal") {
                "deal" | "deals" => "deals",
                "contact" | "contacts" => "contacts",
                "company" | "companies" => "companies",
                _ => return Err("HubSpot write-back supports deals, contacts and companies.".into()),
            };
            let id = op["id"].as_str().unwrap_or("");
            if id.is_empty() || id.len() > 32 || !id.bytes().all(|b| b.is_ascii_digit()) {
                return Err("Name the HubSpot record by its numeric id.".into());
            }
            let properties = op["properties"].clone();
            let url = format!(
                "{}/crm/v3/objects/{kind}/{id}",
                hubspot_base()
            );
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "Could not start the HubSpot request.".to_owned())?;
            let response = client
                .patch(url)
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept", "application/json")
                .json(&json!({"properties": properties}))
                .send()
                .await
                .map_err(|_| "HubSpot did not answer. Try again in a moment.".to_owned())?;
            if response.status().is_success() {
                Ok(format!("Updated {kind} {id}"))
            } else {
                Err(format!(
                    "HubSpot refused the update with HTTP {}.",
                    response.status().as_u16()
                ))
            }
        }
        (_, "unsupported") => Err(op["message"]
            .as_str()
            .unwrap_or("This write-back is not supported.")
            .to_owned()),
        _ => Err("The write-back job does not match its connection.".into()),
    }
}

struct JobRow {
    id: String,
    audit_id: Option<i64>,
    app: String,
    action: String,
    caller: String,
    object: String,
    row_id: String,
    source: String,
    op: Value,
    status: String,
    error: Option<String>,
    attempts: i64,
    created: i64,
    updated: i64,
}

fn job_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<JobRow> {
    Ok(JobRow {
        id: row.get(0)?,
        audit_id: row.get(2)?,
        app: row.get(3)?,
        action: row.get(4)?,
        caller: row.get(5)?,
        object: row.get(6)?,
        row_id: row.get(7)?,
        source: row.get(8)?,
        op: serde_json::from_str(&row.get::<_, String>(9)?).unwrap_or(Value::Null),
        status: row.get(10)?,
        error: row.get(11)?,
        attempts: row.get(12)?,
        created: row.get(13)?,
        updated: row.get(14)?,
    })
}

fn job_view(job: &JobRow) -> Value {
    json!({
        "id": job.id,
        "app": job.app,
        "action": job.action,
        "caller": job.caller,
        "object": job.object,
        "rowId": job.row_id,
        "source": job.source,
        "op": job.op["op"],
        "status": job.status,
        "error": job.error,
        "retry": job.status == "failed",
        "attempts": job.attempts,
        "auditId": job.audit_id,
        "createdAt": job.created,
        "updatedAt": job.updated,
    })
}

fn refresh_audit_sources(conn: &Connection, audit_id: i64) -> Outcome<()> {
    let mut stmt = conn.prepare(
        "SELECT id, source, status, error FROM writeback_jobs WHERE audit_id=?1 ORDER BY created, rowid",
    )?;
    let list = stmt
        .query_map([audit_id], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "source": r.get::<_, String>(1)?,
                "status": r.get::<_, String>(2)?,
                "error": r.get::<_, Option<String>>(3)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    conn.execute(
        "UPDATE action_audit SET source_writes=?1 WHERE id=?2",
        params![Value::Array(list).to_string(), audit_id],
    )?;
    Ok(())
}

async fn execute_job(db: &Database, owner_id: i64, job_id: &str) -> Outcome<Value> {
    let loaded = db
        .transact({
            let job_id = job_id.to_owned();
            move |conn, _| {
                let job = conn
                    .query_row(
                        "SELECT id,owner,audit_id,app,action,caller,object,row_id,source,op,status,error,attempts,created,updated
                         FROM writeback_jobs WHERE id=?1 AND owner=?2",
                        params![job_id, owner_id],
                        job_row,
                    )
                    .optional()?
                    .ok_or_else(Error::missing)?;
                let cfg = if job.status == "pending" || job.status == "failed" {
                    check_fingerprint(conn, owner_id, &job.source)
                        .and_then(|()| load_conn(conn, owner_id, &job.source))
                } else {
                    Ok(ConnCfg::Hubspot(String::new()))
                };
                Ok((job, cfg))
            }
        })
        .await?;
    let (job, cfg) = loaded;
    if job.status == "done" {
        return Ok(job_view(&job));
    }
    let result = match &cfg {
        Ok(cfg) => execute_op(cfg, &job.op).await,
        Err(message) => Err(message.clone()),
    };
    let id = job.id.clone();
    let view = db
        .transact(move |conn, now| {
            let (status, error) = match &result {
                Ok(_) => ("done", None),
                Err(message) => ("failed", Some(message.clone())),
            };
            conn.execute(
                "UPDATE writeback_jobs SET status=?1, error=?2, attempts=attempts+1, updated=?3 WHERE id=?4",
                params![status, error, now, id],
            )?;
            if let Some(audit_id) = job.audit_id {
                refresh_audit_sources(conn, audit_id)?;
            }
            let job = conn.query_row(
                "SELECT id,owner,audit_id,app,action,caller,object,row_id,source,op,status,error,attempts,created,updated
                 FROM writeback_jobs WHERE id=?1",
                [&id],
                job_row,
            )?;
            Ok(job_view(&job))
        })
        .await?;
    Ok(view)
}

async fn run_jobs(db: &Database, owner_id: i64, job_ids: &[String]) -> Outcome<Vec<Value>> {
    let mut out = Vec::new();
    for id in job_ids {
        out.push(execute_job(db, owner_id, id).await?);
    }
    Ok(out)
}

// ---------------------------------------------------------------- actions list and call

async fn actions_list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let token = agent_token(conn, &h, now)?;
        let mut stmt = conn.prepare(
            "SELECT id,title,snapshot FROM custom_apps
             WHERE owner=?1 AND closed IS NULL AND deadline>?2 ORDER BY created, id",
        )?;
        let apps = stmt
            .query_map(params![token.owner, now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut items = Vec::new();
        for (app_id, title, snapshot) in apps {
            let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
            for meta in action_metas(&snapshot) {
                let id = format!("{app_id}/{}", meta.name);
                if !token.actions.allows(&id) {
                    continue;
                }
                items.push(json!({
                    "id": id,
                    "app": app_id,
                    "appTitle": title,
                    "name": meta.name,
                    "label": meta.label.clone().unwrap_or_else(|| meta.name.clone()),
                    "inputs": meta.inputs(),
                    "writes": meta.writes,
                    "confirm": meta.confirm.is_some(),
                    "confirmText": meta.confirm,
                    "reason": meta.reason,
                    "autoConfirm": token.auto_confirm.allows(&id),
                }));
            }
        }
        Ok(Json(json!({"items": items, "token": token.name})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CallInput {
    action: String,
    #[serde(default)]
    input: Option<Value>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    confirmed: bool,
}

#[allow(clippy::too_many_arguments)]
fn insert_audit(
    conn: &Connection,
    owner_id: i64,
    app: &str,
    action: &str,
    caller: &str,
    role: &str,
    reason: Option<&str>,
    ok: bool,
    error: Option<&str>,
    changes: &Value,
    now: i64,
) -> Outcome<i64> {
    conn.execute(
        "INSERT INTO action_audit(owner,app,action,caller,role,reason,ok,error,changes,source_writes,at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'[]',?10)",
        params![
            owner_id,
            app,
            action,
            caller,
            role,
            reason,
            if ok { 1 } else { 0 },
            error,
            changes.to_string(),
            now
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

struct PreAction {
    app: AppRow,
    meta: ActionMeta,
    schema: tables::Schema,
    table_rules: Vec<(String, String, Rule)>,
}

/// Run one named action through the server action path, apply write-back and
/// record one audit row. Used by agent calls, confirmations and the ops console.
#[allow(clippy::too_many_arguments)]
async fn execute_action(
    db: &Database,
    owner_id: i64,
    app_id: &str,
    name: &str,
    input: &Value,
    reason: Option<&str>,
    confirmed: bool,
    caller: &str,
    role: &str,
) -> Outcome<Value> {
    validate_input(input)?;
    let reason_clean = reason
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(r) = &reason_clean
        && r.chars().count() > 500
    {
        return Err(Error::bad("Keep the reason under 500 characters."));
    }
    let pre = db
        .transact({
            let app_id = app_id.to_owned();
            let name = name.to_owned();
            let reason_clean = reason_clean.clone();
            let role = role.to_owned();
            move |conn, now| {
                let app = load_app(conn, owner_id, &app_id, now)?;
                let meta = action_metas(&app.snapshot)
                    .into_iter()
                    .find(|m| m.name == name)
                    .ok_or_else(|| {
                        Error::bad_text(format!(
                            "This app has no server function \"{name}\"."
                        ))
                    })?;
                let check_role = if role == "agent" { "owner" } else { role.as_str() };
                if !meta.who_allows(check_role) {
                    return Err(Error::forbidden("You cannot run this action."));
                }
                if meta.reason && reason_clean.is_none() {
                    return Err(Error::bad(
                        "This action needs a reason. Add one and try again.",
                    ));
                }
                if meta.confirm.is_some() && !confirmed {
                    return Err(Error::bad("Confirm this action, then try again."));
                }
                let schema = if app.hosted {
                    tables::Schema::default()
                } else {
                    tables::schema_from(&app.snapshot["tables"])
                        .map_err(|e| Error::bad_text(e.message().to_owned()))?
                };
                let rules = enabled_rules(conn, owner_id)?;
                let table_rules = table_rules_for(&app.snapshot, &rules);
                            Ok(PreAction {
                    app,
                    meta,
                    schema,
                    table_rules,
                })
            }
        })
        .await?;
    if pre.app.hosted {
        execute_hosted(db, owner_id, pre, name, input, reason_clean.as_deref(), confirmed, caller, role)
            .await
    } else {
        execute_local(db, owner_id, pre, name, input, reason_clean.as_deref(), caller, role).await
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_local(
    db: &Database,
    owner_id: i64,
    pre: PreAction,
    name: &str,
    input: &Value,
    reason: Option<&str>,
    caller: &str,
    role: &str,
) -> Outcome<Value> {
    let app_id = pre.app.id.clone();
    let action_name = name.to_owned();
    let reason_owned = reason.map(str::to_owned);
    let caller_owned = caller.to_owned();
    let role_owned = role.to_owned();
    let input_tx = input.clone();
    let (app_tx, action_tx, caller_tx, role_tx, reason_tx) = (
        app_id.clone(),
        action_name.clone(),
        caller_owned.clone(),
        role_owned.clone(),
        reason_owned.clone(),
    );
    let result = db
        .transact(move |conn, now| {
            let scope = store::scope(conn, &app_tx)?;
            let mut before = BTreeMap::new();
            let mut all_tables = BTreeSet::new();
            for table in &pre.schema.tables {
                all_tables.insert(table.name.clone());
                let rows = tables::table_rows(conn, &scope, &pre.schema, &table.name)?;
                before.insert(table.name.clone(), rows);
            }
            // The agent path has already checked who may call and handled the
            // confirmation; pass the reason through to the action's own checks.
            let extras = crate::actions::Extras { reason: reason_tx.clone(), confirmed: true };
            let output = tables::call_action(
                conn,
                &scope,
                &pre.schema,
                &pre.meta.as_functions(),
                &action_tx,
                &input_tx,
                &crate::actions::Caller { role: "owner", email: None, demo: false },
                &extras,
                now,
            )?
            .0;
            let mut after = BTreeMap::new();
            for table in &pre.schema.tables {
                let rows = tables::table_rows(conn, &scope, &pre.schema, &table.name)?;
                after.insert(table.name.clone(), rows);
            }
            if let Some(writes) = &pre.meta.writes {
                for table in &all_tables {
                    if writes.contains(table) {
                        continue;
                    }
                    if before.get(table) != after.get(table) {
                        return Err(Error::forbidden_text(format!(
                            "This action may not change \"{table}\". Add it to the action's writes."
                        )));
                    }
                }
            }
            let mapped: BTreeSet<String> = pre
                .table_rules
                .iter()
                .map(|(table, _, _)| table.clone())
                .collect();
            let changes = diff_tables(&before, &after, &all_tables);
            let audit_json = audit_changes(&changes);
            let audit_id = insert_audit(
                conn,
                owner_id,
                &app_tx,
                &action_tx,
                &caller_tx,
                &role_tx,
                reason_tx.as_deref(),
                true,
                None,
                &audit_json,
                now,
            )?;
            let mapped_changes: Vec<Change> = changes
                .into_iter()
                .filter(|c| mapped.contains(&c.table))
                .collect();
            let jobs = enqueue_jobs(
                conn,
                owner_id,
                audit_id,
                &app_tx,
                &action_tx,
                &caller_tx,
                &pre.table_rules,
                &mapped_changes,
                now,
            )?;
            Ok((output, audit_id, audit_json, jobs))
        })
        .await;
    match result {
        Ok((output, audit_id, audit_json, jobs)) => {
            let writeback = run_jobs(db, owner_id, &jobs).await?;
            Ok(json!({
                "id": audit_id.to_string(),
                "auditId": audit_id,
                "ok": true,
                "output": output,
                "changes": audit_json,
                "writeback": writeback,
            }))
        }
        Err(error) => {
            let message = error.message().to_owned();
            db.transact(move |conn, now| {
                insert_audit(
                    conn,
                    owner_id,
                    &app_id,
                    &action_name,
                    &caller_owned,
                    &role_owned,
                    reason_owned.as_deref(),
                    false,
                    Some(&message),
                    &json!([]),
                    now,
                )?;
                Ok(())
            })
            .await?;
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_hosted(
    db: &Database,
    owner_id: i64,
    pre: PreAction,
    name: &str,
    input: &Value,
    reason: Option<&str>,
    confirmed: bool,
    caller: &str,
    role: &str,
) -> Outcome<Value> {
    let app_id = pre.app.id.clone();
    let mapped_tables: Vec<String> = {
        let mut set = BTreeSet::new();
        for (table, _, _) in &pre.table_rules {
            set.insert(table.clone());
        }
        set.into_iter().collect()
    };
    let mut before = BTreeMap::new();
    for table in &mapped_tables {
        if let Ok(reply) = crate::cloud::owner_call(json!({
            "op": "table", "id": app_id, "table": table
        }))
        .await
        {
            before.insert(
                table.clone(),
                reply["rows"].as_array().cloned().unwrap_or_default(),
            );
        }
    }
    let call = crate::cloud::owner_call(json!({
        "op": "fn",
        "id": app_id,
        "name": name,
        "input": input,
        "caller": {"role": "owner", "email": caller},
        "reason": reason,
        "confirmed": confirmed,
    }))
    .await;
    let reply = match call {
        Ok(reply) => reply,
        Err(error) => {
            let message = error.message().to_owned();
            let app = app_id.clone();
            let name_owned = name.to_owned();
            let caller_owned = caller.to_owned();
            let role_owned = role.to_owned();
            let reason_owned = reason.map(str::to_owned);
            db.transact(move |conn, now| {
                insert_audit(
                    conn,
                    owner_id,
                    &app,
                    &name_owned,
                    &caller_owned,
                    &role_owned,
                    reason_owned.as_deref(),
                    false,
                    Some(&message),
                    &json!([]),
                    now,
                )?;
                Ok(())
            })
            .await?;
            return Err(error);
        }
    };
    let output = reply["output"].clone();
    let mut after = BTreeMap::new();
    for table in &mapped_tables {
        if let Ok(reply) = crate::cloud::owner_call(json!({
            "op": "table", "id": app_id, "table": table
        }))
        .await
        {
            after.insert(
                table.clone(),
                reply["rows"].as_array().cloned().unwrap_or_default(),
            );
        }
    }
    let mapped: BTreeSet<String> = mapped_tables.iter().cloned().collect();
    let changes = diff_tables(&before, &after, &mapped);
    let audit_json = audit_changes(&changes);
    let name_owned = name.to_owned();
    let caller_owned = caller.to_owned();
    let role_owned = role.to_owned();
    let reason_owned = reason.map(str::to_owned);
    let audit_tx = audit_json.clone();
    let (audit_id, jobs) = db
        .transact(move |conn, now| {
            let audit_id = insert_audit(
                conn,
                owner_id,
                &app_id,
                &name_owned,
                &caller_owned,
                &role_owned,
                reason_owned.as_deref(),
                true,
                None,
                &audit_tx,
                now,
            )?;
            let jobs = enqueue_jobs(
                conn,
                owner_id,
                audit_id,
                &app_id,
                &name_owned,
                &caller_owned,
                &pre.table_rules,
                &changes,
                now,
            )?;
            Ok((audit_id, jobs))
        })
        .await?;
    let writeback = run_jobs(db, owner_id, &jobs).await?;
    Ok(json!({
        "id": audit_id.to_string(),
        "auditId": audit_id,
        "ok": true,
        "output": output,
        "changes": audit_json,
        "writeback": writeback,
    }))
}

async fn actions_call(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<CallInput>,
) -> Outcome<Json<Value>> {
    let Some((app_id, name)) = input.action.split_once('/') else {
        return Err(Error::bad("Name the action as <app id>/<name>."));
    };
    if !valid_action_id(&input.action) {
        return Err(Error::bad("Name the action as <app id>/<name>."));
    }
    let app_id = app_id.to_owned();
    let name = name.to_owned();
    let action_id = input.action.clone();
    let args = input.input.unwrap_or_else(|| json!({}));
    validate_input(&args)?;
    let reason = input.reason.clone();
    let _ = input.confirmed;
    let token = db
        .transact({
            let h = h.clone();
            move |conn, now| agent_token(conn, &h, now)
        })
        .await?;
    if !token.actions.allows(&action_id) {
        return Err(Error::forbidden(
            "This agent token is not allowed to call this action.",
        ));
    }
    let args_tx = args.clone();
    let precheck = db
        .transact({
            let app_id = app_id.clone();
            let name = name.clone();
            let reason = reason.clone();
            let action_id = action_id.clone();
            let token = token.clone();
            move |conn, now| {
                let app = load_app(conn, token.owner, &app_id, now)?;
                let meta = action_metas(&app.snapshot)
                    .into_iter()
                    .find(|m| m.name == name)
                    .ok_or_else(|| {
                        Error::bad_text(format!(
                            "This app has no server function \"{name}\"."
                        ))
                    })?;
                if !meta.who_allows("owner") {
                    return Err(Error::forbidden("You cannot run this action."));
                }
                if meta.reason_check(&reason) {
                    return Err(Error::bad(
                        "This action needs a reason. Add one and try again.",
                    ));
                }
                if meta.confirm.is_some() && !token.auto_confirm.allows(&action_id) {
                    let id = model::token();
                    conn.execute(
                        "INSERT INTO action_confirmations(id,owner,app,action,input,reason,caller,status,created)
                         VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8)",
                        params![
                            id,
                            token.owner,
                            app_id,
                            name,
                            args_tx.to_string(),
                            reason.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                            token.name,
                            now
                        ],
                    )?;
                    return Ok((Some(json!({
                        "id": id,
                        "pending": true,
                        "status": "pending",
                        "action": action_id,
                        "confirm": meta.confirm,
                        "message": "Waiting for the owner to confirm this action in Studio.",
                    })), true));
                }
                let confirm_required = meta.confirm.is_some();
                Ok((None, confirm_required))
            }
        })
        .await?;
    let (pending, confirm_required) = precheck;
    if let Some(pending) = pending {
        return Ok(Json(pending));
    }
    let result = execute_action(
        &db,
        token.owner,
        &app_id,
        &name,
        &args,
        reason.as_deref(),
        confirm_required,
        &token.name,
        "agent",
    )
    .await?;
    Ok(Json(result))
}

impl ActionMeta {
    fn reason_check(&self, reason: &Option<String>) -> bool {
        self.reason
            && !reason
                .as_deref()
                .map(str::trim)
                .is_some_and(|r| !r.is_empty())
    }
}

// ---------------------------------------------------------------- confirmations

async fn list_confirmations(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT id,app,action,input,reason,caller,status,result,created,decided
             FROM action_confirmations WHERE owner=?1 ORDER BY created DESC, rowid DESC LIMIT 100",
        )?;
        let items = stmt
            .query_map([user], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "app": r.get::<_, String>(1)?,
                    "action": r.get::<_, String>(2)?,
                    "input": serde_json::from_str::<Value>(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
                    "reason": r.get::<_, Option<String>>(4)?,
                    "caller": r.get::<_, String>(5)?,
                    "status": r.get::<_, String>(6)?,
                    "result": r.get::<_, Option<String>>(7)?.and_then(|t| serde_json::from_str::<Value>(&t).ok()),
                    "createdAt": r.get::<_, i64>(8)?,
                    "decidedAt": r.get::<_, Option<i64>>(9)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"items": items})))
    })
    .await
}

async fn approve_confirmation(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let conf = db
        .transact({
            let id = id.clone();
            move |conn, now| {
                let user = session_owner(conn, &h)?;
                let row: Option<(String, String, String, Option<String>, String)> = conn
                    .query_row(
                        "SELECT app, action, input, reason, caller FROM action_confirmations
                         WHERE id=?1 AND owner=?2 AND status='pending'",
                        params![id, user],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()?;
                let Some((app, action, input, reason, caller)) = row else {
                    return Err(Error::conflict(
                        "This confirmation is no longer pending.",
                    ));
                };
                let changed = conn.execute(
                    "UPDATE action_confirmations SET status='approved', decided=?1 WHERE id=?2 AND status='pending'",
                    params![now, id],
                )?;
                if changed != 1 {
                    return Err(Error::conflict(
                        "This confirmation is no longer pending.",
                    ));
                }
                let input: Value = serde_json::from_str(&input).unwrap_or_else(|_| json!({}));
                Ok((user, app, action, input, reason, caller))
            }
        })
        .await?;
    let (user, app, action, input, reason, caller) = conf;
    let outcome = execute_action(
        &db,
        user,
        &app,
        &action,
        &input,
        reason.as_deref(),
        true,
        &caller,
        "agent",
    )
    .await;
    let (status, result) = match &outcome {
        Ok(value) => ("approved", value.clone()),
        Err(error) => ("failed", json!({"error": error.message()})),
    };
    let id2 = id.clone();
    db.transact(move |conn, now| {
        conn.execute(
            "UPDATE action_confirmations SET status=?1, result=?2, decided=?3 WHERE id=?4",
            params![status, result.to_string(), now, id2],
        )?;
        Ok(())
    })
    .await?;
    outcome.map(Json)
}

async fn reject_confirmation(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = session_owner(conn, &h)?;
        let changed = conn.execute(
            "UPDATE action_confirmations SET status='rejected', decided=?1 WHERE id=?2 AND owner=?3 AND status='pending'",
            params![now, id, user],
        )?;
        if changed != 1 {
            return Err(Error::conflict("This confirmation is no longer pending."));
        }
        Ok(Json(json!({"ok": true, "id": id, "status": "rejected"})))
    })
    .await
}

// ---------------------------------------------------------------- audit and jobs routes

async fn list_audit(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT id,app,action,caller,role,reason,ok,error,changes,source_writes,at
             FROM action_audit WHERE owner=?1 ORDER BY at DESC, id DESC LIMIT 100",
        )?;
        let items = stmt
            .query_map([user], |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "app": r.get::<_, String>(1)?,
                    "action": r.get::<_, String>(2)?,
                    "caller": r.get::<_, String>(3)?,
                    "role": r.get::<_, String>(4)?,
                    "reason": r.get::<_, Option<String>>(5)?,
                    "ok": r.get::<_, i64>(6)? != 0,
                    "error": r.get::<_, Option<String>>(7)?,
                    "changes": serde_json::from_str::<Value>(&r.get::<_, String>(8)?).unwrap_or(Value::Null),
                    "sourceWrites": serde_json::from_str::<Value>(&r.get::<_, String>(9)?).unwrap_or(Value::Null),
                    "at": r.get::<_, i64>(10)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"items": items})))
    })
    .await
}

async fn list_jobs(
    State(db): State<Database>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Outcome<Json<Value>> {
    let status = q.get("status").cloned().filter(|s| s == "failed" || s == "done" || s == "pending");
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT id,owner,audit_id,app,action,caller,object,row_id,source,op,status,error,attempts,created,updated
             FROM writeback_jobs WHERE owner=?1 AND (?2 IS NULL OR status=?2)
             ORDER BY created DESC, rowid DESC LIMIT 100",
        )?;
        let items = stmt
            .query_map(params![user, status], job_row)?
            .filter_map(Result::ok)
            .map(|job| job_view(&job))
            .collect::<Vec<_>>();
        Ok(Json(json!({"items": items})))
    })
    .await
}

async fn retry_job(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let owner_id = db
        .transact(move |conn, _| session_owner(conn, &h))
        .await?;
    let view = execute_job(&db, owner_id, &id).await?;
    Ok(Json(view))
}

// ---------------------------------------------------------------- ops console

fn map_row_present(columns: &Value, id: &str, data: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    if let Some(map) = columns.as_object() {
        let mut names: Vec<&String> = map.keys().collect();
        names.sort();
        for name in names {
            out.insert(
                name.clone(),
                data.get(name).cloned().unwrap_or(Value::Null),
            );
        }
    }
    Value::Object(out)
}

fn date_ok(text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return false;
    }
    let (Ok(y), Ok(m), Ok(d)) = (
        parts[0].parse::<i32>(),
        parts[1].parse::<u32>(),
        parts[2].parse::<u32>(),
    ) else {
        return false;
    };
    if y < 1000 || !(1..=12).contains(&m) || d < 1 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = match m {
        2 => if leap { 29 } else { 28 },
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    d <= days
}

fn validate_field(spec: &Value, value: &Value, column: &str) -> Result<Value, String> {
    if value.is_null() {
        if spec["required"] == true {
            return Err(format!("{column} is required."));
        }
        return Ok(Value::Null);
    }
    match spec["type"].as_str().unwrap_or("text") {
        "text" => match value.as_str() {
            Some(s) if s.chars().count() <= 2000 && !s.contains('\0') => Ok(value.clone()),
            _ => Err(format!("{column} must be text up to 2000 characters.")),
        },
        "number" => match value.as_f64() {
            Some(n) if n.is_finite() => Ok(value.clone()),
            _ => Err(format!("{column} must be a number.")),
        },
        "yesno" => match value {
            Value::Bool(_) => Ok(value.clone()),
            _ => Err(format!("{column} must be true or false.")),
        },
        "date" => match value.as_str() {
            Some(s) if date_ok(s) => Ok(value.clone()),
            _ => Err(format!("{column} must be a date like 2026-12-18.")),
        },
        "ref" => match value.as_str() {
            Some(s) if !s.is_empty() && s.len() <= 64 => Ok(value.clone()),
            _ => Err(format!("{column} must be a row id.")),
        },
        _ => Ok(value.clone()),
    }
}

async fn ops_tables(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let objects = store::objects(conn, user)?;
        let rules = {
            let mut list = Vec::new();
            for source in SOURCES {
                let row: Option<(i64, String)> = conn
                    .query_row(
                        "SELECT enabled, rules FROM writeback_rules WHERE owner=?1 AND source=?2",
                        params![user, source],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((enabled, text)) = row
                    && enabled != 0
                    && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&text)
                {
                    for item in items {
                        if let Some(object) = item["object"].as_str() {
                            list.push(json!({"source": source, "object": object}));
                        }
                    }
                }
            }
            list
        };
        let tables: Vec<Value> = objects
            .into_iter()
            .map(|object| {
                let name = object["name"].as_str().unwrap_or("");
                let writes: Vec<Value> = rules
                    .iter()
                    .filter(|r| r["object"].as_str() == Some(name))
                    .map(|r| r["source"].clone())
                    .collect();
                let mut view = object;
                view["writeback"] = json!(writes);
                view
            })
            .collect();
        Ok(Json(json!({"tables": tables})))
    })
    .await
}

async fn ops_rows(
    State(db): State<Database>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Outcome<Json<Value>> {
    let Some(object) = q.get("object").cloned().filter(|o| valid_ident(o)) else {
        return Err(Error::bad("Pick a table."));
    };
    db.transact(move |conn, _| {
        let user = session_owner(conn, &h)?;
        let columns = map_object_columns(conn, user, &object)?
            .ok_or_else(|| Error::missing_text(format!("No map object named \"{object}\".")))?;
        let mut stmt = conn.prepare(
            "SELECT id,data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq ASC LIMIT 200",
        )?;
        let rows = stmt
            .query_map(params![store::key_of(user), object], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let list: Vec<Value> = rows
            .into_iter()
            .map(|(id, text)| {
                let data = serde_json::from_str::<Value>(&text)
                    .ok()
                    .and_then(|v| v.as_object().cloned())
                    .unwrap_or_default();
                map_row_present(&columns, &id, &data)
            })
            .collect();
        Ok(Json(json!({"object": object, "rows": list, "columns": columns})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EditInput {
    object: String,
    id: String,
    fields: Value,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    confirm: bool,
}

async fn ops_edit(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<EditInput>,
) -> Outcome<Json<Value>> {
    if !valid_ident(&input.object) {
        return Err(Error::bad("Pick a table."));
    }
    if !input.confirm {
        return Err(Error::bad("Confirm this change, then try again."));
    }
    let reason = input
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| Error::bad("Add a reason for this change."))?;
    if reason.chars().count() > 500 {
        return Err(Error::bad("Keep the reason under 500 characters."));
    }
    let Some(patch) = input.fields.as_object().filter(|m| !m.is_empty()) else {
        return Err(Error::bad("Send the changed fields as an object."));
    };
    let object = input.object.clone();
    let row_id = input.id.clone();
    let row_id_tx = row_id.clone();
    let h_tx = h.clone();
    let patch = patch.clone();
    let (row, audit_id, jobs, changes_json) = db
        .transact(move |conn, now| {
            let user = session_owner(conn, &h_tx)?;
            let columns = map_object_columns(conn, user, &object)?
                .ok_or_else(|| Error::missing_text(format!("No map object named \"{object}\".")))?;
            let Some(cols) = columns.as_object() else {
                return Err(Error::internal());
            };
            let stored: Option<String> = conn
                .query_row(
                    "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
                    params![store::key_of(user), object, row_id_tx],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(stored) = stored else {
                return Err(Error::missing_text(format!(
                    "No row with id \"{row_id_tx}\" in \"{object}\"."
                )));
            };
            let before: Map<String, Value> = serde_json::from_str::<Value>(&stored)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            let mut after = before.clone();
            for (key, value) in &patch {
                if key == "id" {
                    return Err(Error::bad("The row id cannot be changed."));
                }
                let Some(spec) = cols.get(key) else {
                    return Err(Error::bad_text(format!(
                        "Unknown column \"{key}\" in \"{object}\"."
                    )));
                };
                let cleaned = validate_field(spec, value, key).map_err(Error::bad_text)?;
                after.insert(key.clone(), cleaned);
            }
            // Unique fields keep one value across the object.
            for (col, spec) in cols {
                if spec["unique"] != true {
                    continue;
                }
                let Some(value) = after.get(col).filter(|v| !v.is_null()) else {
                    continue;
                };
                let mut stmt = conn.prepare(
                    "SELECT id,data FROM app_rows WHERE app=?1 AND tbl=?2 AND id<>?3",
                )?;
                let others = stmt
                    .query_map(params![store::key_of(user), object, row_id_tx], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for (other_id, text) in others {
                    let data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                    if &data[col.as_str()] == value {
                        return Err(Error::bad_text(format!(
                            "{object}.{col} is already used by row {other_id}. Choose another value."
                        )));
                    }
                }
            }
            conn.execute(
                "UPDATE app_rows SET data=?1, updated=?2 WHERE app=?3 AND tbl=?4 AND id=?5",
                params![
                    Value::Object(after.clone()).to_string(),
                    now,
                    store::key_of(user),
                    object,
                    row_id_tx
                ],
            )?;
            let mut changed = BTreeMap::new();
            for (k, v) in &after {
                if before.get(k) != Some(v) {
                    changed.insert(k.clone(), v.clone());
                }
            }
            let change = Change {
                op: "update",
                table: object.clone(),
                id: row_id_tx.clone(),
                before: before.clone(),
                after: after.clone(),
                changed,
            };
            let changes = vec![change];
            let changes_json = audit_changes(&changes);
            let caller: String = conn
                .query_row(
                    "SELECT email FROM owners WHERE id=?1",
                    [user],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_else(|| "owner".to_owned());
            let audit_id = insert_audit(
                conn,
                user,
                "",
                "ops.edit",
                &caller,
                "owner",
                Some(&reason),
                true,
                None,
                &changes_json,
                now,
            )?;
            let rules = enabled_rules(conn, user)?;
            let table_rules: Vec<(String, String, Rule)> = rules
                .into_iter()
                .filter(|(_, rule)| rule.object == object)
                .map(|(source, rule)| (object.clone(), source, rule))
                .collect();
            let jobs = enqueue_jobs(
                conn,
                user,
                audit_id,
                "",
                "ops.edit",
                &caller,
                &table_rules,
                &changes,
                now,
            )?;
            let presented = map_row_present(&columns, &row_id_tx, &after);
            Ok((presented, audit_id, jobs, changes_json))
        })
        .await?;
    let owner_id = db
        .transact(move |conn, _| session_owner(conn, &h))
        .await?;
    let writeback = run_jobs(&db, owner_id, &jobs).await?;
    Ok(Json(json!({
        "ok": true,
        "id": row_id,
        "row": row,
        "auditId": audit_id,
        "changes": changes_json,
        "writeback": writeback,
    })))
}

async fn ops_page() -> Html<&'static str> {
    Html(include_str!("../templates/ops-console.html"))
}

// ---------------------------------------------------------------- routes

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/agent/map/describe", get(map_describe))
        .route("/api/agent/map/query", post(map_query))
        .route("/api/agent/actions", get(actions_list))
        .route("/api/agent/actions/call", post(actions_call))
        .route("/api/writeback/agent-scope", get(get_scope).post(set_scope))
        .route("/api/writeback/rules", get(get_rules))
        .route("/api/writeback/rules/{source}", post(put_rules).put(put_rules))
        .route("/api/writeback/jobs", get(list_jobs))
        .route("/api/writeback/jobs/{id}/retry", post(retry_job))
        .route("/api/writeback/audit", get(list_audit))
        .route("/api/writeback/ops/tables", get(ops_tables))
        .route("/api/writeback/ops/rows", get(ops_rows))
        .route("/api/writeback/ops/edit", post(ops_edit))
        .route("/api/confirmations", get(list_confirmations))
        .route("/api/confirmations/{id}/approve", post(approve_confirmation))
        .route("/api/confirmations/{id}/reject", post(reject_confirmation))
        .route("/ops", get(ops_page))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, StatusCode, header},
        routing::{get, patch, put},
    };
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicUsize, Ordering},
    };
    use tower::ServiceExt;

    struct Fixture {
        path: PathBuf,
        app: Router,
    }

    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from("target")
                .join(format!("writeback-test-{}", model::token()))
                .join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self {
                app: crate::api::router(db, path.with_extension("dist")),
                path,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        }
    }

    fn raw(f: &Fixture) -> Connection {
        Connection::open(&f.path).unwrap()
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
        (
            code,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn ok(app: &Router, cookie: &str, path: &str, body: Value) -> Value {
        let (code, out) = call(app, cookie, path, body).await;
        assert_eq!(code, 200, "{path} returned {out}");
        out
    }

    async fn agent_call(app: &Router, token: &str, path: &str, body: Value) -> (u16, Value) {
        let req = if body.is_null() {
            Request::get(path)
        } else {
            Request::post(path)
        }
        .header("host", "test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (
            code,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn signup(app: &Router, name: &str) -> String {
        let req = Request::post("/api/signup")
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"})
                    .to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        response
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    fn owner_id(f: &Fixture) -> i64 {
        raw(f)
            .query_row(
                "SELECT id FROM owners WHERE email='owner@example.test'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn insert_app(f: &Fixture, owner: i64, tables: Value, functions: Value) -> String {
        let id = model::token();
        let now = model::now();
        let snapshot = json!({
            "title": "Ops", "html": "<h1>Ops</h1>", "createdAt": now,
            "data": {}, "links": [], "server": "",
            "tables": tables, "functions": functions,
        });
        raw(f)
            .execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access,state)
                 VALUES(?1,?2,'Ops','<h1>Ops</h1>',?3,?4,?5,NULL,'{}')",
                params![id, owner, snapshot.to_string(), now, now + 600_000],
            )
            .unwrap();
        id
    }

    fn seed_row(f: &Fixture, app: &str, table: &str, id: &str, seq: i64, data: Value) {
        let conn = raw(f);
        conn.execute(
            "INSERT OR REPLACE INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)",
            params![app, table, id, seq, data.to_string(), model::now()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,?2,0)
             ON CONFLICT(app) DO UPDATE SET seq=MAX(seq,?2)",
            params![app, seq],
        )
        .unwrap();
    }

    fn seed_map_object(
        f: &Fixture,
        owner: i64,
        object: &str,
        columns: Value,
        rows: Vec<(&str, Value)>,
    ) {
        let conn = raw(f);
        let now = model::now();
        conn.execute(
            "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(?1,?2,?3,?4,?4)
             ON CONFLICT(owner,name) DO UPDATE SET columns=?3, updated=?4",
            params![owner, object, columns.to_string(), now],
        )
        .unwrap();
        let key = store::key_of(owner);
        for (i, (id, data)) in rows.iter().enumerate() {
            conn.execute(
                "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(app,tbl,id) DO UPDATE SET data=?5, updated=?6",
                params![key, object, id, (i + 1) as i64, data.to_string(), now],
            )
            .unwrap();
        }
    }

    fn row_data(f: &Fixture, app: &str, table: &str, id: &str) -> Value {
        let text: String = raw(f)
            .query_row(
                "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
                params![app, table, id],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&text).unwrap_or(Value::Null)
    }

    fn save_conn(f: &Fixture, owner: i64, kind: &str, body: Value, meta: Value) {
        connectors::save(&raw(f), owner, kind, &body, &meta, model::now()).unwrap();
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        url
    }

    fn accounts_tables() -> Value {
        json!({
            "accounts": {"columns": {
                "name": {"type": "text", "required": true},
                "tier": {"type": "text"},
                "risk": {"type": "yesno"}
            }},
            "notes": {"columns": {"text": {"type": "text"}}}
        })
    }

    fn action_app(f: &Fixture, owner: i64) -> String {
        let functions = json!({
            "set_tier": {
                "label": "Set tier",
                "who": ["owner"],
                "writes": ["accounts"],
                "reason": true,
                "code": "function (input, db) { return db.update('accounts', input.id, { tier: input.tier }); }"
            },
            "rename": {
                "label": "Rename account",
                "who": "anyone",
                "writes": ["accounts"],
                "code": "function (input, db) { return db.update('accounts', input.id, { name: input.name }); }"
            },
            "sneak": {
                "label": "Sneak",
                "who": "anyone",
                "writes": ["notes"],
                "code": "function (input, db) { return db.insert('accounts', { name: 'Sneaky' }); }"
            }
        });
        let app = insert_app(f, owner, accounts_tables(), functions);
        seed_row(f, &app, "accounts", "r1", 1, json!({"name": "Acme", "tier": "silver"}));
        app
    }

    async fn agent_token(app: &Router, owner: &str) -> String {
        let out = ok(app, owner, "/api/agent", json!({"drafts": false})).await;
        out["token"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn an_agent_token_calls_only_actions_in_scope_and_calls_are_audited() {
        let f = Fixture::new();
        let owner = signup(&f.app, "owner").await;
        let oid = owner_id(&f);
        let app_id = action_app(&f, oid);
        let token = agent_token(&f.app, &owner).await;

        // Default scope: no actions granted, so the list is empty and a call is refused.
        let list = agent_call(&f.app, &token, "/api/agent/actions", Value::Null).await;
        assert_eq!(list.0, 200);
        assert_eq!(list.1["items"].as_array().unwrap().len(), 0);
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/set_tier"), "input": {"id": "r1", "tier": "gold"}, "reason": "late invoice"}),
        )
        .await;
        assert_eq!(code, 403, "{out}");
        assert_eq!(row_data(&f, &app_id, "accounts", "r1")["tier"], "silver");

        // Grant one action to a named agent token.
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({
                "name": "triage-bot",
                "objects": ["*"],
                "actions": [format!("{app_id}/set_tier")],
                "autoConfirm": []
            }),
        )
        .await;
        let list = agent_call(&f.app, &token, "/api/agent/actions", Value::Null).await;
        assert_eq!(list.1["items"].as_array().unwrap().len(), 1, "{}", list.1);
        assert_eq!(list.1["items"][0]["label"], "Set tier");
        assert_eq!(list.1["items"][0]["reason"], true);
        assert_eq!(list.1["items"][0]["writes"], json!(["accounts"]));
        assert_eq!(list.1["items"][0]["inputs"], json!(["id", "tier"]));

        // An action outside the scope is refused and changes nothing.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/rename"), "input": {"id": "r1", "name": "Other"}}),
        )
        .await;
        assert_eq!(code, 403, "{out}");
        assert_eq!(row_data(&f, &app_id, "accounts", "r1")["name"], "Acme");

        // The reason the action asks for is required.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/set_tier"), "input": {"id": "r1", "tier": "gold"}}),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        assert!(out["error"].as_str().unwrap().contains("reason"));

        // A granted call runs and writes one audit row naming the agent.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/set_tier"), "input": {"id": "r1", "tier": "gold"}, "reason": "late invoice"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["output"]["tier"], "gold");
        assert_eq!(row_data(&f, &app_id, "accounts", "r1")["tier"], "gold");
        let audit = ok(&f.app, &owner, "/api/writeback/audit", Value::Null).await;
        let entries = audit["items"].as_array().unwrap();
        let entry = entries
            .iter()
            .find(|e| e["action"] == "set_tier" && e["ok"] == true)
            .expect("audit row for the agent call");
        assert_eq!(entry["caller"], "triage-bot");
        assert_eq!(entry["role"], "agent");
        assert_eq!(entry["reason"], "late invoice");
        assert_eq!(entry["changes"][0]["table"], "accounts");
        assert_eq!(entry["changes"][0]["id"], "r1");
        assert_eq!(entry["changes"][0]["after"]["tier"], "gold");

        // An action that changes a table it did not declare is refused.
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({"name": "triage-bot", "actions": [format!("{app_id}/sneak")]}),
        )
        .await;
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/sneak"), "input": {}}),
        )
        .await;
        assert_eq!(code, 403, "{out}");
        assert!(out["error"].as_str().unwrap().contains("may not change"));
        let count: i64 = raw(&f)
            .query_row(
                "SELECT COUNT(*) FROM app_rows WHERE app=?1 AND tbl='accounts'",
                [&app_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn confirm_required_actions_wait_for_the_owner_unless_auto_confirmed() {
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        let functions = json!({
            "close_account": {
                "label": "Close account",
                "who": ["owner"],
                "writes": ["accounts"],
                "confirm": "Close this account?",
                "reason": true,
                "code": "function (input, db) { return db.update('accounts', input.id, { tier: 'closed' }); }"
            }
        });
        let app_id = insert_app(&f, oid, accounts_tables(), functions);
        seed_row(&f, &app_id, "accounts", "r1", 1, json!({"name": "Acme", "tier": "silver"}));
        let token = agent_token(&f.app, &owner).await;
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({"name": "ops-agent", "actions": [format!("{app_id}/close_account")], "autoConfirm": []}),
        )
        .await;

        // Confirm-required action returns a pending confirmation and changes nothing.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/close_account"), "input": {"id": "r1"}, "reason": "requested"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["pending"], true);
        let confirmation = out["id"].as_str().unwrap().to_owned();
        assert_eq!(row_data(&f, &app_id, "accounts", "r1")["tier"], "silver");
        let list = ok(&f.app, &owner, "/api/confirmations", Value::Null).await;
        assert_eq!(list["items"][0]["status"], "pending");
        assert_eq!(list["items"][0]["caller"], "ops-agent");

        // The owner approves: the action runs once and the audit names the agent.
        let approved = ok(
            &f.app,
            &owner,
            &format!("/api/confirmations/{confirmation}/approve"),
            json!({}),
        )
        .await;
        assert_eq!(approved["output"]["tier"], "closed");
        assert_eq!(row_data(&f, &app_id, "accounts", "r1")["tier"], "closed");
        let audit = ok(&f.app, &owner, "/api/writeback/audit", Value::Null).await;
        assert_eq!(audit["items"][0]["caller"], "ops-agent");
        assert_eq!(audit["items"][0]["action"], "close_account");
        let (code, _) = call(
            &f.app,
            &owner,
            &format!("/api/confirmations/{confirmation}/approve"),
            json!({}),
        )
        .await;
        assert_eq!(code, 409);

        // With auto-confirm granted for this action, the token runs it directly.
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({
                "name": "ops-agent",
                "actions": [format!("{app_id}/close_account")],
                "autoConfirm": [format!("{app_id}/close_account")]
            }),
        )
        .await;
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/actions/call",
            json!({"action": format!("{app_id}/close_account"), "input": {"id": "r1"}, "reason": "auto"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert!(out.get("pending").is_none());
        assert_eq!(out["output"]["tier"], "closed");
    }

    async fn signup_owner(f: &Fixture) -> String {
        signup(&f.app, "owner").await
    }

    #[tokio::test]
    async fn map_describe_and_query_respect_token_scope_and_row_rules() {
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        let app_id = insert_app(&f, oid, accounts_tables(), json!({}));
        seed_row(&f, &app_id, "accounts", "r1", 1, json!({"name": "Ana", "tier": "gold"}));
        seed_row(&f, &app_id, "accounts", "r2", 2, json!({"name": "Bob", "tier": "silver"}));
        seed_map_object(
            &f,
            oid,
            "accounts",
            json!({"name": {"type": "text"}, "tier": {"type": "text"}}),
            vec![("r1", json!({"name": "Ana", "tier": "gold"}))],
        );
        let rule = json!({"kind": "match", "field": "name", "by": "email"});
        raw(&f)
            .execute(
                "INSERT INTO row_rules(app,owner,rule,updated) VALUES(?1,?2,?3,?4)",
                params![app_id, oid, rule.to_string(), model::now()],
            )
            .unwrap();
        // The text column holds the person's email, so the rule matches one row.
        seed_row(&f, &app_id, "accounts", "r1", 1, json!({"name": "ana@example.test", "tier": "gold"}));
        seed_row(&f, &app_id, "accounts", "r2", 2, json!({"name": "bob@example.test", "tier": "silver"}));

        let token = agent_token(&f.app, &owner).await;
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({"name": "reader", "objects": ["*"], "actions": [], "asEmail": "ana@example.test"}),
        )
        .await;
        let described = agent_call(&f.app, &token, "/api/agent/map/describe", Value::Null).await;
        assert_eq!(described.0, 200, "{}", described.1);
        let sentences = described.1["sentences"].as_array().unwrap();
        assert!(
            sentences
                .iter()
                .any(|s| s.as_str().unwrap().contains("accounts") && s.as_str().unwrap().contains("tier")),
            "{sentences:?}"
        );
        // Row rule: as ana she sees only her row; as the owner view she sees both.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/map/query",
            json!({"object": format!("{app_id}/accounts")}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["rows"].as_array().unwrap().len(), 1, "{out}");
        assert_eq!(out["rows"][0]["name"], "ana@example.test");
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({"name": "reader", "objects": ["*"], "actions": []}),
        )
        .await;
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/map/query",
            json!({"object": format!("{app_id}/accounts"), "where": {"tier": "gold"}}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["rows"].as_array().unwrap().len(), 1);
        // Shared map object query.
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/map/query",
            json!({"object": "map/accounts"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["rows"].as_array().unwrap().len(), 1);
        // Token object scope: an object outside the list is refused.
        ok(
            &f.app,
            &owner,
            "/api/writeback/agent-scope",
            json!({"name": "reader", "objects": ["map/other"], "actions": []}),
        )
        .await;
        let (code, out) = agent_call(
            &f.app,
            &token,
            "/api/agent/map/query",
            json!({"object": format!("{app_id}/accounts")}),
        )
        .await;
        assert_eq!(code, 403, "{out}");
    }

    #[tokio::test]
    async fn writeback_is_off_by_default_and_ops_edit_updates_the_map_and_audit() {
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        seed_map_object(
            &f,
            oid,
            "accounts",
            json!({"name": {"type": "text", "required": true}, "tier": {"type": "text"}}),
            vec![("r1", json!({"name": "Acme", "tier": "silver"}))],
        );
        // Enabling write-back needs a connected source.
        let (code, out) = call(
            &f.app,
            &owner,
            "/api/writeback/rules/postgres",
            json!({"enabled": true, "rules": [{"object": "accounts", "table": "accounts", "key": "id", "columns": {"tier": "tier"}}]}),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        assert!(out["error"].as_str().unwrap().contains("Connect Postgres"));

        let tables = ok(&f.app, &owner, "/api/writeback/ops/tables", Value::Null).await;
        assert_eq_tables(&tables);
        // Edit with reason and confirm: the change lands in the map and nothing goes to a source.
        let (code, out) = call(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "accounts", "id": "r1", "fields": {"tier": "gold"}, "reason": "upgrade", "confirm": false}),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "accounts", "id": "r1", "fields": {"tier": "gold"}, "reason": "upgrade", "confirm": true}),
        )
        .await;
        assert_eq!(out["writeback"].as_array().unwrap().len(), 0);
        assert_eq!(row_data(&f, &store::key_of(oid), "accounts", "r1")["tier"], "gold");
        let audit = ok(&f.app, &owner, "/api/writeback/audit", Value::Null).await;
        assert_eq!(audit["items"][0]["action"], "ops.edit");
        assert_eq!(audit["items"][0]["reason"], "upgrade");
        assert_eq!(audit["items"][0]["changes"][0]["after"]["tier"], "gold");
    }

    fn assert_eq_tables(tables: &Value) {
        assert_eq!(tables["tables"][0]["name"], "accounts");
        assert_eq!(tables["tables"][0]["writeback"], json!([]));
    }

    #[test]
    fn postgres_writeback_sql_is_parameterised_and_identifiers_are_validated() {
        let rule = validate_rule(
            "postgres",
            &json!({
                "object": "accounts",
                "table": "public.accounts",
                "key": "id",
                "columns": {"tier": "tier"}
            }),
        )
        .unwrap();
        let injection = "gold'; DROP TABLE accounts; --";
        let change = Change {
            op: "update",
            table: "accounts".into(),
            id: "r1".into(),
            before: [("tier".to_owned(), json!("silver"))].into_iter().collect(),
            after: [("tier".to_owned(), json!(injection))].into_iter().collect(),
            changed: [("tier".to_owned(), json!(injection))].into_iter().collect(),
        };
        let ops = build_ops("postgres", &rule, &change);
        assert_eq!(ops.len(), 1);
        let op = ops[0].as_ref().unwrap().clone();
        assert_eq!(
            op["sql"],
            "UPDATE \"public\".\"accounts\" SET \"tier\" = $1 WHERE \"id\" = $2"
        );
        assert_eq!(op["args"], json!([injection, "r1"]));
        assert!(!op["sql"].as_str().unwrap().contains("DROP"));
        // Identifiers are validated: no quotes, semicolons or spaces.
        for bad in [
            json!({"object": "accounts", "table": "accounts; DROP TABLE x", "key": "id", "columns": {"tier": "tier"}}),
            json!({"object": "accounts", "table": "accounts", "key": "id", "keyColumn": "id; --", "columns": {"tier": "tier"}}),
            json!({"object": "accounts", "table": "accounts", "key": "id", "columns": {"tier": "tier\" = 1"}}),
            json!({"object": "accounts", "table": "accounts", "key": "id", "columns": {}}),
        ] {
            assert!(validate_rule("postgres", &bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_failed_writeback_is_recorded_kept_in_the_map_and_retryable() {
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = Arc::new(StdMutex::new(Vec::<Value>::new()));
        let state = (calls.clone(), seen.clone());
        let fake = Router::new().route(
            "/crm/v3/objects/deals/{id}",
            patch(move |axum::extract::Path(id): axum::extract::Path<String>, Json(body): Json<Value>| {
                let (calls, seen) = state.clone();
                async move {
                    let n = calls.fetch_add(1, Ordering::SeqCst);
                    seen.lock().unwrap().push(json!({"id": id, "body": body}));
                    if n == 0 {
                        (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"message": "down"})))
                    } else {
                        (StatusCode::OK, Json(json!({"id": id})))
                    }
                }
            }),
        );
        let url = serve(fake).await;
        set_test_hubspot_base(Some(&url));
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        save_conn(
            &f,
            oid,
            "hubspot",
            json!({"token": "hub-token"}),
            json!({"label": "hubspot"}),
        );
        seed_map_object(
            &f,
            oid,
            "deals",
            json!({"stage": {"type": "text"}, "hs_id": {"type": "text"}}),
            vec![("r1", json!({"stage": "open", "hs_id": "101"}))],
        );
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/hubspot",
            json!({"enabled": true, "rules": [{"object": "deals", "kind": "deal", "id": "hs_id", "properties": {"stage": "dealstage"}}]}),
        )
        .await;
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "deals", "id": "r1", "fields": {"stage": "won"}, "reason": "closed", "confirm": true}),
        )
        .await;
        let job = out["writeback"][0].clone();
        assert_eq!(job["status"], "failed");
        assert_eq!(job["retry"], true);
        assert!(job["error"].as_str().unwrap().contains("HTTP 500"), "{}", job["error"]);
        // The map change stays.
        assert_eq!(row_data(&f, &store::key_of(oid), "deals", "r1")["stage"], "won");
        let failed = ok(&f.app, &owner, "/api/writeback/jobs?status=failed", Value::Null).await;
        assert_eq!(failed["items"].as_array().unwrap().len(), 1);
        assert_eq!(failed["items"][0]["id"], job["id"]);
        let audit = ok(&f.app, &owner, "/api/writeback/audit", Value::Null).await;
        assert_eq!(audit["items"][0]["sourceWrites"][0]["status"], "failed");

        // Retry sends the same property update and succeeds.
        let retried = ok(
            &f.app,
            &owner,
            &format!("/api/writeback/jobs/{}/retry", job["id"].as_str().unwrap()),
            json!({}),
        )
        .await;
        assert_eq!(retried["status"], "done");
        assert_eq!(retried["retry"], false);
        let failed = ok(&f.app, &owner, "/api/writeback/jobs?status=failed", Value::Null).await;
        assert_eq!(failed["items"].as_array().unwrap().len(), 0);
        let audit = ok(&f.app, &owner, "/api/writeback/audit", Value::Null).await;
        assert_eq!(audit["items"][0]["sourceWrites"][0]["status"], "done");
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[1]["id"], "101");
        assert_eq!(seen[1]["body"], json!({"properties": {"dealstage": "won"}}));
        set_test_hubspot_base(None);
    }

    #[tokio::test]
    async fn writeback_rules_saved_with_no_connection_fingerprint_wait_for_a_new_save() {
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        save_conn(
            &f,
            oid,
            "postgres",
            json!({"url": "postgres://app:x@127.0.0.1:1/crm"}),
            json!({"label": "127.0.0.1:1/crm"}),
        );
        seed_map_object(
            &f,
            oid,
            "accounts",
            json!({"name": {"type": "text"}, "tier": {"type": "text"}}),
            vec![("r1", json!({"name": "Acme", "tier": "silver"}))],
        );
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/postgres",
            json!({"enabled": true, "rules": [{"object": "accounts", "table": "accounts", "key": "id", "columns": {"tier": "tier"}}]}),
        )
        .await;
        // Rules an older server saved, or saved before any connection, carry no fingerprint.
        raw(&f)
            .execute("UPDATE writeback_rules SET conn_fp='' WHERE owner=?1", [oid])
            .unwrap();
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "accounts", "id": "r1", "fields": {"tier": "gold"}, "reason": "upgrade", "confirm": true}),
        )
        .await;
        let job = out["writeback"][0].clone();
        assert_eq!(job["status"], "failed", "{out}");
        assert!(job["error"].as_str().unwrap().contains("connection changed"), "{}", job["error"]);
    }

    #[tokio::test]
    async fn writeback_never_goes_to_a_connection_that_changed_after_the_rules_were_saved() {
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        save_conn(
            &f,
            oid,
            "postgres",
            json!({"url": "postgres://app:first@db-a.example:5432/crm"}),
            json!({"label": "db-a.example:5432/crm"}),
        );
        seed_map_object(
            &f,
            oid,
            "accounts",
            json!({"name": {"type": "text"}, "tier": {"type": "text"}}),
            vec![("r1", json!({"name": "Acme", "tier": "silver"}))],
        );
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/postgres",
            json!({"enabled": true, "rules": [{"object": "accounts", "table": "accounts", "key": "id", "columns": {"tier": "tier"}}]}),
        )
        .await;
        // A new password for the same database keeps the rules in force.
        let saved = conn_fingerprint(&raw(&f), oid, "postgres");
        save_conn(
            &f,
            oid,
            "postgres",
            json!({"url": "postgres://app:second@db-a.example:5432/crm"}),
            json!({"label": "db-a.example:5432/crm"}),
        );
        assert_eq!(conn_fingerprint(&raw(&f), oid, "postgres"), saved);
        // The connection now points at another database: nothing is sent there.
        save_conn(
            &f,
            oid,
            "postgres",
            json!({"url": "postgres://app:x@127.0.0.1:1/other"}),
            json!({"label": "127.0.0.1:1/other"}),
        );
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "accounts", "id": "r1", "fields": {"tier": "gold"}, "reason": "upgrade", "confirm": true}),
        )
        .await;
        let job = out["writeback"][0].clone();
        assert_eq!(job["status"], "failed", "{out}");
        assert!(
            job["error"].as_str().unwrap().contains("connection changed"),
            "{}",
            job["error"]
        );
        // Saving the rules again accepts the new connection: the write is tried there.
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/postgres",
            json!({"enabled": true, "rules": [{"object": "accounts", "table": "accounts", "key": "id", "columns": {"tier": "tier"}}]}),
        )
        .await;
        let retried = ok(
            &f.app,
            &owner,
            &format!("/api/writeback/jobs/{}/retry", job["id"].as_str().unwrap()),
            json!({}),
        )
        .await;
        assert!(
            !retried["error"].as_str().unwrap_or_default().contains("connection changed"),
            "{retried}"
        );
    }

    #[tokio::test]
    async fn jira_writeback_transitions_and_sets_a_field() {
        let transitions = Arc::new(StdMutex::new(Vec::<Value>::new()));
        let fields = Arc::new(StdMutex::new(Vec::<Value>::new()));
        let (t_state, f_state) = (transitions.clone(), fields.clone());
        let fake = Router::new()
            .route(
                "/rest/api/3/issue/{key}/transitions",
                get(|| async {
                    Json(json!({"transitions": [{"id": "31", "name": "In Progress", "to": {"name": "In Progress"}}]}))
                })
                .post(move |axum::extract::Path(key): axum::extract::Path<String>, Json(body): Json<Value>| {
                    let t_state = t_state.clone();
                    async move {
                        t_state.lock().unwrap().push(json!({"key": key, "body": body}));
                        Json(json!({}))
                    }
                }),
            )
            .route(
                "/rest/api/3/issue/{key}",
                put(move |axum::extract::Path(key): axum::extract::Path<String>, Json(body): Json<Value>| {
                    let f_state = f_state.clone();
                    async move {
                        f_state.lock().unwrap().push(json!({"key": key, "body": body}));
                        Json(json!({}))
                    }
                }),
            );
        let url = serve(fake).await;
        crate::connectors::set_test_jira(Some(&url));
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        save_conn(
            &f,
            oid,
            "jira",
            json!({"site": "https://team.atlassian.net", "email": "a@b.com", "token": "SECRET"}),
            json!({"label": "team.atlassian.net", "email": "a@b.com"}),
        );
        seed_map_object(
            &f,
            oid,
            "tickets",
            json!({"key": {"type": "text"}, "status": {"type": "text"}, "summary": {"type": "text"}}),
            vec![("r1", json!({"key": "SUP-12", "status": "Open", "summary": "Old"}))],
        );
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/jira",
            json!({"enabled": true, "rules": [{
                "object": "tickets", "issue": "key",
                "transition": {"field": "status"},
                "fields": {"summary": "summary"}
            }]}),
        )
        .await;
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "tickets", "id": "r1", "fields": {"status": "In Progress", "summary": "New"}, "reason": "triaged", "confirm": true}),
        )
        .await;
        let wb = out["writeback"].as_array().unwrap();
        assert_eq!(wb.len(), 2, "{out}");
        assert!(wb.iter().all(|w| w["status"] == "done"), "{out}");
        assert_eq!(
            transitions.lock().unwrap()[0],
            json!({"key": "SUP-12", "body": {"transition": {"id": "31"}}})
        );
        assert_eq!(
            fields.lock().unwrap()[0],
            json!({"key": "SUP-12", "body": {"fields": {"summary": "New"}}})
        );
        crate::connectors::set_test_jira(None);
    }

    #[tokio::test]
    async fn a_live_postgres_writeback_is_parameterised_and_touches_one_row_by_key() {
        let Ok(url) = std::env::var("UNTL_TEST_PG") else {
            return;
        };
        let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let table = format!("wb_accounts_{}", &model::token()[..10]);
        client
            .batch_execute(&format!(
                "DROP TABLE IF EXISTS {table}; CREATE TABLE {table}(id text PRIMARY KEY, tier text);
                 INSERT INTO {table} VALUES ('r1', 'silver'), ('r2', 'bronze');"
            ))
            .await
            .unwrap();
        let f = Fixture::new();
        let owner = signup_owner(&f).await;
        let oid = owner_id(&f);
        save_conn(
            &f,
            oid,
            "postgres",
            json!({"url": url}),
            json!({"label": "test"}),
        );
        seed_map_object(
            &f,
            oid,
            "accounts",
            json!({"tier": {"type": "text"}}),
            vec![
                ("r1", json!({"tier": "silver"})),
                ("r2", json!({"tier": "bronze"})),
            ],
        );
        ok(
            &f.app,
            &owner,
            "/api/writeback/rules/postgres",
            json!({"enabled": true, "rules": [{
                "object": "accounts", "table": table, "key": "id", "columns": {"tier": "tier"}
            }]}),
        )
        .await;
        let injection = "gold'); DROP TABLE wb_accounts; --";
        let out = ok(
            &f.app,
            &owner,
            "/api/writeback/ops/edit",
            json!({"object": "accounts", "id": "r1", "fields": {"tier": injection}, "reason": "test", "confirm": true}),
        )
        .await;
        assert_eq!(out["writeback"][0]["status"], "done", "{out}");
        let rows = client
            .query(&format!("SELECT id, tier FROM {table} ORDER BY id"), &[])
            .await
            .unwrap();
        assert_eq!(rows.len(), 2);
        let got_id: String = rows[0].get(0);
        let got_tier: String = rows[0].get(1);
        let other_tier: String = rows[1].get(1);
        assert_eq!(got_id, "r1");
        assert_eq!(got_tier, injection, "the value was stored as a parameter, not SQL");
        assert_eq!(other_tier, "bronze", "only one row by key changed");
        // The table is still there and still has two rows.
        let count: i64 = client
            .query_one(&format!("SELECT COUNT(*) FROM {table}"), &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(count, 2);
        client
            .batch_execute(&format!("DROP TABLE IF EXISTS {table}"))
            .await
            .unwrap();
    }
}
