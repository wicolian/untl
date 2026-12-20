//! Local live records and AI steps: SQLite tables and HTTP routes.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    steps::{self, Step, StepError},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::HashMap;

pub const MAX_RECORDS: i64 = 2000;
pub const MAX_APP_BYTES: i64 = 3_000_000;
pub const PAGE_SIZE: i64 = 25;
pub const MAX_PAGES_PER_REPLY: usize = 12;
pub const RECORD_RATE: i64 = 300;
pub const STEP_RATE: i64 = 30;
pub const CLAIM_MS: i64 = 40_000;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS live_apps(
            app TEXT PRIMARY KEY,
            steps TEXT NOT NULL DEFAULT '[]',
            ai_limit INTEGER NOT NULL DEFAULT 200,
            seq INTEGER NOT NULL DEFAULT 0,
            rev INTEGER NOT NULL DEFAULT 0,
            bytes INTEGER NOT NULL DEFAULT 0,
            used INTEGER NOT NULL DEFAULT 0,
            tokens INTEGER NOT NULL DEFAULT 0,
            calls INTEGER NOT NULL DEFAULT 0,
            failed INTEGER NOT NULL DEFAULT 0,
            cost REAL NOT NULL DEFAULT 0,
            reports TEXT NOT NULL DEFAULT '{}');
        CREATE TABLE IF NOT EXISTS live_records(
            app TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
            updated INTEGER NOT NULL, v INTEGER NOT NULL DEFAULT 1, fields TEXT NOT NULL,
            ai TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(app,seq), UNIQUE(app,id));
        CREATE TABLE IF NOT EXISTS live_pages(
            app TEXT NOT NULL, page INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY(app,page));
        CREATE TABLE IF NOT EXISTS live_claims(
            app TEXT NOT NULL, step TEXT NOT NULL, record TEXT NOT NULL, until INTEGER NOT NULL,
            mark TEXT NOT NULL DEFAULT '', PRIMARY KEY(app,step,record));
        CREATE TABLE IF NOT EXISTS live_rates(
            app TEXT NOT NULL, bucket TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
            PRIMARY KEY(app,bucket,window));
        CREATE TABLE IF NOT EXISTS skill_steps(id TEXT PRIMARY KEY, steps TEXT NOT NULL);",
    )?;
    let has_mark = conn
        .prepare("PRAGMA table_info(live_claims)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "mark");
    if !has_mark {
        conn.execute(
            "ALTER TABLE live_claims ADD COLUMN mark TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    let has_done = conn
        .prepare("PRAGMA table_info(live_records)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "done");
    if !has_done {
        conn.execute("ALTER TABLE live_records ADD COLUMN done TEXT NOT NULL DEFAULT '{}'", [])?;
    }
    crate::hands::init(conn)?;
    Ok(())
}

pub fn save_steps(conn: &Connection, app: &str, steps: &Value, ai_limit: i64) -> Outcome<()> {
    conn.execute(
        "INSERT INTO live_apps(app,steps,ai_limit) VALUES(?1,?2,?3)
         ON CONFLICT(app) DO UPDATE SET steps=excluded.steps, ai_limit=excluded.ai_limit",
        params![app, steps.to_string(), ai_limit],
    )?;
    Ok(())
}

/// Copy records pulled from the hosted runtime into the local workspace.
pub fn import_hosted(conn: &Connection, app: &str, reply: &Value) -> Outcome<()> {
    if reply["unchanged"] == json!(true) {
        return Ok(());
    }
    let records = reply["records"].as_array().cloned().unwrap_or_default();
    conn.execute("DELETE FROM live_records WHERE app=?1", [app])?;
    conn.execute("DELETE FROM live_pages WHERE app=?1", [app])?;
    let mut bytes = 0i64;
    for (index, record) in records.iter().enumerate() {
        let seq = (index + 1) as i64;
        let fields = record["fields"].to_string();
        bytes += fields.len() as i64;
        conn.execute(
            "INSERT INTO live_records(app,seq,id,at,updated,v,fields,ai) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                app,
                seq,
                record["id"].as_str().unwrap_or(""),
                record["at"].as_i64().unwrap_or(0),
                record["updated"].as_i64().unwrap_or(0),
                record["v"].as_i64().unwrap_or(1),
                fields,
                record["ai"].to_string(),
            ],
        )?;
    }
    let pages = (records.len() as i64 + PAGE_SIZE - 1) / PAGE_SIZE;
    for page in 0..pages {
        conn.execute(
            "INSERT INTO live_pages(app,page,rev) VALUES(?1,?2,1)",
            params![app, page],
        )?;
    }
    let limit = reply["ai"]["limit"].as_i64().unwrap_or(steps::DEFAULT_AI_LIMIT);
    conn.execute(
        "INSERT INTO live_apps(app,ai_limit) VALUES(?1,?2)
         ON CONFLICT(app) DO UPDATE SET ai_limit=excluded.ai_limit",
        params![app, limit],
    )?;
    conn.execute(
        "UPDATE live_apps SET seq=?1, rev=?10, bytes=?2, used=?3, tokens=?4, calls=?5, failed=?6, cost=?7, reports=?8 WHERE app=?9",
        params![
            records.len() as i64,
            bytes,
            reply["ai"]["used"].as_i64().unwrap_or(0),
            reply["ai"]["tokens"].as_i64().unwrap_or(0),
            reply["ai"]["calls"].as_i64().unwrap_or(0),
            reply["ai"]["failed"].as_i64().unwrap_or(0),
            reply["ai"]["cost"].as_f64().unwrap_or(0.0),
            reply["reports"].to_string(),
            app,
            reply["rev"].as_i64().unwrap_or(0),
        ],
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/share/{token}/records", get(poll).post(add))
        .route("/api/share/{token}/records/{id}", post(update))
        .route("/api/steps/{token}", post(run_step))
        .route("/api/steps/preview", post(preview))
        .route("/api/apps/{id}/records", get(owner_records))
}

struct LiveRow {
    steps: Vec<Step>,
    ai_limit: i64,
    seq: i64,
    rev: i64,
    bytes: i64,
    used: i64,
    tokens: i64,
    calls: i64,
    failed: i64,
    cost: f64,
    reports: Value,
}

fn live_row(conn: &Connection, app: &str, create: bool) -> Outcome<LiveRow> {
    let row = conn
        .query_row(
            "SELECT steps,ai_limit,seq,rev,bytes,used,tokens,calls,failed,cost,reports FROM live_apps WHERE app=?1",
            [app],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, f64>(9)?,
                    r.get::<_, String>(10)?,
                ))
            },
        )
        .optional()?;
    if let Some((steps_text, ai_limit, seq, rev, bytes, used, tokens, calls, failed, cost, reports)) =
        row
    {
        let steps = steps::steps_from_value(&serde_json::from_str::<Value>(&steps_text)?)?;
        let reports: Value = serde_json::from_str(&reports)?;
        return Ok(LiveRow {
            steps,
            ai_limit,
            seq,
            rev,
            bytes,
            used,
            tokens,
            calls,
            failed,
            cost,
            reports,
        });
    }
    if create {
        conn.execute("INSERT INTO live_apps(app) VALUES(?1)", [app])?;
    }
    Ok(LiveRow {
        steps: Vec::new(),
        ai_limit: steps::DEFAULT_AI_LIMIT,
        seq: 0,
        rev: 0,
        bytes: 0,
        used: 0,
        tokens: 0,
        calls: 0,
        failed: 0,
        cost: 0.0,
        reports: json!({}),
    })
}

fn active_app(conn: &Connection, token: &str, now: i64) -> Outcome<String> {
    let (id, snapshot): (String, String) = conn
        .query_row(
            "SELECT id,snapshot FROM custom_apps WHERE access=?1 AND closed IS NULL AND deadline>?2",
            params![token, now],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
        .ok_or_else(Error::gone)?;
    if crate::apps::sign_in_required(&snapshot) {
        return Err(Error::gone());
    }
    Ok(id)
}

fn rate(conn: &Connection, app: &str, bucket: &str, limit: i64, now: i64, message: &'static str) -> Outcome<()> {
    let window = now / 10_000;
    conn.execute(
        "DELETE FROM live_rates WHERE app=?1 AND bucket=?2 AND window<?3",
        params![app, bucket, window - 1],
    )?;
    let count: i64 = conn
        .query_row(
            "SELECT count FROM live_rates WHERE app=?1 AND bucket=?2 AND window=?3",
            params![app, bucket, window],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if count >= limit {
        return Err(Error::limit(message, "live_rate"));
    }
    conn.execute(
        "INSERT INTO live_rates(app,bucket,window,count) VALUES(?1,?2,?3,1)
         ON CONFLICT(app,bucket,window) DO UPDATE SET count=count+1",
        params![app, bucket, window],
    )?;
    Ok(())
}

fn record_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let fields: String = r.get(4)?;
    let ai: String = r.get(5)?;
    let done: String = r.get(6)?;
    let mut record = json!({
        "id": r.get::<_, String>(0)?,
        "at": r.get::<_, i64>(1)?,
        "updated": r.get::<_, i64>(2)?,
        "v": r.get::<_, i64>(3)?,
        "fields": serde_json::from_str::<Value>(&fields).unwrap_or_else(|_| json!({})),
        "ai": serde_json::from_str::<Value>(&ai).unwrap_or_else(|_| json!({})),
    });
    with_done(&mut record, &done);
    Ok(record)
}

/// Action results ride on the record only once an action ran.
fn with_done(record: &mut Value, done: &str) {
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(done)
        && !map.is_empty()
    {
        record["done"] = Value::Object(map);
    }
}

fn all_records(conn: &Connection, app: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT id,at,updated,v,fields,ai,done FROM live_records WHERE app=?1 ORDER BY seq ASC",
    )?;
    let rows = stmt
        .query_map([app], record_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn get_record(conn: &Connection, app: &str, id: &str) -> Outcome<Option<(i64, Value)>> {
    Ok(conn
        .query_row(
            "SELECT seq,id,at,updated,v,fields,ai,done FROM live_records WHERE app=?1 AND id=?2",
            params![app, id],
            |r| Ok((r.get::<_, i64>(0)?, record_from_row_offset(r)?)),
        )
        .optional()?)
}

fn record_from_row_offset(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let fields: String = r.get(5)?;
    let ai: String = r.get(6)?;
    let done: String = r.get(7)?;
    let mut record = json!({
        "id": r.get::<_, String>(1)?,
        "at": r.get::<_, i64>(2)?,
        "updated": r.get::<_, i64>(3)?,
        "v": r.get::<_, i64>(4)?,
        "fields": serde_json::from_str::<Value>(&fields).unwrap_or_else(|_| json!({})),
        "ai": serde_json::from_str::<Value>(&ai).unwrap_or_else(|_| json!({})),
    });
    with_done(&mut record, &done);
    Ok(record)
}

// ---- helpers for feeds and actions (src/hands.rs) ----

pub(crate) fn active_app_id(conn: &Connection, id: &str, now: i64) -> Outcome<String> {
    active_app_by_id(conn, id, now)
}

pub(crate) fn app_steps(conn: &Connection, app: &str) -> Outcome<Vec<Step>> {
    Ok(live_row(conn, app, false)?.steps)
}

pub(crate) fn records_of(conn: &Connection, app: &str) -> Outcome<Vec<Value>> {
    all_records(conn, app)
}

/// Fields, ai and the whole record.
pub(crate) fn record_parts(conn: &Connection, app: &str, id: &str) -> Outcome<Option<(Value, Value, Value)>> {
    Ok(get_record(conn, app, id)?.map(|(_, r)| (r["fields"].clone(), r["ai"].clone(), r)))
}

/// Replace a feed record's fields when the outside data changed.
pub(crate) fn replace_fields(conn: &Connection, app: &str, id: &str, fields: &Value, now: i64) -> Outcome<()> {
    let checked = Value::Object(steps::validate_fields(fields)?);
    let (seq, record) = get_record(conn, app, id)?.ok_or_else(Error::not_found)?;
    let delta = steps::fields_bytes(&checked) as i64 - steps::fields_bytes(&record["fields"]) as i64;
    let v = record["v"].as_i64().unwrap_or(1) + 1;
    conn.execute(
        "UPDATE live_records SET fields=?1, updated=?2, v=?3 WHERE app=?4 AND id=?5",
        params![checked.to_string(), now, v, app, id],
    )?;
    conn.execute("UPDATE live_apps SET bytes=bytes+?1 WHERE app=?2", params![delta, app])?;
    bump_page(conn, app, seq, now)
}

/// Add a record from a feed, inside the same limits as a page's add.
pub(crate) fn insert_record(conn: &Connection, app: &str, fields: &Value, now: i64) -> Outcome<String> {
    let checked = Value::Object(steps::validate_fields(fields)?);
    let size = steps::fields_bytes(&checked) as i64;
    let row = live_row(conn, app, true)?;
    if row.seq >= MAX_RECORDS {
        return Err(Error::limit("This app has reached its 2,000 record limit.", "live_limit"));
    }
    if row.bytes + size > MAX_APP_BYTES {
        return Err(Error::limit("This app has reached its 3 MB record limit.", "live_limit"));
    }
    let seq = row.seq + 1;
    let id = format!("r{seq}");
    conn.execute(
        "INSERT INTO live_records(app,seq,id,at,updated,v,fields,ai) VALUES(?1,?2,?3,?4,?4,1,?5,'{}')",
        params![app, seq, id, now, checked.to_string()],
    )?;
    conn.execute("UPDATE live_apps SET seq=?1, bytes=bytes+?2 WHERE app=?3", params![seq, size, app])?;
    bump_page(conn, app, seq, now)?;
    Ok(id)
}

/// Keep an action's result on the record: running, done with its link, or failed.
pub(crate) fn set_done(conn: &Connection, app: &str, id: &str, action: &str, entry: Value, now: i64) -> Outcome<()> {
    let (seq, record) = get_record(conn, app, id)?.ok_or_else(Error::not_found)?;
    let mut done = record["done"].as_object().cloned().unwrap_or_default();
    done.insert(action.to_string(), entry);
    conn.execute(
        "UPDATE live_records SET done=?1 WHERE app=?2 AND id=?3",
        params![Value::Object(done).to_string(), app, id],
    )?;
    bump_page(conn, app, seq, now)
}

/// Run a record step for an app from the server (feeds, webhooks, auto).
pub(crate) async fn run_step_for_app(db: &Database, app: &str, step: &str, id: &str) -> Outcome<Json<Value>> {
    run_step_inner(db.clone(), Target::App(app.to_string()), StepBody { step: step.to_string(), id: Some(id.to_string()) }).await
}

fn bump_page(conn: &Connection, app: &str, seq: i64, now: i64) -> Outcome<()> {
    let page = (seq - 1) / PAGE_SIZE;
    conn.execute(
        "INSERT INTO live_pages(app,page,rev) VALUES(?1,?2,1)
         ON CONFLICT(app,page) DO UPDATE SET rev=rev+1",
        params![app, page],
    )?;
    conn.execute("UPDATE live_apps SET rev=rev+1 WHERE app=?1", [app])?;
    let _ = now;
    Ok(())
}

#[derive(Deserialize)]
struct KnownQuery {
    #[serde(default)]
    known: Option<String>,
}

fn parse_known(raw: Option<&str>) -> HashMap<i64, i64> {
    let mut map = HashMap::new();
    let Some(raw) = raw else {
        return map;
    };
    for part in raw.split(',') {
        if let Some((page, rev)) = part.split_once(':')
            && let (Ok(page), Ok(rev)) = (page.trim().parse::<i64>(), rev.trim().parse::<i64>())
            && page >= 0
        {
            map.insert(page, rev);
        }
    }
    map
}

async fn poll(
    State(db): State<Database>,
    h: HeaderMap,
    Path(token): Path<String>,
    Query(query): Query<KnownQuery>,
) -> Outcome<Json<Value>> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let raw_known = query.known.clone().unwrap_or_default();
    let access = crate::apps::share_open(&db, &h, &token).await?;
    let bearer = access.bearer().await?;
    if let Some(reply) = crate::cloud::proxy_as(
        &db,
        &token,
        &format!("/records?known={raw_known}"),
        None,
        bearer.as_deref(),
    )
    .await?
    {
        return Ok(Json(reply));
    }
    let known = parse_known(query.known.as_deref());
    let db_for_hook = db.clone();
    let reply = db
        .transact(move |conn, now| {
            let app = active_app(conn, &token, now)?;
            let row = live_row(conn, &app, false)?;
            let feeds: bool = conn
                .query_row("SELECT 1 FROM hand_tools WHERE app=?1", [&app], |_| Ok(true))
                .optional()?
                .unwrap_or(false);
            if feeds {
                crate::hands::poll_hook(&db_for_hook, &app);
            }
            // Connection statuses are labels only, so every app gets them: an app
            // whose named actions call a connected HTTP API needs them too.
            let connections = Some(crate::hands::page_connections(conn, &app)?);
            let count = row.seq;
            let total_pages = (count + PAGE_SIZE - 1) / PAGE_SIZE;
            let mut pages = Map::new();
            let mut more = false;
            let mut returned = 0usize;
            for page in 0..total_pages {
                let rev: i64 = conn
                    .query_row(
                        "SELECT rev FROM live_pages WHERE app=?1 AND page=?2",
                        params![app, page],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(0);
                if known.get(&page) == Some(&rev) {
                    continue;
                }
                if returned >= MAX_PAGES_PER_REPLY {
                    more = true;
                    break;
                }
                let mut stmt = conn.prepare(
                    "SELECT id,at,updated,v,fields,ai,done FROM live_records WHERE app=?1 AND seq>?2 AND seq<=?3 ORDER BY seq ASC",
                )?;
                let records = stmt
                    .query_map(params![app, page * PAGE_SIZE, (page + 1) * PAGE_SIZE], record_from_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                pages.insert(page.to_string(), json!({"rev": rev, "records": records}));
                returned += 1;
            }
            let steps: Vec<Value> = row.steps.iter().map(Step::summary).collect();
            let mut reply = json!({
                "rev": row.rev,
                "count": count,
                "limit": MAX_RECORDS,
                "more": more,
                "pages": Value::Object(pages),
                "steps": steps,
                "ai": {"used": row.used, "limit": row.ai_limit},
                "reports": row.reports,
            });
            if let Some(connections) = connections {
                reply["connections"] = connections;
            }
            Ok(Json(reply))
        })
        .await?;
    Ok(reply)
}

fn fields_body(body: &Value) -> Outcome<Value> {
    let object = body
        .as_object()
        .filter(|o| o.len() == 1 && o.contains_key("fields"))
        .ok_or_else(|| Error::bad("Invalid request."))?;
    Ok(object["fields"].clone())
}

async fn add(
    State(db): State<Database>,
    h: HeaderMap,
    Path(token): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let fields_value = fields_body(&body)?;
    let fields = steps::validate_fields(&fields_value)?;
    let size = steps::fields_bytes(&fields_value);
    let access = crate::apps::share_open(&db, &h, &token).await?;
    let bearer = access.bearer().await?;
    if let Some(reply) = crate::cloud::proxy_as(
        &db,
        &token,
        "/records",
        Some(json!({"fields": fields_value})),
        bearer.as_deref(),
    )
    .await?
    {
        return Ok(Json(reply));
    }
    let reply = db
        .transact(move |conn, now| {
            let app = active_app(conn, &token, now)?;
            rate(conn, &app, "records", RECORD_RATE, now, "Too many record changes. Wait a few seconds and try again.")?;
            let row = live_row(conn, &app, true)?;
            if row.seq >= MAX_RECORDS {
                return Err(Error::limit("This app has reached its 2,000 record limit.", "live_limit"));
            }
            if row.bytes + size as i64 > MAX_APP_BYTES {
                return Err(Error::limit("This app has reached its 3 MB record limit.", "live_limit"));
            }
            let seq = row.seq + 1;
            let id = format!("r{seq}");
            let text = serde_json::to_string(&Value::Object(fields))?;
            conn.execute(
                "INSERT INTO live_records(app,seq,id,at,updated,v,fields,ai) VALUES(?1,?2,?3,?4,?4,1,?5,'{}')",
                params![app, seq, id, now, text],
            )?;
            conn.execute(
                "UPDATE live_apps SET seq=?1, bytes=bytes+?2 WHERE app=?3",
                params![seq, size as i64, app],
            )?;
            bump_page(conn, &app, seq, now)?;
            let (_, record) = get_record(conn, &app, &id)?.ok_or_else(Error::internal)?;
            Ok(Json(json!({"record": record})))
        })
        .await?;
    Ok(reply)
}

async fn update(
    State(db): State<Database>,
    h: HeaderMap,
    Path((token, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let fields_value = fields_body(&body)?;
    let patch = fields_value
        .as_object()
        .ok_or_else(|| Error::bad("Fields must be a JSON object."))?
        .clone();
    if id.len() < 2 || !id.starts_with('r') || !id[1..].bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::not_found());
    }
    let access = crate::apps::share_open(&db, &h, &token).await?;
    let bearer = access.bearer().await?;
    if let Some(reply) = crate::cloud::proxy_as(
        &db,
        &token,
        &format!("/records/{id}"),
        Some(json!({"fields": fields_value})),
        bearer.as_deref(),
    )
    .await?
    {
        return Ok(Json(reply));
    }
    let reply = db
        .transact(move |conn, now| {
            let app = active_app(conn, &token, now)?;
            rate(conn, &app, "records", RECORD_RATE, now, "Too many record changes. Wait a few seconds and try again.")?;
            let row = live_row(conn, &app, true)?;
            let (seq, record) = get_record(conn, &app, &id)?.ok_or_else(Error::not_found)?;
            let old_fields = record["fields"].as_object().cloned().unwrap_or_default();
            let old_size = steps::fields_bytes(&record["fields"]);
            let mut merged = old_fields.clone();
            for (key, value) in &patch {
                merged.insert(key.clone(), value.clone());
            }
            let merged_value = Value::Object(merged);
            let checked = steps::validate_fields(&merged_value)?;
            let new_value = Value::Object(checked);
            let new_size = steps::fields_bytes(&new_value);
            let delta = new_size as i64 - old_size as i64;
            if row.bytes + delta > MAX_APP_BYTES {
                return Err(Error::limit("This app has reached its 3 MB record limit.", "live_limit"));
            }
            let v = record["v"].as_i64().unwrap_or(1) + 1;
            conn.execute(
                "UPDATE live_records SET fields=?1, updated=?2, v=?3 WHERE app=?4 AND id=?5",
                params![new_value.to_string(), now, v, app, id],
            )?;
            conn.execute("UPDATE live_apps SET bytes=bytes+?1 WHERE app=?2", params![delta, app])?;
            bump_page(conn, &app, seq, now)?;
            let (_, record) = get_record(conn, &app, &id)?.ok_or_else(Error::internal)?;
            Ok(Json(json!({"record": record})))
        })
        .await?;
    Ok(reply)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepBody {
    step: String,
    #[serde(default)]
    id: Option<String>,
}

struct Claimed {
    app: String,
    step: Step,
    input: Value,
    for_v: Value,
    count: usize,
    mark: String,
    tools: Option<(crate::hands::Ctx, Value, Value)>,
}

enum Target {
    /// A share link, with the caller's headers: only the app's owner may run
    /// a step that reads the company's own systems from here.
    Token(String, HeaderMap),
    App(String),
}

async fn run_step(
    State(db): State<Database>,
    Path(token): Path<String>,
    h: HeaderMap,
    Json(body): Json<StepBody>,
) -> Outcome<Json<Value>> {
    // Workspace-shared apps refuse anonymous share-link calls here too.
    crate::apps::share_open(&db, &h, &token).await?;
    run_step_inner(db, Target::Token(token, h), body).await
}

pub const GUEST_CONNECTOR_STEP: &str =
    "This step reads the app owner's own database or API, so only the owner can run it.";

async fn run_step_inner(db: Database, target: Target, body: StepBody) -> Outcome<Json<Value>> {
    let name = body.step.clone();
    let record_id = body.id.clone();
    let record_id_for_claim = record_id.clone();
    let mark = crate::model::token();
    let claimed = db
        .transact(move |conn, now| {
            let record_id = record_id_for_claim;
            let app = match &target {
                Target::Token(token, _) => active_app(conn, token, now)?,
                Target::App(id) => active_app_by_id(conn, id, now)?,
            };
            let row = live_row(conn, &app, false)?;
            let step = row
                .steps
                .iter()
                .find(|s| s.name == name)
                .cloned()
                .ok_or_else(|| Error::bad("This step is not in the app."))?;
            // A guest cannot choose what the owner's database or API is asked:
            // a step with a connector read runs only for the owner, a feed or
            // an automatic run on the server. Refused before any AI budget.
            if let Target::Token(_, h) = &target
                && step.uses.iter().any(|u| crate::tools::connector_read(&u.tool))
                && !crate::hands::is_owner(conn, &app, h)?
            {
                return Err(Error::forbidden(GUEST_CONNECTOR_STEP));
            }
            rate(conn, &app, "steps", STEP_RATE, now, "Too many AI step calls. Wait a few seconds and try again.")?;
            if row.used >= row.ai_limit {
                return Err(Error::limit("This app has reached its AI step limit.", "live_ai_limit"));
            }
            if step.kind == "record" {
                let id = record_id
                    .clone()
                    .ok_or_else(|| Error::bad("Choose a record for this step."))?;
                let (_, record) = get_record(conn, &app, &id)?.ok_or_else(Error::not_found)?;
                let _ = steps::host_key()?;
                conn.execute("DELETE FROM live_claims WHERE app=?1 AND until<=?2", params![app, now])?;
                let busy: Option<i64> = conn
                    .query_row(
                        "SELECT until FROM live_claims WHERE app=?1 AND step=?2 AND record=?3",
                        params![app, name, id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if busy.is_some() {
                    return Err(Error::conflict("This step is already running on this record."));
                }
                conn.execute(
                    "INSERT INTO live_claims(app,step,record,until,mark) VALUES(?1,?2,?3,?4,?5)",
                    params![app, name, id, now + CLAIM_MS, mark],
                )?;
                let for_v = record["v"].clone();
                let mut ai = record["ai"].as_object().cloned().unwrap_or_default();
                ai.insert(name.clone(), json!({"status": "running", "forV": for_v}));
                conn.execute(
                    "UPDATE live_records SET ai=?1 WHERE app=?2 AND id=?3",
                    params![Value::Object(ai).to_string(), app, id],
                )?;
                conn.execute("UPDATE live_apps SET used=used+1 WHERE app=?1", [&app])?;
                let input = steps::record_input(&step, &record["fields"], &record["ai"]);
                let tools = crate::hands::ctx_for_app(conn, &app, &step)?
                    .map(|ctx| (ctx, record["fields"].clone(), record["ai"].clone()));
                Ok(Claimed {
                    app,
                    step,
                    input,
                    for_v,
                    count: 1,
                    mark,
                    tools,
                })
            } else {
                let _ = steps::host_key()?;
                let records = all_records(conn, &app)?;
                let pairs: Vec<(Value, Value)> = records
                    .iter()
                    .map(|r| (r["fields"].clone(), r["ai"].clone()))
                    .collect();
                let (input, count, _truncated) = steps::all_input(&step, &pairs);
                conn.execute("UPDATE live_apps SET used=used+1 WHERE app=?1", [&app])?;
                Ok(Claimed {
                    app,
                    step,
                    input,
                    for_v: Value::Null,
                    count,
                    mark,
                    tools: None,
                })
            }
        })
        .await?;
    let key = steps::host_key()?;
    let all = claimed.step.kind == "all";
    // Read tools run here, on the server, just before the model call.
    let mut head: Option<String> = None;
    let outcome = match &claimed.tools {
        Some((ctx, fields, ai)) => match crate::hands::gather(ctx, &claimed.step, fields, ai).await {
            Ok((data, h)) => {
                head = h;
                steps::run_model_tools(&claimed.step, &claimed.input, &data, &key).await
            }
            Err(message) => Err(StepError::Model { message, model: String::new(), tokens: 0, ms: 0, cost: None }),
        },
        None => steps::run_model(&claimed.step, &claimed.input, all, &key).await,
    };
    let app = claimed.app.clone();
    let step_name = claimed.step.name.clone();
    let record_id = record_id.clone();
    let for_v = claimed.for_v.clone();
    let count = claimed.count;
    let claim_mark = claimed.mark.clone();
    match claimed.step.kind.as_str() {
        "record" => {
            let id = record_id.ok_or_else(Error::internal)?;
            let (entry, failed) = match &outcome {
                Ok(result) => {
                    let mut entry = json!({
                        "status": "done",
                        "output": result.output,
                        "model": result.model,
                        "tokens": result.tokens,
                        "ms": result.ms,
                        "forV": for_v,
                    });
                    // The commit this review read; an action posts only for it.
                    if let Some(head) = &head {
                        entry["head"] = json!(head);
                    }
                    (entry, false)
                }
                Err(StepError::Invalid { model, tokens, ms, .. }) => (
                    json!({
                        "status": "failed",
                        "error": steps::INVALID_REPLY,
                        "model": model,
                        "tokens": tokens,
                        "ms": ms,
                        "forV": for_v,
                    }),
                    true,
                ),
                Err(StepError::Model { message, model, tokens, ms, .. }) => (
                    json!({
                        "status": "failed",
                        "error": message,
                        "model": model,
                        "tokens": tokens,
                        "ms": ms,
                        "forV": for_v,
                    }),
                    true,
                ),
            };
            let (tokens, cost) = match &outcome {
                Ok(r) => (r.tokens, r.cost.unwrap_or(0.0)),
                Err(StepError::Invalid { tokens, cost, .. }) => (*tokens, cost.unwrap_or(0.0)),
                Err(StepError::Model { tokens, cost, .. }) => (*tokens, cost.unwrap_or(0.0)),
            };
            let reply = db
                .transact(move |conn, now| {
                    let _ = active_app_by_id(conn, &app, now)?;
                    let current_mark: Option<String> = conn
                        .query_row(
                            "SELECT mark FROM live_claims WHERE app=?1 AND step=?2 AND record=?3",
                            params![app, step_name, id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    if current_mark.as_deref() != Some(claim_mark.as_str()) {
                        return Err(Error::conflict("This step is no longer running."));
                    }
                    let (seq, record) = get_record(conn, &app, &id)?.ok_or_else(Error::gone)?;
                    let mut ai = record["ai"].as_object().cloned().unwrap_or_default();
                    ai.insert(step_name.clone(), entry);
                    conn.execute(
                        "UPDATE live_records SET ai=?1 WHERE app=?2 AND id=?3",
                        params![Value::Object(ai).to_string(), app, id],
                    )?;
                    conn.execute(
                        "DELETE FROM live_claims WHERE app=?1 AND step=?2 AND record=?3 AND mark=?4",
                        params![app, step_name, id, claim_mark],
                    )?;
                    conn.execute(
                        "UPDATE live_apps SET calls=calls+1, tokens=tokens+?1, cost=cost+?2, failed=failed+?3, used=MAX(0,used-?3) WHERE app=?4",
                        params![tokens as i64, cost, if failed { 1 } else { 0 }, app],
                    )?;
                    bump_page(conn, &app, seq, now)?;
                    let (_, record) = get_record(conn, &app, &id)?.ok_or_else(Error::internal)?;
                    Ok(Json(json!({"record": record})))
                })
                .await?;
            Ok(reply)
        }
        _ => {
            let (report, failed, error_message, tokens, cost) = match &outcome {
                Ok(result) => (
                    Some(json!({
                        "output": result.output,
                        "at": crate::model::now(),
                        "count": count,
                    })),
                    false,
                    String::new(),
                    result.tokens,
                    result.cost.unwrap_or(0.0),
                ),
                Err(StepError::Invalid { tokens, cost, .. }) => (
                    None,
                    true,
                    steps::INVALID_REPLY.to_string(),
                    *tokens,
                    cost.unwrap_or(0.0),
                ),
                Err(StepError::Model { message, tokens, cost, .. }) => (
                    None,
                    true,
                    message.clone(),
                    *tokens,
                    cost.unwrap_or(0.0),
                ),
            };
            let report_clone = report.clone();
            let app2 = app.clone();
            let step2 = step_name.clone();
            db.transact(move |conn, now| {
                let _ = active_app_by_id(conn, &app2, now)?;
                let row = live_row(conn, &app2, true)?;
                let mut reports = row.reports.as_object().cloned().unwrap_or_default();
                if let Some(report) = &report_clone {
                    reports.insert(step2.clone(), report.clone());
                }
                conn.execute(
                    "UPDATE live_apps SET calls=calls+1, tokens=tokens+?1, cost=cost+?2, failed=failed+?3, used=MAX(0,used-?3), reports=?4, rev=rev+1 WHERE app=?5",
                    params![tokens as i64, cost, if failed { 1 } else { 0 }, Value::Object(reports).to_string(), app2],
                )?;
                Ok(())
            })
            .await?;
            match report {
                Some(report) => Ok(Json(json!({"report": report}))),
                None => Err(if error_message == steps::INVALID_REPLY {
                    Error::bad(steps::INVALID_REPLY)
                } else if error_message == crate::engine::BUSY {
                    Error::bad(crate::engine::BUSY)
                } else {
                    Error::bad("Nexus could not run this step. Try again in a moment.")
                }),
            }
        }
    }
}

fn active_app_by_id(conn: &Connection, id: &str, now: i64) -> Outcome<String> {
    conn.query_row(
        "SELECT id FROM custom_apps WHERE id=?1 AND closed IS NULL AND deadline>?2",
        params![id, now],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .ok_or_else(Error::gone)
}

async fn owner_records(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::cloud::sync(&db, user, &id, false).await?;
    let ident = id.clone();
    db.transact(move |conn, _| {
        let exists = conn
            .query_row(
                "SELECT 1 FROM custom_apps WHERE owner=?1 AND id=?2",
                params![user, ident],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !exists {
            return Err(Error::missing());
        }
        let row = live_row(conn, &ident, false)?;
        let records = all_records(conn, &ident)?;
        Ok(Json(json!({
            "records": records,
            "steps": steps::steps_to_value(&row.steps),
            "ai": {
                "calls": row.calls,
                "tokens": row.tokens,
                "cost": row.cost,
                "failed": row.failed,
                "used": row.used,
                "limit": row.ai_limit,
            },
            "reports": row.reports,
            "count": records.len(),
            "limit": MAX_RECORDS,
        })))
    })
    .await
}

async fn preview(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let object = body
        .as_object()
        .ok_or_else(|| Error::bad("Send the steps, the step name and sample fields or records."))?;
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "steps" | "step" | "fields" | "records"))
    {
        return Err(Error::bad("Unknown field in preview request."));
    }
    let steps = steps::parse_optional(object.get("steps"))?;
    let name = object
        .get("step")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::bad("Choose a step to preview."))?;
    let step = steps
        .iter()
        .find(|s| s.name == name)
        .cloned()
        .ok_or_else(|| Error::bad("This step is not in the app."))?;
    let mut sample = json!({});
    let (input, all) = if step.kind == "record" {
        let fields = object
            .get("fields")
            .ok_or_else(|| Error::bad("Send sample fields for this step."))?;
        let checked = Value::Object(steps::validate_fields(fields)?);
        sample = checked.clone();
        (steps::record_input(&step, &checked, &json!({})), false)
    } else {
        let records = object
            .get("records")
            .and_then(Value::as_array)
            .ok_or_else(|| Error::bad("Send sample records for this step."))?;
        if records.len() > 50 {
            return Err(Error::bad("Send at most 50 sample records for a preview."));
        }
        let mut pairs = Vec::new();
        for record in records {
            let checked = Value::Object(steps::validate_fields(record)?);
            pairs.push((checked, json!({})));
        }
        let (input, _, _) = steps::all_input(&step, &pairs);
        (input, true)
    };
    // A draft's read tools use the draft's binding: real data before launch.
    let mut head: Option<String> = None;
    let tool_data = if step.uses.is_empty() {
        None
    } else {
        let s2 = step.clone();
        let ctx = db.transact(move |conn, _| crate::hands::ctx_for_draft(conn, user, &s2)).await?;
        let (data, h) = crate::hands::gather(&ctx, &step, &sample, &json!({})).await.map_err(Error::bad_text)?;
        head = h;
        Some(data)
    };
    let key = crate::engine::reserve()?;
    let run = match &tool_data {
        Some(data) => steps::run_model_tools(&step, &input, data, &key).await,
        None => steps::run_model(&step, &input, all, &key).await,
    };
    let result = match run {
        Ok(result) => result,
        Err(StepError::Invalid { .. }) => return Err(Error::bad(steps::INVALID_REPLY)),
        Err(StepError::Model { message, .. }) => {
            if message == crate::engine::BUSY {
                crate::engine::refund();
                return Err(Error::bad(crate::engine::BUSY));
            }
            crate::engine::refund();
            return Err(Error::bad("Nexus could not run this step. Try again in a moment."));
        }
    };
    let mut usage = json!({"total_tokens": result.tokens});
    if let Some(cost) = result.cost {
        usage["cost"] = json!(cost);
    }
    let reply = json!({"model": result.model, "usage": usage});
    let receipt = crate::receipts::make("nexus", "nexus", "step", "auto", &reply, result.ms);
    crate::receipts::record(&db, user, &receipt).await?;
    let mut out = json!({"output": result.output, "receipt": receipt});
    if let Some(head) = head {
        out["head"] = json!(head);
    }
    Ok(Json(out))
}
