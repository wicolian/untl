//! Connected lists from CRM, support, billing, docs, database and analytics
//! tools: HubSpot, Salesforce, Zendesk, Intercom, Stripe, Linear, Notion,
//! Airtable, MySQL, BigQuery, PostHog and Gong.
//!
//! Each follows the Fireflies and Slack list rules: the owner or a builder
//! connects, the key is tested then encrypted at rest (`connectors::save`),
//! and it is never returned to a page. Calls go only to the provider's fixed
//! host (or a validated account subdomain) over HTTPS: the host is resolved,
//! checked against the private and metadata address block list and pinned,
//! and a redirect is refused. Reads are read only, the snapshot has field
//! labels and a unique key, and refresh repeats the same fixed request.
use crate::api::{Error, Outcome};
use crate::connectors::{self, CError};
use crate::db::Database;
use crate::warehouses;
use axum::Json;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde_json::{Map, Value, json};
use std::time::Duration;

type Reply = Outcome<Json<Value>>;

const TIMEOUT_SECS: u64 = 20;
const MAX_BYTES: usize = 10_000_000;
const MAX_SECRET: usize = 400;
const MAX_JSON_SECRET: usize = 8000;
const MAX_ROWS: usize = 200;
const MAX_TEXT: usize = 4000;
const MAX_FIELDS: usize = 40;

/// Every new list source this module owns, in the Connections page order.
pub const SOURCES: [(&str, &str); 12] = [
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

/// Every list source this module serves: its own API sources and the
/// database and warehouse sources in `warehouses`.
pub fn is_source(source: &str) -> bool {
    SOURCES.iter().any(|(id, _)| *id == source) || warehouses::is_source(source)
}

pub fn kind_of(source: &str) -> Option<&'static str> {
    SOURCES.iter().find(|(id, _)| *id == source).map(|(id, _)| *id).or_else(|| warehouses::kind_of(source))
}

pub fn provider_name(kind: &str) -> &'static str {
    SOURCES
        .iter()
        .find(|(id, _)| *id == kind)
        .map(|(_, name)| *name)
        .or_else(|| warehouses::provider_name(kind))
        .unwrap_or("The source")
}

#[cfg(test)]
static TEST_BASE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Tests that point provider hosts at a fake server take this lock, so two
/// test modules never move the shared fake host under each other.
#[cfg(test)]
pub(crate) static TEST_SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Tests point every provider host at one fake server on this machine.
#[cfg(test)]
pub(crate) fn set_test_base(url: Option<&str>) {
    *TEST_BASE.lock().unwrap() = url.map(str::to_string);
}

/// The address to call for `full`, and whether private addresses are allowed
/// (only for a test's fake server). In tests only the path and query survive:
/// a request still cannot pick a different host.
pub(crate) fn endpoint(full: &str) -> (String, bool) {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.lock().unwrap().clone() {
        let url = reqwest::Url::parse(full).expect("provider url");
        let mut out = base;
        out.push_str(url.path());
        if let Some(q) = url.query() {
            out.push('?');
            out.push_str(q);
        }
        return (out, true);
    }
    (full.to_string(), false)
}

// ---------- shared HTTP ----------

pub(crate) enum Auth<'a> {
    Bearer(&'a str),
    Basic(&'a str, &'a str),
    Raw(&'a str),
}

fn key_refused(provider: &str) -> String {
    match provider {
        "HubSpot" => "HubSpot did not accept the private app token. Copy it again from HubSpot, Settings, Integrations, Private apps.".into(),
        "Salesforce" => "Salesforce did not accept the access token or instance URL. Check both and try again.".into(),
        "Zendesk" => "Zendesk did not accept the email and API token. Check the subdomain, email and token.".into(),
        "Intercom" => "Intercom did not accept the access token. Copy it again from Intercom, Settings, Developers.".into(),
        "Stripe" => "Stripe did not accept the restricted key. Use a restricted key that can read customers and subscriptions.".into(),
        "Linear" => "Linear did not accept the API key. Copy it again from Linear, Settings, API.".into(),
        "Notion" => "Notion did not accept the integration token. Copy it again from your Notion integration.".into(),
        "Airtable" => "Airtable did not accept the personal access token. Copy it again from Airtable, Builder hub, Personal access tokens.".into(),
        "BigQuery" => "Google did not accept the service account key. Check the key and that BigQuery is enabled for the project.".into(),
        "PostHog" => "PostHog did not accept the personal API key. Copy it again from PostHog, Account settings, Personal API keys.".into(),
        "Gong" => "Gong did not accept the access key and secret. Copy them again from Gong, Company settings, API.".into(),
        other => format!("{other} did not accept the key. Check it and try again."),
    }
}

/// One HTTP call to a provider. Never forwards the provider's body, the
/// request address or the credential in an error.
pub(crate) async fn send_request(
    provider: &str,
    url: &str,
    internal: bool,
    make: impl FnOnce(&reqwest::Client, reqwest::Url) -> reqwest::RequestBuilder,
) -> Result<Value, CError> {
    let parsed = reqwest::Url::parse(url).map_err(|_| CError::Unreachable)?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    if !internal && parsed.scheme() != "https" {
        return Err(CError::Refused(format!("{provider} is reached over HTTPS only.")));
    }
    let addr = connectors::checked_addr(provider, &host, port, internal).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .resolve(&host, addr)
        .build()
        .map_err(|_| CError::Unreachable)?;
    let mut response = make(&client, parsed).send().await.map_err(|_| CError::Unreachable)?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BYTES {
            return Err(CError::Refused(format!("{provider} sent more than Untl reads at once. Try again with fewer records.")));
        }
    }
    let value: Option<Value> = serde_json::from_slice(&bytes).ok();
    match status {
        200..=299 => {}
        300..=399 => return Err(CError::Refused(format!("{provider} answered with a redirect, which Untl does not follow."))),
        401 | 403 => return Err(CError::Refused(key_refused(provider))),
        429 => return Err(CError::Refused(format!("{provider} is limiting requests. Try again in a minute."))),
        _ => return Err(CError::Refused(format!("{provider} could not answer (status {status}). Try again later."))),
    }
    value.ok_or_else(|| CError::Refused(format!("{provider} sent an answer Untl could not read.")))
}

pub(crate) async fn call(
    provider: &str,
    url: &str,
    internal: bool,
    auth: Auth<'_>,
    method: reqwest::Method,
    body: Option<&Value>,
    headers: &[(&str, &str)],
) -> Result<Value, CError> {
    send_request(provider, url, internal, |client, parsed| {
        let mut req = client.request(method, parsed).header("accept", "application/json");
        req = match &auth {
            Auth::Bearer(t) => req.bearer_auth(t),
            Auth::Basic(u, p) => req.basic_auth(u, Some(p)),
            Auth::Raw(t) => req.header("authorization", *t),
        };
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        match body {
            Some(b) => req.json(b),
            None => req,
        }
    })
    .await
}

async fn call_form(provider: &str, url: &str, internal: bool, form: &[(&str, &str)]) -> Result<Value, CError> {
    let body = form
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    send_request(provider, url, internal, |client, parsed| {
        client
            .post(parsed)
            .header("accept", "application/json")
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
    })
    .await
}

// ---------- small helpers ----------

pub(crate) fn clip(s: &str, max: usize) -> String {
    let clean: String = s.chars().filter(|c| *c == '\n' || !c.is_control()).collect();
    let trimmed = clean.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut cut: String = trimmed.chars().take(max.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

fn joined(v: &Value, max: usize) -> String {
    match v {
        Value::Array(items) => clip(
            &items
                .iter()
                .filter_map(|i| {
                    i.as_str().map(str::to_string).or_else(|| {
                        i.get("name").and_then(Value::as_str).map(str::to_string)
                    })
                })
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join(", "),
            max,
        ),
        Value::String(s) => clip(s, max),
        _ => String::new(),
    }
}

fn str_at<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn iso_secs(s: i64) -> String {
    DateTime::<Utc>::from_timestamp(s, 0)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}

fn iso_of(v: &Value) -> String {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).map(iso_secs).unwrap_or_default(),
        Value::String(s) => s.clone(),
        _ => String::new(),
    }
}

fn num_or_text(v: &Value) -> Value {
    match v {
        Value::String(s) => {
            let t = s.trim();
            if let Ok(n) = t.parse::<i64>() {
                json!(n)
            } else if let Ok(f) = t.parse::<f64>() {
                if f.is_finite() { json!(f) } else { json!(t) }
            } else {
                json!(clip(t, MAX_TEXT))
            }
        }
        Value::Null => Value::Null,
        other => other.clone(),
    }
}

fn scalar(v: &Value) -> Value {
    match v {
        Value::Null => Value::Null,
        Value::Bool(b) => json!(b),
        Value::Number(n) => json!(n),
        Value::String(s) => json!(clip(s, MAX_TEXT)),
        other => json!(clip(&other.to_string(), MAX_TEXT)),
    }
}

pub(crate) fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub(crate) fn unpercent(value: &str) -> String {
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

fn human(field: &str) -> String {
    match field {
        "id" => "ID".into(),
        "url" => "URL".into(),
        "soql" => "SOQL".into(),
        other => {
            let mut chars = other.replace('_', " ").chars().collect::<Vec<_>>();
            if let Some(c) = chars.first_mut() {
                c.make_ascii_uppercase();
            }
            chars.into_iter().collect()
        }
    }
}

fn labels_of(fields: &[String]) -> Value {
    let mut m = Map::new();
    for f in fields {
        m.insert(f.clone(), json!(human(f)));
    }
    Value::Object(m)
}

/// Turn a provider's field label into a safe snake_case field name.
fn snake(raw: &str, max: usize) -> String {
    let mut out = String::new();
    let mut last_us = false;
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            last_us = false;
        } else if !out.is_empty() && !last_us {
            out.push('_');
            last_us = true;
        }
        if out.len() >= max {
            break;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "field".into()
    } else if trimmed.starts_with("__") {
        format!("f{}", trimmed.trim_start_matches('_'))
    } else {
        trimmed
    }
}

/// Give each original column a unique field name, keeping a label map.
pub(crate) fn column_map(columns: &[String], limit: usize) -> (Vec<(String, String)>, Value) {
    let mut used = std::collections::HashSet::new();
    let mut pairs = Vec::new();
    let mut labels = Map::new();
    for col in columns {
        if pairs.len() >= limit {
            break;
        }
        let mut base = snake(col, 48);
        let mut name = base.clone();
        let mut n = 2;
        while !used.insert(name.clone()) {
            base.truncate(44);
            name = format!("{base}_{n}");
            n += 1;
        }
        labels.insert(name.clone(), json!(clip(col, 120)));
        pairs.push((col.clone(), name));
    }
    (pairs, Value::Object(labels))
}

/// A unique key for a snapshot: `id` when present and unique, else the first
/// unique field, else a generated row number.
pub(crate) fn pick_key(fields: &mut Vec<String>, rows: &mut [Map<String, Value>]) -> String {
    let unique = |rows: &[Map<String, Value>], field: &str| -> bool {
        let mut seen = std::collections::HashSet::new();
        rows.iter().all(|r| match r.get(field) {
            Some(Value::Null) | None => false,
            Some(Value::String(s)) if s.trim().is_empty() => false,
            Some(v) => seen.insert(v.to_string()),
        })
    };
    if fields.iter().any(|f| f == "id") && unique(rows, "id") {
        return "id".into();
    }
    if let Some(f) = fields.iter().find(|f| unique(rows, f)).cloned() {
        return f;
    }
    let mut name = "row_number".to_string();
    while fields.contains(&name) {
        name.push('_');
    }
    for (i, row) in rows.iter_mut().enumerate() {
        row.insert(name.clone(), json!(i + 1));
    }
    fields.push(name.clone());
    name
}

/// One pulled snapshot: fields, rows, unique key, description and labels.
pub struct Pulled {
    pub fields: Vec<String>,
    pub rows: Vec<Map<String, Value>>,
    pub key: String,
    pub description: String,
    pub labels: Value,
}

impl Pulled {
    fn json(self, origin: String) -> Value {
        json!({
            "fields": self.fields, "rows": self.rows, "key": self.key,
            "origin": origin, "description": self.description, "labels": self.labels,
        })
    }
}

fn simple_pulled(fields: &[&str], rows: Vec<Map<String, Value>>, key: &str, description: &str) -> Pulled {
    let fields: Vec<String> = fields.iter().map(|f| f.to_string()).collect();
    Pulled { labels: labels_of(&fields), fields, rows, key: key.to_string(), description: description.to_string() }
}

// ---------- request body helpers ----------

pub(crate) fn obj<'a>(body: &'a Value, allowed: &[&str]) -> Outcome<&'a Map<String, Value>> {
    let map = body.as_object().ok_or_else(|| Error::bad("Send a JSON object."))?;
    if map.keys().any(|k| !allowed.contains(&k.as_str())) {
        return Err(Error::bad("Send only the fields this source takes."));
    }
    Ok(map)
}

pub(crate) fn secret(map: &Map<String, Value>, key: &str, max: usize) -> Outcome<String> {
    let text = map
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.len() <= max && t.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or_else(|| Error::bad_text(format!("Paste the {key} without spaces.")))?;
    Ok(text.to_string())
}

fn single_token(body: &Value) -> Outcome<String> {
    let map = obj(body, &["token"])?;
    secret(map, "token", MAX_SECRET)
}

pub(crate) fn plain_field(map: &Map<String, Value>, key: &str, max: usize) -> Outcome<String> {
    let text = map
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.len() <= max && !t.chars().any(char::is_control))
        .ok_or_else(|| Error::bad_text(format!("Send {key}.")))?;
    Ok(text.to_string())
}

// ---------- HubSpot ----------

const HUBSPOT_HOST: &str = "https://api.hubapi.com";

async fn hubspot_call(token: &str, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("{HUBSPOT_HOST}{path}"));
    call("HubSpot", &url, internal, Auth::Bearer(token), method, body, &[]).await
}

async fn check_hubspot(token: &str) -> Result<String, CError> {
    hubspot_call(token, reqwest::Method::GET, "/crm/v3/objects/contacts?limit=1", None).await?;
    Ok("HubSpot".into())
}

const HUBSPOT_COMPANY_FIELDS: [&str; 12] =
    ["id", "name", "domain", "industry", "city", "country", "phone", "employees", "annual_revenue", "lifecycle_stage", "created_at", "updated_at"];
const HUBSPOT_CONTACT_FIELDS: [&str; 11] =
    ["id", "first_name", "last_name", "email", "phone", "title", "company", "lifecycle_stage", "lead_status", "created_at", "updated_at"];
const HUBSPOT_DEAL_FIELDS: [&str; 12] =
    ["id", "name", "stage", "stage_id", "pipeline", "amount", "close_date", "deal_type", "owner_id", "created_at", "updated_at", "probability"];

async fn hubspot_stages(token: &str) -> std::collections::HashMap<String, (String, String)> {
    let mut map = std::collections::HashMap::new();
    let Ok(reply) = hubspot_call(token, reqwest::Method::GET, "/crm/v3/pipelines/deals", None).await else {
        return map;
    };
    for pipeline in reply["results"].as_array().into_iter().flatten() {
        let pname = clip(str_at(pipeline, "label"), 120);
        for stage in pipeline["stages"].as_array().into_iter().flatten() {
            let id = str_at(stage, "id");
            if !id.is_empty() {
                map.insert(id.to_string(), (pname.clone(), clip(str_at(stage, "label"), 120)));
            }
        }
    }
    map
}

async fn pull_hubspot(token: &str, object: &str) -> Result<Pulled, CError> {
    let (props, fields): (&str, Vec<&str>) = match object {
        "companies" => (
            "name,domain,industry,city,country,phone,numberofemployees,annualrevenue,lifecyclestage,createdate,hs_lastmodifieddate",
            HUBSPOT_COMPANY_FIELDS.to_vec(),
        ),
        "contacts" => (
            "firstname,lastname,email,phone,jobtitle,company,lifecyclestage,hs_lead_status,createdate,lastmodifieddate",
            HUBSPOT_CONTACT_FIELDS.to_vec(),
        ),
        "deals" => (
            "dealname,dealstage,pipeline,amount,closedate,dealtype,hubspot_owner_id,createdate,hs_lastmodifieddate,hs_deal_stage_probability",
            HUBSPOT_DEAL_FIELDS.to_vec(),
        ),
        _ => return Err(CError::Refused("Choose companies, contacts or deals from the list.".into())),
    };
    let stages = if object == "deals" { hubspot_stages(token).await } else { Default::default() };
    let mut rows = Vec::new();
    let mut after = String::new();
    for _ in 0..2 {
        let mut path = format!("/crm/v3/objects/{object}?limit=100&properties={props}");
        if !after.is_empty() {
            path.push_str(&format!("&after={}", percent_encode(&after)));
        }
        let reply = hubspot_call(token, reqwest::Method::GET, &path, None).await?;
        for item in reply["results"].as_array().into_iter().flatten() {
            if rows.len() >= MAX_ROWS {
                break;
            }
            let Some(id) = item["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
                continue;
            };
            let p = &item["properties"];
            let mut row = Map::new();
            row.insert("id".into(), json!(id));
            match object {
                "companies" => {
                    row.insert("name".into(), json!(clip(str_at(p, "name"), 300)));
                    row.insert("domain".into(), json!(clip(str_at(p, "domain"), 200)));
                    row.insert("industry".into(), json!(clip(str_at(p, "industry"), 120)));
                    row.insert("city".into(), json!(clip(str_at(p, "city"), 120)));
                    row.insert("country".into(), json!(clip(str_at(p, "country"), 120)));
                    row.insert("phone".into(), json!(clip(str_at(p, "phone"), 80)));
                    row.insert("employees".into(), num_or_text(&p["numberofemployees"]));
                    row.insert("annual_revenue".into(), num_or_text(&p["annualrevenue"]));
                    row.insert("lifecycle_stage".into(), json!(clip(str_at(p, "lifecyclestage"), 120)));
                    row.insert("created_at".into(), json!(clip(str_at(p, "createdate"), 40)));
                    row.insert("updated_at".into(), json!(clip(str_at(p, "hs_lastmodifieddate"), 40)));
                }
                "contacts" => {
                    row.insert("first_name".into(), json!(clip(str_at(p, "firstname"), 120)));
                    row.insert("last_name".into(), json!(clip(str_at(p, "lastname"), 120)));
                    row.insert("email".into(), json!(clip(str_at(p, "email"), 200)));
                    row.insert("phone".into(), json!(clip(str_at(p, "phone"), 80)));
                    row.insert("title".into(), json!(clip(str_at(p, "jobtitle"), 200)));
                    row.insert("company".into(), json!(clip(str_at(p, "company"), 200)));
                    row.insert("lifecycle_stage".into(), json!(clip(str_at(p, "lifecyclestage"), 120)));
                    row.insert("lead_status".into(), json!(clip(str_at(p, "hs_lead_status"), 120)));
                    row.insert("created_at".into(), json!(clip(str_at(p, "createdate"), 40)));
                    row.insert("updated_at".into(), json!(clip(str_at(p, "lastmodifieddate"), 40)));
                }
                _ => {
                    let stage_id = str_at(p, "dealstage");
                    let pipeline_id = str_at(p, "pipeline");
                    let (pipeline_label, stage_label) = stages
                        .get(stage_id)
                        .cloned()
                        .unwrap_or_else(|| (pipeline_id.to_string(), stage_id.to_string()));
                    row.insert("name".into(), json!(clip(str_at(p, "dealname"), 300)));
                    row.insert("stage".into(), json!(clip(&stage_label, 120)));
                    row.insert("stage_id".into(), json!(clip(stage_id, 120)));
                    row.insert("pipeline".into(), json!(clip(&pipeline_label, 120)));
                    row.insert("amount".into(), num_or_text(&p["amount"]));
                    row.insert("close_date".into(), json!(clip(str_at(p, "closedate"), 40)));
                    row.insert("deal_type".into(), json!(clip(str_at(p, "dealtype"), 120)));
                    row.insert("owner_id".into(), json!(clip(str_at(p, "hubspot_owner_id"), 60)));
                    row.insert("created_at".into(), json!(clip(str_at(p, "createdate"), 40)));
                    row.insert("updated_at".into(), json!(clip(str_at(p, "hs_lastmodifieddate"), 40)));
                    row.insert("probability".into(), num_or_text(&p["hs_deal_stage_probability"]));
                }
            }
            rows.push(row);
        }
        after = reply["paging"]["next"]["after"].as_str().unwrap_or("").to_string();
        if after.is_empty() || rows.len() >= MAX_ROWS {
            break;
        }
    }
    let description = match object {
        "companies" => "HubSpot companies: one record per company, newest first. Read only.",
        "contacts" => "HubSpot contacts: one record per contact, newest first. Read only.",
        _ => "HubSpot deals: one record per deal with its stage, newest first. Read only.",
    };
    Ok(simple_pulled(&fields, rows, "id", description))
}

// ---------- Salesforce ----------

const SALESFORCE_VERSION: &str = "v68.0";

fn salesforce_base(raw: &str) -> Outcome<String> {
    let parsed = reqwest::Url::parse(raw.trim())
        .map_err(|_| Error::bad("Enter the Salesforce instance URL, such as https://yourorg.my.salesforce.com."))?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !(parsed.path().is_empty() || parsed.path() == "/")
    {
        return Err(Error::bad("Enter only the Salesforce instance URL, such as https://yourorg.my.salesforce.com."));
    }
    if parsed.port().is_some_and(|p| p != 443) {
        return Err(Error::bad("Use the Salesforce instance URL on port 443."));
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let is_sf = host.ends_with(".my.salesforce.com")
        || (host.ends_with(".salesforce.com") && !matches!(host.as_str(), "login.salesforce.com" | "test.salesforce.com"));
    let labels_ok = host.len() <= 253
        && host.split('.').all(|l| {
            !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    if !is_sf || !labels_ok {
        return Err(Error::bad("Use the Salesforce instance URL from your org, ending in .my.salesforce.com or .salesforce.com."));
    }
    Ok(format!("https://{host}"))
}

async fn salesforce_call(base: &str, token: &str, path: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("{base}{path}"));
    call("Salesforce", &url, internal, Auth::Bearer(token), reqwest::Method::GET, None, &[]).await
}

fn salesforce_query_path(soql: &str) -> String {
    format!("/services/data/{SALESFORCE_VERSION}/query?q={}", percent_encode(soql))
}

const SF_ACCOUNT_SOQL: &str = "SELECT Id, Name, Type, Industry, Website, Phone, BillingCity, BillingCountry, AnnualRevenue, NumberOfEmployees, OwnerId, CreatedDate, LastModifiedDate FROM Account ORDER BY LastModifiedDate DESC LIMIT 200";
const SF_OPPORTUNITY_SOQL: &str = "SELECT Id, Name, AccountId, StageName, Amount, CloseDate, Probability, Type, LeadSource, OwnerId, CreatedDate, LastModifiedDate FROM Opportunity ORDER BY LastModifiedDate DESC LIMIT 200";
const SF_CONTACT_SOQL: &str = "SELECT Id, FirstName, LastName, Email, Phone, Title, AccountId, OwnerId, CreatedDate, LastModifiedDate FROM Contact ORDER BY LastModifiedDate DESC LIMIT 200";

const SF_ACCOUNT_FIELDS: [&str; 13] =
    ["id", "name", "type", "industry", "website", "phone", "billing_city", "billing_country", "annual_revenue", "employees", "owner_id", "created_at", "updated_at"];
const SF_OPPORTUNITY_FIELDS: [&str; 12] =
    ["id", "name", "account_id", "stage", "amount", "close_date", "probability", "type", "lead_source", "owner_id", "created_at", "updated_at"];
const SF_CONTACT_FIELDS: [&str; 10] =
    ["id", "first_name", "last_name", "email", "phone", "title", "account_id", "owner_id", "created_at", "updated_at"];

async fn check_salesforce(base: &str, token: &str) -> Result<String, CError> {
    let reply = salesforce_call(base, token, &salesforce_query_path("SELECT Id FROM Account LIMIT 1")).await?;
    if !reply["records"].is_array() {
        return Err(CError::Refused(key_refused("Salesforce")));
    }
    Ok(base.trim_start_matches("https://").to_string())
}

async fn pull_salesforce(base: &str, token: &str, object: &str) -> Result<Pulled, CError> {
    let (soql, fields): (&str, Vec<&str>) = match object {
        "Account" => (SF_ACCOUNT_SOQL, SF_ACCOUNT_FIELDS.to_vec()),
        "Opportunity" => (SF_OPPORTUNITY_SOQL, SF_OPPORTUNITY_FIELDS.to_vec()),
        "Contact" => (SF_CONTACT_SOQL, SF_CONTACT_FIELDS.to_vec()),
        _ => return Err(CError::Refused("Choose Account, Opportunity or Contact from the list.".into())),
    };
    let reply = salesforce_call(base, token, &salesforce_query_path(soql)).await?;
    let mut rows = Vec::new();
    for rec in reply["records"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let Some(id) = rec["Id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
            continue;
        };
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        match object {
            "Account" => {
                row.insert("name".into(), json!(clip(str_at(rec, "Name"), 300)));
                row.insert("type".into(), json!(clip(str_at(rec, "Type"), 120)));
                row.insert("industry".into(), json!(clip(str_at(rec, "Industry"), 120)));
                row.insert("website".into(), json!(clip(str_at(rec, "Website"), 200)));
                row.insert("phone".into(), json!(clip(str_at(rec, "Phone"), 80)));
                row.insert("billing_city".into(), json!(clip(str_at(rec, "BillingCity"), 120)));
                row.insert("billing_country".into(), json!(clip(str_at(rec, "BillingCountry"), 120)));
                row.insert("annual_revenue".into(), num_or_text(&rec["AnnualRevenue"]));
                row.insert("employees".into(), num_or_text(&rec["NumberOfEmployees"]));
                row.insert("owner_id".into(), json!(clip(str_at(rec, "OwnerId"), 60)));
                row.insert("created_at".into(), json!(clip(str_at(rec, "CreatedDate"), 40)));
                row.insert("updated_at".into(), json!(clip(str_at(rec, "LastModifiedDate"), 40)));
            }
            "Opportunity" => {
                row.insert("name".into(), json!(clip(str_at(rec, "Name"), 300)));
                row.insert("account_id".into(), json!(clip(str_at(rec, "AccountId"), 60)));
                row.insert("stage".into(), json!(clip(str_at(rec, "StageName"), 120)));
                row.insert("amount".into(), num_or_text(&rec["Amount"]));
                row.insert("close_date".into(), json!(clip(str_at(rec, "CloseDate"), 40)));
                row.insert("probability".into(), num_or_text(&rec["Probability"]));
                row.insert("type".into(), json!(clip(str_at(rec, "Type"), 120)));
                row.insert("lead_source".into(), json!(clip(str_at(rec, "LeadSource"), 120)));
                row.insert("owner_id".into(), json!(clip(str_at(rec, "OwnerId"), 60)));
                row.insert("created_at".into(), json!(clip(str_at(rec, "CreatedDate"), 40)));
                row.insert("updated_at".into(), json!(clip(str_at(rec, "LastModifiedDate"), 40)));
            }
            _ => {
                row.insert("first_name".into(), json!(clip(str_at(rec, "FirstName"), 120)));
                row.insert("last_name".into(), json!(clip(str_at(rec, "LastName"), 120)));
                row.insert("email".into(), json!(clip(str_at(rec, "Email"), 200)));
                row.insert("phone".into(), json!(clip(str_at(rec, "Phone"), 80)));
                row.insert("title".into(), json!(clip(str_at(rec, "Title"), 200)));
                row.insert("account_id".into(), json!(clip(str_at(rec, "AccountId"), 60)));
                row.insert("owner_id".into(), json!(clip(str_at(rec, "OwnerId"), 60)));
                row.insert("created_at".into(), json!(clip(str_at(rec, "CreatedDate"), 40)));
                row.insert("updated_at".into(), json!(clip(str_at(rec, "LastModifiedDate"), 40)));
            }
        }
        rows.push(row);
    }
    let description = match object {
        "Account" => "Salesforce accounts: one record per account. Read only.",
        "Opportunity" => "Salesforce opportunities: one record per opportunity with its stage and amount. Read only.",
        _ => "Salesforce contacts: one record per contact. Read only.",
    };
    Ok(simple_pulled(&fields, rows, "id", description))
}

// ---------- Zendesk ----------

fn zendesk_subdomain(raw: &str) -> Outcome<String> {
    let sub = raw.trim().to_ascii_lowercase();
    let ok = (1..=63).contains(&sub.len())
        && !sub.starts_with('-')
        && !sub.ends_with('-')
        && sub.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok {
        return Err(Error::bad("Enter the Zendesk subdomain only, such as acme from acme.zendesk.com."));
    }
    Ok(sub)
}

fn zendesk_email(raw: &str) -> Outcome<String> {
    let email = raw.trim().to_string();
    let ok = email.len() <= 200
        && email.bytes().all(|b| b.is_ascii_graphic())
        && email.split_once('@').is_some_and(|(u, d)| !u.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.'));
    if !ok {
        return Err(Error::bad("Enter the Zendesk agent email that owns the API token."));
    }
    Ok(email)
}

async fn zendesk_call(sub: &str, email: &str, token: &str, path: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://{sub}.zendesk.com{path}"));
    let user = format!("{email}/token");
    call("Zendesk", &url, internal, Auth::Basic(&user, token), reqwest::Method::GET, None, &[]).await
}

async fn check_zendesk(sub: &str, email: &str, token: &str) -> Result<String, CError> {
    let reply = zendesk_call(sub, email, token, "/api/v2/users/me.json").await?;
    let label = str_at(&reply["user"], "name");
    Ok(clip(if label.is_empty() { email } else { label }, 80))
}

async fn pull_zendesk(sub: &str, email: &str, token: &str) -> Result<Pulled, CError> {
    let base = format!("https://{sub}.zendesk.com");
    let reply = zendesk_call(sub, email, token, "/api/v2/tickets.json?per_page=100&sort_by=updated_at&sort_order=desc").await?;
    let mut rows = Vec::new();
    for t in reply["tickets"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let id = match &t["id"] {
            Value::Number(n) => n.to_string(),
            Value::String(s) if !s.is_empty() && s.len() <= 40 => s.clone(),
            _ => continue,
        };
        let raw_url = str_at(t, "url");
        let url = if raw_url.starts_with(&format!("{base}/api/v2/tickets/")) { raw_url.to_string() } else { String::new() };
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("subject".into(), json!(clip(str_at(t, "subject"), 400)));
        row.insert("status".into(), json!(clip(str_at(t, "status"), 40)));
        row.insert("priority".into(), json!(clip(str_at(t, "priority"), 40)));
        row.insert("type".into(), json!(clip(str_at(t, "type"), 40)));
        row.insert("requester_id".into(), json!(t["requester_id"].as_i64().map(|n| n.to_string()).unwrap_or_default()));
        row.insert("assignee_id".into(), json!(t["assignee_id"].as_i64().map(|n| n.to_string()).unwrap_or_default()));
        row.insert("group_id".into(), json!(t["group_id"].as_i64().map(|n| n.to_string()).unwrap_or_default()));
        row.insert("organization_id".into(), json!(t["organization_id"].as_i64().map(|n| n.to_string()).unwrap_or_default()));
        row.insert("created_at".into(), json!(clip(str_at(t, "created_at"), 40)));
        row.insert("updated_at".into(), json!(clip(str_at(t, "updated_at"), 40)));
        row.insert("tags".into(), json!(joined(&t["tags"], 1000)));
        row.insert("url".into(), json!(url));
        row.insert("via_channel".into(), json!(clip(str_at(&t["via"], "channel"), 40)));
        rows.push(row);
    }
    let fields = [
        "id", "subject", "status", "priority", "type", "requester_id", "assignee_id", "group_id",
        "organization_id", "created_at", "updated_at", "tags", "url", "via_channel",
    ];
    Ok(simple_pulled(&fields, rows, "id", "Zendesk tickets: one record per ticket, most recently updated first. Read only."))
}

// ---------- Intercom ----------

const INTERCOM_VERSION: &str = "2.19";

async fn intercom_call(token: &str, path: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://api.intercom.io{path}"));
    call("Intercom", &url, internal, Auth::Bearer(token), reqwest::Method::GET, None, &[("Intercom-Version", INTERCOM_VERSION)]).await
}

async fn check_intercom(token: &str) -> Result<String, CError> {
    intercom_call(token, "/conversations?per_page=1").await?;
    Ok("Intercom".into())
}

async fn pull_intercom(token: &str) -> Result<Pulled, CError> {
    let reply = intercom_call(token, "/conversations?per_page=100").await?;
    let mut rows = Vec::new();
    for c in reply["conversations"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let Some(id) = c["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
            continue;
        };
        let source = &c["source"];
        let raw_url = str_at(source, "url");
        let url = if raw_url.starts_with("https://") { clip(raw_url, 300) } else { String::new() };
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("title".into(), json!(clip(str_at(c, "title"), 300)));
        row.insert("state".into(), json!(clip(str_at(c, "state"), 40)));
        row.insert("created_at".into(), json!(iso_of(&c["created_at"])));
        row.insert("updated_at".into(), json!(iso_of(&c["updated_at"])));
        row.insert("source_type".into(), json!(clip(str_at(source, "type"), 60)));
        row.insert("source_subject".into(), json!(clip(str_at(source, "subject"), 300)));
        row.insert("source_body".into(), json!(clip(str_at(source, "body"), MAX_TEXT)));
        row.insert("author_name".into(), json!(clip(str_at(&source["author"], "name"), 120)));
        row.insert("author_email".into(), json!(clip(str_at(&source["author"], "email"), 200)));
        row.insert("assignee_id".into(), json!(match &c["admin_assignee_id"] {
            Value::String(s) => clip(s, 60),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }));
        row.insert("team_id".into(), json!(match &c["team_assignee_id"] {
            Value::String(s) => clip(s, 60),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }));
        row.insert("tags".into(), json!(joined(&c["tags"], 500)));
        row.insert("url".into(), json!(url));
        rows.push(row);
    }
    let fields = [
        "id", "title", "state", "created_at", "updated_at", "source_type", "source_subject", "source_body",
        "author_name", "author_email", "assignee_id", "team_id", "tags", "url",
    ];
    Ok(simple_pulled(&fields, rows, "id", "Intercom conversations: one record per conversation, newest first. Read only."))
}

// ---------- Stripe ----------

const STRIPE_VERSION: &str = "2026-12-16.endive";

async fn stripe_call(token: &str, path: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://api.stripe.com{path}"));
    call("Stripe", &url, internal, Auth::Bearer(token), reqwest::Method::GET, None, &[("Stripe-Version", STRIPE_VERSION)]).await
}

async fn check_stripe(token: &str) -> Result<String, CError> {
    stripe_call(token, "/v1/customers?limit=1").await?;
    Ok("Stripe".into())
}

async fn pull_stripe(token: &str, object: &str) -> Result<Pulled, CError> {
    match object {
        "customers" => {
            let reply = stripe_call(token, "/v1/customers?limit=100").await?;
            let mut rows = Vec::new();
            for c in reply["data"].as_array().into_iter().flatten() {
                if rows.len() >= MAX_ROWS {
                    break;
                }
                let Some(id) = c["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
                    continue;
                };
                let mut row = Map::new();
                row.insert("id".into(), json!(id));
                row.insert("name".into(), json!(clip(str_at(c, "name"), 200)));
                row.insert("email".into(), json!(clip(str_at(c, "email"), 200)));
                row.insert("phone".into(), json!(clip(str_at(c, "phone"), 80)));
                row.insert("description".into(), json!(clip(str_at(c, "description"), 500)));
                row.insert("currency".into(), json!(clip(str_at(c, "currency"), 20)));
                row.insert("created_at".into(), json!(iso_of(&c["created"])));
                row.insert("delinquent".into(), json!(c["delinquent"] == true));
                row.insert("livemode".into(), json!(c["livemode"] == true));
                rows.push(row);
            }
            let fields = ["id", "name", "email", "phone", "description", "currency", "created_at", "delinquent", "livemode"];
            Ok(simple_pulled(&fields, rows, "id", "Stripe customers: one record per customer, newest first. Read only."))
        }
        "subscriptions" => {
            let reply = stripe_call(token, "/v1/subscriptions?limit=100&status=all").await?;
            let mut rows = Vec::new();
            for s in reply["data"].as_array().into_iter().flatten() {
                if rows.len() >= MAX_ROWS {
                    break;
                }
                let Some(id) = s["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
                    continue;
                };
                let item = &s["items"]["data"][0];
                let price = if item["price"].is_object() { &item["price"] } else { &item["plan"] };
                let unit = price["unit_amount"].as_i64().or_else(|| price["amount"].as_i64());
                let amount = unit.map(|n| json!(n as f64 / 100.0)).unwrap_or(Value::Null);
                let period_start = s["current_period_start"].as_i64().or_else(|| item["current_period_start"].as_i64());
                let period_end = s["current_period_end"].as_i64().or_else(|| item["current_period_end"].as_i64());
                let mut row = Map::new();
                row.insert("id".into(), json!(id));
                row.insert("customer_id".into(), json!(clip(str_at(s, "customer"), 100)));
                row.insert("status".into(), json!(clip(str_at(s, "status"), 40)));
                row.insert("currency".into(), json!(clip(str_at(s, "currency"), 20)));
                row.insert("amount".into(), amount);
                row.insert("interval".into(), json!(clip(str_at(price, "interval"), 20)));
                row.insert("quantity".into(), num_or_text(&item["quantity"]));
                row.insert("created_at".into(), json!(iso_of(&s["created"])));
                row.insert("current_period_start".into(), json!(period_start.map(iso_secs).unwrap_or_default()));
                row.insert("current_period_end".into(), json!(period_end.map(iso_secs).unwrap_or_default()));
                row.insert("cancel_at_period_end".into(), json!(s["cancel_at_period_end"] == true));
                rows.push(row);
            }
            let fields = [
                "id", "customer_id", "status", "currency", "amount", "interval", "quantity", "created_at",
                "current_period_start", "current_period_end", "cancel_at_period_end",
            ];
            Ok(simple_pulled(&fields, rows, "id", "Stripe subscriptions: one record per subscription with status and amount. Read only."))
        }
        _ => Err(CError::Refused("Choose customers or subscriptions from the list.".into())),
    }
}

// ---------- Linear ----------

async fn linear_call(token: &str, query: &str, variables: Value) -> Result<Value, CError> {
    let (url, internal) = endpoint("https://api.linear.app/graphql");
    let reply = call(
        "Linear",
        &url,
        internal,
        Auth::Raw(token),
        reqwest::Method::POST,
        Some(&json!({"query": query, "variables": variables})),
        &[],
    )
    .await?;
    if let Some(first) = reply["errors"].as_array().and_then(|e| e.first()) {
        let code = first["extensions"]["code"].as_str().unwrap_or("").to_ascii_uppercase();
        return Err(CError::Refused(match code.as_str() {
            "AUTHENTICATION_ERROR" | "FORBIDDEN" | "UNAUTHENTICATED" => key_refused("Linear"),
            "RATELIMITED" | "RATE_LIMITED" => "Linear is limiting requests. Try again in a minute.".into(),
            "" => "Linear could not answer the request. Try again later.".into(),
            other => format!("Linear could not answer the request ({}). Try again later.", clip(&other.to_ascii_lowercase(), 40)),
        }));
    }
    Ok(reply["data"].clone())
}

async fn check_linear(token: &str) -> Result<String, CError> {
    let data = linear_call(token, "query Viewer { viewer { id name email } }", json!({})).await?;
    let viewer = &data["viewer"];
    if viewer.is_null() {
        return Err(CError::Refused(key_refused("Linear")));
    }
    Ok(clip(if !str_at(viewer, "name").is_empty() { str_at(viewer, "name") } else { str_at(viewer, "email") }, 80))
}

const LINEAR_ISSUES_QUERY: &str = "query Issues($first: Int, $after: String, $team: ID) { issues(first: $first, after: $after, filter: { team: { id: { eq: $team } } }) { nodes { id identifier title description priority priorityLabel estimate url createdAt updatedAt completedAt state { name } team { name } assignee { name } project { name } labels { nodes { name } } } pageInfo { hasNextPage endCursor } } }";

/// Linear's priority numbers as the words its own interface shows.
fn linear_priority(issue: &Value) -> Value {
    let label = str_at(issue, "priorityLabel").trim();
    if !label.is_empty() {
        return json!(clip(label, 40));
    }
    match issue["priority"].as_i64() {
        Some(1) => json!("Urgent"),
        Some(2) => json!("High"),
        Some(3) => json!("Medium"),
        Some(4) => json!("Low"),
        Some(0) => json!("No priority"),
        _ => num_or_text(&issue["priority"]),
    }
}

/// The teams in the workspace, for the team picker.
pub async fn linear_teams(db: &Database, user: i64) -> Reply {
    let body = credential(db, user, "linear").await?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    let data = linear_call(str_at(&body, "token"), "query Teams { teams(first: 100) { nodes { id name key } } }", json!({}))
        .await
        .map_err(refused)?;
    let teams: Vec<Value> = data["teams"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let id = str_at(t, "id");
            if id.is_empty() || id.len() > 80 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                return None;
            }
            Some(json!({"id": id, "name": clip(str_at(t, "name"), 80), "key": clip(str_at(t, "key"), 20)}))
        })
        .take(100)
        .collect();
    Ok(Json(json!({"teams": teams})))
}

async fn pull_linear(token: &str, team: Option<&str>) -> Result<Pulled, CError> {
    let mut rows = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..2 {
        let mut vars = match &after {
            Some(cursor) => json!({"first": 100, "after": cursor}),
            None => json!({"first": 100}),
        };
        if let Some(team) = team {
            vars["team"] = json!(team);
        }
        let data = linear_call(token, LINEAR_ISSUES_QUERY, vars).await?;
        for issue in data["issues"]["nodes"].as_array().into_iter().flatten() {
            if rows.len() >= MAX_ROWS {
                break;
            }
            let Some(id) = issue["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
                continue;
            };
            let labels = joined(&issue["labels"]["nodes"], 1000);
            let mut row = Map::new();
            row.insert("id".into(), json!(id));
            row.insert("identifier".into(), json!(clip(str_at(issue, "identifier"), 60)));
            row.insert("title".into(), json!(clip(str_at(issue, "title"), 400)));
            row.insert("description".into(), json!(clip(str_at(issue, "description"), MAX_TEXT)));
            row.insert("state".into(), json!(clip(str_at(&issue["state"], "name"), 120)));
            row.insert("team".into(), json!(clip(str_at(&issue["team"], "name"), 120)));
            row.insert("assignee".into(), json!(clip(str_at(&issue["assignee"], "name"), 120)));
            row.insert("project".into(), json!(clip(str_at(&issue["project"], "name"), 120)));
            row.insert("labels".into(), json!(labels));
            row.insert("priority".into(), linear_priority(issue));
            row.insert("estimate".into(), num_or_text(&issue["estimate"]));
            row.insert("created_at".into(), json!(clip(str_at(issue, "createdAt"), 40)));
            row.insert("updated_at".into(), json!(clip(str_at(issue, "updatedAt"), 40)));
            row.insert("completed_at".into(), json!(clip(str_at(issue, "completedAt"), 40)));
            row.insert("url".into(), json!(clip(str_at(issue, "url"), 300)));
            rows.push(row);
        }
        let more = data["issues"]["pageInfo"]["hasNextPage"] == true;
        let cursor = str_at(&data["issues"]["pageInfo"], "endCursor").to_string();
        if !more || cursor.is_empty() || rows.len() >= MAX_ROWS {
            break;
        }
        after = Some(cursor);
    }
    let fields = [
        "id", "identifier", "title", "description", "state", "team", "assignee", "project", "labels",
        "priority", "estimate", "created_at", "updated_at", "completed_at", "url",
    ];
    Ok(simple_pulled(&fields, rows, "id", "Linear issues: one record per issue, most recently created first. Read only."))
}

// ---------- Notion ----------

const NOTION_VERSION: &str = "2026-12-01";

fn notion_id(raw: &str) -> Option<String> {
    let s = raw.trim().to_ascii_lowercase();
    let compact = s.replace('-', "");
    if compact.len() == 32 && compact.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(s)
    } else {
        None
    }
}

async fn notion_call(token: &str, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://api.notion.com{path}"));
    call("Notion", &url, internal, Auth::Bearer(token), method, body, &[("Notion-Version", NOTION_VERSION)]).await
}

async fn check_notion(token: &str) -> Result<String, CError> {
    let reply = notion_call(token, reqwest::Method::GET, "/v1/users/me", None).await?;
    let name = str_at(&reply, "name");
    let owner = str_at(&reply["bot"]["owner"]["user"], "name");
    let label = if !name.is_empty() { name } else if !owner.is_empty() { owner } else { "Notion" };
    Ok(clip(label, 80))
}

fn notion_prop(p: &Value) -> Value {
    let kind = str_at(p, "type");
    let v = &p[kind];
    match kind {
        "title" | "rich_text" => json!(clip(
            &v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["plain_text"].as_str())
                .collect::<Vec<_>>()
                .join(""),
            MAX_TEXT
        )),
        "number" => match &p["number"] {
            Value::Null => Value::Null,
            other => other.clone(),
        },
        "select" | "status" => json!(clip(str_at(v, "name"), 200)),
        "multi_select" => json!(clip(
            &v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["name"].as_str())
                .collect::<Vec<_>>()
                .join(", "),
            1000
        )),
        "date" => json!(clip(str_at(v, "start"), 40)),
        "checkbox" => json!(p["checkbox"] == true),
        "url" | "email" | "phone_number" => json!(clip(v.as_str().unwrap_or(""), 500)),
        "people" => json!(clip(
            &v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["name"].as_str())
                .collect::<Vec<_>>()
                .join(", "),
            1000
        )),
        "relation" => json!(clip(
            &v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["id"].as_str())
                .collect::<Vec<_>>()
                .join(", "),
            1000
        )),
        "formula" => match v["type"].as_str() {
            Some("string") => json!(clip(str_at(v, "string"), 1000)),
            Some("number") => scalar(&v["number"]),
            Some("boolean") => json!(v["boolean"] == true),
            Some("date") => json!(clip(str_at(&v["date"], "start"), 40)),
            _ => Value::Null,
        },
        "rollup" => match v["type"].as_str() {
            Some("number") => scalar(&v["number"]),
            Some("string") => json!(clip(str_at(v, "string"), 1000)),
            Some("date") => json!(clip(str_at(&v["date"], "start"), 40)),
            _ => json!(clip(&v.to_string(), 1000)),
        },
        "created_time" | "last_edited_time" => json!(clip(str_at(p, kind), 40)),
        "unique_id" => {
            let prefix = str_at(v, "prefix");
            let number = v["number"].as_i64().map(|n| n.to_string()).unwrap_or_default();
            json!(if prefix.is_empty() { number } else { format!("{prefix}-{number}") })
        }
        _ => json!(clip(&p[kind].to_string(), 1000)),
    }
}

async fn pull_notion(token: &str, database_id: &str) -> Result<Pulled, CError> {
    let db = notion_call(token, reqwest::Method::GET, &format!("/v1/databases/{database_id}"), None).await?;
    let ds = db["data_sources"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|d| d["id"].as_str())
        .and_then(notion_id)
        .ok_or_else(|| CError::Refused("That Notion database has no data source. Share the database with your integration and check the id.".into()))?;
    let mut pages: Vec<Value> = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..2 {
        let body = match &cursor {
            Some(c) => json!({"page_size": 100, "start_cursor": c}),
            None => json!({"page_size": 100}),
        };
        let reply = notion_call(token, reqwest::Method::POST, &format!("/v1/data_sources/{ds}/query"), Some(&body)).await?;
        for p in reply["results"].as_array().into_iter().flatten() {
            if pages.len() >= MAX_ROWS {
                break;
            }
            pages.push(p.clone());
        }
        let more = reply["has_more"] == true;
        let next = str_at(&reply, "next_cursor").to_string();
        if !more || next.is_empty() || pages.len() >= MAX_ROWS {
            break;
        }
        cursor = Some(next);
    }
    let mut prop_names: Vec<String> = Vec::new();
    for p in &pages {
        for k in p["properties"].as_object().into_iter().flat_map(|m| m.keys()) {
            if !prop_names.contains(k) {
                prop_names.push(k.clone());
            }
        }
    }
    let mut columns = vec!["id".to_string(), "created_time".to_string(), "last_edited_time".to_string(), "url".to_string()];
    columns.extend(prop_names);
    let (pairs, labels) = column_map(&columns, MAX_FIELDS);
    let mut rows = Vec::new();
    for p in &pages {
        let mut row = Map::new();
        for (orig, name) in &pairs {
            let value = match orig.as_str() {
                "id" => json!(clip(str_at(p, "id"), 100)),
                "created_time" => json!(clip(str_at(p, "created_time"), 40)),
                "last_edited_time" => json!(clip(str_at(p, "last_edited_time"), 40)),
                "url" => json!(clip(str_at(p, "url"), 300)),
                _ => p["properties"].get(orig).map(notion_prop).unwrap_or(Value::Null),
            };
            row.insert(name.clone(), value);
        }
        if !str_at(p, "id").is_empty() {
            rows.push(row);
        }
    }
    let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
    let key = if fields.iter().any(|f| f == "id") { "id".to_string() } else { pick_key(&mut fields, &mut rows) };
    Ok(Pulled {
        fields,
        rows,
        key,
        description: "Notion database rows: one record per page in the database. Read only.".into(),
        labels,
    })
}

// ---------- Airtable ----------

fn airtable_base_id(raw: &str) -> Outcome<String> {
    let s = raw.trim().to_string();
    let ok = (13..=23).contains(&s.len()) && s.starts_with("app") && s[3..].bytes().all(|b| b.is_ascii_alphanumeric());
    if !ok {
        return Err(Error::bad("Enter the Airtable base id, which starts with app."));
    }
    Ok(s)
}

fn airtable_table(raw: &str) -> Outcome<String> {
    let s = raw.trim().to_string();
    let ok = (1..=64).contains(&s.len())
        && s != "."
        && s != ".."
        && !s.contains('/')
        && !s.contains('\\')
        && !s.chars().any(char::is_control);
    if !ok {
        return Err(Error::bad("Enter the Airtable table name or id."));
    }
    Ok(s)
}

async fn airtable_call(token: &str, path: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://api.airtable.com{path}"));
    call("Airtable", &url, internal, Auth::Bearer(token), reqwest::Method::GET, None, &[]).await
}

async fn check_airtable(token: &str) -> Result<String, CError> {
    let reply = airtable_call(token, "/v0/meta/whoami").await?;
    let email = str_at(&reply, "email");
    let id = str_at(&reply, "id");
    Ok(clip(if !email.is_empty() { email } else if !id.is_empty() { id } else { "Airtable" }, 80))
}

async fn pull_airtable(token: &str, base_id: &str, table: &str) -> Result<Pulled, CError> {
    let mut records: Vec<Value> = Vec::new();
    let mut offset = String::new();
    for _ in 0..2 {
        let mut path = format!("/v0/{base_id}/{}?maxRecords={MAX_ROWS}&pageSize=100", percent_encode(table));
        if !offset.is_empty() {
            path.push_str(&format!("&offset={}", percent_encode(&offset)));
        }
        let reply = airtable_call(token, &path).await?;
        for r in reply["records"].as_array().into_iter().flatten() {
            if records.len() >= MAX_ROWS {
                break;
            }
            records.push(r.clone());
        }
        offset = str_at(&reply, "offset").to_string();
        if offset.is_empty() || records.len() >= MAX_ROWS {
            break;
        }
    }
    let mut field_names: Vec<String> = Vec::new();
    for r in &records {
        for k in r["fields"].as_object().into_iter().flat_map(|m| m.keys()) {
            if !field_names.contains(k) {
                field_names.push(k.clone());
            }
        }
    }
    let mut columns = vec!["id".to_string(), "created_time".to_string()];
    columns.extend(field_names);
    let (pairs, labels) = column_map(&columns, MAX_FIELDS);
    let mut rows = Vec::new();
    for r in &records {
        let Some(id) = r["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
            continue;
        };
        let mut row = Map::new();
        for (orig, name) in &pairs {
            let value = match orig.as_str() {
                "id" => json!(id),
                "created_time" => json!(clip(str_at(r, "createdTime"), 40)),
                _ => r["fields"].get(orig).map(scalar).unwrap_or(Value::Null),
            };
            row.insert(name.clone(), value);
        }
        rows.push(row);
    }
    let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
    let key = if fields.iter().any(|f| f == "id") { "id".to_string() } else { pick_key(&mut fields, &mut rows) };
    Ok(Pulled {
        fields,
        rows,
        key,
        description: "Airtable rows: one record per row in the table. Read only.".into(),
        labels,
    })
}

// ---------- BigQuery ----------

const OAUTH_URL: &str = "https://oauth2.googleapis.com/token";
const BQ_HOST: &str = "https://bigquery.googleapis.com";

pub(crate) fn b64url(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

pub(crate) fn b64_decode(text: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = text.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let val = |b: u8| -> Option<u32> {
        match b {
            b'A'..=b'Z' => Some((b - b'A') as u32),
            b'a'..=b'z' => Some((b - b'a' + 26) as u32),
            b'0'..=b'9' => Some((b - b'0' + 52) as u32),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        let mut pad = 0;
        for (i, b) in chunk.iter().enumerate() {
            if *b == b'=' {
                pad += 1;
            } else {
                n |= val(*b)? << (18 - 6 * i);
            }
        }
        if chunk.len() >= 2 {
            out.push((n >> 16) as u8);
        }
        if chunk.len() >= 3 && pad < 2 {
            out.push((n >> 8) as u8);
        }
        if chunk.len() >= 4 && pad < 1 {
            out.push(n as u8);
        }
    }
    Some(out)
}

pub(crate) fn pem_der(pem: &str) -> Option<Vec<u8>> {
    let start = pem.find("-----BEGIN PRIVATE KEY-----")? + "-----BEGIN PRIVATE KEY-----".len();
    let end = pem.find("-----END PRIVATE KEY-----")?;
    b64_decode(&pem[start..end])
}

struct ServiceAccount {
    project_id: String,
    client_email: String,
    private_key: String,
}

fn parse_service_account(raw: &str) -> Outcome<ServiceAccount> {
    let v: Value = serde_json::from_str(raw)
        .map_err(|_| Error::bad("Paste the full service account JSON key file."))?;
    let kind = str_at(&v, "type");
    let project_id = str_at(&v, "project_id").to_string();
    let client_email = str_at(&v, "client_email").to_string();
    let private_key = str_at(&v, "private_key").to_string();
    let project_ok = (6..=63).contains(&project_id.len())
        && project_id.starts_with(|c: char| c.is_ascii_lowercase())
        && project_id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !project_id.ends_with('-');
    let email_ok = client_email.len() <= 200
        && client_email.bytes().all(|b| b.is_ascii_graphic())
        && client_email.contains('@');
    if kind != "service_account" || !project_ok || !email_ok || pem_der(&private_key).is_none() {
        return Err(Error::bad("That is not a Google service account JSON key. Create a key for a service account with BigQuery read access."));
    }
    Ok(ServiceAccount { project_id, client_email, private_key })
}

async fn bq_token(sa: &ServiceAccount) -> Result<String, CError> {
    let now = Utc::now().timestamp();
    let header = b64url(br#"{"alg":"RS256","typ":"JWT"}"#);
    let claims = json!({
        "iss": sa.client_email,
        "scope": "https://www.googleapis.com/auth/bigquery.readonly",
        "aud": OAUTH_URL,
        "iat": now,
        "exp": now + 3600,
    });
    let claims = b64url(claims.to_string().as_bytes());
    let unsigned = format!("{header}.{claims}");
    let der = pem_der(&sa.private_key).ok_or_else(|| CError::Refused(key_refused("BigQuery")))?;
    let key = aws_lc_rs::signature::RsaKeyPair::from_pkcs8(&der)
        .map_err(|_| CError::Refused(key_refused("BigQuery")))?;
    let rng = aws_lc_rs::rand::SystemRandom::new();
    let mut sig = vec![0u8; key.public_modulus_len()];
    key.sign(&aws_lc_rs::signature::RSA_PKCS1_SHA256, &rng, unsigned.as_bytes(), &mut sig)
        .map_err(|_| CError::Refused(key_refused("BigQuery")))?;
    let assertion = format!("{unsigned}.{}", b64url(&sig));
    let (url, internal) = endpoint(OAUTH_URL);
    let reply = call_form(
        "BigQuery",
        &url,
        internal,
        &[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", assertion.as_str()),
        ],
    )
    .await?;
    reply["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| CError::Refused(key_refused("BigQuery")))
}

fn bq_ident(raw: &str) -> Outcome<String> {
    let s = raw.trim().to_string();
    let ok = (1..=128).contains(&s.len())
        && (s.as_bytes()[0].is_ascii_alphabetic() || s.as_bytes()[0] == b'_')
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if !ok {
        return Err(Error::bad("Enter a BigQuery dataset and table name with letters, digits and underscores."));
    }
    Ok(s)
}

async fn check_bigquery(sa: &ServiceAccount) -> Result<String, CError> {
    bq_token(sa).await?;
    Ok(clip(&sa.client_email, 80))
}

async fn pull_bigquery(sa: &ServiceAccount, dataset: &str, table: &str) -> Result<Pulled, CError> {
    let token = bq_token(sa).await?;
    let sql = format!("SELECT * FROM `{}.{}.{}` LIMIT {MAX_ROWS}", sa.project_id, dataset, table);
    let (url, internal) = endpoint(&format!("{BQ_HOST}/bigquery/v2/projects/{}/queries", sa.project_id));
    let reply = call(
        "BigQuery",
        &url,
        internal,
        Auth::Bearer(&token),
        reqwest::Method::POST,
        Some(&json!({"query": sql, "maxResults": MAX_ROWS, "timeoutMs": 10000, "useLegacySql": false})),
        &[],
    )
    .await?;
    if reply["errors"].as_array().is_some_and(|e| !e.is_empty()) {
        return Err(CError::Refused("BigQuery could not run the query. Check that the dataset and table exist and the service account can read them.".into()));
    }
    let schema_fields: Vec<String> = reply["schema"]["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["name"].as_str().map(str::to_string))
        .collect();
    let (pairs, labels) = column_map(&schema_fields, MAX_FIELDS - 1);
    let mut rows = Vec::new();
    for raw in reply["rows"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let cells = raw["f"].as_array();
        let mut row = Map::new();
        for (i, (_, name)) in pairs.iter().enumerate() {
            let cell = cells.and_then(|c| c.get(i)).map(|c| &c["v"]).unwrap_or(&Value::Null);
            let value = match cell {
                Value::Null => Value::Null,
                Value::String(s) => json!(clip(s, MAX_TEXT)),
                Value::Number(n) => json!(n),
                Value::Bool(b) => json!(b),
                other => json!(clip(&other.to_string(), MAX_TEXT)),
            };
            row.insert(name.clone(), value);
        }
        rows.push(row);
    }
    let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
    let key = pick_key(&mut fields, &mut rows);
    Ok(Pulled {
        fields,
        rows,
        key,
        description: "BigQuery rows: up to 200 rows from one table. Read only.".into(),
        labels,
    })
}

// ---------- PostHog ----------

const POSTHOG_HOGQL: &str = "SELECT event, count() AS events, count(DISTINCT distinct_id) AS people, min(timestamp) AS first_seen, max(timestamp) AS last_seen FROM events WHERE timestamp >= now() - INTERVAL 30 DAY GROUP BY event ORDER BY events DESC LIMIT 100";

/// One row per group (a company or other group type) seen in the last 30
/// days, from PostHog group analytics. Group type index 0 is companies.
fn posthog_group_hogql(index: &str) -> String {
    let column = format!("$group_{index}");
    format!(
        "SELECT {column} AS company, count() AS events, count(DISTINCT distinct_id) AS people, min(timestamp) AS first_seen, max(timestamp) AS last_seen FROM events WHERE timestamp >= now() - INTERVAL 30 DAY AND {column} IS NOT NULL GROUP BY {column} ORDER BY events DESC LIMIT 100"
    )
}

fn posthog_host(region: &str) -> Result<&'static str, CError> {
    match region {
        "us" => Ok("https://us.posthog.com"),
        "eu" => Ok("https://eu.posthog.com"),
        _ => Err(CError::Refused("Choose us or eu for the PostHog region.".into())),
    }
}

async fn posthog_call(token: &str, region: &str, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, CError> {
    let host = posthog_host(region)?;
    let (url, internal) = endpoint(&format!("{host}{path}"));
    call("PostHog", &url, internal, Auth::Bearer(token), method, body, &[]).await
}

async fn check_posthog(token: &str, region: &str) -> Result<String, CError> {
    let reply = posthog_call(token, region, reqwest::Method::GET, "/api/users/@me/", None).await?;
    let email = str_at(&reply, "email");
    let first = str_at(&reply, "first_name");
    Ok(clip(if !email.is_empty() { email } else if !first.is_empty() { first } else { "PostHog" }, 80))
}

/// The projects this key can read, for the project picker.
pub async fn posthog_projects(db: &Database, user: i64) -> Reply {
    let body = credential(db, user, "posthog").await?;
    let meta = db
        .transact(move |conn, _| Ok(connectors::meta_of(conn, user, "posthog")?.unwrap_or(Value::Null)))
        .await?;
    let region = if !str_at(&meta, "region").is_empty() { str_at(&meta, "region") } else { str_at(&body, "region") };
    let region = if region.is_empty() { "us" } else { region };
    let _slot = connectors::permit(user).await.map_err(refused)?;
    let reply = posthog_call(str_at(&body, "token"), region, reqwest::Method::GET, "/api/projects/", None)
        .await
        .map_err(refused)?;
    let list = reply["results"].as_array().or_else(|| reply.as_array()).cloned().unwrap_or_default();
    let projects: Vec<Value> = list
        .iter()
        .filter_map(|p| {
            let id = match &p["id"] {
                Value::Number(n) => n.as_i64().map(|x| x.to_string())?,
                Value::String(s) => s.trim().to_string(),
                _ => return None,
            };
            if !(1..=18).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let name = if !str_at(p, "name").is_empty() { str_at(p, "name") } else { &id };
            Some(json!({"id": id, "name": clip(name, 120)}))
        })
        .take(100)
        .collect();
    Ok(Json(json!({"projects": projects})))
}

async fn pull_posthog(token: &str, region: &str, project_id: &str, breakdown: &str, group_index: &str) -> Result<Pulled, CError> {
    let (hogql, description) = if breakdown == "group" {
        (
            posthog_group_hogql(group_index),
            format!("PostHog groups summary: one record per company or group (type {group_index}) in the last 30 days, with counts. Read only."),
        )
    } else {
        (
            POSTHOG_HOGQL.to_string(),
            "PostHog events summary: one record per event in the last 30 days, with counts. Read only.".into(),
        )
    };
    let reply = posthog_call(
        token,
        region,
        reqwest::Method::POST,
        &format!("/api/projects/{project_id}/query/"),
        Some(&json!({"query": {"kind": "HogQLQuery", "query": hogql}})),
    )
    .await?;
    let columns: Vec<String> = reply["columns"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c.as_str().map(str::to_string))
        .collect();
    let (pairs, labels) = column_map(&columns, MAX_FIELDS - 1);
    let mut rows = Vec::new();
    for raw in reply["results"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let cells = raw.as_array();
        let mut row = Map::new();
        for (i, (_, name)) in pairs.iter().enumerate() {
            let value = cells.and_then(|c| c.get(i)).map(scalar).unwrap_or(Value::Null);
            row.insert(name.clone(), value);
        }
        rows.push(row);
    }
    let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
    let key = pick_key(&mut fields, &mut rows);
    Ok(Pulled { fields, rows, key, description, labels })
}

// ---------- Gong ----------

async fn gong_call(access_key: &str, secret: &str, query: &str) -> Result<Value, CError> {
    let (url, internal) = endpoint(&format!("https://api.gong.io/v2/calls?{query}"));
    call("Gong", &url, internal, Auth::Basic(access_key, secret), reqwest::Method::GET, None, &[]).await
}

fn gong_range(from: DateTime<Utc>, to: DateTime<Utc>) -> String {
    format!(
        "fromDateTime={}&toDateTime={}",
        percent_encode(&from.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
        percent_encode(&to.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
    )
}

async fn check_gong(access_key: &str, secret: &str) -> Result<String, CError> {
    let now = Utc::now();
    gong_call(access_key, secret, &gong_range(now - ChronoDuration::days(1), now)).await?;
    Ok("Gong".into())
}

async fn pull_gong(access_key: &str, secret: &str) -> Result<Pulled, CError> {
    let now = Utc::now();
    let reply = gong_call(access_key, secret, &gong_range(now - ChronoDuration::days(30), now)).await?;
    let mut rows = Vec::new();
    for c in reply["calls"].as_array().into_iter().flatten() {
        if rows.len() >= MAX_ROWS {
            break;
        }
        let Some(id) = c["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
            continue;
        };
        let duration = c["duration"].as_f64().or_else(|| c["duration"].as_i64().map(|n| n as f64));
        let raw_url = str_at(c, "url");
        let url = if raw_url.starts_with("https://") { clip(raw_url, 300) } else { String::new() };
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("title".into(), json!(clip(str_at(c, "title"), 300)));
        row.insert("started".into(), json!(clip(str_at(c, "started"), 40)));
        row.insert("duration_minutes".into(), duration.map(|d| json!((d / 60.0 * 10.0).round() / 10.0)).unwrap_or(Value::Null));
        row.insert("direction".into(), json!(clip(str_at(c, "direction"), 40)));
        row.insert("primary_user_id".into(), json!(clip(str_at(c, "primaryUserId"), 60)));
        row.insert("language".into(), json!(clip(str_at(c, "language"), 40)));
        row.insert("url".into(), json!(url));
        rows.push(row);
    }
    let fields = ["id", "title", "started", "duration_minutes", "direction", "primary_user_id", "language", "url"];
    Ok(simple_pulled(&fields, rows, "id", "Gong calls: one record per call in the last 30 days. Read only."))
}

// ---------- origins and pulling ----------

fn origin_of(source: &str, body: &Value) -> Outcome<String> {
    if warehouses::is_source(source) {
        return warehouses::origin(source, body);
    }
    match source {
        "hubspot" => {
            let map = obj(body, &["object"])?;
            let object = plain_field(map, "object", 20)?;
            if !matches!(object.as_str(), "companies" | "contacts" | "deals") {
                return Err(Error::bad("Choose companies, contacts or deals from the list."));
            }
            Ok(format!("hubspot:{object}"))
        }
        "salesforce" => {
            let map = obj(body, &["object"])?;
            let object = plain_field(map, "object", 20)?;
            if !matches!(object.as_str(), "Account" | "Opportunity" | "Contact") {
                return Err(Error::bad("Choose Account, Opportunity or Contact from the list."));
            }
            Ok(format!("salesforce:{object}"))
        }
        "zendesk" => {
            obj(body, &[])?;
            Ok("zendesk".into())
        }
        "intercom" => {
            obj(body, &[])?;
            Ok("intercom".into())
        }
        "stripe" => {
            let map = obj(body, &["object"])?;
            let object = plain_field(map, "object", 20)?;
            if !matches!(object.as_str(), "customers" | "subscriptions") {
                return Err(Error::bad("Choose customers or subscriptions from the list."));
            }
            Ok(format!("stripe:{object}"))
        }
        "linear" => {
            let map = obj(body, &["team"])?;
            let team = map
                .get("team")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(|t| {
                    if t.len() <= 80 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                        Ok(t.to_string())
                    } else {
                        Err(Error::bad("Pick a team from the list."))
                    }
                })
                .transpose()?;
            Ok(match team {
                Some(team) => format!("linear:{team}"),
                None => "linear".into(),
            })
        }
        "notion" => {
            let map = obj(body, &["database_id"])?;
            let raw = plain_field(map, "database_id", 80)?;
            let id = notion_id(&raw).ok_or_else(|| Error::bad("Enter the Notion database id (a UUID)."))?;
            Ok(format!("notion:{id}"))
        }
        "airtable" => {
            let map = obj(body, &["base_id", "table"])?;
            let base = airtable_base_id(&plain_field(map, "base_id", 40)?)?;
            let table = airtable_table(&plain_field(map, "table", 80)?)?;
            Ok(format!("airtable:{base}/{table}"))
        }
        "mysql" => {
            let map = obj(body, &["table"])?;
            let table = plain_field(map, "table", 100)?;
            if table.len() > 64 || table.contains('\n') {
                return Err(Error::bad("Pick a table from the list."));
            }
            Ok(format!("mysql:{}", percent_encode(&table)))
        }
        "bigquery" => {
            let map = obj(body, &["dataset", "table"])?;
            let dataset = bq_ident(&plain_field(map, "dataset", 128)?)?;
            let table = bq_ident(&plain_field(map, "table", 128)?)?;
            Ok(format!("bigquery:{dataset}.{table}"))
        }
        "posthog" => {
            let map = obj(body, &["project_id", "breakdown", "group_index"])?;
            let raw = map
                .get("project_id")
                .and_then(|v| match v {
                    Value::String(s) => Some(s.trim().to_string()),
                    Value::Number(n) => n.as_i64().map(|x| x.to_string()),
                    _ => None,
                })
                .filter(|s| (1..=18).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()))
                .ok_or_else(|| Error::bad("Pick a PostHog project from the list."))?;
            let breakdown = map.get("breakdown").and_then(Value::as_str).unwrap_or("event").trim();
            if !matches!(breakdown, "event" | "group") {
                return Err(Error::bad("Choose events or companies and groups to summarize by."));
            }
            let index = match map.get("group_index") {
                None => "0",
                Some(Value::Number(n)) => match n.as_i64() {
                    Some(0) => "0",
                    Some(1) => "1",
                    Some(2) => "2",
                    Some(3) => "3",
                    Some(4) => "4",
                    _ => return Err(Error::bad("Group type index must be 0 to 4.")),
                },
                Some(Value::String(s)) => match s.trim() {
                    "0" => "0",
                    "1" => "1",
                    "2" => "2",
                    "3" => "3",
                    "4" => "4",
                    _ => return Err(Error::bad("Group type index must be 0 to 4.")),
                },
                Some(_) => return Err(Error::bad("Group type index must be 0 to 4.")),
            };
            if breakdown == "group" {
                Ok(format!("posthog:{raw}:group:{index}"))
            } else {
                Ok(format!("posthog:{raw}"))
            }
        }
        "gong" => {
            obj(body, &[])?;
            Ok("gong".into())
        }
        _ => Err(Error::missing()),
    }
}

async fn credential(db: &Database, user: i64, kind: &'static str) -> Outcome<Value> {
    db.transact(move |conn, _| {
        let body = connectors::load(conn, user, kind)?;
        body.ok_or_else(|| Error::bad_text(format!("{} is not connected in this workspace. Connect it first.", provider_name(kind))))
    })
    .await
}

async fn fetch_with(body: &Value, meta: &Value, kind: &str, origin: &str) -> Result<Pulled, CError> {
    if warehouses::is_source(kind) {
        return warehouses::fetch(kind, body, meta, origin).await;
    }
    match kind {
        "hubspot" => {
            let object = origin.strip_prefix("hubspot:").unwrap_or("");
            if !matches!(object, "companies" | "contacts" | "deals") {
                return Err(CError::Refused("Connect HubSpot again to pick an object.".into()));
            }
            pull_hubspot(str_at(body, "token"), object).await
        }
        "salesforce" => {
            let object = origin.strip_prefix("salesforce:").unwrap_or("");
            if !matches!(object, "Account" | "Opportunity" | "Contact") {
                return Err(CError::Refused("Connect Salesforce again to pick an object.".into()));
            }
            pull_salesforce(str_at(body, "instance_url"), str_at(body, "token"), object).await
        }
        "zendesk" => pull_zendesk(str_at(body, "subdomain"), str_at(body, "email"), str_at(body, "token")).await,
        "intercom" => pull_intercom(str_at(body, "token")).await,
        "stripe" => {
            let object = origin.strip_prefix("stripe:").unwrap_or("");
            if !matches!(object, "customers" | "subscriptions") {
                return Err(CError::Refused("Connect Stripe again to pick an object.".into()));
            }
            pull_stripe(str_at(body, "token"), object).await
        }
        "linear" => {
            let team = origin.strip_prefix("linear:").map(str::to_string);
            if team.as_deref().is_some_and(|t| t.is_empty() || t.len() > 80 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) {
                return Err(CError::Refused("Connect Linear again to pick a team.".into()));
            }
            pull_linear(str_at(body, "token"), team.as_deref()).await
        }
        "notion" => {
            let id = origin.strip_prefix("notion:").unwrap_or("");
            let id = notion_id(id).ok_or_else(|| CError::Refused("Connect Notion again to pick a database.".into()))?;
            pull_notion(str_at(body, "token"), &id).await
        }
        "airtable" => {
            let rest = origin.strip_prefix("airtable:").unwrap_or("");
            let (base, table) = rest.split_once('/').ok_or_else(|| CError::Refused("Connect Airtable again to pick a table.".into()))?;
            if airtable_base_id(base).is_err() || airtable_table(table).is_err() {
                return Err(CError::Refused("Connect Airtable again to pick a table.".into()));
            }
            pull_airtable(str_at(body, "token"), base, table).await
        }
        "mysql" => {
            let table = unpercent(origin.strip_prefix("mysql:").unwrap_or(""));
            if table.is_empty() || table.len() > 64 {
                return Err(CError::Refused("Connect MySQL again to pick a table.".into()));
            }
            let cfg = connectors::parse_my(body).map_err(|e| CError::Refused(e.message().to_string()))?;
            let (columns, raw_rows) = connectors::my_rows(&cfg, &table).await?;
            let (pairs, labels) = column_map(&columns, MAX_FIELDS - 1);
            let mut rows = Vec::new();
            for raw in raw_rows {
                let mut row = Map::new();
                for (orig, name) in &pairs {
                    row.insert(name.clone(), raw.get(orig).cloned().unwrap_or(Value::Null));
                }
                rows.push(row);
            }
            let mut fields: Vec<String> = pairs.iter().map(|(_, n)| n.clone()).collect();
            let key = pick_key(&mut fields, &mut rows);
            Ok(Pulled {
                fields,
                rows,
                key,
                description: "MySQL rows: up to 200 rows from one table, read in a read-only transaction. Read only.".into(),
                labels,
            })
        }
        "bigquery" => {
            let rest = origin.strip_prefix("bigquery:").unwrap_or("");
            let (dataset, table) = rest.split_once('.').ok_or_else(|| CError::Refused("Connect BigQuery again to pick a table.".into()))?;
            if bq_ident(dataset).is_err() || bq_ident(table).is_err() {
                return Err(CError::Refused("Connect BigQuery again to pick a table.".into()));
            }
            let sa = parse_service_account(str_at(body, "service_account"))
                .map_err(|e| CError::Refused(e.message().to_string()))?;
            pull_bigquery(&sa, dataset, table).await
        }
        "posthog" => {
            let rest = origin.strip_prefix("posthog:").unwrap_or("");
            let parts: Vec<&str> = rest.split(':').collect();
            let (region, project_id, breakdown, group_index) = match parts.as_slice() {
                // posthog:42 or posthog:42:group:0, with the region kept in meta.
                [project] => (str_at(meta, "region").to_string(), (*project).to_string(), "event", "0".to_string()),
                [project, "group", index] if matches!(*index, "0" | "1" | "2" | "3" | "4") => {
                    (str_at(meta, "region").to_string(), (*project).to_string(), "group", (*index).to_string())
                }
                // A region inside the origin still works.
                ["us" | "eu", project] => (parts[0].to_string(), (*project).to_string(), "event", "0".to_string()),
                ["us" | "eu", project, "group", index] if matches!(*index, "0" | "1" | "2" | "3" | "4") => {
                    (parts[0].to_string(), (*project).to_string(), "group", (*index).to_string())
                }
                _ => return Err(CError::Refused("Connect PostHog again to pick a project.".into())),
            };
            if !(1..=18).contains(&project_id.len()) || !project_id.bytes().all(|b| b.is_ascii_digit()) {
                return Err(CError::Refused("Connect PostHog again to pick a project.".into()));
            }
            pull_posthog(str_at(body, "token"), &region, &project_id, breakdown, &group_index).await
        }
        "gong" => pull_gong(str_at(body, "access_key"), str_at(body, "access_key_secret")).await,
        _ => Err(CError::Refused("This source cannot be refreshed here.".into())),
    }
}

/// Pull fresh records for a connected list, owner checked by the caller.
pub async fn fetch_rows(db: &Database, user: i64, kind: &'static str, origin: &str) -> Outcome<Vec<Map<String, Value>>> {
    let body = credential(db, user, kind).await?;
    let meta = db
        .transact(move |conn, _| Ok(connectors::meta_of(conn, user, kind)?.unwrap_or(Value::Null)))
        .await?;
    let _slot = connectors::permit(user).await.map_err(|e| Error::bad_text(e.message()))?;
    let pulled = fetch_with(&body, &meta, kind, origin).await.map_err(|e| Error::bad_text(e.message()))?;
    if pulled.rows.is_empty() {
        return Err(Error::bad_text(format!("{} returned no records yet.", provider_name(kind))));
    }
    Ok(pulled.rows)
}

// ---------- connect and pull handlers (called from inbound) ----------

fn refused(e: CError) -> Error {
    Error::bad_text(e.message())
}

async fn save_credential(db: &Database, user: i64, kind: &'static str, body: Value, meta: Value, label: Value) -> Reply {
    db.transact(move |conn, now| connectors::save(conn, user, kind, &body, &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label})))
}

/// Test a key against the provider, then keep it encrypted. The caller has
/// checked the owner and handled `remove`.
pub async fn connect(db: &Database, user: i64, source: &str, body: &Value) -> Reply {
    let kind = kind_of(source).ok_or_else(Error::missing)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    if warehouses::is_source(kind) {
        let (body_value, meta, count) = warehouses::check(kind, body).await?;
        let label = meta["label"].clone();
        let schema = meta["schema"].clone();
        db.transact(move |conn, now| connectors::save(conn, user, kind, &body_value, &meta, now)).await?;
        return Ok(Json(json!({"ok": true, "label": label, "tables": count, "schema": schema})));
    }
    match kind {
        "hubspot" => {
            let token = single_token(body)?;
            if !token.starts_with("pat-") {
                return Err(Error::bad("Use a HubSpot private app token. It starts with pat-."));
            }
            let label = check_hubspot(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "salesforce" => {
            let map = obj(body, &["token", "instance_url"])?;
            let token = secret(map, "token", MAX_SECRET)?;
            let base = salesforce_base(&plain_field(map, "instance_url", 300)?)?;
            let label = check_salesforce(&base, &token).await.map_err(refused)?;
            save_credential(
                db,
                user,
                kind,
                json!({"token": token, "instance_url": base}),
                json!({"label": label}),
                json!(label),
            )
            .await
        }
        "zendesk" => {
            let map = obj(body, &["token", "email", "subdomain"])?;
            let token = secret(map, "token", MAX_SECRET)?;
            let email = zendesk_email(&plain_field(map, "email", 200)?)?;
            let sub = zendesk_subdomain(&plain_field(map, "subdomain", 63)?)?;
            let label = check_zendesk(&sub, &email, &token).await.map_err(refused)?;
            save_credential(
                db,
                user,
                kind,
                json!({"token": token, "email": email, "subdomain": sub}),
                json!({"label": label}),
                json!(label),
            )
            .await
        }
        "intercom" => {
            let token = single_token(body)?;
            let label = check_intercom(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "stripe" => {
            let token = single_token(body)?;
            if !token.starts_with("rk_") {
                return Err(Error::bad("Use a Stripe restricted key. It starts with rk_."));
            }
            let label = check_stripe(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "linear" => {
            let token = single_token(body)?;
            let label = check_linear(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "notion" => {
            let token = single_token(body)?;
            let label = check_notion(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "airtable" => {
            let token = single_token(body)?;
            if !token.starts_with("pat") {
                return Err(Error::bad("Use an Airtable personal access token. It starts with pat."));
            }
            let label = check_airtable(&token).await.map_err(refused)?;
            save_credential(db, user, kind, json!({"token": token}), json!({"label": label}), json!(label)).await
        }
        "mysql" => {
            let cfg = connectors::parse_my(body)?;
            let tables = connectors::check_my(&cfg).await?;
            let (body_value, meta) = (connectors::my_body(&cfg), connectors::my_meta(&cfg, &tables));
            let label = meta["label"].clone();
            let count = tables.len();
            db.transact(move |conn, now| connectors::save(conn, user, kind, &body_value, &meta, now)).await?;
            Ok(Json(json!({"ok": true, "label": label, "tables": count})))
        }
        "bigquery" => {
            let map = obj(body, &["token"])?;
            let raw = map
                .get("token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|t| !t.is_empty() && t.len() <= MAX_JSON_SECRET)
                .ok_or_else(|| Error::bad("Paste the service account JSON key file."))?;
            let sa = parse_service_account(raw)?;
            let label = check_bigquery(&sa).await.map_err(refused)?;
            save_credential(
                db,
                user,
                kind,
                json!({"service_account": raw}),
                json!({"label": label}),
                json!(label),
            )
            .await
        }
        "posthog" => {
            let map = obj(body, &["token", "region"])?;
            let token = secret(map, "token", MAX_SECRET)?;
            if !token.starts_with("phx_") {
                return Err(Error::bad("Use a PostHog personal API key. It starts with phx_."));
            }
            let region = map.get("region").and_then(Value::as_str).unwrap_or("us").trim().to_ascii_lowercase();
            if !matches!(region.as_str(), "us" | "eu") {
                return Err(Error::bad("Choose us or eu for the PostHog region."));
            }
            let label = check_posthog(&token, &region).await.map_err(refused)?;
            save_credential(
                db,
                user,
                kind,
                json!({"token": token}),
                json!({"label": label, "region": region}),
                json!(label),
            )
            .await
        }
        "gong" => {
            let map = obj(body, &["access_key", "access_key_secret"])?;
            let access_key = secret(map, "access_key", MAX_SECRET)?;
            let access_key_secret = secret(map, "access_key_secret", MAX_SECRET)?;
            let label = check_gong(&access_key, &access_key_secret).await.map_err(refused)?;
            save_credential(
                db,
                user,
                kind,
                json!({"access_key": access_key, "access_key_secret": access_key_secret}),
                json!({"label": label}),
                json!(label),
            )
            .await
        }
        _ => Err(Error::missing()),
    }
}

/// Preview a fresh pull, for the owner to review before saving it as a list.
pub async fn pull(db: &Database, user: i64, source: &str, body: &Value) -> Reply {
    let kind = kind_of(source).ok_or_else(Error::missing)?;
    let origin = origin_of(source, body)?;
    let body_value = credential(db, user, kind).await?;
    let meta = db
        .transact(move |conn, _| Ok(connectors::meta_of(conn, user, kind)?.unwrap_or(Value::Null)))
        .await?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    let pulled = fetch_with(&body_value, &meta, kind, &origin).await.map_err(refused)?;
    if pulled.rows.is_empty() {
        return Err(Error::bad_text(format!("{} returned no records yet.", provider_name(kind))));
    }
    Ok(Json(pulled.json(origin)))
}

/// The table and column names a database source scanned at connect time,
/// for the owner or a builder to pick a table. Never a key.
pub async fn schema(db: &Database, user: i64, source: &str) -> Reply {
    let kind = kind_of(source).filter(|k| warehouses::is_source(k)).ok_or_else(Error::missing)?;
    let meta = db.transact(move |conn, _| connectors::meta_of(conn, user, kind)).await?;
    let meta = meta.ok_or_else(|| Error::bad_text(format!("{} is not connected in this workspace. Connect it first.", provider_name(kind))))?;
    Ok(Json(json!({"label": meta["label"], "tables": meta["schema"]})))
}

/// Statuses and labels only, never a key.
pub fn statuses(conn: &rusqlite::Connection, user: i64) -> Outcome<Value> {
    let mut out = Map::new();
    for (id, _) in SOURCES.iter().chain(warehouses::SOURCES.iter()) {
        let status = match connectors::meta_of(conn, user, id)? {
            Some(m) => json!({"status": "connected", "label": m["label"]}),
            None => json!({"status": "missing", "label": ""}),
        };
        out.insert(id.to_string(), status);
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
#[path = "inbound_extra_tests.rs"]
mod tests;
