//! CRM connections for the sales engineering deal loop: HubSpot (private app
//! token) and Salesforce (access token, or a connected app's username and
//! password or client credentials, always against the org's own My Domain).
//!
//! What it does: a deal picker and the contacts on a deal for the Access
//! sheet, an end condition that closes a POC app when its deal is Closed Won
//! or Closed Lost, and "push result to CRM", which writes a note with the
//! usage summary to the deal and keeps the result in Untl.
//!
//! Rules: only a workspace owner connects a CRM; tokens are sealed like every
//! other connection secret (`connectors::seal`) and never leave this server;
//! calls go to fixed hosts only (api.hubapi.com, *.my.salesforce.com), over
//! HTTPS, with no redirects, a timeout and a size cap.
use crate::{
    api::{Error, Outcome},
    connectors::{self, CError},
    db::Database,
    members::{self, Role},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

const HUBSPOT: &str = "https://api.hubapi.com";
const SALESFORCE_SUFFIX: &str = ".my.salesforce.com";
const SALESFORCE_API: &str = "/services/data/v62.0";
const KIND_HUBSPOT: &str = "crm_hubspot";
const KIND_SALESFORCE: &str = "crm_salesforce";
const TIMEOUT_SECS: u64 = 10;
const MAX_BYTES: usize = 1_000_000;
const MAX_SECRET: usize = 2000;
const MAX_QUERY: usize = 80;
const MAX_NOTE: usize = 2000;
const DEALS_SHOWN: usize = 20;
/// How often the private server checks deal stages, and how old a check may
/// be before a page view checks again.
const SWEEP_SECS: u64 = 300;
const FRESH_MS: i64 = 60_000;

// ---------- tables ----------

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS crm_app_deals(
            app TEXT PRIMARY KEY, owner INTEGER NOT NULL, deal TEXT NOT NULL,
            name TEXT NOT NULL, stage TEXT NOT NULL, checked INTEGER NOT NULL,
            outcome TEXT, ended INTEGER);
        CREATE INDEX IF NOT EXISTS crm_app_deals_open ON crm_app_deals(checked) WHERE ended IS NULL;
        CREATE TABLE IF NOT EXISTS crm_results(
            id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL, app TEXT NOT NULL,
            title TEXT NOT NULL, deal TEXT NOT NULL, name TEXT NOT NULL, stage TEXT NOT NULL,
            outcome TEXT NOT NULL, usage TEXT NOT NULL, pushed TEXT, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS crm_results_by_owner ON crm_results(owner, at);
        CREATE TABLE IF NOT EXISTS app_ends(
            app TEXT PRIMARY KEY, owner INTEGER NOT NULL, kind TEXT NOT NULL,
            label TEXT NOT NULL DEFAULT '', deal TEXT, updated INTEGER NOT NULL);",
    )?;
    Ok(())
}

// ---------- providers and ids ----------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Provider {
    HubSpot,
    Salesforce,
}

impl Provider {
    fn kind(self) -> &'static str {
        match self {
            Provider::HubSpot => KIND_HUBSPOT,
            Provider::Salesforce => KIND_SALESFORCE,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Provider::HubSpot => "hubspot",
            Provider::Salesforce => "salesforce",
        }
    }
    fn title(self) -> &'static str {
        match self {
            Provider::HubSpot => "HubSpot",
            Provider::Salesforce => "Salesforce",
        }
    }
}

/// A deal id as Untl writes it: `hubspot:<digits>` or `salesforce:<opportunity id>`.
/// Parsing is strict, so an id can go into a URL path or a SOQL literal as is.
#[derive(Clone, Debug, PartialEq)]
pub struct DealId {
    pub provider: Provider,
    pub remote: String,
}

impl DealId {
    pub fn parse(text: &str) -> Option<DealId> {
        let (provider, remote) = text.split_once(':')?;
        match provider {
            "hubspot" if (1..=20).contains(&remote.len()) && remote.bytes().all(|b| b.is_ascii_digit()) => {
                Some(DealId { provider: Provider::HubSpot, remote: remote.into() })
            }
            "salesforce"
                if matches!(remote.len(), 15 | 18)
                    && remote.starts_with("006")
                    && remote.bytes().all(|b| b.is_ascii_alphanumeric()) =>
            {
                Some(DealId { provider: Provider::Salesforce, remote: remote.into() })
            }
            _ => None,
        }
    }
    pub fn text(&self) -> String {
        format!("{}:{}", self.provider.name(), self.remote)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Deal {
    pub id: DealId,
    pub name: String,
    pub stage: String,
    pub closed: bool,
    pub won: bool,
    pub amount: Option<f64>,
}

impl Deal {
    pub fn outcome(&self) -> Option<&'static str> {
        match (self.closed, self.won) {
            (true, true) => Some("won"),
            (true, false) => Some("lost"),
            _ => None,
        }
    }
    fn json(&self) -> Value {
        json!({
            "id": self.id.text(),
            "provider": self.id.provider.name(),
            "name": self.name,
            "stage": self.stage,
            "closed": self.closed,
            "won": self.won,
            "amount": self.amount,
        })
    }
}

// ---------- configurations (sealed) ----------

#[derive(Clone, Debug, PartialEq)]
struct HubSpotConfig {
    token: String,
}

#[derive(Clone, Debug, PartialEq)]
enum SalesforceLogin {
    Password { client_id: String, client_secret: String, username: String, password: String },
    Client { client_id: String, client_secret: String },
}

#[derive(Clone, Debug, PartialEq)]
struct SalesforceConfig {
    instance: String,
    token: String,
    login: Option<SalesforceLogin>,
}

#[derive(Clone, Debug)]
enum Config {
    HubSpot(HubSpotConfig),
    Salesforce(SalesforceConfig),
}

fn secret(value: Option<&Value>, max: usize) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| (8..=max).contains(&s.len()) && !s.chars().any(|c| c.is_control() || c.is_whitespace()))
        .map(str::to_owned)
}

fn plain(value: Option<&Value>, max: usize) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
        .map(str::to_owned)
}

/// The org's own My Domain address, `https://<name>.my.salesforce.com`, and
/// nothing else: no other host, port, user, path, query or plain http.
pub fn valid_instance(raw: &str) -> Outcome<String> {
    let refuse = || Error::bad("Enter your Salesforce My Domain address, such as https://yourcompany.my.salesforce.com.");
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| refuse())?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err(refuse());
    }
    let host = url.host_str().ok_or_else(refuse)?.to_ascii_lowercase();
    let name = host.strip_suffix(SALESFORCE_SUFFIX).ok_or_else(refuse)?;
    let label_ok = |l: &str| {
        !l.is_empty()
            && l.len() <= 63
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    // My Domain names can carry a sandbox part: name--sandbox.sandbox.my.salesforce.com.
    if name.is_empty() || !name.split('.').all(label_ok) || name.split('.').count() > 3 {
        return Err(refuse());
    }
    Ok(format!("https://{host}"))
}

fn parse_hubspot(value: &Value) -> Outcome<HubSpotConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the HubSpot private app token as token."))?;
    if obj.keys().any(|k| k != "token") {
        return Err(Error::bad("A HubSpot connection takes a token only."));
    }
    let token = secret(obj.get("token"), MAX_SECRET)
        .ok_or_else(|| Error::bad("Paste the access token of a HubSpot private app."))?;
    Ok(HubSpotConfig { token })
}

fn parse_salesforce(value: &Value) -> Outcome<SalesforceConfig> {
    let obj = value.as_object().ok_or_else(|| Error::bad("Send the Salesforce connection fields."))?;
    const KEYS: [&str; 6] = ["instanceUrl", "accessToken", "clientId", "clientSecret", "username", "password"];
    if obj.keys().any(|k| !KEYS.contains(&k.as_str())) {
        return Err(Error::bad("A Salesforce connection takes instanceUrl, and accessToken or clientId and clientSecret (with username and password)."));
    }
    let instance = valid_instance(obj.get("instanceUrl").and_then(Value::as_str).unwrap_or(""))?;
    let token = secret(obj.get("accessToken"), MAX_SECRET);
    let client_id = secret(obj.get("clientId"), 300);
    let client_secret = secret(obj.get("clientSecret"), 300);
    let username = plain(obj.get("username"), 120);
    let password = obj.get("password").and_then(Value::as_str).filter(|p| !p.is_empty() && p.len() <= 300).map(str::to_owned);
    let login = match (client_id, client_secret, username, password) {
        (Some(client_id), Some(client_secret), Some(username), Some(password)) => {
            Some(SalesforceLogin::Password { client_id, client_secret, username, password })
        }
        (Some(client_id), Some(client_secret), None, None) => Some(SalesforceLogin::Client { client_id, client_secret }),
        (None, None, None, None) => None,
        _ => return Err(Error::bad("Send clientId and clientSecret together, with both username and password or neither.")),
    };
    if token.is_none() && login.is_none() {
        return Err(Error::bad("Paste an access token, or the connected app's client id and secret."));
    }
    Ok(SalesforceConfig { instance, token: token.unwrap_or_default(), login })
}

fn body_of(config: &Config) -> Value {
    match config {
        Config::HubSpot(c) => json!({"token": c.token}),
        Config::Salesforce(c) => {
            let mut v = json!({"instanceUrl": c.instance, "accessToken": c.token});
            match &c.login {
                Some(SalesforceLogin::Password { client_id, client_secret, username, password }) => {
                    v["clientId"] = json!(client_id);
                    v["clientSecret"] = json!(client_secret);
                    v["username"] = json!(username);
                    v["password"] = json!(password);
                }
                Some(SalesforceLogin::Client { client_id, client_secret }) => {
                    v["clientId"] = json!(client_id);
                    v["clientSecret"] = json!(client_secret);
                }
                None => {}
            }
            v
        }
    }
}

/// What Studio may show about a connection: never a token, id or password.
fn meta_of(config: &Config) -> Value {
    match config {
        Config::HubSpot(_) => json!({"label": "HubSpot", "auth": "private app token"}),
        Config::Salesforce(c) => json!({
            "label": c.instance.trim_start_matches("https://"),
            "auth": match c.login {
                Some(SalesforceLogin::Password { .. }) => "username and password",
                Some(SalesforceLogin::Client { .. }) => "client credentials",
                None => "access token",
            },
        }),
    }
}

/// Every secret string this workspace's CRM connections hold, so an export
/// can prove none of them is in it.
pub fn secrets(conn: &Connection, owner: i64) -> Vec<String> {
    let mut out = Vec::new();
    for kind in [KIND_HUBSPOT, KIND_SALESFORCE] {
        if let Ok(Some(body)) = connectors::load(conn, owner, kind)
            && let Some(map) = body.as_object()
        {
            for (key, value) in map {
                if key != "instanceUrl"
                    && let Some(text) = value.as_str()
                    && text.len() >= 8
                {
                    out.push(text.to_owned());
                }
            }
        }
    }
    out
}

fn load(conn: &Connection, owner: i64, provider: Provider) -> Outcome<Option<Config>> {
    let Some(body) = connectors::load(conn, owner, provider.kind()).ok().flatten() else {
        return Ok(None);
    };
    Ok(match provider {
        Provider::HubSpot => parse_hubspot(&body).ok().map(Config::HubSpot),
        Provider::Salesforce => parse_salesforce(&body).ok().map(Config::Salesforce),
    })
}

// ---------- HTTP ----------

#[cfg(test)]
thread_local! {
    /// Tests point both providers at a fake server on this thread. There is no
    /// such switch outside tests: production hosts are fixed.
    pub static TEST_BASE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn hubspot_base() -> String {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.with(|b| b.borrow().clone()) {
        return base;
    }
    HUBSPOT.to_owned()
}

fn salesforce_base(instance: &str) -> String {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.with(|b| b.borrow().clone()) {
        return base;
    }
    instance.to_owned()
}

fn client() -> Result<reqwest::Client, CError> {
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none());
    #[cfg(not(test))]
    let builder = builder.https_only(true);
    builder.build().map_err(|_| CError::Unreachable)
}

/// Send one request and read a JSON reply of at most MAX_BYTES. A redirect is
/// refused, never followed. `Ok(None)` means the token was refused (401).
async fn send(request: reqwest::RequestBuilder, who: Provider) -> Result<Option<Value>, CError> {
    let mut response = request.send().await.map_err(|_| CError::Unreachable)?;
    let status = response.status();
    if status.is_redirection() {
        return Err(CError::Refused(format!("{} answered with a redirect. Untl does not follow redirects.", who.title())));
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BYTES {
            return Err(CError::Refused(format!("{} sent more data than Untl reads.", who.title())));
        }
    }
    if status == reqwest::StatusCode::FORBIDDEN {
        return Err(CError::Refused(format!("{} refused this request. Check the scopes of the token.", who.title())));
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(CError::Refused(format!("{} could not find this deal.", who.title())));
    }
    if !status.is_success() {
        return Err(CError::Refused(format!("{} answered {}. Try again in a moment.", who.title(), status.as_u16())));
    }
    if bytes.is_empty() {
        return Ok(Some(json!({})));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| CError::Refused(format!("{} sent a reply Untl could not read.", who.title())))
}

fn refused_token(who: Provider) -> CError {
    CError::Refused(format!("{} refused the token. Connect it again in Studio.", who.title()))
}

/// Percent-encoding for a query value or a form field.
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Form encoding for the Salesforce token request.
fn form(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&")
}

/// A live client for one CRM. A Salesforce client may log in again when its
/// access token expired; `changed` then says the sealed config needs saving.
struct Live {
    config: Config,
    changed: bool,
    http: reqwest::Client,
}

impl Live {
    fn new(config: Config) -> Result<Live, CError> {
        Ok(Live { config, changed: false, http: client()? })
    }

    async fn hubspot(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, CError> {
        let Config::HubSpot(c) = &self.config else { return Err(CError::Unreachable) };
        let mut req = self.http.request(method, format!("{}{path}", hubspot_base())).bearer_auth(&c.token);
        if let Some(body) = body {
            req = req.json(&body);
        }
        send(req, Provider::HubSpot).await?.ok_or_else(|| refused_token(Provider::HubSpot))
    }

    async fn salesforce_login(&mut self) -> Result<(), CError> {
        let Config::Salesforce(c) = &mut self.config else { return Err(CError::Unreachable) };
        let body = match &c.login {
            Some(SalesforceLogin::Password { client_id, client_secret, username, password }) => form(&[
                ("grant_type", "password"),
                ("client_id", client_id),
                ("client_secret", client_secret),
                ("username", username),
                ("password", password),
            ]),
            Some(SalesforceLogin::Client { client_id, client_secret }) => form(&[
                ("grant_type", "client_credentials"),
                ("client_id", client_id),
                ("client_secret", client_secret),
            ]),
            None => return Err(refused_token(Provider::Salesforce)),
        };
        let req = self
            .http
            .post(format!("{}/services/oauth2/token", salesforce_base(&c.instance)))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body);
        let reply = send(req, Provider::Salesforce)
            .await
            .map_err(|_| CError::Refused("Salesforce refused the sign-in. Check the connected app and the user.".into()))?
            .ok_or_else(|| CError::Refused("Salesforce refused the sign-in. Check the connected app and the user.".into()))?;
        let token = reply["access_token"].as_str().filter(|t| !t.is_empty() && t.len() <= MAX_SECRET);
        // The reply names an instance; Untl keeps the one the owner entered.
        c.token = token.ok_or_else(|| CError::Refused("Salesforce sent no access token.".into()))?.to_owned();
        self.changed = true;
        Ok(())
    }

    async fn salesforce(&mut self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, CError> {
        let Config::Salesforce(c) = &self.config else { return Err(CError::Unreachable) };
        if c.token.is_empty() {
            self.salesforce_login().await?;
        }
        for attempt in 0..2 {
            let Config::Salesforce(c) = &self.config else { return Err(CError::Unreachable) };
            let url = format!("{}{SALESFORCE_API}{path}", salesforce_base(&c.instance));
            let mut req = self.http.request(method.clone(), url).bearer_auth(&c.token);
            if let Some(body) = &body {
                req = req.json(body);
            }
            match send(req, Provider::Salesforce).await? {
                Some(value) => return Ok(value),
                None if attempt == 0 && c.login.is_some() => self.salesforce_login().await?,
                None => break,
            }
        }
        Err(refused_token(Provider::Salesforce))
    }

    async fn soql(&mut self, query: &str) -> Result<Vec<Value>, CError> {
        let path = format!("/query?q={}", enc(query));
        let reply = self.salesforce(reqwest::Method::GET, &path, None).await?;
        Ok(reply["records"].as_array().cloned().unwrap_or_default())
    }

    async fn check(&mut self) -> Result<(), CError> {
        match &self.config {
            Config::HubSpot(_) => self.hubspot(reqwest::Method::GET, "/crm/v3/objects/deals?limit=1", None).await.map(|_| ()),
            Config::Salesforce(_) => self.soql("SELECT Id FROM Opportunity LIMIT 1").await.map(|_| ()),
        }
    }

    async fn search(&mut self, q: &str) -> Result<Vec<Deal>, CError> {
        match &self.config {
            Config::HubSpot(_) => {
                let mut body = json!({
                    "limit": DEALS_SHOWN,
                    "properties": ["dealname", "dealstage", "amount", "hs_is_closed", "hs_is_closed_won"],
                    "sorts": [{"propertyName": "hs_lastmodifieddate", "direction": "DESCENDING"}],
                });
                if !q.is_empty() {
                    body["query"] = json!(q);
                }
                let reply = self.hubspot(reqwest::Method::POST, "/crm/v3/objects/deals/search", Some(body)).await?;
                Ok(reply["results"].as_array().into_iter().flatten().filter_map(hubspot_deal).collect())
            }
            Config::Salesforce(_) => {
                let filter = if q.is_empty() { String::new() } else { format!(" WHERE Name LIKE '%{q}%'") };
                let rows = self
                    .soql(&format!("SELECT Id, Name, StageName, IsClosed, IsWon, Amount FROM Opportunity{filter} ORDER BY LastModifiedDate DESC LIMIT {DEALS_SHOWN}"))
                    .await?;
                Ok(rows.iter().filter_map(salesforce_deal).collect())
            }
        }
    }

    async fn deal(&mut self, id: &DealId) -> Result<Deal, CError> {
        let found = match &self.config {
            Config::HubSpot(_) => {
                let path = format!("/crm/v3/objects/deals/{}?properties=dealname,dealstage,amount,hs_is_closed,hs_is_closed_won", id.remote);
                hubspot_deal(&self.hubspot(reqwest::Method::GET, &path, None).await?)
            }
            Config::Salesforce(_) => {
                let rows = self
                    .soql(&format!("SELECT Id, Name, StageName, IsClosed, IsWon, Amount FROM Opportunity WHERE Id = '{}' LIMIT 1", id.remote))
                    .await?;
                rows.first().and_then(salesforce_deal)
            }
        };
        found.ok_or_else(|| CError::Refused("The CRM could not find this deal.".into()))
    }

    async fn contacts(&mut self, id: &DealId) -> Result<Vec<Value>, CError> {
        match &self.config {
            Config::HubSpot(_) => {
                let path = format!("/crm/v4/objects/deals/{}/associations/contacts?limit=100", id.remote);
                let links = self.hubspot(reqwest::Method::GET, &path, None).await?;
                let ids: Vec<Value> = links["results"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|r| match &r["toObjectId"] {
                        Value::Number(n) => Some(n.to_string()),
                        Value::String(s) if s.bytes().all(|b| b.is_ascii_digit()) => Some(s.clone()),
                        _ => None,
                    })
                    .take(100)
                    .map(|id| json!({"id": id}))
                    .collect();
                if ids.is_empty() {
                    return Ok(Vec::new());
                }
                let body = json!({"properties": ["email", "firstname", "lastname"], "inputs": ids});
                let reply = self.hubspot(reqwest::Method::POST, "/crm/v3/objects/contacts/batch/read", Some(body)).await?;
                Ok(reply["results"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|c| {
                        let p = &c["properties"];
                        let name = [p["firstname"].as_str(), p["lastname"].as_str()]
                            .into_iter()
                            .flatten()
                            .collect::<Vec<_>>()
                            .join(" ");
                        contact(&name, p["email"].as_str())
                    })
                    .collect())
            }
            Config::Salesforce(_) => {
                let rows = self
                    .soql(&format!("SELECT Contact.Name, Contact.Email FROM OpportunityContactRole WHERE OpportunityId = '{}' LIMIT 100", id.remote))
                    .await?;
                Ok(rows
                    .iter()
                    .map(|r| contact(r["Contact"]["Name"].as_str().unwrap_or(""), r["Contact"]["Email"].as_str()))
                    .collect())
            }
        }
    }

    /// Write one note on the deal's timeline. Returns the CRM's id for it.
    async fn note(&mut self, id: &DealId, text: &str, now: i64) -> Result<String, CError> {
        let reply = match &self.config {
            Config::HubSpot(_) => {
                let body = json!({
                    "properties": {"hs_note_body": text, "hs_timestamp": now.to_string()},
                    // 214 is HubSpot's own note-to-deal association type.
                    "associations": [{"to": {"id": id.remote}, "types": [{"associationCategory": "HUBSPOT_DEFINED", "associationTypeId": 214}]}],
                });
                self.hubspot(reqwest::Method::POST, "/crm/v3/objects/notes", Some(body)).await?
            }
            Config::Salesforce(_) => {
                let day = chrono::DateTime::from_timestamp_millis(now).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
                let body = json!({
                    "WhatId": id.remote,
                    "Subject": "Untl POC result",
                    "Description": text,
                    "Status": "Completed",
                    "ActivityDate": day,
                });
                self.salesforce(reqwest::Method::POST, "/sobjects/Task", Some(body)).await?
            }
        };
        Ok(reply["id"].as_str().map(str::to_owned).or_else(|| reply["id"].as_i64().map(|n| n.to_string())).unwrap_or_default())
    }
}

fn contact(name: &str, email: Option<&str>) -> Value {
    let email = email.map(str::trim).filter(|e| e.contains('@') && e.len() <= 254).map(str::to_lowercase);
    json!({"name": name.trim(), "email": email})
}

fn hubspot_deal(value: &Value) -> Option<Deal> {
    let id = value["id"].as_str()?;
    let p = &value["properties"];
    let stage = p["dealstage"].as_str().unwrap_or("").to_owned();
    let won = p["hs_is_closed_won"].as_str() == Some("true") || stage == "closedwon";
    let closed = won || p["hs_is_closed"].as_str() == Some("true") || stage == "closedlost";
    Some(Deal {
        id: DealId::parse(&format!("hubspot:{id}"))?,
        name: p["dealname"].as_str().unwrap_or("Untitled deal").chars().take(200).collect(),
        stage,
        closed,
        won,
        amount: p["amount"].as_str().and_then(|a| a.parse().ok()),
    })
}

fn salesforce_deal(value: &Value) -> Option<Deal> {
    let id = value["Id"].as_str()?;
    Some(Deal {
        id: DealId::parse(&format!("salesforce:{id}"))?,
        name: value["Name"].as_str().unwrap_or("Untitled opportunity").chars().take(200).collect(),
        stage: value["StageName"].as_str().unwrap_or("").to_owned(),
        closed: value["IsClosed"].as_bool().unwrap_or(false),
        won: value["IsWon"].as_bool().unwrap_or(false),
        amount: value["Amount"].as_f64(),
    })
}

/// Search text both CRMs take safely: letters, digits, spaces and . - & only.
fn clean_query(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '&'))
        .take(MAX_QUERY)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------- roles ----------

fn role_refused() -> Error {
    Error::new(
        StatusCode::FORBIDDEN,
        "Your role in this workspace cannot do this. Ask a workspace owner.",
        Some("ROLE_FORBIDDEN"),
    )
}

/// Owners and builders: the people who build and run POCs. Viewers read the
/// workspace but not its CRM.
pub fn builder(conn: &Connection, h: &HeaderMap) -> Outcome<i64> {
    let access = members::access(conn, h)?;
    if access.role == Role::Viewer {
        return Err(role_refused());
    }
    Ok(access.workspace)
}

fn owner_only(conn: &Connection, h: &HeaderMap) -> Outcome<i64> {
    let access = members::access(conn, h)?;
    if access.role != Role::Owner {
        return Err(role_refused());
    }
    Ok(access.workspace)
}

fn refused(e: CError) -> Error {
    Error::bad_text(e.message())
}

/// The app's title and closed time, when it belongs to this workspace.
fn app_row(conn: &Connection, owner: i64, app: &str) -> Outcome<(String, Option<i64>)> {
    conn.query_row(
        "SELECT title, closed FROM custom_apps WHERE id=?1 AND owner=?2",
        params![app, owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or_else(Error::missing)
}

async fn live(db: &Database, owner: i64, provider: Provider) -> Outcome<Live> {
    let config = db
        .transact(move |conn, _| load(conn, owner, provider))
        .await?
        .ok_or_else(|| Error::bad_text(format!("Connect {} in Studio first.", provider.title())))?;
    Live::new(config).map_err(refused)
}

/// Keep a refreshed Salesforce token, sealed like the first one.
async fn keep(db: &Database, owner: i64, live: &Live) -> Outcome<()> {
    if !live.changed {
        return Ok(());
    }
    let (body, meta) = (body_of(&live.config), meta_of(&live.config));
    let kind = match live.config {
        Config::HubSpot(_) => KIND_HUBSPOT,
        Config::Salesforce(_) => KIND_SALESFORCE,
    };
    db.transact(move |conn, now| connectors::save(conn, owner, kind, &body, &meta, now)).await
}

// ---------- routes ----------

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/crm", get(status))
        .route("/api/crm/hubspot", post(put_hubspot))
        .route("/api/crm/salesforce", post(put_salesforce))
        .route("/api/crm/deals", get(deals))
        .route("/api/crm/deals/{id}/contacts", get(contacts))
        .route("/api/crm/results", get(results))
        .route("/api/apps/{id}/until", post(set_until))
        .route("/api/apps/{id}/end", post(set_end))
        .route("/api/apps/{id}/deal", get(app_deal))
        .route("/api/apps/{id}/crm/push", post(push))
}

async fn status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let owner = builder(conn, &h)?;
        let one = |kind: &str| -> Outcome<Value> {
            Ok(match connectors::meta_of(conn, owner, kind)? {
                Some(meta) => json!({"connected": true, "label": meta["label"], "auth": meta["auth"]}),
                None => json!({"connected": false}),
            })
        };
        Ok(Json(json!({"hubspot": one(KIND_HUBSPOT)?, "salesforce": one(KIND_SALESFORCE)?})))
    })
    .await
}

fn is_remove(body: &Value) -> bool {
    body.get("remove").and_then(Value::as_bool) == Some(true)
}

async fn connect(db: Database, h: HeaderMap, provider: Provider, body: Value) -> Outcome<Json<Value>> {
    let owner = db.transact(move |conn, _| owner_only(conn, &h)).await?;
    if is_remove(&body) {
        return db
            .transact(move |conn, _| {
                connectors::remove(conn, owner, provider.kind())?;
                Ok(Json(json!({"ok": true, "connected": false})))
            })
            .await;
    }
    let config = match provider {
        Provider::HubSpot => Config::HubSpot(parse_hubspot(&body)?),
        Provider::Salesforce => Config::Salesforce(parse_salesforce(&body)?),
    };
    connectors::ready()?;
    let _slot = connectors::permit(owner).await.map_err(refused)?;
    let mut client = Live::new(config).map_err(refused)?;
    client.check().await.map_err(refused)?;
    let (stored, meta) = (body_of(&client.config), meta_of(&client.config));
    let label = meta["label"].clone();
    db.transact(move |conn, now| connectors::save(conn, owner, provider.kind(), &stored, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "connected": true, "label": label})))
}

async fn put_hubspot(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    connect(db, h, Provider::HubSpot, body).await
}

async fn put_salesforce(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    connect(db, h, Provider::Salesforce, body).await
}

#[derive(Deserialize)]
struct DealQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    provider: Option<String>,
}

/// The deal picker: deals from every connected CRM, most recently changed first.
async fn deals(State(db): State<Database>, h: HeaderMap, Query(query): Query<DealQuery>) -> Outcome<Json<Value>> {
    let (owner, connected) = db
        .transact(move |conn, _| {
            let owner = builder(conn, &h)?;
            let mut list = Vec::new();
            for p in [Provider::HubSpot, Provider::Salesforce] {
                if connectors::meta_of(conn, owner, p.kind())?.is_some() {
                    list.push(p);
                }
            }
            Ok((owner, list))
        })
        .await?;
    let wanted: Vec<Provider> = connected
        .into_iter()
        .filter(|p| query.provider.as_deref().is_none_or(|w| w == p.name()))
        .collect();
    if wanted.is_empty() {
        return Err(Error::bad("Connect HubSpot or Salesforce in Studio first."));
    }
    let q = clean_query(&query.q);
    let _slot = connectors::permit(owner).await.map_err(refused)?;
    let mut items = Vec::new();
    let mut errors = Vec::new();
    for p in wanted {
        let mut client = live(&db, owner, p).await?;
        match client.search(&q).await {
            Ok(found) => items.extend(found.iter().map(Deal::json)),
            Err(e) => errors.push(json!({"provider": p.name(), "error": e.message()})),
        }
        keep(&db, owner, &client).await?;
    }
    Ok(Json(json!({"deals": items, "errors": errors})))
}

async fn contacts(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Outcome<Json<Value>> {
    let deal = DealId::parse(&id).ok_or_else(|| Error::bad("Choose a deal from the list."))?;
    let owner = db.transact(move |conn, _| builder(conn, &h)).await?;
    let _slot = connectors::permit(owner).await.map_err(refused)?;
    let mut client = live(&db, owner, deal.provider).await?;
    let found = client.contacts(&deal).await;
    keep(&db, owner, &client).await?;
    Ok(Json(json!({"deal": deal.text(), "contacts": found.map_err(refused)?})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Until {
    deal: Option<String>,
}

/// Set or clear the deal an app runs until. The app keeps its own end time
/// too: whichever comes first closes it.
async fn set_until(
    State(db): State<Database>,
    h: HeaderMap,
    Path(app): Path<String>,
    Json(input): Json<Until>,
) -> Outcome<Json<Value>> {
    let key = app.clone();
    let owner = db
        .transact(move |conn, _| {
            let owner = builder(conn, &h)?;
            let (_, closed) = app_row(conn, owner, &key)?;
            if closed.is_some() {
                return Err(Error::conflict("Closed apps stay closed. Launch a new app for a new deal."));
            }
            Ok(owner)
        })
        .await?;
    let Some(text) = input.deal else {
        return db
            .transact(move |conn, _| {
                conn.execute("DELETE FROM crm_app_deals WHERE app=?1 AND owner=?2", params![app, owner])?;
                Ok(Json(json!({"deal": null})))
            })
            .await;
    };
    let value = set_deal(&db, owner, &app, &text).await?;
    Ok(Json(json!({"deal": value, "until": "Closed Won or Closed Lost"})))
}

/// Tie an app to a CRM deal: it closes when the deal is Closed Won or Lost.
async fn set_deal(db: &Database, owner: i64, app: &str, text: &str) -> Outcome<Value> {
    let id = DealId::parse(text).ok_or_else(|| Error::bad("Choose a deal from the list."))?;
    let _slot = connectors::permit(owner).await.map_err(refused)?;
    let mut client = live(db, owner, id.provider).await?;
    let deal = client.deal(&id).await;
    keep(db, owner, &client).await?;
    let deal = deal.map_err(refused)?;
    if deal.closed {
        return Err(Error::bad_text(format!(
            "This deal is already {}. Choose an open deal.",
            if deal.won { "Closed Won" } else { "Closed Lost" }
        )));
    }
    let value = deal.json();
    let key = app.to_owned();
    db.transact(move |conn, now| {
        conn.execute(
            "INSERT INTO crm_app_deals(app,owner,deal,name,stage,checked) VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(app) DO UPDATE SET deal=excluded.deal, name=excluded.name, stage=excluded.stage,
             checked=excluded.checked, outcome=NULL, ended=NULL",
            params![key, owner, deal.id.text(), deal.name, deal.stage, now],
        )?;
        Ok(())
    })
    .await?;
    Ok(value)
}

/// Save the end condition the Access sheet chose: a date, a deal stage, a goal
/// or by hand. The date stays the latest end; goal and manual keep the app open
/// until the owner closes it.
async fn set_end(
    State(db): State<Database>,
    h: HeaderMap,
    Path(app): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let key = app.clone();
    let owner = db
        .transact(move |conn, _| {
            let owner = builder(conn, &h)?;
            let (_, closed) = app_row(conn, owner, &key)?;
            if closed.is_some() {
                return Err(Error::conflict("Closed apps stay closed. Launch a new app for a new deal."));
            }
            Ok(owner)
        })
        .await?;
    let kind = body["kind"]
        .as_str()
        .filter(|k| matches!(*k, "date" | "deal" | "goal" | "manual"))
        .ok_or_else(|| Error::bad("Choose how the app ends: date, deal, goal or manual."))?;
    let deal_text = body["deal"]
        .as_str()
        .or_else(|| body["dealId"].as_str())
        .map(str::trim)
        .filter(|d| !d.is_empty());
    let label = body["label"].as_str().unwrap_or("").trim().to_owned();
    if label.chars().count() > 200 {
        return Err(Error::bad("Keep the goal to 200 characters."));
    }
    match kind {
        "date" => {
            let at = body["at"]
                .as_i64()
                .ok_or_else(|| Error::bad("Choose an end time."))?;
            let now = crate::model::now();
            if at <= now {
                return Err(Error::bad("Choose an end time in the future."));
            }
            if at > now + 365 * 86_400_000 {
                return Err(Error::bad("Choose an end time within 365 days."));
            }
            let key = app.clone();
            db.transact(move |conn, now| {
                conn.execute(
                    "UPDATE custom_apps SET deadline=?1 WHERE id=?2 AND owner=?3 AND closed IS NULL",
                    params![at, key, owner],
                )?;
                conn.execute("DELETE FROM crm_app_deals WHERE app=?1 AND owner=?2", params![key, owner])?;
                conn.execute(
                    "INSERT INTO app_ends(app,owner,kind,label,deal,updated) VALUES(?1,?2,'date','',NULL,?3)
                     ON CONFLICT(app) DO UPDATE SET kind='date', label='', deal=NULL, updated=?3",
                    params![key, owner, now],
                )?;
                Ok(())
            })
            .await?;
            let key = app.clone();
            return db
                .transact(move |conn, _| Ok(Json(json!({"kind": "date", "at": at, "deadline": read_deadline(conn, owner, &key)?}))))
                .await;
        }
        "deal" => {
            let value = match deal_text {
                Some(text) => Some(set_deal(&db, owner, &app, text).await?),
                None => None,
            };
            let key = app.clone();
            let deal_ref = deal_text.map(str::to_owned);
            return db
                .transact(move |conn, now| {
                    conn.execute(
                        "INSERT INTO app_ends(app,owner,kind,label,deal,updated) VALUES(?1,?2,'deal',?3,?4,?5)
                         ON CONFLICT(app) DO UPDATE SET kind='deal', label=?3, deal=?4, updated=?5",
                        params![key, owner, label, deal_ref, now],
                    )?;
                    Ok(Json(json!({"kind": "deal", "deal": value, "until": "Closed Won or Closed Lost"})))
                })
                .await;
        }
        "goal" => {
            if label.is_empty() {
                return Err(Error::bad("Write the goal in a few words."));
            }
        }
        "manual" => {}
        _ => unreachable!(),
    }
    let saved_label = if kind == "goal" { label } else { String::new() };
    let kind_owned = kind.to_owned();
    let reply_kind = kind_owned.clone();
    let key = app.clone();
    db.transact(move |conn, now| {
        conn.execute("DELETE FROM crm_app_deals WHERE app=?1 AND owner=?2", params![key, owner])?;
        conn.execute(
            "INSERT INTO app_ends(app,owner,kind,label,deal,updated) VALUES(?1,?2,?3,?4,NULL,?5)
             ON CONFLICT(app) DO UPDATE SET kind=?3, label=?4, deal=NULL, updated=?5",
            params![key, owner, kind_owned, saved_label, now],
        )?;
        Ok(Json(json!({"kind": reply_kind, "label": saved_label})))
    })
    .await
}

fn read_deadline(conn: &Connection, owner: i64, app: &str) -> Outcome<i64> {
    conn.query_row(
        "SELECT deadline FROM custom_apps WHERE id=?1 AND owner=?2",
        params![app, owner],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(Error::missing)
}

/// The end condition an app last saved through `/end`, for the app page.
pub fn end_of(conn: &Connection, app: &str) -> Outcome<Option<Value>> {
    Ok(conn
        .query_row(
            "SELECT kind,label,deal,updated FROM app_ends WHERE app=?1",
            [app],
            |r| {
                Ok(json!({
                    "kind": r.get::<_, String>(0)?,
                    "label": r.get::<_, String>(1)?,
                    "deal": r.get::<_, Option<String>>(2)?,
                    "updatedAt": r.get::<_, i64>(3)?,
                }))
            },
        )
        .optional()?)
}

fn deal_row(conn: &Connection, owner: i64, app: &str) -> Outcome<Option<Value>> {
    Ok(conn
        .query_row(
            "SELECT deal,name,stage,checked,outcome,ended FROM crm_app_deals WHERE app=?1 AND owner=?2",
            params![app, owner],
            |r| {
                let deal: String = r.get(0)?;
                Ok(json!({
                    "id": deal,
                    "provider": deal.split(':').next().unwrap_or(""),
                    "name": r.get::<_, String>(1)?,
                    "stage": r.get::<_, String>(2)?,
                    "checkedAt": r.get::<_, i64>(3)?,
                    "outcome": r.get::<_, Option<String>>(4)?,
                    "endedAt": r.get::<_, Option<i64>>(5)?,
                }))
            },
        )
        .optional()?)
}

/// The app's deal and its last known stage. A check older than a minute is
/// done again now, so a hosted server (no background sweep) ends the app on view.
async fn app_deal(State(db): State<Database>, h: HeaderMap, Path(app): Path<String>) -> Outcome<Json<Value>> {
    let key = app.clone();
    let (owner, row) = db
        .transact(move |conn, now| {
            let owner = builder(conn, &h)?;
            app_row(conn, owner, &key)?;
            let row = deal_row(conn, owner, &key)?;
            let stale = row.as_ref().is_some_and(|r| r["endedAt"].is_null() && r["checkedAt"].as_i64().unwrap_or(0) + FRESH_MS <= now);
            Ok((owner, row.map(|r| (r, stale))))
        })
        .await?;
    let Some((row, stale)) = row else {
        return Ok(Json(json!({"deal": null})));
    };
    if stale {
        // A failed check keeps the last known stage; the next view tries again.
        let _ = check_one(&db, owner, &app).await;
    }
    let row = db.transact(move |conn, _| deal_row(conn, owner, &app)).await?.unwrap_or(row);
    Ok(Json(json!({"deal": row})))
}

/// Check one app's deal. When it is Closed Won or Closed Lost, close the app
/// through the same path as a manual close, and keep the result.
pub async fn check_one(db: &Database, owner: i64, app: &str) -> Outcome<Option<&'static str>> {
    let key = app.to_owned();
    let text: Option<String> = db
        .transact(move |conn, _| {
            Ok(conn
                .query_row(
                    "SELECT deal FROM crm_app_deals WHERE app=?1 AND owner=?2 AND ended IS NULL",
                    params![key, owner],
                    |r| r.get(0),
                )
                .optional()?)
        })
        .await?;
    let Some(id) = text.as_deref().and_then(DealId::parse) else {
        return Ok(None);
    };
    let mut client = live(db, owner, id.provider).await?;
    let deal = client.deal(&id).await;
    keep(db, owner, &client).await?;
    let deal = deal.map_err(refused)?;
    let outcome = deal.outcome();
    let key = app.to_owned();
    let (name, stage) = (deal.name.clone(), deal.stage.clone());
    db.transact(move |conn, now| {
        conn.execute(
            "UPDATE crm_app_deals SET name=?1, stage=?2, checked=?3 WHERE app=?4 AND owner=?5",
            params![name, stage, now, key, owner],
        )?;
        Ok(())
    })
    .await?;
    let Some(outcome) = outcome else {
        return Ok(None);
    };
    crate::apps::status(db, owner, app.to_owned(), true).await?;
    let key = app.to_owned();
    db.transact(move |conn, now| {
        let changed = conn.execute(
            "UPDATE crm_app_deals SET outcome=?1, ended=?2 WHERE app=?3 AND owner=?4 AND ended IS NULL",
            params![outcome, now, key, owner],
        )?;
        if changed > 0 {
            record_result(conn, owner, &key, &deal, outcome, None, now)?;
        }
        Ok(())
    })
    .await?;
    Ok(Some(outcome))
}

/// Keep a deal result in Untl, apart from the app, so closing or deleting the
/// app never loses it. The business map and the spec export read it.
fn record_result(
    conn: &Connection,
    owner: i64,
    app: &str,
    deal: &Deal,
    outcome: &str,
    pushed: Option<&str>,
    now: i64,
) -> Outcome<()> {
    let title: String = conn
        .query_row("SELECT title FROM custom_apps WHERE id=?1", [app], |r| r.get(0))
        .optional()?
        .unwrap_or_default();
    let usage = crate::usage::summary(conn, app)?;
    conn.execute(
        "INSERT INTO crm_results(owner,app,title,deal,name,stage,outcome,usage,pushed,at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![owner, app, title, deal.id.text(), deal.name, deal.stage, outcome, usage.to_string(), pushed, now],
    )?;
    Ok(())
}

/// The deal results this workspace kept, newest first.
pub fn results_of(conn: &Connection, owner: i64, app: Option<&str>) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT app,title,deal,name,stage,outcome,usage,pushed,at FROM crm_results
         WHERE owner=?1 AND (?2 IS NULL OR app=?2) ORDER BY at DESC, id DESC LIMIT 200",
    )?;
    let rows = stmt
        .query_map(params![owner, app], |r| {
            Ok(json!({
                "app": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "deal": r.get::<_, String>(2)?,
                "name": r.get::<_, String>(3)?,
                "stage": r.get::<_, String>(4)?,
                "outcome": r.get::<_, String>(5)?,
                "usage": serde_json::from_str::<Value>(&r.get::<_, String>(6)?).unwrap_or(Value::Null),
                "pushed": r.get::<_, Option<String>>(7)?.is_some(),
                "at": r.get::<_, i64>(8)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The deal an app runs until, for the spec export.
pub fn deal_of(conn: &Connection, owner: i64, app: &str) -> Outcome<Option<Value>> {
    deal_row(conn, owner, app)
}

async fn results(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let owner = builder(conn, &h)?;
        Ok(Json(json!({"results": results_of(conn, owner, None)?})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Push {
    #[serde(default)]
    note: Option<String>,
}

/// The note Untl writes on the deal: what the POC is, its state, and usage.
pub fn note_text(title: &str, open: bool, usage: &Value, extra: Option<&str>) -> String {
    let mut text = format!(
        "Untl POC: {title}\nStatus: {}\nUsage: {}.",
        if open { "running" } else { "closed" },
        crate::usage::counts(usage),
    );
    if let Some(list) = usage["topActions"].as_array().filter(|l| !l.is_empty()) {
        let parts: Vec<String> = list
            .iter()
            .take(5)
            .map(|a| format!("{} ({})", a["label"].as_str().unwrap_or(""), a["count"].as_i64().unwrap_or(0)))
            .collect();
        text.push_str(&format!("\nTop actions: {}.", parts.join(", ")));
    }
    if let Some(list) = usage["peopleList"].as_array().filter(|l| !l.is_empty()) {
        let who: Vec<&str> = list.iter().take(10).filter_map(|p| p["who"].as_str()).collect();
        text.push_str(&format!("\nOpened by: {}.", who.join(", ")));
    }
    if let Some(extra) = extra.map(str::trim).filter(|e| !e.is_empty()) {
        text.push_str("\n\n");
        text.push_str(extra);
    }
    text
}

/// "Push result to CRM": a note with the usage summary on the deal or
/// opportunity, and the same result kept in Untl.
async fn push(
    State(db): State<Database>,
    h: HeaderMap,
    Path(app): Path<String>,
    Json(input): Json<Push>,
) -> Outcome<Json<Value>> {
    let extra: Option<String> = input.note.map(|n| n.chars().filter(|c| *c == '\n' || !c.is_control()).take(MAX_NOTE).collect());
    let key = app.clone();
    let (owner, id, text) = db
        .transact(move |conn, _| {
            let owner = builder(conn, &h)?;
            let (title, closed) = app_row(conn, owner, &key)?;
            let row = deal_row(conn, owner, &key)?
                .ok_or_else(|| Error::bad("Pick the deal this POC is for first."))?;
            let id = row["id"].as_str().and_then(DealId::parse).ok_or_else(Error::internal)?;
            let usage = crate::usage::summary(conn, &key)?;
            Ok((owner, id, note_text(&title, closed.is_none(), &usage, extra.as_deref())))
        })
        .await?;
    let _slot = connectors::permit(owner).await.map_err(refused)?;
    let mut client = live(&db, owner, id.provider).await?;
    let now = crate::model::now();
    let deal = client.deal(&id).await;
    let written = match &deal {
        Ok(_) => client.note(&id, &text, now).await,
        Err(_) => Err(CError::Refused("The CRM could not find this deal.".into())),
    };
    keep(&db, owner, &client).await?;
    let deal = deal.map_err(refused)?;
    let note_id = written.map_err(refused)?;
    let (reply_text, provider) = (text.clone(), id.provider.name());
    db.transact(move |conn, now| {
        let outcome = deal.outcome().unwrap_or("open");
        record_result(conn, owner, &app, &deal, outcome, Some(&note_id), now)?;
        Ok(Json(json!({"ok": true, "provider": provider, "noteId": note_id, "text": reply_text})))
    })
    .await
}

// ---------- sweep ----------

/// Apps whose deal was not checked since `before`, oldest check first.
fn due(conn: &Connection, before: i64) -> Outcome<Vec<(i64, String)>> {
    let mut stmt = conn.prepare(
        "SELECT d.owner, d.app FROM crm_app_deals d JOIN custom_apps a ON a.id=d.app AND a.owner=d.owner
         WHERE d.ended IS NULL AND a.closed IS NULL AND d.checked<=?1 ORDER BY d.checked LIMIT 50",
    )?;
    let rows = stmt
        .query_map([before], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One pass of the deal sweep. Returns the apps it closed.
pub async fn sweep_once(db: &Database, before: i64) -> Outcome<Vec<String>> {
    let list = db.transact(move |conn, _| due(conn, before)).await?;
    let mut closed = Vec::new();
    for (owner, app) in list {
        match check_one(db, owner, &app).await {
            Ok(Some(_)) => closed.push(app),
            Ok(None) => {}
            // No secret or reply text goes to the log, only that it failed.
            Err(_) => eprintln!("Untl could not check the CRM deal of one app."),
        }
    }
    Ok(closed)
}

/// The private server checks deal stages every few minutes. A hosted server
/// has no long-running loop; it checks when the app's deal is viewed.
pub async fn sweep(db: Database) {
    let mut interval = tokio::time::interval(Duration::from_secs(SWEEP_SECS));
    loop {
        interval.tick().await;
        let before = crate::model::now() - (SWEEP_SECS as i64 - 60) * 1000;
        if sweep_once(&db, before).await.is_err() {
            eprintln!("Untl could not finish the CRM deal sweep.");
        }
    }
}
