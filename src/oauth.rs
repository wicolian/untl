//! OAuth gateway for SaaS sources (HubSpot, Salesforce, Google Sheets).
//!
//! Untl holds the tokens; apps and pages never see them. Authorization code
//! with PKCE and a single-use state bound to the signed-in session. Tokens
//! are encrypted at rest with the connection secret key (AES-256-GCM, same
//! as the other connectors). A failed refresh marks the connection expired
//! and sends one email and one Slack notice, rate-limited, with a reconnect
//! link. Provider hosts are fixed and redirects are refused.
use crate::api::{Error, Outcome, owner};
use crate::db::Database;
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use subtle::ConstantTimeEq;

pub(crate) mod mobbin;

/// How long an authorization attempt stays valid.
pub const STATE_MS: i64 = 10 * 60 * 1000;
const REFRESH_SKEW_MS: i64 = 60 * 1000;
const NOTIFY_RATE_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_BODY: usize = 64 * 1024;
const MAX_API_BYTES: usize = 1024 * 1024;
const TIMEOUT_SECS: u64 = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Provider {
    Hubspot,
    Salesforce,
    Google,
}

pub const PROVIDERS: [Provider; 3] = [Provider::Hubspot, Provider::Salesforce, Provider::Google];

impl Provider {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "hubspot" => Some(Self::Hubspot),
            "salesforce" => Some(Self::Salesforce),
            "google" => Some(Self::Google),
            _ => None,
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Hubspot => "hubspot",
            Self::Salesforce => "salesforce",
            Self::Google => "google",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Hubspot => "HubSpot",
            Self::Salesforce => "Salesforce",
            Self::Google => "Google Sheets",
        }
    }
    fn env_prefix(self) -> &'static str {
        match self {
            Self::Hubspot => "UNTL_OAUTH_HUBSPOT",
            Self::Salesforce => "UNTL_OAUTH_SALESFORCE",
            Self::Google => "UNTL_OAUTH_GOOGLE",
        }
    }
    fn scope(self) -> &'static str {
        match self {
            Self::Hubspot => "crm.objects.contacts.read crm.objects.companies.read crm.objects.deals.read",
            Self::Salesforce => "api refresh_token",
            Self::Google => "https://www.googleapis.com/auth/spreadsheets.readonly",
        }
    }
    fn authorize_url(self) -> &'static str {
        match self {
            Self::Hubspot => "https://app.hubspot.com/oauth/authorize",
            Self::Salesforce => "https://login.salesforce.com/services/oauth2/authorize",
            Self::Google => "https://accounts.google.com/o/oauth2/v2/auth",
        }
    }
    fn token_url(self) -> &'static str {
        match self {
            Self::Hubspot => "https://api.hubapi.com/oauth/v1/token",
            Self::Salesforce => "https://login.salesforce.com/services/oauth2/token",
            Self::Google => "https://oauth2.googleapis.com/token",
        }
    }
    fn revoke_url(self) -> &'static str {
        match self {
            Self::Hubspot => "https://api.hubapi.com/oauth/v1",
            Self::Salesforce => "https://login.salesforce.com/services/oauth2/revoke",
            Self::Google => "https://oauth2.googleapis.com/revoke",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Config {
    pub client_id: String,
    pub client_secret: String,
    pub scope: String,
}

#[cfg(test)]
#[derive(Default)]
struct TestEnv {
    base: Option<String>,
    configs: std::collections::HashMap<&'static str, Config>,
    mail: Vec<(String, String, String)>,
    slack: Vec<String>,
}

#[cfg(test)]
static TEST_ENV: std::sync::Mutex<Option<TestEnv>> = std::sync::Mutex::new(None);

#[cfg(test)]
pub(crate) fn set_test_env(base: &str, provider: Provider, client_id: &str, client_secret: &str) {
    let mut guard = TEST_ENV.lock().unwrap();
    let env = guard.get_or_insert_with(TestEnv::default);
    env.base = Some(base.to_string());
    env.configs.insert(
        provider.id(),
        Config {
            client_id: client_id.to_string(),
            client_secret: client_secret.to_string(),
            scope: provider.scope().to_string(),
        },
    );
}

#[cfg(test)]
pub(crate) fn set_test_base(base: &str) {
    let mut guard = TEST_ENV.lock().unwrap();
    let env = guard.get_or_insert_with(TestEnv::default);
    env.base = Some(base.to_string());
    env.configs.clear();
}

#[cfg(test)]
pub(crate) fn clear_test_env() {
    *TEST_ENV.lock().unwrap() = None;
}

#[cfg(test)]
pub(crate) fn test_mail() -> Vec<(String, String, String)> {
    TEST_ENV
        .lock()
        .unwrap()
        .as_ref()
        .map(|e| e.mail.clone())
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn test_slack() -> Vec<String> {
    TEST_ENV
        .lock()
        .unwrap()
        .as_ref()
        .map(|e| e.slack.clone())
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn clear_test_captures() {
    if let Some(env) = TEST_ENV.lock().unwrap().as_mut() {
        env.mail.clear();
        env.slack.clear();
    }
}

#[cfg(test)]
fn test_base() -> Option<String> {
    TEST_ENV
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|e| e.base.clone())
}

#[cfg(not(test))]
fn test_base() -> Option<String> {
    None
}

/// Production config from the environment; tests supply their own.
fn config(provider: Provider) -> Option<Config> {
    #[cfg(test)]
    if let Some(env) = TEST_ENV.lock().unwrap().as_ref() {
        return env.configs.get(provider.id()).cloned();
    }
    let prefix = provider.env_prefix();
    let read = |suffix: &str| {
        std::env::var(format!("{prefix}_{suffix}"))
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let client_id = read("CLIENT_ID")?;
    let client_secret = read("CLIENT_SECRET")?;
    Some(Config {
        client_id,
        client_secret,
        scope: read("SCOPE").unwrap_or_else(|| provider.scope().to_string()),
    })
}

/// Replace the fixed provider host with the fake OAuth server in tests.
fn endpoint(url: &str) -> String {
    if let Some(base) = test_base()
        && let (Ok(mut target), Ok(origin)) = (reqwest::Url::parse(url), reqwest::Url::parse(&base))
    {
        let _ = target.set_scheme(origin.scheme());
        let _ = target.set_host(origin.host_str());
        let _ = target.set_port(origin.port());
        return target.to_string();
    }
    url.to_string()
}

fn client() -> Outcome<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(test_base().is_none())
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .build()
        .map_err(|_| Error::internal())
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS oauth_states(
            state_hash TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            owner INTEGER NOT NULL,
            session BLOB NOT NULL,
            verifier TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS oauth_connections(
            owner INTEGER NOT NULL,
            provider TEXT NOT NULL,
            body TEXT NOT NULL,
            expires INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'connected',
            label TEXT NOT NULL DEFAULT '',
            scope TEXT NOT NULL DEFAULT '',
            instance TEXT NOT NULL DEFAULT '',
            notified INTEGER NOT NULL DEFAULT 0,
            at INTEGER NOT NULL,
            PRIMARY KEY(owner, provider));",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .merge(mobbin::routes())
        .route("/api/oauth/status", get(status_route))
        .route("/api/oauth/check", post(check_route))
        .route("/api/oauth/{provider}/start", post(start))
        .route("/api/oauth/{provider}/callback", get(callback))
        .route("/api/oauth/{provider}/disconnect", post(disconnect))
}

pub(crate) fn state_hash(state: &str) -> String {
    format!("{:x}", Sha256::digest(state.as_bytes()))
}

/// application/x-www-form-urlencoded body, percent-encoded per RFC 3986.
pub(crate) fn form_body(pairs: &[(&str, &str)]) -> String {
    fn enc(input: &str) -> String {
        let mut out = String::new();
        for b in input.bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", enc(k), enc(v)))
        .collect::<Vec<_>>()
        .join("&")
}

#[cfg(test)]
pub(crate) fn test_form_pairs(body: &str) -> Vec<(String, String)> {
    fn decode(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' && i + 2 < bytes.len()
                && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
            {
                out.push(v);
                i += 3;
                continue;
            }
            out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
            i += 1;
        }
        String::from_utf8_lossy(&out).to_string()
    }
    body.split('&')
        .filter(|p| !p.is_empty())
        .map(|pair| {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(k), decode(v))
        })
        .collect()
}

pub(crate) fn pkce_verifier() -> String {
    use rand_core::RngCore;
    let mut bytes = [0u8; 32];
    rand_core::OsRng.fill_bytes(&mut bytes);
    crate::github::b64url(&bytes)
}

pub(crate) fn pkce_challenge(verifier: &str) -> String {
    crate::github::b64url(&Sha256::digest(verifier.as_bytes()))
}

fn redirect_uri(provider: &str, h: &HeaderMap) -> String {
    let base = std::env::var("UNTL_OAUTH_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let host = h
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("127.0.0.1:4317");
            let scheme = if crate::api::secure(h) { "https" } else { "http" };
            format!("{scheme}://{host}")
        });
    format!("{base}/api/oauth/{provider}/callback")
}

/// Where the person lands after reconnecting (used in notices).
fn reconnect_link() -> String {
    let base = std::env::var("UNTL_OAUTH_BASE_URL")
        .ok()
        .or_else(|| std::env::var("UNTL_APP_URL").ok())
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty());
    match base {
        Some(base) => format!("{base}/#data"),
        None => "/#data".to_string(),
    }
}

fn authorize_url(
    provider: Provider,
    cfg: &Config,
    redirect: &str,
    state: &str,
    challenge: &str,
) -> Outcome<String> {
    let mut url = reqwest::Url::parse(&endpoint(provider.authorize_url()))
        .map_err(|_| Error::internal())?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", &cfg.client_id)
            .append_pair("redirect_uri", redirect)
            .append_pair("scope", &cfg.scope)
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
        if provider == Provider::Google {
            // Ask for a refresh token and always show consent so a reconnect
            // returns one even when the user granted access before.
            q.append_pair("access_type", "offline").append_pair("prompt", "consent");
        }
    }
    Ok(url.to_string())
}

async fn read_json(mut response: reqwest::Response, cap: usize) -> Result<(u16, Value), ()> {
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if bytes.len() + chunk.len() > cap {
            return Err(());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    Ok((status, value))
}

struct TokenReply {
    access: String,
    refresh: String,
    expires_in: i64,
    instance: String,
}

fn parse_token(status: u16, value: &Value) -> Result<TokenReply, ()> {
    if !(200..300).contains(&status) {
        return Err(());
    }
    let access = value["access_token"].as_str().filter(|s| !s.is_empty()).ok_or(())?.to_string();
    let refresh = value["refresh_token"].as_str().unwrap_or("").to_string();
    let expires_in = value["expires_in"].as_i64().filter(|n| *n > 0).unwrap_or(3600);
    let instance = value["instance_url"]
        .as_str()
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    Ok(TokenReply {
        access,
        refresh,
        expires_in,
        instance,
    })
}

async fn post_token(provider: Provider, form: &[(&str, &str)]) -> Result<TokenReply, ()> {
    let response = client()
        .map_err(|_| ())?
        .post(endpoint(provider.token_url()))
        .header(header::ACCEPT, "application/json")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form_body(form))
        .send()
        .await
        .map_err(|_| ())?;
    let (status, value) = read_json(response, MAX_BODY).await?;
    parse_token(status, &value)
}

async fn exchange_code(
    provider: Provider,
    cfg: &Config,
    code: &str,
    redirect: &str,
    verifier: &str,
) -> Result<TokenReply, ()> {
    // PKCE is always on: the verifier must be present for the exchange.
    if verifier.is_empty() {
        return Err(());
    }
    post_token(
        provider,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect),
            ("client_id", &cfg.client_id),
            ("client_secret", &cfg.client_secret),
            ("code_verifier", verifier),
        ],
    )
    .await
}

async fn refresh_tokens(provider: Provider, cfg: &Config, refresh: &str) -> Result<TokenReply, ()> {
    if refresh.is_empty() {
        return Err(());
    }
    post_token(
        provider,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &cfg.client_id),
            ("client_secret", &cfg.client_secret),
        ],
    )
    .await
}

/// Call the provider's revoke endpoint. Best effort: a connection is removed
/// locally even when the provider cannot be reached.
async fn revoke(provider: Provider, refresh: &str, access: &str) {
    let Ok(client) = client() else { return };
    let token = if refresh.is_empty() { access } else { refresh };
    if token.is_empty() {
        return;
    }
    match provider {
        Provider::Hubspot => {
            let kind = if refresh.is_empty() { "access-tokens" } else { "refresh-tokens" };
            let Ok(mut url) = reqwest::Url::parse(&endpoint(provider.revoke_url())) else { return };
            if let Ok(mut segments) = url.path_segments_mut() {
                segments.push(kind).push(token);
            }
            let _ = client.delete(url).send().await;
        }
        Provider::Salesforce | Provider::Google => {
            let _ = client
                .post(endpoint(provider.revoke_url()))
                .header(header::ACCEPT, "application/json")
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(form_body(&[("token", token)]))
                .send()
                .await;
        }
    }
}

async fn account_label(provider: Provider, reply: &TokenReply) -> String {
    match provider {
        Provider::Hubspot => {
            let Ok(client) = client() else { return String::new() };
            let mut url = match reqwest::Url::parse(&endpoint("https://api.hubapi.com/oauth/v1/access-tokens")) {
                Ok(url) => url,
                Err(_) => return String::new(),
            };
            if let Ok(mut segments) = url.path_segments_mut() {
                segments.push(&reply.access);
            }
            let Ok(response) = client.get(url).header(header::ACCEPT, "application/json").send().await else {
                return String::new();
            };
            let Ok((status, value)) = read_json(response, MAX_BODY).await else {
                return String::new();
            };
            if !(200..300).contains(&status) {
                return String::new();
            }
            value["hub_domain"]
                .as_str()
                .or_else(|| value["user"].as_str())
                .unwrap_or("")
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect()
        }
        Provider::Salesforce => reqwest::Url::parse(&reply.instance)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_default(),
        Provider::Google => "Google Sheets".to_string(),
    }
}

/// Whether `url` points at a provider API host Untl allows.
fn api_url_allowed(provider: Provider, url: &reqwest::Url, instance: &str) -> bool {
    if let Some(base) = test_base() {
        return reqwest::Url::parse(&base).ok().and_then(|b| b.host_str().map(str::to_string))
            == url.host_str().map(str::to_string);
    }
    if url.scheme() != "https" {
        return false;
    }
    match provider {
        Provider::Hubspot => url.host_str() == Some("api.hubapi.com"),
        Provider::Google => url.host_str() == Some("sheets.googleapis.com"),
        Provider::Salesforce => {
            let Ok(instance) = reqwest::Url::parse(instance) else { return false };
            instance.scheme() == "https"
                && instance
                    .host_str()
                    .is_some_and(|h| h.ends_with(".salesforce.com") || h == "salesforce.com")
                && url.host_str() == instance.host_str()
        }
    }
}

struct StoredTokens {
    access: String,
    refresh: String,
    instance: String,
}

fn read_body(text: &str) -> Outcome<StoredTokens> {
    let value: Value = serde_json::from_str(text).map_err(|_| Error::internal())?;
    Ok(StoredTokens {
        access: value["access"].as_str().unwrap_or("").to_string(),
        refresh: value["refresh"].as_str().unwrap_or("").to_string(),
        instance: value["instance"].as_str().unwrap_or("").to_string(),
    })
}

fn sealed_body(tokens: &StoredTokens) -> Outcome<String> {
    crate::connectors::seal(
        &json!({"access": tokens.access, "refresh": tokens.refresh, "instance": tokens.instance})
            .to_string(),
    )
}

fn open_body(sealed: &str) -> Outcome<StoredTokens> {
    read_body(&crate::connectors::open(sealed)?)
}

struct ConnRow {
    tokens: StoredTokens,
    expires: i64,
    status: String,
    label: String,
    instance: String,
}

fn load_row(conn: &Connection, workspace: i64, provider: Provider) -> Outcome<Option<ConnRow>> {
    let row: Option<(String, i64, String, String, String)> = conn
        .query_row(
            "SELECT body,expires,status,label,instance FROM oauth_connections
             WHERE owner=?1 AND provider=?2",
            params![workspace, provider.id()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((sealed, expires, status, label, instance)) = row else {
        return Ok(None);
    };
    let tokens = open_body(&sealed)?;
    Ok(Some(ConnRow {
        tokens,
        expires,
        status,
        label,
        instance,
    }))
}

fn status_entry(provider: Provider, row: Option<&ConnRow>) -> Value {
    let configured = config(provider).is_some();
    let mut entry = json!({
        "id": provider.id(),
        "name": provider.name(),
        "configured": configured,
        "status": row.map(|r| r.status.as_str()).unwrap_or("missing"),
        "label": row.map(|r| r.label.clone()).unwrap_or_default(),
    });
    if !configured {
        entry["message"] = json!(format!("Ask your admin to set up {}.", provider.name()));
    }
    entry
}

pub fn status(conn: &Connection, workspace: i64) -> Outcome<Value> {
    let mut out = serde_json::Map::new();
    for provider in PROVIDERS {
        let row = load_row(conn, workspace, provider)?;
        out.insert(provider.id().to_string(), status_entry(provider, row.as_ref()));
    }
    Ok(Value::Object(out))
}

async fn status_route(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let workspace = owner(conn, &h)?;
        Ok(Json(json!({"providers": status(conn, workspace)?})))
    })
    .await
}

/// A live probe of a connected provider: proves the token works end to end,
/// refreshes when the provider refuses it, and marks the connection expired
/// (with one notice) when it cannot be saved.
async fn probe(db: &Database, workspace: i64, provider: Provider) {
    match provider {
        Provider::Hubspot => {
            if let Ok(token) = fresh_token(db, workspace, provider, false).await {
                let url = format!("https://api.hubapi.com/oauth/v1/access-tokens/{token}");
                let _ = get_json(db, workspace, provider, &url).await;
            }
        }
        Provider::Salesforce => {
            if fresh_token(db, workspace, provider, false).await.is_ok() {
                let instance = db
                    .transact(move |conn, _| load_row(conn, workspace, provider))
                    .await
                    .ok()
                    .flatten()
                    .map(|r| r.instance)
                    .unwrap_or_default();
                if !instance.is_empty() {
                    let url = format!("{instance}/services/data/v60.0/limits");
                    let _ = get_json(db, workspace, provider, &url).await;
                }
            }
        }
        // Google Sheets has no cheap read with this scope: validating the
        // refresh token is the honest health check.
        Provider::Google => {
            let _ = fresh_token(db, workspace, provider, true).await;
        }
    }
}

async fn check_route(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let workspace = db.transact(move |conn, _| owner(conn, &h)).await?;
    for provider in PROVIDERS {
        if config(provider).is_none() {
            continue;
        }
        let connected = db
            .transact(move |conn, _| {
                Ok(load_row(conn, workspace, provider)?
                    .is_some_and(|r| r.status == "connected"))
            })
            .await?;
        if connected {
            probe(&db, workspace, provider).await;
        }
    }
    db.transact(move |conn, _| {
        Ok(Json(json!({"providers": status(conn, workspace)?, "health": health(conn, workspace)?})))
    })
    .await
}

// Sheets is a builder source. CRM credentials belong to the workspace owner.
fn connection_owner(conn: &Connection, headers: &HeaderMap, provider: Provider) -> Outcome<i64> {
    let access = crate::members::access(conn, headers)?;
    if !matches!(provider, Provider::Google) {
        crate::members::require_owner(&access)?;
    }
    Ok(access.workspace)
}

async fn start(
    State(db): State<Database>,
    h: HeaderMap,
    Path(raw): Path<String>,
) -> Outcome<Json<Value>> {
    let provider = Provider::parse(&raw).ok_or_else(|| Error::bad("Choose HubSpot, Salesforce or Google Sheets."))?;
    let cfg = config(provider)
        .ok_or_else(|| Error::bad_text(format!("Ask your admin to set up {}.", provider.name())))?;
    let session = crate::api::session_digest(&h).ok_or_else(Error::signed_out)?;
    let state = crate::model::token();
    let verifier = pkce_verifier();
    let challenge = pkce_challenge(&verifier);
    let redirect = redirect_uri(provider.id(), &h);
    let url = authorize_url(provider, &cfg, &redirect, &state, &challenge)?;
    let sealed_verifier = crate::connectors::seal(&verifier)?;
    let hash = state_hash(&state);
    let provider_id = provider.id();
    let redirect_store = redirect.clone();
    let headers = h.clone();
    db.transact(move |conn, now| {
        let workspace = connection_owner(conn, &headers, provider)?;
        conn.execute("DELETE FROM oauth_states WHERE expires<=?1", [now])?;
        conn.execute(
            "INSERT INTO oauth_states(state_hash,provider,owner,session,verifier,redirect_uri,expires)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![hash, provider_id, workspace, session, sealed_verifier, redirect_store, now + STATE_MS],
        )?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"url": url})))
}

pub(crate) struct StateRow {
    pub(crate) owner: i64,
    pub(crate) verifier: String,
    pub(crate) redirect_uri: String,
}

enum Consumed {
    Valid(StateRow),
    Expired,
    Refused,
}

/// A plain page that sends the person back to the Connections page. Tokens
/// never appear in the URL or the page.
pub(crate) fn back(provider: &str, result: &str) -> Response {
    let page = if matches!(provider, "mobbin" | "mcp") { "settings/data" } else { "data" };
    let url = format!("/?oauth={provider}&result={result}#{page}");
    let page = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url={url}\"><title>Untl</title><a href=\"{url}\">Back to Untl</a>"
    );
    (
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        page,
    )
        .into_response()
}

#[derive(Default, serde::Deserialize)]
pub(crate) struct CallbackQuery {
    #[serde(default)]
    pub(crate) code: Option<String>,
    #[serde(default)]
    pub(crate) state: Option<String>,
    #[serde(default)]
    pub(crate) error: Option<String>,
}

async fn callback(
    State(db): State<Database>,
    h: HeaderMap,
    Path(raw): Path<String>,
    Query(q): Query<CallbackQuery>,
) -> Response {
    let Some(provider) = Provider::parse(&raw) else {
        return back("unknown", "error");
    };
    if config(provider).is_none() {
        return back(provider.id(), "unconfigured");
    }
    let result = callback_inner(&db, &h, provider, q).await;
    back(provider.id(), result)
}

pub(crate) async fn consume(
    db: &Database, hash: String, provider_id: &'static str, session: Vec<u8>, workspace: i64,
) -> Result<StateRow, &'static str> {
    let current_session = session;
    let consumed = db
        .transact(move |conn, now| {
            let row: Option<(String, i64, Vec<u8>, String, String, i64)> = conn
                .query_row(
                    "SELECT provider,owner,session,verifier,redirect_uri,expires FROM oauth_states
                     WHERE state_hash=?1",
                    [&hash],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .optional()?;
            // Burn the state whatever the answer: it is single use.
            conn.execute("DELETE FROM oauth_states WHERE state_hash=?1", [&hash])?;
            let Some((stored_provider, stored_owner, stored_session, sealed_verifier, redirect, expires)) = row else {
                return Ok(Consumed::Refused);
            };
            if expires <= now {
                return Ok(Consumed::Expired);
            }
            if stored_provider != provider_id
                || stored_owner != workspace
                || stored_session.len() != current_session.len()
                || !bool::from(stored_session.ct_eq(&current_session))
            {
                return Ok(Consumed::Refused);
            }
            let verifier = match crate::connectors::open(&sealed_verifier) {
                Ok(v) if !v.is_empty() => v,
                _ => return Ok(Consumed::Refused),
            };
            Ok(Consumed::Valid(StateRow {
                owner: stored_owner,
                verifier,
                redirect_uri: redirect,
            }))
        })
        .await;
    match consumed {
        Ok(Consumed::Valid(row)) => Ok(row),
        Ok(Consumed::Expired) => Err("expired"),
        Ok(Consumed::Refused) | Err(_) => Err("refused"),
    }
}

async fn callback_inner(
    db: &Database,
    h: &HeaderMap,
    provider: Provider,
    q: CallbackQuery,
) -> &'static str {
    let Some(session) = crate::api::session_digest(h) else {
        return "signin";
    };
    let Some(state) = q.state.filter(|s| !s.is_empty()) else {
        return "refused";
    };
    let hash = state_hash(&state);
    let provider_id = provider.id();
    let headers = h.clone();
    let workspace = match db.transact(move |conn, _| connection_owner(conn, &headers, provider)).await {
        Ok(workspace) => workspace,
        Err(_) => return "signin",
    };
    let row = match consume(db, hash, provider_id, session, workspace).await {
        Ok(row) => row,
        Err(result) => return result,
    };
    if q.error.is_some() {
        return "refused";
    }
    let Some(code) = q.code.filter(|c| !c.is_empty()) else {
        return "refused";
    };
    let Some(cfg) = config(provider) else {
        return "unconfigured";
    };
    let reply = match exchange_code(provider, &cfg, &code, &row.redirect_uri, &row.verifier).await {
        Ok(reply) => reply,
        Err(()) => return "refused",
    };
    let label = account_label(provider, &reply).await;
    let tokens = StoredTokens {
        access: reply.access,
        refresh: reply.refresh,
        instance: reply.instance.clone(),
    };
    let sealed = match sealed_body(&tokens) {
        Ok(sealed) => sealed,
        Err(_) => return "error",
    };
    let expires = crate::model::now() + reply.expires_in * 1000;
    let scope = cfg.scope;
    let label_store = label;
    let instance_store = reply.instance;
    let headers = h.clone();
    let stored = db
        .transact(move |conn, now| {
            // The exchange ran outside the transaction. Recheck on commit.
            if connection_owner(conn, &headers, provider)? != row.owner {
                return Err(Error::missing());
            }
            conn.execute(
                "INSERT INTO oauth_connections(owner,provider,body,expires,status,label,scope,instance,notified,at)
                 VALUES(?1,?2,?3,?4,'connected',?5,?6,?7,0,?8)
                 ON CONFLICT(owner,provider) DO UPDATE SET body=excluded.body, expires=excluded.expires,
                   status='connected', label=excluded.label, scope=excluded.scope, instance=excluded.instance,
                   notified=0, at=excluded.at",
                params![row.owner, provider_id, sealed, expires, label_store, scope, instance_store, now],
            )?;
            Ok(())
        })
        .await;
    match stored {
        Ok(()) => "connected",
        Err(_) => "error",
    }
}

async fn disconnect(
    State(db): State<Database>,
    h: HeaderMap,
    Path(raw): Path<String>,
) -> Outcome<Json<Value>> {
    let provider = Provider::parse(&raw).ok_or_else(|| Error::bad("Choose HubSpot, Salesforce or Google Sheets."))?;
    let provider_id = provider.id();
    let tokens = db
        .transact(move |conn, _| {
            let workspace = connection_owner(conn, &h, provider)?;
            let row = load_row(conn, workspace, provider)?;
            conn.execute(
                "DELETE FROM oauth_connections WHERE owner=?1 AND provider=?2",
                params![workspace, provider_id],
            )?;
            Ok(row.map(|r| r.tokens))
        })
        .await?;
    if let Some(tokens) = tokens {
        revoke(provider, &tokens.refresh, &tokens.access).await;
    }
    Ok(Json(json!({"ok": true})))
}

/// A current access token for one connected provider. Refreshes shortly
/// before expiry and marks the connection expired (with one notice) when the
/// provider refuses the refresh.
pub async fn fresh_token(
    db: &Database,
    workspace: i64,
    provider: Provider,
    force: bool,
) -> Outcome<String> {
    let row = db
        .transact(move |conn, _| load_row(conn, workspace, provider))
        .await?
        .ok_or_else(|| Error::bad_text(format!("Connect {} in Connections first.", provider.name())))?;
    if row.status != "connected" {
        return Err(Error::bad_text(format!(
            "{} is not connected. Reconnect it in Connections.",
            provider.name()
        )));
    }
    let now = crate::model::now();
    if !force && now + REFRESH_SKEW_MS < row.expires {
        return Ok(row.tokens.access);
    }
    let cfg = config(provider)
        .ok_or_else(|| Error::bad_text(format!("Ask your admin to set up {}.", provider.name())))?;
    let reply = match refresh_tokens(provider, &cfg, &row.tokens.refresh).await {
        Ok(reply) => reply,
        Err(()) => {
            mark_expired(db, workspace, provider, &row.label).await;
            return Err(Error::bad_text(format!(
                "{} connection expired. Reconnect it in Connections.",
                provider.name()
            )));
        }
    };
    store_refreshed(db, workspace, provider, &row.tokens, reply).await
}

/// Mark a connection expired and send one email and one Slack notice when a
/// channel is paired. Rate-limited to one notice per connection per day.
async fn mark_expired(db: &Database, workspace: i64, provider: Provider, label: &str) {
    let provider_id = provider.id();
    let plan = db.transact(move |conn, now| {
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT notified,label FROM oauth_connections WHERE owner=?1 AND provider=?2",
                params![workspace, provider_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((notified, stored_label)) = row else {
            return Ok(None);
        };
        let notify = notified == 0 || now - notified >= NOTIFY_RATE_MS;
        conn.execute(
            "UPDATE oauth_connections SET status='expired' WHERE owner=?1 AND provider=?2",
            params![workspace, provider_id],
        )?;
        if !notify {
            return Ok(None);
        }
        conn.execute(
            "UPDATE oauth_connections SET notified=?1 WHERE owner=?2 AND provider=?3",
            params![now, workspace, provider_id],
        )?;
        let email: String = conn
            .query_row("SELECT email FROM owners WHERE id=?1", [workspace], |r| r.get(0))
            .optional()?
            .unwrap_or_default();
        let slack = crate::pairing::linked(conn, workspace).unwrap_or(false);
        Ok(Some((email, stored_label, slack)))
    })
    .await;
    let Ok(Some((email, stored_label, slack))) = plan else {
        return;
    };
    let label = if stored_label.is_empty() { label } else { stored_label.as_str() };
    let link = reconnect_link();
    let what = if label.is_empty() {
        provider.name().to_string()
    } else {
        format!("{} ({label})", provider.name())
    };
    let subject = format!("Reconnect your {} connection", provider.name());
    let text = format!(
        "Your {what} connection for Untl expired.\n\nReconnect it here: {link}\n"
    );
    if !email.is_empty() {
        send_email(&email, &subject, &text).await;
    }
    if slack {
        send_slack(&format!("Untl: your {what} connection expired. Reconnect: {link}")).await;
    }
}

async fn send_email(to: &str, subject: &str, text: &str) {
    #[cfg(test)]
    {
        if let Some(env) = TEST_ENV.lock().unwrap().as_mut() {
            env.mail
                .push((to.to_string(), subject.to_string(), text.to_string()));
            return;
        }
    }
    if !crate::api::own_server() {
        let _ = crate::cloud::invoke(
            "untl-runtime-v1",
            json!({"op": "notify", "to": to, "subject": subject, "text": text}),
        )
        .await;
        return;
    }
    eprintln!("untl oauth: no mail sender on this server, no email sent");
}

async fn send_slack(text: &str) {
    #[cfg(test)]
    {
        if let Some(env) = TEST_ENV.lock().unwrap().as_mut() {
            env.slack.push(text.to_string());
            return;
        }
    }
    let Some(hook) = std::env::var("UNTL_SLACK_WEBHOOK_URL")
        .ok()
        .map(|u| u.trim().to_string())
        .filter(|u| u.starts_with("https://hooks.slack.com/"))
    else {
        return;
    };
    let Ok(client) = client() else { return };
    let _ = client.post(hook).json(&json!({"text": text})).send().await;
}

/// A GET to a provider API host with the connection's token. A 401 refreshes
/// the token once and retries the call once; a second 401 marks the
/// connection expired.
pub async fn get_json(db: &Database, workspace: i64, provider: Provider, url: &str) -> Outcome<Value> {
    let parsed = reqwest::Url::parse(url).map_err(|_| Error::bad("Use the provider's own API address."))?;
    let instance = db
        .transact(move |conn, _| load_row(conn, workspace, provider))
        .await?
        .map(|r| r.instance)
        .unwrap_or_default();
    if !api_url_allowed(provider, &parsed, &instance) {
        return Err(Error::bad("Use the provider's own API address."));
    }
    let target = endpoint(url);
    let client = client()?;
    let mut token = fresh_token(db, workspace, provider, false).await?;
    let mut attempt = 0;
    loop {
        let response = client
            .get(&target)
            .header(header::ACCEPT, "application/json")
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|_| Error::bad_text(format!("{} did not answer. Try again in a moment.", provider.name())))?;
        let status = response.status().as_u16();
        if status == 401 && attempt == 0 {
            attempt = 1;
            match refresh_on_401(db, workspace, provider).await {
                Ok(next) => {
                    token = next;
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
        if status == 401 {
            mark_expired(db, workspace, provider, "").await;
            return Err(Error::bad_text(format!(
                "{} connection expired. Reconnect it in Connections.",
                provider.name()
            )));
        }
        let (status, value) = read_json(response, MAX_API_BYTES)
            .await
            .map_err(|_| Error::bad_text(format!("{} sent an unexpected answer.", provider.name())))?;
        if !(200..300).contains(&status) {
            return Err(Error::bad_text(format!(
                "{} refused the request. Check the connection and try again.",
                provider.name()
            )));
        }
        return Ok(value);
    }
}

async fn refresh_on_401(db: &Database, workspace: i64, provider: Provider) -> Outcome<String> {
    let row = db
        .transact(move |conn, _| load_row(conn, workspace, provider))
        .await?
        .ok_or_else(|| Error::bad_text(format!("Connect {} in Connections first.", provider.name())))?;
    let cfg = config(provider)
        .ok_or_else(|| Error::bad_text(format!("Ask your admin to set up {}.", provider.name())))?;
    let reply = match refresh_tokens(provider, &cfg, &row.tokens.refresh).await {
        Ok(reply) => reply,
        Err(()) => {
            mark_expired(db, workspace, provider, &row.label).await;
            return Err(Error::bad_text(format!(
                "{} connection expired. Reconnect it in Connections.",
                provider.name()
            )));
        }
    };
    store_refreshed(db, workspace, provider, &row.tokens, reply).await
}

/// Save the refreshed tokens and return the new access token.
async fn store_refreshed(
    db: &Database,
    workspace: i64,
    provider: Provider,
    old: &StoredTokens,
    reply: TokenReply,
) -> Outcome<String> {
    let refresh = if reply.refresh.is_empty() {
        old.refresh.clone()
    } else {
        reply.refresh
    };
    let instance = if reply.instance.is_empty() {
        old.instance.clone()
    } else {
        reply.instance
    };
    let tokens = StoredTokens {
        access: reply.access,
        refresh,
        instance: instance.clone(),
    };
    let sealed = sealed_body(&tokens)?;
    let expires = crate::model::now() + reply.expires_in * 1000;
    let provider_id = provider.id();
    db.transact(move |conn, _| {
        conn.execute(
            "UPDATE oauth_connections SET body=?1, expires=?2, status='connected', instance=?3
             WHERE owner=?4 AND provider=?5",
            params![sealed, expires, instance, workspace, provider_id],
        )?;
        Ok(())
    })
    .await?;
    Ok(tokens.access)
}

/// Health rows for the source health dots: provider id, status and label only.
pub fn health(conn: &Connection, workspace: i64) -> Outcome<Vec<Value>> {
    let mut rows = Vec::new();
    for provider in PROVIDERS {
        let row = load_row(conn, workspace, provider)?;
        rows.push(json!({
            "id": provider.id(),
            "name": provider.name(),
            "status": row.as_ref().map(|r| r.status.as_str()).unwrap_or("missing"),
            "label": row.map(|r| r.label).unwrap_or_default(),
        }));
    }
    Ok(rows)
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::router, db::Database, model::token};
    use axum::{
        Router,
        body::{Body, to_bytes},
        extract::{Path as AxPath, State as AxState},
        http::{Request, StatusCode},
        routing::{delete, get, post},
    };
    use std::{
        collections::HashMap,
        path::PathBuf,
        sync::{Arc, Mutex},
    };
    use tower::ServiceExt;

    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[derive(Default)]
    struct Fake {
        challenge: Option<String>,
        refresh: String,
        access: String,
        refresh_count: usize,
        token_requests: Vec<HashMap<String, String>>,
        revoke_tokens: Vec<String>,
        api_calls: usize,
        data_mode: String,
        data_401_remaining: usize,
        data_tokens: Vec<String>,
        refresh_fail: bool,
    }

    type Shared = Arc<Mutex<Fake>>;

    fn decode_component(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'%' if i + 2 < bytes.len() => {
                    let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("00");
                    out.push(u8::from_str_radix(hex, 16).unwrap_or(b'?'));
                    i += 3;
                }
                b'+' => {
                    out.push(b' ');
                    i += 1;
                }
                b => {
                    out.push(b);
                    i += 1;
                }
            }
        }
        String::from_utf8_lossy(&out).to_string()
    }

    fn parse_form(body: &str) -> HashMap<String, String> {
        body.split('&')
            .filter_map(|p| p.split_once('='))
            .map(|(k, v)| (decode_component(k), decode_component(v)))
            .collect()
    }

    async fn fake_oauth() -> (String, Shared) {
        let shared: Shared = Arc::new(Mutex::new(Fake::default()));
        let app = Router::new()
            .route(
                "/oauth/v1/token",
                post(|AxState(st): AxState<Shared>, body: String| async move {
                    let form = parse_form(&body);
                    let mut f = st.lock().unwrap();
                    f.token_requests.push(form.clone());
                    match form.get("grant_type").map(String::as_str) {
                        Some("authorization_code") => {
                            if form.get("code").map(String::as_str) != Some("good-code") {
                                return (StatusCode::BAD_REQUEST, Json(json!({"error":"invalid_grant"})));
                            }
                            let Some(verifier) = form.get("code_verifier").filter(|v| !v.is_empty()) else {
                                return (StatusCode::BAD_REQUEST, Json(json!({"error":"invalid_request"})));
                            };
                            let challenge = crate::github::b64url(&Sha256::digest(verifier.as_bytes()));
                            if f.challenge.as_deref() != Some(challenge.as_str()) {
                                return (StatusCode::BAD_REQUEST, Json(json!({"error":"invalid_grant"})));
                            }
                            f.access = "secret-access-token".into();
                            f.refresh = "secret-refresh-token".into();
                            (StatusCode::OK, Json(json!({
                                "access_token": "secret-access-token",
                                "refresh_token": "secret-refresh-token",
                                "expires_in": 3600,
                                "token_type": "bearer"
                            })))
                        }
                        Some("refresh_token") => {
                            f.refresh_count += 1;
                            let n = f.refresh_count;
                            if f.refresh_fail || form.get("refresh_token").map(String::as_str) != Some(f.refresh.as_str()) {
                                return (StatusCode::BAD_REQUEST, Json(json!({"error":"invalid_grant"})));
                            }
                            f.access = format!("secret-access-{n}");
                            f.refresh = format!("secret-refresh-{n}");
                            let access = f.access.clone();
                            let refresh = f.refresh.clone();
                            (StatusCode::OK, Json(json!({
                                "access_token": access,
                                "refresh_token": refresh,
                                "expires_in": 3600
                            })))
                        }
                        _ => (StatusCode::BAD_REQUEST, Json(json!({"error":"unsupported_grant_type"}))),
                    }
                }),
            )
            .route(
                "/oauth/v1/access-tokens/{token}",
                get(|| async { Json(json!({"hub_domain": "acme.test"})) }),
            )
            .route(
                "/oauth/v1/refresh-tokens/{token}",
                delete(|AxState(st): AxState<Shared>, AxPath(token): AxPath<String>| async move {
                    st.lock().unwrap().revoke_tokens.push(token);
                    StatusCode::NO_CONTENT
                }),
            )
            .route(
                "/api/data",
                get(|AxState(st): AxState<Shared>, headers: HeaderMap| async move {
                    let mut f = st.lock().unwrap();
                    f.api_calls += 1;
                    let given = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.strip_prefix("Bearer "))
                        .unwrap_or("")
                        .to_string();
                    f.data_tokens.push(given.clone());
                    if f.data_mode == "always_401" || (f.data_mode == "401_once" && f.data_401_remaining > 0) {
                        if f.data_mode == "401_once" {
                            f.data_401_remaining -= 1;
                        }
                        return (StatusCode::UNAUTHORIZED, Json(json!({"error":"invalid_token"})));
                    }
                    if given != f.access {
                        return (StatusCode::UNAUTHORIZED, Json(json!({"error":"invalid_token"})));
                    }
                    (StatusCode::OK, Json(json!({"rows":[{"id":1}]})))
                }),
            )
            .with_state(shared.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (url, shared)
    }

    struct Fixture {
        path: PathBuf,
        db: Database,
        app: Router,
    }

    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from("target")
                .join(format!("oauth-test-{}", token()))
                .join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self {
                app: router(db.clone(), path.with_extension("dist")),
                path,
                db,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
            clear_test_env();
        }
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
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .map(|h| h.to_str().unwrap().to_owned())
            .unwrap_or_default();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let mut out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if !cookie.is_empty() {
            out["_cookie"] = json!(cookie.split(';').next().unwrap());
        }
        (code, out)
    }

    async fn page(app: &Router, cookie: &str, path: &str) -> (u16, String) {
        let req = Request::get(path)
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::COOKIE, cookie);
        let response = app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (code, String::from_utf8_lossy(&bytes).to_string())
    }

    async fn signup(app: &Router, name: &str) -> String {
        let (code, out) = call(
            app,
            "",
            "/api/signup",
            json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        out["_cookie"].as_str().unwrap().to_string()
    }

    async fn workspace_id(app: &Router, cookie: &str) -> i64 {
        let (code, out) = call(app, cookie, "/api/workspaces", Value::Null).await;
        assert_eq!(code, 200, "{out}");
        out["workspaces"][0]["id"].as_i64().unwrap()
    }

    async fn start_flow(app: &Router, cookie: &str, provider: &str) -> (String, String) {
        let (code, out) = call(app, cookie, &format!("/api/oauth/{provider}/start"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        let url = out["url"].as_str().unwrap().to_string();
        let parsed = reqwest::Url::parse(&url).unwrap();
        let q: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(q.get("code_challenge_method").map(String::as_str), Some("S256"));
        assert_eq!(q.get("response_type").map(String::as_str), Some("code"));
        assert!(q.get("code_challenge").is_some_and(|v| !v.is_empty()));
        (q["state"].clone(), q["code_challenge"].clone())
    }

    async fn connect(f: &Fixture, cookie: &str, fake: &Shared) -> String {
        let (state, challenge) = start_flow(&f.app, cookie, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (code, body) = page(&f.app, cookie, &cb).await;
        assert_eq!(code, 200, "{body}");
        assert!(body.contains("result=connected"), "{body}");
        state
    }

    #[tokio::test]
    async fn state_must_match_session_be_single_use_and_unexpired() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;
        let other = signup(&f.app, "other").await;

        // A wrong state is refused.
        let (_, body) = page(&f.app, &owner, "/api/oauth/hubspot/callback?code=good-code&state=wrong").await;
        assert!(body.contains("result=refused"), "{body}");

        // A state started in one session is refused in another session.
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (_, body) = page(&f.app, &other, &cb).await;
        assert!(body.contains("result=refused"), "{body}");
        // The same state is now burned: the session that started it cannot use it either.
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=refused"), "{body}");

        // A valid state works once, then a replay is refused.
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=connected"), "{body}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=refused"), "{body}");

        // An expired state is refused and burned.
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let hash = state_hash(&state);
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE oauth_states SET expires=1 WHERE state_hash=?1", [&hash])?;
            Ok(())
        })
        .await
        .unwrap();
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=expired"), "{body}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=refused"), "{body}");
    }

    #[tokio::test]
    async fn pkce_verifier_is_required_for_the_token_exchange() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;

        // A stored verifier that was tampered with never reaches the token call.
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let hash = state_hash(&state);
        let sealed_empty = crate::connectors::seal("").unwrap();
        f.db.transact(move |conn, _| {
            conn.execute(
                "UPDATE oauth_states SET verifier=?1 WHERE state_hash=?2",
                rusqlite::params![sealed_empty, hash],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=refused"), "{body}");
        assert!(fake.lock().unwrap().token_requests.is_empty());

        // A verifier that does not match the challenge is refused by the provider.
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let hash = state_hash(&state);
        let sealed_wrong = crate::connectors::seal("wrong-verifier").unwrap();
        f.db.transact(move |conn, _| {
            conn.execute(
                "UPDATE oauth_states SET verifier=?1 WHERE state_hash=?2",
                rusqlite::params![sealed_wrong, hash],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (_, body) = page(&f.app, &owner, &cb).await;
        assert!(body.contains("result=refused"), "{body}");
        let requests = fake.lock().unwrap().token_requests.clone();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].get("code_verifier").map(String::as_str), Some("wrong-verifier"));
        assert_eq!(requests[0].get("grant_type").map(String::as_str), Some("authorization_code"));

        // The real flow sends a matching verifier and connects.
        connect(&f, &owner, &fake).await;
        let requests = fake.lock().unwrap().token_requests.clone();
        let last = requests.last().unwrap();
        assert!(last.get("code_verifier").is_some_and(|v| !v.is_empty()));
    }

    #[tokio::test]
    async fn tokens_are_encrypted_and_never_returned_to_the_page() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;
        let (state, challenge) = start_flow(&f.app, &owner, "hubspot").await;
        fake.lock().unwrap().challenge = Some(challenge);
        let cb = format!("/api/oauth/hubspot/callback?code=good-code&state={state}");
        let (code, body) = page(&f.app, &owner, &cb).await;
        assert_eq!(code, 200);
        assert!(body.contains("result=connected"), "{body}");
        assert!(!body.contains("secret-access-token"), "{body}");
        assert!(!body.contains("secret-refresh-token"), "{body}");

        let (code, out) = call(&f.app, &owner, "/api/oauth/status", Value::Null).await;
        assert_eq!(code, 200, "{out}");
        let text = out.to_string();
        assert_eq!(out["providers"]["hubspot"]["status"], "connected");
        assert_eq!(out["providers"]["hubspot"]["label"], "acme.test");
        assert!(!text.contains("secret-access-token"), "{text}");
        assert!(!text.contains("secret-refresh-token"), "{text}");

        let workspace = workspace_id(&f.app, &owner).await;
        let (_, start) = call(&f.app, &owner, "/api/oauth/hubspot/start", json!({})).await;
        let start_text = start.to_string();
        assert!(!start_text.contains("secret-access-token"), "{start_text}");
        assert!(!start_text.contains("secret-refresh-token"), "{start_text}");

        // At rest the tokens are sealed, not plaintext.
        let stored: String = f
            .db
            .transact(move |conn, _| {
                Ok(conn
                    .query_row(
                        "SELECT body FROM oauth_connections WHERE owner=?1 AND provider='hubspot'",
                        [workspace],
                        |r| r.get::<_, String>(0),
                    )
                    .unwrap())
            })
            .await
            .unwrap();
        assert!(stored.starts_with("v1:"), "{stored}");
        assert!(!stored.contains("secret-access-token"));
        assert!(!stored.contains("secret-refresh-token"));
    }

    #[tokio::test]
    async fn refresh_happens_before_expiry_and_once_on_401() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;
        let workspace = workspace_id(&f.app, &owner).await;
        connect(&f, &owner, &fake).await;

        // Refresh before expiry when the token is within the skew window.
        f.db.transact(move |conn, _| {
            conn.execute(
                "UPDATE oauth_connections SET expires=1 WHERE owner=?1 AND provider='hubspot'",
                [workspace],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let token = fresh_token(&f.db, workspace, Provider::Hubspot, false).await.unwrap();
        assert_eq!(token, "secret-access-1");
        assert_eq!(fake.lock().unwrap().refresh_count, 1);

        // A 401 refreshes once and retries the call once.
        {
            let mut state = fake.lock().unwrap();
            state.data_mode = "401_once".into();
            state.data_401_remaining = 1;
            state.api_calls = 0;
            state.data_tokens.clear();
        }
        let url = format!("{base}/api/data");
        let value = get_json(&f.db, workspace, Provider::Hubspot, &url).await.unwrap();
        assert_eq!(value["rows"][0]["id"], 1);
        {
            let state = fake.lock().unwrap();
            assert_eq!(state.api_calls, 2, "one retry only");
            assert_eq!(state.refresh_count, 2);
            assert_eq!(state.data_tokens, vec!["secret-access-1", "secret-access-2"]);
        }

        // A second 401 marks the connection expired and notifies once.
        clear_test_captures();
        f.db.transact(move |conn, now| {
            let code = crate::pairing::issue(conn, workspace, json!([]), now)?;
            crate::pairing::link(conn, "T1", "U1", code["code"].as_str().unwrap_or(""), now)?;
            Ok(())
        })
        .await
        .unwrap();
        {
            let mut state = fake.lock().unwrap();
            state.data_mode = "always_401".into();
            state.api_calls = 0;
            state.refresh_count = 0;
        }
        assert!(get_json(&f.db, workspace, Provider::Hubspot, &url).await.is_err());
        {
            let state = fake.lock().unwrap();
            assert_eq!(state.api_calls, 2, "one retry only");
            assert_eq!(state.refresh_count, 1);
        }
        let (_, out) = call(&f.app, &owner, "/api/oauth/status", Value::Null).await;
        assert_eq!(out["providers"]["hubspot"]["status"], "expired");
        let mail = test_mail();
        assert_eq!(mail.len(), 1, "{mail:?}");
        assert_eq!(mail[0].0, "owner@example.test");
        assert!(mail[0].2.contains("/#data"), "{mail:?}");
        let slack = test_slack();
        assert_eq!(slack.len(), 1, "{slack:?}");
        assert!(slack[0].contains("/#data"), "{slack:?}");
        // A later failure does not send a second notice.
        mark_expired(&f.db, workspace, Provider::Hubspot, "").await;
        assert_eq!(test_mail().len(), 1);
        assert_eq!(test_slack().len(), 1);
        // An expired connection refuses use until it is reconnected.
        assert!(fresh_token(&f.db, workspace, Provider::Hubspot, false).await.is_err());
        assert_eq!(test_mail().len(), 1);
    }

    #[tokio::test]
    async fn disconnect_revokes_the_token_and_removes_the_connection() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;
        let workspace = workspace_id(&f.app, &owner).await;
        connect(&f, &owner, &fake).await;
        let (code, out) = call(&f.app, &owner, "/api/oauth/hubspot/disconnect", json!({})).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["ok"], true);
        assert_eq!(fake.lock().unwrap().revoke_tokens, vec!["secret-refresh-token"]);
        let (_, out) = call(&f.app, &owner, "/api/oauth/status", Value::Null).await;
        assert_eq!(out["providers"]["hubspot"]["status"], "missing");
        let rows: i64 = f
            .db
            .transact(move |conn, _| {
                Ok(conn
                    .query_row(
                        "SELECT COUNT(*) FROM oauth_connections WHERE owner=?1 AND provider='hubspot'",
                        [workspace],
                        |r| r.get(0),
                    )
                    .unwrap())
            })
            .await
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[tokio::test]
    async fn a_viewer_cannot_connect_and_an_unconfigured_provider_asks_for_admin_setup() {
        let _lock = LOCK.lock().await;
        let f = Fixture::new();
        let (base, _fake) = fake_oauth().await;
        set_test_env(&base, Provider::Hubspot, "client-id", "client-secret");
        let owner = signup(&f.app, "owner").await;
        let (code, out) = call(
            &f.app,
            &owner,
            "/api/members/invite",
            json!({"email":"viewer@example.test","role":"viewer"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let invite = out["token"].as_str().unwrap().to_owned();
        let viewer = signup(&f.app, "viewer").await;
        let (code, out) = call(&f.app, &viewer, &format!("/api/invites/{invite}/accept"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        let (code, out) = call(&f.app, &viewer, "/api/oauth/hubspot/start", json!({})).await;
        assert_eq!(code, 403, "{out}");
        assert_eq!(out["code"], "ROLE_FORBIDDEN");
        let (code, out) = call(&f.app, &viewer, "/api/oauth/status", Value::Null).await;
        assert_eq!(code, 200, "{out}");
        let (code, out) = call(&f.app, &viewer, "/api/oauth/hubspot/disconnect", json!({})).await;
        assert_eq!(code, 403, "{out}");
        // Exercise the handler without the router's role policy.
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, viewer.parse().unwrap());
        headers.insert(header::HOST, "test.ts.net".parse().unwrap());
        let result = start(State(f.db.clone()), headers, Path("hubspot".into())).await;
        assert_eq!(result.unwrap_err().message(), "Your role in this workspace cannot do this. Ask a workspace owner.");

        // A provider without env config is shown as not set up, never a broken button.
        set_test_base(&base);
        let (code, out) = call(&f.app, &owner, "/api/oauth/status", Value::Null).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["providers"]["salesforce"]["configured"], false);
        assert_eq!(out["providers"]["salesforce"]["message"], "Ask your admin to set up Salesforce.");
        let (code, out) = call(&f.app, &owner, "/api/oauth/salesforce/start", json!({})).await;
        assert_eq!(code, 400, "{out}");
        assert_eq!(out["error"], "Ask your admin to set up Salesforce.");
    }
}
