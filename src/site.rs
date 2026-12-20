// An app on the owner's own subdomain, with end-user sign-in.
//
// The owner connects one hostname to one running link app from Studio. Hosted,
// the runtime keeps the mapping and serves the host only after the TXT proof
// matches; the operator adds the certificate and the API Gateway mapping.
// On an own server (self-hosted, behind the owner's proxy) the mapping is a
// row here and this server serves the host itself, with no AWS call, but only
// once the same TXT proof is in DNS, and only while it stays there.
//
// End users sign in with an email and a six-digit code. A session is bound to
// one app, one host and one connection, and the app sees the person's stable
// id and email. Every other path on a connected host is a 404.
use crate::{
    api::{self, Error, Outcome},
    db::Database,
    model::{now as clock, token},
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
// Connects per workspace a day. Each hosted connect can end in a certificate.
const ATTACH_LIMIT: i64 = 10;
// Sign-in starts per app and per host a day, on top of per-IP and per-email.
const DAILY_STARTS: i64 = 500;
/// Wrong codes per app and email in a day; after that every code is refused
/// with the same answer as a wrong one.
const DAILY_FAILS: i64 = 20;
const DAY_MS: i64 = 86_400_000;
// How often a served host checks its TXT proof again, and how long it keeps
// serving when DNS cannot answer.
const RECHECK_MS: i64 = 10 * 60 * 1000;
const STALE_MS: i64 = 3_600_000;
const PLAN_EMAILS: usize = 200;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS site_domains (
        host TEXT PRIMARY KEY, app TEXT NOT NULL UNIQUE, owner INTEGER NOT NULL REFERENCES owners(id),
        created INTEGER NOT NULL, nonce TEXT NOT NULL, sign_in TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0, conn TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS site_domains_owner ON site_domains(owner);
        CREATE TABLE IF NOT EXISTS site_attaches (owner INTEGER NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS site_attaches_owner ON site_attaches(owner, at);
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
    /// The owner confirms that everyone who signs in sees every row of a
    /// sensitive shared object (rows::publish_check).
    #[serde(default)]
    confirm_exposure: bool,
}

/// What Studio shows for an address on an own server: the TXT record to add,
/// and "live" once this server found it.
fn local_view(host: &str, app: &str, nonce: &str, plan: &Value, active: bool) -> Value {
    json!({"site":{"host":host,"appId":app,"plan":plan,"active":active,"local":true,
        "status": if active { "live" } else { "dns" },
        "records":[{"type":"TXT","name":format!("_untl.{host}"),
            "value":format!("untl-site-v1={app}.{nonce}"),"found":active}]}})
}

// --- The TXT proof, read from DNS ---

/// The one `untl-site-v1=<app>.<nonce>` value at `_untl.<host>`. Err when DNS
/// cannot answer, so callers fail closed. None when there is no single value.
async fn proof(host: &str) -> Result<Option<(String, String)>, ()> {
    let values = txt(&format!("_untl.{host}")).await?;
    let found: Vec<&str> = values
        .iter()
        .filter_map(|v| v.trim().strip_prefix("untl-site-v1="))
        .collect();
    let hex = |v: &str| (32..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_hexdigit());
    Ok(match found.as_slice() {
        [one] => one
            .split_once('.')
            .filter(|(app, nonce)| hex(app) && hex(nonce))
            .map(|(app, nonce)| (app.to_ascii_lowercase(), nonce.to_ascii_lowercase())),
        _ => None,
    })
}

#[cfg(test)]
thread_local! {
    pub(crate) static FAKE_TXT: std::cell::RefCell<HashMap<String, Vec<String>>> =
        std::cell::RefCell::new(HashMap::new());
}

#[cfg(test)]
async fn txt(name: &str) -> Result<Vec<String>, ()> {
    Ok(FAKE_TXT.with(|m| m.borrow().get(name).cloned().unwrap_or_default()))
}

/// The resolvers to ask, in order: UNTL_DNS (ip[:port], comma separated) or
/// every `nameserver` line of resolv.conf. A scoped IPv6 address
/// (fe80::1%eth0) keeps its interface.
#[cfg_attr(test, allow(dead_code))]
fn nameservers(setting: Option<&str>, resolv: &str) -> Vec<std::net::SocketAddr> {
    use std::net::{IpAddr, SocketAddr, SocketAddrV6};
    let one = |raw: &str| -> Option<SocketAddr> {
        let raw = raw.trim();
        if let Ok(addr) = raw.parse::<SocketAddr>() {
            return Some(addr);
        }
        let (ip, scope) = match raw.split_once('%') {
            Some((ip, zone)) => {
                let scope = zone.parse::<u32>().ok().or_else(|| {
                    std::fs::read_to_string(format!("/sys/class/net/{zone}/ifindex"))
                        .ok()?
                        .trim()
                        .parse()
                        .ok()
                })?;
                (ip, scope)
            }
            None => (raw, 0),
        };
        match ip.parse::<IpAddr>().ok()? {
            IpAddr::V4(v4) if scope == 0 => Some(SocketAddr::from((v4, 53))),
            IpAddr::V6(v6) => Some(SocketAddr::V6(SocketAddrV6::new(v6, 53, 0, scope))),
            _ => None,
        }
    };
    match setting {
        Some(list) => list.split(',').filter_map(one).collect(),
        None => resolv
            .lines()
            .filter_map(|l| l.trim().strip_prefix("nameserver"))
            .filter_map(one)
            .take(3)
            .collect(),
    }
}

/// One TXT query to each resolver in turn until one answers. A truncated UDP
/// answer is asked again over TCP. Every resolver failing is an error.
#[cfg(not(test))]
async fn txt(name: &str) -> Result<Vec<String>, ()> {
    use rand_core::RngCore;
    let setting = std::env::var("UNTL_DNS").ok();
    let resolv = std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default();
    let mut id = [0u8; 2];
    rand_core::OsRng.fill_bytes(&mut id);
    let mut query = id.to_vec();
    // One question and one EDNS record, so answers up to 4 KB arrive whole.
    query.extend_from_slice(&[1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
    for label in name.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err(());
        }
        query.push(label.len() as u8);
        query.extend_from_slice(label.as_bytes());
    }
    query.extend_from_slice(&[0, 0, 16, 0, 1]);
    query.extend_from_slice(&[0, 0, 41, 16, 0, 0, 0, 0, 0, 0, 0]);
    for addr in nameservers(setting.as_deref(), &resolv) {
        let wait = std::time::Duration::from_secs(2);
        let Ok(Ok(answer)) = tokio::time::timeout(wait, ask_udp(addr, &query, id)).await else {
            continue;
        };
        let answer = if answer.get(2).is_some_and(|b| b & 0x02 != 0) {
            match tokio::time::timeout(wait, ask_tcp(addr, &query, id)).await {
                Ok(Ok(full)) => full,
                _ => continue,
            }
        } else {
            answer
        };
        if let Ok(values) = parse_txt(&answer) {
            return Ok(values);
        }
    }
    Err(())
}

#[cfg(not(test))]
async fn ask_udp(
    addr: std::net::SocketAddr,
    query: &[u8],
    id: [u8; 2],
) -> std::io::Result<Vec<u8>> {
    let socket = tokio::net::UdpSocket::bind(if addr.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .await?;
    socket.send_to(query, addr).await?;
    let mut buf = [0u8; 4096];
    loop {
        let (len, from) = socket.recv_from(&mut buf).await?;
        if from == addr && len >= 12 && buf[..2] == id {
            return Ok(buf[..len].to_vec());
        }
    }
}

#[cfg(not(test))]
async fn ask_tcp(
    addr: std::net::SocketAddr,
    query: &[u8],
    id: [u8; 2],
) -> std::io::Result<Vec<u8>> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(addr).await?;
    let mut framed = (query.len() as u16).to_be_bytes().to_vec();
    framed.extend_from_slice(query);
    stream.write_all(&framed).await?;
    let mut size = [0u8; 2];
    stream.read_exact(&mut size).await?;
    let mut answer = vec![0u8; u16::from_be_bytes(size) as usize];
    stream.read_exact(&mut answer).await?;
    if answer.len() < 12 || answer[..2] != id {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(answer)
}

/// The TXT strings in a DNS answer. Truncated or failed answers are errors;
/// a name that does not exist has no values.
#[cfg_attr(test, allow(dead_code))]
fn parse_txt(m: &[u8]) -> Result<Vec<String>, ()> {
    let flags = u16::from_be_bytes([m[2], m[3]]);
    if flags & 0x0200 != 0 {
        return Err(());
    }
    match flags & 0xf {
        0 => {}
        3 => return Ok(Vec::new()),
        _ => return Err(()),
    }
    let skip = |mut at: usize| -> Result<usize, ()> {
        loop {
            let len = *m.get(at).ok_or(())? as usize;
            if len == 0 {
                return Ok(at + 1);
            }
            if len & 0xc0 == 0xc0 {
                return Ok(at + 2);
            }
            at += 1 + len;
        }
    };
    let mut at = skip(12)? + 4;
    let mut out = Vec::new();
    for _ in 0..u16::from_be_bytes([m[6], m[7]]) {
        at = skip(at)?;
        let head = m.get(at..at + 10).ok_or(())?;
        let size = u16::from_be_bytes([head[8], head[9]]) as usize;
        let data = m.get(at + 10..at + 10 + size).ok_or(())?;
        at += 10 + size;
        if u16::from_be_bytes([head[0], head[1]]) != 16 {
            continue;
        }
        let (mut text, mut i) = (Vec::new(), 0);
        while i < data.len() {
            let n = data[i] as usize;
            text.extend_from_slice(data.get(i + 1..i + 1 + n).ok_or(())?);
            i += 1 + n;
        }
        out.push(String::from_utf8_lossy(&text).into_owned());
    }
    Ok(out)
}

fn app_live(conn: &Connection, app: &str, now: i64) -> Outcome<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM custom_apps WHERE id=?1 AND closed IS NULL AND deadline>?2 AND access IS NOT NULL",
            params![app, now],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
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

#[cfg(test)]
type FakeRuntime = Box<dyn Fn(&Value) -> Value>;
#[cfg(test)]
thread_local! {
    /// Set by a test to run `change` the hosted way, with this as the runtime.
    pub(crate) static FAKE_RUNTIME: std::cell::RefCell<Option<FakeRuntime>> =
        std::cell::RefCell::new(None);
}

fn hosted_runtime() -> bool {
    #[cfg(test)]
    if FAKE_RUNTIME.with(|f| f.borrow().is_some()) {
        return true;
    }
    !api::own_server()
}

async fn runtime_site(body: Value) -> Outcome<Value> {
    #[cfg(test)]
    if let Some(reply) = FAKE_RUNTIME.with(|f| f.borrow().as_ref().map(|run| run(&body))) {
        return Ok(reply);
    }
    crate::cloud::invoke("untl-runtime-v1", body).await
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
    let local = !hosted_runtime();
    let chosen = plan.clone();
    let (method, key, wanted) = (change.method.clone(), id.clone(), host.clone());
    let confirmed = change.confirm_exposure;
    // Owner, app and limits first. Nothing is created when any check fails.
    // The answer says whether this is a new address for the app, which
    // counts toward the daily connect limit once it succeeds.
    let fresh = db.transact(move |conn, now| {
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
        // Publishing to outside people: blocked while the row rule would show
        // every row of a sensitive shared object, unless the owner confirms.
        if matches!(method.as_str(), "attach" | "signin") {
            crate::rows::require_publishable(conn, &key, confirmed)?;
            crate::import::sign_in_within(conn, user, &key, &chosen)?;
        }
        if method == "detach" {
            // Detach again is allowed, so a removal that AWS left half done
            // can be finished. Another app's address is never this app's.
            if held.as_ref().is_some_and(|(app, _)| *app != key) {
                return Err(Error::missing());
            }
            return Ok(false);
        }
        if method == "status" {
            if held.as_ref().is_none_or(|(app, _)| *app != key) {
                return Err(Error::missing());
            }
            return Ok(false);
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
        // Hosted, the rows here are this workspace's own. On an own server DNS
        // decides between apps below, after the TXT lookup.
        if !local
            && let Some((app, _)) = &held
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
            return Ok(false);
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
        let fresh = held.as_ref().is_none_or(|(app, _)| *app != key);
        if fresh {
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
            let today: i64 = conn.query_row(
                "SELECT COUNT(*) FROM site_attaches WHERE owner=?1 AND at>?2",
                params![user, now - DAY_MS],
                |r| r.get(0),
            )?;
            if today >= ATTACH_LIMIT {
                return Err(Error::limit(
                    "You connected 10 addresses today. Try again tomorrow.",
                    "site_attach_limit",
                ));
            }
        }
        Ok(fresh)
    })
    .await?;

    if local {
        // The same TXT proof as hosted: nothing on this server serves a name
        // until DNS names this app. A lookup that fails leaves things as they are.
        let found = if matches!(change.method.as_str(), "attach" | "status") {
            Some(proof(&host).await)
        } else {
            None
        };
        let (method, key, host, plan) = (change.method, id, host, plan);
        return db
            .transact(move |conn, now| {
                let user = app_owner(conn, &key)?;
                let row: Option<(String, String, bool)> = conn
                    .query_row(
                        "SELECT app,nonce,active FROM site_domains WHERE host=?1",
                        [&host],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let mine = row.as_ref().is_some_and(|(app, ..)| *app == key);
                match method.as_str() {
                    "attach" if mine => {
                        conn.execute(
                            "UPDATE site_domains SET sign_in=?1 WHERE host=?2 AND app=?3",
                            params![plan.to_string(), host, key],
                        )?;
                    }
                    "attach" => {
                        let found = match found {
                            Some(Ok(found)) => found,
                            Some(Err(())) if row.is_some() => return Err(Error::site_unavailable()),
                            _ => None,
                        };
                        // While DNS names another live app, the name is taken.
                        // A holder whose record left DNS cannot block its owner.
                        if let Some((other, _)) = &found
                            && *other != key
                            && app_live(conn, other, now)?
                        {
                            return Err(Error::conflict(
                                "This address is connected to another app. Its owner must remove it first.",
                            ));
                        }
                        // DNS already naming this app proves it now, and keeps
                        // its value, so a claim made in between changes nothing.
                        let (nonce, active) = match found {
                            Some((app, nonce)) if app == key => (nonce, true),
                            _ => (token(), false),
                        };
                        release(conn, &host)?;
                        conn.execute(
                            "INSERT INTO site_domains(host,app,owner,created,nonce,sign_in,active,checked,conn)
                             VALUES(?1,?2,?3,?4,?5,?6,?7,?4,?8)",
                            params![host, key, user, now, nonce, plan.to_string(), active, token()],
                        )?;
                        conn.execute(
                            "INSERT INTO site_attaches(owner,at) VALUES(?1,?2)",
                            params![user, now],
                        )?;
                    }
                    "signin" => {
                        conn.execute(
                            "UPDATE site_domains SET sign_in=?1 WHERE host=?2 AND app=?3",
                            params![plan.to_string(), host, key],
                        )?;
                    }
                    "status" => {
                        if let Some(Ok(Some((app, nonce)))) = &found
                            && mine
                            && *app == key
                            && row.as_ref().is_some_and(|(_, n, _)| n == nonce)
                        {
                            conn.execute(
                                "UPDATE site_domains SET active=1,checked=?1 WHERE host=?2 AND app=?3",
                                params![now, host, key],
                            )?;
                        }
                    }
                    "detach" => {
                        if mine {
                            release(conn, &host)?;
                        }
                        return Ok(json!({"site":{"host":host,"removed":true}}));
                    }
                    _ => {}
                }
                let (nonce, plan, active): (String, String, bool) = conn.query_row(
                    "SELECT nonce,sign_in,active FROM site_domains WHERE host=?1 AND app=?2",
                    params![host, key],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                Ok(local_view(&host, &key, &nonce, &serde_json::from_str(&plan)?, active))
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
    let reply =
        runtime_site(json!({"op":"site","id":id,"host":host,"method":op,"plan":plan})).await?;
    // The runtime no longer gives this app the address (another app proved it
    // in DNS): drop the row here, so it shows as lost and stops counting.
    if reply["ok"] != true
        && reply["status"].as_u64() == Some(404)
        && matches!(change.method.as_str(), "status" | "signin")
    {
        let (key, lost) = (id.clone(), host.clone());
        db.transact(move |conn, _| {
            conn.execute("DELETE FROM site_sessions WHERE host=?1", [&lost])?;
            conn.execute(
                "DELETE FROM site_domains WHERE host=?1 AND app=?2",
                params![lost, key],
            )?;
            Ok(())
        })
        .await?;
        return Ok(
            json!({"site":{"host":host,"appId":id,"status":"lost","lost":true,"records":[]}}),
        );
    }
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
                // Each new address may request a certificate, so it counts
                // toward the daily limit here as on an own server.
                if method == "attach" && fresh {
                    conn.execute(
                        "INSERT INTO site_attaches(owner,at) VALUES(?1,?2)",
                        params![user, now],
                    )?;
                }
            }
            _ => {}
        }
        Ok(())
    })
    .await?;
    if change.method == "detach" {
        let released = result.get("released").cloned().unwrap_or(json!(true));
        return Ok(json!({"site":{"host":host,"removed":true,"appId":id,"released":released}}));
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
    /// The connection id sessions bind to: new on every connect.
    nonce: String,
    /// The value the TXT record must keep naming.
    dns: String,
    checked: i64,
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
            "SELECT app,conn,sign_in,nonce,checked FROM site_domains WHERE host=?1 AND active=1 AND conn<>''",
            [host],
            |r| {
                Ok(Site {
                    host: host.to_owned(),
                    app: r.get(0)?,
                    nonce: r.get(1)?,
                    plan: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or(Value::Null),
                    dns: r.get(3)?,
                    checked: r.get(4)?,
                })
            },
        )
        .optional()?)
}

/// The connected site for this request's Host, on an own server only. The
/// hosted Studio never serves a custom host: the runtime does.
pub async fn mapped(db: &Database, h: &HeaderMap) -> Option<Site> {
    if !api::own_server() {
        return None;
    }
    let host = request_host(h)?;
    let name = host.clone();
    let site = db
        .transact(move |conn, _| site_row(conn, &name))
        .await
        .ok()
        .flatten()?;
    let now = clock();
    if now - site.checked < RECHECK_MS {
        return Some(site);
    }
    // Every few minutes the host checks DNS again. Once the TXT record stops
    // naming this app, the host stops serving it and its sessions end.
    let (app, dns) = (site.app.clone(), site.dns.clone());
    match proof(&host).await {
        Ok(Some((a, n))) if a == app && n == dns => {
            let _ = db
                .transact(move |conn, now| {
                    conn.execute(
                        "UPDATE site_domains SET checked=?1 WHERE host=?2 AND app=?3",
                        params![now, host, app],
                    )?;
                    Ok(())
                })
                .await;
            Some(site)
        }
        Ok(_) => {
            let _ = db
                .transact(move |conn, _| {
                    conn.execute(
                        "UPDATE site_domains SET active=0 WHERE host=?1 AND app=?2",
                        params![host, app],
                    )?;
                    conn.execute("DELETE FROM site_sessions WHERE host=?1", [&host])?;
                    Ok(())
                })
                .await;
            None
        }
        Err(()) => (now - site.checked < STALE_MS).then_some(site),
    }
}

/// Paths a connected host serves. Everything else on it is a 404, so the
/// Studio, the owner API and other apps are never reachable from it.
pub fn allowed_path(path: &str) -> bool {
    path == "/"
        || path == "/index.html"
        || path.starts_with("/api/site/")
        || path.starts_with("/assets/")
        || path.starts_with("/vendor/")
        || path.starts_with("/fonts/")
        || (path.len() > 1 && !path[1..].contains('/') && path.contains('.'))
}

/// The SPA page with a marker, so the web app opens the sign-in page.
impl Site {
    /// The app this host serves.
    pub fn app(&self) -> &str {
        &self.app
    }
}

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

/// The same fixed-window limiter, with the counters in the database, for
/// servers that share Postgres storage: every server sees the same counts.
fn shared_allow(conn: &Connection, bucket: &str, now: i64, limit: i64, window_ms: i64) -> rusqlite::Result<bool> {
    let window = now / window_ms;
    conn.execute("DELETE FROM shared_rates WHERE until<=?1", [now])?;
    let n: i64 = conn.query_row(
        "INSERT INTO shared_rates(bucket,win,n,until) VALUES(?1,?2,1,?3)
         ON CONFLICT(bucket) DO UPDATE SET n=CASE WHEN win=excluded.win THEN n+1 ELSE 1 END,
           win=excluded.win, until=excluded.until
         RETURNING n",
        params![bucket, window, (window + 1) * window_ms],
        |r| r.get(0),
    )?;
    Ok(n <= limit)
}

// A fixed-window limiter for the own server. The hosted runtime keeps its
// counters in DynamoDB.
static RATES: LazyLock<Mutex<HashMap<String, (i64, i64)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
fn allow(conn: &Connection, bucket: String, now: i64, limit: i64, window_ms: i64) -> bool {
    if crate::pgstore::shared() {
        return shared_allow(conn, &bucket, now, limit, window_ms).unwrap_or(false);
    }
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

/// How many uses a bucket has had in this window, without spending one.
fn used(conn: &Connection, bucket: &str, now: i64, window_ms: i64) -> i64 {
    let window = now / window_ms;
    if crate::pgstore::shared() {
        return conn
            .query_row(
                "SELECT n FROM shared_rates WHERE bucket=?1 AND win=?2",
                params![bucket, window],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
            .unwrap_or(0);
    }
    RATES
        .lock()
        .ok()
        .and_then(|rates| {
            rates
                .get(bucket)
                .filter(|(w, _)| *w == window)
                .map(|(_, n)| *n)
        })
        .unwrap_or(0)
}

/// The address the owner's proxy saw: the last X-Forwarded-For hop, which the
/// proxy appended. Earlier hops come from the client and are never trusted.
fn client_ip(h: &HeaderMap) -> String {
    h.get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .rfind(|v| !v.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| "direct".to_owned())
}

fn code_hash(app: &str, email: &str, salt: &str, code: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("untl-site-code:{app}:{email}:{salt}:{code}").as_bytes())
    )
}

/// The app, person id and email of the signed-in person on this connected
/// host. Refuses when no host maps here, the app has ended, or nobody is signed in.
pub fn site_person(
    conn: &Connection,
    h: &HeaderMap,
    now: i64,
) -> Outcome<(String, String, String)> {
    let site = here(conn, h)?;
    let (id, email) = signed_in(conn, h, &site, now)?;
    live_access(conn, &site.app, now)?;
    Ok((site.app, id, email))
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
        .route("/api/site/tables/{name}", get(site_table))
        .route("/api/site/fn/{name}", post(site_fn))
        .route("/api/site/{kind}/{name}", get(nothing).post(nothing))
}

/// App tables for the signed-in person, through the app's row rule.
async fn site_table(State(db): State<Database>, h: HeaderMap, Path(name): Path<String>) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let site = here(conn, &h)?;
        let (_, email) = signed_in(conn, &h, &site, now)?;
        live_access(conn, &site.app, now)?;
        Ok(Json(crate::tables::person_rows(conn, &site.app, &email, &name, now)?))
    })
    .await
}

async fn site_fn(
    State(db): State<Database>,
    h: HeaderMap,
    Path(name): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    #[allow(clippy::large_enum_variant)]
    enum Ran {
        Done(Outcome<Value>),
        Http(crate::tables::HttpPlan),
        Refused(Error),
    }
    let ran = db
        .transact(move |conn, now| {
            let site = here(conn, &h)?;
            let (_, email) = signed_in(conn, &h, &site, now)?;
            live_access(conn, &site.app, now)?;
            if let Some(planned) = crate::tables::person_http(conn, &site.app, &email, &name, &body, now)? {
                return Ok(match planned {
                    Ok(plan) => Ran::Http(plan),
                    Err(e) => Ran::Refused(e),
                });
            }
            // A refused or failed action still commits its audit entry.
            Ok(Ran::Done(crate::tables::person_call(conn, &site.app, &email, &name, &body, now)))
        })
        .await?;
    match ran {
        Ran::Done(result) => result.map(Json),
        Ran::Refused(e) => Err(e),
        Ran::Http(plan) => {
            let result = crate::tables::perform_http(&plan).await;
            let logged = result.clone();
            db.transact(move |conn, now| crate::tables::finish_http(conn, &plan, &logged, now)).await?;
            result.map(|output| Json(json!({"output": output}))).map_err(Error::bad_text)
        }
    }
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
        if !allow(conn, format!("start-ip:{}:{}", site.host, client_ip(&h)), now, 30, 3_600_000)
            || !allow(conn, format!("start-mail:{}:{email}", site.app), now, 5, CODE_MS)
        {
            return Err(Error::throttled());
        }
        // Everyone gets the same answer, so the page never tells who may sign
        // in. Without a sender (the normal own-server case) that holds too: no
        // code is made for anyone, and the console says why.
        if !sign_in_allows(&site.plan, &email) {
            return Ok(Json(json!({"sent":true})));
        }
        // The daily caps count only people who may sign in, so strangers
        // cannot use them up. At the cap nothing is sent, same answer.
        if !allow(conn, format!("start-app:{}", site.app), now, DAILY_STARTS, DAY_MS)
            || !allow(conn, format!("start-host:{}", site.host), now, DAILY_STARTS, DAY_MS)
        {
            eprintln!("untl site {}: daily sign-in limit reached, no code sent", site.host);
            return Ok(Json(json!({"sent":true})));
        }
        if !printing {
            eprintln!("untl site {}: no mail sender on this server, no code sent", site.host);
            return Ok(Json(json!({"sent":true})));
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
            if !allow(conn, format!("check-ip:{}:{}", site.host, client_ip(&headers)), now, 60, 3_600_000) {
                return Err(Error::throttled());
            }
            let email = email_address(&body.email);
            let code = body.code.trim();
            let shaped = code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit());
            let Some(email) = email.filter(|_| shaped) else {
                return Ok(None);
            };
            let fails = format!("check-fail:{}:{email}", site.app);
            if used(conn, &fails, now, DAY_MS) >= DAILY_FAILS {
                return Ok(None);
            }
            if !use_code(conn, &site.app, &email, code, now)? || !sign_in_allows(&site.plan, &email) {
                allow(conn, fails, now, DAILY_FAILS, DAY_MS);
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
        crate::usage::record(conn, &site.app, &email, crate::usage::Kind::Open, "", now)?;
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
        let (_, email) = signed_in(conn, &h, &site, now)?;
        live_access(conn, &site.app, now)?;
        crate::usage::record(conn, &site.app, &email, crate::usage::Kind::Save, "", now)?;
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

    async fn domain(f: &Fixture, owner: &str, app: &str, body: Value) -> (u16, Value) {
        let path = format!("/api/apps/{app}/domain");
        let (code, view, _) = call(f, "studio.local.test", "POST", &path, owner, Some(body)).await;
        (code, view)
    }

    fn dns(host: &str, values: &[&str]) {
        FAKE_TXT.with(|m| {
            m.borrow_mut().insert(
                format!("_untl.{host}"),
                values.iter().map(|v| v.to_string()).collect(),
            )
        });
    }

    /// Connect, put the TXT value Studio shows into DNS, then check: live.
    async fn connect(f: &Fixture, owner: &str, app: &str, host: &str, plan: Value) {
        let body = json!({"method":"attach","hostname":host,"signIn":plan});
        let (code, view) = domain(f, owner, app, body).await;
        assert_eq!(code, 200, "{view}");
        dns(
            host,
            &[view["site"]["records"][0]["value"].as_str().unwrap()],
        );
        let status = json!({"method":"status","hostname":host});
        let (code, view) = domain(f, owner, app, status).await;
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

    #[tokio::test]
    async fn an_own_server_serves_a_host_only_while_dns_names_the_app() {
        let (f, owner) = fixture().await;
        let (a, b) = ("a".repeat(32), "b".repeat(32));
        let host = "proof.example.test";
        let attach = json!({"method":"attach","hostname":host,"signIn":{"mode":"open"}});
        let (code, view) = domain(&f, &owner, &a, attach.clone()).await;
        assert_eq!((code, view["site"]["status"].as_str()), (200, Some("dns")));
        // Claimed but not proven: the host is still unknown here.
        assert_eq!(call(&f, host, "GET", "/api/site/me", "", None).await.0, 404);
        dns(host, &[&format!("untl-site-v1={a}.{}", "f".repeat(32))]);
        let status = json!({"method":"status","hostname":host});
        assert_eq!(
            domain(&f, &owner, &a, status.clone()).await.1["site"]["status"],
            "dns"
        );
        dns(
            host,
            &[view["site"]["records"][0]["value"].as_str().unwrap()],
        );
        assert_eq!(
            domain(&f, &owner, &a, status).await.1["site"]["status"],
            "live"
        );
        assert_eq!(call(&f, host, "GET", "/api/site/me", "", None).await.0, 200);
        // While DNS names app A, app B cannot take the name.
        assert_eq!(domain(&f, &owner, &b, attach.clone()).await.0, 409);
        // The record leaves DNS: at the next check the host stops serving.
        dns(host, &[]);
        let stale = host.to_owned();
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE site_domains SET checked=0 WHERE host=?1", [&stale])?;
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(call(&f, host, "GET", "/api/site/me", "", None).await.0, 404);
        // Now the name is free, and the app DNS names takes it over at once.
        dns(host, &[&format!("untl-site-v1={b}.{}", "c".repeat(32))]);
        let (code, view) = domain(&f, &owner, &b, attach).await;
        assert_eq!(
            (code, view["site"]["status"].as_str()),
            (200, Some("live")),
            "{view}"
        );
        assert_eq!(
            view["site"]["records"][0]["value"],
            format!("untl-site-v1={b}.{}", "c".repeat(32))
        );
        let (code, view, _) = call(
            &f,
            "studio.local.test",
            "GET",
            &format!("/api/apps/{a}"),
            &owner,
            None,
        )
        .await;
        assert_eq!(code, 200);
        assert!(
            view.get("site").is_none_or(Value::is_null),
            "the old app no longer holds it"
        );
    }

    #[test]
    fn resolvers_come_in_order_and_keep_an_ipv6_scope() {
        let resolv = "# comment\nnameserver 10.0.0.2\nnameserver fe80::1%1\nnameserver 2001:db8::53\nnameserver 10.0.0.9\n";
        let found: Vec<String> = nameservers(None, resolv)
            .iter()
            .map(|a| a.to_string())
            .collect();
        assert_eq!(
            found,
            ["10.0.0.2:53", "[fe80::1%1]:53", "[2001:db8::53]:53"]
        );
        let set: Vec<String> = nameservers(Some("127.0.0.1:5354, ::1"), "")
            .iter()
            .map(|a| a.to_string())
            .collect();
        assert_eq!(set, ["127.0.0.1:5354", "[::1]:53"]);
    }

    #[tokio::test]
    async fn hosted_connects_count_toward_the_daily_limit() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        // The runtime answers every attach and detach the way it does when
        // DNS proves the host; only the Studio side is under test here.
        FAKE_RUNTIME.with(|r| {
            *r.borrow_mut() = Some(Box::new(|body: &Value| {
                if body["method"] == "detach" {
                    return json!({"ok":true,"result":{"removed":true,"released":true}});
                }
                json!({"ok":true,"result":{"plan":body["plan"],"active":true,
                    "txt":{"name":format!("_untl.{}", body["host"].as_str().unwrap()),"value":"v"}}})
            }))
        });
        for n in 0..ATTACH_LIMIT {
            let host = format!("h{n}.example.test");
            let attach = json!({"method":"attach","hostname":host,"signIn":{"mode":"open"}});
            assert_eq!(domain(&f, &owner, &a, attach).await.0, 200);
            let detach = json!({"method":"detach","hostname":host});
            assert_eq!(domain(&f, &owner, &a, detach).await.0, 200);
        }
        let attach =
            json!({"method":"attach","hostname":"last.example.test","signIn":{"mode":"open"}});
        let (code, view) = domain(&f, &owner, &a, attach).await;
        FAKE_RUNTIME.with(|r| *r.borrow_mut() = None);
        assert_eq!(code, 429, "{view}");
    }

    #[tokio::test]
    async fn strangers_cannot_use_up_the_daily_sign_in_limit() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let host = "cap.example.test";
        connect(
            &f,
            &owner,
            &a,
            host,
            json!({"mode":"domain","domain":"example.test"}),
        )
        .await;
        let start = |n: i64, email: String| {
            Request::builder()
                .method("POST")
                .uri("/api/site/signin/start")
                .header("host", host)
                .header("origin", format!("http://{host}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", format!("198.51.100.{}", n % 200))
                .body(Body::from(json!({ "email": email }).to_string()))
                .unwrap()
        };
        for n in 0..DAILY_STARTS + 1 {
            let req = start(n, format!("x{n}@stranger.test"));
            assert_eq!(f.app.clone().oneshot(req).await.unwrap().status(), 200);
        }
        // People who may sign in still get the normal answer, also past the cap.
        for n in 0..DAILY_STARTS + 1 {
            let req = start(n, format!("p{n}@example.test"));
            assert_eq!(f.app.clone().oneshot(req).await.unwrap().status(), 200);
        }
    }

    #[tokio::test]
    async fn twenty_wrong_codes_a_day_stop_every_code_for_that_email() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let (host, email) = ("guess.example.test", "guessed@example.test");
        connect(
            &f,
            &owner,
            &a,
            host,
            json!({"mode":"emails","emails":[email]}),
        )
        .await;
        let check = |code: &str| json!({"email":email,"code":code});
        for n in 0..DAILY_FAILS {
            if n % CODE_TRIES == 0 {
                known_code(&f, &a, email).await;
            }
            let (code, body, _) = call(
                &f,
                host,
                "POST",
                "/api/site/signin/check",
                "",
                Some(check("000000")),
            )
            .await;
            assert_eq!(code, 400, "{body}");
        }
        known_code(&f, &a, email).await;
        let (code, body, cookie) = call(
            &f,
            host,
            "POST",
            "/api/site/signin/check",
            "",
            Some(check("123456")),
        )
        .await;
        assert_eq!((code, cookie.as_str()), (400, ""), "{body}");
        assert_eq!(
            body["error"],
            "That code is not valid. Check it or ask for a new code."
        );
    }

    #[tokio::test]
    async fn connects_are_limited_per_day_and_the_proxy_hop_is_the_address() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        for n in 0..ATTACH_LIMIT {
            let host = format!("n{n}.example.test");
            let attach = json!({"method":"attach","hostname":host,"signIn":{"mode":"open"}});
            assert_eq!(domain(&f, &owner, &a, attach).await.0, 200);
            let detach = json!({"method":"detach","hostname":host});
            assert_eq!(domain(&f, &owner, &a, detach).await.0, 200);
        }
        let attach =
            json!({"method":"attach","hostname":"last.example.test","signIn":{"mode":"open"}});
        assert_eq!(domain(&f, &owner, &a, attach).await.0, 429);
        // A client cannot dodge the per-address limit by writing its own
        // X-Forwarded-For: the proxy's last hop counts.
        let (f, owner) = fixture().await;
        let host = "ip.example.test";
        connect(&f, &owner, &a, host, json!({"mode":"open"})).await;
        let mut last = 0;
        for n in 0..31 {
            let req = Request::builder()
                .method("POST")
                .uri("/api/site/signin/start")
                .header("host", host)
                .header("origin", format!("http://{host}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", format!("198.51.100.{n}, 10.0.0.1"))
                .body(Body::from(
                    json!({"email":format!("p{n}@example.test")}).to_string(),
                ))
                .unwrap();
            last = f.app.clone().oneshot(req).await.unwrap().status().as_u16();
        }
        assert_eq!(last, 429);
    }

    async fn page(f: &Fixture, host: &str, path: &str) -> String {
        let req = Request::builder()
            .uri(path)
            .header("host", host)
            .body(Body::empty())
            .unwrap();
        let response = f.app.clone().oneshot(req).await.unwrap();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn the_workspace_brand_reaches_its_own_pages_and_no_other_workspace() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let brand = json!({"name":"Acme Ops","accent":"#0f766e","radius":4,"font":"serif","mode":"light","powered":false});
        let (code, saved, _) = call(
            &f,
            "studio.local.test",
            "POST",
            "/api/brand",
            &owner,
            Some(brand),
        )
        .await;
        assert_eq!(code, 200, "{saved}");
        // A second workspace with its own shared app and no brand.
        let signup =
            json!({"name":"other","email":"other@example.test","password":"test-password"});
        let (code, _, other) = call(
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
            conn.execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access) VALUES(?1,(SELECT MAX(id) FROM owners),'Other','<p>hi</p>','{}',?2,?3,?4)",
                params!["c".repeat(32), now, now + 86_400_000, "3".repeat(64)],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        connect(
            &f,
            &owner,
            &a,
            "support.example.test",
            json!({"mode":"open"}),
        )
        .await;
        // The own-domain sign-in page and the shared link (what an embed
        // frames) carry the brand as variables and one escaped meta tag.
        for (host, path) in [
            ("support.example.test", "/"),
            ("studio.local.test", &*format!("/a/{}", "1".repeat(64))),
        ] {
            let html = page(&f, host, path).await;
            assert!(html.contains("--accent:#0f766e;"), "{path}: {html}");
            assert!(
                html.contains("&quot;name&quot;:&quot;Acme Ops&quot;"),
                "{path}: {html}"
            );
        }
        // The other workspace's app, and the Studio itself, show no brand.
        for path in [format!("/a/{}", "3".repeat(64)), "/".to_owned()] {
            let html = page(&f, "studio.local.test", &path).await;
            assert!(
                !html.contains("untl-brand") && !html.contains("Acme"),
                "{path}: {html}"
            );
        }
        // Once the other workspace saves its own brand, each app shows only its own.
        let theirs = json!({"name":"Beta Co","accent":"#b42318"});
        assert_eq!(
            call(
                &f,
                "studio.local.test",
                "POST",
                "/api/brand",
                &other,
                Some(theirs)
            )
            .await
            .0,
            200
        );
        let html = page(&f, "studio.local.test", &format!("/a/{}", "3".repeat(64))).await;
        assert!(html.contains("Beta Co") && !html.contains("Acme"), "{html}");
        let html = page(&f, "support.example.test", "/").await;
        assert!(
            html.contains("Acme Ops") && !html.contains("Beta Co"),
            "{html}"
        );
    }


    #[tokio::test]
    async fn a_free_plan_link_carries_the_made_with_flag() {
        // A self-hosted server on the free evaluation license keeps the footer.
        crate::license::mark_evaluation_for_test();
        let (f, _owner) = fixture().await;
        let html = page(&f, "studio.local.test", &format!("/a/{}", "1".repeat(64))).await;
        assert!(
            html.contains("<meta name=\"untl-made-with\" content=\"1\">"),
            "{html}"
        );
    }

    /// Give app `a` a deals table and functions, then add two people's rows as the owner.
    async fn deals_app(f: &Fixture, owner: &str, a: &str) -> (String, String) {
        let tables = crate::tables::parse_tables(Some(&json!({
            "deals": {"columns": {"name": {"type": "text"}, "email": {"type": "text"}}}
        })))
        .unwrap();
        let functions = crate::tables::parse_functions(Some(&json!({
            "add": {"code": "function (input, db) { return db.insert('deals', input); }"},
            "one": {"code": "function (input, db) { return db.get('deals', input.id); }"},
            "rename": {"code": "function (input, db) { return db.update('deals', input.id, {name: input.name}); }"}
        })))
        .unwrap();
        let snapshot = json!({"tables": tables, "functions": functions}).to_string();
        let id = a.to_owned();
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE custom_apps SET snapshot=?1 WHERE id=?2", params![snapshot, id])?;
            Ok(())
        })
        .await
        .unwrap();
        let mut ids = Vec::new();
        for (name, email) in [("Ana deal", "ana@acme.test"), ("Bob deal", "bob@beta.test")] {
            let (code, out, _) = call(
                f,
                "studio.local.test",
                "POST",
                &format!("/api/apps/{a}/fn/add"),
                owner,
                Some(json!({"input": {"name": name, "email": email}})),
            )
            .await;
            assert_eq!(code, 200, "{out}");
            ids.push(out["output"]["id"].as_str().unwrap().to_owned());
        }
        (ids[0].clone(), ids[1].clone())
    }

    #[tokio::test]
    async fn a_signed_in_person_reads_and_changes_only_their_own_rows() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let host = "deals.example.test";
        connect(&f, &owner, &a, host, json!({"mode":"open"})).await;
        let (_ana_row, bob_row) = deals_app(&f, &owner, &a).await;
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;

        // No rule yet: a signed-in person sees no rows; only the owner does.
        let (code, out, _) = call(&f, host, "GET", "/api/site/tables/deals", &ana, None).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["rows"], json!([]));

        let rule = json!({"rule": {"kind": "match", "field": "email", "by": "email"}});
        let path = format!("/api/apps/{a}/rows");
        let (code, out, _) = call(&f, "studio.local.test", "POST", &path, &owner, Some(rule)).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["sentence"], "Each person sees rows where email matches their email.");

        let (_, mine, _) = call(&f, host, "GET", "/api/site/tables/deals", &ana, None).await;
        let names: Vec<&str> = mine["rows"].as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["Ana deal"]);

        // Another person's row: a get reads nothing, an update is 404 and changes nothing.
        let (code, out, _) = call(&f, host, "POST", "/api/site/fn/one", &ana, Some(json!({"input": {"id": bob_row}}))).await;
        assert_eq!((code, &out["output"]), (200, &Value::Null), "{out}");
        let (code, out, _) = call(&f, host, "POST", "/api/site/fn/rename", &ana,
            Some(json!({"input": {"id": bob_row, "name": "taken"}}))).await;
        assert_eq!(code, 404, "{out}");
        // A row added for someone else is refused; an empty field becomes the person's own.
        let (code, out, _) = call(&f, host, "POST", "/api/site/fn/add", &ana,
            Some(json!({"input": {"name": "sneak", "email": "bob@beta.test"}}))).await;
        assert_eq!(code, 403, "{out}");
        let (code, out, _) = call(&f, host, "POST", "/api/site/fn/add", &ana,
            Some(json!({"input": {"name": "Ana two"}}))).await;
        assert_eq!((code, out["output"]["email"].as_str()), (200, Some("ana@acme.test")), "{out}");

        let (_, all, _) = call(&f, "studio.local.test", "GET", &format!("/api/apps/{a}/tables/deals"), &owner, None).await;
        let bob = all["rows"].as_array().unwrap().iter().find(|r| r["id"] == json!(bob_row)).unwrap().clone();
        assert_eq!(bob["name"], "Bob deal");

        // View-as shows the owner exactly what Ana gets.
        let (_, mine, _) = call(&f, host, "GET", "/api/site/tables/deals", &ana, None).await;
        let (code, seen, _) = call(&f, "studio.local.test", "POST", &format!("/api/apps/{a}/view-as"), &owner,
            Some(json!({"email": "Ana@Acme.test"}))).await;
        assert_eq!(code, 200, "{seen}");
        assert_eq!(seen["tables"]["deals"]["rows"], mine["rows"]);
        assert_eq!(mine["rows"].as_array().unwrap().len(), 2);
    }


    #[tokio::test]
    async fn a_signed_in_person_is_refused_an_owner_only_action_and_the_refusal_is_logged() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let host = "deals.example.test";
        connect(&f, &owner, &a, host, json!({"mode":"open"})).await;
        let tables = crate::tables::parse_tables(Some(&json!({
            "deals": {"columns": {"name": {"type": "text"}, "risk": {"type": "yesno"}}}
        })))
        .unwrap();
        let functions = crate::tables::parse_functions(Some(&json!({
            "add": {"label": "Add deal", "who": "anyone", "writes": ["deals"],
                "code": "function (input, db) { return db.insert('deals', {name: input.name}); }"},
            "mark": {"label": "Mark churn risk", "who": ["owner"], "writes": ["deals"],
                "code": "function (input, db) { return db.update('deals', input.id, {risk: true}); }"},
            "who": {"code": "function (input, db, ctx) { return ctx.user; }"}
        })))
        .unwrap();
        let snapshot = json!({"tables": tables, "functions": functions}).to_string();
        let id = a.clone();
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE custom_apps SET snapshot=?1 WHERE id=?2", params![snapshot, id])?;
            Ok(())
        })
        .await
        .unwrap();
        let rule = json!({"rule": {"kind": "all", "confirm": true}});
        let (code, out, _) = call(&f, "studio.local.test", "POST", &format!("/api/apps/{a}/rows"), &owner, Some(rule)).await;
        assert_eq!(code, 200, "{out}");
        let ana = sign_in(&f, host, &a, "ana@acme.test").await;
        let (code, added, _) = call(&f, host, "POST", "/api/site/fn/add", &ana, Some(json!({"input": {"name": "Acme"}}))).await;
        assert_eq!(code, 200, "{added}");
        let row = added["output"]["id"].as_str().unwrap().to_owned();
        let (code, out, _) = call(&f, host, "POST", "/api/site/fn/mark", &ana, Some(json!({"input": {"id": row}}))).await;
        assert_eq!(code, 403, "{out}");
        let (_, seen, _) = call(&f, host, "GET", "/api/site/tables/deals", &ana, None).await;
        assert_eq!(seen["rows"][0]["risk"], Value::Null);
        // ctx.user is the session's person, whatever the input says.
        let (_, who, _) = call(&f, host, "POST", "/api/site/fn/who", &ana,
            Some(json!({"input": {"user": {"email": "boss@acme.test", "role": "owner"}}}))).await;
        assert_eq!(who["output"], json!({"email": "ana@acme.test", "role": "user"}));
        // The person cannot read the log; the owner sees both calls with Ana's email.
        let (code, _, _) = call(&f, host, "GET", &format!("/api/apps/{a}/activity"), &ana, None).await;
        assert_ne!(code, 200);
        let (code, log, _) = call(&f, "studio.local.test", "GET", &format!("/api/apps/{a}/activity"), &owner, None).await;
        assert_eq!(code, 200, "{log}");
        let entries: Vec<(&str, &str, bool)> = log["entries"].as_array().unwrap().iter()
            .map(|e| (e["action"].as_str().unwrap(), e["caller"].as_str().unwrap(), e["ok"].as_bool().unwrap()))
            .collect();
        assert_eq!(entries, vec![("who", "ana@acme.test", true), ("mark", "ana@acme.test", false), ("add", "ana@acme.test", true)]);
    }

    #[tokio::test]
    async fn publishing_everyone_all_customer_rows_needs_a_confirm() {
        let (f, owner) = fixture().await;
        let a = "a".repeat(32);
        let tables = crate::tables::parse_tables(Some(&json!({
            "customers": {"object": "customer", "columns": {"name": {"type": "text"}, "email": {"type": "text"}}}
        })))
        .unwrap();
        let snapshot = json!({"tables": tables}).to_string();
        let id = a.clone();
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE custom_apps SET snapshot=?1 WHERE id=?2", params![snapshot, id])?;
            Ok(())
        })
        .await
        .unwrap();
        let path = format!("/api/apps/{a}/rows");
        let everyone = json!({"rule": {"kind": "all", "confirm": true}});
        let (code, out, _) = call(&f, "studio.local.test", "POST", &path, &owner, Some(everyone)).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["check"]["blocked"], true, "{out}");
        let attach = json!({"method":"attach","hostname":"crm.example.test","signIn":{"mode":"open"}});
        let (code, out) = domain(&f, &owner, &a, attach.clone()).await;
        assert_eq!(code, 403, "{out}");
        let mut confirmed = attach;
        confirmed["confirmExposure"] = json!(true);
        let (code, out) = domain(&f, &owner, &a, confirmed).await;
        assert_eq!(code, 200, "{out}");
    }
}
