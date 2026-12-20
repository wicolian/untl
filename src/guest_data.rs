//! Prospect-owned data. An app owner may let signed-in outside people connect
//! their own source (CSV upload, Google Sheet link, read-only Postgres/MySQL
//! connection string, HubSpot private token) into one table of the app. Rows
//! land under the app's row rule with the person's own email in the rule
//! field, so only they and the app owner see them. A credential is encrypted
//! with the connection key, used only for that person's refresh, never sent
//! back to a page, and deleted when they disconnect or the app ends.
//! Design: docs/bring-your-data.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
    tables::{ColType, Column, Schema, Table},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::time::Duration;

/// The most rows one connection brings; the app's own row cap is 2,000.
pub const MAX_ROWS: usize = 2000;
const MAX_COLUMNS: usize = 40;
const MAX_CSV_BYTES: usize = 1_000_000;
const MAX_URL: usize = 2000;
const MAX_TOKEN: usize = 500;
const MAX_LABEL: usize = 80;
const MAX_CONNECTIONS: i64 = 8;
const MAX_HTTP_BYTES: usize = 1_000_000;
const MAX_HUBSPOT_BYTES: usize = 2_000_000;
const HTTP_TIMEOUT_SECS: u64 = 10;
pub const SOURCES: [&str; 6] = ["csv", "json", "sheets", "postgres", "mysql", "hubspot"];

pub fn source_title(source: &str) -> &'static str {
    match source {
        "csv" => "CSV",
        "json" => "JSON",
        "sheets" => "Google Sheets",
        "postgres" => "Postgres",
        "mysql" => "MySQL",
        "hubspot" => "HubSpot",
        _ => "a source",
    }
}

fn bad(message: impl Into<String>) -> Error {
    Error::bad_text(message.into())
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS guest_data_config(
            app TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            table_name TEXT NOT NULL, field TEXT NOT NULL, sources TEXT NOT NULL,
            updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS guest_connections(
            id TEXT PRIMARY KEY, app TEXT NOT NULL, owner INTEGER NOT NULL,
            email TEXT NOT NULL, source TEXT NOT NULL, sealed TEXT NOT NULL DEFAULT '',
            label TEXT NOT NULL DEFAULT '', rows INTEGER NOT NULL DEFAULT 0,
            created INTEGER NOT NULL, updated INTEGER NOT NULL,
            UNIQUE(app, email, source));
        CREATE INDEX IF NOT EXISTS guest_connections_app ON guest_connections(app, email);
        CREATE TABLE IF NOT EXISTS guest_rows(
            app TEXT NOT NULL, email TEXT NOT NULL, source TEXT NOT NULL,
            row_id TEXT NOT NULL, PRIMARY KEY(app, email, source, row_id));
        CREATE TABLE IF NOT EXISTS guest_events(
            id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, owner INTEGER NOT NULL,
            at INTEGER NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL,
            source TEXT NOT NULL, rows INTEGER NOT NULL, text TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS guest_events_app ON guest_events(app, at);",
    )?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Config {
    table: String,
    field: String,
    sources: Vec<String>,
}

fn load_config(conn: &Connection, app: &str) -> Outcome<Option<Config>> {
    let row: Option<(String, String, String)> = conn
        .query_row(
            "SELECT table_name,field,sources FROM guest_data_config WHERE app=?1",
            [app],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(row.map(|(table, field, sources)| Config {
        table,
        field,
        sources: serde_json::from_str::<Vec<String>>(&sources).unwrap_or_default(),
    }))
}

/// The row rule of an app that takes prospect data must stay each person by
/// their email on the configured field, so no prospect can see another's rows.
pub fn rule_ok(conn: &Connection, app: &str, parsed: &Option<crate::rows::Rule>) -> Outcome<bool> {
    let Some(cfg) = load_config(conn, app)? else {
        return Ok(true);
    };
    Ok(matches!(
        parsed,
        Some(crate::rows::Rule::Match {
            field,
            by: crate::rows::By::Email,
            ..
        }) if field == &cfg.field
    ))
}

/// Delete stored credentials and row maps of every app that has ended.
pub fn purge_ended(conn: &Connection, now: i64) -> Outcome<()> {
    conn.execute(
        "DELETE FROM guest_connections WHERE app IN (
            SELECT id FROM custom_apps WHERE closed IS NOT NULL OR deadline<=?1)",
        [now],
    )?;
    conn.execute(
        "DELETE FROM guest_rows WHERE app IN (
            SELECT id FROM custom_apps WHERE closed IS NOT NULL OR deadline<=?1)",
        [now],
    )?;
    Ok(())
}

fn live_schema(conn: &Connection, app: &str, now: i64) -> Outcome<Schema> {
    let snapshot: Option<String> = conn
        .query_row(
            "SELECT snapshot FROM custom_apps
             WHERE id=?1 AND closed IS NULL AND deadline>?2 AND access IS NOT NULL",
            params![app, now],
            |r| r.get(0),
        )
        .optional()?;
    let snapshot = snapshot.ok_or_else(Error::gone)?;
    let value: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
    Ok(crate::tables::schema_from(&value["tables"]).unwrap_or_default())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= crate::tables::MAX_NAME
        && name.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn only_keys(body: &Value, allowed: &[&str]) -> Outcome<()> {
    let Some(map) = body.as_object() else {
        return Err(bad("Send a JSON object."));
    };
    for key in map.keys() {
        if key != "source" && !allowed.contains(&key.as_str()) {
            return Err(bad(format!("Unknown field \"{key}\".")));
        }
    }
    Ok(())
}

// --- Owner side: allow it per app ---

fn owned_schema(conn: &Connection, h: &HeaderMap, id: &str) -> Outcome<Schema> {
    let user = owner(conn, h)?;
    let snapshot: Option<String> = conn
        .query_row(
            "SELECT snapshot FROM custom_apps WHERE id=?1 AND owner=?2",
            params![id, user],
            |r| r.get(0),
        )
        .optional()?;
    let snapshot = snapshot.ok_or_else(Error::missing)?;
    let value: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
    Ok(crate::tables::schema_from(&value["tables"]).unwrap_or_default())
}

fn config_view(conn: &Connection, app: &str, schema: &Schema) -> Outcome<Value> {
    let cfg = load_config(conn, app)?;
    let tables: Vec<Value> = schema
        .tables
        .iter()
        .filter(|t| t.object.is_none())
        .map(|t| {
            json!({
                "name": t.name,
                "columns": t.columns.iter().map(|c| c.name.clone()).collect::<Vec<_>>(),
            })
        })
        .collect();
    let all_sources: Vec<Value> = SOURCES
        .iter()
        .map(|s| json!({"id": s, "label": source_title(s)}))
        .collect();
    let rule = crate::rows::rule_of(conn, app)?;
    Ok(json!({
        "enabled": cfg.is_some(),
        "table": cfg.as_ref().map(|c| c.table.clone()).unwrap_or_default(),
        "field": cfg.as_ref().map(|c| c.field.clone()).unwrap_or_default(),
        "sources": cfg.as_ref().map(|c| c.sources.clone()).unwrap_or_default(),
        "tables": tables,
        "allSources": all_sources,
        "rule": crate::rows::sentence(rule.as_ref(), false),
    }))
}

async fn owner_get(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let schema = owned_schema(conn, &h, &id)?;
        Ok(Json(config_view(conn, &id, &schema)?))
    })
    .await
}

async fn owner_set(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let (view, push) = db
        .transact({
            let id = id.clone();
            move |conn, now| set_config(conn, &h, &id, &body, now)
        })
        .await?;
    if let Some(config) = push {
        push_hosted(&id, config).await?;
    }
    Ok(Json(view))
}

/// Whether the app runs on the hosted runtime (has a deployment record).
fn is_hosted(conn: &Connection, app: &str) -> Outcome<bool> {
    let found: Option<String> = conn
        .query_row("SELECT id FROM deployments WHERE id=?1", [app], |r| r.get(0))
        .optional()?;
    Ok(found.is_some())
}

/// The setting the hosted runtime keeps for an app, or null when it is off.
fn hosted_config(conn: &Connection, app: &str) -> Outcome<Value> {
    Ok(match load_config(conn, app)? {
        Some(cfg) => {
            let mut out = json!({"table": cfg.table, "field": cfg.field, "sources": cfg.sources});
            // The runtime names this address on the plain share link, and only
            // while its own record says the address is live for this app.
            if let Some(host) = site_host(conn, app, false)? {
                out["host"] = json!(host);
            }
            out
        }
        None => Value::Null,
    })
}

fn site_host(conn: &Connection, app: &str, live_only: bool) -> Outcome<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT host FROM site_domains WHERE app=?1 AND (active=1 OR ?2=0)",
            params![app, live_only],
            |r| r.get(0),
        )
        .optional()?)
}

/// For a person on the plain share link, who has no verified email: where to
/// sign in to connect their own data. Only while the owner allows it, the row
/// rule still keeps each person to their own email, and the address is live.
pub fn sign_in_at(conn: &Connection, app: &str) -> Outcome<Option<String>> {
    if load_config(conn, app)?.is_none() {
        return Ok(None);
    }
    let Some(crate::rows::Rule::Match {
        by: crate::rows::By::Email,
        ..
    }) = crate::rows::rule_of(conn, app)?
    else {
        return Ok(None);
    };
    Ok(site_host(conn, app, true)?.map(|host| format!("https://{host}")))
}

/// Send the setting to a hosted app at once, so its own address follows it.
async fn push_hosted(id: &str, config: Value) -> Outcome<()> {
    if crate::cloud::origin().is_none() {
        return Ok(());
    }
    crate::cloud::owner_call(json!({"op": "guest-data", "id": id, "config": config}))
        .await
        .map_err(|_| {
            Error::bad(
                "The setting is saved, but the hosted app did not get it yet. Save again in a moment.",
            )
        })?;
    Ok(())
}

type SetOut = (Value, Option<Value>);

fn set_config(conn: &Connection, h: &HeaderMap, id: &str, body: &Value, now: i64) -> Outcome<SetOut> {
    let id = id.to_owned();
    let out = {
        let schema = owned_schema(conn, h, &id)?;
        let user = owner(conn, h)?;
        let map = body
            .as_object()
            .ok_or_else(|| bad("Send enabled, table and sources."))?;
        for key in map.keys() {
            if !matches!(key.as_str(), "enabled" | "table" | "sources") {
                return Err(bad(format!("Unknown field \"{key}\".")));
            }
        }
        let enabled = map
            .get("enabled")
            .and_then(Value::as_bool)
            .ok_or_else(|| bad("Send enabled as true or false."))?;
        if !enabled {
            conn.execute("DELETE FROM guest_data_config WHERE app=?1", [&id])?;
            let push = is_hosted(conn, &id)?.then_some(Value::Null);
            return Ok((config_view(conn, &id, &schema)?, push));
        }
        let table_name = map
            .get("table")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| valid_name(t))
            .ok_or_else(|| bad("Choose the table the connected data fills."))?;
        let table = schema
            .table(table_name)
            .ok_or_else(|| bad("Choose a table this app has."))?;
        if table.object.is_some() {
            return Err(bad(
                "Choose a table that keeps its own rows, not a shared map object.",
            ));
        }
        let Some(crate::rows::Rule::Match {
            field,
            by: crate::rows::By::Email,
            ..
        }) = crate::rows::rule_of(conn, &id)?
        else {
            return Err(bad(
                "Set the row rule to each person by their email first, so each prospect sees only their rows.",
            ));
        };
        if !table
            .columns
            .iter()
            .any(|c| c.name == field && c.kind == ColType::Text)
        {
            return Err(bad(format!(
                "Table \"{table_name}\" needs a text field \"{field}\" for the row rule."
            )));
        }
        let list = map
            .get("sources")
            .and_then(Value::as_array)
            .ok_or_else(|| bad("Choose at least one source."))?;
        let mut sources: Vec<String> = Vec::new();
        for item in list {
            let source = item
                .as_str()
                .filter(|s| SOURCES.contains(s))
                .ok_or_else(|| bad("Choose CSV, JSON, Google Sheets, Postgres, MySQL or HubSpot."))?;
            if !sources.iter().any(|s| s == source) {
                sources.push(source.to_owned());
            }
        }
        if sources.is_empty() {
            return Err(bad("Choose at least one source."));
        }
        conn.execute(
            "INSERT INTO guest_data_config(app,owner,table_name,field,sources,updated)
             VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(app) DO UPDATE SET owner=?2, table_name=?3, field=?4, sources=?5, updated=?6",
            params![id, user, table_name, field, json!(sources).to_string(), now],
        )?;
        let push = if is_hosted(conn, &id)? {
            Some(hosted_config(conn, &id)?)
        } else {
            None
        };
        (config_view(conn, &id, &schema)?, push)
    };
    Ok(out)
}

/// Events for the usage feed, newest first.
pub fn events(conn: &Connection, app: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT at,kind,email,source,rows,text FROM guest_events
         WHERE app=?1 ORDER BY at DESC, id DESC LIMIT 200",
    )?;
    let rows = stmt.query_map([app], |r| {
        Ok(json!({
            "at": r.get::<_, i64>(0)?,
            "kind": r.get::<_, String>(1)?,
            "email": r.get::<_, String>(2)?,
            "source": r.get::<_, String>(3)?,
            "rows": r.get::<_, i64>(4)?,
            "text": r.get::<_, String>(5)?,
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

async fn usage(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let (mut list, hosted) = db
        .transact({
            let id = id.clone();
            move |conn, _| {
                let _ = owned_schema(conn, &h, &id)?;
                Ok((events(conn, &id)?, is_hosted(conn, &id)?))
            }
        })
        .await?;
    // A hosted app's own address records its events in the runtime.
    if hosted
        && crate::cloud::origin().is_some()
        && let Ok(reply) = crate::cloud::owner_call(json!({"op": "guest-events", "id": id})).await
    {
        list.extend(reply["events"].as_array().cloned().unwrap_or_default());
        list.sort_by_key(|e| std::cmp::Reverse(e["at"].as_i64().unwrap_or(0)));
        list.truncate(200);
    }
    Ok(Json(json!({"events": list})))
}

// --- What an end user sends ---

#[derive(Clone, Debug, PartialEq)]
enum Spec {
    Csv { csv: String, name: String },
    Json { url: String },
    Sheets { url: String },
    Postgres { url: String, table: Option<String> },
    Mysql { url: String, table: Option<String> },
    Hubspot { token: String },
}

impl Spec {
    fn credential(&self) -> Option<Value> {
        match self {
            Self::Csv { .. } => None,
            Self::Json { url } | Self::Sheets { url } => Some(json!({"url": url})),
            Self::Postgres { url, table } | Self::Mysql { url, table } => {
                Some(json!({"url": url, "table": table}))
            }
            Self::Hubspot { token } => Some(json!({"token": token})),
        }
    }
}

fn optional_table(body: &Value) -> Outcome<Option<String>> {
    match body.get("table") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let text = raw.trim();
            if text.is_empty() {
                return Ok(None);
            }
            let parts: Vec<&str> = text.split('.').collect();
            let ok = (1..=2).contains(&parts.len())
                && parts.iter().all(|p| {
                    !p.is_empty()
                        && p.len() <= 63
                        && p.bytes()
                            .next()
                            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                        && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                });
            if !ok {
                return Err(bad(
                    "Table names use letters, digits and _ only, such as public.accounts.",
                ));
            }
            Ok(Some(parts.join(".")))
        }
        Some(_) => Err(bad("Table must be text.")),
    }
}

fn parse_source(source: &str, body: &Value) -> Outcome<Spec> {
    match source {
        "csv" => {
            only_keys(body, &["csv", "name"])?;
            let csv = body
                .get("csv")
                .and_then(Value::as_str)
                .ok_or_else(|| bad("Upload a CSV file or paste its rows."))?;
            if csv.trim().is_empty() {
                return Err(bad("The CSV is empty."));
            }
            if csv.len() > MAX_CSV_BYTES {
                return Err(bad("Keep the CSV under 1 MB."));
            }
            let name: String = body
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .filter(|c| !c.is_control())
                .take(MAX_LABEL)
                .collect();
            Ok(Spec::Csv {
                csv: csv.to_owned(),
                name: name.trim().to_owned(),
            })
        }
        "json" => {
            only_keys(body, &["url"])?;
            let invalid = || bad("Enter a public HTTPS address without a username, password or custom port.");
            let raw = body["url"].as_str().filter(|s| s.len() <= MAX_URL).ok_or_else(invalid)?;
            let url = reqwest::Url::parse(raw.trim()).map_err(|_| invalid())?;
            if url.scheme() != "https" || url.host_str().is_none() || url.port().is_some()
                || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
            {
                return Err(invalid());
            }
            Ok(Spec::Json { url: url.to_string() })
        }
        "sheets" => {
            only_keys(body, &["url"])?;
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 1000)
                .ok_or_else(|| bad("Paste a link to a Google Sheet."))?;
            parse_sheet_link(url)?;
            Ok(Spec::Sheets {
                url: url.to_owned(),
            })
        }
        "postgres" => {
            only_keys(body, &["url", "table"])?;
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= MAX_URL)
                .ok_or_else(|| {
                    bad("Enter a Postgres connection string such as postgres://user:password@host:5432/database.")
                })?;
            let cfg = crate::connectors::parse_pg(&json!({"url": url}))?;
            let table = optional_table(body)?;
            Ok(Spec::Postgres {
                url: cfg.url,
                table,
            })
        }
        "mysql" => {
            only_keys(body, &["url", "table"])?;
            let url = body
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= MAX_URL && !s.chars().any(char::is_control))
                .ok_or_else(|| {
                    bad("Enter a MySQL connection string such as mysql://user:password@host:3306/database.")
                })?;
            let cfg = crate::connectors::parse_my(&json!({"url": url}))?;
            let table = optional_table(body)?;
            Ok(Spec::Mysql {
                url: cfg.url,
                table,
            })
        }
        "hubspot" => {
            only_keys(body, &["token"])?;
            let token = body
                .get("token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|t| {
                    (10..=MAX_TOKEN).contains(&t.len())
                        && t.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or_else(|| bad("Paste a HubSpot private app token."))?;
            Ok(Spec::Hubspot {
                token: token.to_owned(),
            })
        }
        _ => Err(bad("Choose CSV, JSON, Google Sheets, Postgres, MySQL or HubSpot.")),
    }
}

fn parse_sheet_link(raw: &str) -> Outcome<(String, String)> {
    let text = raw.trim();
    if text.is_empty() || text.len() > 1000 {
        return Err(bad("Paste a link to a Google Sheet."));
    }
    let url = reqwest::Url::parse(text)
        .map_err(|_| bad("Paste a link to a Google Sheet at docs.google.com."))?;
    if url.scheme() != "https"
        || url.host_str() != Some("docs.google.com")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(bad("Paste a link to a Google Sheet at docs.google.com."));
    }
    let parts: Vec<&str> = url.path_segments().map(|s| s.collect()).unwrap_or_default();
    if parts.len() < 3 || parts[0] != "spreadsheets" || parts[1] != "d" {
        return Err(bad("Paste a link to a Google Sheet at docs.google.com."));
    }
    let id = parts[2];
    if id.len() < 10
        || id.len() > 200
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(bad(
            "That link does not name a Google Sheet. Copy the sheet's address and paste it here.",
        ));
    }
    let mut gid = "0".to_owned();
    let valid_gid = |v: &str| !v.is_empty() && v.len() <= 12 && v.bytes().all(|b| b.is_ascii_digit());
    for (k, v) in url.query_pairs() {
        if k == "gid" {
            if !valid_gid(&v) {
                return Err(bad("Check the sheet link's gid."));
            }
            gid = v.into_owned();
        }
    }
    if let Some(fragment) = url.fragment()
        && let Some(v) = fragment.strip_prefix("gid=")
    {
        if !valid_gid(v) {
            return Err(bad("Check the sheet link's gid."));
        }
        gid = v.to_owned();
    }
    Ok((id.to_owned(), gid))
}

fn source_label(_source: &str, spec: &Spec) -> String {
    match spec {
        Spec::Csv { name, .. } => {
            if name.is_empty() {
                "CSV upload".into()
            } else {
                name.clone()
            }
        }
        Spec::Json { .. } => "JSON endpoint".into(),
        Spec::Sheets { .. } => "Google Sheet".into(),
        Spec::Postgres { url, .. } => crate::connectors::parse_pg(&json!({"url": url}))
            .map(|c| c.label())
            .unwrap_or_else(|_| "Postgres".into()),
        Spec::Mysql { url, .. } => crate::connectors::parse_my(&json!({"url": url}))
            .map(|c| c.label())
            .unwrap_or_else(|_| "MySQL".into()),
        Spec::Hubspot { .. } => "HubSpot".into(),
    }
}

// --- Reading a source ---

async fn pinned_client(host: &str, what: &str) -> Outcome<reqwest::Client> {
    let addr = crate::connectors::checked_addr(what, host, 443, false)
        .await
        .map_err(|e| bad(e.message()))?;
    reqwest::Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(5))
        .resolve(host, addr)
        .build()
        .map_err(|_| Error::internal())
}

async fn read_capped(response: &mut reqwest::Response, cap: usize) -> Outcome<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(part) = response
        .chunk()
        .await
        .map_err(|_| bad("The source stopped while sending data. Try again in a moment."))?
    {
        if bytes.len() + part.len() > cap {
            return Err(bad(format!(
                "The source sent more than {} KB. Narrow the data and try again.",
                cap / 1000
            )));
        }
        bytes.extend_from_slice(&part);
    }
    Ok(bytes)
}

async fn fetch_text(url: &str) -> Outcome<String> {
    let client = pinned_client("docs.google.com", "Google Sheets").await?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|_| bad("Google Sheets did not answer. Try again in a moment."))?;
    match response.status().as_u16() {
        200 => {}
        301 | 302 | 303 | 307 | 308 => {
            return Err(bad(
                "The sheet is not shared. Share it with anyone who has the link, then connect again.",
            ));
        }
        401 | 403 => {
            return Err(bad(
                "Google Sheets refused access. Share the sheet with anyone who has the link, then connect again.",
            ));
        }
        404 => return Err(bad("Sheet not found. Check the link and try again.")),
        429 => return Err(Error::throttled()),
        _ => return Err(bad("Google Sheets did not answer with data. Try again in a moment.")),
    }
    let bytes = read_capped(&mut response, MAX_HTTP_BYTES).await?;
    String::from_utf8(bytes).map_err(|_| bad("The sheet is not a CSV table this server can read."))
}

fn norm_key(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    out.trim_matches('_').to_owned()
}

fn parse_csv(raw: &str) -> Outcome<Vec<Map<String, Value>>> {
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' if field.is_empty() => in_quotes = true,
                ',' => row.push(std::mem::take(&mut field)),
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut field));
                    records.push(std::mem::take(&mut row));
                }
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    records.push(std::mem::take(&mut row));
                }
                _ => field.push(c),
            }
        }
    }
    if in_quotes {
        return Err(bad("The CSV has a quote that never closes."));
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        records.push(row);
    }
    records.retain(|r| r.iter().any(|f| !f.trim().is_empty()));
    let Some(header) = records.first().cloned() else {
        return Err(bad("The CSV is empty."));
    };
    if header.len() > MAX_COLUMNS {
        return Err(bad("Keep the CSV under 40 columns."));
    }
    let mut headers: Vec<String> = Vec::new();
    for (i, name) in header.iter().enumerate() {
        let base = {
            let n = norm_key(name);
            if n.is_empty() {
                format!("column_{}", i + 1)
            } else {
                n
            }
        };
        let mut candidate = base.clone();
        let mut n = 2;
        while headers.contains(&candidate) {
            candidate = format!("{base}_{n}");
            n += 1;
        }
        headers.push(candidate);
    }
    let data = &records[1..];
    if data.len() > MAX_ROWS {
        return Err(bad(
            "A connection can bring at most 2,000 rows. Split the file or filter it.",
        ));
    }
    let mut out = Vec::with_capacity(data.len());
    for line in data {
        let mut map = Map::new();
        for (i, key) in headers.iter().enumerate() {
            let value = line.get(i).map(|s| s.trim().to_owned()).unwrap_or_default();
            map.insert(key.clone(), Value::String(value));
        }
        out.push(map);
    }
    Ok(out)
}

fn quote_ident(part: &str) -> String {
    format!("\"{part}\"")
}

fn hubspot_object(table: &Table) -> &'static str {
    let name = table
        .object
        .clone()
        .unwrap_or_else(|| table.name.clone())
        .to_ascii_lowercase();
    match name.as_str() {
        "account" | "accounts" | "company" | "companies" => "companies",
        "contact" | "contacts" | "person" | "people" => "contacts",
        "deal" | "deals" | "opportunity" | "opportunities" => "deals",
        "ticket" | "tickets" => "tickets",
        "product" | "products" => "products",
        "quote" | "quotes" => "quotes",
        "task" | "tasks" => "tasks",
        "note" | "notes" => "notes",
        "meeting" | "meetings" => "meetings",
        "call" | "calls" => "calls",
        _ => {
            if table
                .columns
                .iter()
                .any(|c| matches!(c.name.as_str(), "domain" | "industry"))
            {
                "companies"
            } else {
                "contacts"
            }
        }
    }
}

async fn fetch_hubspot(token: &str, table: &Table, field: &str) -> Outcome<Vec<Map<String, Value>>> {
    let object = hubspot_object(table);
    let client = pinned_client("api.hubapi.com", "HubSpot").await?;
    let mut props: Vec<String> = table
        .columns
        .iter()
        .filter(|c| c.name != field)
        .map(|c| c.name.clone())
        .collect();
    for extra in [
        "name",
        "domain",
        "email",
        "phone",
        "city",
        "country",
        "industry",
        "lifecyclestage",
        "dealname",
        "amount",
        "closedate",
        "hs_object_id",
        "createdate",
        "updatedate",
    ] {
        if !props.iter().any(|p| p == extra) {
            props.push(extra.to_owned());
        }
    }
    let mut rows: Vec<Map<String, Value>> = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..20 {
        let mut url = reqwest::Url::parse(&format!(
            "https://api.hubapi.com/crm/v3/objects/{object}"
        ))
        .map_err(|_| Error::internal())?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("limit", "100");
            query.append_pair("properties", &props.join(","));
            if let Some(cursor) = &after {
                query.append_pair("after", cursor);
            }
        }
        let mut response = client
            .get(url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| bad("HubSpot did not answer. Try again in a moment."))?;
        match response.status().as_u16() {
            200 => {}
            401 | 403 => {
                return Err(bad(
                    "HubSpot refused the token. Check the private app token and its read scopes.",
                ));
            }
            404 => {
                return Err(bad(
                    "HubSpot does not have that object for this token. Check the token's scopes.",
                ));
            }
            429 => return Err(Error::throttled()),
            _ => return Err(bad("HubSpot did not answer with data. Try again in a moment.")),
        }
        let bytes = read_capped(&mut response, MAX_HUBSPOT_BYTES).await?;
        let body: Value = serde_json::from_slice(&bytes)
            .map_err(|_| bad("HubSpot returned data this server could not read."))?;
        for item in body["results"].as_array().cloned().unwrap_or_default() {
            let mut row = Map::new();
            if let Some(id) = item["id"].as_str() {
                row.insert("id".into(), json!(id));
            }
            if let Some(props) = item["properties"].as_object() {
                for (key, value) in props {
                    row.insert(key.clone(), value.clone());
                }
            }
            rows.push(row);
            if rows.len() >= MAX_ROWS {
                break;
            }
        }
        if rows.len() >= MAX_ROWS {
            break;
        }
        after = body["paging"]["next"]["after"].as_str().map(str::to_owned);
        if after.is_none() {
            break;
        }
    }
    Ok(rows)
}

async fn fetch_raw(spec: &Spec, table: &Table, field: &str) -> Outcome<Vec<Map<String, Value>>> {
    match spec {
        Spec::Csv { csv, .. } => parse_csv(csv),
        Spec::Json { url } => {
            let url = reqwest::Url::parse(url).map_err(|_| bad("Check the JSON address."))?;
            let host = url.host_str().ok_or_else(|| bad("Check the JSON address."))?;
            let client = pinned_client(host.trim_matches(['[', ']']), "JSON").await?;
            let mut response = client.get(url).send().await
                .map_err(|_| bad("The JSON source did not answer. Check the address."))?;
            if response.status().as_u16() != 200 {
                return Err(bad("Use a direct JSON link that opens without signing in or redirecting."));
            }
            let bytes = read_capped(&mut response, MAX_HTTP_BYTES).await?;
            let rows: Vec<Map<String, Value>> = serde_json::from_slice(&bytes)
                .map_err(|_| bad("The JSON source must return an array of records."))?;
            if rows.iter().any(|row| row.len() > MAX_COLUMNS || row.values().any(|v| v.is_array() || v.is_object())) {
                return Err(bad("Use up to 40 fields per JSON record, without nested objects or lists."));
            }
            Ok(rows)
        }
        Spec::Sheets { url } => {
            let (id, gid) = parse_sheet_link(url)?;
            let target = format!(
                "https://docs.google.com/spreadsheets/d/{id}/export?format=csv&gid={gid}"
            );
            let text = fetch_text(&target).await?;
            parse_csv(&text)
        }
        Spec::Postgres { url, table: wanted } => {
            let cfg = crate::connectors::parse_pg(&json!({"url": url}))?;
            let sql = match wanted {
                Some(name) => {
                    let quoted = name
                        .split('.')
                        .map(quote_ident)
                        .collect::<Vec<_>>()
                        .join(".");
                    format!("SELECT * FROM {quoted}")
                }
                None => {
                    let first = crate::connectors::pg_rows_public(
                        &cfg,
                        "SELECT table_schema, table_name FROM information_schema.tables
                         WHERE table_type='BASE TABLE'
                         AND table_schema NOT IN ('pg_catalog','information_schema')
                         ORDER BY 1,2 LIMIT 1",
                        1,
                    )
                    .await
                    .map_err(|e| bad(e.message()))?;
                    let found = first
                        .first()
                        .ok_or_else(|| bad("No table was found in that database."))?;
                    let schema = found["table_schema"].as_str().unwrap_or("public");
                    let name = found["table_name"]
                        .as_str()
                        .ok_or_else(|| bad("No table was found in that database."))?;
                    format!("SELECT * FROM {}.{}", quote_ident(schema), quote_ident(name))
                }
            };
            let rows = crate::connectors::pg_rows_public(&cfg, &sql, MAX_ROWS)
                .await
                .map_err(|e| bad(e.message()))?;
            Ok(rows
                .into_iter()
                .filter_map(|v| v.as_object().cloned())
                .collect())
        }
        Spec::Mysql { url, table: wanted } => {
            let cfg = crate::connectors::parse_my(&json!({"url": url}))?;
            crate::connectors::my_rows_public(&cfg, wanted.as_deref(), MAX_ROWS, MAX_HTTP_BYTES)
                .await
                .map_err(|e| bad(e.message()))
        }
        Spec::Hubspot { token } => fetch_hubspot(token, table, field).await,
    }
}

fn convert_value(col: &Column, raw: Option<&Value>) -> Value {
    let Some(value) = raw.filter(|v| !v.is_null()) else {
        return Value::Null;
    };
    match &col.kind {
        ColType::Text => match value {
            Value::String(s) => Value::String(s.chars().take(crate::tables::MAX_TEXT_CHARS).collect()),
            Value::Number(n) => Value::String(n.to_string()),
            Value::Bool(b) => Value::String(b.to_string()),
            _ => Value::Null,
        },
        ColType::Number => match value {
            Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => value.clone(),
            Value::String(s) => s
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .map(|n| json!(n))
                .unwrap_or(Value::Null),
            _ => Value::Null,
        },
        ColType::Yesno => match value {
            Value::Bool(_) => value.clone(),
            Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
                "true" | "yes" | "y" | "1" => json!(true),
                "false" | "no" | "n" | "0" => json!(false),
                _ => Value::Null,
            },
            Value::Number(n) => match n.as_i64() {
                Some(1) => json!(true),
                Some(0) => json!(false),
                _ => Value::Null,
            },
            _ => Value::Null,
        },
        ColType::Date => match value {
            Value::String(s) => {
                let text = s.trim();
                let head: String = text.chars().take(10).collect();
                if chrono::NaiveDate::parse_from_str(&head, "%Y-%m-%d").is_ok() {
                    json!(head)
                } else {
                    Value::Null
                }
            }
            _ => Value::Null,
        },
        ColType::Ref(_) => match value {
            Value::String(s) if !s.is_empty() && s.len() <= 64 => json!(s),
            _ => Value::Null,
        },
    }
}

/// Map raw source rows onto the app table's columns, stamping the row rule
/// field with the signed-in person's email so no row can name another person.
fn shape_rows(
    table: &Table,
    field: &str,
    email: &str,
    raw: Vec<Map<String, Value>>,
) -> Outcome<Vec<Map<String, Value>>> {
    if raw.is_empty() {
        return Err(bad("No rows were found in that source. Check it has data and try again."));
    }
    if raw.len() > MAX_ROWS {
        return Err(bad(
            "A connection can bring at most 2,000 rows. Narrow the data and try again.",
        ));
    }
    let mut matched = false;
    let mut out = Vec::with_capacity(raw.len());
    for source_row in raw {
        let mut normalized: Map<String, Value> = Map::new();
        for (key, value) in source_row {
            let name = norm_key(&key);
            if !name.is_empty() {
                normalized.insert(name, value);
            }
        }
        let mut row = Map::new();
        for col in &table.columns {
            if col.name == field {
                row.insert(col.name.clone(), json!(email));
                continue;
            }
            let found = normalized.get(&col.name);
            if found.is_some_and(|v| !v.is_null()) {
                matched = true;
            }
            row.insert(col.name.clone(), convert_value(col, found));
        }
        out.push(row);
    }
    let data_columns = table.columns.iter().filter(|c| c.name != field).count();
    if data_columns > 0 && !matched {
        return Err(bad(format!(
            "None of the columns in your data match \"{}\". This app expects: {}.",
            table.name,
            table
                .columns
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>()
                .join(", ")
        )));
    }
    Ok(out)
}

// --- Storing a connection and its rows ---

fn commas(n: i64) -> String {
    let digits = n.to_string();
    let len = digits.len();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn who_of(email: &str) -> String {
    let domain = email.rsplit_once('@').map(|(_, d)| d).unwrap_or("");
    let first = domain.split('.').next().unwrap_or("");
    let generic = [
        "gmail", "yahoo", "outlook", "hotmail", "icloud", "proton", "protonmail", "live", "aol",
        "example",
    ];
    if first.len() >= 2
        && !generic.contains(&first.to_ascii_lowercase().as_str())
        && first
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        let mut chars = first.chars();
        let head = chars.next().map(|c| c.to_ascii_uppercase()).unwrap_or_default();
        format!("{head}{}", chars.as_str().to_ascii_lowercase())
    } else {
        email.to_owned()
    }
}

#[allow(clippy::too_many_arguments)]
fn write_event(
    conn: &Connection,
    app: &str,
    owner: i64,
    email: &str,
    source: &str,
    rows: i64,
    kind: &str,
    now: i64,
) -> Outcome<()> {
    let who = who_of(email);
    let title = source_title(source);
    let text = match kind {
        "disconnected" => format!("{who} disconnected {title}"),
        "refreshed" => format!(
            "{who} refreshed {} {} from {title}",
            commas(rows),
            if rows == 1 { "row" } else { "rows" }
        ),
        _ => format!(
            "{who} connected {} {} from {title}",
            commas(rows),
            if rows == 1 { "row" } else { "rows" }
        ),
    };
    conn.execute(
        "INSERT INTO guest_events(app,owner,at,kind,email,source,rows,text)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![app, owner, now, kind, email, source, rows, text],
    )?;
    Ok(())
}

fn old_row_ids(conn: &Connection, app: &str, email: &str, source: &str) -> Outcome<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT row_id FROM guest_rows WHERE app=?1 AND email=?2 AND source=?3",
    )?;
    let rows = stmt.query_map(params![app, email, source], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[allow(clippy::too_many_arguments)]
fn store_connection(
    conn: &Connection,
    app: &str,
    owner: i64,
    email: &str,
    source: &str,
    spec: &Spec,
    label: &str,
    table_name: &str,
    field: &str,
    rows: &[Map<String, Value>],
    now: i64,
    kind: &str,
) -> Outcome<Value> {
    let old = old_row_ids(conn, app, email, source)?;
    let ids = crate::tables::replace_person_rows(
        conn, app, email, table_name, field, &old, rows, now,
    )?;
    let sealed = match spec.credential() {
        Some(body) => crate::connectors::seal(&body.to_string())?,
        None => String::new(),
    };
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM guest_connections WHERE app=?1 AND email=?2 AND source=?3",
            params![app, email, source],
            |r| r.get(0),
        )
        .optional()?;
    let id = existing.unwrap_or_else(|| token()[..32].to_owned());
    conn.execute(
        "INSERT INTO guest_connections(id,app,owner,email,source,sealed,label,rows,created,updated)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)
         ON CONFLICT(app,email,source) DO UPDATE SET
           sealed=excluded.sealed, label=excluded.label, rows=excluded.rows, updated=excluded.updated",
        params![id, app, owner, email, source, sealed, label, ids.len() as i64, now],
    )?;
    conn.execute(
        "DELETE FROM guest_rows WHERE app=?1 AND email=?2 AND source=?3",
        params![app, email, source],
    )?;
    for row_id in &ids {
        conn.execute(
            "INSERT INTO guest_rows(app,email,source,row_id) VALUES(?1,?2,?3,?4)",
            params![app, email, source, row_id],
        )?;
    }
    write_event(conn, app, owner, email, source, ids.len() as i64, kind, now)?;
    Ok(json!({
        "connection": {
            "id": id, "source": source, "label": label,
            "rows": ids.len(), "updated": now,
        }
    }))
}

// --- End-user routes on the app's own host ---

fn connections_for(conn: &Connection, app: &str, email: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT id,source,label,rows,updated FROM guest_connections
         WHERE app=?1 AND email=?2 ORDER BY created ASC",
    )?;
    let rows = stmt.query_map(params![app, email], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "source": r.get::<_, String>(1)?,
            "label": r.get::<_, String>(2)?,
            "rows": r.get::<_, i64>(3)?,
            "updated": r.get::<_, i64>(4)?,
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let (app, _, email) = crate::site::site_person(conn, &h, now)?;
        let Some(cfg) = load_config(conn, &app)? else {
            return Ok(Json(json!({
                "enabled": false, "sources": [], "connections": [],
            })));
        };
        Ok(Json(json!({
            "enabled": true,
            "table": cfg.table,
            "sources": cfg.sources,
            "connections": connections_for(conn, &app, &email)?,
        })))
    })
    .await
}

struct Allowed {
    app: String,
    owner: i64,
    email: String,
    table: Table,
    field: String,
    label: String,
}

fn allowed_source(
    conn: &Connection,
    h: &HeaderMap,
    now: i64,
    source: &str,
    spec: &Spec,
) -> Outcome<Allowed> {
    let (app, _, email) = crate::site::site_person(conn, h, now)?;
    let cfg = load_config(conn, &app)?.ok_or_else(|| {
        Error::forbidden_text("The app owner has not allowed connecting your own data.".to_owned())
    })?;
    if !cfg.sources.iter().any(|s| s == source) {
        return Err(Error::forbidden_text(format!(
            "The app owner has not allowed {} as a source. Choose one of the allowed sources.",
            source_title(source)
        )));
    }
    let owner_id: i64 = conn.query_row(
        "SELECT owner FROM custom_apps WHERE id=?1",
        [&app],
        |r| r.get(0),
    )?;
    let schema = live_schema(conn, &app, now)?;
    let table = schema
        .table(&cfg.table)
        .cloned()
        .ok_or_else(|| bad("The app's data table is not available."))?;
    if table.object.is_some() {
        return Err(bad("The app's data table cannot take prospect rows."));
    }
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM guest_connections WHERE app=?1 AND email=?2",
        params![app, email],
        |r| r.get(0),
    )?;
    let existing: i64 = conn.query_row(
        "SELECT COUNT(*) FROM guest_connections WHERE app=?1 AND email=?2 AND source=?3",
        params![app, email, source],
        |r| r.get(0),
    )?;
    if existing == 0 && count >= MAX_CONNECTIONS {
        return Err(Error::limit(
            "You have connected 8 sources. Disconnect one to add another.",
            "guest_connect_limit",
        ));
    }
    Ok(Allowed {
        app,
        owner: owner_id,
        email,
        table,
        field: cfg.field,
        label: source_label(source, spec),
    })
}

async fn connect(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let source = body
        .get("source")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| bad("Choose a source to connect."))?;
    if !SOURCES.contains(&source.as_str()) {
        return Err(bad("Choose CSV, JSON, Google Sheets, Postgres, MySQL or HubSpot."));
    }
    let spec = parse_source(&source, &body)?;
    let allowed = db
        .transact({
            let h = h.clone();
            let source = source.clone();
            let spec = spec.clone();
            move |conn, now| allowed_source(conn, &h, now, &source, &spec)
        })
        .await?;
    let _slot = crate::connectors::permit(allowed.owner)
        .await
        .map_err(|e| bad(e.message()))?;
    let raw = fetch_raw(&spec, &allowed.table, &allowed.field).await?;
    let rows = shape_rows(&allowed.table, &allowed.field, &allowed.email, raw)?;
    let Allowed {
        app,
        owner,
        email,
        table,
        field,
        label,
    } = allowed;
    let out = db
        .transact({
            let h = h.clone();
            let source = source.clone();
            let spec = spec.clone();
            move |conn, now| {
                let (app_now, _, email_now) = crate::site::site_person(conn, &h, now)?;
                if app_now != app || email_now != email {
                    return Err(Error::signed_out());
                }
                let check = allowed_source(conn, &h, now, &source, &spec)?;
                if check.app != app {
                    return Err(Error::signed_out());
                }
                store_connection(
                    conn,
                    &app,
                    owner,
                    &email,
                    &source,
                    &spec,
                    &label,
                    &table.name,
                    &field,
                    &rows,
                    now,
                    "connected",
                )
            }
        })
        .await?;
    Ok(Json(out))
}

async fn refresh(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let (app, owner, email, source, spec, table, field, label) = db
        .transact({
            let h = h.clone();
            let id = id.clone();
            move |conn, now| {
                let (app, _, email) = crate::site::site_person(conn, &h, now)?;
                let row: Option<(String, String, String)> = conn
                    .query_row(
                        "SELECT source,sealed,label FROM guest_connections
                         WHERE id=?1 AND app=?2 AND email=?3",
                        params![id, app, email],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let Some((source, sealed, label)) = row else {
                    return Err(Error::missing());
                };
                let cfg = load_config(conn, &app)?.ok_or_else(|| {
                    Error::forbidden_text(
                        "The app owner has not allowed connecting your own data.".to_owned(),
                    )
                })?;
                if !cfg.sources.iter().any(|s| s == &source) {
                    return Err(Error::forbidden_text(format!(
                        "The app owner has not allowed {} as a source.",
                        source_title(&source)
                    )));
                }
                if sealed.is_empty() {
                    return Err(bad("Upload the file again to update CSV data."));
                }
                let plain = crate::connectors::open(&sealed)?;
                let stored: Value =
                    serde_json::from_str(&plain).map_err(|_| Error::internal())?;
                let spec = parse_source(&source, &stored)?;
                let owner_id: i64 = conn.query_row(
                    "SELECT owner FROM custom_apps WHERE id=?1",
                    [&app],
                    |r| r.get(0),
                )?;
                let schema = live_schema(conn, &app, now)?;
                let table = schema
                    .table(&cfg.table)
                    .cloned()
                    .ok_or_else(|| bad("The app's data table is not available."))?;
                Ok((app, owner_id, email, source, spec, table, cfg.field, label))
            }
        })
        .await?;
    let _slot = crate::connectors::permit(owner)
        .await
        .map_err(|e| bad(e.message()))?;
    let raw = fetch_raw(&spec, &table, &field).await?;
    let rows = shape_rows(&table, &field, &email, raw)?;
    let out = db
        .transact({
            let h = h.clone();
            move |conn, now| {
                let (app_now, _, email_now) = crate::site::site_person(conn, &h, now)?;
                if app_now != app || email_now != email {
                    return Err(Error::signed_out());
                }
                let still: Option<String> = conn
                    .query_row(
                        "SELECT id FROM guest_connections WHERE id=?1 AND app=?2 AND email=?3",
                        params![id, app, email],
                        |r| r.get(0),
                    )
                    .optional()?;
                if still.is_none() {
                    return Err(Error::missing());
                }
                store_connection(
                    conn,
                    &app,
                    owner,
                    &email,
                    &source,
                    &spec,
                    &label,
                    &table.name,
                    &field,
                    &rows,
                    now,
                    "refreshed",
                )
            }
        })
        .await?;
    Ok(Json(out))
}

async fn disconnect(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let (app, _, email) = crate::site::site_person(conn, &h, now)?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT source,owner FROM guest_connections
                 WHERE id=?1 AND app=?2 AND email=?3",
                params![id, app, email],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((source, owner_id)) = row else {
            return Err(Error::missing());
        };
        if let Some(cfg) = load_config(conn, &app)? {
            let old = old_row_ids(conn, &app, &email, &source)?;
            let _ = crate::tables::replace_person_rows(
                conn,
                &app,
                &email,
                &cfg.table,
                &cfg.field,
                &old,
                &[],
                now,
            );
        }
        conn.execute(
            "DELETE FROM guest_rows WHERE app=?1 AND email=?2 AND source=?3",
            params![app, email, source],
        )?;
        conn.execute("DELETE FROM guest_connections WHERE id=?1", [&id])?;
        write_event(conn, &app, owner_id, &email, &source, 0, "disconnected", now)?;
        Ok(Json(json!({"removed": true})))
    })
    .await
}

// --- Hosted apps: the runtime asks the studio side to read a source ---

/// A sealed credential names the app, person and source it belongs to, so a
/// sealed value can never be replayed for another person or app.
fn seal_bound(app: &str, email: &str, source: &str, cred: &Value) -> Outcome<String> {
    crate::connectors::seal(
        &json!({"v": 2, "app": app, "email": email, "source": source, "cred": cred}).to_string(),
    )
}

fn open_bound(sealed: &str, app: &str, email: &str, source: &str) -> Outcome<Value> {
    let plain = crate::connectors::open(sealed)
        .map_err(|_| bad("This connection could not be read. Disconnect it and connect again."))?;
    let stored: Value = serde_json::from_str(&plain).map_err(|_| Error::internal())?;
    if stored["v"] != 2
        || stored["app"].as_str() != Some(app)
        || stored["email"].as_str() != Some(email)
        || stored["source"].as_str() != Some(source)
    {
        return Err(Error::forbidden_text(
            "This connection belongs to someone else.".to_owned(),
        ));
    }
    Ok(stored["cred"].clone())
}

/// One read for a hosted app's signed-in person. The runtime has checked the
/// sign-in, the owner's setting and the row rule; this side reads the source
/// under the same rules as this server (public addresses only, no redirects,
/// row, byte and time limits), stamps every row with the person's email and
/// seals the credential. Nothing is stored here.
pub async fn hosted_pull(request: Value) -> Outcome<Value> {
    let obj = request
        .as_object()
        .ok_or_else(|| bad("Invalid request."))?;
    for k in obj.keys() {
        if !matches!(
            k.as_str(),
            "op" | "app" | "email" | "source" | "body" | "sealed" | "tables" | "table" | "field"
        ) {
            return Err(bad("Invalid request."));
        }
    }
    let text = |k: &str| obj.get(k).and_then(Value::as_str).unwrap_or("");
    let (op, app, email, source) = (text("op"), text("app"), text("email"), text("source"));
    if app.is_empty() || app.len() > 64 || !app.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(bad("Invalid request."));
    }
    if email.len() > 254
        || !email.contains('@')
        || email != email.to_lowercase()
        || email.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(bad("Invalid request."));
    }
    if !SOURCES.contains(&source) {
        return Err(bad("Choose CSV, JSON, Google Sheets, Postgres, MySQL or HubSpot."));
    }
    let schema = crate::tables::schema_from(obj.get("tables").unwrap_or(&Value::Null))
        .map_err(|_| bad("The app's data table is not available."))?;
    let table = schema
        .table(text("table"))
        .cloned()
        .ok_or_else(|| bad("The app's data table is not available."))?;
    if table.object.is_some() {
        return Err(bad("The app's data table cannot take prospect rows."));
    }
    let field = text("field");
    if !table
        .columns
        .iter()
        .any(|c| c.name == field && c.kind == ColType::Text)
    {
        return Err(bad("The app's data table is not available."));
    }
    let spec = match op {
        "connect" => parse_source(source, obj.get("body").unwrap_or(&Value::Null))?,
        "refresh" => {
            let sealed = text("sealed");
            if sealed.is_empty() {
                return Err(bad("Upload the file again to update CSV data."));
            }
            parse_source(source, &open_bound(sealed, app, email, source)?)?
        }
        _ => return Err(bad("Invalid request.")),
    };
    let raw = fetch_raw(&spec, &table, field).await?;
    let rows = shape_rows(&table, field, email, raw)?;
    let sealed = match spec.credential() {
        Some(cred) => seal_bound(app, email, source, &cred)?,
        None => String::new(),
    };
    Ok(json!({
        "rows": rows,
        "label": source_label(source, &spec),
        "sealed": sealed,
    }))
}

/// `untl --guest-pull`: one JSON request on stdin, one JSON answer on stdout.
/// The hosted operator runs it for the runtime with the connection key in the
/// environment only. No workspace, license or database is opened.
pub async fn pull_mode() -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Read;
    let mut input = String::new();
    std::io::stdin()
        .lock()
        .take(1_200_000)
        .read_to_string(&mut input)?;
    let reply = match serde_json::from_str::<Value>(&input) {
        Ok(request) => match hosted_pull(request).await {
            Ok(out) => out,
            Err(e) => json!({"error": e.message(), "status": e.status_code()}),
        },
        Err(_) => json!({"error": "Invalid request.", "status": 400}),
    };
    println!("{reply}");
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/guest-data", get(owner_get).post(owner_set))
        .route("/api/apps/{id}/data-events", get(usage))
        .route("/api/site/connect", get(list).post(connect))
        .route("/api/site/connect/{id}/refresh", post(refresh))
        .route("/api/site/connect/{id}/disconnect", post(disconnect))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, to_bytes};
    use axum::http::{Request, header};
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;

    struct Fixture {
        app: Router,
        db: Database,
    }

    async fn call(
        f: &Fixture,
        host: &str,
        method: &str,
        path: &str,
        cookie: &str,
        body: Option<Value>,
    ) -> (u16, Value, String) {
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header("host", host);
        if body.is_some() {
            req = req
                .header("origin", format!("http://{host}"))
                .header(header::CONTENT_TYPE, "application/json");
        }
        if !cookie.is_empty() {
            req = req.header(header::COOKIE, cookie);
        }
        let body = body
            .map(|b| Body::from(b.to_string()))
            .unwrap_or_else(Body::empty);
        let response = f
            .app
            .clone()
            .oneshot(req.body(body).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let set = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap_or_default()
            .to_owned();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (
            code,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            set,
        )
    }

    /// One app with an accounts table (name and owner_email) and its rule.
    async fn fixture() -> (Fixture, String, String) {
        let path = std::path::PathBuf::from("target").join(format!("guest-{}", token()));
        std::fs::create_dir_all(path.join("dist")).unwrap();
        std::fs::write(
            path.join("dist/index.html"),
            "<html><head></head><body></body></html>",
        )
        .unwrap();
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let f = Fixture {
            app: crate::api::router(db.clone(), path.join("dist")),
            db,
        };
        let signup =
            json!({"name":"owner","email":"owner@example.test","password":"test-password"});
        let (code, _, owner) = call(
            &f,
            "studio.local.test",
            "POST",
            "/api/signup",
            "",
            Some(signup),
        )
        .await;
        assert_eq!(code, 200);
        let a = "a".repeat(32);
        let tables = crate::tables::parse_tables(Some(&json!({
            "accounts": {"columns": {"name": {"type": "text"}, "owner_email": {"type": "text"}}}
        })))
        .unwrap();
        let snapshot = json!({"tables": tables}).to_string();
        let id = a.clone();
        f.db.transact(move |conn, now| {
            conn.execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access) VALUES(?1,(SELECT MIN(id) FROM owners),'App','<p>hi</p>',?2,?3,?4,?5)",
                params![id, snapshot, now, now + 86_400_000, "1".repeat(64)],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        (f, owner, a)
    }

    async fn connect_host(f: &Fixture, owner: &str, app: &str, host: &str) {
        let attach = json!({"method":"attach","hostname":host,"signIn":{"mode":"open"}});
        let path = format!("/api/apps/{app}/domain");
        let (code, view, _) = call(
            f,
            "studio.local.test",
            "POST",
            &path,
            owner,
            Some(attach),
        )
        .await;
        assert_eq!(code, 200, "{view}");
        let value = view["site"]["records"][0]["value"].as_str().unwrap().to_owned();
        crate::site::FAKE_TXT.with(|m| {
            m.borrow_mut().insert(
                format!("_untl.{host}"),
                vec![value],
            )
        });
        let status = json!({"method":"status","hostname":host});
        let (code, view, _) = call(
            f,
            "studio.local.test",
            "POST",
            &path,
            owner,
            Some(status),
        )
        .await;
        assert_eq!(code, 200, "{view}");
        assert_eq!(view["site"]["status"], "live");
    }

    async fn set_rule(f: &Fixture, owner: &str, app: &str) -> (u16, Value) {
        let path = format!("/api/apps/{app}/rows");
        let rule = json!({"rule": {"kind": "match", "field": "owner_email", "by": "email"}});
        let (code, out, _) = call(
            f,
            "studio.local.test",
            "POST",
            &path,
            owner,
            Some(rule),
        )
        .await;
        (code, out)
    }

    async fn allow(
        f: &Fixture,
        owner: &str,
        app: &str,
        sources: &[&str],
    ) -> (u16, Value) {
        let path = format!("/api/apps/{app}/guest-data");
        let body = json!({"enabled": true, "table": "accounts", "sources": sources});
        let (code, out, _) = call(
            f,
            "studio.local.test",
            "POST",
            &path,
            owner,
            Some(body),
        )
        .await;
        (code, out)
    }

    async fn sign_in(f: &Fixture, host: &str, app: &str, email: &str) -> String {
        let (app, email) = (app.to_owned(), email.to_owned());
        let (app2, email2) = (app.clone(), email.clone());
        f.db.transact(move |conn, now| {
            let hash = format!(
                "{:x}",
                Sha256::digest(
                    format!("untl-site-code:{app2}:{email2}:s:123456").as_bytes()
                )
            );
            conn.execute(
                "INSERT INTO site_codes(app,email,salt,hash,tries,expires) VALUES(?1,?2,'s',?3,0,?4)
                 ON CONFLICT(app,email) DO UPDATE SET salt='s',hash=excluded.hash,tries=0,expires=excluded.expires",
                params![app2, email2, hash, now + 10 * 60 * 1000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let (code, body, cookie) = call(
            f,
            host,
            "POST",
            "/api/site/signin/check",
            "",
            Some(json!({"email":email,"code":"123456"})),
        )
        .await;
        assert_eq!(code, 200, "{body}");
        cookie
    }

    #[tokio::test]
    async fn prospect_a_never_sees_prospect_bs_connected_rows() {
        let (f, owner, a) = fixture().await;
        let host = "poc.example.test";
        connect_host(&f, &owner, &a, host).await;
        assert_eq!(set_rule(&f, &owner, &a).await.0, 200);
        let (code, out) = allow(&f, &owner, &a, &["csv", "hubspot"]).await;
        assert_eq!(code, 200, "{out}");
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;
        let bob = sign_in(&f, host, &a, "bob@beta.test").await;

        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"csv","csv":"name\nAna account\nAna two"})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["connection"]["rows"], 2);
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &bob,
            Some(json!({"source":"csv","csv":"name\nBob account"})),
        )
        .await;
        assert_eq!(code, 200, "{out}");

        let (_, mine, _) = call(&f, host, "GET", "/api/site/tables/accounts", &ana, None).await;
        let names: Vec<&str> = mine["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["Ana account", "Ana two"]);
        let (_, theirs, _) = call(&f, host, "GET", "/api/site/tables/accounts", &bob, None).await;
        let names: Vec<&str> = theirs["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["Bob account"]);

        // The app owner sees both sets; view-as shows exactly what each person sees.
        let (_, all, _) = call(
            &f,
            "studio.local.test",
            "GET",
            &format!("/api/apps/{a}/tables/accounts"),
            &owner,
            None,
        )
        .await;
        assert_eq!(all["rows"].as_array().unwrap().len(), 3);
        let (_, seen, _) = call(
            &f,
            "studio.local.test",
            "POST",
            &format!("/api/apps/{a}/view-as"),
            &owner,
            Some(json!({"email":"bob@beta.test"})),
        )
        .await;
        assert_eq!(seen["tables"]["accounts"]["rows"], theirs["rows"]);

        // Ana cannot touch Bob's connection, and Bob's rows stay put.
        let (_, bob_list, _) = call(&f, host, "GET", "/api/site/connect", &bob, None).await;
        let bob_id = bob_list["connections"][0]["id"].as_str().unwrap().to_owned();
        let refresh_path = format!("/api/site/connect/{bob_id}/refresh");
        let (code, _, _) = call(&f, host, "POST", &refresh_path, &ana, Some(json!({}))).await;
        assert_eq!(code, 404);
        let drop_path = format!("/api/site/connect/{bob_id}/disconnect");
        let (code, _, _) = call(&f, host, "POST", &drop_path, &ana, Some(json!({}))).await;
        assert_eq!(code, 404);
        let (_, still, _) = call(&f, host, "GET", "/api/site/connect", &bob, None).await;
        assert_eq!(still["connections"].as_array().unwrap().len(), 1);

        // The usage feed shows the event for the SE.
        let (code, feed, _) = call(
            &f,
            "studio.local.test",
            "GET",
            &format!("/api/apps/{a}/data-events"),
            &owner,
            None,
        )
        .await;
        assert_eq!(code, 200, "{feed}");
        let texts: Vec<&str> = feed["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["text"].as_str().unwrap())
            .collect();
        assert!(texts.contains(&"Acme connected 2 rows from CSV"), "{texts:?}");
        assert!(texts.contains(&"Beta connected 1 row from CSV"), "{texts:?}");
    }

    #[tokio::test]
    async fn a_prospect_cannot_connect_until_the_owner_allows_it() {
        let (f, owner, a) = fixture().await;
        let host = "gate.example.test";
        connect_host(&f, &owner, &a, host).await;
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;

        // No rule yet, so the owner cannot turn it on.
        let (code, out) = allow(&f, &owner, &a, &["csv"]).await;
        assert_eq!(code, 400, "{out}");
        assert_eq!(set_rule(&f, &owner, &a).await.0, 200);
        // Off by default: the page says so and connecting is refused.
        let (_, state, _) = call(&f, host, "GET", "/api/site/connect", &ana, None).await;
        assert_eq!(state["enabled"], false);
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"csv","csv":"name\nx"})),
        )
        .await;
        assert_eq!(code, 403, "{out}");
        assert!(out["error"].as_str().unwrap().contains("not allowed"));

        // Allowed for CSV only: another source stays refused.
        let (code, out) = allow(&f, &owner, &a, &["csv"]).await;
        assert_eq!(code, 200, "{out}");
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"sheets","url":"https://docs.google.com/spreadsheets/d/abcdefghijklmnop/edit"})),
        )
        .await;
        assert_eq!(code, 403, "{out}");
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"csv","csv":"name\nAllowed"})),
        )
        .await;
        assert_eq!(code, 200, "{out}");

        // The rule cannot be loosened while prospect data is allowed.
        let path = format!("/api/apps/{a}/rows");
        let loose = json!({"rule": {"kind": "match", "field": "owner_email", "by": "domain"}});
        let (code, out, _) = call(
            &f,
            "studio.local.test",
            "POST",
            &path,
            &owner,
            Some(loose),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        let everyone = json!({"rule": {"kind": "all", "confirm": true}});
        let (code, out, _) = call(
            &f,
            "studio.local.test",
            "POST",
            &path,
            &owner,
            Some(everyone),
        )
        .await;
        assert_eq!(code, 400, "{out}");

        // Turning it off stops new connections at once.
        let path = format!("/api/apps/{a}/guest-data");
        let (code, out, _) = call(
            &f,
            "studio.local.test",
            "POST",
            &path,
            &owner,
            Some(json!({"enabled": false})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"csv","csv":"name\nNo"})),
        )
        .await;
        assert_eq!(code, 403, "{out}");
    }

    #[tokio::test]
    async fn credentials_never_return_and_are_deleted_on_disconnect_or_app_end() {
        let (f, owner, a) = fixture().await;
        let host = "creds.example.test";
        connect_host(&f, &owner, &a, host).await;
        assert_eq!(set_rule(&f, &owner, &a).await.0, 200);
        let (code, out) = allow(&f, &owner, &a, &["hubspot", "postgres"]).await;
        assert_eq!(code, 200, "{out}");
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;

        let token = "pat-na1-secret-token-123456";
        let rows = vec![
            Map::from_iter([
                ("name".to_owned(), json!("Acme One")),
                ("owner_email".to_owned(), json!("ana@acme.test")),
            ]),
            Map::from_iter([
                ("name".to_owned(), json!("Acme Two")),
                ("owner_email".to_owned(), json!("ana@acme.test")),
            ]),
        ];
        let spec = Spec::Hubspot { token: token.into() };
        let app_id = a.clone();
        let stored = f
            .db
            .transact(move |conn, now| {
                store_connection(
                    conn,
                    &app_id,
                    owner_id_of(conn, &app_id)?,
                    "ana@acme.test",
                    "hubspot",
                    &spec,
                    "HubSpot",
                    "accounts",
                    "owner_email",
                    &rows,
                    now,
                    "connected",
                )
            })
            .await
            .unwrap();
        let hub_id = stored["connection"]["id"].as_str().unwrap().to_owned();

        // At rest the token is sealed, never plaintext.
        let sealed: String = f
            .db
            .transact({
                let hub_id = hub_id.clone();
                move |conn, _| {
                    Ok(conn.query_row(
                        "SELECT sealed FROM guest_connections WHERE id=?1",
                        [&hub_id],
                        |r| r.get::<_, String>(0),
                    )?)
                }
            })
            .await
            .unwrap();
        assert!(sealed.starts_with("v1:"), "{sealed}");
        assert!(!sealed.contains(token), "{sealed}");
        assert!(crate::connectors::open(&sealed).unwrap().contains(token));

        // The page gets the label and count, never the credential.
        let (code, listed, _) = call(&f, host, "GET", "/api/site/connect", &ana, None).await;
        assert_eq!(code, 200, "{listed}");
        assert_eq!(listed["connections"][0]["label"], "HubSpot");
        assert_eq!(listed["connections"][0]["rows"], 2);
        let text = listed.to_string();
        assert!(!text.contains(token) && !text.contains("pat-") && !text.contains("sealed"), "{text}");

        // A stored database credential is used only for this person's refresh;
        // a private address is refused and the answer never echoes the password.
        let pg_spec = Spec::Postgres {
            url: "postgres://reader:s3cretpw@127.0.0.1:5432/db".into(),
            table: Some("public.accounts".into()),
        };
        let app_id = a.clone();
        let pg_row = f
            .db
            .transact(move |conn, now| {
                store_connection(
                    conn,
                    &app_id,
                    owner_id_of(conn, &app_id)?,
                    "ana@acme.test",
                    "postgres",
                    &pg_spec,
                    "127.0.0.1:5432/db",
                    "accounts",
                    "owner_email",
                    &[],
                    now,
                    "connected",
                )
            })
            .await
            .unwrap();
        let pg_id = pg_row["connection"]["id"].as_str().unwrap().to_owned();
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            &format!("/api/site/connect/{pg_id}/refresh"),
            &ana,
            Some(json!({})),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        assert!(out["error"].as_str().unwrap().contains("localhost"), "{out}");
        assert!(!out.to_string().contains("s3cretpw"), "{out}");

        // Disconnect deletes the credential and its rows.
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            &format!("/api/site/connect/{hub_id}/disconnect"),
            &ana,
            Some(json!({})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let gone: i64 = f
            .db
            .transact({
                let hub_id = hub_id.clone();
                move |conn, _| {
                    Ok(conn.query_row(
                        "SELECT COUNT(*) FROM guest_connections WHERE id=?1",
                        [&hub_id],
                        |r| r.get::<_, i64>(0),
                    )?)
                }
            })
            .await
            .unwrap();
        assert_eq!(gone, 0);
        let (_, mine, _) = call(&f, host, "GET", "/api/site/tables/accounts", &ana, None).await;
        assert_eq!(mine["rows"], json!([]));

        // When the app ends, every remaining credential is deleted.
        let hub_spec = Spec::Hubspot { token: token.into() };
        let app_id = a.clone();
        let hub2 = f
            .db
            .transact(move |conn, now| {
                store_connection(
                    conn,
                    &app_id,
                    owner_id_of(conn, &app_id)?,
                    "ana@acme.test",
                    "hubspot",
                    &hub_spec,
                    "HubSpot",
                    "accounts",
                    "owner_email",
                    &[],
                    now,
                    "connected",
                )
            })
            .await
            .unwrap();
        assert_eq!(hub2["connection"]["rows"], 0);
        let id = a.clone();
        f.db.transact(move |conn, now| {
            conn.execute(
                "UPDATE custom_apps SET deadline=?1 WHERE id=?2",
                params![now - 1, id],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        // Any request runs the sweep that closes ended apps and clears credentials.
        let (code, _, _) = call(&f, host, "GET", "/api/site/connect", &ana, None).await;
        assert_eq!(code, 410);
        let left: i64 = f
            .db
            .transact(move |conn, _| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM guest_connections WHERE app=?1",
                    [&a],
                    |r| r.get::<_, i64>(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(left, 0);
    }

    fn owner_id_of(conn: &Connection, app: &str) -> Outcome<i64> {
        Ok(conn.query_row(
            "SELECT owner FROM custom_apps WHERE id=?1",
            [app],
            |r| r.get(0),
        )?)
    }

    #[tokio::test]
    async fn private_addresses_and_bad_links_are_refused() {
        let (f, owner, a) = fixture().await;
        let host = "ssrf.example.test";
        connect_host(&f, &owner, &a, host).await;
        assert_eq!(set_rule(&f, &owner, &a).await.0, 200);
        let (code, out) = allow(&f, &owner, &a, &["postgres", "mysql", "sheets", "hubspot"]).await;
        assert_eq!(code, 200, "{out}");
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;

        for (url, needle) in [
            ("postgres://u:p@127.0.0.1:5432/db", "localhost"),
            ("postgres://u:p@10.0.0.5:5432/db", "private"),
            ("postgres://u:p@169.254.169.254:5432/db", "cloud metadata"),
        ] {
            let (code, out, _) = call(
                &f,
                host,
                "POST",
                "/api/site/connect",
                &ana,
                Some(json!({"source":"postgres","url":url})),
            )
            .await;
            assert_eq!(code, 400, "{url}: {out}");
            assert!(
                out["error"].as_str().unwrap().contains(needle),
                "{url}: {out}"
            );
        }
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"mysql","url":"mysql://u:p@127.0.0.1:3306/db"})),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        assert!(out["error"].as_str().unwrap().contains("localhost"), "{out}");
        for bad_link in [
            "https://evil.example/spreadsheets/d/abcdefghijklmnop/edit",
            "http://docs.google.com/spreadsheets/d/abcdefghijklmnop/edit",
            "https://docs.google.com/document/d/abcdefghijklmnop/edit",
        ] {
            let (code, out, _) = call(
                &f,
                host,
                "POST",
                "/api/site/connect",
                &ana,
                Some(json!({"source":"sheets","url":bad_link})),
            )
            .await;
            assert_eq!(code, 400, "{bad_link}: {out}");
        }
        let (code, out, _) = call(
            &f,
            host,
            "POST",
            "/api/site/connect",
            &ana,
            Some(json!({"source":"hubspot","token":"has space"})),
        )
        .await;
        assert_eq!(code, 400, "{out}");
        // Nothing was saved by any refused attempt.
        let (_, listed, _) = call(&f, host, "GET", "/api/site/connect", &ana, None).await;
        assert_eq!(listed["connections"], json!([]));
    }

    #[tokio::test]
    async fn the_plain_share_link_names_the_sign_in_address_only_while_prospect_data_is_allowed() {
        let (f, owner, a) = fixture().await;
        async fn link(f: &Fixture) -> Value {
            let share = format!("/api/share/{}", "1".repeat(64));
            let (code, out, _) = call(f, "studio.local.test", "GET", &share, "", None).await;
            assert_eq!(code, 200, "{out}");
            out
        }
        let host = "try.example.test";
        connect_host(&f, &owner, &a, host).await;
        assert_eq!(set_rule(&f, &owner, &a).await.0, 200);
        // Off: the share link never names the app's own address.
        assert!(link(&f).await.get("signInAt").is_none());
        assert_eq!(allow(&f, &owner, &a, &["csv"]).await.0, 200);
        assert_eq!(link(&f).await["signInAt"], format!("https://{host}"));
        // Turned off again: the address is no longer named.
        let path = format!("/api/apps/{a}/guest-data");
        let (code, _, _) = call(&f, "studio.local.test", "POST", &path, &owner, Some(json!({"enabled": false}))).await;
        assert_eq!(code, 200);
        assert!(link(&f).await.get("signInAt").is_none());
    }

    // --- Hosted pull (`untl --guest-pull`) and the MySQL reader ---

    fn pull_request(op: &str, source: &str, extra: Value) -> Value {
        let mut out = json!({
            "op": op, "app": "a".repeat(32), "email": "ana@acme.test", "source": source,
            "tables": {"accounts": {"columns": {
                "name": {"type": "text"}, "arr": {"type": "number"}, "owner_email": {"type": "text"}}}},
            "table": "accounts", "field": "owner_email",
        });
        for (k, v) in extra.as_object().unwrap() {
            out[k] = v.clone();
        }
        out
    }

    #[tokio::test]
    async fn prospect_json_never_fetches_internal_addresses_or_unencrypted_urls() {
        for (url, reason) in [
            ("https://127.0.0.1/data", "localhost"),
            ("https://169.254.169.254/data", "cloud metadata"),
            ("http://example.org/data", "HTTPS"),
            ("https://user:pass@example.org/data", "HTTPS"),
        ] {
            let err = hosted_pull(pull_request("connect", "json", json!({"body": {"url": url}})))
                .await.unwrap_err();
            assert!(err.message().contains(reason), "{}", err.message());
        }
    }

    #[tokio::test]
    async fn hosted_pull_refuses_private_and_metadata_mysql_addresses() {
        for (url, needle) in [
            ("mysql://u:p@127.0.0.1:3306/db", "localhost"),
            ("mysql://u:p@localhost:3306/db", "localhost"),
            ("mysql://u:p@10.0.0.5:3306/db", "private"),
            ("mysql://u:p@192.168.1.9/db", "private"),
            ("mysql://u:p@169.254.169.254:3306/db", "cloud metadata"),
            ("mysql://u:p@[::1]:3306/db", "localhost"),
        ] {
            let err = hosted_pull(pull_request("connect", "mysql", json!({"body": {"url": url}})))
                .await
                .expect_err(url);
            assert_eq!(err.status_code(), 400, "{url}");
            assert!(err.message().contains(needle), "{url}: {}", err.message());
        }
        // A query string could switch TLS off or point at a socket: refused before any connect.
        let err = hosted_pull(pull_request(
            "connect",
            "mysql",
            json!({"body": {"url": "mysql://u:p@db.example.com/app?ssl-mode=DISABLED"}}),
        ))
        .await
        .unwrap_err();
        assert!(err.message().contains("query string"), "{}", err.message());
    }

    #[tokio::test]
    async fn hosted_pull_stamps_the_person_and_a_sealed_value_opens_only_for_its_owner() {
        let out = hosted_pull(pull_request(
            "connect",
            "csv",
            json!({"body": {"csv": "name,arr,owner_email\nAcme,12,eve@evil.test\n"}}),
        ))
        .await
        .unwrap();
        assert_eq!(out["rows"], json!([{"name": "Acme", "arr": 12.0, "owner_email": "ana@acme.test"}]));
        assert_eq!(out["sealed"], "");
        let cred = json!({"token": "pat-na1-secret-value"});
        let sealed = seal_bound(&"a".repeat(32), "ana@acme.test", "hubspot", &cred).unwrap();
        assert!(!sealed.contains("secret"));
        for (field, value) in [("email", "bob@beta.test"), ("app", &"b".repeat(32) as &str)] {
            let mut req = pull_request("refresh", "hubspot", json!({"sealed": sealed}));
            req[field] = json!(value);
            let err = hosted_pull(req).await.unwrap_err();
            assert_eq!(err.status_code(), 403, "{field}");
        }
        let err = hosted_pull(pull_request("refresh", "postgres", json!({"sealed": sealed})))
            .await
            .unwrap_err();
        assert_eq!(err.status_code(), 403);
    }

    #[tokio::test]
    async fn an_outside_persons_mysql_connection_always_requires_tls() {
        let cfg = crate::connectors::parse_my(&json!({"url": "mysql://u:p@93.184.215.14:3306/app"})).unwrap();
        let opts = crate::connectors::my_opts_as(&cfg, false).await.unwrap();
        assert!(opts.ssl_opts().is_some());
    }

    /// Needs a MySQL 8 on 127.0.0.1:33061 (user untl / untl, database app):
    /// `docker run -d --name untl-mysql-test -p 127.0.0.1:33061:3306 -e MYSQL_ROOT_PASSWORD=root
    /// -e MYSQL_DATABASE=app -e MYSQL_USER=untl -e MYSQL_PASSWORD=untl mysql:8`, then
    /// `cargo test mysql_reader -- --ignored`.
    #[tokio::test]
    #[ignore = "needs a local MySQL 8, see the comment"]
    async fn mysql_reader_is_read_only_and_capped() {
        use mysql_async::prelude::Queryable;
        let url = "mysql://untl:untl@127.0.0.1:33061/app";
        let root = mysql_async::Opts::from_url("mysql://root:root@127.0.0.1:33061/app").unwrap();
        let mut setup = mysql_async::Conn::new(root).await.unwrap();
        for sql in [
            "DROP TABLE IF EXISTS accounts",
            "CREATE TABLE accounts(name TEXT, arr INT)",
            "GRANT ALL ON app.* TO 'untl'@'%'",
        ] {
            setup.query_drop(sql).await.unwrap();
        }
        let values: Vec<String> = (0..5).map(|i| format!("('Acme {i}', {i})")).collect();
        setup
            .query_drop(format!("INSERT INTO accounts VALUES {}", values.join(",")))
            .await
            .unwrap();
        let cfg = crate::connectors::parse_my(&json!({"url": url})).unwrap();
        // A user who may write still cannot: the session and transaction are read only.
        let mut conn = crate::connectors::my_connect_as(&cfg, true).await.unwrap();
        let write = conn.query_drop("INSERT INTO accounts VALUES ('sneak', 1)").await;
        assert!(write.is_err(), "a write ran in the read-only session");
        drop(conn);
        let read = |cap, bytes| {
            let cfg = cfg.clone();
            async move {
                let conn = crate::connectors::my_connect_as(&cfg, true).await.unwrap();
                crate::connectors::my_rows_capped(conn, Some("accounts"), cap, bytes).await
            }
        };
        let rows = read(10, 100_000).await.unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0]["name"], "Acme 0");
        assert!(read(4, 100_000).await.unwrap_err().message().contains("more than 4 rows"));
        assert!(read(10, 60).await.unwrap_err().message().contains("larger than"));
        // Another database's table is not read, even by name.
        let conn = crate::connectors::my_connect_as(&cfg, true).await.unwrap();
        assert!(crate::connectors::my_rows_capped(conn, Some("mysql.user"), 10, 100_000).await.is_err());
        let mut count = mysql_async::Conn::new(
            mysql_async::Opts::from_url("mysql://root:root@127.0.0.1:33061/app").unwrap(),
        )
        .await
        .unwrap();
        let n: Option<i64> = count.query_first("SELECT COUNT(*) FROM accounts").await.unwrap();
        assert_eq!(n, Some(5));
    }
}
