// An app on the owner's own subdomain, with end-user sign-in.
//
// The owner connects one hostname to one running link app from Studio. Hosted,
// the runtime keeps the mapping and serves the host only after the TXT proof
// matches; the operator adds the certificate and the API Gateway mapping.
// On an own server (self-hosted, behind the owner's proxy) the mapping is a
// row here and this server serves the host itself, with no AWS call.
//
// End users sign in with an email and a six-digit code. A session is bound to
// one app, one host and one connection, and the app sees the person's stable
// id and email. Every other path on a connected host is a 404.
use crate::{
    api::{self, Error, Outcome},
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use subtle::ConstantTimeEq;

const CODE_MS: i64 = 10 * 60 * 1000;
const CODE_TRIES: i64 = 5;
const SESSION_MS: i64 = 7 * 24 * 3600 * 1000;
const DOMAIN_LIMIT: i64 = 3;
const PLAN_EMAILS: usize = 200;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS site_domains (
        host TEXT PRIMARY KEY, app TEXT NOT NULL UNIQUE, owner INTEGER NOT NULL REFERENCES owners(id),
        created INTEGER NOT NULL, nonce TEXT NOT NULL, sign_in TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS site_domains_owner ON site_domains(owner);
        CREATE TABLE IF NOT EXISTS site_users (
        app TEXT NOT NULL, email TEXT NOT NULL, id TEXT NOT NULL,
        first INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(app,email));
        CREATE TABLE IF NOT EXISTS site_codes (
        app TEXT NOT NULL, email TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL, PRIMARY KEY(app,email));
        CREATE TABLE IF NOT EXISTS site_sessions (
        digest BLOB PRIMARY KEY, app TEXT NOT NULL, host TEXT NOT NULL, nonce TEXT NOT NULL,
        user TEXT NOT NULL, email TEXT NOT NULL, expires INTEGER NOT NULL);",
    )?;
    Ok(())
}

fn labels(host: &str) -> bool {
    host.split('.').all(|label| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// A dedicated public hostname for one app: no untl.fyi name, no IP address,
/// no wildcard, no port. A pasted origin is accepted and trimmed.
pub fn hostname(raw: &str) -> Outcome<String> {
    let value = raw.trim().to_ascii_lowercase();
    let value = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
        .unwrap_or(&value)
        .trim_end_matches('/');
    let parts: Vec<&str> = value.split('.').collect();
    if value.len() > 245
        || parts.len() < 3
        || !labels(value)
        || !parts
            .last()
            .is_some_and(|t| t.len() >= 2 && t.bytes().all(|b| b.is_ascii_lowercase()))
        || value == "untl.fyi"
        || value.ends_with(".untl.fyi")
    {
        return Err(Error::bad(
            "Use a subdomain you own, such as support.example.com. Untl addresses, IP addresses, ports and wildcards are not allowed.",
        ));
    }
    Ok(value.to_owned())
}

fn email_address(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    let (user, domain) = email.split_once('@')?;
    (email.len() <= 254
        && !user.is_empty()
        && !domain.contains('@')
        && domain.split('.').count() >= 2
        && labels(domain)
        && !email.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then_some(email)
}

/// Who may sign in: anyone with an email, listed emails, or one email domain.
/// The same shape is stored here and sent to the runtime.
fn sign_in_plan(input: &Value) -> Outcome<Value> {
    let bad = || Error::bad("Choose who can sign in.");
    match input["mode"].as_str() {
        Some("open") => Ok(json!({"mode":"open"})),
        Some("domain") => {
            let domain = input["domain"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .trim_start_matches('@')
                .to_ascii_lowercase();
            if domain.len() > 253 || domain.split('.').count() < 2 || !labels(&domain) {
                return Err(Error::bad("Enter an email domain such as example.com."));
            }
            Ok(json!({"mode":"domain","domain":domain}))
        }
        Some("emails") => {
            let list = input["emails"].as_array().ok_or_else(bad)?;
            let mut emails: Vec<String> = Vec::new();
            for item in list {
                let email = item
                    .as_str()
                    .and_then(email_address)
                    .ok_or_else(|| Error::bad("Check each email in the list."))?;
                if !emails.contains(&email) {
                    emails.push(email);
                }
            }
            if emails.is_empty() || emails.len() > PLAN_EMAILS {
                return Err(Error::bad("List from 1 to 200 emails."));
            }
            Ok(json!({"mode":"emails","emails":emails}))
        }
        _ => Err(bad()),
    }
}

fn sign_in_allows(plan: &Value, email: &str) -> bool {
    match plan["mode"].as_str() {
        Some("open") => true,
        Some("domain") => plan["domain"]
            .as_str()
            .is_some_and(|d| email.rsplit_once('@').is_some_and(|(_, at)| at == d)),
        Some("emails") => plan["emails"]
            .as_array()
            .is_some_and(|list| list.iter().any(|e| e.as_str() == Some(email))),
        _ => false,
    }
}

// --- Owner side: one request shape on the existing /api/apps/{id}/domain path ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SiteChange {
    method: String,
    hostname: String,
    #[serde(default)]
    sign_in: Option<Value>,
}

/// What Studio shows for a connected address. Hosted, the operator adds the
/// certificate and routing records and the final status.
fn local_view(host: &str, plan: &Value) -> Value {
    json!({"site":{"host":host,"plan":plan,"status":"live","local":true,"records":[]}})
}

/// The owner's address for one app, if any, for the app's owner view.
pub fn summary(conn: &Connection, app: &str) -> Outcome<Option<Value>> {
    Ok(conn
        .query_row(
            "SELECT host,sign_in FROM site_domains WHERE app=?1",
            [app],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
        .map(|(host, plan)| {
            json!({"host":host,"plan":serde_json::from_str::<Value>(&plan).unwrap_or(Value::Null)})
        }))
}

pub async fn change(db: &Database, h: HeaderMap, id: String, change: SiteChange) -> Outcome<Value> {
    if !matches!(
        change.method.as_str(),
        "attach" | "signin" | "status" | "detach"
    ) {
        return Err(Error::bad("Choose Connect, Check, Save or Remove."));
    }
    let host = hostname(&change.hostname)?;
    // A connected host shadows everything else on it, so never the Studio's
    // own address: the one this request came to, or one the operator lists.
    let studio_hosts = std::env::var("UNTL_STUDIO_HOSTS").unwrap_or_default();
    if change.method == "attach"
        && (request_host(&h).as_deref() == Some(host.as_str())
            || studio_hosts
                .split(',')
                .any(|name| name.trim().eq_ignore_ascii_case(&host)))
    {
        return Err(Error::bad(
            "Use a subdomain that only this app serves, not the Studio address.",
        ));
    }
    let plan = match change.method.as_str() {
        "attach" | "signin" => sign_in_plan(change.sign_in.as_ref().unwrap_or(&Value::Null))?,
        _ => Value::Null,
    };
    let local = api::own_server();
    let (method, key, wanted) = (change.method.clone(), id.clone(), host.clone());
    // Owner, app and limits first. Nothing is created when any check fails.
    db.transact(move |conn, now| {
        let user = api::owner(conn, &h)?;
        let held: Option<(String, i64)> = conn
            .query_row(
                "SELECT app,owner FROM site_domains WHERE host=?1",
                [&wanted],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let row: Option<(Option<String>, String, Option<i64>, i64)> = conn
            .query_row(
                "SELECT access,snapshot,closed,deadline FROM custom_apps WHERE id=?1 AND owner=?2",
                params![key, user],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((access, snapshot, closed, deadline)) = row else {
            return Err(Error::missing());
        };
        if method == "detach" || method == "status" {
            if held.as_ref().is_none_or(|(app, _)| *app != key) {
                return Err(Error::missing());
            }
            return Ok(());
        }
        let assigned =
            serde_json::from_str::<Value>(&snapshot).is_ok_and(|s| s["accessPlan"].is_object());
        if assigned {
            return Err(Error::bad(
                "Apps for chosen people use their reviewed address.",
            ));
        }
        if access.is_none() || closed.is_some() || deadline <= now {
            return Err(Error::gone());
        }
        if local
            && conn
                .query_row("SELECT 1 FROM deployments WHERE id=?1", [&key], |_| Ok(()))
                .optional()?
                .is_some()
        {
            return Err(Error::bad(
                "This app runs on the cloud runtime. Connect its address from the hosted Studio.",
            ));
        }
        if let Some((app, _)) = &held
            && *app != key
        {
            return Err(Error::conflict(
                "This address is connected to another app. Remove it there first.",
            ));
        }
        if method == "signin" {
            if held.is_none() {
                return Err(Error::missing());
            }
            return Ok(());
        }
        let current: Option<String> = conn
            .query_row("SELECT host FROM site_domains WHERE app=?1", [&key], |r| {
                r.get(0)
            })
            .optional()?;
        if current.is_some_and(|other| other != wanted) {
            return Err(Error::conflict(
                "Remove this app's current address before you connect another.",
            ));
        }
        if held.is_none() {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM site_domains WHERE owner=?1",
                [user],
                |r| r.get(0),
            )?;
            if count >= DOMAIN_LIMIT {
                return Err(Error::limit(
                    "You can connect 3 addresses. Remove one to add another.",
                    "site_domain_limit",
                ));
            }
        }
        Ok(())
    })
    .await?;

    if local {
        let (method, key, host, plan) = (change.method, id, host, plan);
        return db
            .transact(move |conn, now| {
                let user = app_owner(conn, &key)?;
                match method.as_str() {
                    "attach" => {
                        conn.execute(
                            "INSERT INTO site_domains(host,app,owner,created,nonce,sign_in) VALUES(?1,?2,?3,?4,?5,?6)
                             ON CONFLICT(host) DO UPDATE SET sign_in=excluded.sign_in",
                            params![host, key, user, now, token(), plan.to_string()],
                        )?;
                    }
                    "signin" => {
                        conn.execute(
                            "UPDATE site_domains SET sign_in=?1 WHERE host=?2 AND app=?3",
                            params![plan.to_string(), host, key],
                        )?;
                    }
                    "detach" => {
                        release(conn, &host)?;
                        return Ok(json!({"site":{"host":host,"removed":true}}));
                    }
                    _ => {}
                }
                let plan: String = conn.query_row(
                    "SELECT sign_in FROM site_domains WHERE host=?1",
                    [&host],
                    |r| r.get(0),
                )?;
                Ok(local_view(&host, &serde_json::from_str(&plan)?))
            })
            .await;
    }

    // Hosted: the runtime owns the mapping across every workspace. The
    // operator reads `site` from this answer and does the AWS work.
    let op = if change.method == "status" {
        "verify"
    } else {
        change.method.as_str()
    };
    let reply = crate::cloud::invoke(
        "untl-runtime-v1",
        json!({"op":"site","id":id,"host":host,"method":op,"plan":plan}),
    )
    .await?;
    if reply["ok"] != true {
        return Err(match reply["status"].as_u64() {
            Some(409) => {
                Error::conflict("This address is connected to another app. Remove it there first.")
            }
            Some(404) => Error::missing(),
            Some(410) => Error::gone(),
            Some(503) => Error::site_unavailable(),
            _ => Error::bad("Could not update the address. Check it and try again."),
        });
    }
    let result = reply["result"].clone();
    let (method, key, host2, stored) = (
        change.method.clone(),
        id.clone(),
        host.clone(),
        result.clone(),
    );
    db.transact(move |conn, now| {
        let user = app_owner(conn, &key)?;
        match method.as_str() {
            "detach" => release(conn, &host2)?,
            "attach" | "signin" => {
                conn.execute(
                    "INSERT INTO site_domains(host,app,owner,created,nonce,sign_in) VALUES(?1,?2,?3,?4,'',?5)
                     ON CONFLICT(host) DO UPDATE SET sign_in=excluded.sign_in",
                    params![host2, key, user, now, stored["plan"].to_string()],
                )?;
            }
            _ => {}
        }
        Ok(())
    })
    .await?;
    if change.method == "detach" {
        return Ok(json!({"site":{"host":host,"removed":true,"appId":id}}));
    }
    let txt = &result["txt"];
    Ok(json!({"site":{
        "host":host, "appId":id, "plan":result["plan"], "active":result["active"],
        "status": if result["active"] == true { "live" } else { "dns" },
        "records":[{"type":"TXT","name":txt["name"],"value":txt["value"]}],
    }}))
}

fn app_owner(conn: &Connection, id: &str) -> Outcome<i64> {
    Ok(
        conn.query_row("SELECT owner FROM custom_apps WHERE id=?1", [id], |r| {
            r.get(0)
        })?,
    )
}

/// Remove the mapping and every session it granted. The next request on the
/// host is a 404.
fn release(conn: &Connection, host: &str) -> Outcome<()> {
    conn.execute("DELETE FROM site_domains WHERE host=?1", [host])?;
    conn.execute("DELETE FROM site_sessions WHERE host=?1", [host])?;
    Ok(())
}

// --- Serving a connected host on an own server ---

#[derive(Clone)]
pub struct Site {
    host: String,
    app: String,
    nonce: String,
    plan: Value,
}

fn request_host(h: &HeaderMap) -> Option<String> {
    let raw = h.get(header::HOST)?.to_str().ok()?.to_ascii_lowercase();
    let host = raw.split(':').next()?.to_owned();
    (!host.is_empty()).then_some(host)
}

fn site_row(conn: &Connection, host: &str) -> Outcome<Option<Site>> {
    Ok(conn
        .query_row(
            "SELECT app,nonce,sign_in FROM site_domains WHERE host=?1 AND nonce<>''",
            [host],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?
        .map(|(app, nonce, plan)| Site {
            host: host.to_owned(),
            app,
            nonce,
            plan: serde_json::from_str(&plan).unwrap_or(Value::Null),
        }))
}

/// The connected site for this request's Host, on an own server only. The
/// hosted Studio never serves a custom host: the runtime does.
pub async fn mapped(db: &Database, h: &HeaderMap) -> Option<Site> {
    if !api::own_server() {
        return None;
    }
    let host = request_host(h)?;
    db.transact(move |conn, _| site_row(conn, &host))
        .await
        .ok()
        .flatten()
}

/// Paths a connected host serves. Everything else on it is a 404, so the
/// Studio, the owner API and other apps are never reachable from it.
pub fn allowed_path(path: &str) -> bool {
    path == "/"
        || path == "/index.html"
        || path.starts_with("/api/site/")
        || path.starts_with("/assets/")
        || path.starts_with("/fonts/")
        || (path.len() > 1 && !path[1..].contains('/') && path.contains('.'))
}

/// The SPA page with a marker, so the web app opens the sign-in page.
pub fn mark_page(html: &[u8]) -> Vec<u8> {
    let page = String::from_utf8_lossy(html);
    page.replacen("<head>", "<head><meta name=\"untl-site\" content=\"1\">", 1)
        .into_bytes()
}

fn here(conn: &Connection, h: &HeaderMap) -> Outcome<Site> {
    if !api::own_server() {
        return Err(Error::missing());
    }
    let host = request_host(h).ok_or_else(Error::missing)?;
    site_row(conn, &host)?.ok_or_else(Error::missing)
}

fn cookie_name(h: &HeaderMap) -> &'static str {
    if api::secure(h) {
        "__Host-untl_site"
    } else {
        "untl_site"
    }
}

fn session_key(h: &HeaderMap) -> Option<Vec<u8>> {
    let name = format!("{}=", cookie_name(h));
    let raw = h.get(header::COOKIE)?.to_str().ok()?;
    let mut found = raw
        .split(';')
        .filter_map(|s| s.trim().strip_prefix(name.as_str()));
    let value = found.next()?;
    // Two cookies with this name mean someone planted one: trust neither.
    if found.next().is_some() || value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    Some(Sha256::digest(value.as_bytes()).to_vec())
}

fn set_cookie(h: &HeaderMap, key: &str, body: Value) -> Response {
    let age = if key.is_empty() { 0 } else { SESSION_MS / 1000 };
    let secure = if api::secure(h) { "; Secure" } else { "" };
    let value = format!(
        "{}={key}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}",
        cookie_name(h)
    );
    ([(header::SET_COOKIE, value)], Json(body)).into_response()
}

/// The signed-in person on this site. A session from another app, host or
/// connection, or one whose email the owner no longer allows, is no session.
fn person(
    conn: &Connection,
    h: &HeaderMap,
    site: &Site,
    now: i64,
) -> Outcome<Option<(String, String)>> {
    let Some(digest) = session_key(h) else {
        return Ok(None);
    };
    let found: Option<(String, String)> = conn
        .query_row(
            "SELECT user,email FROM site_sessions WHERE digest=?1 AND app=?2 AND host=?3 AND nonce=?4 AND expires>?5",
            params![digest, site.app, site.host, site.nonce, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(found.filter(|(_, email)| sign_in_allows(&site.plan, email)))
}

fn signed_in(conn: &Connection, h: &HeaderMap, site: &Site, now: i64) -> Outcome<(String, String)> {
    person(conn, h, site, now)?
        .ok_or_else(|| Error::new(StatusCode::UNAUTHORIZED, "Sign in to continue.", None))
}

/// The link token of a live app. A closed or ended app serves nothing.
fn live_access(conn: &Connection, app: &str, now: i64) -> Outcome<String> {
    conn.query_row(
        "SELECT access FROM custom_apps WHERE id=?1 AND closed IS NULL AND deadline>?2 AND access IS NOT NULL",
        params![app, now],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(Error::gone)
}

// A fixed-window limiter for the own server. The hosted runtime keeps its
// counters in DynamoDB.
static RATES: LazyLock<Mutex<HashMap<String, (i64, i64)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
fn allow(bucket: String, now: i64, limit: i64, window_ms: i64) -> bool {
    let window = now / window_ms;
    let Ok(mut rates) = RATES.lock() else {
        return false;
    };
    if rates.len() > 10_000 {
        rates.retain(|_, (w, _)| *w >= window - 1);
    }
    let entry = rates.entry(bucket).or_insert((window, 0));
    if entry.0 != window {
        *entry = (window, 0);
    }
    entry.1 += 1;
    entry.1 <= limit
}

fn client_ip(h: &HeaderMap) -> String {
    h.get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(|v| v.trim().to_owned())
        .unwrap_or_else(|| "direct".to_owned())
}

fn code_hash(app: &str, email: &str, salt: &str, code: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("untl-site-code:{app}:{email}:{salt}:{code}").as_bytes())
    )
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/site/me", get(me))
        .route("/api/site/signin/start", post(start))
        .route("/api/site/signin/check", post(check))
        .route("/api/site/signout", post(signout))
        .route("/api/site/app", get(open).post(save))
        .route("/api/site/app/status", get(status))
        .route("/api/site/app/action", post(action))
        .route("/api/site/{kind}/{name}", get(nothing).post(nothing))
}

async fn me(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        live_access(conn, &site.app, now)?;
        let title: String = conn.query_row(
            "SELECT title FROM custom_apps WHERE id=?1",
            [&site.app],
            |r| r.get(0),
        )?;
        let user = person(conn, &h, &site, now)?.map(|(id, email)| json!({"id":id,"email":email}));
        let mut view = json!({"title":title,"user":user});
        if site.plan["mode"] == "domain" {
            view["domain"] = site.plan["domain"].clone();
        }
        Ok(Json(view))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    email: String,
}

async fn start(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Start>,
) -> Outcome<Json<Value>> {
    let printing = std::env::var("UNTL_SITE_PRINT").as_deref() == Ok("1");
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        live_access(conn, &site.app, now)?;
        let email = email_address(&body.email).ok_or_else(|| Error::bad("Enter a valid email address."))?;
        if !allow(format!("start-ip:{}:{}", site.host, client_ip(&h)), now, 30, 3_600_000)
            || !allow(format!("start-mail:{}:{email}", site.app), now, 5, CODE_MS)
        {
            return Err(Error::throttled());
        }
        // Everyone gets the same answer, so the page never tells who may sign in.
        if !sign_in_allows(&site.plan, &email) {
            return Ok(Json(json!({"sent":true})));
        }
        if !printing {
            return Err(Error::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "This server cannot send sign-in email.",
                None,
            ));
        }
        use rand_core::RngCore;
        let mut bytes = [0u8; 4];
        rand_core::OsRng.fill_bytes(&mut bytes);
        let code = format!("{:06}", u32::from_be_bytes(bytes) % 1_000_000);
        let salt = token();
        conn.execute(
            "INSERT INTO site_codes(app,email,salt,hash,tries,expires) VALUES(?1,?2,?3,?4,0,?5)
             ON CONFLICT(app,email) DO UPDATE SET salt=excluded.salt,hash=excluded.hash,tries=0,expires=excluded.expires",
            params![site.app, email, salt, code_hash(&site.app, &email, &salt, &code), now + CODE_MS],
        )?;
        // Local development only (UNTL_SITE_PRINT=1): no mail sender here.
        eprintln!("untl site {}: sign-in code for {email} is {code}", site.host);
        Ok(Json(json!({"sent":true})))
    })
    .await
}

/// Count the try first, then compare. The count is written even when the
/// code is wrong, so a sixth try always fails. On success the code is gone.
fn use_code(conn: &Connection, app: &str, email: &str, code: &str, now: i64) -> Outcome<bool> {
    let row: Option<(String, String, i64, i64)> = conn
        .query_row(
            "SELECT salt,hash,tries,expires FROM site_codes WHERE app=?1 AND email=?2",
            params![app, email],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((salt, hash, tries, expires)) = row else {
        return Ok(false);
    };
    if expires <= now || tries >= CODE_TRIES {
        conn.execute(
            "DELETE FROM site_codes WHERE app=?1 AND email=?2",
            params![app, email],
        )?;
        return Ok(false);
    }
    conn.execute(
        "UPDATE site_codes SET tries=tries+1 WHERE app=?1 AND email=?2",
        params![app, email],
    )?;
    let given = code_hash(app, email, &salt, code);
    if !bool::from(given.as_bytes().ct_eq(hash.as_bytes())) {
        return Ok(false);
    }
    conn.execute(
        "DELETE FROM site_codes WHERE app=?1 AND email=?2",
        params![app, email],
    )?;
    Ok(true)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    email: String,
    code: String,
}

async fn check(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Check>,
) -> Outcome<Response> {
    let headers = h.clone();
    let signed = db
        .transact(move |conn, now| {
            let site = here(conn, &headers)?;
            live_access(conn, &site.app, now)?;
            if !allow(format!("check-ip:{}:{}", site.host, client_ip(&headers)), now, 60, 3_600_000) {
                return Err(Error::throttled());
            }
            let email = email_address(&body.email);
            let code = body.code.trim();
            let shaped = code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit());
            let Some(email) = email.filter(|_| shaped) else {
                return Ok(None);
            };
            if !use_code(conn, &site.app, &email, code, now)? || !sign_in_allows(&site.plan, &email) {
                return Ok(None);
            }
            let id: String = conn
                .query_row(
                    "SELECT id FROM site_users WHERE app=?1 AND email=?2",
                    params![site.app, email],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_else(|| token()[..32].to_owned());
            conn.execute(
                "INSERT INTO site_users(app,email,id,first,last) VALUES(?1,?2,?3,?4,?4)
                 ON CONFLICT(app,email) DO UPDATE SET last=excluded.last",
                params![site.app, email, id, now],
            )?;
            let key = token();
            conn.execute(
                "INSERT INTO site_sessions(digest,app,host,nonce,user,email,expires) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    Sha256::digest(key.as_bytes()).to_vec(),
                    site.app,
                    site.host,
                    site.nonce,
                    id,
                    email,
                    now + SESSION_MS
                ],
            )?;
            Ok(Some((key, id, email)))
        })
        .await?;
    // A wrong, used, expired or refused code gets one answer, after the try
    // was counted and saved.
    let Some((key, id, email)) = signed else {
        return Err(Error::bad(
            "That code is not valid. Check it or ask for a new code.",
        ));
    };
    Ok(set_cookie(
        &h,
        &key,
        json!({"user":{"id":id,"email":email}}),
    ))
}

async fn signout(
    State(db): State<Database>,
    h: HeaderMap,
    Json(_): Json<Value>,
) -> Outcome<Response> {
    let headers = h.clone();
    db.transact(move |conn, _| {
        here(conn, &headers)?;
        if let Some(digest) = session_key(&headers) {
            conn.execute("DELETE FROM site_sessions WHERE digest=?1", [digest])?;
        }
        Ok(())
    })
    .await?;
    Ok(set_cookie(&h, "", json!({})))
}

async fn open(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        let (id, email) = signed_in(conn, &h, &site, now)?;
        let access = live_access(conn, &site.app, now)?;
        let mut value = crate::apps::read(conn, None, &access)?.0;
        if let Some(object) = value.as_object_mut() {
            object.remove("token");
        }
        value["serverEnabled"] = json!(false);
        value["user"] = json!({"id":id,"email":email});
        Ok(Json(value))
    })
    .await
}

async fn status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        signed_in(conn, &h, &site, now)?;
        live_access(conn, &site.app, now)?;
        let (version, deadline): (i64, i64) = conn.query_row(
            "SELECT version,deadline FROM custom_apps WHERE id=?1",
            [&site.app],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(Json(
            json!({"closed":false,"version":version,"deadline":deadline}),
        ))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write {
    version: i64,
    state: Value,
}

async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Write>,
) -> Outcome<Json<Value>> {
    let data = body.state.to_string();
    if !body.state.is_object() || data.len() > 256_000 {
        return Err(Error::bad("Store an object up to 256 KB."));
    }
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        signed_in(conn, &h, &site, now)?;
        live_access(conn, &site.app, now)?;
        let changed = conn.execute(
            "UPDATE custom_apps SET state=?1,version=version+1 WHERE id=?2 AND closed IS NULL AND version=?3",
            params![data, site.app, body.version],
        )?;
        if changed == 0 {
            return Err(Error::conflict("Another viewer saved changes. Reload before editing."));
        }
        crate::apps::record_save(conn, &site.app, now)?;
        Ok(Json(json!({"version":body.version + 1})))
    })
    .await
}

async fn action(
    State(db): State<Database>,
    h: HeaderMap,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        signed_in(conn, &h, &site, now)?;
        Err(Error::bad("Server actions run on the hosted runtime."))
    })
    .await
}

async fn nothing(Path(_): Path<(String, String)>) -> Outcome<Json<Value>> {
    Err(Error::missing())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, to_bytes};
    use axum::http::Request;
    use tower::ServiceExt;

    #[test]
    fn hostname_refuses_untl_ip_and_wildcard_names() {
        assert_eq!(
            hostname(" https://Support.Example.com/ ").unwrap(),
            "support.example.com"
        );
        for bad in [
            "example.com",
            "support.untl.fyi",
            "untl.fyi",
            "10.0.0.1",
            "1.2.3.4.5",
            "*.example.com",
            "support.example.com:8443",
            "support..example.com",
        ] {
            assert!(hostname(bad).is_err(), "{bad} passed");
        }
    }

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

    /// Two link apps of one owner, each on its own host.
    async fn fixture() -> (Fixture, String) {
        let path = std::path::PathBuf::from("target").join(format!("site-{}", token()));
        std::fs::create_dir_all(path.join("dist")).unwrap();
        std::fs::write(
            path.join("dist/index.html"),
            "<html><head></head><body></body></html>",
        )
        .unwrap();
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let f = Fixture {
            app: api::router(db.clone(), path.join("dist")),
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
        f.db.transact(|conn, now| {
            for (id, access) in [("a".repeat(32), "1".repeat(64)), ("b".repeat(32), "2".repeat(64))] {
                conn.execute(
                    "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access) VALUES(?1,(SELECT MIN(id) FROM owners),'App','<p>hi</p>','{}',?2,?3,?4)",
                    params![id, now, now + 86_400_000, access],
                )?;
            }
            Ok(())
        })
        .await
        .unwrap();
        (f, owner)
    }

    async fn connect(f: &Fixture, owner: &str, app: &str, host: &str, plan: Value) {
        let body = json!({"method":"attach","hostname":host,"signIn":plan});
        let (code, view, _) = call(
            f,
            "studio.local.test",
            "POST",
            &format!("/api/apps/{app}/domain"),
            owner,
            Some(body),
        )
        .await;
        assert_eq!(code, 200, "{view}");
        assert_eq!(view["site"]["status"], "live");
    }

    /// Put a known code in place of the one the server just made.
    async fn known_code(f: &Fixture, app: &str, email: &str) {
        let (app, email) = (app.to_owned(), email.to_owned());
        f.db.transact(move |conn, now| {
            conn.execute(
                "INSERT INTO site_codes(app,email,salt,hash,tries,expires) VALUES(?1,?2,'s',?3,0,?4)
                 ON CONFLICT(app,email) DO UPDATE SET salt='s',hash=excluded.hash,tries=0,expires=excluded.expires",
                params![app, email, code_hash(&app, &email, "s", "123456"), now + CODE_MS],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    }

    async fn sign_in(f: &Fixture, host: &str, app: &str, email: &str) -> String {
        known_code(f, app, email).await;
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
    async fn a_connected_host_serves_only_its_app_to_its_own_people() {
        let (f, owner) = fixture().await;
        let (a, b) = ("a".repeat(32), "b".repeat(32));
        // The Studio's own address can never become an app's site.
        let studio =
            json!({"method":"attach","hostname":"studio.local.test","signIn":{"mode":"open"}});
        let path = format!("/api/apps/{a}/domain");
        let refused = call(&f, "studio.local.test", "POST", &path, &owner, Some(studio)).await;
        assert_eq!(refused.0, 400, "{}", refused.1);
        // An unknown host has no site surface at all.
        assert_eq!(
            call(&f, "support.example.test", "GET", "/api/site/me", "", None)
                .await
                .0,
            404
        );
        connect(
            &f,
            &owner,
            &a,
            "support.example.test",
            json!({"mode":"open"}),
        )
        .await;
        connect(&f, &owner, &b, "other.example.test", json!({"mode":"open"})).await;
        // The connected host refuses the Studio and owner API, even with the owner's cookie.
        assert_eq!(
            call(
                &f,
                "support.example.test",
                "GET",
                "/api/state",
                &owner,
                None
            )
            .await
            .0,
            404
        );
        assert_eq!(
            call(&f, "support.example.test", "GET", "/a/x", "", None)
                .await
                .0,
            404
        );
        // Signed out, the app stays closed.
        assert_eq!(
            call(&f, "support.example.test", "GET", "/api/site/app", "", None)
                .await
                .0,
            401
        );
        let cookie = sign_in(&f, "support.example.test", &a, "pat@example.test").await;
        let (code, view, _) = call(
            &f,
            "support.example.test",
            "GET",
            "/api/site/app",
            &cookie,
            None,
        )
        .await;
        assert_eq!(code, 200);
        assert_eq!(view["id"], a);
        assert_eq!(view["user"]["email"], "pat@example.test");
        assert!(view.get("token").is_none());
        // The same session opens nothing on app B's host.
        assert_eq!(
            call(
                &f,
                "other.example.test",
                "GET",
                "/api/site/app",
                &cookie,
                None
            )
            .await
            .0,
            401
        );
        // Removing the address stops the host at once.
        let body = json!({"method":"detach","hostname":"support.example.test"});
        assert_eq!(
            call(
                &f,
                "studio.local.test",
                "POST",
                &format!("/api/apps/{a}/domain"),
                &owner,
                Some(body)
            )
            .await
            .0,
            200
        );
        assert_eq!(
            call(
                &f,
                "support.example.test",
                "GET",
                "/api/site/app",
                &cookie,
                None
            )
            .await
            .0,
            404
        );
    }

    #[tokio::test]
    async fn a_code_allows_five_tries_and_listed_emails_only() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let host = "support.example.test";
        connect(
            &f,
            &owner,
            &a,
            host,
            json!({"mode":"emails","emails":["pat@example.test"]}),
        )
        .await;
        known_code(&f, &a, "pat@example.test").await;
        for _ in 0..5 {
            let wrong = json!({"email":"pat@example.test","code":"000000"});
            assert_eq!(
                call(&f, host, "POST", "/api/site/signin/check", "", Some(wrong))
                    .await
                    .0,
                400
            );
        }
        // The right code after five wrong tries is refused: the count was saved.
        let right = json!({"email":"pat@example.test","code":"123456"});
        assert_eq!(
            call(&f, host, "POST", "/api/site/signin/check", "", Some(right))
                .await
                .0,
            400
        );
        // A person not on the list gets the same answers and no session.
        let other = json!({"email":"sam@example.test"});
        let (code, sent, _) =
            call(&f, host, "POST", "/api/site/signin/start", "", Some(other)).await;
        assert_eq!((code, sent), (200, json!({"sent":true})));
        known_code(&f, &a, "sam@example.test").await;
        let check = json!({"email":"sam@example.test","code":"123456"});
        let (code, _, cookie) =
            call(&f, host, "POST", "/api/site/signin/check", "", Some(check)).await;
        assert_eq!((code, cookie.as_str()), (400, ""));
    }
}
