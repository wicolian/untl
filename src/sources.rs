//! The connect flow: the workspace's chosen job, requested sources, the sample
//! SaaS dataset, OpenAPI and MCP sources, and live source health.
//!
//! OpenAPI and MCP follow the HTTP connector's egress rules: https only,
//! resolve the host, block private and cloud-metadata addresses, pin the
//! checked address, and refuse every redirect. A token is sealed at rest with
//! the other connection secrets and is never returned to a page.
use crate::{
    api::{Error, Outcome, owner},
    connect, connectors, context,
    db::Database,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::Response,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::net::SocketAddr;
use tokio::time::{Duration, sleep, timeout};

const MAX_URL: usize = 500;
const MAX_TOKEN: usize = 2000;
const MAX_ROWS: usize = 500;
const MAX_FIELDS: usize = 40;
const MAX_TEXT: usize = 10_000;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_ENDPOINTS: usize = 100;
const MAX_TOOLS: usize = 200;
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const MCP_PROTOCOL: &str = "2025-06-18";

/// The four jobs a workspace can pick after sign-up.
pub const JOBS: [&str; 4] = ["sales-poc", "partner-portal", "ops-console", "other"];

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace_job(
            owner INTEGER PRIMARY KEY REFERENCES owners(id),
            job TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS source_requests(
            owner INTEGER NOT NULL REFERENCES owners(id), name TEXT NOT NULL,
            at INTEGER NOT NULL, PRIMARY KEY(owner, name));",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/workspace/job", get(job).post(set_job))
        .route("/api/sources/request", post(request_source))
        .route("/api/sources/sample", post(sample))
        .route("/api/sources/openapi", post(connect_openapi))
        .route("/api/sources/openapi/preview", post(preview_openapi))
        .route("/api/sources/mcp", post(connect_mcp))
        .route("/api/sources/mcp/preview", post(preview_mcp))
        .route("/api/sources/mcp/status", get(mcp_status))
        .route("/api/sources/mcp/oauth/start", post(mcp_oauth_start))
        .route("/api/sources/mcp/oauth/callback", get(mcp_oauth_callback))
        .route("/api/sources/{kind}/remove", post(remove_source))
        .route("/api/sources/health", get(health))
        .route("/api/connected/mysql/tables", get(mysql_tables))
        .route("/api/connections/snowflake", post(put_snowflake))
}

// ---------------------------------------------------------------- job

async fn job(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let job: Option<String> = conn
            .query_row("SELECT job FROM workspace_job WHERE owner=?1", [user], |r| r.get(0))
            .optional()?;
        Ok(Json(json!({"job": job})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JobIn {
    job: String,
}

async fn set_job(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<JobIn>,
) -> Outcome<Json<Value>> {
    let job = input.job.trim().to_string();
    if !JOBS.contains(&job.as_str()) {
        return Err(Error::bad("Pick a job from the list."));
    }
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        conn.execute(
            "INSERT INTO workspace_job(owner,job,updated) VALUES(?1,?2,?3)
             ON CONFLICT(owner) DO UPDATE SET job=excluded.job, updated=excluded.updated",
            params![user, job, now],
        )?;
        Ok(Json(json!({"job": job})))
    })
    .await
}

// ---------------------------------------------------------------- source requests

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestIn {
    name: String,
}

async fn request_source(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<RequestIn>,
) -> Outcome<Json<Value>> {
    let name = input.name.trim().to_string();
    if name.is_empty()
        || name.chars().count() > 60
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '+'))
    {
        return Err(Error::bad("Send the source name, such as HubSpot."));
    }
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        conn.execute(
            "INSERT OR IGNORE INTO source_requests(owner,name,at) VALUES(?1,?2,?3)",
            params![user, name, now],
        )?;
        Ok(Json(json!({"requested": true, "name": name})))
    })
    .await
}

// ---------------------------------------------------------------- sample SaaS dataset

fn table(
    name: &str,
    description: &str,
    columns: &[&str],
    rows: &[Vec<Value>],
    key: &str,
) -> Value {
    let fields: Vec<String> = columns.iter().map(|c| c.to_string()).collect();
    let rows: Vec<Value> = rows
        .iter()
        .map(|cells| {
            let mut row = Map::new();
            for (i, field) in fields.iter().enumerate() {
                row.insert(field.clone(), cells.get(i).cloned().unwrap_or(Value::Null));
            }
            Value::Object(row)
        })
        .collect();
    json!({
        "name": name, "provider": "json", "description": description,
        "fields": fields, "rows": rows, "key": key, "origin": "Untl sample",
    })
}

/// Synthetic, realistic SaaS data: eight accounts with contacts, deals across
/// stages, support tickets and weekly product usage, linked by account_id.
pub fn sample_lists() -> Vec<Value> {
    let s = |v: &str| json!(v);
    let n = |v: i64| json!(v);
    let f = |v: f64| json!(v);
    let accounts = table(
        "Account",
        "Sample data. One record per customer company, with its industry, region, team size and annual recurring revenue.",
        &["id", "name", "industry", "region", "employees", "owner", "arr_usd", "health"],
        &[
            vec![s("ACC-1001"), s("Arbor Coffee Roasters"), s("Food and beverage"), s("West"), n(240), s("Priya Menon"), n(48000), s("Good")],
            vec![s("ACC-1002"), s("Bluepeak Logistics"), s("Transport"), s("South"), n(1250), s("Rahul Iyer"), n(190000), s("Good")],
            vec![s("ACC-1003"), s("Cedartail Insurance"), s("Insurance"), s("West"), n(860), s("Priya Menon"), n(240000), s("Watch")],
            vec![s("ACC-1004"), s("Dunhill Fitness"), s("Wellness"), s("North"), n(95), s("Aarav Shah"), n(12000), s("Good")],
            vec![s("ACC-1005"), s("Eastgate Manufacturing"), s("Manufacturing"), s("South"), n(2100), s("Meera Nair"), n(410000), s("At risk")],
            vec![s("ACC-1006"), s("Fernwood Media"), s("Media"), s("North"), n(310), s("Rahul Iyer"), n(55000), s("Watch")],
            vec![s("ACC-1007"), s("Glasshouse Analytics"), s("Software"), s("West"), n(180), s("Aarav Shah"), n(96000), s("Good")],
            vec![s("ACC-1008"), s("Harborline Shipping"), s("Transport"), s("East"), n(640), s("Meera Nair"), n(150000), s("Good")],
        ],
        "id",
    );
    let contacts = table(
        "Contact",
        "Sample data. One record per person at a customer account, with their title and last touch.",
        &["id", "account_id", "name", "title", "email", "phone", "last_touch"],
        &[
            vec![s("CON-2001"), s("ACC-1001"), s("Ingrid Sorensen"), s("Head of Retail"), s("ingrid.sorensen@arborcoffee.example"), s("+1-555-0142"), s("2026-12-02")],
            vec![s("CON-2002"), s("ACC-1001"), s("Vikram Rao"), s("Operations Manager"), s("vikram.rao@arborcoffee.example"), s("+1-555-0143"), s("2026-11-27")],
            vec![s("CON-2003"), s("ACC-1002"), s("Sofia Marchetti"), s("VP Operations"), s("sofia.marchetti@bluepeak.example"), s("+1-555-0187"), s("2026-12-10")],
            vec![s("CON-2004"), s("ACC-1002"), s("Daniel Okafor"), s("IT Director"), s("daniel.okafor@bluepeak.example"), s("+1-555-0188"), s("2026-12-08")],
            vec![s("CON-2005"), s("ACC-1003"), s("Hana Kobayashi"), s("Claims Lead"), s("hana.kobayashi@cedartail.example"), s("+1-555-0211"), s("2026-12-05")],
            vec![s("CON-2006"), s("ACC-1003"), s("Lucas Meyer"), s("Procurement"), s("lucas.meyer@cedartail.example"), s("+1-555-0212"), s("2026-11-19")],
            vec![s("CON-2007"), s("ACC-1004"), s("Fatima Zahra"), s("Studio Manager"), s("fatima.zahra@dunhillfit.example"), s("+1-555-0244"), s("2026-12-11")],
            vec![s("CON-2008"), s("ACC-1005"), s("Peter Novak"), s("Plant Director"), s("peter.novak@eastgate.example"), s("+1-555-0270"), s("2026-12-09")],
            vec![s("CON-2009"), s("ACC-1005"), s("Grace Lim"), s("Supply Chain Lead"), s("grace.lim@eastgate.example"), s("+1-555-0271"), s("2026-12-03")],
            vec![s("CON-2010"), s("ACC-1006"), s("Omar Haddad"), s("Head of Content"), s("omar.haddad@fernwood.example"), s("+1-555-0305"), s("2026-11-30")],
            vec![s("CON-2011"), s("ACC-1007"), s("Nina Petrova"), s("COO"), s("nina.petrova@glasshouse.example"), s("+1-555-0331"), s("2026-12-12")],
            vec![s("CON-2012"), s("ACC-1007"), s("Carlos Duarte"), s("Data Lead"), s("carlos.duarte@glasshouse.example"), s("+1-555-0332"), s("2026-12-12")],
            vec![s("CON-2013"), s("ACC-1008"), s("Ayesha Khan"), s("Head of Customer Care"), s("ayesha.khan@harborline.example"), s("+1-555-0360"), s("2026-12-07")],
            vec![s("CON-2014"), s("ACC-1008"), s("Tom Becker"), s("Finance Manager"), s("tom.becker@harborline.example"), s("+1-555-0361"), s("2026-12-01")],
            vec![s("CON-2015"), s("ACC-1004"), s("Lucia Ferrari"), s("Owner"), s("lucia.ferrari@dunhillfit.example"), s("+1-555-0245"), s("2026-10-28")],
            vec![s("CON-2016"), s("ACC-1006"), s("Mei Tanaka"), s("Producer"), s("mei.tanaka@fernwood.example"), s("+1-555-0306"), s("2026-11-22")],
        ],
        "id",
    );
    let deals = table(
        "Deal",
        "Sample data. One record per sales opportunity, with its stage, amount and expected close date.",
        &["id", "account_id", "name", "stage", "amount_usd", "close_date", "owner", "created_at"],
        &[
            vec![s("DEAL-3001"), s("ACC-1001"), s("Arbor Coffee annual renewal"), s("Closed won"), n(42000), s("2026-11-18"), s("Priya Menon"), s("2026-08-30")],
            vec![s("DEAL-3002"), s("ACC-1002"), s("Bluepeak fleet module"), s("Negotiation"), n(86000), s("2027-01-15"), s("Rahul Iyer"), s("2026-10-02")],
            vec![s("DEAL-3003"), s("ACC-1003"), s("Cedartail claims expansion"), s("Proposal"), n(120000), s("2027-02-01"), s("Priya Menon"), s("2026-10-20")],
            vec![s("DEAL-3004"), s("ACC-1004"), s("Dunhill studio starter"), s("Closed won"), n(12000), s("2026-10-12"), s("Aarav Shah"), s("2026-09-01")],
            vec![s("DEAL-3005"), s("ACC-1005"), s("Eastgate plant rollout"), s("Negotiation"), n(210000), s("2027-01-29"), s("Meera Nair"), s("2026-07-14")],
            vec![s("DEAL-3006"), s("ACC-1005"), s("Eastgate analytics add-on"), s("Qualification"), n(48000), s("2027-03-10"), s("Meera Nair"), s("2026-11-24")],
            vec![s("DEAL-3007"), s("ACC-1006"), s("Fernwood content hub"), s("Proposal"), n(36000), s("2027-01-22"), s("Rahul Iyer"), s("2026-11-05")],
            vec![s("DEAL-3008"), s("ACC-1007"), s("Glasshouse annual upgrade"), s("Discovery"), n(64000), s("2027-02-19"), s("Aarav Shah"), s("2026-12-01")],
            vec![s("DEAL-3009"), s("ACC-1008"), s("Harborline support desk"), s("Closed won"), n(75000), s("2026-09-25"), s("Meera Nair"), s("2026-07-01")],
            vec![s("DEAL-3010"), s("ACC-1008"), s("Harborline extra seats"), s("Qualification"), n(24000), s("2027-02-26"), s("Meera Nair"), s("2026-11-18")],
            vec![s("DEAL-3011"), s("ACC-1006"), s("Fernwood archive add-on"), s("Closed lost"), n(18000), s("2026-10-30"), s("Rahul Iyer"), s("2026-08-12")],
            vec![s("DEAL-3012"), s("ACC-1003"), s("Cedartail broker portal"), s("Discovery"), n(95000), s("2027-03-05"), s("Priya Menon"), s("2026-12-04")],
        ],
        "id",
    );
    let tickets = table(
        "Ticket",
        "Sample data. One record per support ticket, with its status, priority and assignee.",
        &["id", "account_id", "subject", "status", "priority", "assignee", "opened_at", "closed_at"],
        &[
            vec![s("TKT-4001"), s("ACC-1001"), s("Invoice export missing tax column"), s("Closed"), s("Medium"), s("Ravi Kumar"), s("2026-11-20"), s("2026-11-22")],
            vec![s("TKT-4002"), s("ACC-1002"), s("Route planner slow for large fleets"), s("In progress"), s("High"), s("Ravi Kumar"), s("2026-12-09"), Value::Null],
            vec![s("TKT-4003"), s("ACC-1003"), s("Add broker role to claims board"), s("Waiting on customer"), s("Medium"), s("Leah Wong"), s("2026-12-03"), Value::Null],
            vec![s("TKT-4004"), s("ACC-1005"), s("Plant dashboard shows stale usage"), s("Open"), s("Urgent"), s("Leah Wong"), s("2026-12-12"), Value::Null],
            vec![s("TKT-4005"), s("ACC-1005"), s("SSO login loop for shift leads"), s("Open"), s("High"), s("Ravi Kumar"), s("2026-12-13"), Value::Null],
            vec![s("TKT-4006"), s("ACC-1006"), s("Video preview fails on Safari"), s("In progress"), s("Medium"), s("Leah Wong"), s("2026-12-06"), Value::Null],
            vec![s("TKT-4007"), s("ACC-1007"), s("Connect Snowflake read replica"), s("Open"), s("High"), s("Ravi Kumar"), s("2026-12-11"), Value::Null],
            vec![s("TKT-4008"), s("ACC-1008"), s("Ticket assignment rule not firing"), s("Closed"), s("High"), s("Leah Wong"), s("2026-11-28"), s("2026-12-02")],
            vec![s("TKT-4009"), s("ACC-1008"), s("Weekly digest sent twice"), s("Closed"), s("Low"), s("Ravi Kumar"), s("2026-12-01"), s("2026-12-03")],
            vec![s("TKT-4010"), s("ACC-1004"), s("Cannot add second studio location"), s("Waiting on customer"), s("Low"), s("Leah Wong"), s("2026-12-04"), Value::Null],
            vec![s("TKT-4011"), s("ACC-1002"), s("Driver mobile app crash on scan"), s("Closed"), s("Urgent"), s("Ravi Kumar"), s("2026-11-15"), s("2026-11-17")],
            vec![s("TKT-4012"), s("ACC-1003"), s("Report schedule timezone wrong"), s("In progress"), s("Medium"), s("Leah Wong"), s("2026-12-10"), Value::Null],
            vec![s("TKT-4013"), s("ACC-1006"), s("Brand fonts not applied in embeds"), s("Closed"), s("Low"), s("Ravi Kumar"), s("2026-11-26"), s("2026-11-29")],
            vec![s("TKT-4014"), s("ACC-1007"), s("API rate limit too low for sync"), s("Open"), s("Medium"), s("Leah Wong"), s("2026-12-12"), Value::Null],
            vec![s("TKT-4015"), s("ACC-1001"), s("Export to CSV drops accents"), s("Closed"), s("Low"), s("Ravi Kumar"), s("2026-10-18"), s("2026-10-21")],
            vec![s("TKT-4016"), s("ACC-1002"), s("Add Spanish language to driver app"), s("Waiting on customer"), s("Low"), s("Leah Wong"), s("2026-11-30"), Value::Null],
        ],
        "id",
    );
    let usage = table(
        "Product usage",
        "Sample data. One record per account per week, with active users, sessions, feature events and storage.",
        &["id", "account_id", "week", "active_users", "sessions", "events", "storage_gb"],
        &[
            vec![s("USG-5001"), s("ACC-1001"), s("2026-11-30"), n(48), n(310), n(2400), f(12.5)],
            vec![s("USG-5002"), s("ACC-1001"), s("2026-12-07"), n(52), n(342), n(2610), f(12.9)],
            vec![s("USG-5003"), s("ACC-1001"), s("2026-12-14"), n(55), n(360), n(2780), f(13.1)],
            vec![s("USG-5004"), s("ACC-1002"), s("2026-11-30"), n(210), n(1420), n(9800), f(64.0)],
            vec![s("USG-5005"), s("ACC-1002"), s("2026-12-07"), n(226), n(1510), n(10450), f(66.3)],
            vec![s("USG-5006"), s("ACC-1002"), s("2026-12-14"), n(219), n(1475), n(10120), f(67.8)],
            vec![s("USG-5007"), s("ACC-1003"), s("2026-11-30"), n(140), n(860), n(5100), f(48.2)],
            vec![s("USG-5008"), s("ACC-1003"), s("2026-12-07"), n(132), n(790), n(4720), f(49.0)],
            vec![s("USG-5009"), s("ACC-1003"), s("2026-12-14"), n(118), n(705), n(4180), f(49.4)],
            vec![s("USG-5010"), s("ACC-1004"), s("2026-11-30"), n(12), n(64), n(310), f(1.8)],
            vec![s("USG-5011"), s("ACC-1004"), s("2026-12-07"), n(14), n(71), n(355), f(1.9)],
            vec![s("USG-5012"), s("ACC-1004"), s("2026-12-14"), n(13), n(68), n(340), f(2.0)],
            vec![s("USG-5013"), s("ACC-1005"), s("2026-11-30"), n(305), n(1980), n(13200), f(128.4)],
            vec![s("USG-5014"), s("ACC-1005"), s("2026-12-07"), n(248), n(1610), n(10150), f(129.0)],
            vec![s("USG-5015"), s("ACC-1005"), s("2026-12-14"), n(196), n(1220), n(7400), f(129.6)],
            vec![s("USG-5016"), s("ACC-1006"), s("2026-11-30"), n(64), n(390), n(2200), f(31.5)],
            vec![s("USG-5017"), s("ACC-1006"), s("2026-12-07"), n(61), n(372), n(2080), f(32.0)],
            vec![s("USG-5018"), s("ACC-1006"), s("2026-12-14"), n(58), n(350), n(1960), f(32.2)],
            vec![s("USG-5019"), s("ACC-1007"), s("2026-11-30"), n(88), n(520), n(3900), f(22.0)],
            vec![s("USG-5020"), s("ACC-1007"), s("2026-12-07"), n(96), n(571), n(4250), f(22.7)],
            vec![s("USG-5021"), s("ACC-1007"), s("2026-12-14"), n(101), n(604), n(4490), f(23.1)],
            vec![s("USG-5022"), s("ACC-1008"), s("2026-11-30"), n(172), n(1050), n(6200), f(55.6)],
            vec![s("USG-5023"), s("ACC-1008"), s("2026-12-07"), n(180), n(1102), n(6510), f(56.4)],
            vec![s("USG-5024"), s("ACC-1008"), s("2026-12-14"), n(188), n(1155), n(6830), f(57.2)],
        ],
        "id",
    );
    vec![accounts, contacts, deals, tickets, usage]
}

async fn sample(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM datasets WHERE owner=?1 AND name IN ('Account','Contact','Deal','Ticket','Product usage'))",
            [user],
            |r| r.get(0),
        )?;
        if exists {
            return Err(Error::conflict("The sample SaaS dataset is already loaded."));
        }
        let mut datasets = Vec::new();
        for list in sample_lists() {
            datasets.push(context::save_dataset(conn, user, list, now, None)?);
        }
        let id = |name: &str| -> String {
            datasets
                .iter()
                .find(|d| d["name"] == name)
                .and_then(|d| d["id"].as_str())
                .unwrap_or_default()
                .to_string()
        };
        let (accounts, contacts, deals, tickets, usage) = (
            id("Account"),
            id("Contact"),
            id("Deal"),
            id("Ticket"),
            id("Product usage"),
        );
        let mut edges = Vec::new();
        for (from, label) in [
            (&contacts, "belongs to"),
            (&deals, "belongs to"),
            (&tickets, "belongs to"),
            (&usage, "belongs to"),
        ] {
            edges.push(context::link(
                conn,
                user,
                json!({"fromId": from, "fromField": "account_id", "toId": accounts, "toField": "id", "label": label}),
            )?);
        }
        Ok(Json(json!({"datasets": datasets, "edges": edges})))
    })
    .await
}

// ---------------------------------------------------------------- egress rules

/// A test-only host override, so tests can point a public-looking host name at
/// a local server. Never set outside tests.
#[cfg(test)]
static TEST_HOSTS: std::sync::Mutex<Option<std::collections::HashMap<String, SocketAddr>>> =
    std::sync::Mutex::new(None);

#[cfg(test)]
pub(crate) fn set_test_host(host: &str, addr: SocketAddr) {
    TEST_HOSTS
        .lock()
        .unwrap()
        .get_or_insert_with(Default::default)
        .insert(host.to_string(), addr);
}

#[cfg(test)]
fn test_host(host: &str) -> Option<SocketAddr> {
    TEST_HOSTS.lock().unwrap().as_ref().and_then(|m| m.get(host).copied())
}

#[cfg(test)]
pub(crate) fn clear_test_host(host: &str) {
    if let Some(map) = TEST_HOSTS.lock().unwrap().as_mut() {
        map.remove(host);
    }
}

/// The URL of an OpenAPI document or an MCP endpoint: https only, no user or
/// password in the address, no query and no fragment (so the address can be
/// stored and shown without hiding a secret in it).
fn source_url(raw: &str) -> Outcome<reqwest::Url> {
    let raw = raw.trim();
    if raw.len() > MAX_URL || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(Error::bad("Enter the address on one line, without spaces."));
    }
    let url = reqwest::Url::parse(raw)
        .map_err(|_| Error::bad("Enter a full https address, such as https://api.example.com/openapi.json."))?;
    if url.scheme() != "https" {
        return Err(Error::bad("Use an https address. Plain http is not allowed."));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Error::bad("Enter the address without a user name or password in it."));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(Error::bad("Enter the address without a query or fragment."));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(Error::bad("Enter a full https address, such as https://api.example.com/openapi.json."));
    }
    Ok(url)
}

/// Append one checked query pair to a Remote's call URL.
fn r_url_append(r: &mut Remote, key: &str, text: &str) {
    r.url.query_pairs_mut().append_pair(key, text);
}

struct Remote {
    url: reqwest::Url,
    /// The https address as entered, kept for storage and labels.
    pub_url: String,
    host: String,
    addr: SocketAddr,
    /// True only for a test-only host override pointed at a local server.
    test_http: bool,
}

async fn resolve(host: &str, port: u16, what: &str) -> Outcome<SocketAddr> {
    #[cfg(test)]
    if let Some(addr) = test_host(host) {
        return Ok(addr);
    }
    connectors::checked_addr(what, host, port, false)
        .await
        .map_err(|e| Error::bad_text(e.message()))
}

async fn remote(raw: &str, what: &str) -> Outcome<Remote> {
    let mut url = source_url(raw)?;
    let pub_url = url.as_str().to_string();
    let host = url.host_str().unwrap_or_default().to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let addr = resolve(host.trim_matches(['[', ']']), port, what).await?;
    let test_http = {
        #[cfg(test)]
        {
            test_host(host.trim_matches(['[', ']'])).is_some()
        }
        #[cfg(not(test))]
        {
            false
        }
    };
    if test_http {
        // A local test server speaks plain http; the public https rule was
        // already checked by source_url above.
        let _ = url.set_scheme("http");
    }
    Ok(Remote { url, pub_url, host, addr, test_http })
}

fn client_for(r: &Remote) -> Outcome<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(!r.test_http)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(CALL_TIMEOUT)
        .resolve(&r.host, r.addr)
        .build()
        .map_err(|_| Error::internal())
}

fn token_ok(token: &str) -> Outcome<()> {
    if token.len() > MAX_TOKEN || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::bad("Paste the token without spaces or line breaks."));
    }
    Ok(())
}

async fn body_of(response: reqwest::Response) -> Outcome<(u16, String, Vec<u8>)> {
    let status = response.status().as_u16();
    let kind = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::bad("The server stopped sending the answer."))? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(Error::bad("The answer is larger than 2 MB."));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((status, kind, bytes))
}

fn status_error(status: u16, had_token: bool, what: &str) -> Error {
    match status {
        300..=399 => Error::bad("Redirects are not followed. Enter the final https address."),
        401 | 403 => {
            if had_token {
                Error::bad_text(format!("The {what} refused the token. Check it and try again."))
            } else {
                Error::bad_text(format!("The {what} needs a token. Paste one and try again."))
            }
        }
        404 => Error::bad_text(format!("Nothing was found at this {what} address. Check the address.")),
        _ => Error::bad_text(format!("The {what} refused the request (status {status}).")),
    }
}

/// GET a JSON document under the egress rules. Returns the status and parsed
/// JSON; non-2xx answers become plain errors.
async fn get_json(r: &Remote, token: Option<&str>, what: &str) -> Outcome<Value> {
    get_json_at(r, &r.url, token, what).await
}

async fn get_json_at(r: &Remote, url: &reqwest::Url, token: Option<&str>, what: &str) -> Outcome<Value> {
    let client = client_for(r)?;
    let mut request = client.get(url.clone()).header("accept", "application/json");
    if let Some(t) = token {
        request = request.bearer_auth(t);
    }
    let response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            Error::bad_text(format!("The {what} took too long to answer."))
        } else {
            Error::bad_text(format!("Could not reach the {what}. Check the address and try again."))
        }
    })?;
    let (status, _, bytes) = body_of(response).await?;
    if !(200..300).contains(&status) {
        return Err(status_error(status, token.is_some(), what));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| Error::bad_text(format!("The {what} did not return a JSON document.")))
}

// ---------------------------------------------------------------- OpenAPI

fn deref<'a>(doc: &'a Value, node: &'a Value) -> &'a Value {
    let mut current = node;
    for _ in 0..8 {
        let Some(reference) = current.get("$ref").and_then(Value::as_str) else {
            return current;
        };
        let Some(path) = reference.strip_prefix("#/") else {
            return current;
        };
        let mut next = doc;
        for part in path.split('/') {
            let part = part.replace("~1", "/").replace("~0", "~");
            next = &next[part.as_str()];
        }
        if next.is_null() {
            return current;
        }
        current = next;
    }
    current
}

fn field_type(schema: &Value) -> &'static str {
    match schema["type"].as_str() {
        Some("integer" | "number") => "number",
        Some("boolean") => "boolean",
        _ => "text",
    }
}

fn fields_of(doc: &Value, schema: &Value) -> Vec<Value> {
    let schema = deref(doc, schema);
    let mut fields = Vec::new();
    if let Some(properties) = schema["properties"].as_object() {
        for (name, spec) in properties {
            if fields.len() >= MAX_FIELDS {
                break;
            }
            let spec = deref(doc, spec);
            fields.push(json!({"name": name, "type": field_type(spec)}));
        }
    }
    fields
}

/// Find the list a response schema describes: an array of objects, or an
/// object holding one array of objects (a common list wrapper), including
/// nested wrappers such as `{"data": {"items": [...]}}`.
fn array_of_objects<'a>(doc: &'a Value, schema: &'a Value) -> Option<(Option<String>, &'a Value)> {
    let schema = deref(doc, schema);
    let items_object = |items: &'a Value| {
        let items = deref(doc, items);
        items["type"] == "object" || items.get("properties").is_some_and(Value::is_object)
    };
    if schema["type"] == "array" && schema.get("items").is_some_and(items_object) {
        return Some((None, &schema["items"]));
    }
    if schema["type"] != "object" {
        return None;
    }
    let properties = schema["properties"].as_object()?;
    let mut arrays: Vec<(&String, &Value)> = Vec::new();
    for (name, spec) in properties {
        let spec = deref(doc, spec);
        if spec["type"] == "array" && spec.get("items").is_some_and(items_object) {
            arrays.push((name, &spec["items"]));
        }
    }
    if arrays.len() == 1 {
        let (name, items) = arrays[0];
        return Some((Some(name.clone()), items));
    }
    if arrays.len() > 1 {
        for preferred in ENVELOPE_KEYS {
            if let Some((name, items)) = arrays.iter().find(|(n, _)| n.as_str() == preferred) {
                return Some((Some((*name).clone()), items));
            }
        }
        return None;
    }
    // A nested envelope: one object property that itself holds the list.
    for (name, spec) in properties {
        let spec = deref(doc, spec);
        if spec["type"] == "object"
            && let Some(inner) = spec["properties"].as_object()
        {
            for (child, child_spec) in inner {
                let child_spec = deref(doc, child_spec);
                if child_spec["type"] == "array" && child_spec.get("items").is_some_and(items_object) {
                    return Some((Some(format!("{name}.{child}")), &child_spec["items"]));
                }
            }
        }
    }
    None
}

/// Property names that commonly wrap a list in an API answer, in the order
/// Untl prefers them when an answer holds more than one array.
const ENVELOPE_KEYS: [&str; 9] = ["data", "items", "results", "records", "rows", "values", "nodes", "list", "content"];

/// Every array of objects in a JSON answer, at the top level or one level
/// inside an envelope. The path is "" for a bare array, "data" for a wrapped
/// one and "data.items" for a nested one.
pub fn list_candidates(value: &Value) -> Vec<(String, Vec<Value>)> {
    let mut out = Vec::new();
    let objects = |a: &Vec<Value>| -> Vec<Value> { a.iter().filter(|v| v.is_object()).cloned().collect() };
    match value {
        Value::Array(a) => {
            let objs = objects(a);
            if !objs.is_empty() {
                out.push((String::new(), objs));
            }
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for k in &keys {
                if let Some(a) = map.get(*k).and_then(Value::as_array) {
                    let objs = objects(a);
                    if !objs.is_empty() {
                        out.push(((*k).clone(), objs));
                    }
                }
            }
            for k in &keys {
                if let Some(inner) = map.get(*k).and_then(Value::as_object) {
                    let mut inner_keys: Vec<&String> = inner.keys().collect();
                    inner_keys.sort();
                    for ik in inner_keys {
                        if let Some(a) = inner.get(ik).and_then(Value::as_array) {
                            let objs = objects(a);
                            if !objs.is_empty() {
                                out.push((format!("{k}.{ik}"), objs));
                            }
                        }
                    }
                }
            }
        }
        _ => {}
    }
    out
}

/// The records at an explicit dotted path, if it holds an array of objects.
fn follow_path(value: &Value, path: &str) -> Option<Vec<Value>> {
    let mut current = value;
    for part in path.split('.') {
        current = current.get(part)?;
    }
    let a = current.as_array()?;
    Some(a.iter().filter(|v| v.is_object()).cloned().collect())
}

/// The list Untl reads from an answer: an explicit path, the only list in the
/// answer, or the list under a common envelope key. A plain object with no
/// list at all is one record.
fn pick_list(value: &Value, array_field: Option<&str>) -> Outcome<Vec<Value>> {
    if let Some(path) = array_field.filter(|p| !p.is_empty()) {
        return match follow_path(value, path) {
            Some(items) if !items.is_empty() => Ok(items),
            _ => Err(Error::bad_text(format!("The answer has no list of records at {path}. Pick another path."))),
        };
    }
    let candidates = list_candidates(value);
    if candidates.is_empty() {
        return if value.is_object() {
            Ok(vec![value.clone()])
        } else {
            Err(Error::bad("The answer held no records. Pick another endpoint or tool."))
        };
    }
    if candidates.len() == 1 {
        return Ok(candidates.into_iter().next().unwrap().1);
    }
    for preferred in ENVELOPE_KEYS {
        if let Some((_, items)) = candidates.iter().find(|(p, _)| p == preferred) {
            return Ok(items.clone());
        }
    }
    Err(Error::bad(
        "The answer holds more than one list of records. Pick which one to use.",
    ))
}

/// GET endpoints that return an array of records and can be called with no
/// required arguments.
pub fn list_endpoints(doc: &Value) -> Outcome<Vec<Value>> {
    let paths = doc["paths"]
        .as_object()
        .ok_or_else(|| Error::bad("This document has no paths. Untl reads OpenAPI 3 documents."))?;
    let mut endpoints = Vec::new();
    for (path, item) in paths {
        if endpoints.len() >= MAX_ENDPOINTS {
            break;
        }
        if !path.starts_with('/') || path.contains('{') || path.contains(' ') || path.len() > 300 {
            continue;
        }
        let item = deref(doc, item);
        let Some(operation) = item.get("get").filter(|v| v.is_object()) else {
            continue;
        };
        let mut query: Vec<String> = Vec::new();
        let mut required = false;
        for source in [item.get("parameters"), operation.get("parameters")] {
            for param in source.and_then(Value::as_array).into_iter().flatten() {
                let param = deref(doc, param);
                if param["in"] == "query" {
                    if param["required"] == true {
                        required = true;
                    } else if let Some(name) = param["name"].as_str().filter(|n| !n.is_empty() && n.len() <= 64)
                        && !query.iter().any(|q| q == name)
                    {
                        query.push(name.to_string());
                    }
                }
            }
        }
        if required {
            continue;
        }
        let responses = operation["responses"].as_object();
        let Some(responses) = responses else { continue };
        let response = responses
            .get("200")
            .or_else(|| responses.iter().find(|(k, _)| k.starts_with('2')).map(|(_, v)| v));
        let Some(response) = response else { continue };
        let response = deref(doc, response);
        let schema = response["content"]
            .as_object()
            .and_then(|c| c.iter().find(|(k, _)| k.starts_with("application/json")).map(|(_, v)| v))
            .and_then(|media| media.get("schema"));
        // A document with no response schema (common in real APIs) still
        // lists the endpoint: the live answer is inspected when it is fetched.
        let (array_field, fields) = match schema {
            Some(schema) => match array_of_objects(doc, schema) {
                Some((array_field, items)) => (array_field, fields_of(doc, items)),
                None => continue,
            },
            None => (None, Vec::new()),
        };
        let summary: String = operation["summary"]
            .as_str()
            .or_else(|| operation["description"].as_str())
            .unwrap_or("")
            .chars()
            .filter(|c| !c.is_control())
            .take(140)
            .collect();
        endpoints.push(json!({
            "method": "GET", "path": path, "summary": summary,
            "fields": fields, "arrayField": array_field, "query": query,
        }));
    }
    Ok(endpoints)
}

fn endpoints_signature(endpoints: &[Value]) -> String {
    let mut lines: Vec<String> = endpoints
        .iter()
        .map(|e| {
            let fields: Vec<&str> = e["fields"]
                .as_array()
                .map(|a| a.iter().filter_map(|f| f["name"].as_str()).collect())
                .unwrap_or_default();
            format!("{} {} {}", e["method"].as_str().unwrap_or(""), e["path"].as_str().unwrap_or(""), fields.join(","))
        })
        .collect();
    lines.sort();
    lines.join("\n")
}

fn slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = true;
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('_');
            last_dash = true;
        }
    }
    out.trim_matches('_').chars().take(40).collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UrlIn {
    url: String,
    #[serde(default)]
    token: Option<String>,
}

fn clean_token(raw: Option<String>) -> Outcome<Option<String>> {
    match raw.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
        Some(t) => {
            token_ok(&t)?;
            Ok(Some(t))
        }
        None => Ok(None),
    }
}

async fn connect_openapi(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<UrlIn>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let token = clean_token(input.token)?;
    let r = remote(&input.url, "OpenAPI document").await?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let doc = get_json(&r, token.as_deref(), "OpenAPI document").await?;
    let version = doc["openapi"]
        .as_str()
        .filter(|v| v.starts_with("3."))
        .ok_or_else(|| Error::bad("This is not an OpenAPI 3 document. Untl reads OpenAPI 3 JSON documents."))?
        .to_string();
    let endpoints = list_endpoints(&doc)?;
    if endpoints.is_empty() {
        return Err(Error::bad(
            "No GET endpoints that return a list of records were found. Only GET endpoints returning arrays of objects can be used.",
        ));
    }
    let signature = endpoints_signature(&endpoints);
    let paths: Vec<Value> = endpoints.iter().map(|e| json!({"method": e["method"], "path": e["path"], "fields": e["fields"], "arrayField": e["arrayField"], "query": e["query"], "summary": e["summary"]})).collect();
    let meta = json!({"label": r.host, "url": r.pub_url, "signature": signature, "endpoints": paths});
    let body = json!({"url": r.pub_url, "token": token});
    let label = r.host.clone();
    db.transact(move |conn, now| connectors::save(conn, user, "openapi", &body, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label, "version": version, "endpoints": endpoints})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenApiPick {
    path: String,
    #[serde(default)]
    query: Option<Map<String, Value>>,
    #[serde(default)]
    array_path: Option<String>,
}

async fn preview_openapi(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<OpenApiPick>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let (body, meta) = db
        .transact(move |conn, _| {
            let body = connectors::load(conn, user, "openapi")?
                .ok_or_else(|| Error::bad("Connect the OpenAPI source first."))?;
            let meta = connectors::meta_of(conn, user, "openapi")?.unwrap_or(Value::Null);
            Ok((body, meta))
        })
        .await?;
    let endpoints = meta["endpoints"].as_array().cloned().unwrap_or_default();
    let endpoint = endpoints
        .iter()
        .find(|e| e["path"] == input.path.as_str())
        .ok_or_else(|| Error::bad("Pick an endpoint from the list."))?;
    let mut target = reqwest::Url::parse(meta["url"].as_str().unwrap_or(""))
        .map_err(|_| Error::bad("Connect the OpenAPI source again."))?;
    target.set_path(&input.path);
    target.set_query(None);
    let allowed: Vec<&str> = endpoint["query"]
        .as_array()
        .map(|a| a.iter().filter_map(|q| q.as_str()).collect())
        .unwrap_or_default();
    let mut pairs: Vec<(String, String)> = Vec::new();
    for (key, value) in input.query.iter().flat_map(Map::iter) {
        if !allowed.contains(&key.as_str()) {
            return Err(Error::bad("Only the declared query parameters can be set."));
        }
        let text = match value {
            Value::String(s) => s.clone(),
            Value::Number(_) | Value::Bool(_) => value.to_string(),
            _ => return Err(Error::bad("Query values must be text, numbers or true/false.")),
        };
        if text.len() > 200 || text.chars().any(|c| c.is_control()) {
            return Err(Error::bad("Keep query values short and on one line."));
        }
        pairs.push((key.clone(), text));
    }
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let mut r = remote(target.as_str(), "OpenAPI endpoint").await?;
    // Query values are checked above; add them only after the egress check,
    // so the checked address is the one that is called.
    for (key, text) in &pairs {
        r_url_append(&mut r, key, text);
    }
    let token = body["token"].as_str();
    let value = get_json_at(&r, &r.url, token, "OpenAPI endpoint").await?;
    let origin = format!("{} {}", r.host, input.path);
    let name = slug(input.path.split('/').rfind(|s| !s.is_empty()).unwrap_or("list"));
    let explicit = input.array_path.as_deref().map(str::trim).filter(|p| !p.is_empty());
    if let Some(path) = explicit
        && (path.len() > 200 || path.chars().any(|c| c.is_control()))
    {
        return Err(Error::bad("Pick one of the lists in the answer."));
    }
    let schema_fields: Vec<String> = endpoint["fields"]
        .as_array()
        .map(|a| a.iter().filter_map(|f| f["name"].as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    // The schema's wrapper name is a hint only: if the live answer puts the
    // list elsewhere, look for it under the common envelopes.
    let declared = endpoint["arrayField"].as_str().filter(|p| follow_path(&value, p).is_some());
    if explicit.is_none() {
        let candidates = list_candidates(&value);
        let preferred = ENVELOPE_KEYS.iter().find_map(|k| candidates.iter().find(|(p, _)| p.as_str() == *k));
        if candidates.len() > 1 && preferred.is_none() {
            let choices: Vec<Value> = candidates
                .iter()
                .map(|(path, items)| {
                    let mut fields: Vec<String> = Vec::new();
                    for item in items.iter().take(20) {
                        if let Some(map) = item.as_object() {
                            for key in map.keys() {
                                if fields.len() >= MAX_FIELDS {
                                    break;
                                }
                                if !fields.contains(key) && key.chars().count() <= 100 && !key.chars().any(char::is_control) {
                                    fields.push(key.clone());
                                }
                            }
                        }
                    }
                    json!({"path": path, "count": items.len(), "fields": fields})
                })
                .collect();
            return Ok(Json(json!({
                "choice": choices, "description": endpoint["summary"],
                "origin": origin, "name": name,
            })));
        }
    }
    let array_field = explicit.or(declared);
    // Schema fields are used only when they fit the live rows; a document
    // with no schema (or one that does not match) takes fields from the data.
    let (fields, rows) = match rows_from(&value, array_field, &schema_fields) {
        Ok(pair) => pair,
        Err(_) if explicit.is_none() && declared.is_some() => rows_from(&value, None, &schema_fields)?,
        Err(e) => return Err(e),
    };
    Ok(Json(json!({
        "fields": fields, "rows": rows, "description": endpoint["summary"],
        "origin": origin, "name": name,
    })))
}

// ---------------------------------------------------------------- MCP

/// Tools that clearly change data are not listed: the connect flow picks a
/// read tool. Server annotations are a hint only.
fn read_tool(name: &str, annotations: &Value) -> bool {
    if annotations["readOnlyHint"] == true {
        return true;
    }
    if annotations["readOnlyHint"] == false {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    let verb = lower.split(['_', '-', '.', ':']).next().unwrap_or("");
    !matches!(
        verb,
        "create" | "delete" | "remove" | "update" | "insert" | "drop" | "write" | "send" | "post"
            | "put" | "patch" | "publish" | "deploy" | "archive" | "cancel" | "reset" | "revoke"
            | "terminate" | "close" | "edit" | "modify" | "approve" | "assign" | "enable"
            | "disable" | "register" | "shutdown" | "kill" | "restart" | "add" | "set"
    )
}

fn scalar_type(schema: &Value) -> Option<&'static str> {
    match schema["type"].as_str() {
        Some("string") => Some("text"),
        Some("integer" | "number") => Some("number"),
        Some("boolean") => Some("boolean"),
        _ => None,
    }
}

struct ToolInfo {
    name: String,
    description: String,
    args: Vec<Value>,
    usable: bool,
    read: bool,
}

fn tool_info(tool: &Value) -> Option<ToolInfo> {
    let name = tool["name"].as_str().filter(|n| !n.is_empty() && n.len() <= 128)?.to_string();
    let read = read_tool(&name, &tool["annotations"]);
    let description: String = tool["description"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect();
    let schema = &tool["inputSchema"];
    let required: Vec<&str> = schema["required"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let mut args = Vec::new();
    let mut usable = true;
    if let Some(properties) = schema["properties"].as_object() {
        for (arg, spec) in properties {
            let kind = scalar_type(spec);
            let is_required = required.contains(&arg.as_str());
            if kind.is_none() && is_required {
                usable = false;
            }
            args.push(json!({
                "name": arg, "type": kind.unwrap_or("unsupported"),
                "required": is_required,
                "description": spec["description"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(120).collect::<String>(),
            }));
            if args.len() >= 12 {
                break;
            }
        }
    }
    for r in &required {
        if !args.iter().any(|a| a["name"] == *r) {
            usable = false;
        }
    }
    Some(ToolInfo { name, description, args, usable, read })
}

struct McpClient {
    r: Remote,
    token: Option<String>,
    session: Option<String>,
    version: String,
    next_id: i64,
}

fn sse_answer(body: &[u8], id: i64) -> Option<Value> {
    let text = std::str::from_utf8(body).ok()?;
    for event in text.split("\n\n") {
        let mut data = String::new();
        for line in event.lines() {
            if let Some(rest) = line.strip_prefix("data:") {
                data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
                data.push('\n');
            }
        }
        if data.trim().is_empty() {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(data.trim())
            && value["id"] == json!(id)
            && (value.get("result").is_some() || value.get("error").is_some())
        {
            return Some(value);
        }
    }
    None
}

impl McpClient {
    async fn open(raw: &str, token: Option<String>) -> Outcome<Self> {
        let r = remote(raw, "MCP server").await?;
        let mut client = Self { r, token, session: None, version: MCP_PROTOCOL.to_string(), next_id: 1 };
        let result = client
            .request(
                "initialize",
                json!({
                    "protocolVersion": MCP_PROTOCOL, "capabilities": {},
                    "clientInfo": {"name": "Untl", "version": env!("CARGO_PKG_VERSION")}
                }),
            )
            .await?;
        if let Some(version) = result["protocolVersion"]
            .as_str()
            .filter(|v| !v.is_empty() && v.len() <= 32 && v.bytes().all(|b| b.is_ascii_graphic()))
        {
            client.version = version.to_string();
        }
        client.notify("notifications/initialized").await?;
        Ok(client)
    }

    async fn post(&self, payload: &Value) -> Outcome<(u16, Option<String>, String, Vec<u8>)> {
        let client = client_for(&self.r)?;
        let mut request = client
            .post(self.r.url.clone())
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", &self.version)
            .json(payload);
        if let Some(session) = &self.session {
            request = request.header("mcp-session-id", session);
        }
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.map_err(|e| {
            if e.is_timeout() {
                Error::bad("The MCP server took too long to answer.")
            } else {
                Error::bad("Could not reach the MCP server. Check the address and try again.")
            }
        })?;
        let session = response
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| (0x21..=0x7e).contains(&b)))
            .map(str::to_string);
        let (status, kind, bytes) = body_of(response).await?;
        Ok((status, session, kind, bytes))
    }

    async fn request(&mut self, method: &str, params: Value) -> Outcome<Value> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let (status, session, kind, bytes) = self.post(&payload).await?;
        if let Some(session) = session
            && self.session.is_none()
        {
            self.session = Some(session);
        }
        if !(200..300).contains(&status) {
            return Err(match status {
                300..=399 => Error::bad("Redirects are not followed. Enter the final https address."),
                401 | 403 if self.token.is_some() => Error::bad("The MCP server refused the token. Check it and try again."),
                401 | 403 => Error::bad("The MCP server needs a token. Paste one and try again."),
                404 | 410 => Error::bad("The MCP server session ended. Try again."),
                _ => Error::bad_text(format!("The MCP server refused the request (status {status}).")),
            });
        }
        let message = if kind.starts_with("text/event-stream") {
            sse_answer(&bytes, id).ok_or_else(|| Error::bad("The MCP server sent an unexpected answer."))?
        } else {
            serde_json::from_slice::<Value>(&bytes)
                .map_err(|_| Error::bad("The MCP server did not answer with JSON."))?
        };
        if message.get("error").is_some_and(|e| !e.is_null()) {
            return Err(match message["error"]["code"].as_i64() {
                Some(-32601) => Error::bad("The MCP server does not offer this request."),
                Some(-32602) => Error::bad("The MCP server refused the arguments. Check them and try again."),
                _ => Error::bad("The MCP server refused the request."),
            });
        }
        Ok(message["result"].clone())
    }

    async fn notify(&mut self, method: &str) -> Outcome<()> {
        let payload = json!({"jsonrpc": "2.0", "method": method});
        let (status, _, _, _) = self.post(&payload).await?;
        if !(200..300).contains(&status) {
            return Err(Error::bad("The MCP server refused the connection."));
        }
        Ok(())
    }

    async fn list(&mut self, method: &str, key: &str) -> Outcome<Vec<Value>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..10 {
            let params = match &cursor {
                Some(c) => json!({"cursor": c}),
                None => json!({}),
            };
            let result = self.request(method, params).await?;
            if let Some(items) = result[key].as_array() {
                for item in items {
                    if out.len() >= MAX_TOOLS {
                        break;
                    }
                    out.push(item.clone());
                }
            }
            cursor = result["nextCursor"]
                .as_str()
                .filter(|c| !c.is_empty() && c.len() <= 512)
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        Ok(out)
    }

    async fn close(self) {
        if let Some(session) = self.session
            && let Ok(client) = client_for(&self.r)
        {
            let mut request = client
                .delete(self.r.url.clone())
                .header("mcp-session-id", session)
                .header("mcp-protocol-version", &self.version);
            if let Some(token) = &self.token {
                request = request.bearer_auth(token);
            }
            let _ = request.send().await;
        }
    }
}

async fn mcp_catalogue(client: &mut McpClient) -> Outcome<(Vec<ToolInfo>, Vec<Value>)> {
    let tools = client.list("tools/list", "tools").await?;
    // resources/list is optional: a server without resources answers a JSON-RPC error.
    let resources = client.list("resources/list", "resources").await.unwrap_or_default();
    let infos: Vec<ToolInfo> = tools.iter().filter_map(tool_info).collect();
    Ok((infos, resources))
}

fn mcp_signature(tools: &[ToolInfo]) -> String {
    let mut names: Vec<String> = tools.iter().map(|t| t.name.clone()).collect();
    names.sort();
    names.join("\n")
}

async fn connect_mcp(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<UrlIn>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let token = clean_token(input.token)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let mut client = McpClient::open(&input.url, token.clone()).await?;
    let (infos, resources) = mcp_catalogue(&mut client).await?;
    let label = client.r.host.clone();
    let url = client.r.pub_url.clone();
    client.close().await;
    let tools: Vec<Value> = infos
        .iter()
        .filter(|t| t.read && t.usable)
        .map(|t| json!({"name": t.name, "description": t.description, "args": t.args}))
        .collect();
    if tools.is_empty() && resources.is_empty() {
        return Err(Error::bad(
            "This MCP server lists no read tools that take plain values. Write tools are not used by the connect flow.",
        ));
    }
    let signature = mcp_signature(&infos);
    let listed_resources: Vec<Value> = resources
        .iter()
        .filter_map(|r| {
            Some(json!({
                "uri": r["uri"].as_str()?,
                "name": r["name"].as_str().unwrap_or(""),
                "description": r["description"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(140).collect::<String>(),
            }))
        })
        .take(MAX_TOOLS)
        .collect();
    let meta = json!({"label": label, "url": url, "signature": signature, "tools": tools, "resources": listed_resources});
    let body = json!({"url": url, "token": token});
    let tools_out = tools.clone();
    let resources_out = listed_resources.clone();
    db.transact(move |conn, now| connectors::save(conn, user, "mcp", &body, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label, "tools": tools_out, "resources": resources_out})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct McpPick {
    tool: String,
    #[serde(default)]
    args: Option<Map<String, Value>>,
}

fn mcp_text(result: &Value) -> String {
    result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["type"] == "text")
        .filter_map(|c| c["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

async fn preview_mcp(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<McpPick>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let (mut body, meta) = db
        .transact(move |conn, _| {
            let body = connectors::load(conn, user, "mcp")?.ok_or_else(|| Error::bad("Connect the MCP server first."))?;
            let meta = connectors::meta_of(conn, user, "mcp")?.unwrap_or(Value::Null);
            Ok((body, meta))
        })
        .await?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let mut refreshed = false;
    if body["oauth"].is_object()
        && let Some(next) = mcp_refresh_token(&body, false).await?
    {
        body = next;
        refreshed = true;
    }
    let mut client = match open_mcp_refreshing(&body, false).await {
        Ok((client, next)) => {
            if let Some(next) = next {
                body = next;
                refreshed = true;
            }
            client
        }
        Err(e) => return Err(e),
    };
    if refreshed {
        let body_save = body.clone();
        let meta_save = meta.clone();
        db.transact(move |conn, now| connectors::save(conn, user, "mcp", &body_save, &meta_save, now)).await?;
    }
    let tools = client.list("tools/list", "tools").await?;
    let info = tools
        .iter()
        .filter_map(tool_info)
        .find(|t| t.name == input.tool)
        .ok_or_else(|| Error::bad("Pick a tool from the server's list."))?;
    if !info.read {
        return Err(Error::bad("Only read tools can be used here. Write tools are not called."));
    }
    if !info.usable {
        return Err(Error::bad("This tool needs arguments that are not plain values."));
    }
    let given = input.args.unwrap_or_default();
    let mut arguments = Map::new();
    for arg in &info.args {
        let name = arg["name"].as_str().unwrap_or("");
        match given.get(name) {
            Some(value) => {
                let ok = match value {
                    Value::String(s) => s.len() <= 4000,
                    Value::Number(_) | Value::Bool(_) => true,
                    _ => false,
                };
                if !ok {
                    return Err(Error::bad("Arguments must be text, numbers or true/false."));
                }
                if value.is_null() {
                    if arg["required"] == true {
                        return Err(Error::bad("Fill in the required arguments for this tool."));
                    }
                } else {
                    arguments.insert(name.to_string(), value.clone());
                }
            }
            None if arg["required"] == true => {
                return Err(Error::bad("Fill in the required arguments for this tool."));
            }
            None => {}
        }
    }
    for key in given.keys() {
        if !info.args.iter().any(|a| a["name"] == key.as_str()) {
            return Err(Error::bad("Only the tool's own arguments can be sent."));
        }
    }
    let result = client.request("tools/call", json!({"name": info.name, "arguments": arguments})).await?;
    client.close().await;
    if result["isError"] == true {
        let text: String = mcp_text(&result).chars().filter(|c| !c.is_control()).take(200).collect();
        return Err(Error::bad_text(if text.is_empty() {
            "The tool reported an error.".to_string()
        } else {
            format!("The tool reported an error: {text}")
        }));
    }
    let value = if result["structuredContent"].is_object() || result["structuredContent"].is_array() {
        result["structuredContent"].clone()
    } else {
        let text = mcp_text(&result);
        serde_json::from_str::<Value>(&text)
            .map_err(|_| Error::bad("The tool did not return JSON. Pick a tool whose result is JSON records."))?
    };
    let (fields, rows) = rows_from(&value, None, &[])?;
    Ok(Json(json!({
        "fields": fields, "rows": rows, "description": info.description,
        "origin": format!("MCP tool {}", info.name),
        "name": slug(&info.name),
    })))
}

async fn remove_source(
    State(db): State<Database>,
    h: HeaderMap,
    Path(kind): Path<String>,
) -> Outcome<Json<Value>> {
    if !matches!(kind.as_str(), "openapi" | "mcp") {
        return Err(Error::missing());
    }
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        connectors::remove(conn, user, &kind)?;
        Ok(Json(json!({"ok": true, "at": now})))
    })
    .await
}

// ---------------------------------------------------------------- MCP OAuth

/// Where the browser returns after the authorization server signs the
/// person in. Same base rule as the other OAuth flows.
fn mcp_redirect_uri(h: &HeaderMap) -> String {
    let base = std::env::var("UNTL_OAUTH_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let host = h.get("host").and_then(|v| v.to_str().ok()).unwrap_or("127.0.0.1:4317");
            let scheme = if crate::api::secure(h) { "https" } else { "http" };
            format!("{scheme}://{host}")
        });
    format!("{base}/api/sources/mcp/oauth/callback")
}

fn https_endpoint(raw: &str, what: &str) -> Outcome<reqwest::Url> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 500 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(Error::bad_text(format!("The {what} gave an address Untl cannot use.")));
    }
    let url = reqwest::Url::parse(raw).map_err(|_| Error::bad_text(format!("The {what} gave an address Untl cannot use.")))?;
    if url.scheme() != "https" || url.host_str().is_none_or(str::is_empty) || !url.username().is_empty() || url.password().is_some() {
        return Err(Error::bad_text(format!("The {what} must use an https address.")));
    }
    Ok(url)
}

/// The `resource_metadata` URL a 401 answer points to, if any.
fn resource_metadata_of(header: &str) -> Option<String> {
    let lower = header.to_ascii_lowercase();
    let at = lower.find("resource_metadata=")?;
    let rest = header[at + "resource_metadata=".len()..].trim_start();
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest.find(|c: char| c == ',' || c.is_whitespace()).unwrap_or(rest.len());
        Some(rest[..end].to_string())
    }
}

/// One unauthenticated initialize, to learn whether the server wants OAuth
/// and where its protected resource metadata lives.
async fn mcp_probe(raw: &str) -> Outcome<(u16, Option<String>)> {
    let r = remote(raw, "MCP server").await?;
    let client = client_for(&r)?;
    let response = client
        .post(r.url.clone())
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": MCP_PROTOCOL, "capabilities": {},
            "clientInfo": {"name": "Untl", "version": env!("CARGO_PKG_VERSION")}
        }}))
        .send()
        .await
        .map_err(|_| Error::bad("Could not reach the MCP server. Check the address and try again."))?;
    let status = response.status().as_u16();
    let metadata = response
        .headers()
        .get("www-authenticate")
        .and_then(|v| v.to_str().ok())
        .and_then(resource_metadata_of);
    Ok((status, metadata))
}

async fn fetch_meta(url: &str, what: &str) -> Outcome<Value> {
    let r = remote(url, what).await?;
    get_json(&r, None, what).await
}

async fn post_form(r: &Remote, pairs: &[(&str, &str)], what: &str) -> Outcome<(u16, Value)> {
    let client = client_for(r)?;
    let response = client
        .post(r.url.clone())
        .header("content-type", "application/x-www-form-urlencoded")
        .header("accept", "application/json")
        .body(crate::oauth::form_body(pairs))
        .send()
        .await
        .map_err(|_| Error::bad_text(format!("Could not reach the {what}.")))?;
    let (status, _, bytes) = body_of(response).await?;
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
}

async fn post_json(r: &Remote, body: &Value, what: &str) -> Outcome<(u16, Value)> {
    let client = client_for(r)?;
    let response = client
        .post(r.url.clone())
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .json(body)
        .send()
        .await
        .map_err(|_| Error::bad_text(format!("Could not reach the {what}.")))?;
    let (status, _, bytes) = body_of(response).await?;
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
}

struct McpAuth {
    authorize: String,
    token: String,
    client_id: String,
    client_secret: String,
    resource: String,
    scope: String,
}

/// MCP authorization discovery: protected resource metadata (from the 401
/// answer or the well-known address), authorization server metadata, then
/// dynamic client registration when the server offers it. Every address is
/// fetched under the same egress rules as the MCP server itself.
async fn discover_mcp_auth(url: &str, redirect: &str) -> Outcome<McpAuth> {
    let mcp = source_url(url)?;
    let (status, pointed) = mcp_probe(url).await?;
    if (200..300).contains(&status) {
        return Err(Error::bad("This MCP server does not ask for a sign-in. Use List tools."));
    }
    if !matches!(status, 401 | 403) {
        return Err(Error::bad_text(format!("The MCP server refused the request (status {status}).")));
    }
    let mut resource_meta: Option<Value> = None;
    let mut last_error: Option<Error> = None;
    // Header metadata first, then the well-known addresses (path first, then root).
    let mut candidates: Vec<String> = Vec::new();
    if let Some(raw) = pointed
        && let Ok(u) = https_endpoint(&raw, "MCP server")
        && u.query().is_none()
        && u.fragment().is_none()
    {
        candidates.push(u.to_string());
    }
    let mut well = mcp.clone();
    let path = mcp.path().trim_end_matches('/').to_string();
    if !path.is_empty() {
        well.set_path(&format!("/.well-known/oauth-protected-resource{path}"));
        candidates.push(well.to_string());
    }
    let mut root = mcp.clone();
    root.set_path("/.well-known/oauth-protected-resource");
    root.set_query(None);
    root.set_fragment(None);
    if !candidates.iter().any(|c| *c == root.to_string()) {
        candidates.push(root.to_string());
    }
    for candidate in candidates {
        match fetch_meta(&candidate, "MCP server").await {
            Ok(v) if v.is_object() => {
                resource_meta = Some(v);
                break;
            }
            Ok(_) => {}
            Err(e) => last_error = Some(e),
        }
    }
    let Some(resource_meta) = resource_meta else {
        return Err(last_error.unwrap_or_else(|| {
            Error::bad("This MCP server did not say how to sign in. Paste a bearer token instead.")
        }));
    };
    let resource = resource_meta["resource"].as_str().unwrap_or("");
    if resource.trim_end_matches('/') != mcp.as_str().trim_end_matches('/') {
        return Err(Error::bad("The MCP server's sign-in metadata is for a different address."));
    }
    let issuer = resource_meta["authorization_servers"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| Error::bad("This MCP server did not name an authorization server."))?;
    let issuer_url = https_endpoint(&issuer, "MCP authorization server")?;
    let issuer_trim = issuer.trim_end_matches('/').to_string();
    let issuer_path = issuer_url.path().trim_end_matches('/').to_string();
    let mut rfc = issuer_url.clone();
    rfc.set_query(None);
    rfc.set_fragment(None);
    rfc.set_path(&format!("/.well-known/oauth-authorization-server{issuer_path}"));
    let oidc = format!("{issuer_trim}/.well-known/openid-configuration");
    let mut server_meta: Option<Value> = None;
    for candidate in [rfc.to_string(), oidc] {
        if let Ok(v) = fetch_meta(&candidate, "MCP authorization server").await
            && v.is_object()
        {
            server_meta = Some(v);
            break;
        }
    }
    let Some(server_meta) = server_meta else {
        return Err(Error::bad("Could not read the MCP authorization server's details."));
    };
    let meta_issuer = server_meta["issuer"].as_str().unwrap_or("").trim_end_matches('/');
    if meta_issuer != issuer_trim {
        return Err(Error::bad("The MCP authorization server's details do not match its address."));
    }
    let authorize = https_endpoint(server_meta["authorization_endpoint"].as_str().unwrap_or(""), "MCP authorization server")?;
    let token = https_endpoint(server_meta["token_endpoint"].as_str().unwrap_or(""), "MCP authorization server")?;
    let scope = resource_meta["scopes_supported"]
        .as_array()
        .or_else(|| server_meta["scopes_supported"].as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str())
                .filter(|s| !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_graphic()))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();
    let (client_id, client_secret): (String, String);
    if let Some(register_raw) = server_meta["registration_endpoint"].as_str().filter(|s| !s.is_empty()) {
        let register = https_endpoint(register_raw, "MCP authorization server")?;
        if register.query().is_some() || register.fragment().is_some() {
            return Err(Error::bad("The MCP authorization server gave an unusable registration address."));
        }
        let r = remote(register.as_str(), "MCP authorization server").await?;
        let mut body = json!({
            "client_name": "Untl", "client_uri": "https://untl.fyi",
            "redirect_uris": [redirect], "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"], "token_endpoint_auth_method": "none"
        });
        if !scope.is_empty() {
            body["scope"] = json!(scope);
        }
        let (status, reply) = post_json(&r, &body, "MCP authorization server").await?;
        if !(200..300).contains(&status) {
            return Err(Error::bad("The MCP authorization server refused to register Untl."));
        }
        if !matches!(reply["token_endpoint_auth_method"].as_str(), None | Some("none")) {
            return Err(Error::bad("The MCP authorization server wants a client secret, which Untl cannot keep in a browser sign-in."));
        }
        client_id = reply["client_id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 200 && s.bytes().all(|b| b.is_ascii_graphic()))
            .ok_or_else(|| Error::bad("The MCP authorization server did not return a client id."))?
            .to_string();
        client_secret = reply["client_secret"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 400 && s.bytes().all(|b| b.is_ascii_graphic()))
            .unwrap_or("")
            .to_string();
    } else if let Ok(id) = std::env::var("UNTL_MCP_OAUTH_CLIENT_ID")
        && !id.trim().is_empty()
    {
        client_id = id.trim().to_string();
        client_secret = String::new();
    } else {
        return Err(Error::bad(
            "This MCP server does not offer app registration, so Untl cannot sign in to it yet. Paste a bearer token instead.",
        ));
    }
    Ok(McpAuth {
        authorize: authorize.to_string(),
        token: token.to_string(),
        client_id,
        client_secret,
        resource: mcp.as_str().to_string(),
        scope,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OAuthIn {
    url: String,
}

async fn mcp_oauth_start(State(db): State<Database>, h: HeaderMap, Json(input): Json<OAuthIn>) -> Outcome<Json<Value>> {
    let session = crate::api::session_digest(&h).ok_or_else(Error::signed_out)?;
    let headers = h.clone();
    let user = db.transact(move |conn, _| owner(conn, &headers)).await?;
    let url = source_url(&input.url)?.as_str().to_string();
    connectors::ready()?;
    let redirect = mcp_redirect_uri(&h);
    let callback = reqwest::Url::parse(&redirect).map_err(|_| Error::bad("Use HTTPS to connect an MCP server."))?;
    if callback.scheme() != "https" && !matches!(callback.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
        return Err(Error::bad("Use HTTPS to connect an MCP server."));
    }
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let auth = discover_mcp_auth(&url, &redirect).await?;
    let state = crate::model::token();
    let verifier = crate::oauth::pkce_verifier();
    let mut target = https_endpoint(&auth.authorize, "MCP authorization server")?;
    {
        let mut q = target.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", &auth.client_id)
            .append_pair("redirect_uri", &redirect)
            .append_pair("state", &state)
            .append_pair("code_challenge", &crate::oauth::pkce_challenge(&verifier))
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", &auth.resource);
        if !auth.scope.is_empty() {
            q.append_pair("scope", &auth.scope);
        }
    }
    let sealed = connectors::seal(&json!({
        "client_id": auth.client_id, "client_secret": auth.client_secret, "verifier": verifier,
        "token_endpoint": auth.token, "resource": auth.resource, "url": url,
    }).to_string())?;
    let hash = crate::oauth::state_hash(&state);
    let expires = crate::model::now() + crate::oauth::STATE_MS;
    db.transact(move |conn, now| {
        conn.execute(
            "DELETE FROM oauth_states WHERE expires<=?1 OR (owner=?2 AND provider='mcp')",
            rusqlite::params![now, user],
        )?;
        conn.execute(
            "INSERT INTO oauth_states(state_hash,provider,owner,session,verifier,redirect_uri,expires) VALUES(?1,'mcp',?2,?3,?4,?5,?6)",
            rusqlite::params![hash, user, session, sealed, redirect, expires],
        )?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"url": target.as_str()})))
}

async fn mcp_oauth_callback(State(db): State<Database>, h: HeaderMap, Query(q): Query<crate::oauth::CallbackQuery>) -> Response {
    let result = mcp_oauth_finish(&db, &h, q).await.err().unwrap_or("connected");
    crate::oauth::back("mcp", result)
}

async fn mcp_oauth_finish(db: &Database, h: &HeaderMap, q: crate::oauth::CallbackQuery) -> Result<(), &'static str> {
    let session = crate::api::session_digest(h).ok_or("signin")?;
    let headers = h.clone();
    let workspace = db.transact(move |conn, _| owner(conn, &headers)).await.map_err(|_| "signin")?;
    let state = q.state.ok_or("refused")?;
    let row = crate::oauth::consume(db, crate::oauth::state_hash(&state), "mcp", session, workspace).await?;
    if q.error.is_some() {
        return Err("refused");
    }
    let code = q.code.filter(|c| !c.is_empty()).ok_or("refused")?;
    let saved: Value = serde_json::from_str(&row.verifier).map_err(|_| "expired")?;
    let token_endpoint = saved["token_endpoint"].as_str().ok_or("refused")?;
    let r = remote(token_endpoint, "MCP authorization server").await.map_err(|_| "refused")?;
    let client_id = saved["client_id"].as_str().unwrap_or("");
    let secret = saved["client_secret"].as_str().unwrap_or("");
    let resource = saved["resource"].as_str().unwrap_or("");
    let verifier = saved["verifier"].as_str().unwrap_or("");
    let url = saved["url"].as_str().ok_or("refused")?.to_string();
    let mut pairs: Vec<(&str, &str)> = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("client_id", client_id),
        ("redirect_uri", row.redirect_uri.as_str()),
        ("code_verifier", verifier),
        ("resource", resource),
    ];
    if !secret.is_empty() {
        pairs.push(("client_secret", secret));
    }
    let (status, reply) = post_form(&r, &pairs, "MCP authorization server").await.map_err(|_| "refused")?;
    if !(200..300).contains(&status) {
        return Err("refused");
    }
    let access = reply["access_token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= MAX_TOKEN)
        .ok_or("refused")?
        .to_string();
    let refresh = reply["refresh_token"].as_str().unwrap_or("").to_string();
    let expires_in = reply["expires_in"].as_i64().filter(|n| *n > 0).unwrap_or(3600);
    connectors::ready().map_err(|_| "error")?;
    let _slot = connectors::permit(row.owner).await.map_err(|_| "error")?;
    let mut client = McpClient::open(&url, Some(access.clone())).await.map_err(|_| "refused")?;
    let (infos, resources) = mcp_catalogue(&mut client).await.map_err(|_| "refused")?;
    let label = client.r.host.clone();
    let pub_url = client.r.pub_url.clone();
    client.close().await;
    let tools: Vec<Value> = infos
        .iter()
        .filter(|t| t.read && t.usable)
        .map(|t| json!({"name": t.name, "description": t.description, "args": t.args}))
        .collect();
    let listed_resources: Vec<Value> = resources
        .iter()
        .filter_map(|r| {
            Some(json!({
                "uri": r["uri"].as_str()?,
                "name": r["name"].as_str().unwrap_or(""),
                "description": r["description"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(140).collect::<String>(),
            }))
        })
        .take(MAX_TOOLS)
        .collect();
    if tools.is_empty() && listed_resources.is_empty() {
        return Err("refused");
    }
    let meta = json!({
        "label": label, "url": pub_url, "signature": mcp_signature(&infos),
        "tools": tools, "resources": listed_resources, "auth": "oauth",
    });
    let now = crate::model::now();
    let body = json!({"url": pub_url, "token": access, "oauth": {
        "refresh": refresh, "client_id": client_id, "client_secret": secret,
        "token_endpoint": token_endpoint, "resource": resource, "expires_at": now + expires_in * 1000,
    }});
    let owner_id = row.owner;
    db.transact(move |conn, now| connectors::save(conn, owner_id, "mcp", &body, &meta, now))
        .await
        .map_err(|_| "error")?;
    Ok(())
}

async fn mcp_status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let meta = db.transact(move |conn, _| connectors::meta_of(conn, user, "mcp")).await?;
    Ok(Json(match meta {
        Some(m) => json!({
            "connected": true, "label": m["label"], "url": m["url"],
            "tools": m["tools"].as_array().cloned().unwrap_or_default(),
            "resources": m["resources"].as_array().cloned().unwrap_or_default(),
        }),
        None => json!({"connected": false}),
    }))
}

/// Refresh an OAuth access token for an MCP connection when it is near
/// expiry (or when `force` is set after a refusal). Returns the updated body
/// when a refresh happened. The token endpoint is called under the same
/// egress rules as every other address.
async fn mcp_refresh_token(body: &Value, force: bool) -> Outcome<Option<Value>> {
    let oauth = &body["oauth"];
    let Some(refresh) = oauth["refresh"].as_str().filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let expires_at = oauth["expires_at"].as_i64().unwrap_or(0);
    let now = crate::model::now();
    if !force && expires_at > now + 60_000 {
        return Ok(None);
    }
    let endpoint = oauth["token_endpoint"].as_str().ok_or_else(|| Error::bad("Connect the MCP server again."))?;
    let r = remote(endpoint, "MCP authorization server").await?;
    let client_id = oauth["client_id"].as_str().unwrap_or("");
    let resource = oauth["resource"].as_str().unwrap_or("");
    let secret = oauth["client_secret"].as_str().unwrap_or("");
    let mut pairs: Vec<(&str, &str)> = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh),
        ("client_id", client_id),
        ("resource", resource),
    ];
    if !secret.is_empty() {
        pairs.push(("client_secret", secret));
    }
    let (status, reply) = post_form(&r, &pairs, "MCP authorization server").await?;
    let access = reply["access_token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= MAX_TOKEN && (200..300).contains(&status))
        .ok_or_else(|| Error::bad("The MCP server sign-in expired. Sign in again."))?;
    let mut updated = body.clone();
    updated["token"] = json!(access);
    if let Some(next_refresh) = reply["refresh_token"].as_str().filter(|s| !s.is_empty()) {
        updated["oauth"]["refresh"] = json!(next_refresh);
    }
    let expires_in = reply["expires_in"].as_i64().filter(|n| *n > 0).unwrap_or(3600);
    updated["oauth"]["expires_at"] = json!(now + expires_in * 1000);
    Ok(Some(updated))
}

/// Open the MCP client, refreshing an expired OAuth token first and retrying
/// once when the server refuses the stored token.
async fn open_mcp_refreshing(body: &Value, force: bool) -> Outcome<(McpClient, Option<Value>)> {
    let url = body["url"].as_str().ok_or_else(|| Error::bad("Connect the MCP server again."))?;
    let token = body["token"].as_str().map(str::to_string);
    match McpClient::open(url, token).await {
        Ok(client) => Ok((client, None)),
        Err(e) if body["oauth"].is_object() && (force || e.message().contains("refused the token")) => {
            if let Some(next) = mcp_refresh_token(body, true).await? {
                let url = next["url"].as_str().unwrap_or(url);
                let client = McpClient::open(url, next["token"].as_str().map(str::to_string)).await?;
                Ok((client, Some(next)))
            } else {
                Err(e)
            }
        }
        Err(e) => Err(e),
    }
}

// ---------------------------------------------------------------- rows from JSON

fn flatten(value: &Value) -> Value {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
        Value::String(s) => json!(s.chars().take(MAX_TEXT).collect::<String>()),
        other => {
            let text = other.to_string();
            json!(text.chars().take(500).collect::<String>())
        }
    }
}

fn blank(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.trim().is_empty(),
        _ => false,
    }
}

/// Turn a JSON answer into flat records: an array of objects, an object
/// holding one array of objects (a common list envelope, including nested
/// ones), or one object. Fields come from the schema when given, else from
/// the first rows.
pub fn rows_from(value: &Value, array_field: Option<&str>, schema_fields: &[String]) -> Outcome<(Vec<String>, Vec<Value>)> {
    let items = pick_list(value, array_field)?;
    let mut fields: Vec<String> = schema_fields.iter().take(MAX_FIELDS).cloned().collect();
    if fields.is_empty() {
        for item in items.iter().take(50) {
            if let Some(map) = item.as_object() {
                for key in map.keys() {
                    if fields.len() >= MAX_FIELDS {
                        break;
                    }
                    if !fields.contains(key) && key.chars().count() <= 100 && !key.chars().any(char::is_control) {
                        fields.push(key.clone());
                    }
                }
            }
        }
    }
    if fields.is_empty() {
        return Err(Error::bad("The answer held no fields."));
    }
    let mut rows = Vec::new();
    for item in items.into_iter().take(MAX_ROWS) {
        let mut row = Map::new();
        for field in &fields {
            row.insert(field.clone(), flatten(&item[field.as_str()]));
        }
        if row.values().all(blank) {
            continue;
        }
        rows.push(Value::Object(row));
    }
    if rows.is_empty() {
        return Err(Error::bad("The answer held only empty records."));
    }
    Ok((fields, rows))
}

// ---------------------------------------------------------------- Snowflake database

#[derive(Clone, Debug, PartialEq)]
pub struct SnowCfg {
    pub host: String,
    pub user: String,
    pub password: String,
    pub database: String,
    pub warehouse: String,
    pub role: String,
}

fn parse_snowflake(value: &Value) -> Outcome<SnowCfg> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the Snowflake connection as an object."))?;
    if obj.keys().any(|k| !matches!(k.as_str(), "host" | "user" | "password" | "database" | "warehouse" | "role")) {
        return Err(Error::bad("A Snowflake connection takes host, user, password, database, warehouse and role."));
    }
    let plain = |key: &str, max: usize| -> Option<String> {
        obj.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(|c| c.is_control() || c.is_whitespace()))
            .map(str::to_string)
    };
    let host = plain("host", 253).ok_or_else(|| Error::bad("Enter the Snowflake account host, such as org-account.snowflakecomputing.com."))?;
    let host = connect::base(&host, "snowflake")?;
    let host = host.trim_start_matches("https://").to_string();
    let user = plain("user", 200).ok_or_else(|| Error::bad("Enter the Snowflake user name."))?;
    let password = obj
        .get("password")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 500 && !s.chars().any(char::is_control))
        .ok_or_else(|| Error::bad("Enter the Snowflake password."))?
        .to_string();
    let ident = |s: &str| !s.is_empty() && s.len() <= 255 && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$'));
    let database = plain("database", 255).filter(|d| ident(d))
        .ok_or_else(|| Error::bad("Enter the database name using letters, digits and underscores."))?;
    let warehouse = obj.get("warehouse").and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    let role = obj.get("role").and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    for (name, v) in [("warehouse", &warehouse), ("role", &role)] {
        if !v.is_empty() && !ident(v) {
            return Err(Error::bad_text(format!("Check the {name}: use letters, digits and underscores.")));
        }
    }
    Ok(SnowCfg { host, user, password, database, warehouse, role })
}

fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

/// Run one statement through Snowflake's SQL API with the user's password.
async fn snow_statement(cfg: &SnowCfg, sql: &str) -> Outcome<Value> {
    let addr = resolve(&cfg.host, 443, "database").await?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(25))
        .resolve(&cfg.host, addr)
        .build()
        .map_err(|_| Error::internal())?;
    let auth = b64(format!("{}:{}", cfg.user, cfg.password).as_bytes());
    let root = format!("https://{}/api/v2/statements", cfg.host);
    let mut body = json!({
        "statement": sql, "timeout": 20,
        "parameters": {"DATE_OUTPUT_FORMAT": "YYYY-MM-DD", "TIME_OUTPUT_FORMAT": "HH24:MI:SS.FF9",
            "TIMESTAMP_NTZ_OUTPUT_FORMAT": "YYYY-MM-DD HH24:MI:SS.FF9"},
    });
    if !cfg.warehouse.is_empty() {
        body["warehouse"] = json!(cfg.warehouse);
    }
    if !cfg.role.is_empty() {
        body["role"] = json!(cfg.role);
    }
    let send = |url: String, payload: Option<Value>| {
        let client = client.clone();
        let auth = auth.clone();
        async move {
            let mut request = client
                .post(url)
                .header("authorization", format!("Basic {auth}"))
                .header("content-type", "application/json")
                .header("accept", "application/json");
            if let Some(payload) = payload {
                request = request.json(&payload);
            }
            let response = request.send().await.map_err(|_| Error::bad("Could not reach Snowflake. Check the account host."))?;
            let status = response.status().as_u16();
            let (_, _, bytes) = body_of(response).await?;
            let data: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            Ok::<_, Error>((status, data))
        }
    };
    let mut url = root.clone();
    let mut payload = Some(body);
    for _ in 0..10 {
        let (status, data) = send(url.clone(), payload.take()).await?;
        if status == 200 {
            return Ok(data);
        }
        if matches!(status, 202 | 429)
            && let Some(handle) = data["statementHandle"]
                .as_str()
                .filter(|h| !h.is_empty() && h.len() <= 256 && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        {
            url = format!("{root}/{handle}");
            sleep(Duration::from_secs(1)).await;
            continue;
        }
        if matches!(status, 401 | 403) {
            return Err(Error::bad("Snowflake refused the sign-in. Check the user name and password."));
        }
        if status == 404 {
            return Err(Error::bad("Snowflake did not find this account host. Check the address."));
        }
        return Err(Error::bad("Snowflake refused the request. Check the user's read access and warehouse."));
    }
    Err(Error::bad("Snowflake took too long to answer. Try again."))
}

async fn snow_schema(cfg: &SnowCfg) -> Outcome<Value> {
    let sql = format!(
        "SELECT table_schema, table_name, column_name FROM \"{}\".INFORMATION_SCHEMA.COLUMNS ORDER BY table_schema, table_name, ordinal_position",
        cfg.database
    );
    let data = snow_statement(cfg, &sql).await?;
    let rows = data["data"].as_array().ok_or_else(|| Error::bad("Snowflake returned an unexpected schema result."))?;
    let mut tables: Vec<(String, Vec<String>)> = Vec::new();
    for row in rows {
        let cells = row.as_array().ok_or_else(|| Error::bad("Snowflake returned an unexpected schema result."))?;
        let (schema, table, column) = (
            cells.first().and_then(Value::as_str).unwrap_or(""),
            cells.get(1).and_then(Value::as_str).unwrap_or(""),
            cells.get(2).and_then(Value::as_str).unwrap_or(""),
        );
        if table.is_empty() || column.is_empty() {
            continue;
        }
        let name = format!("{schema}.{table}");
        if let Some(entry) = tables.iter_mut().find(|(t, _)| *t == name) {
            if entry.1.len() < 80 {
                entry.1.push(column.to_string());
            }
        } else if tables.len() < 100 {
            tables.push((name, vec![column.to_string()]));
        } else {
            break;
        }
    }
    Ok(json!(tables
        .into_iter()
        .map(|(table, columns)| json!({"table": table, "columns": columns}))
        .collect::<Vec<_>>()))
}

async fn put_snowflake(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if body.get("remove").and_then(Value::as_bool) == Some(true) {
        return db
            .transact(move |conn, now| connectors::remove(conn, user, "snowflake").map(|_| Json(json!({"ok": true, "at": now}))))
            .await;
    }
    let cfg = parse_snowflake(&body)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    snow_statement(&cfg, "SELECT 1").await?;
    let schema = snow_schema(&cfg).await?;
    let tables = schema.as_array().map(Vec::len).unwrap_or(0);
    let stored = json!({"host": cfg.host, "user": cfg.user, "password": cfg.password, "database": cfg.database, "warehouse": cfg.warehouse, "role": cfg.role});
    let meta = json!({"label": cfg.host, "schema": schema});
    let label = cfg.host.clone();
    db.transact(move |conn, now| connectors::save(conn, user, "snowflake", &stored, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label, "tables": tables})))
}

// ---------------------------------------------------------------- health

const HEALTH_NAMES: [(&str, &str); 21] = [
    ("postgres", "Postgres"),
    ("snowflake", "Snowflake"),
    ("http", "HTTP API"),
    ("jira", "Jira"),
    ("openapi", "OpenAPI source"),
    ("mcp", "MCP server"),
    ("github", "GitHub"),
    ("slack", "Slack"),
    ("fireflies", "Fireflies calls"),
    ("hubspot", "HubSpot"),
    ("salesforce", "Salesforce"),
    ("zendesk", "Zendesk"),
    ("intercom", "Intercom"),
    ("stripe", "Stripe"),
    ("linear", "Linear"),
    ("notion", "Notion"),
    ("airtable", "Airtable"),
    ("mysql", "MySQL"),
    ("bigquery", "BigQuery"),
    ("posthog", "PostHog"),
    ("gong", "Gong"),
];

/// The tables of the saved MySQL connection, so the list card can offer them.
async fn mysql_tables(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let meta = connectors::meta_of(conn, user, "mysql")?
            .ok_or_else(|| Error::bad("Connect MySQL first."))?;
        let tables = meta["tables"].as_array().cloned().unwrap_or_default();
        Ok(Json(json!({"tables": tables})))
    })
    .await
}

fn entry(kind: &str, status: &str, label: &str, detail: &str) -> Value {
    let name = HEALTH_NAMES.iter().find(|(k, _)| *k == kind).map(|(_, n)| *n).unwrap_or(kind);
    json!({"id": kind, "name": name, "status": status, "label": label, "detail": detail})
}

/// A CError message that carries an HTTP status, such as the HTTP connector's
/// "The API refused (status 401): ...".
fn refused_status(message: &str) -> Option<u16> {
    let start = message.find("(status ")? + "(status ".len();
    let digits: String = message[start..].chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

async fn check_postgres(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("postgres", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let Some(cfg) = connectors::parse_pg(&body).ok() else {
        return entry("postgres", "failing", label, "The saved connection could not be read. Connect it again.");
    };
    match connectors::pg_probe(&cfg).await {
        Ok(schema) => {
            if meta["schema"].is_array() && meta["schema"] != schema {
                entry("postgres", "schema_changed", label, "The tables or columns changed. Connect it again to refresh the schema.")
            } else {
                let n = schema.as_array().map(Vec::len).unwrap_or(0);
                entry("postgres", "ok", label, &format!("{n} tables"))
            }
        }
        Err("expired") => entry("postgres", "expired", label, "The database refused the user. Check the password or grant."),
        Err(_) => entry("postgres", "failing", label, "Could not reach the database."),
    }
}

async fn check_snowflake(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("snowflake", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let Some(cfg) = parse_snowflake(&body).ok() else {
        return entry("snowflake", "failing", label, "The saved connection could not be read. Connect it again.");
    };
    if let Err(e) = snow_statement(&cfg, "SELECT 1").await {
        let text = e.message();
        let status = if text.contains("refused the sign-in") { "expired" } else { "failing" };
        return entry("snowflake", status, label, text);
    }
    match snow_schema(&cfg).await {
        Ok(schema) => {
            if meta["schema"].is_array() && meta["schema"] != schema {
                entry("snowflake", "schema_changed", label, "The tables or columns changed. Connect it again to refresh the schema.")
            } else {
                let n = schema.as_array().map(Vec::len).unwrap_or(0);
                entry("snowflake", "ok", label, &format!("{n} tables"))
            }
        }
        Err(_) => entry("snowflake", "failing", label, "Snowflake could not list the schema."),
    }
}

async fn check_http(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("http", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let Ok(cfg) = connectors::parse_http(&body) else {
        return entry("http", "failing", label, "The saved connection could not be read. Connect it again.");
    };
    let declared: Vec<Value> = cfg
        .endpoints
        .iter()
        .map(|e| json!({"name": e.name, "method": e.method, "path": e.path, "params": e.params}))
        .collect();
    if meta["endpoints"].is_array() && meta["endpoints"] != json!(declared) {
        return entry("http", "schema_changed", label, "The declared endpoints changed. Save the connection again.");
    }
    let Some(endpoint) = cfg.endpoints.iter().find(|e| e.method == "GET" && e.params.is_empty()) else {
        return entry("http", "ok", label, "Saved. No read endpoint to check live.");
    };
    match connectors::http_rows(&cfg, &endpoint.name, &[]).await {
        Ok(_) => entry("http", "ok", label, "The read endpoint answered."),
        Err(e) => {
            let message = e.message();
            match refused_status(&message) {
                Some(401 | 403) => entry("http", "expired", label, "The API refused the saved key. Check it and connect again."),
                _ => entry("http", "failing", label, "The read endpoint did not answer."),
            }
        }
    }
}

async fn check_jira(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("jira", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let Some(cfg) = connectors::parse_jira(&body).ok() else {
        return entry("jira", "failing", label, "The saved connection could not be read. Connect it again.");
    };
    match connectors::jira_probe(&cfg).await {
        Ok(()) => entry("jira", "ok", label, "Signed in."),
        Err("expired") => entry("jira", "expired", label, "Jira refused the token. Check it and connect again."),
        Err(_) => entry("jira", "failing", label, "Could not reach Jira."),
    }
}

async fn check_openapi(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("openapi", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let url = body["url"].as_str().unwrap_or("");
    let token = body["token"].as_str();
    let Ok(r) = remote(url, "OpenAPI document").await else {
        return entry("openapi", "failing", label, "The saved address is no longer valid.");
    };
    match get_json(&r, token, "OpenAPI document").await {
        Ok(doc) => match list_endpoints(&doc) {
            Ok(endpoints) if endpoints_signature(&endpoints) == meta["signature"].as_str().unwrap_or("") => {
                entry("openapi", "ok", label, &format!("{} list endpoints", endpoints.len()))
            }
            Ok(_) => entry("openapi", "schema_changed", label, "The document changed. Check the source again."),
            Err(_) => entry("openapi", "failing", label, "The document is no longer OpenAPI 3."),
        },
        Err(e) => {
            let text = e.message();
            if text.contains("refused the token") || text.contains("needs a token") {
                entry("openapi", "expired", label, "The server refused the token. Check it and connect again.")
            } else {
                entry("openapi", "failing", label, "Could not read the OpenAPI document.")
            }
        }
    }
}

async fn check_mcp(body: Option<Value>, meta: Option<Value>) -> Value {
    let (Some(body), Some(meta)) = (body, meta) else {
        return entry("mcp", "missing", "", "");
    };
    let label = meta["label"].as_str().unwrap_or("");
    let url = body["url"].as_str().unwrap_or("");
    let token = body["token"].as_str().map(str::to_string);
    let mut client = match McpClient::open(url, token).await {
        Ok(client) => client,
        Err(e) => {
            let text = e.message();
            if text.contains("refused the token") || text.contains("needs a token") {
                return entry("mcp", "expired", label, "The server refused the token. Check it and connect again.");
            }
            return entry("mcp", "failing", label, "Could not reach the MCP server.");
        }
    };
    let tools = client.list("tools/list", "tools").await;
    client.close().await;
    match tools {
        Ok(tools) => {
            let infos: Vec<ToolInfo> = tools.iter().filter_map(tool_info).collect();
            if mcp_signature(&infos) == meta["signature"].as_str().unwrap_or("") {
                entry("mcp", "ok", label, &format!("{} tools", infos.len()))
            } else {
                entry("mcp", "schema_changed", label, "The server's tools changed. Check the source again.")
            }
        }
        Err(e) => {
            let text = e.message();
            if text.contains("refused the token") || text.contains("needs a token") {
                entry("mcp", "expired", label, "The server refused the token. Check it and connect again.")
            } else {
                entry("mcp", "failing", label, "The MCP server did not list its tools.")
            }
        }
    }
}

async fn health(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let saved = db
        .transact(move |conn, _| {
            let mut out = std::collections::HashMap::new();
            for kind in ["postgres", "snowflake", "http", "jira", "openapi", "mcp"] {
                out.insert(kind, (connectors::load(conn, user, kind)?, connectors::meta_of(conn, user, kind)?));
            }
            let github: Option<String> = conn
                .query_row("SELECT login FROM hand_links WHERE owner=?1", [user], |r| r.get(0))
                .optional()?;
            let mut lists = std::collections::HashMap::new();
            for kind in ["fireflies", "slack"] {
                lists.insert(kind, connectors::meta_of(conn, user, kind)?);
            }
            for (kind, _) in crate::inbound_extra::SOURCES {
                lists.insert(kind, connectors::meta_of(conn, user, kind)?);
            }
            Ok((out, github, lists))
        })
        .await?;
    let (mut saved, github, lists) = saved;
    let take = |kind: &'static str,
                saved: &mut std::collections::HashMap<&'static str, (Option<Value>, Option<Value>)>| {
        saved.remove(kind).unwrap_or((None, None))
    };
    let (pg_body, pg_meta) = take("postgres", &mut saved);
    let (sf_body, sf_meta) = take("snowflake", &mut saved);
    let (http_body, http_meta) = take("http", &mut saved);
    let (jira_body, jira_meta) = take("jira", &mut saved);
    let (oa_body, oa_meta) = take("openapi", &mut saved);
    let (mcp_body, mcp_meta) = take("mcp", &mut saved);
    let mcp_body = match mcp_body {
        Some(b) if b["oauth"].is_object() => match mcp_refresh_token(&b, false).await {
            Ok(Some(next)) => {
                let meta_save = mcp_meta.clone().unwrap_or(Value::Null);
                let next_save = next.clone();
                let _ = db
                    .transact(move |conn, now| connectors::save(conn, user, "mcp", &next_save, &meta_save, now))
                    .await;
                Some(next)
            }
            _ => Some(b),
        },
        other => other,
    };
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let checks = async {
        tokio::join!(
            check_postgres(pg_body, pg_meta),
            check_snowflake(sf_body, sf_meta),
            check_http(http_body, http_meta),
            check_jira(jira_body, jira_meta),
            check_openapi(oa_body, oa_meta),
            check_mcp(mcp_body, mcp_meta),
        )
    };
    let (postgres, snowflake, http, jira, openapi, mcp) = timeout(Duration::from_secs(40), checks)
        .await
        .unwrap_or_else(|_| {
            (
                entry("postgres", "failing", "", "The check took too long."),
                entry("snowflake", "failing", "", "The check took too long."),
                entry("http", "failing", "", "The check took too long."),
                entry("jira", "failing", "", "The check took too long."),
                entry("openapi", "failing", "", "The check took too long."),
                entry("mcp", "failing", "", "The check took too long."),
            )
        });
    let github = match github {
        Some(login) => entry("github", "ok", &format!("@{login}"), "Connected."),
        None => entry("github", "missing", "", ""),
    };
    let mut sources = vec![postgres, snowflake, http, jira, openapi, mcp, github];
    let mut kinds: Vec<&str> = vec!["slack", "fireflies"];
    for (kind, _) in crate::inbound_extra::SOURCES {
        kinds.push(kind);
    }
    for kind in kinds {
        let detail = if kind == "slack" {
            "Saved. Checked when messages are pulled."
        } else {
            "Saved. Checked when records are pulled."
        };
        sources.push(match lists.get(kind).and_then(Option::as_ref) {
            Some(meta) => entry(kind, "ok", meta["label"].as_str().unwrap_or(""), detail),
            None => entry(kind, "missing", "", ""),
        });
    }
    Ok(Json(json!({"sources": sources})))
}

#[cfg(test)]
#[path = "sources_tests.rs"]
mod tests;
