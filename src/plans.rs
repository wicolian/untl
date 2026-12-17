//! Recurring job plans. A plan is saved by the owner from a job they have
//! already run twice. It never starts a run by itself: once the next date
//! arrives the Apps page shows it as ready and the owner decides.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

const DAY: i64 = 86_400_000;

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS job_plans(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            title TEXT NOT NULL, scope TEXT NOT NULL,
            next_at INTEGER NOT NULL, interval_days INTEGER NOT NULL,
            remaining INTEGER NOT NULL, created INTEGER NOT NULL, cancelled INTEGER);
         CREATE INDEX IF NOT EXISTS plans_by_owner ON job_plans(owner, created DESC);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/plans", post(create))
        .route("/api/plans/{id}/cancel", post(cancel))
        .route("/api/plans/{id}/advance", post(advance))
}

fn plan_json(row: &rusqlite::Row<'_>, now: i64) -> rusqlite::Result<Value> {
    let id: String = row.get(0)?;
    let app: String = row.get(1)?;
    let title: String = row.get(2)?;
    let scope: String = row.get(3)?;
    let next_at: i64 = row.get(4)?;
    let interval_days: i64 = row.get(5)?;
    let remaining: i64 = row.get(6)?;
    let created: i64 = row.get(7)?;
    let cancelled: Option<i64> = row.get(8)?;
    let status = if cancelled.is_some() {
        "cancelled"
    } else if remaining <= 0 {
        "done"
    } else if next_at <= now {
        "ready"
    } else {
        "planned"
    };
    Ok(json!({
        "id": id,
        "appId": app,
        "title": title,
        "scope": serde_json::from_str::<Value>(&scope).unwrap_or_else(|_| json!({})),
        "nextAt": next_at,
        "intervalDays": interval_days,
        "remaining": remaining,
        "createdAt": created,
        "cancelledAt": cancelled,
        "status": status,
    }))
}

pub fn list(conn: &Connection, user: i64, now: i64) -> Outcome<Vec<Value>> {
    let mut q = conn.prepare(
        "SELECT id,app,title,scope,next_at,interval_days,remaining,created,cancelled
         FROM job_plans WHERE owner=?1 ORDER BY created DESC",
    )?;
    let rows = q
        .query_map([user], |row| plan_json(row, now))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn read(conn: &Connection, user: i64, id: &str, now: i64) -> Outcome<Value> {
    conn.query_row(
        "SELECT id,app,title,scope,next_at,interval_days,remaining,created,cancelled
         FROM job_plans WHERE owner=?1 AND id=?2",
        params![user, id],
        |row| plan_json(row, now),
    )
    .optional()?
    .ok_or_else(Error::missing)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(rename = "appId")]
    app_id: String,
    #[serde(rename = "nextAt")]
    next_at: i64,
    #[serde(rename = "intervalDays")]
    interval_days: i64,
    limit: i64,
}

// Keep only counts. Member IDs, labels and row choices never leave the app.
fn scope_of(snapshot: &Value) -> Value {
    let fields = snapshot["reuse"]["selection"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| item["fields"].as_array().map_or(0, Vec::len))
                .sum::<usize>()
        })
        .unwrap_or(0);
    let people = snapshot["accessPlan"]["assignments"]
        .as_array()
        .map_or(0, Vec::len);
    json!({"fields": fields, "people": people})
}

async fn create(State(db): State<Database>, h: HeaderMap, Json(input): Json<Create>) -> Outcome<Json<Value>> {
    if !(1..=365).contains(&input.interval_days) {
        return Err(Error::bad("Choose a repeat interval from 1 to 365 days."));
    }
    if !(1..=52).contains(&input.limit) {
        return Err(Error::bad("Choose a limit from 1 to 52 runs."));
    }
    if input.app_id.is_empty() || input.app_id.len() > 64 {
        return Err(Error::missing());
    }
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        if input.next_at <= 0 || input.next_at > now + 366 * DAY {
            return Err(Error::bad("Choose a next date within the next year."));
        }
        let (title, snapshot, closed): (String, String, Option<i64>) = conn
            .query_row(
                "SELECT title,snapshot,closed FROM custom_apps WHERE owner=?1 AND id=?2",
                params![user, &input.app_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if closed.is_none() {
            return Err(Error::conflict(
                "Close the app before planning the next run.",
            ));
        }
        let runs: i64 = conn.query_row(
            "SELECT count(*) FROM custom_apps
             WHERE owner=?1 AND closed IS NOT NULL AND lower(trim(title))=lower(trim(?2))",
            params![user, &title],
            |row| row.get(0),
        )?;
        if runs < 2 {
            return Err(Error::bad(
                "Run this job at least twice before planning the next one.",
            ));
        }
        let active: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM job_plans
                 WHERE owner=?1 AND cancelled IS NULL AND remaining>0
                 AND lower(trim(title))=lower(trim(?2))",
                params![user, &title],
                |row| row.get(0),
            )
            .optional()?;
        if active.is_some() {
            return Err(Error::conflict("This job already has a plan."));
        }
        let snapshot: Value = serde_json::from_str(&snapshot)?;
        let scope = scope_of(&snapshot);
        let scope_text = scope.to_string();
        if scope_text.len() > 32_000 {
            return Err(Error::bad("This job is too large to save as a plan."));
        }
        let id = token();
        conn.execute(
            "INSERT INTO job_plans(id,owner,app,title,scope,next_at,interval_days,remaining,created,cancelled)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,NULL)",
            params![
                id,
                user,
                input.app_id,
                title,
                scope_text,
                input.next_at,
                input.interval_days,
                input.limit,
                now
            ],
        )?;
        read(conn, user, &id, now).map(Json)
    })
    .await
}

async fn cancel(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let current = read(conn, user, &id, now)?;
        if current["status"] == "cancelled" {
            return Ok(Json(current));
        }
        conn.execute(
            "UPDATE job_plans SET cancelled=?1 WHERE owner=?2 AND id=?3 AND cancelled IS NULL",
            params![now, user, &id],
        )?;
        read(conn, user, &id, now).map(Json)
    })
    .await
}

async fn advance(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let current = read(conn, user, &id, now)?;
        match current["status"].as_str() {
            Some("ready") => {}
            Some("planned") => {
                return Err(Error::conflict("This plan is not ready yet."));
            }
            _ => return Err(Error::conflict("This plan is finished.")),
        }
        let next_at = current["nextAt"].as_i64().unwrap_or(now).max(now)
            + current["intervalDays"].as_i64().unwrap_or(1) * DAY;
        let remaining = current["remaining"].as_i64().unwrap_or(1) - 1;
        conn.execute(
            "UPDATE job_plans SET next_at=?1, remaining=?2 WHERE owner=?3 AND id=?4",
            params![next_at, remaining, user, &id],
        )?;
        read(conn, user, &id, now).map(Json)
    })
    .await
}
