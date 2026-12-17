//! Owner decisions on closed apps with provenance: the approved result, who
//! recorded it, when, the app source version, the reason and the exact
//! evidence row. Search reads these with the same owner check as results, and
//! a deleted app removes its decisions.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

const TEXT_CAP: usize = 500;
const EVIDENCE_CAP: usize = 4096;
const TABLE_CAP: usize = 200;
const MAX_DECISIONS: i64 = 100;

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS decisions(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            actor TEXT NOT NULL, at INTEGER NOT NULL, source_version INTEGER NOT NULL,
            result TEXT NOT NULL, reason TEXT NOT NULL, evidence TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS decisions_by_owner ON decisions(owner, at DESC);
         CREATE INDEX IF NOT EXISTS decisions_by_app ON decisions(app, at DESC);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new().route("/api/apps/{id}/decisions", get(list).post(record))
}

fn decision_json(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let evidence: String = row.get(6)?;
    let evidence: Value = serde_json::from_str(&evidence).unwrap_or(Value::Null);
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "appId": row.get::<_, String>(1)?,
        "actor": row.get::<_, String>(2)?,
        "at": row.get::<_, i64>(3)?,
        "sourceVersion": row.get::<_, i64>(4)?,
        "result": row.get::<_, String>(5)?,
        "reason": row.get::<_, String>(7)?,
        "evidence": evidence,
    }))
}

fn for_app(conn: &Connection, user: i64, app: &str) -> Outcome<Vec<Value>> {
    let mut q = conn.prepare(
        "SELECT d.id,d.app,d.actor,d.at,d.source_version,d.result,d.evidence,d.reason
         FROM decisions d JOIN custom_apps a ON a.id=d.app
         WHERE d.owner=?1 AND a.owner=?1 AND a.id=?2 AND a.closed IS NOT NULL
         ORDER BY d.at DESC, d.id DESC",
    )?;
    let rows = q
        .query_map(params![user, app], decision_json)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

async fn list(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let closed: Option<i64> = conn
            .query_row(
                "SELECT closed FROM custom_apps WHERE owner=?1 AND id=?2",
                params![user, &id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if closed.is_none() {
            return Err(Error::conflict(
                "Close the app before recording a decision.",
            ));
        }
        Ok(Json(json!({"decisions": for_app(conn, user, &id)?})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    result: String,
    reason: String,
    evidence: Value,
}

fn clean_text(value: &str, empty: &'static str) -> Outcome<String> {
    let text = value.trim();
    if text.is_empty() {
        return Err(Error::bad(empty));
    }
    if text.chars().count() > TEXT_CAP {
        return Err(Error::bad(
            "Keep the result and reason to 500 characters or fewer.",
        ));
    }
    Ok(text.to_string())
}

fn clean_evidence(value: &Value) -> Outcome<Value> {
    let map = value.as_object().ok_or_else(|| {
        Error::bad("Choose one result row as the evidence for this decision.")
    })?;
    if map
        .keys()
        .any(|key| key != "table" && key != "row")
    {
        return Err(Error::bad(
            "Evidence has only a table name and a row.",
        ));
    }
    let row = map
        .get("row")
        .and_then(Value::as_object)
        .ok_or_else(|| Error::bad("Choose one result row as the evidence for this decision."))?;
    if row.is_empty() || row.len() > 60 {
        return Err(Error::bad(
            "Choose one result row with up to 60 fields as the evidence.",
        ));
    }
    for value in row.values() {
        if value.is_object() || value.is_array() {
            return Err(Error::bad(
                "The evidence row must contain plain values only.",
            ));
        }
    }
    let mut clean = json!({"row": Value::Object(row.clone())});
    if let Some(table) = map.get("table") {
        let name = table
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty() && name.chars().count() <= TABLE_CAP)
            .ok_or_else(|| Error::bad("Use a short evidence table name."))?;
        clean["table"] = json!(name);
    }
    if clean.to_string().len() > EVIDENCE_CAP {
        return Err(Error::bad("Keep the evidence row under 4 KB."));
    }
    Ok(clean)
}

fn evidence_in_state(state: &Value, evidence: &Value) -> bool {
    let Some(row) = evidence["row"].as_object() else {
        return false;
    };
    let row = Value::Object(row.clone());
    let table = evidence["table"].as_str();
    crate::summary::result_tables(state).iter().any(|item| {
        table.is_none_or(|name| name == item.name)
            && item.rows.iter().any(|saved| saved == &row)
    })
}

async fn record(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Input>,
) -> Outcome<Json<Value>> {
    let result = clean_text(&input.result, "Describe the approved result.")?;
    let reason = clean_text(&input.reason, "Add a reason for this decision.")?;
    let evidence = clean_evidence(&input.evidence)?;
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let (actor, closed, version, state): (String, Option<i64>, i64, String) = conn
            .query_row(
                "SELECT o.email,a.closed,a.version,a.state FROM custom_apps a
                 JOIN owners o ON o.id=a.owner
                 WHERE a.owner=?1 AND a.id=?2",
                params![user, &id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if closed.is_none() {
            return Err(Error::conflict(
                "Close the app before recording a decision.",
            ));
        }
        let state: Value = serde_json::from_str(&state)?;
        if !evidence_in_state(&state, &evidence) {
            return Err(Error::bad(
                "Choose an evidence row from this app's saved results.",
            ));
        }
        let count: i64 = conn.query_row(
            "SELECT count(*) FROM decisions WHERE app=?1 AND owner=?2",
            params![&id, user],
            |row| row.get(0),
        )?;
        if count >= MAX_DECISIONS {
            return Err(Error::bad("Keep up to 100 decisions per app."));
        }
        let decision = token();
        conn.execute(
            "INSERT INTO decisions(id,owner,app,actor,at,source_version,result,reason,evidence)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                decision,
                user,
                &id,
                actor,
                now,
                version,
                result,
                reason,
                evidence.to_string()
            ],
        )?;
        conn.query_row(
            "SELECT id,app,actor,at,source_version,result,evidence,reason
             FROM decisions WHERE id=?1",
            [&decision],
            decision_json,
        )
        .map(Json)
        .map_err(Into::into)
    })
    .await
}

pub struct DecisionRow {
    pub app: String,
    pub app_title: String,
    pub closed: i64,
    pub actor: String,
    pub at: i64,
    pub source_version: i64,
    pub result: String,
    pub reason: String,
    pub evidence: Value,
}

/// Decisions for the owner's closed apps. The join on custom_apps rechecks
/// ownership and leaves out deleted apps on every query.
pub fn closed_decisions(conn: &Connection, user: i64) -> Outcome<Vec<DecisionRow>> {
    let mut q = conn.prepare(
        "SELECT d.app,a.title,a.closed,d.actor,d.at,d.source_version,d.result,d.reason,d.evidence
         FROM decisions d JOIN custom_apps a ON a.id=d.app
         WHERE d.owner=?1 AND a.owner=?1 AND a.closed IS NOT NULL
         ORDER BY d.at DESC, d.id DESC",
    )?;
    let rows = q
        .query_map(params![user], |row| {
            let evidence: String = row.get(8)?;
            Ok(DecisionRow {
                app: row.get(0)?,
                app_title: row.get(1)?,
                closed: row.get(2)?,
                actor: row.get(3)?,
                at: row.get(4)?,
                source_version: row.get(5)?,
                result: row.get(6)?,
                reason: row.get(7)?,
                evidence: serde_json::from_str(&evidence).unwrap_or(Value::Null),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
