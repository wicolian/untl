//! Named actions: every write an app makes goes through one of its declared
//! server functions, each with a plain label, the tables it may change, who may
//! call it, an optional confirm step and an optional required reason. The caller
//! is resolved here on the server (Studio session role, link guest) and handed
//! to the function as a read-only `ctx`; every call appends one audit entry.
//! The hosted runtime enforces the same rules in `runtime/tables.js`.
//! Design: docs/actions.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    members,
    tables::Function,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

/// Every role an action may name. `anyone` stands for all of them.
pub const ROLES: [&str; 5] = ["owner", "builder", "viewer", "user", "guest"];
const MAX_LABEL: usize = 80;
const MAX_CONFIRM: usize = 200;
const MAX_REASON: usize = 500;
const AUDIT_CHANGES: usize = 20;
const AUDIT_TEXT: usize = 200;
const READ_LIMIT: i64 = 100;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_activity(
            id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, at INTEGER NOT NULL,
            entry TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS app_activity_by_app ON app_activity(app, id);
        CREATE TABLE IF NOT EXISTS app_activity_refs(
            entry INTEGER NOT NULL REFERENCES app_activity(id) ON DELETE CASCADE,
            place TEXT NOT NULL, object TEXT NOT NULL, record TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS app_activity_refs_by_record ON app_activity_refs(place, object, record, entry);",
    )?;
    Ok(())
}

// ---------------------------------------------------------------- the caller

/// Who is calling, as the server resolved it. Never read from request input.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub role: &'static str,
    pub email: Option<String>,
    /// True for a sample person chosen on a demo story app's public link.
    pub demo: bool,
}

impl Caller {
    pub fn guest() -> Self {
        Self { role: "guest", email: None, demo: false }
    }

    /// A person signed in on the app's own domain; the email is the session's.
    pub fn user(email: &str) -> Self {
        Self { role: "user", email: Some(email.to_lowercase()), demo: false }
    }

    /// A sample person on a demo story app's public link: the same row rule
    /// and permissions as a signed-in person, marked as demo in the audit log.
    pub fn demo(email: &str) -> Self {
        Self { role: "user", email: Some(email.to_lowercase()), demo: true }
    }

    /// A signed-in member of the workspace that owns a workspace-shared app.
    /// The role is their role there: owner, builder or viewer.
    pub fn member(role: &'static str, email: &str) -> Self {
        Self { role, email: Some(email.to_lowercase()), demo: false }
    }

    /// Today's two callers: the Studio session (`owner`) or a link guest.
    pub fn legacy(owner: bool) -> Self {
        if owner {
            Self { role: "owner", email: None, demo: false }
        } else {
            Self::guest()
        }
    }

    /// The Studio session: its role in the workspace and its own email.
    pub fn studio(conn: &Connection, h: &HeaderMap) -> Outcome<Self> {
        let access = members::access(conn, h)?;
        let email: Option<String> = conn
            .query_row("SELECT email FROM owners WHERE id=?1", [access.user], |r| r.get(0))
            .optional()?;
        Ok(Self {
            role: access.role.name(),
            email,
            demo: false,
        })
    }

    /// The name the audit log shows.
    pub fn shown(&self) -> String {
        match (&self.email, self.role) {
            (Some(email), _) if self.demo => format!("Demo: {email}"),
            (Some(email), _) => email.clone(),
            (None, "guest") => "link guest".into(),
            (None, role) => role.into(),
        }
    }

    /// What the function sees as `ctx`.
    pub fn ctx(&self, app: &str, action: &str, reason: Option<&str>) -> Value {
        json!({
            "user": {"email": self.email, "role": self.role},
            "app": {"id": app},
            "action": action,
            "reason": reason,
        })
    }
}

// ---------------------------------------------------------------- the rules

fn bad(message: impl Into<String>) -> Error {
    Error::bad_text(message.into())
}

/// Validate the action keys of one function into its canonical spec.
pub fn parse_action_keys(name: &str, body: &Map<String, Value>, spec: &mut Map<String, Value>) -> Outcome<()> {
    if let Some(label) = body.get("label") {
        let text = label.as_str().map(str::trim).unwrap_or_default();
        if text.is_empty() || label.as_str().is_some_and(|l| l.chars().count() > MAX_LABEL) {
            return Err(bad(format!("functions.{name}.label must be text up to {MAX_LABEL} characters.")));
        }
        spec.insert("label".into(), json!(text));
    }
    if let Some(writes) = body.get("writes") {
        let list = writes
            .as_array()
            .filter(|l| l.len() <= crate::tables::MAX_TABLES)
            .map(|l| l.iter().map(|v| v.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>())
            .and_then(|l| l)
            .filter(|l| l.iter().all(|n| crate::tables::name_ok(n)))
            .ok_or_else(|| bad(format!("functions.{name}.writes must be a list of table names.")))?;
        let mut list = list;
        list.sort();
        list.dedup();
        spec.insert("writes".into(), json!(list));
    }
    if let Some(who) = body.get("who") {
        let list: Option<Vec<String>> = match who {
            Value::String(one) => Some(vec![one.clone()]),
            Value::Array(items) => items.iter().map(|v| v.as_str().map(str::to_owned)).collect(),
            _ => None,
        };
        let list = list
            .filter(|l| !l.is_empty() && l.iter().all(|r| r == "anyone" || ROLES.contains(&r.as_str())))
            .ok_or_else(|| {
                bad(format!(
                    "functions.{name}.who must be anyone, or a list of: {}.",
                    ROLES.join(", ")
                ))
            })?;
        if body.contains_key("ownerOnly") {
            return Err(bad(format!("functions.{name} uses who, so leave out ownerOnly.")));
        }
        let mut list = if list.iter().any(|r| r == "anyone") {
            vec!["anyone".to_owned()]
        } else {
            list
        };
        list.sort();
        list.dedup();
        spec.insert("who".into(), json!(list));
    }
    if let Some(confirm) = body.get("confirm") {
        let text = confirm.as_str().map(str::trim).unwrap_or_default();
        if text.is_empty() || confirm.as_str().is_some_and(|c| c.chars().count() > MAX_CONFIRM) {
            return Err(bad(format!("functions.{name}.confirm must be text up to {MAX_CONFIRM} characters.")));
        }
        spec.insert("confirm".into(), json!(text));
    }
    match body.get("reason") {
        None | Some(Value::Bool(false)) => {}
        Some(Value::Bool(true)) => {
            spec.insert("reason".into(), json!(true));
        }
        Some(_) => return Err(bad(format!("functions.{name}.reason must be true or false."))),
    }
    Ok(())
}

/// Who may call. The owner always may. `ownerOnly` keeps today's rule: any
/// Studio session (owner or builder), never a link guest or an end user.
pub fn who(function: &Function) -> Vec<String> {
    if let Some(who) = &function.who {
        return who.clone();
    }
    if function.owner_only {
        vec!["builder".into(), "owner".into()]
    } else {
        vec!["anyone".into()]
    }
}

pub fn check_caller(function: &Function, caller: &Caller) -> Outcome<()> {
    let who = who(function);
    if caller.role == "owner" || who.iter().any(|r| r == "anyone" || r == caller.role) {
        return Ok(());
    }
    if function.owner_only || who.iter().all(|r| r == "owner") {
        return Err(Error::forbidden("Only the app's owner can do this."));
    }
    Err(Error::forbidden("You cannot run this action."))
}

/// The reason and confirm mark one call carries with its input.
#[derive(Clone, Debug, Default)]
pub struct Extras {
    pub reason: Option<String>,
    pub confirmed: bool,
}

/// Read `{input, reason?, confirmed?}`. Any other key is refused, so a body
/// can never carry a caller.
pub fn action_body(body: &Value) -> Outcome<(Value, Extras)> {
    let map = body
        .as_object()
        .filter(|m| {
            m.contains_key("input") && m.keys().all(|k| matches!(k.as_str(), "input" | "reason" | "confirmed"))
        })
        .ok_or_else(|| bad("Send an object with input, and reason or confirmed when the action asks for them."))?;
    let reason = match map.get("reason") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(_) => return Err(bad("reason must be text.")),
    };
    let confirmed = match map.get("confirmed") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(bad("confirmed must be true or false.")),
    };
    Ok((map["input"].clone(), Extras { reason, confirmed }))
}

/// Check the reason and confirm the action asks for; return the reason to log.
pub fn check_extras(function: &Function, extras: &Extras) -> Outcome<Option<String>> {
    let reason = extras.reason.as_deref().map(str::trim).filter(|r| !r.is_empty());
    if function.reason && reason.is_none() {
        return Err(bad("This action needs a reason. Add one and try again."));
    }
    if reason.is_some_and(|r| r.chars().count() > MAX_REASON) {
        return Err(bad("Keep the reason under 500 characters."));
    }
    if function.confirm.is_some() && !extras.confirmed {
        return Err(bad("Confirm this action, then try again."));
    }
    Ok(reason.map(str::to_owned))
}

/// Refuse a write to a table the action did not declare.
pub fn check_write(function: &Function, table: &str) -> Outcome<()> {
    match &function.writes {
        Some(writes) if !writes.iter().any(|t| t == table) => Err(Error::forbidden_text(format!(
            "This action may not change \"{table}\". Add it to the action's writes."
        ))),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------- the log

/// One row an action changed. `place` is the store key of a shared map object.
#[derive(Clone, Debug)]
pub struct Change {
    pub op: &'static str,
    pub table: String,
    pub object: Option<String>,
    pub place: Option<String>,
    pub id: String,
    pub before: Option<Map<String, Value>>,
    pub after: Option<Map<String, Value>>,
}

impl Change {
    /// Only the fields that differ, for an update; all fields otherwise.
    pub fn new(op: &'static str, table: &crate::tables::Table, place: &str, id: &str, before: &Value, after: &Value) -> Self {
        let fields = |row: &Value| -> Option<Map<String, Value>> {
            let mut map = row.as_object()?.clone();
            map.remove("id");
            Some(map)
        };
        let (mut before, mut after) = (fields(before), fields(after));
        if op == "update"
            && let (Some(b), Some(a)) = (before.as_mut(), after.as_mut())
        {
            let same: Vec<String> = b.keys().filter(|k| a.get(*k) == b.get(*k)).cloned().collect();
            for key in same {
                b.remove(&key);
                a.remove(&key);
            }
        }
        Self {
            op,
            table: table.name.clone(),
            object: table.object.clone(),
            place: table.object.as_ref().map(|_| place.to_owned()),
            id: id.to_owned(),
            before,
            after,
        }
    }
}

fn cap(fields: &Map<String, Value>) -> Value {
    Value::Object(
        fields
            .iter()
            .map(|(k, v)| {
                let v = match v.as_str() {
                    Some(text) if text.chars().count() > AUDIT_TEXT => {
                        json!(format!("{}...", text.chars().take(AUDIT_TEXT).collect::<String>()))
                    }
                    _ => v.clone(),
                };
                (k.clone(), v)
            })
            .collect(),
    )
}

pub struct Entry<'a> {
    pub app: &'a str,
    pub action: &'a str,
    pub function: &'a Function,
    pub caller: &'a Caller,
    pub reason: Option<&'a str>,
    pub changes: &'a [Change],
    pub error: Option<&'a str>,
}

impl Entry<'_> {
    pub fn to_json(&self, at: i64) -> Value {
        let changes: Vec<Value> = self
            .changes
            .iter()
            .take(AUDIT_CHANGES)
            .map(|c| {
                let mut out = json!({"op": c.op, "table": c.table, "object": c.object, "id": c.id});
                if let Some(before) = &c.before {
                    out["before"] = cap(before);
                }
                if let Some(after) = &c.after {
                    out["after"] = cap(after);
                }
                out
            })
            .collect();
        let mut entry = json!({
            "at": at, "app": self.app, "action": self.action, "label": self.function.label,
            "caller": self.caller.shown(), "role": self.caller.role,
            "reason": self.reason, "changes": changes, "ok": self.error.is_none(),
        });
        if self.changes.len() > AUDIT_CHANGES {
            entry["more"] = json!(self.changes.len() - AUDIT_CHANGES);
        }
        if let Some(error) = self.error {
            entry["error"] = json!(error.chars().take(300).collect::<String>());
        }
        entry
    }
}

/// Append one entry, and a reference for every shared record it touched.
pub fn append(conn: &Connection, entry: &Entry<'_>, now: i64) -> Outcome<i64> {
    conn.execute(
        "INSERT INTO app_activity(app,at,entry) VALUES(?1,?2,?3)",
        params![entry.app, now, entry.to_json(now).to_string()],
    )?;
    let id = conn.last_insert_rowid();
    for change in entry.changes {
        if let (Some(place), Some(object)) = (&change.place, &change.object) {
            conn.execute(
                "INSERT INTO app_activity_refs(entry,place,object,record) VALUES(?1,?2,?3,?4)",
                params![id, place, object, change.id],
            )?;
        }
    }
    Ok(id)
}

fn entries(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> Outcome<Vec<Value>> {
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map(args, |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (id, text) = row?;
        let mut entry: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if entry.is_object() {
            entry["n"] = json!(id);
            out.push(entry);
        }
    }
    Ok(out)
}

/// The app's log, newest first.
pub fn activity(conn: &Connection, app: &str) -> Outcome<Vec<Value>> {
    entries(
        conn,
        "SELECT id,entry FROM app_activity WHERE app=?1 ORDER BY id DESC LIMIT ?2",
        params![app, READ_LIMIT],
    )
}

/// Every entry that touched one shared record, across apps, newest first.
pub fn history(conn: &Connection, place: &str, object: &str, record: &str) -> Outcome<Vec<Value>> {
    entries(
        conn,
        "SELECT a.id,a.entry FROM app_activity_refs r JOIN app_activity a ON a.id=r.entry
         WHERE r.place=?1 AND r.object=?2 AND r.record=?3 GROUP BY a.id ORDER BY a.id DESC LIMIT ?4",
        params![place, object, record, READ_LIMIT],
    )
}

// ---------------------------------------------------------------- routes

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/activity", get(app_activity))
        .route("/api/map/objects/{object}/{record}/history", get(record_history))
}

/// Owners, builders and viewers of the workspace read an app's log. A guest
/// has no session, so `owner()` refuses it; no guest route serves the log.
async fn app_activity(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let ident = id.clone();
    let hosted = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            let row = conn
                .query_row(
                    "SELECT a.owner, d.id FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id WHERE a.id=?1",
                    [&ident],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
                )
                .optional()?;
            match row {
                Some((app_owner, deployed)) if app_owner == user => Ok(deployed.is_some()),
                _ => Err(Error::missing()),
            }
        })
        .await?;
    if hosted && crate::cloud::origin().is_some() {
        let reply = crate::cloud::owner_call(json!({"op": "activity", "id": id})).await?;
        return Ok(Json(json!({"entries": reply["entries"].clone()})));
    }
    let entries = db.transact(move |conn, _| activity(conn, &id)).await?;
    Ok(Json(json!({ "entries": entries })))
}

fn record_id_ok(record: &str) -> bool {
    record.len() <= 13 && record.strip_prefix('r').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The timeline of one map record: every action, in any app, that changed it.
async fn record_history(
    State(db): State<Database>,
    h: HeaderMap,
    Path((object, record)): Path<(String, String)>,
) -> Outcome<Json<Value>> {
    if !crate::tables::name_ok(&object) || !record_id_ok(&record) {
        return Err(Error::bad("Use a map object name and a record id like r12."));
    }
    let (object_q, record_q) = (object.clone(), record.clone());
    let (mut list, store) = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            let place = crate::store::key_of(user);
            Ok((history(conn, &place, &object_q, &record_q)?, crate::store::store_id(conn, user)?))
        })
        .await?;
    if let Some(store) = store
        && crate::cloud::origin().is_some()
        && let Ok(reply) = crate::cloud::owner_call(
            json!({"op": "history", "store": store, "object": object, "record": record}),
        )
        .await
        && let Some(hosted) = reply["entries"].as_array()
    {
        list.extend(hosted.iter().cloned());
        list.sort_by_key(|e| std::cmp::Reverse(e["at"].as_i64().unwrap_or(0)));
    }
    Ok(Json(json!({"object": object, "record": record, "entries": list})))
}
