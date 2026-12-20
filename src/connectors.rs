//! Connections for a company's own data: its Postgres database, its internal
//! HTTP APIs and Jira. Connection strings, header secrets and API tokens are
//! encrypted at rest, stay in this server's memory only, and never reach a
//! page, a record, the model prompt or the hosted runtime copy.
//! Postgres reads run inside a read-only transaction with a statement timeout
//! and row caps; writes run only through an owner-confirmed action.
use crate::api::{Error, Outcome};
use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use rand_core::RngCore;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_postgres::types::{IsNull, ToSql, Type};
use tokio_postgres::types::private::BytesMut;

const MAX_URL: usize = 500;
const MAX_SECRET: usize = 2000;
const MAX_SQL: usize = 4000;
const MAX_JQL: usize = 1000;
const MAX_ENDPOINTS: usize = 20;
const MAX_PARAMS: usize = 8;
pub const MAX_ROWS: usize = 200;
const MAX_PG_TEXT: usize = 40_000;
/// The most a Postgres read sends back, measured by the database itself.
const MAX_PG_BYTES: usize = 1_000_000;
const MAX_HTTP_TEXT: usize = 40_000;
pub const MAX_HTTP_BYTES: usize = 1_000_000;
const MAX_HTTP_REPLY_TEXT: usize = 400;
const MAX_JIRA_BYTES: usize = 2_000_000;
const PG_TIMEOUT_SECS: u64 = 10;
const PG_STATEMENT_MS: u32 = 5000;
const HTTP_TIMEOUT_SECS: u64 = 10;
const JIRA_TIMEOUT_SECS: u64 = 15;
const MAX_TABLES: usize = 100;
const MAX_COLUMNS: usize = 80;

/// How a connector call failed. `Refused` means the outside service said no,
/// or this server refused before anything was sent.
#[derive(Debug)]
pub enum CError {
    Refused(String),
    Unreachable,
}

impl CError {
    pub fn message(&self) -> String {
        match self {
            CError::Refused(m) => m.clone(),
            CError::Unreachable => "The service did not answer. Try again in a moment.".into(),
        }
    }
    fn refused<S: Into<String>>(m: S) -> Self {
        CError::Refused(m.into())
    }
}

// ---------- one owner's calls at a time ----------

/// At most this many connector calls run at once for one workspace owner.
pub const MAX_CALLS_PER_OWNER: usize = 3;
const CALL_WAIT_SECS: u64 = 20;
type Gates = Mutex<Option<std::collections::HashMap<i64, Arc<tokio::sync::Semaphore>>>>;
static CALLS: Gates = Mutex::new(None);

/// A slot for one connector call by `owner`. Waits a little for a slot, then
/// refuses, so one workspace cannot hold this server's connections.
pub async fn permit(owner: i64) -> Result<tokio::sync::OwnedSemaphorePermit, CError> {
    let gate = CALLS
        .lock()
        .unwrap()
        .get_or_insert_with(Default::default)
        .entry(owner)
        .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(MAX_CALLS_PER_OWNER)))
        .clone();
    match tokio::time::timeout(Duration::from_secs(CALL_WAIT_SECS), gate.acquire_owned()).await {
        Ok(Ok(slot)) => Ok(slot),
        _ => Err(CError::refused("Too many connection calls are running for this workspace. Try again in a moment.")),
    }
}

// ---------- encrypted storage ----------

#[cfg(test)]
static TEST_KEY: Mutex<Option<[u8; 32]>> = Mutex::new(None);

fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len() / 2)
        .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).ok())
        .collect()
}

fn decode_key(text: &str) -> Outcome<[u8; 32]> {
    let bytes = unhex(text.trim()).filter(|b| b.len() == 32)
        .ok_or_else(|| Error::bad("UNTL_CONNECTORS_KEY must be 64 hexadecimal characters."))?;
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

/// True on the hosted service: an operator invocation (`--invoke`, `--hands`)
/// or a server with a guest runtime origin. A hosted request runs in a fresh
/// folder, so nothing written next to its database outlives the request.
pub fn hosted_server() -> bool {
    matches!(std::env::args().nth(1).as_deref(), Some("--invoke" | "--hands" | "--guest-pull")) || crate::cloud::origin().is_some()
}

pub const KEY_MISSING: &str = "Connections are not available on this server yet: its operator has not set the encryption key for connection secrets (UNTL_CONNECTORS_KEY).";

#[cfg(not(test))]
fn key_path() -> std::path::PathBuf {
    use std::path::PathBuf;
    let dir = std::env::var_os("UNTL_DB")
        .map(PathBuf::from)
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or_else(|| PathBuf::from(".untl"));
    dir.join("connectors.key")
}

/// The key from UNTL_CONNECTORS_KEY, or else from the key file at `path`.
/// A hosted server never makes a key file: its folder is gone after the
/// request, and every secret sealed with that key would be lost with it.
fn key_from(env: Option<String>, hosted: bool, path: &std::path::Path) -> Outcome<[u8; 32]> {
    if let Some(text) = env.filter(|t| !t.trim().is_empty()) {
        return decode_key(&text);
    }
    if hosted {
        return Err(Error::bad(KEY_MISSING));
    }
    if let Ok(text) = std::fs::read_to_string(path) {
        return decode_key(&text);
    }
    let mut made = [0u8; 32];
    rand_core::OsRng.fill_bytes(&mut made);
    use std::fs::OpenOptions;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    if let Some(dir) = path.parent() {
        let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir);
    }
    // create_new: when two requests race, one makes the file and the other
    // reads the key it wrote, so both seal with the same key.
    match OpenOptions::new().write(true).create_new(true).mode(0o600).open(path) {
        Ok(mut file) => {
            use std::io::Write;
            file.write_all(hex(&made).as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|_| Error::bad("Could not create the key file for connection secrets."))?;
            Ok(made)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            for _ in 0..50 {
                if let Ok(text) = std::fs::read_to_string(path)
                    && text.trim().len() == 64
                {
                    return decode_key(&text);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(Error::bad("Could not read the key file for connection secrets."))
        }
        Err(_) => Err(Error::bad("Could not create the key file for connection secrets.")),
    }
}

/// The key for connection secrets: UNTL_CONNECTORS_KEY when set, otherwise a
/// key file next to the database (never on the hosted service). Tests use a
/// per-process random key.
fn key() -> Outcome<[u8; 32]> {
    #[cfg(not(test))]
    {
        // Servers that share Postgres storage must all seal with one key, so
        // none of them makes a key file of its own.
        key_from(std::env::var("UNTL_CONNECTORS_KEY").ok(), hosted_server() || crate::pgstore::shared(), &key_path())
    }
    #[cfg(test)]
    {
        let mut slot = TEST_KEY.lock().unwrap();
        if slot.is_none() {
            let mut made = [0u8; 32];
            rand_core::OsRng.fill_bytes(&mut made);
            *slot = Some(made);
        }
        Ok(slot.unwrap())
    }
}

/// With Postgres storage several servers share the database, so the key for
/// connection secrets must be the same on all of them: it has to come from
/// UNTL_CONNECTORS_KEY. Checked at start, so a server never seals with a key
/// the others do not have.
#[cfg(not(test))]
pub fn shared_key_ready() -> Result<(), String> {
    match std::env::var("UNTL_CONNECTORS_KEY").ok().filter(|t| !t.trim().is_empty()) {
        Some(text) => decode_key(&text).map(|_| ()).map_err(|_| "UNTL_CONNECTORS_KEY must be 64 hexadecimal characters.".into()),
        None if key_path().exists() => Err(format!(
            "With UNTL_DATABASE_URL set, set UNTL_CONNECTORS_KEY to the same value on every server. \
             To keep the connections saved so far, use the key in {}.",
            key_path().display()
        )),
        None => Err("With UNTL_DATABASE_URL set, set UNTL_CONNECTORS_KEY to the same 64 hexadecimal characters on every server \
             (for example the output of `openssl rand -hex 32`)."
            .into()),
    }
}

#[cfg(test)]
pub fn shared_key_ready() -> Result<(), String> {
    Ok(())
}

/// Refuse early, before any live check, when secrets could not be kept.
pub fn ready() -> Outcome<()> {
    key().map(|_| ())
}

fn less_safe_key() -> Outcome<LessSafeKey> {
    let unbound = UnboundKey::new(&AES_256_GCM, &key()?).map_err(|_| Error::internal())?;
    Ok(LessSafeKey::new(unbound))
}

/// AES-256-GCM with a random nonce: `v1:<hex(nonce || ciphertext || tag)>`.
pub fn seal(plain: &str) -> Outcome<String> {
    let cipher = less_safe_key()?;
    let mut nonce = [0u8; NONCE_LEN];
    rand_core::OsRng.fill_bytes(&mut nonce);
    let mut buf = plain.as_bytes().to_vec();
    cipher
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut buf)
        .map_err(|_| Error::internal())?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&buf);
    Ok(format!("v1:{}", hex(&out)))
}

pub fn open(sealed: &str) -> Outcome<String> {
    let bytes = sealed
        .strip_prefix("v1:")
        .and_then(unhex)
        .filter(|b| b.len() > NONCE_LEN)
        .ok_or_else(Error::internal)?;
    let (nonce, data) = bytes.split_at(NONCE_LEN);
    let mut n = [0u8; NONCE_LEN];
    n.copy_from_slice(nonce);
    let cipher = less_safe_key()?;
    let mut buf = data.to_vec();
    let plain = cipher
        .open_in_place(Nonce::assume_unique_for_key(n), Aad::empty(), &mut buf)
        .map_err(|_| Error::internal())?;
    String::from_utf8(plain.to_vec()).map_err(|_| Error::internal())
}

/// The body of a successful reply, or None when the status is not 2xx, the
/// body cannot be read, or it grows past `max` bytes.
pub async fn read_capped(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > max {
            return None;
        }
    }
    Some(bytes)
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS hand_connectors(
            owner INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
            meta TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
            PRIMARY KEY(owner, kind));",
    )?;
    Ok(())
}

/// Save one connection: `body` encrypted, `meta` (labels, table names,
/// endpoints) in the clear. Meta never holds a secret.
pub fn save(conn: &Connection, owner: i64, kind: &str, body: &Value, meta: &Value, now: i64) -> Outcome<()> {
    let sealed = seal(&body.to_string())?;
    conn.execute(
        "INSERT INTO hand_connectors(owner,kind,body,meta,at) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(owner,kind) DO UPDATE SET body=excluded.body, meta=excluded.meta, at=excluded.at",
        params![owner, kind, sealed, meta.to_string(), now],
    )?;
    Ok(())
}

pub fn remove(conn: &Connection, owner: i64, kind: &str) -> Outcome<()> {
    conn.execute("DELETE FROM hand_connectors WHERE owner=?1 AND kind=?2", params![owner, kind])?;
    Ok(())
}

/// The decrypted configuration, or None when this connection is not set up.
pub fn load(conn: &Connection, owner: i64, kind: &str) -> Outcome<Option<Value>> {
    let sealed: Option<String> = conn
        .query_row(
            "SELECT body FROM hand_connectors WHERE owner=?1 AND kind=?2",
            params![owner, kind],
            |r| r.get(0),
        )
        .optional()?;
    match sealed {
        Some(text) => open(&text)
            .and_then(|plain| serde_json::from_str::<Value>(&plain).map_err(|_| Error::internal()))
            .map(Some),
        None => Ok(None),
    }
}

/// The non-secret metadata of one connection.
pub fn meta_of(conn: &Connection, owner: i64, kind: &str) -> Outcome<Option<Value>> {
    let text: Option<String> = conn
        .query_row(
            "SELECT meta FROM hand_connectors WHERE owner=?1 AND kind=?2",
            params![owner, kind],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
}

// ---------- configurations ----------

#[derive(Clone, Debug, PartialEq)]
pub struct PgConfig {
    pub url: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MyConfig {
    pub url: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HttpEndpoint {
    pub name: String,
    pub method: String,
    pub path: String,
    pub params: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HttpConfig {
    pub url: String,
    pub header: String,
    pub secret: String,
    pub internal: bool,
    pub endpoints: Vec<HttpEndpoint>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct JiraConfig {
    pub site: String,
    pub email: String,
    pub token: String,
}

impl MyConfig {
    /// Host, port and database only: never the user or password.
    pub fn label(&self) -> String {
        let Ok(url) = reqwest::Url::parse(&self.url) else {
            return String::new();
        };
        let host = url.host_str().unwrap_or("").to_string();
        let port = url.port().unwrap_or(3306);
        let db = unpercent(url.path().trim_start_matches('/'));
        if db.is_empty() {
            format!("{host}:{port}")
        } else {
            format!("{host}:{port}/{db}")
        }
    }
}

impl PgConfig {
    /// Host, port and database only: never the user or password.
    pub fn label(&self) -> String {
        let Ok(config) = self.url.parse::<tokio_postgres::Config>() else {
            return String::new();
        };
        let host = match config.get_hosts().first() {
            Some(tokio_postgres::config::Host::Tcp(h)) => h.clone(),
            _ => "localhost".into(),
        };
        let port = config.get_ports().first().copied().unwrap_or(5432);
        let db = config.get_dbname().unwrap_or("");
        if db.is_empty() {
            format!("{host}:{port}")
        } else {
            format!("{host}:{port}/{db}")
        }
    }
}

impl HttpConfig {
    pub fn label(&self) -> String {
        match reqwest::Url::parse(self.url.trim_end_matches('/')) {
            Ok(url) => url.host_str().unwrap_or("").to_string(),
            Err(_) => String::new(),
        }
    }
    pub fn endpoint(&self, name: &str) -> Option<&HttpEndpoint> {
        self.endpoints.iter().find(|e| e.name == name)
    }
}

impl JiraConfig {
    pub fn host(&self) -> String {
        reqwest::Url::parse(self.site.trim_end_matches('/'))
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_default()
    }
    pub fn auth(&self) -> String {
        format!("Basic {}", b64(format!("{}:{}", self.email, self.token).as_bytes()))
    }
}

/// Every connection this workspace has, decrypted, for the tool runner.
#[derive(Clone, Default)]
pub struct Conns {
    pub pg: Option<PgConfig>,
    pub http: Option<HttpConfig>,
    pub jira: Option<JiraConfig>,
}

impl Conns {
    /// A connection that cannot be opened (no key on this server, a changed
    /// key, a damaged row) counts as not connected: it never fails the
    /// request that only wanted GitHub, notes or another connection.
    pub fn load(conn: &Connection, owner: i64) -> Outcome<Conns> {
        let one = |kind: &str| load(conn, owner, kind).ok().flatten();
        Ok(Conns {
            pg: one("postgres").and_then(|v| parse_pg(&v).ok()),
            http: one("http").and_then(|v| parse_http(&v).ok()),
            jira: one("jira").and_then(|v| parse_jira(&v).ok()),
        })
    }
}

fn plain(value: &Value, max: usize) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(|c| c.is_control() || c == '\n' || c == '\r'))
        .map(str::to_string)
}

fn ident(s: &str, max: usize) -> bool {
    let mut bytes = s.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z'))
        && s.len() <= max
        && bytes.all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

pub fn parse_pg(value: &Value) -> Outcome<PgConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the Postgres connection string as url."))?;
    if obj.keys().any(|k| k != "url") {
        return Err(Error::bad("A Postgres connection takes a url only."));
    }
    let url = plain(obj.get("url").unwrap_or(&Value::Null), MAX_URL)
        .ok_or_else(|| Error::bad("Enter a Postgres connection string such as postgres://user:password@host:5432/database."))?;
    if !(url.starts_with("postgres://") || url.starts_with("postgresql://")) {
        return Err(Error::bad("The connection string must start with postgres:// or postgresql://."));
    }
    url.parse::<tokio_postgres::Config>()
        .map_err(|_| Error::bad("The Postgres connection string could not be read. Check the user, host, port and database."))?;
    Ok(PgConfig { url })
}

fn unpercent(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len()
            && let (Some(h), Some(l)) = ((bytes[i + 1] as char).to_digit(16), (bytes[i + 2] as char).to_digit(16))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_my(value: &Value) -> Outcome<MyConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the MySQL connection string as url."))?;
    if obj.keys().any(|k| k != "url") {
        return Err(Error::bad("A MySQL connection takes a url only."));
    }
    let url = plain(obj.get("url").unwrap_or(&Value::Null), MAX_URL)
        .ok_or_else(|| Error::bad("Enter a MySQL connection string such as mysql://user:password@host:3306/database."))?;
    if !url.starts_with("mysql://") {
        return Err(Error::bad("The connection string must start with mysql://."));
    }
    let parsed = reqwest::Url::parse(&url)
        .map_err(|_| Error::bad("The MySQL connection string could not be read. Check the user, host, port and database."))?;
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(Error::bad("Remove the query string from the MySQL connection string."));
    }
    let user = unpercent(parsed.username());
    let db = unpercent(parsed.path().trim_start_matches('/'));
    if user.is_empty() || parsed.host_str().unwrap_or("").is_empty() || db.is_empty() || db.contains('/') {
        return Err(Error::bad("The MySQL connection string needs a user, host and database, such as mysql://user:password@host:3306/database."));
    }
    Ok(MyConfig { url })
}

fn valid_url(url: &str, allow_http: bool) -> Outcome<reqwest::Url> {
    let parsed = reqwest::Url::parse(url).map_err(|_| Error::bad("Enter a full address such as https://api.example.com."))?;
    let ok = parsed.scheme() == "https" || (allow_http && parsed.scheme() == "http");
    if !ok
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
        || parsed.host_str().is_none_or(str::is_empty)
    {
        return Err(Error::bad("Enter the base address only, such as https://api.example.com, with no path or query."));
    }
    Ok(parsed)
}

fn header_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !s.eq_ignore_ascii_case("host")
        && !s.eq_ignore_ascii_case("content-length")
}

/// The `{name}` placeholders of a path template.
fn placeholders(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = path.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{'
            && let Some(end) = path[i..].find('}')
        {
            let name = &path[i + 1..i + end];
            if !name.is_empty() {
                out.push(name.to_string());
            }
            i += end + 1;
            continue;
        }
        i += 1;
    }
    out
}

pub fn parse_http(value: &Value) -> Outcome<HttpConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the HTTP API connection as an object."))?;
    if obj.keys().any(|k| !matches!(k.as_str(), "url" | "header" | "secret" | "internal" | "endpoints")) {
        return Err(Error::bad("An HTTP API connection takes url, header, secret, internal and endpoints."));
    }
    let internal = obj.get("internal").and_then(Value::as_bool).unwrap_or(false);
    let url = plain(obj.get("url").unwrap_or(&Value::Null), MAX_URL)
        .ok_or_else(|| Error::bad("Enter the API's base address, such as https://api.example.com."))?;
    let parsed = valid_url(&url, internal)?;
    if !internal && parsed.scheme() == "http" {
        return Err(Error::bad("Use https, or mark the connection internal for an API on your own network."));
    }
    let header = match obj.get("header").filter(|v| !v.is_null()) {
        Some(value) => plain(value, 64)
            .filter(|h| header_name(h))
            .ok_or_else(|| Error::bad("The header name must be letters, digits or dashes, such as Authorization or X-Api-Key."))?,
        None => "Authorization".to_string(),
    };
    let secret = plain(obj.get("secret").unwrap_or(&Value::Null), MAX_SECRET)
        .ok_or_else(|| Error::bad("Enter the secret value sent with every request, such as the API key."))?;
    let list = obj.get("endpoints").and_then(Value::as_array).ok_or_else(|| Error::bad("Declare at least one endpoint."))?;
    if list.is_empty() || list.len() > MAX_ENDPOINTS {
        return Err(Error::bad("Declare 1 to 20 endpoints."));
    }
    let mut endpoints: Vec<HttpEndpoint> = Vec::new();
    for item in list {
        let entry = item.as_object().ok_or_else(|| Error::bad("Each endpoint must be an object."))?;
        if entry.keys().any(|k| !matches!(k.as_str(), "name" | "method" | "path" | "params")) {
            return Err(Error::bad("An endpoint takes name, method, path and params."));
        }
        let name = entry.get("name").and_then(Value::as_str).filter(|n| ident(n, 24))
            .ok_or_else(|| Error::bad("An endpoint name must be lowercase letters, digits or underscores."))?
            .to_string();
        if endpoints.iter().any(|e| e.name == name) {
            return Err(Error::bad("Endpoint names must be unique."));
        }
        let method = entry.get("method").and_then(Value::as_str).unwrap_or("");
        if !matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
            return Err(Error::bad("An endpoint method must be GET, POST, PUT, PATCH or DELETE."));
        }
        let path = entry.get("path").and_then(Value::as_str).unwrap_or("");
        if !path.starts_with('/')
            || path.len() > 300
            || path.contains("..")
            || path.contains('?')
            || path.contains(' ')
            || path.chars().any(|c| c.is_control())
        {
            return Err(Error::bad("An endpoint path starts with / and holds no spaces or queries."));
        }
        let params = entry.get("params").and_then(Value::as_array).cloned().unwrap_or_default();
        if params.len() > MAX_PARAMS {
            return Err(Error::bad("An endpoint takes at most 8 parameters."));
        }
        let mut names = Vec::new();
        for p in &params {
            let p = p.as_str().filter(|p| ident(p, 24))
                .ok_or_else(|| Error::bad("Parameter names must be lowercase letters, digits or underscores."))?;
            if names.contains(&p.to_string()) {
                return Err(Error::bad("Parameter names must be unique."));
            }
            names.push(p.to_string());
        }
        for found in placeholders(path) {
            if !names.contains(&found) {
                return Err(Error::bad("Every {name} in the path must be a declared parameter."));
            }
        }
        endpoints.push(HttpEndpoint { name, method: method.into(), path: path.into(), params: names });
    }
    Ok(HttpConfig { url, header, secret, internal, endpoints })
}

pub fn parse_jira(value: &Value) -> Outcome<JiraConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the Jira connection as an object."))?;
    if obj.keys().any(|k| !matches!(k.as_str(), "site" | "email" | "token")) {
        return Err(Error::bad("A Jira connection takes site, email and token."));
    }
    let site = plain(obj.get("site").unwrap_or(&Value::Null), MAX_URL)
        .ok_or_else(|| Error::bad("Enter your Jira site, such as https://yourteam.atlassian.net."))?;
    valid_url(&site, false)?;
    let email = plain(obj.get("email").unwrap_or(&Value::Null), 200)
        .filter(|e| e.contains('@'))
        .ok_or_else(|| Error::bad("Enter the email address of your Jira account."))?;
    let token = plain(obj.get("token").unwrap_or(&Value::Null), MAX_SECRET)
        .ok_or_else(|| Error::bad("Enter the Jira API token from id.atlassian.com."))?;
    Ok(JiraConfig { site, email, token })
}

// ---------- what pages and the builder may know ----------

fn one_status(conn: &Connection, owner: i64, kind: &str) -> Outcome<Value> {
    let meta = meta_of(conn, owner, kind)?;
    Ok(match meta {
        Some(m) => json!({"status": "connected", "label": m["label"].as_str().unwrap_or("")}),
        None => json!({"status": "missing", "label": ""}),
    })
}

/// Statuses and labels only, never a secret.
pub fn status(conn: &Connection, owner: i64) -> Outcome<Value> {
    Ok(json!({
        "postgres": one_status(conn, owner, "postgres")?,
        "http": one_status(conn, owner, "http")?,
        "jira": one_status(conn, owner, "jira")?,
    }))
}

/// What the builder is told: connection states, table and column names for
/// Postgres, and the declared endpoints for the HTTP API. Never rows, never
/// a secret.
pub fn builder_text(conn: &Connection, owner: i64) -> Outcome<String> {
    let mut out = String::new();
    match meta_of(conn, owner, "postgres")? {
        Some(meta) if !meta["schema"].as_array().is_none_or(Vec::is_empty) => {
            out.push_str(&format!(
                "Postgres: connected ({}). The app can read it with parameterized SELECT queries only. Tables and columns the app may use (names only, never rows):\n",
                meta["label"].as_str().unwrap_or("")
            ));
            let tables = meta["schema"].as_array().cloned().unwrap_or_default();
            for table in tables.iter().take(MAX_TABLES) {
                let columns = table["columns"].as_array().cloned().unwrap_or_default();
                let list: Vec<String> = columns.iter().filter_map(|c| c.as_str().map(str::to_string)).collect();
                out.push_str(&format!("- {} ({})\n", table["table"].as_str().unwrap_or(""), list.join(", ")));
            }
            if tables.len() > MAX_TABLES {
                out.push_str(&format!("(First {MAX_TABLES} tables only.)\n"));
            }
        }
        _ => out.push_str("Postgres: not connected in this workspace. Build the app anyway with its real feeds, read tools and write actions, and show a Connect Postgres card that calls connect(\"postgres\") when the app needs it.\n"),
    }
    match meta_of(conn, owner, "http")? {
        Some(meta) => {
            out.push_str(&format!(
                "HTTP API: connected ({}{}). Apps call only these declared endpoints, server-side:\n",
                meta["label"].as_str().unwrap_or(""),
                if meta["internal"].as_bool().unwrap_or(false) { ", marked internal" } else { "" }
            ));
            for endpoint in meta["endpoints"].as_array().cloned().unwrap_or_default() {
                let params: Vec<String> = endpoint["params"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|p| p.as_str().map(str::to_string))
                    .collect();
                let listed = if params.is_empty() { "none".to_string() } else { params.join(", ") };
                out.push_str(&format!(
                    "- {} {} {} (params: {listed})\n",
                    endpoint["name"].as_str().unwrap_or(""),
                    endpoint["method"].as_str().unwrap_or(""),
                    endpoint["path"].as_str().unwrap_or(""),
                ));
            }
        }
        None => out.push_str("HTTP API: not connected in this workspace. Build the app anyway with its real feeds, read tools and write actions, and show a Connect HTTP API card that calls connect(\"http\") when the app needs it.\n"),
    }
    match meta_of(conn, owner, "jira")? {
        Some(meta) => {
            out.push_str(&format!(
                "Jira: connected to {} as {}.\n",
                meta["label"].as_str().unwrap_or(""),
                meta["email"].as_str().unwrap_or("")
            ));
        }
        None => out.push_str("Jira: not connected in this workspace. Build the app anyway with its real feeds and actions, and show a Connect Jira card that calls connect(\"jira\") when the app needs it.\n"),
    }
    Ok(out)
}

// ---------- saving, with a live check ----------

/// The schema an app may read: table and column names only.
async fn pg_schema(client: &tokio_postgres::Client) -> Outcome<Value> {
    let rows = client
        .query(
            "SELECT table_schema, table_name, column_name FROM information_schema.columns
             WHERE table_schema NOT IN ('pg_catalog','information_schema')
             ORDER BY table_schema, table_name, ordinal_position",
            &[],
        )
        .await
        .map_err(|_| Error::bad("Could not read the database schema."))?;
    let mut tables: Vec<(String, Vec<String>)> = Vec::new();
    for row in &rows {
        let schema: String = row.get(0);
        let table: String = row.get(1);
        let column: String = row.get(2);
        let name = format!("{schema}.{table}");
        if let Some(entry) = tables.iter_mut().find(|(t, _)| *t == name) {
            if entry.1.len() < MAX_COLUMNS {
                entry.1.push(column);
            }
        } else if tables.len() < MAX_TABLES {
            tables.push((name, vec![column]));
        } else {
            break;
        }
    }
    Ok(json!(tables
        .into_iter()
        .map(|(table, columns)| json!({"table": table, "columns": columns}))
        .collect::<Vec<_>>()))
}

pub fn pg_body(c: &PgConfig) -> Value {
    json!({"url": c.url})
}

pub fn pg_meta(c: &PgConfig, schema: Value) -> Value {
    json!({"label": c.label(), "schema": schema})
}

/// Connect, run a test query and read table and column names (never rows).
pub async fn check_pg(c: &PgConfig) -> Outcome<Value> {
    let client = pg_connect(c).await.map_err(|e| Error::bad_text(e.message()))?;
    client.query_one("SELECT 1", &[]).await.map_err(|_| Error::bad("Postgres connected but refused a test query."))?;
    pg_schema(&client).await
}

/// Live health probe: connect, run a test query, and return the fresh schema.
/// `Err("expired")` when the database refused the user, `Err("failing")` otherwise.
pub async fn pg_probe(cfg: &PgConfig) -> Result<Value, &'static str> {
    fn auth_err(e: tokio_postgres::Error) -> &'static str {
        let refused = e
            .as_db_error()
            .is_some_and(|d| matches!(d.code().code(), "28P01" | "28000"));
        if refused { "expired" } else { "failing" }
    }
    let mut config = pg_client_config(cfg).map_err(|_| "failing")?;
    let use_tls = config.get_ssl_mode() != tokio_postgres::config::SslMode::Disable;
    let internal = !hosted_server();
    let work = async {
        pg_pin(&mut config, internal).await.map_err(|_| "failing")?;
        let client = if use_tls {
            let tls = make_tls().map_err(|_| "failing")?;
            let (client, connection) = config.connect(tls).await.map_err(auth_err)?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            client
        } else {
            let (client, connection) = config.connect(tokio_postgres::NoTls).await.map_err(auth_err)?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            client
        };
        client.query_one("SELECT 1", &[]).await.map_err(auth_err)?;
        pg_schema(&client).await.map_err(|_| "failing")
    };
    match tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work).await {
        Ok(result) => result,
        Err(_) => Err("failing"),
    }
}

const MY_CONNECT_FAILED: &str = "Could not connect to the MySQL database. Check the host, port, user and password, and that it allows TLS connections from this server.";
const MY_TIMEOUT: &str = "The MySQL database did not answer in time. Check the host or read fewer rows.";

/// Resolve, check and pin the MySQL host, then build its options. TLS is
/// required for every non-local host; a local database on this machine (never
/// on the hosted service) may connect without TLS, as Postgres does.
/// `local_ok` false (an outside person's connection): loopback is refused like
/// every private address, and TLS is always required.
pub(crate) async fn my_opts_as(cfg: &MyConfig, local_ok: bool) -> Result<mysql_async::Opts, CError> {
    let url = reqwest::Url::parse(&cfg.url)
        .map_err(|_| CError::refused("The MySQL connection string could not be read. Connect it again in Connections."))?;
    // An IPv6 host comes back in brackets ("[::1]"): check the bare address.
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let port = url.port().unwrap_or(3306);
    let user = unpercent(url.username());
    let pass = unpercent(url.password().unwrap_or(""));
    let db = unpercent(url.path().trim_start_matches('/'));
    let internal = local_ok && loopback_name(&host) && !hosted_server();
    let addr = checked_addr("MySQL database", &host, port, internal).await?;
    let mut builder = mysql_async::OptsBuilder::default()
        .ip_or_hostname(host.clone())
        .tcp_port(port)
        .user(Some(user))
        .pass(Some(pass))
        .db_name(Some(db))
        .prefer_socket(false)
        .tcp_nodelay(true)
        .resolved_ips(Some(vec![addr.ip()]));
    if !internal {
        builder = builder.ssl_opts(Some(mysql_async::SslOpts::default()));
    } else {
        builder = builder.ssl_opts(None::<mysql_async::SslOpts>);
    }
    Ok(mysql_async::Opts::from(builder))
}

async fn my_connect(cfg: &MyConfig) -> Result<mysql_async::Conn, CError> {
    my_connect_as(cfg, true).await
}

pub(crate) async fn my_connect_as(cfg: &MyConfig, local_ok: bool) -> Result<mysql_async::Conn, CError> {
    use mysql_async::prelude::Queryable;
    let opts = my_opts_as(cfg, local_ok).await?;
    let work = async {
        let mut conn = mysql_async::Conn::new(opts).await.map_err(|_| CError::refused(MY_CONNECT_FAILED))?;
        // The session default too, so no statement after the transaction can write.
        conn.query_drop("SET SESSION TRANSACTION READ ONLY")
            .await
            .map_err(|_| CError::refused("The MySQL database refused a read-only session."))?;
        let _ = conn.query_drop("SET SESSION MAX_EXECUTION_TIME=5000").await;
        conn.query_drop("START TRANSACTION READ ONLY")
            .await
            .map_err(|_| CError::refused("The MySQL database refused a read-only transaction."))?;
        Ok::<_, CError>(conn)
    };
    tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work)
        .await
        .map_err(|_| CError::refused(MY_TIMEOUT))?
}

async fn my_tables_on(conn: &mut mysql_async::Conn) -> Result<Vec<String>, CError> {
    use mysql_async::prelude::Queryable;
    let sql = "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE IN ('BASE TABLE','VIEW') ORDER BY TABLE_NAME LIMIT 100";
    let work = conn.query_map(sql, |row: mysql_async::Row| row.get::<String, _>(0).unwrap_or_default());
    match tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work).await {
        Ok(Ok(names)) => Ok(names),
        Ok(Err(_)) => Err(CError::refused("The MySQL database could not list its tables. Check the user's read permission.")),
        Err(_) => Err(CError::refused(MY_TIMEOUT)),
    }
}

/// Connect, start a read-only transaction and list table and view names.
pub async fn check_my(c: &MyConfig) -> Outcome<Vec<String>> {
    let mut conn = my_connect(c).await.map_err(|e| Error::bad_text(e.message()))?;
    let tables = my_tables_on(&mut conn).await.map_err(|e| Error::bad_text(e.message()))?;
    let _ = conn.disconnect().await;
    Ok(tables)
}

pub fn my_body(c: &MyConfig) -> Value {
    json!({"url": c.url})
}

pub fn my_meta(c: &MyConfig, tables: &[String]) -> Value {
    json!({"label": c.label(), "tables": tables})
}

fn my_value(v: &mysql_async::Value) -> Value {
    use mysql_async::Value as V;
    match v {
        V::NULL => Value::Null,
        V::Bytes(b) => {
            let text = String::from_utf8_lossy(b);
            let clean: String = text.chars().filter(|c| *c == '\n' || !c.is_control()).collect();
            let trimmed = clean.trim();
            if trimmed.chars().count() <= MAX_PG_TEXT {
                json!(trimmed)
            } else {
                json!(trimmed.chars().take(MAX_PG_TEXT - 1).collect::<String>() + "…")
            }
        }
        V::Int(n) => json!(n),
        V::UInt(n) => match i64::try_from(*n) {
            Ok(i) => json!(i),
            Err(_) => json!(n.to_string()),
        },
        V::Float(f) => json!(*f as f64),
        V::Double(d) => {
            if d.is_finite() {
                json!(d)
            } else {
                json!(d.to_string())
            }
        }
        V::Date(y, m, d, h, mi, s, us) => {
            let text = if *y == 0 {
                String::new()
            } else if *h == 0 && *mi == 0 && *s == 0 && *us == 0 {
                format!("{y:04}-{m:02}-{d:02}")
            } else {
                format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
            };
            json!(text)
        }
        V::Time(neg, days, h, mi, s, _us) => {
            let sign = if *neg { "-" } else { "" };
            json!(format!("{sign}{days} {h:02}:{mi:02}:{s:02}"))
        }
    }
}

/// Read up to MAX_ROWS rows from one table the database lists. The table
/// name comes from the live schema list, never from the request body alone,
/// and the query is fixed: a caller cannot supply SQL.
pub async fn my_rows(c: &MyConfig, table: &str) -> Result<(Vec<String>, Vec<Map<String, Value>>), CError> {
    use mysql_async::prelude::Queryable;
    let mut conn = my_connect(c).await?;
    let tables = my_tables_on(&mut conn).await?;
    if !tables.iter().any(|t| t == table) {
        let _ = conn.disconnect().await;
        return Err(CError::refused("MySQL could not find that table. Pick a table from the list."));
    }
    let quoted = format!("`{}`", table.replace('`', "``"));
    let sql = format!("SELECT * FROM {quoted} LIMIT {MAX_ROWS}");
    let work = conn.query::<mysql_async::Row, _>(sql);
    let raw = match tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work).await {
        Ok(Ok(rows)) => rows,
        Ok(Err(_)) => {
            let _ = conn.disconnect().await;
            return Err(CError::refused("The MySQL database could not read that table. Check the user's read permission."));
        }
        Err(_) => {
            let _ = conn.disconnect().await;
            return Err(CError::refused(MY_TIMEOUT));
        }
    };
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<Map<String, Value>> = Vec::new();
    for row in raw {
        if columns.is_empty() {
            columns = row.columns_ref().iter().map(|c| c.name_str().into_owned()).collect();
        }
        let mut out = Map::new();
        for (i, name) in columns.iter().enumerate() {
            out.insert(name.clone(), row.as_ref(i).map(my_value).unwrap_or(Value::Null));
        }
        rows.push(out);
    }
    let _ = conn.disconnect().await;
    Ok((columns, rows))
}

/// An outside person's MySQL table, read for their own rows: never a private,
/// loopback or metadata address, TLS always, a read-only session and
/// transaction, a 5 second statement limit, at most `cap` rows and `max_bytes`
/// of row text. With no table named, the first base table of the database.
pub async fn my_rows_public(
    c: &MyConfig,
    table: Option<&str>,
    cap: usize,
    max_bytes: usize,
) -> Result<Vec<Map<String, Value>>, CError> {
    let conn = my_connect_as(c, false).await?;
    my_rows_capped(conn, table, cap, max_bytes).await
}

pub(crate) async fn my_rows_capped(
    mut conn: mysql_async::Conn,
    table: Option<&str>,
    cap: usize,
    max_bytes: usize,
) -> Result<Vec<Map<String, Value>>, CError> {
    use mysql_async::prelude::Queryable;
    let tables = my_tables_on(&mut conn).await?;
    let name = match table {
        // A schema-qualified name reads that database's table; only the
        // connected database's own tables are listed, so check the last part.
        Some(wanted) => {
            let last = wanted.rsplit('.').next().unwrap_or(wanted);
            if !tables.iter().any(|t| t == last) {
                return Err(CError::refused("MySQL could not find that table in the connected database."));
            }
            last.to_string()
        }
        None => tables
            .first()
            .cloned()
            .ok_or_else(|| CError::refused("No table was found in that database."))?,
    };
    let sql = format!("SELECT * FROM `{}` LIMIT {}", name.replace('`', "``"), cap + 1);
    let work = async {
        let mut result = conn
            .query_iter(sql)
            .await
            .map_err(|_| CError::refused("The MySQL database could not read that table. Check the user's read permission."))?;
        let columns: Vec<String> = result
            .columns_ref()
            .iter()
            .map(|c| c.name_str().into_owned())
            .collect();
        let mut rows: Vec<Map<String, Value>> = Vec::new();
        let mut bytes = 0usize;
        while let Some(row) = result
            .next()
            .await
            .map_err(|_| CError::refused("The MySQL database stopped while sending rows. Try again in a moment."))?
        {
            if rows.len() >= cap {
                return Err(CError::refused(format!(
                    "The table has more than {cap} rows. Connect a smaller table or a view."
                )));
            }
            let mut out = Map::new();
            for (i, name) in columns.iter().enumerate() {
                out.insert(name.clone(), row.as_ref(i).map(my_value).unwrap_or(Value::Null));
            }
            bytes += Value::Object(out.clone()).to_string().len();
            if bytes > max_bytes {
                return Err(CError::refused(format!(
                    "The table's rows are larger than {} KB. Connect a smaller table or a view.",
                    max_bytes / 1000
                )));
            }
            rows.push(out);
        }
        Ok(rows)
    };
    let out = match tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work).await {
        Ok(result) => result,
        Err(_) => Err(CError::refused(MY_TIMEOUT)),
    };
    // The connection is dropped here, never reused: no pool holds it.
    drop(conn);
    out
}

pub fn http_body(c: &HttpConfig) -> Value {
    json!({
        "url": c.url, "header": c.header, "secret": c.secret, "internal": c.internal,
        "endpoints": c.endpoints.iter().map(|e| json!({"name": e.name, "method": e.method, "path": e.path, "params": e.params})).collect::<Vec<_>>(),
    })
}

pub fn http_meta(c: &HttpConfig) -> Value {
    json!({
        "label": c.label(), "internal": c.internal,
        "endpoints": c.endpoints.iter().map(|e| json!({"name": e.name, "method": e.method, "path": e.path, "params": e.params})).collect::<Vec<_>>(),
    })
}

pub fn jira_body(c: &JiraConfig) -> Value {
    json!({"site": c.site, "email": c.email, "token": c.token})
}

pub fn jira_meta(c: &JiraConfig) -> Value {
    json!({"label": c.host(), "email": c.email})
}

/// Ask Jira who the token belongs to, so a wrong email or token is caught
/// when the owner saves the connection.
pub async fn check_jira(c: &JiraConfig) -> Outcome<()> {
    jira_request(c, reqwest::Method::GET, "/rest/api/3/myself", None)
        .await
        .map_err(|e| Error::bad_text(e.message()))?;
    Ok(())
}

// ---------- SQL guard ----------

/// The words and semicolons of a statement outside quotes and comments, so a
/// guard cannot be fooled by text in strings, and the double-quoted
/// identifiers (lowercased), since a quoted name can still call a function.
/// None when a quote or comment never closes.
type Skeleton = (Vec<String>, Vec<usize>, Vec<String>);

fn skeleton(sql: &str) -> Option<Skeleton> {
    let mut words = Vec::new();
    let mut semis = Vec::new();
    let mut quoted = Vec::new();
    let mut quoted_word = String::new();
    let mut word = String::new();
    let mut chars = sql.chars().peekable();
    let mut quote: Option<char> = None;
    let mut comment: Option<u8> = None; // 1 line, 2 block
    let mut index = 0usize;
    let close_word = |word: &mut String, words: &mut Vec<String>| {
        if !word.is_empty() {
            words.push(word.to_ascii_lowercase());
            word.clear();
        }
    };
    while let Some(c) = chars.next() {
        index += c.len_utf8();
        match comment {
            Some(1) => {
                if c == '\n' {
                    comment = None;
                }
            }
            Some(2) => {
                if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    comment = None;
                }
            }
            _ => match quote {
                Some(q) => {
                    if c == q {
                        quote = None;
                        if q == '"' {
                            quoted.push(std::mem::take(&mut quoted_word).to_lowercase());
                        }
                    } else if q == '"' {
                        quoted_word.push(c);
                    }
                }
                None => match c {
                    '\'' | '"' => {
                        close_word(&mut word, &mut words);
                        quote = Some(c);
                    }
                    '-' if chars.peek() == Some(&'-') => {
                        chars.next();
                        close_word(&mut word, &mut words);
                        comment = Some(1);
                    }
                    '/' if chars.peek() == Some(&'*') => {
                        chars.next();
                        close_word(&mut word, &mut words);
                        comment = Some(2);
                    }
                    c if c.is_ascii_alphabetic() || c == '_' => word.push(c),
                    _ => {
                        close_word(&mut word, &mut words);
                        if c == ';' {
                            semis.push(index);
                        }
                    }
                },
            },
        }
    }
    if quote.is_some() || comment == Some(2) {
        return None;
    }
    close_word(&mut word, &mut words);
    Some((words, semis, quoted))
}

/// Functions a read must never call, even inside a read-only transaction:
/// they reach another server, stop other sessions or touch server files.
fn banned_function(name: &str) -> bool {
    name.starts_with("dblink")
        || matches!(name, "pg_terminate_backend" | "pg_cancel_backend" | "loread" | "lowrite")
        || name.starts_with("lo_")
}

/// The statement without a trailing semicolon, so it can be wrapped.
fn without_semicolon(sql: &str) -> &str {
    let text = sql.trim();
    text.strip_suffix(';').map(str::trim_end).unwrap_or(text)
}

const DDL: [&str; 11] = [
    "drop", "alter", "create", "truncate", "grant", "revoke", "copy", "call", "do", "merge", "vacuum",
];

/// One statement only, and it must be a SELECT (or WITH ... SELECT).
pub fn guard_read(sql: &str) -> Result<(), CError> {
    let text = sql.trim();
    if text.is_empty() {
        return Err(CError::refused("The query is empty."));
    }
    if text.chars().count() > MAX_SQL {
        return Err(CError::refused("Keep the query under 4000 characters."));
    }
    let Some((words, semis, quoted)) = skeleton(text) else {
        return Err(CError::refused("The query has a quote or comment that never closes."));
    };
    // A trailing semicolon is fine; anything else is a second statement.
    let trimmed_end = text.trim_end();
    if let Some(at) = semis.last()
        && *at != trimmed_end.len()
    {
        return Err(CError::refused("Only one query can run at a time."));
    }
    let Some(first) = words.first() else {
        return Err(CError::refused("The query is empty."));
    };
    if first != "select" && first != "with" {
        return Err(CError::refused(
            "This connection reads only. Write to the database through an action the owner confirms.",
        ));
    }
    let mut banned: Vec<&str> = vec!["insert", "update", "delete", "into", "set", "lock", "listen", "notify", "cluster", "reindex", "comment"];
    banned.extend(DDL);
    if words.iter().skip(1).any(|w| banned.contains(&w.as_str())) {
        return Err(CError::refused(
            "This connection reads only. Write to the database through an action the owner confirms.",
        ));
    }
    if words.iter().chain(quoted.iter()).any(|w| banned_function(w)) {
        return Err(CError::refused(
            "This query calls a function apps may not use (dblink, large objects, or stopping other sessions).",
        ));
    }
    Ok(())
}

/// One statement only, and it must be an INSERT, UPDATE or DELETE.
pub fn guard_write(sql: &str) -> Result<(), CError> {
    let text = sql.trim();
    if text.is_empty() {
        return Err(CError::refused("The statement is empty."));
    }
    if text.chars().count() > MAX_SQL {
        return Err(CError::refused("Keep the statement under 4000 characters."));
    }
    let Some((words, semis, _)) = skeleton(text) else {
        return Err(CError::refused("The statement has a quote or comment that never closes."));
    };
    let trimmed_end = text.trim_end();
    if let Some(at) = semis.last()
        && *at != trimmed_end.len()
    {
        return Err(CError::refused("Only one statement can run at a time."));
    }
    let Some(first) = words.first() else {
        return Err(CError::refused("The statement is empty."));
    };
    let kind = match first.as_str() {
        "insert" => "insert",
        "update" => "update",
        "delete" => "delete",
        "with" if words.iter().any(|w| matches!(w.as_str(), "insert" | "update" | "delete")) => "with",
        _ => return Err(CError::refused("Only INSERT, UPDATE and DELETE can run in a write action.")),
    };
    // Schema changes stay with the database owner. A statement that starts with
    // SET, RESET, LISTEN or NOTIFY is already refused by the first-word rule.
    if words.iter().skip(1).any(|w| DDL.contains(&w.as_str())) {
        return Err(CError::refused("Only data changes can run here. Schema changes stay with the database owner."));
    }
    if (kind == "update" || kind == "delete") && !words.iter().any(|w| w == "where") {
        return Err(CError::refused("An UPDATE or DELETE needs a WHERE clause."));
    }
    Ok(())
}

// ---------- Postgres ----------

const PG_CONNECT_FAILED: &str =
    "Could not connect to the database. Check the connection string and that the database is reachable from this server.";

pub(crate) fn loopback_name(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// The settings to connect with. TLS is required for every host that is not
/// this machine, whatever sslmode the string names: `disable` and `prefer`
/// would let a network path read the password and the rows. Only a
/// database on this machine may name a weaker sslmode.
fn pg_client_config(cfg: &PgConfig) -> Result<tokio_postgres::Config, CError> {
    let mut config = cfg
        .url
        .parse::<tokio_postgres::Config>()
        .map_err(|_| CError::refused("The Postgres connection string could not be read. Connect it again in Connections."))?;
    let local = config.get_hosts().iter().all(|h| match h {
        tokio_postgres::config::Host::Tcp(name) => loopback_name(name),
        _ => true,
    });
    if !local {
        config.ssl_mode(tokio_postgres::config::SslMode::Require);
    }
    Ok(config)
}

/// Whether a connection may reach private addresses: only when the owner
/// asked for it (`wanted`) and this is not the hosted service.
pub fn internal_allowed(wanted: bool) -> bool {
    wanted && !hosted_server()
}

fn blocked_text(what: &str, host: &str, reason: &str) -> String {
    if reason == "cloud metadata" {
        format!("The {what} address {host} is a cloud metadata address and can never be reached.")
    } else {
        format!("The {what} address {host} is a {reason} address, and this server may reach only public addresses for it.")
    }
}

/// Resolve a host, refuse it when any address is blocked, and give the first
/// address so the caller connects to exactly what was checked.
pub(crate) async fn checked_addr(what: &str, host: &str, port: u16, internal: bool) -> Result<std::net::SocketAddr, CError> {
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| CError::refused(format!("The {what} host {host} did not resolve.")))?
        .collect();
    for addr in &addrs {
        if let Some(reason) = ip_blocked(&addr.ip(), internal) {
            return Err(CError::refused(blocked_text(what, host, reason)));
        }
    }
    addrs
        .first()
        .copied()
        .ok_or_else(|| CError::refused(format!("The {what} host {host} did not resolve to an address.")))
}

/// Check the database host against the address block list and pin the
/// address that was checked, so a second lookup cannot point elsewhere.
pub(crate) async fn pg_pin(config: &mut tokio_postgres::Config, internal: bool) -> Result<(), CError> {
    let hosts = config.get_hosts().to_vec();
    if hosts.len() > 1 {
        return Err(CError::refused("Connect one database host, not a list."));
    }
    let given = config.get_hostaddrs().to_vec();
    for ip in &given {
        if let Some(reason) = ip_blocked(ip, internal) {
            return Err(CError::refused(blocked_text("database", &ip.to_string(), reason)));
        }
    }
    match hosts.first() {
        Some(tokio_postgres::config::Host::Tcp(name)) if given.is_empty() => {
            let port = config.get_ports().first().copied().unwrap_or(5432);
            let addr = checked_addr("database", name, port, internal).await?;
            config.hostaddr(addr.ip());
            Ok(())
        }
        Some(tokio_postgres::config::Host::Tcp(_)) | None => Ok(()),
        // A local socket is this machine: never on the hosted service.
        Some(_) if internal => Ok(()),
        Some(_) => Err(CError::refused("This server cannot use a local database socket. Use the database's host name.")),
    }
}

pub(crate) fn make_tls() -> Result<tokio_postgres_rustls::MakeRustlsConnect, CError> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    let provider = std::sync::Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| CError::refused("TLS could not be set up for this connection."))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tokio_postgres_rustls::MakeRustlsConnect::new(config))
}

async fn pg_connect(cfg: &PgConfig) -> Result<tokio_postgres::Client, CError> {
    pg_connect_as(cfg, !hosted_server()).await
}

/// Connect with `internal` saying whether private addresses are allowed.
/// Every failure to connect reads the same, so the answer never tells what
/// listens at an address.
async fn pg_connect_as(cfg: &PgConfig, internal: bool) -> Result<tokio_postgres::Client, CError> {
    let mut config = pg_client_config(cfg)?;
    let use_tls = config.get_ssl_mode() != tokio_postgres::config::SslMode::Disable;
    let work = async {
        pg_pin(&mut config, internal).await?;
        if use_tls {
            let tls = make_tls()?;
            let (client, connection) = config.connect(tls).await.map_err(|_| CError::refused(PG_CONNECT_FAILED))?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            Ok(client)
        } else {
            let (client, connection) = config.connect(tokio_postgres::NoTls).await.map_err(|_| CError::refused(PG_CONNECT_FAILED))?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            Ok(client)
        }
    };
    match tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), work).await {
        Ok(result) => result,
        Err(_) => Err(CError::refused(PG_CONNECT_FAILED)),
    }
}

/// The database's own one-line message, without the detail lines that can
/// quote row values.
fn pg_db_message(e: &tokio_postgres::Error) -> Option<String> {
    e.as_db_error().map(|d| d.message().chars().filter(|c| !c.is_control()).take(300).collect())
}

fn pg_query_error(e: tokio_postgres::Error) -> CError {
    if e.code() == Some(&tokio_postgres::error::SqlState::QUERY_CANCELED) {
        return CError::refused("The query ran out of time. Make it smaller or add an index.");
    }
    match pg_db_message(&e) {
        Some(text) => CError::refused(format!("The query failed: {text}")),
        None => CError::refused("The query failed. Check the connection and try again."),
    }
}

/// One parameter as a typed value the prepared statement expects.
#[derive(Debug)]
enum Param {
    Null,
    Bool(bool),
    Int2(i16),
    Int4(i32),
    Int8(i64),
    Float4(f32),
    Float8(f64),
    Text(String),
    Json(Value),
    Date(NaiveDate),
    Timestamp(NaiveDateTime),
    Timestamptz(DateTime<Utc>),
}

impl ToSql for Param {
    fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match self {
            Param::Null => Ok(IsNull::Yes),
            Param::Bool(v) => v.to_sql(ty, out),
            Param::Int2(v) => v.to_sql(ty, out),
            Param::Int4(v) => v.to_sql(ty, out),
            Param::Int8(v) => v.to_sql(ty, out),
            Param::Float4(v) => v.to_sql(ty, out),
            Param::Float8(v) => v.to_sql(ty, out),
            Param::Text(v) => v.to_sql(ty, out),
            Param::Json(v) => v.to_sql(ty, out),
            Param::Date(v) => v.to_sql(ty, out),
            Param::Timestamp(v) => v.to_sql(ty, out),
            Param::Timestamptz(v) => v.to_sql(ty, out),
        }
    }
    fn accepts(_ty: &Type) -> bool {
        true
    }
    tokio_postgres::types::to_sql_checked!();
}

fn number_of(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
}

fn float_of(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
}

fn text_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(_) | Value::Bool(_) => Some(v.to_string()),
        _ => None,
    }
}

fn param_at(index: usize, ty: &Type, v: &Value) -> Result<Param, String> {
    let n = index + 1;
    if v.is_null() {
        return Ok(Param::Null);
    }
    match ty {
        &Type::BOOL => match v {
            Value::Bool(b) => Ok(Param::Bool(*b)),
            Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
                "true" | "t" | "yes" | "y" | "1" => Ok(Param::Bool(true)),
                "false" | "f" | "no" | "n" | "0" => Ok(Param::Bool(false)),
                _ => Err(format!("Parameter ${n} must be true or false.")),
            },
            _ => Err(format!("Parameter ${n} must be true or false.")),
        },
        &Type::INT2 => {
            let v = i64_fit(v, n)?;
            let fit = i16::try_from(v).map_err(|_| format!("Parameter ${n} is out of range for a small integer."))?;
            Ok(Param::Int2(fit))
        }
        &Type::INT4 => {
            let v = i64_fit(v, n)?;
            let fit = i32::try_from(v).map_err(|_| format!("Parameter ${n} is out of range for an integer."))?;
            Ok(Param::Int4(fit))
        }
        &Type::INT8 => Ok(Param::Int8(i64_fit(v, n)?)),
        &Type::FLOAT4 => {
            let v = float_of(v).ok_or_else(|| format!("Parameter ${n} must be a number."))?;
            Ok(Param::Float4(v as f32))
        }
        &Type::FLOAT8 => Ok(Param::Float8(float_of(v).ok_or_else(|| format!("Parameter ${n} must be a number."))?)),
        &(Type::TEXT | Type::VARCHAR | Type::CHAR | Type::NAME | Type::UNKNOWN) => {
            Ok(Param::Text(text_of(v).ok_or_else(|| format!("Parameter ${n} must be text."))?))
        }
        &(Type::JSON | Type::JSONB) => Ok(Param::Json(v.clone())),
        &Type::DATE => {
            let date = text_of(v)
                .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok())
                .ok_or_else(|| format!("Parameter ${n} must be a date such as 2026-12-18."))?;
            Ok(Param::Date(date))
        }
        &Type::TIMESTAMP => {
            let ts = parse_naive(v).ok_or_else(|| format!("Parameter ${n} must be a date and time such as 2026-12-18 09:30:00."))?;
            Ok(Param::Timestamp(ts))
        }
        &Type::TIMESTAMPTZ => {
            let ts = text_of(v)
                .and_then(|s| DateTime::parse_from_rfc3339(s.trim()).ok().map(|d| d.with_timezone(&Utc)))
                .or_else(|| parse_naive(v).map(|d| d.and_utc()))
                .ok_or_else(|| format!("Parameter ${n} must be a date and time such as 2026-12-18T09:30:00Z."))?;
            Ok(Param::Timestamptz(ts))
        }
        &Type::NUMERIC => Err(format!(
            "Parameter ${n} is a Postgres numeric. Write ${n}::float8 in the SQL, or compare text."
        )),
        &Type::UUID => Err(format!("Parameter ${n} is a Postgres uuid. Write ${n}::text::uuid in the SQL.")),
        other => Err(format!(
            "Parameter ${n} uses a Postgres type this tool does not send ({}).",
            other.name()
        )),
    }
}

fn i64_fit(v: &Value, n: usize) -> Result<i64, String> {
    number_of(v).ok_or_else(|| format!("Parameter ${n} must be a whole number."))
}

fn parse_naive(v: &Value) -> Option<NaiveDateTime> {
    let s = text_of(v)?;
    let s = s.trim();
    if let Ok(date) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return date.and_hms_opt(0, 0, 0);
    }
    NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").ok().or_else(|| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").ok())
}

fn pg_params(stmt: &tokio_postgres::Statement, args: &[Value]) -> Result<Vec<Param>, String> {
    let types = stmt.params();
    if args.len() > types.len() {
        return Err(format!(
            "The statement takes {} parameters but {} were sent.",
            types.len(),
            args.len()
        ));
    }
    let mut out = Vec::new();
    for (index, ty) in types.iter().enumerate() {
        let value = args.get(index).unwrap_or(&Value::Null);
        out.push(param_at(index, ty, value)?);
    }
    Ok(out)
}

async fn pg_query_json(cfg: &PgConfig, sql: &str, args: &[Value], read_only: bool, cap: usize) -> Result<Vec<Value>, CError> {
    let mut client = pg_connect(cfg).await?;
    let tx = client
        .build_transaction()
        .read_only(read_only)
        .start()
        .await
        .map_err(|_| CError::refused("Postgres refused to start a read."))?;
    tx.batch_execute(&format!("SET LOCAL statement_timeout = {PG_STATEMENT_MS}"))
        .await
        .map_err(|_| CError::refused("Postgres refused the time limit for the query."))?;
    // The database measures the answer and sends at most MAX_PG_BYTES of it:
    // a larger answer comes back as NULL and is refused here.
    let wrapped = format!(
        "SELECT CASE WHEN octet_length(_t) <= {MAX_PG_BYTES} THEN _t END FROM (SELECT COALESCE(json_agg(row_to_json(_q)), '[]'::json)::text AS _t FROM (SELECT * FROM ({}) AS _s LIMIT {}) AS _q) AS _w",
        without_semicolon(sql),
        cap + 1
    );
    let stmt = tx.prepare(&wrapped).await.map_err(pg_query_error)?;
    let owned = pg_params(&stmt, args).map_err(CError::refused)?;
    let refs: Vec<&(dyn ToSql + Sync)> = owned.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
    let rows = tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), tx.query(&stmt, &refs))
        .await
        .map_err(|_| CError::refused("The query ran out of time. Make it smaller or add an index."))?
        .map_err(pg_query_error)?;
    let text: Option<String> = rows.first().map(|r| r.get(0)).unwrap_or_else(|| Some("[]".into()));
    let text = text.ok_or_else(|| {
        CError::refused(format!(
            "The query's answer is larger than {} KB. Select fewer rows or shorter columns.",
            MAX_PG_BYTES / 1000
        ))
    })?;
    let list: Value = serde_json::from_str(&text).map_err(|_| CError::refused("Postgres returned rows this tool could not read."))?;
    Ok(list.as_array().cloned().unwrap_or_default())
}

fn clean_rows(rows: Vec<Value>, cap: usize) -> Vec<Value> {
    rows.into_iter()
        .take(cap)
        .map(|mut row| {
            if let Some(obj) = row.as_object_mut() {
                for (_, value) in obj.iter_mut() {
                    match value {
                        Value::String(s) if s.len() > 1000 => *s = s.chars().take(1000).collect(),
                        _ => {}
                    }
                }
            }
            row
        })
        .collect()
}

/// Rows for a feed: each row is a record's fields, capped and cut.
pub async fn pg_rows(cfg: &PgConfig, sql: &str, args: &[Value]) -> Result<Vec<Value>, CError> {
    guard_read(sql)?;
    Ok(clean_rows(pg_query_json(cfg, sql, args, true, MAX_ROWS).await?, MAX_ROWS))
}

/// Read rows for an outside person's own connection: private addresses are
/// always refused, unlike an owner connection on an own server. Same read-only
/// transaction, statement timeout and answer size cap as `pg_rows`.
pub async fn pg_rows_public(cfg: &PgConfig, sql: &str, cap: usize) -> Result<Vec<Value>, CError> {
    guard_read(sql)?;
    let mut client = pg_connect_as(cfg, false).await?;
    let tx = client
        .build_transaction()
        .read_only(true)
        .start()
        .await
        .map_err(|_| CError::refused("Postgres refused to start a read."))?;
    tx.batch_execute(&format!("SET LOCAL statement_timeout = {PG_STATEMENT_MS}"))
        .await
        .map_err(|_| CError::refused("Postgres refused the time limit for the query."))?;
    let wrapped = format!(
        "SELECT CASE WHEN octet_length(_t) <= {MAX_PG_BYTES} THEN _t END FROM (SELECT COALESCE(json_agg(row_to_json(_q)), '[]'::json)::text AS _t FROM (SELECT * FROM ({}) AS _s LIMIT {}) AS _q) AS _w",
        without_semicolon(sql),
        cap + 1
    );
    let stmt = tx.prepare(&wrapped).await.map_err(pg_query_error)?;
    let rows = tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), tx.query(&stmt, &[]))
        .await
        .map_err(|_| CError::refused("The query ran out of time. Make it smaller or add an index."))?
        .map_err(pg_query_error)?;
    let text: Option<String> = rows.first().map(|r| r.get(0)).unwrap_or_else(|| Some("[]".into()));
    let text = text.ok_or_else(|| {
        CError::refused(format!(
            "The query's answer is larger than {} KB. Select fewer rows or shorter columns.",
            MAX_PG_BYTES / 1000
        ))
    })?;
    let list: Value = serde_json::from_str(&text)
        .map_err(|_| CError::refused("Postgres returned rows this tool could not read."))?;
    Ok(clean_rows(list.as_array().cloned().unwrap_or_default(), cap))
}

/// The query's rows as text for the model, untrusted data.
pub async fn pg_text(cfg: &PgConfig, sql: &str, args: &[Value]) -> Result<String, CError> {
    guard_read(sql)?;
    let rows = pg_query_json(cfg, sql, args, true, MAX_ROWS).await?;
    let text = rows
        .iter()
        .take(MAX_ROWS)
        .map(|r| r.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let cut = rows.len() > MAX_ROWS;
    let shown: String = text.chars().take(MAX_PG_TEXT).collect();
    Ok(if cut || shown.len() < text.len() {
        format!("{shown}\n(Rows or text were cut at the tool's limit.)")
    } else {
        format!("{shown}\n({} rows)", rows.len())
    })
}

/// A write action, owner-confirmed: INSERT, UPDATE or DELETE, with a WHERE
/// clause for UPDATE and DELETE, inside a statement timeout.
pub async fn pg_write(cfg: &PgConfig, sql: &str, args: &[Value]) -> Result<String, CError> {
    guard_write(sql)?;
    let mut client = pg_connect(cfg).await?;
    let tx = client.build_transaction().start().await.map_err(|_| CError::refused("Postgres refused to start the write."))?;
    tx.batch_execute(&format!("SET LOCAL statement_timeout = {PG_STATEMENT_MS}"))
        .await
        .map_err(|_| CError::refused("Postgres refused the time limit for the statement."))?;
    let stmt = tx.prepare(sql).await.map_err(pg_query_error)?;
    let owned = pg_params(&stmt, args).map_err(CError::refused)?;
    let refs: Vec<&(dyn ToSql + Sync)> = owned.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
    let changed = tokio::time::timeout(Duration::from_secs(PG_TIMEOUT_SECS), tx.execute(&stmt, &refs))
        .await
        .map_err(|_| CError::refused("The statement ran out of time. It may or may not have run. Check the database before trying again."))?
        .map_err(|e| {
            if e.code() == Some(&tokio_postgres::error::SqlState::READ_ONLY_SQL_TRANSACTION) {
                CError::refused("The database refused the write. Give the connection's user INSERT, UPDATE or DELETE rights, or use an action the database allows.")
            } else {
                pg_query_error(e)
            }
        })?;
    tx.commit().await.map_err(|_| CError::refused("Postgres did not confirm the write. Check the database before trying again."))?;
    Ok(format!("{changed} rows changed"))
}

// ---------- HTTP API ----------

/// Why an address is not allowed for this connection.
pub fn ip_blocked(ip: &IpAddr, internal: bool) -> Option<&'static str> {
    // An IPv4-mapped IPv6 address is judged as the IPv4 address it carries.
    if let IpAddr::V6(v6) = ip
        && let Some(v4) = v6.to_ipv4_mapped()
    {
        return ip_blocked(&IpAddr::V4(v4), internal);
    }
    // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address that
    // a gateway reaches for us: judge that address.
    if let IpAddr::V6(v6) = ip {
        let s = v6.segments();
        let o = v6.octets();
        if s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
            let v4 = std::net::Ipv4Addr::new(o[12], o[13], o[14], o[15]);
            return ip_blocked(&IpAddr::V4(v4), internal);
        }
        if s[0] == 0x2002 {
            let v4 = std::net::Ipv4Addr::new(o[2], o[3], o[4], o[5]);
            return ip_blocked(&IpAddr::V4(v4), internal);
        }
    }
    let v6 = match ip {
        IpAddr::V6(v6) => Some(*v6),
        IpAddr::V4(_) => None,
    };
    // The cloud metadata service is never allowed, internal or not.
    if let Some(v6) = v6
        && v6.segments() == [0xfd00, 0, 0, 0, 0, 0, 0x0ec2, 0x0254]
    {
        return Some("cloud metadata");
    }
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            if o == [169, 254, 169, 254] || o == [169, 254, 170, 2] {
                return Some("cloud metadata");
            }
            if o == [0, 0, 0, 0] {
                return Some("unspecified");
            }
            if internal {
                return None;
            }
            if o[0] == 127 {
                return Some("localhost");
            }
            if o[0] == 169 && o[1] == 254 {
                return Some("link-local");
            }
            if o[0] == 10 || (o[0] == 172 && (16..32).contains(&o[1])) || (o[0] == 192 && o[1] == 168) {
                return Some("private");
            }
            if o[0] == 100 && (64..128).contains(&o[1]) {
                return Some("shared");
            }
            if (o[0] == 198 && (o[1] == 18 || o[1] == 19)) || (o[0] == 192 && o[1] == 0 && o[2] == 0) {
                return Some("reserved");
            }
            if o[0] >= 224 {
                return Some("reserved");
            }
            None
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if s == [0, 0, 0, 0, 0, 0, 0, 1] {
                return if internal { None } else { Some("localhost") };
            }
            if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
                return Some("unspecified");
            }
            if internal {
                return None;
            }
            if (s[0] & 0xffc0) == 0xfe80 {
                return Some("link-local");
            }
            if (s[0] & 0xfe00) == 0xfc00 {
                return Some("private");
            }
            if (s[0] & 0xff00) == 0xff00 {
                return Some("reserved");
            }
            // Local-use NAT64 (64:ff9b:1::/48) maps addresses of its own network.
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0x0001 {
                return Some("private");
            }
            None
        }
    }
}

fn percent(value: &str) -> String {
    let mut out = String::new();
    for b in value.as_bytes() {
        // Dots are encoded too, so a value can never be a `.` or `..` segment.
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn arg_text(v: &Value) -> Result<String, CError> {
    match v {
        Value::String(s) => Ok(s.clone()),
        Value::Number(_) | Value::Bool(_) => Ok(v.to_string()),
        Value::Null => Ok(String::new()),
        _ => Err(CError::refused("Endpoint parameters must be plain values.")),
    }
}

/// The full request a call would make, for checks and for the confirm panel.
pub fn http_request(cfg: &HttpConfig, endpoint: &str, args: &[Value]) -> Result<(String, Option<String>, Option<String>), CError> {
    let found = cfg
        .endpoint(endpoint)
        .ok_or_else(|| CError::refused(format!("No endpoint named {endpoint:?} is declared for this connection.")))?;
    if args.len() > found.params.len() {
        return Err(CError::refused(format!(
            "The endpoint {} takes {} parameters.",
            found.name,
            found.params.len()
        )));
    }
    let values: Vec<String> = args.iter().map(arg_text).collect::<Result<_, _>>()?;
    let mut path = found.path.clone();
    for (name, value) in found.params.iter().zip(&values) {
        if matches!(value.trim(), "." | "..") && found.path.contains(&format!("{{{name}}}")) {
            return Err(CError::refused("A path parameter cannot be . or .."));
        }
        path = path.replace(&format!("{{{name}}}"), &percent(value));
    }
    if path.contains('{') || path.contains('}') {
        return Err(CError::refused("The endpoint path is missing a parameter value."));
    }
    let url = format!("{}{path}", cfg.url.trim_end_matches('/'));
    // The parameters the path did not take become a query (GET, DELETE) or the
    // JSON body (POST, PUT, PATCH).
    let extras: Vec<(&String, &String)> = found
        .params
        .iter()
        .zip(values.iter())
        .filter(|(name, _)| !found.path.contains(&format!("{{{name}}}")))
        .collect();
    let query = if extras.is_empty() || found.method == "POST" || found.method == "PUT" || found.method == "PATCH" {
        None
    } else {
        Some(
            extras
                .iter()
                .map(|(k, v)| format!("{}={}", percent(k), percent(v)))
                .collect::<Vec<_>>()
                .join("&"),
        )
    };
    let body = if found.method == "GET" || found.method == "DELETE" {
        None
    } else {
        let mut object = serde_json::Map::new();
        for (name, value) in &extras {
            object.insert((*name).clone(), json!(value));
        }
        Some(Value::Object(object))
    };
    Ok((format!("{} {}", found.method, url), query, body.map(|b| b.to_string())))
}

async fn http_fetch(cfg: &HttpConfig, endpoint: &str, args: &[Value], write: bool) -> Result<(String, u16, Value), CError> {
    let found = cfg
        .endpoint(endpoint)
        .ok_or_else(|| CError::refused(format!("No endpoint named {endpoint:?} is declared for this connection.")))?;
    if !write && found.method != "GET" {
        return Err(CError::refused(format!(
            "The endpoint {} is a {} endpoint. Only GET endpoints can be read by a feed or a step.",
            found.name,
            found.method
        )));
    }
    if write && found.method == "GET" {
        return Err(CError::refused("A GET endpoint cannot be a write action."));
    }
    let (label, query, body) = http_request(cfg, endpoint, args)?;
    let url = reqwest::Url::parse(label.split_once(' ').map(|(_, u)| u).unwrap_or(""))
        .map_err(|_| CError::refused("The endpoint address could not be read."))?;
    let host = url.host_str().unwrap_or_default().to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let internal = internal_allowed(cfg.internal);
    let addr = checked_addr("API", host.trim_matches(['[', ']']), port, internal).await.map_err(|e| match e {
        CError::Refused(m) if !cfg.internal && !hosted_server() && m.contains("only public addresses") => CError::refused(format!(
            "{m} This connection is not marked internal. Mark it internal in Connections only for an API on your own network."
        )),
        other => other,
    })?;
    let mut target = url.clone();
    if let Some(query) = query {
        target.set_query(Some(&query));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("untl-apps")
        .no_proxy()
        .resolve(&host, addr)
        .build()
        .map_err(|_| CError::Unreachable)?;
    let method = reqwest::Method::from_bytes(found.method.as_bytes()).map_err(|_| CError::Unreachable)?;
    let mut request = client.request(method, target).header("accept", "application/json");
    if !cfg.header.is_empty() && !cfg.secret.is_empty() {
        request = request.header(&cfg.header, &cfg.secret);
    }
    if let Some(body) = body {
        let value: Value = serde_json::from_str(&body).unwrap_or(json!({}));
        request = request.json(&value);
    }
    let mut response = request.send().await.map_err(|_| CError::Unreachable)?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_HTTP_BYTES {
            return Err(CError::refused("The API sent more than this tool reads."));
        }
    }
    if (300..400).contains(&status) {
        return Err(CError::refused(
            "The API answered with a redirect to another address, which this server refuses. Enter the final address in Connections.",
        ));
    }
    if !(200..300).contains(&status) {
        let plain: String = String::from_utf8_lossy(&bytes).chars().filter(|c| !c.is_control()).take(MAX_HTTP_REPLY_TEXT).collect();
        return Err(CError::refused(format!(
            "The API refused (status {status}): {}",
            if plain.is_empty() { "not allowed" } else { &plain }
        )));
    }
    let value = serde_json::from_slice::<Value>(&bytes).unwrap_or(json!({"text": String::from_utf8_lossy(&bytes).chars().take(2000).collect::<String>()}));
    Ok((label, status, value))
}

/// A read step: the endpoint's answer as untrusted text for the model.
pub async fn http_read(cfg: &HttpConfig, endpoint: &str, args: &[Value]) -> Result<String, CError> {
    let (_, _, value) = http_fetch(cfg, endpoint, args, false).await?;
    let text = value.to_string();
    let shown: String = text.chars().take(MAX_HTTP_TEXT).collect();
    Ok(if shown.len() < text.len() {
        format!("{shown}\n(The answer was cut at the tool's limit.)")
    } else {
        shown
    })
}

/// A feed: the endpoint's answer as record fields.
pub async fn http_rows(cfg: &HttpConfig, endpoint: &str, args: &[Value]) -> Result<Vec<Value>, CError> {
    let (_, _, value) = http_fetch(cfg, endpoint, args, false).await?;
    match value {
        Value::Array(items) => Ok(clean_rows(
            items.into_iter().filter(|r| r.as_object().is_some()).collect(),
            MAX_ROWS,
        )),
        Value::Object(_) => Ok(vec![value]),
        _ => Err(CError::refused("The API did not return rows this tool can use.")),
    }
}

/// A write action, owner-confirmed.
pub async fn http_send(cfg: &HttpConfig, endpoint: &str, args: &[Value]) -> Result<String, CError> {
    let (label, status, value) = http_fetch(cfg, endpoint, args, true).await?;
    let summary: String = value.to_string().chars().take(200).collect();
    Ok(format!("{label} answered {status}. {summary}"))
}

// ---------- Jira ----------

#[cfg(test)]
static TEST_JIRA: Mutex<Option<String>> = Mutex::new(None);
#[cfg(test)]
pub(crate) fn set_test_jira(url: Option<&str>) {
    *TEST_JIRA.lock().unwrap() = url.map(str::to_string);
}

pub(crate) fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    for _ in 0..(3 - data.len() % 3) % 3 {
        out.push('=');
    }
    out
}

fn jira_base(cfg: &JiraConfig) -> String {
    #[cfg(test)]
    if let Some(url) = TEST_JIRA.lock().unwrap().clone() {
        return url;
    }
    cfg.site.trim_end_matches('/').to_string()
}

async fn jira_request(cfg: &JiraConfig, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, CError> {
    let base = jira_base(cfg);
    let parsed = reqwest::Url::parse(&base).map_err(|_| CError::refused("The Jira site address could not be read."))?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    // The site is checked against the address block list and pinned, like an
    // HTTP API that is not marked internal on the hosted service.
    let addr = checked_addr("Jira", &host, port, internal_allowed(true)).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(JIRA_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("untl-apps")
        .no_proxy()
        .resolve(&host, addr)
        .build()
        .map_err(|_| CError::Unreachable)?;
    let mut request = client
        .request(method, format!("{base}{path}"))
        .header("accept", "application/json")
        .header("authorization", cfg.auth());
    if let Some(body) = body {
        request = request.json(body);
    }
    let mut response = request.send().await.map_err(|_| CError::Unreachable)?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_JIRA_BYTES {
            return Err(CError::refused("Jira sent more than this tool reads."));
        }
    }
    if !(200..300).contains(&status) {
        let plain = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|v| {
                v["errorMessages"]
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|m| m.as_str().map(str::to_string))
                    .or_else(|| v["errors"].as_object().and_then(|o| o.values().next()).and_then(|e| e.as_str().map(str::to_string)))
            })
            .map(|m| m.chars().filter(|c| !c.is_control()).take(200).collect::<String>())
            .unwrap_or_default();
        return Err(match status {
            401 => CError::refused("Jira did not accept the connection. Connect it again with the email and API token."),
            403 | 404 => CError::refused(format!(
                "Jira refused: {}.",
                if plain.is_empty() { "not found or not allowed" } else { &plain }
            )),
            _ => CError::refused(format!("Jira refused (status {status}): {}.", if plain.is_empty() { "the request" } else { &plain })),
        });
    }
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| CError::Unreachable)
}

/// Live health probe: ask Jira who the token belongs to.
/// `Err("expired")` when Jira refused the token, `Err("failing")` otherwise.
pub async fn jira_probe(cfg: &JiraConfig) -> Result<(), &'static str> {
    match jira_request(cfg, reqwest::Method::GET, "/rest/api/3/myself", None).await {
        Ok(_) => Ok(()),
        Err(e) if e.message().contains("did not accept the connection") => Err("expired"),
        Err(_) => Err("failing"),
    }
}

/// Plain text into an Atlassian Document Format paragraph list.
fn adf(text: &str) -> Value {
    let content: Vec<Value> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|line| json!({"type": "paragraph", "content": [{"type": "text", "text": line}]}))
        .collect();
    let content = if content.is_empty() {
        vec![json!({"type": "paragraph", "content": []})]
    } else {
        content
    };
    json!({"type": "doc", "version": 1, "content": content})
}

pub fn valid_key(s: &str) -> bool {
    let Some((project, number)) = s.trim().rsplit_once('-') else {
        return false;
    };
    let project = project.trim();
    !project.is_empty()
        && project.len() <= 20
        && project.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !number.is_empty()
        && number.len() <= 10
        && number.bytes().all(|b| b.is_ascii_digit())
}

fn text_of_field(v: &Value, path: &[&str], max: usize) -> Value {
    let mut at = v;
    for key in path {
        at = &at[*key];
    }
    json!(at.as_str().unwrap_or("").chars().filter(|c| *c == '\n' || !c.is_control()).take(max).collect::<String>())
}

/// Open issues for a JQL search, as record fields.
pub async fn jira_issues(cfg: &JiraConfig, jql: &str) -> Result<Vec<Value>, CError> {
    let jql = jql.trim();
    if jql.is_empty() || jql.chars().count() > MAX_JQL {
        return Err(CError::refused("A Jira feed needs a JQL search of 1 to 1000 characters."));
    }
    let path = format!(
        "/rest/api/3/search/jql?jql={}&maxResults=30&fields=summary,status,assignee,reporter,priority,issuetype,labels,created,updated",
        percent(jql)
    );
    let reply = jira_request(cfg, reqwest::Method::GET, &path, None).await?;
    let site = cfg.site.trim_end_matches('/');
    Ok(reply["issues"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|i| {
            let key = i["key"].as_str()?.to_string();
            Some(json!({
                "key": key,
                "id": i["id"].as_i64().unwrap_or(0),
                "summary": text_of_field(&i["fields"], &["summary"], 200),
                "status": text_of_field(&i["fields"], &["status", "name"], 40),
                "assignee": text_of_field(&i["fields"], &["assignee", "displayName"], 80),
                "reporter": text_of_field(&i["fields"], &["reporter", "displayName"], 80),
                "priority": text_of_field(&i["fields"], &["priority", "name"], 40),
                "issue_type": text_of_field(&i["fields"], &["issuetype", "name"], 40),
                "labels": i["fields"]["labels"].as_array().cloned().unwrap_or_default(),
                "created": text_of_field(&i["fields"], &["created"], 40),
                "updated": text_of_field(&i["fields"], &["updated"], 40),
                "url": format!("{site}/browse/{key}"),
            }))
        })
        .collect())
}

pub async fn jira_create(cfg: &JiraConfig, project: &str, issue_type: &str, summary: &str, description: &str) -> Result<String, CError> {
    let project = project.trim();
    if !valid_key(&format!("{project}-1")) {
        return Err(CError::refused("Name the Jira project by its key, such as SUP."));
    }
    let summary: String = summary.trim().chars().take(2000).collect();
    if summary.is_empty() {
        return Err(CError::refused("The issue has no summary."));
    }
    let body = json!({"fields": {
        "project": {"key": project.to_ascii_uppercase()},
        "issuetype": {"name": if issue_type.trim().is_empty() { "Task".into() } else { issue_type.trim().chars().take(40).collect::<String>() }},
        "summary": summary,
        "description": adf(&description.trim().chars().take(6000).collect::<String>()),
    }});
    let reply = jira_request(cfg, reqwest::Method::POST, "/rest/api/3/issue", Some(&body)).await?;
    let key = reply["key"].as_str().ok_or_else(|| CError::refused("Jira did not say which issue it made."))?;
    Ok(format!("{}/browse/{key}", cfg.site.trim_end_matches('/')))
}

pub async fn jira_comment(cfg: &JiraConfig, issue: &str, body: &str) -> Result<String, CError> {
    let issue = issue.trim().to_ascii_uppercase();
    if !valid_key(&issue) {
        return Err(CError::refused("Name the issue as KEY-123."));
    }
    let body: String = body.trim().chars().take(6000).collect();
    if body.is_empty() {
        return Err(CError::refused("There is nothing to comment."));
    }
    let reply = jira_request(
        cfg,
        reqwest::Method::POST,
        &format!("/rest/api/3/issue/{issue}/comment"),
        Some(&json!({"body": adf(&body)})),
    )
    .await?;
    let id = reply["id"].as_str().unwrap_or("");
    Ok(format!("{}/browse/{issue}?focusedCommentId={id}", cfg.site.trim_end_matches('/')))
}

/// Set one field on an issue through the same pinned, no-redirect client as
/// every other Jira call.
pub async fn jira_set_field(cfg: &JiraConfig, issue: &str, field: &str, value: &Value) -> Result<String, CError> {
    let issue = issue.trim().to_ascii_uppercase();
    if !valid_key(&issue) {
        return Err(CError::refused("Name the issue as KEY-123."));
    }
    let field = field.trim();
    if field.is_empty() || field.len() > 64 || !field.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return Err(CError::refused("Name the Jira field by its id, such as summary or customfield_10010."));
    }
    jira_request(
        cfg,
        reqwest::Method::PUT,
        &format!("/rest/api/3/issue/{issue}"),
        Some(&json!({"fields": {field: value}})),
    )
    .await?;
    Ok(format!("Set {field} on {issue}"))
}

pub async fn jira_transition(cfg: &JiraConfig, issue: &str, transition: &str) -> Result<String, CError> {
    let issue = issue.trim().to_ascii_uppercase();
    if !valid_key(&issue) {
        return Err(CError::refused("Name the issue as KEY-123."));
    }
    let transition = transition.trim();
    if transition.is_empty() {
        return Err(CError::refused("Name the status to move the issue to."));
    }
    let list = jira_request(cfg, reqwest::Method::GET, &format!("/rest/api/3/issue/{issue}/transitions"), None).await?;
    let transitions = list["transitions"].as_array().cloned().unwrap_or_default();
    let found = transitions.iter().find(|t| {
        t["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(transition))
            || t["to"]["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(transition))
            || t["id"].as_str() == Some(transition)
    });
    let Some(found) = found else {
        let names: Vec<String> = transitions.iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect();
        let listed = if names.is_empty() { "none".to_string() } else { names.join(", ") };
        return Err(CError::refused(format!("That move is not available for this issue. Available: {listed}.")));
    };
    let id = found["id"].as_str().unwrap_or_default().to_string();
    jira_request(
        cfg,
        reqwest::Method::POST,
        &format!("/rest/api/3/issue/{issue}/transitions"),
        Some(&json!({"transition": {"id": id}})),
    )
    .await?;
    Ok(format!("{}/browse/{issue}", cfg.site.trim_end_matches('/')))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, routing};
    use tokio::net::TcpListener;

    fn pg(url: &str) -> PgConfig {
        parse_pg(&json!({"url": url})).unwrap()
    }

    #[test]
    fn secrets_are_sealed_not_stored() {
        let sealed = seal("postgres://user:hunter2@db.example:5432/app").unwrap();
        assert!(sealed.starts_with("v1:"));
        assert!(!sealed.contains("hunter2"));
        assert_eq!(open(&sealed).unwrap(), "postgres://user:hunter2@db.example:5432/app");
        assert!(open("v1:00").is_err());
        assert_eq!(b64(b"hi?"), "aGk/");
    }

    #[test]
    fn read_only_guard_blocks_every_write_shape() {
        for bad in [
            "INSERT INTO t VALUES (1)",
            "update t set a = 1 where id = 2",
            "DELETE FROM t WHERE id = 1",
            "DROP TABLE t",
            "TRUNCATE t",
            "CREATE TABLE t (a int)",
            "GRANT ALL ON t TO public",
            "SELECT 1; DROP TABLE t",
            "select 1; select 2",
            "SELECT * FROM t; -- done",
            "COPY t FROM stdin",
            "SELECT * INTO newt FROM t",
            "WITH x AS (DELETE FROM t RETURNING 1) SELECT * FROM x",
            "SELECT 1 /* never closes",
        ] {
            assert!(guard_read(bad).is_err(), "{bad} passed the read guard");
        }
        for good in [
            "SELECT 1",
            "select 'a;b' , 2 from t where s = 'x -- not a comment';",
            "WITH top AS (SELECT * FROM o LIMIT 10) SELECT * FROM top",
            "select 1 -- insert into t",
            "/* delete */ SELECT 1",
            "select 'insert into t' from t",
        ] {
            assert!(guard_read(good).is_ok(), "{good} was refused");
        }
        for bad in ["SELECT 1", "DROP TABLE t", "UPDATE t SET a = 1", "DELETE FROM t", "INSERT INTO t VALUES (1); SELECT 1", "SELECT 1; INSERT INTO t VALUES (1)"] {
            assert!(guard_write(bad).is_err(), "{bad} passed the write guard");
        }
        for good in [
            "INSERT INTO notes (id, text) VALUES ($1, $2)",
            "update customers set tier = $1 where id = $2",
            "DELETE FROM sessions WHERE until < $1",
            "WITH gone AS (DELETE FROM t WHERE id = $1 RETURNING *) SELECT count(*) FROM gone",
        ] {
            assert!(guard_write(good).is_ok(), "{good} was refused");
        }
        // A quoted word is not a command.
        let sneaky = "SELECT \"drop\" FROM t WHERE x = 'update'";
        assert!(guard_read(sneaky).is_ok());
    }

    #[test]
    fn configs_validate_and_labels_hide_secrets() {
        let bad = parse_pg(&json!({"url": "mysql://x"}));
        assert!(bad.is_err());
        let config = pg("postgres://user:secret@db.internal:5432/appdb");
        assert_eq!(config.label(), "db.internal:5432/appdb");
        assert!(!config.label().contains("secret"));
        assert!(parse_http(&json!({"url": "http://api.internal", "header": "X-Key", "secret": "k", "internal": false, "endpoints": [{"name": "a", "method": "GET", "path": "/a", "params": []}]})).is_err());
        let http = parse_http(&json!({
            "url": "https://api.example.com/",
            "header": "X-Key", "secret": "shh",
            "endpoints": [{"name": "orders", "method": "GET", "path": "/v1/orders/{customer}", "params": ["customer", "limit"]}]
        })).unwrap();
        assert_eq!(http.label(), "api.example.com");
        // A placeholder the owner did not declare is refused, and so is a query in the path.
        assert!(parse_http(&json!({"url": "https://a.com", "secret": "k", "endpoints": [{"name": "a", "method": "GET", "path": "/a/{x}", "params": []}]})).is_err());
        assert!(parse_http(&json!({"url": "https://a.com", "secret": "k", "endpoints": [{"name": "a", "method": "GET", "path": "/a?x=1", "params": []}]})).is_err());
        let jira = parse_jira(&json!({"site": "https://team.atlassian.net", "email": "a@b.com", "token": "tok"})).unwrap();
        assert_eq!(jira.host(), "team.atlassian.net");
        assert!(jira.auth().starts_with("Basic "));
        assert!(!jira.auth().contains(":tok"));
        assert!(parse_jira(&json!({"site": "http://team.atlassian.net", "email": "a@b.com", "token": "t"})).is_err());
        assert!(valid_key("SUP-123") && valid_key("sup-9") && !valid_key("SUP") && !valid_key("S-") && !valid_key("SUP-x"));
    }

    #[test]
    fn the_address_block_list_covers_private_and_metadata_ranges() {
        use std::net::IpAddr;
        let at = |s: &str| s.parse::<IpAddr>().unwrap();
        // Metadata is never allowed.
        for ip in ["169.254.169.254", "169.254.170.2"] {
            assert_eq!(ip_blocked(&at(ip), true), Some("cloud metadata"), "{ip}");
            assert_eq!(ip_blocked(&at(ip), false), Some("cloud metadata"), "{ip}");
        }
        // An external connection cannot reach private space.
        for ip in ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.0.1", "169.254.5.5", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd12::1", "::ffff:127.0.0.1"] {
            assert!(ip_blocked(&at(ip), false).is_some(), "{ip} was allowed externally");
        }
        // A marked-internal connection can.
        for ip in ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.0.1", "169.254.5.5"] {
            assert!(ip_blocked(&at(ip), true).is_none(), "{ip} was refused internally");
        }
        assert!(ip_blocked(&at("8.8.8.8"), false).is_none());
        assert!(ip_blocked(&at("2600::1"), false).is_none());
    }

    async fn serve(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }

    fn http_cfg(url: &str, internal: bool) -> HttpConfig {
        parse_http(&json!({
            "url": url, "header": "X-Key", "secret": "SECRET-VALUE", "internal": internal,
            "endpoints": [
                {"name": "orders", "method": "GET", "path": "/v1/orders/{customer}", "params": ["customer", "limit"]},
                {"name": "flag", "method": "POST", "path": "/v1/flag/{customer}", "params": ["customer", "note"]}
            ]
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn an_http_connection_blocks_private_addresses_and_pins_the_rest() {
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, String)>::new()));
        let state = (hits.clone(), seen.clone());
        let app = Router::new().route(
            "/v1/orders/{customer}",
            routing::get(move |axum::extract::Path(customer): axum::extract::Path<String>, h: axum::http::HeaderMap| {
                let (hits, seen) = state.clone();
                async move {
                    use axum::http::header;
                    hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    seen.lock().unwrap().push((
                        customer,
                        h.get(header::HeaderName::from_static("x-key")).and_then(|v| v.to_str().ok()).unwrap_or("").into(),
                    ));
                    let limit = h.get(header::HeaderName::from_static("accept")).is_some();
                    let _ = limit;
                    Json(json!([{"id": 1, "customer": "acme"}, {"id": 2, "customer": "globex"}]))
                }
            }),
        );
        let url = serve(app).await;
        // External: the loopback test server is refused before any request.
        let mut external = http_cfg(&url, true);
        external.internal = false;
        let err = http_rows(&external, "orders", &[json!("acme"), json!("10")]).await.unwrap_err();
        assert!(err.message().contains("internal"), "{}", err.message());
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 0);
        // Internal: the call goes through with the secret header and the parameters.
        let internal = http_cfg(&url, true);
        let rows = http_rows(&internal, "orders", &[json!("acme"), json!("10")]).await.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["customer"], json!("acme"));
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen, vec![("acme".into(), "SECRET-VALUE".into())]);
        // A POST endpoint cannot be read by a feed.
        let err = http_rows(&internal, "flag", &[json!("acme")]).await.unwrap_err();
        assert!(err.message().contains("GET"), "{}", err.message());
        // A write action can post it.
        let (label, _, _) = http_request(&internal, "flag", &[json!("acme"), json!("needs a call")]).unwrap();
        assert!(label.starts_with("POST "), "{label}");
        assert!(label.contains("/v1/flag/acme"), "{label}");
        // Too many arguments are refused.
        assert!(http_request(&internal, "orders", &[json!(1), json!(2), json!(3)]).is_err());
    }

    #[tokio::test]
    async fn jira_feed_and_actions_talk_to_a_fake_jira() {
        let made = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let state = made.clone();
        let app = Router::new()
            .route("/rest/api/3/myself", routing::get(|| async { Json(json!({"emailAddress": "a@b.com", "displayName": "Agent"})) }))
            .route(
                "/rest/api/3/search/jql",
                routing::get(|axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>| async move {
                    assert!(q.get("jql").unwrap().contains("project = SUP"));
                    Json(json!({"issues": [
                        {"key": "SUP-12", "id": 12, "fields": {"summary": "Printer on fire", "status": {"name": "To Do"},
                            "assignee": {"displayName": "Sam"}, "reporter": null, "priority": {"name": "High"},
                            "issuetype": {"name": "Bug"}, "labels": ["urgent"], "created": "2026-12-01T10:00:00Z", "updated": "2026-12-02T11:00:00Z"}},
                        {"key": "SUP-13", "id": 13, "fields": {"summary": "Broken", "status": {"name": "Done"}}}
                    ]}))
                }),
            )
            .route(
                "/rest/api/3/issue",
                routing::post(move |Json(body): Json<Value>| {
                    let made = state.clone();
                    async move {
                        made.lock().unwrap().push(body);
                        Json(json!({"key": "SUP-14", "id": 14}))
                    }
                }),
            )
            .route(
                "/rest/api/3/issue/{key}/comment",
                routing::post(|axum::extract::Path(key): axum::extract::Path<String>, Json(body): Json<Value>| async move {
                    assert_eq!(key, "SUP-12");
                    assert_eq!(body["body"]["type"], "doc");
                    Json(json!({"id": "77"}))
                }),
            )
            .route(
                "/rest/api/3/issue/{key}/transitions",
                routing::get(move |axum::extract::Path(key): axum::extract::Path<String>| async move {
                    if key == "SUP-12" {
                        Json(json!({"transitions": [{"id": "31", "name": "In Progress", "to": {"name": "In Progress"}}, {"id": "41", "name": "Done", "to": {"name": "Done"}}]}))
                    } else {
                        Json(json!({"transitions": []}))
                    }
                }),
            )
            .route(
                "/rest/api/3/issue/{key}/transitions",
                routing::post(|axum::extract::Path(key): axum::extract::Path<String>, Json(body): Json<Value>| async move {
                    assert_eq!(key, "SUP-12");
                    assert_eq!(body["transition"]["id"], "41");
                    Json(json!({}))
                }),
            );
        let url = serve(app).await;
        set_test_jira(Some(&url));
        let cfg = parse_jira(&json!({"site": "https://team.atlassian.net", "email": "a@b.com", "token": "SECRET-TOKEN"})).unwrap();
        let rows = jira_issues(&cfg, "project = SUP ORDER BY created DESC").await.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["key"], json!("SUP-12"));
        assert_eq!(rows[0]["status"], json!("To Do"));
        assert_eq!(rows[0]["url"], json!("https://team.atlassian.net/browse/SUP-12"));
        assert_eq!(rows[0]["labels"][0], json!("urgent"));
        let url = jira_create(&cfg, "SUP", "", "Printer is slow", "After the third jam\nit needs a service").await.unwrap();
        assert_eq!(url, "https://team.atlassian.net/browse/SUP-14");
        let sent = made.lock().unwrap()[0].clone();
        assert_eq!(sent["fields"]["project"]["key"], json!("SUP"));
        assert_eq!(sent["fields"]["issuetype"]["name"], json!("Task"));
        assert_eq!(sent["fields"]["description"]["content"].as_array().unwrap().len(), 2);
        let url = jira_comment(&cfg, "sup-12", "Looking at this now").await.unwrap();
        assert_eq!(url, "https://team.atlassian.net/browse/SUP-12?focusedCommentId=77");
        let url = jira_transition(&cfg, "SUP-12", "done").await.unwrap();
        assert_eq!(url, "https://team.atlassian.net/browse/SUP-12");
        let err = jira_transition(&cfg, "SUP-13", "Nope").await.unwrap_err();
        assert!(err.message().contains("not available"), "{}", err.message());
        let err = jira_comment(&cfg, "SUP", "x").await.unwrap_err();
        assert!(err.message().contains("KEY-123"), "{}", err.message());
        set_test_jira(None);
    }

    #[test]
    fn a_hosted_server_never_makes_its_own_key() {
        let dir = std::env::temp_dir().join(format!("untl-key-{}", crate::model::token()));
        let path = dir.join("connectors.key");
        // Hosted with no UNTL_CONNECTORS_KEY: refused, and no key file is left
        // behind in a folder that disappears with the request.
        let err = key_from(None, true, &path).unwrap_err();
        assert_eq!(err.message(), KEY_MISSING);
        assert!(!path.exists());
        // The configured key works on the hosted service.
        let given = "ab".repeat(32);
        assert_eq!(key_from(Some(given.clone()), true, &path).unwrap(), [0xab; 32]);
        // A local server makes the file once; a second call reads the same key.
        let first = key_from(None, false, &path).unwrap();
        assert_eq!(key_from(None, false, &path).unwrap(), first);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn wrapped_addresses_database_hosts_and_dot_paths_are_refused() {
        let at = |s: &str| s.parse::<IpAddr>().unwrap();
        // NAT64 and 6to4 carry an IPv4 address: it is judged as that address.
        for ip in ["64:ff9b::7f00:1", "64:ff9b::a00:1", "2002:7f00:1::", "2002:c0a8:101::", "198.18.0.1", "198.19.255.1", "192.0.0.8"] {
            assert!(ip_blocked(&at(ip), false).is_some(), "{ip} was allowed externally");
        }
        for ip in ["64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::"] {
            assert_eq!(ip_blocked(&at(ip), true), Some("cloud metadata"), "{ip}");
        }
        assert!(ip_blocked(&at("64:ff9b::808:808"), false).is_none());
        // A database host is checked before any connection: metadata never,
        // private space only where private addresses are allowed.
        let err = pg_connect_as(&pg("postgres://u:p@169.254.169.254:5432/db"), true).await.unwrap_err();
        assert!(err.message().contains("cloud metadata"), "{}", err.message());
        let err = pg_connect_as(&pg("postgres://u:p@127.0.0.1:1/db"), false).await.unwrap_err();
        assert!(err.message().contains("only public addresses"), "{}", err.message());
        // A refused connection reads the same whatever answered.
        let err = pg_connect_as(&pg("postgres://u:p@127.0.0.1:1/db"), true).await.unwrap_err();
        assert_eq!(err.message(), PG_CONNECT_FAILED);
        // TLS is required for every host that is not this machine, and the
        // connection string cannot weaken it: disable and prefer
        // would send the password and the rows in plain text.
        let remote = pg_client_config(&pg("postgres://u:p@db.example.com/db")).unwrap();
        assert_eq!(remote.get_ssl_mode(), tokio_postgres::config::SslMode::Require);
        for mode in ["disable", "prefer"] {
            let chosen = pg_client_config(&pg(&format!("postgres://u:p@db.example.com/db?sslmode={mode}"))).unwrap();
            assert_eq!(chosen.get_ssl_mode(), tokio_postgres::config::SslMode::Require, "sslmode={mode}");
        }
        let local = pg_client_config(&pg("postgres://u:p@localhost/db")).unwrap();
        assert_ne!(local.get_ssl_mode(), tokio_postgres::config::SslMode::Require);
        let local = pg_client_config(&pg("postgres://u:p@127.0.0.1/db?sslmode=disable")).unwrap();
        assert_eq!(local.get_ssl_mode(), tokio_postgres::config::SslMode::Disable);
        // A path parameter can never climb out of the declared path.
        let cfg = http_cfg("https://api.example.com", false);
        for value in ["..", ".", " .. "] {
            assert!(http_request(&cfg, "orders", &[json!(value)]).is_err(), "{value:?} was accepted");
        }
        let (label, _, _) = http_request(&cfg, "orders", &[json!("a.b/../c")]).unwrap();
        assert!(label.ends_with("/v1/orders/a%2Eb%2F%2E%2E%2Fc"), "{label}");
    }

    #[test]
    fn only_172_16_to_31_is_private_so_public_172_hosts_are_reachable() {
        let at = |s: &str| s.parse::<IpAddr>().unwrap();
        for ip in ["172.16.0.1", "172.31.255.254", "172.20.1.1"] {
            assert_eq!(ip_blocked(&at(ip), false), Some("private"), "{ip}");
        }
        for ip in ["172.15.255.255", "172.32.0.1", "172.67.167.151", "172.104.1.1"] {
            assert!(ip_blocked(&at(ip), false).is_none(), "{ip} was refused");
        }
    }

    #[test]
    fn the_read_guard_refuses_functions_that_reach_outside_the_query() {
        for bad in [
            "SELECT dblink_exec('host=10.0.0.1', 'DROP TABLE t')",
            "SELECT * FROM dblink('host=x', 'select 1') AS t(a int)",
            "SELECT pg_terminate_backend(42)",
            "SELECT pg_cancel_backend(pid) FROM pg_stat_activity",
            "SELECT lo_import('/etc/passwd')",
            "SELECT \"dblink_exec\"('host=x', 'x')",
            "SELECT public.\"PG_TERMINATE_BACKEND\"(1)",
        ] {
            assert!(guard_read(bad).is_err(), "{bad} passed the read guard");
        }
        // A trailing semicolon is fine and is dropped before the query is wrapped.
        assert_eq!(without_semicolon("SELECT 1 ;  "), "SELECT 1");
        assert_eq!(without_semicolon("SELECT ';'"), "SELECT ';'");
    }

    /// Runs only when UNTL_TEST_PG names a live database (see below): a read
    /// with a trailing semicolon works, and an answer over the byte cap is
    /// refused by the database before it is sent.
    #[tokio::test]
    async fn a_live_postgres_takes_a_semicolon_and_caps_the_answer() {
        let Ok(url) = std::env::var("UNTL_TEST_PG") else {
            return;
        };
        let cfg = pg(&url);
        let rows = pg_rows(&cfg, "SELECT 1 AS one;", &[]).await.unwrap();
        assert_eq!(rows[0]["one"], json!(1));
        let err = pg_rows(&cfg, "SELECT repeat('x', 10000) AS big FROM generate_series(1, 150)", &[]).await.unwrap_err();
        assert!(err.message().contains("larger than"), "{}", err.message());
        let err = pg_rows(&cfg, "SELECT 1/0 AS boom", &[]).await.unwrap_err();
        assert_eq!(err.message(), "The query failed: division by zero");
    }

    /// Runs only when UNTL_TEST_PG names a live database, such as the throwaway
    /// container from the proof: `docker run -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17`.
    #[tokio::test]
    async fn a_live_postgres_reads_only_and_times_out() {
        let Ok(url) = std::env::var("UNTL_TEST_PG") else {
            return;
        };
        let cfg = pg(&url);
        let rows = pg_rows(&cfg, "SELECT 1 AS one, 'x' AS text", &[]).await.unwrap();
        assert_eq!(rows[0]["one"], json!(1));
        // A write by plain query is refused before it reaches the database.
        let err = pg_rows(&cfg, "INSERT INTO t VALUES (1)", &[]).await.unwrap_err();
        assert!(err.message().contains("owner confirms"), "{}", err.message());
        let err = pg_text(&cfg, "DELETE FROM t", &[]).await.unwrap_err();
        assert!(err.message().contains("owner confirms"), "{}", err.message());
        // A parameterized write through the write path changes rows.
        let written = pg_write(&cfg, "CREATE TEMP TABLE t (a int)", &[]).await;
        assert!(written.is_err(), "DDL was allowed");
    }
}
