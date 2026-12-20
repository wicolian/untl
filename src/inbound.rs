//! Connected lists from call recordings (Fireflies) and Slack messages.
//! The owner's Fireflies API key or Slack bot token is encrypted at rest with
//! the other connection secrets (`connectors::save`), never returned to a
//! page, and only ever sent to the provider's fixed host over HTTPS: that host
//! is resolved, checked against the address block list and pinned, and a
//! redirect is refused. Both are read only: Slack is asked for channels,
//! history and names, never to post.
use crate::api::{Error, Outcome, owner};
use crate::connectors::{self, CError};
use crate::db::Database;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::time::Duration;

/// The only addresses these sources ever call.
pub const FIREFLIES_URL: &str = "https://api.fireflies.ai/graphql";
pub const SLACK_URL: &str = "https://slack.com/api/";
const FIREFLIES: &str = "fireflies";
const SLACK: &str = "slack_read";
const TIMEOUT_SECS: u64 = 20;
const MAX_BYTES: usize = 10_000_000;
const MAX_SECRET: usize = 400;
/// Fireflies returns at most 50 transcripts a page; one page is read.
const MEETINGS: usize = 25;
const MAX_CHANNELS: usize = 10;
const MAX_MESSAGES: usize = 500;
const MAX_NAMES: usize = 100;
const EXCERPT: usize = 1500;
const MAX_TEXT: usize = 4000;

type Reply = Outcome<Json<Value>>;

#[cfg(test)]
static TEST_BASE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
/// Tests point both providers at one fake server on this machine.
#[cfg(test)]
pub(crate) fn set_test_base(url: Option<&str>) {
    *TEST_BASE.lock().unwrap() = url.map(str::to_string);
}

/// The address to call for `fixed` plus `path`, and whether private
/// addresses are allowed (only for a test's fake server).
fn endpoint(fixed: &str, path: &str) -> (String, bool) {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.lock().unwrap().clone() {
        let url = reqwest::Url::parse(fixed).expect("fixed url");
        return (format!("{base}{}{path}", url.path()), true);
    }
    (format!("{fixed}{path}"), false)
}

fn provider_name(kind: &str) -> &'static str {
    if kind == FIREFLIES { "Fireflies" } else { "Slack" }
}

/// One call to a provider. Never forwards the provider's body, the request
/// address or the credential in an error.
async fn call(kind: &str, url: &str, internal: bool, token: &str, body: Option<&Value>) -> Result<Value, CError> {
    let name = provider_name(kind);
    let parsed = reqwest::Url::parse(url).map_err(|_| CError::Unreachable)?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    if !internal && parsed.scheme() != "https" {
        return Err(CError::Refused(format!("{name} is reached over HTTPS only.")));
    }
    let addr = connectors::checked_addr(name, &host, port, internal).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .resolve(&host, addr)
        .build()
        .map_err(|_| CError::Unreachable)?;
    let request = match body {
        Some(b) => client.post(parsed).json(b),
        None => client.get(parsed),
    };
    let mut response = request
        .header("accept", "application/json")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| CError::Unreachable)?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CError::Unreachable)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BYTES {
            return Err(CError::Refused(format!("{name} sent more than Untl reads at once. Try again with fewer records.")));
        }
    }
    let value: Option<Value> = serde_json::from_slice(&bytes).ok();
    match status {
        200..=299 => {}
        300..=399 => return Err(CError::Refused(format!("{name} answered with a redirect, which Untl does not follow."))),
        401 | 403 => return Err(CError::Refused(key_refused(kind))),
        429 => return Err(CError::Refused(format!("{name} is limiting requests. Try again in a minute."))),
        // GraphQL errors can come with a 400: read their code below.
        400 if value.as_ref().is_some_and(|v| v["errors"].is_array()) => {}
        _ => return Err(CError::Refused(format!("{name} could not answer (status {status}). Try again later."))),
    }
    value.ok_or_else(|| CError::Refused(format!("{name} sent an answer Untl could not read.")))
}

fn key_refused(kind: &str) -> String {
    if kind == FIREFLIES {
        "Fireflies did not accept the API key. Copy it again from Fireflies, Settings, Developer settings.".into()
    } else {
        "Slack did not accept the bot token. Copy the Bot User OAuth Token (xoxb-) again from your Slack app's OAuth and Permissions page.".into()
    }
}

/// A short code from a provider, safe to show: lowercase letters, digits and
/// underscores only.
fn code_of(v: &Value) -> String {
    v.as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == ':' || *c == ',')
        .take(80)
        .collect::<String>()
        .to_ascii_lowercase()
}

// ---------- Fireflies ----------

async fn fireflies(token: &str, query: &str, variables: Value) -> Result<Value, CError> {
    let (url, internal) = endpoint(FIREFLIES_URL, "");
    let reply = call(FIREFLIES, &url, internal, token, Some(&json!({"query": query, "variables": variables}))).await?;
    if let Some(first) = reply["errors"].as_array().and_then(|e| e.first()) {
        let code = code_of(&first["extensions"]["code"]);
        return Err(CError::Refused(match code.as_str() {
            "invalid_api_key" | "auth_failed" | "unauthenticated" | "forbidden" => key_refused(FIREFLIES),
            "too_many_requests" | "rate_limited" => "Fireflies is limiting requests. Try again in a minute.".into(),
            "" => "Fireflies could not answer the request. Try again later.".into(),
            other => format!("Fireflies could not answer the request ({other}). Try again later."),
        }));
    }
    Ok(reply["data"].clone())
}

/// The Fireflies user the key belongs to, as a label for the panel.
async fn check_fireflies(token: &str) -> Result<String, CError> {
    let data = fireflies(token, "query { user { name email } }", json!({})).await?;
    let user = &data["user"];
    if user.is_null() {
        return Err(CError::Refused(key_refused(FIREFLIES)));
    }
    Ok(clip(user["name"].as_str().or(user["email"].as_str()).unwrap_or("Fireflies"), 80))
}

const MEETINGS_QUERY: &str = "query Recent($limit: Int) { transcripts(limit: $limit) { id title date duration organizer_email participants meeting_attendees { displayName email } summary { overview short_summary action_items keywords } sentences { speaker_name text } } }";

pub const FIREFLIES_FIELDS: [&str; 11] = [
    "id", "title", "date", "duration_minutes", "participants", "organizer", "summary", "action_items", "keywords",
    "transcript_excerpt", "url",
];

fn clip(s: &str, max: usize) -> String {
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
            &items.iter().filter_map(|i| i.as_str().map(str::trim)).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", "),
            max,
        ),
        Value::String(s) => clip(s, max),
        _ => String::new(),
    }
}

fn iso_ms(ms: f64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms as i64).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)).unwrap_or_default()
}

/// One record per meeting, from the transcripts answer.
pub fn meeting_rows(data: &Value) -> Vec<Map<String, Value>> {
    let mut out = Vec::new();
    for t in data["transcripts"].as_array().into_iter().flatten() {
        let Some(id) = t["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 100) else {
            continue;
        };
        let mut people: Vec<String> = t["meeting_attendees"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| a["displayName"].as_str().or(a["email"].as_str()).map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect();
        if people.is_empty() {
            people = t["participants"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string)).collect();
        }
        let summary = &t["summary"];
        let overview = summary["overview"].as_str().filter(|s| !s.trim().is_empty()).or(summary["short_summary"].as_str()).unwrap_or("");
        let mut excerpt = String::new();
        for s in t["sentences"].as_array().into_iter().flatten() {
            if excerpt.chars().count() >= EXCERPT {
                break;
            }
            let line = format!("{}: {}\n", s["speaker_name"].as_str().unwrap_or("Speaker"), s["text"].as_str().unwrap_or(""));
            excerpt.push_str(&line);
        }
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("title".into(), json!(clip(t["title"].as_str().unwrap_or("Untitled meeting"), 300)));
        row.insert("date".into(), json!(t["date"].as_f64().map(iso_ms).unwrap_or_default()));
        row.insert("duration_minutes".into(), t["duration"].as_f64().map(|d| json!((d * 10.0).round() / 10.0)).unwrap_or(Value::Null));
        row.insert("participants".into(), json!(clip(&people.join(", "), MAX_TEXT)));
        row.insert("organizer".into(), json!(clip(t["organizer_email"].as_str().unwrap_or(""), 200)));
        row.insert("summary".into(), json!(clip(overview, MAX_TEXT)));
        row.insert("action_items".into(), json!(joined(&summary["action_items"], MAX_TEXT)));
        row.insert("keywords".into(), json!(joined(&summary["keywords"], 1000)));
        row.insert("transcript_excerpt".into(), json!(clip(&excerpt, EXCERPT)));
        row.insert("url".into(), json!(format!("https://app.fireflies.ai/view/{id}")));
        out.push(row);
    }
    out
}

async fn pull_fireflies(token: &str) -> Result<Vec<Map<String, Value>>, CError> {
    let data = fireflies(token, MEETINGS_QUERY, json!({"limit": MEETINGS})).await?;
    Ok(meeting_rows(&data))
}

// ---------- Slack ----------

fn valid_channel(id: &str) -> bool {
    (9..=24).contains(&id.len())
        && matches!(id.as_bytes()[0], b'C' | b'G')
        && id.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// Slack lists every scope a method could need, including direct message
/// scopes Untl never asks for. Keep only the channel and name scopes Untl
/// really uses.
fn needed_scopes(raw: &Value) -> String {
    const ALLOWED: [&str; 5] = ["channels:read", "channels:history", "groups:read", "groups:history", "users:read"];
    let text = raw.as_str().unwrap_or("");
    let mut kept: Vec<&str> = Vec::new();
    for part in text.split(',') {
        let scope = part.trim();
        if ALLOWED.contains(&scope) && !kept.contains(&scope) {
            kept.push(scope);
        }
    }
    if kept.is_empty() {
        "channels:read, channels:history and users:read (and groups:read and groups:history for private channels)".to_string()
    } else {
        kept.join(", ")
    }
}

async fn slack(token: &str, method: &str, query: &[(&str, &str)]) -> Result<Value, CError> {
    let (base, internal) = endpoint(SLACK_URL, method);
    let mut url = reqwest::Url::parse(&base).map_err(|_| CError::Unreachable)?;
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    let reply = call(SLACK, url.as_str(), internal, token, None).await?;
    if reply["ok"] != true {
        let code = code_of(&reply["error"]);
        return Err(CError::Refused(match code.as_str() {
            "invalid_auth" | "not_authed" | "account_inactive" | "token_revoked" | "token_expired" => key_refused(SLACK),
            "missing_scope" => format!(
                "The Slack app is missing a permission: add {} under Bot Token Scopes, reinstall the app, and save the new token.",
                needed_scopes(&reply["needed"])
            ),
            "not_in_channel" => "The bot is not in that channel. In Slack, type /invite @your-app in the channel, then try again.".into(),
            "channel_not_found" => "Slack could not find that channel. Pick it again from the list.".into(),
            "ratelimited" => "Slack is limiting requests. Try again in a minute.".into(),
            "" => "Slack could not answer the request. Try again later.".into(),
            other => format!("Slack could not answer the request ({other})."),
        }));
    }
    Ok(reply)
}

/// The workspace name and its address, from auth.test.
async fn check_slack(token: &str) -> Result<(String, String), CError> {
    let reply = slack(token, "auth.test", &[]).await?;
    let team = clip(reply["team"].as_str().unwrap_or("Slack"), 80);
    let url = reply["url"].as_str().filter(|u| u.starts_with("https://") && u.len() < 200).unwrap_or("").to_string();
    Ok((team, url))
}

/// Channels the bot is a member of (it reads nothing else).
async fn slack_channels(token: &str) -> Result<Vec<Value>, CError> {
    let mut out = Vec::new();
    let mut cursor = String::new();
    for _ in 0..5 {
        let mut query = vec![("types", "public_channel,private_channel"), ("exclude_archived", "true"), ("limit", "200")];
        if !cursor.is_empty() {
            query.push(("cursor", cursor.as_str()));
        }
        let reply = slack(token, "conversations.list", &query).await?;
        for c in reply["channels"].as_array().into_iter().flatten() {
            let Some(id) = c["id"].as_str().filter(|i| valid_channel(i)) else { continue };
            if c["is_member"] == true {
                out.push(json!({"id": id, "name": clip(c["name"].as_str().unwrap_or(id), 80), "private": c["is_private"] == true}));
            }
        }
        cursor = reply["response_metadata"]["next_cursor"].as_str().unwrap_or("").to_string();
        if cursor.is_empty() {
            break;
        }
    }
    Ok(out)
}

pub const SLACK_FIELDS: [&str; 9] =
    ["ts", "channel", "author", "text", "thread_ts", "reply_count", "permalink", "date", "channel_id"];

fn ts_date(ts: &str) -> String {
    ts.split('.').next().and_then(|s| s.parse::<i64>().ok()).and_then(|s| DateTime::<Utc>::from_timestamp(s, 0))
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}

fn permalink(team_url: &str, channel: &str, ts: &str) -> String {
    if team_url.is_empty() {
        return String::new();
    }
    format!("{}/archives/{channel}/p{}", team_url.trim_end_matches('/'), ts.replace('.', ""))
}

async fn pull_slack(token: &str, team_url: &str, channels: &[String]) -> Result<Vec<Map<String, Value>>, CError> {
    if channels.is_empty() || channels.len() > MAX_CHANNELS || !channels.iter().all(|c| valid_channel(c)) {
        return Err(CError::Refused("Choose 1 to 10 channels from the list.".into()));
    }
    let names: HashMap<String, String> =
        slack_channels(token).await?.iter().map(|c| (c["id"].as_str().unwrap_or("").to_string(), c["name"].as_str().unwrap_or("").to_string())).collect();
    let per = (MAX_MESSAGES / channels.len()).min(200).to_string();
    let mut rows = Vec::new();
    let mut authors: HashMap<String, String> = HashMap::new();
    let mut missing_names = false;
    let mut seen = std::collections::HashSet::new();
    for channel in channels {
        let Some(channel_name) = names.get(channel) else {
            return Err(CError::Refused("The bot is not in one of the chosen channels. Invite it with /invite @your-app, or pick another channel.".into()));
        };
        let reply = slack(token, "conversations.history", &[("channel", channel.as_str()), ("limit", per.as_str())]).await?;
        for m in reply["messages"].as_array().into_iter().flatten() {
            // Joins, leaves, topic changes and other housekeeping are not messages.
            if !matches!(m["subtype"].as_str(), None | Some("thread_broadcast" | "bot_message" | "file_share")) {
                continue;
            }
            let Some(ts) = m["ts"].as_str().filter(|t| t.len() <= 32 && t.bytes().all(|b| b.is_ascii_digit() || b == b'.')) else {
                continue;
            };
            if !seen.insert(ts.to_string()) || rows.len() >= MAX_MESSAGES {
                continue;
            }
            let user = m["user"].as_str().unwrap_or("").to_string();
            if !user.is_empty() && !authors.contains_key(&user) {
                let name = if authors.len() < MAX_NAMES {
                    match slack(token, "users.info", &[("user", user.as_str())]).await {
                        Ok(r) => {
                            let p = &r["user"]["profile"];
                            [&p["display_name"], &p["real_name"], &r["user"]["name"]]
                                .iter()
                                .find_map(|v| v.as_str().filter(|s| !s.trim().is_empty()).map(|s| clip(s, 80)))
                                .unwrap_or_else(|| "Former member".to_string())
                        }
                        Err(CError::Refused(message)) if message.contains("missing a permission") => {
                            missing_names = true;
                            "Former member".to_string()
                        }
                        Err(_) => "Former member".to_string(),
                    }
                } else {
                    "Team member".to_string()
                };
                authors.insert(user.clone(), name);
            }
            let author = if user.is_empty() {
                clip(m["username"].as_str().or(m["bot_profile"]["name"].as_str()).unwrap_or("bot"), 80)
            } else {
                authors.get(&user).cloned().unwrap_or_default()
            };
            let mut row = Map::new();
            row.insert("ts".into(), json!(ts));
            row.insert("channel".into(), json!(format!("#{channel_name}")));
            row.insert("author".into(), json!(author));
            row.insert("text".into(), json!(clip(m["text"].as_str().unwrap_or(""), MAX_TEXT)));
            row.insert("thread_ts".into(), json!(m["thread_ts"].as_str().unwrap_or("")));
            row.insert("reply_count".into(), json!(m["reply_count"].as_i64().unwrap_or(0)));
            row.insert("permalink".into(), json!(permalink(team_url, channel, ts)));
            row.insert("date".into(), json!(ts_date(ts)));
            row.insert("channel_id".into(), json!(channel));
            rows.push(row);
        }
    }
    if missing_names {
        return Err(CError::Refused(
            "Slack did not return names for message authors. Add users:read under Bot Token Scopes, reinstall the app, and save the new token.".into(),
        ));
    }
    Ok(rows)
}

// ---------- owner routes ----------

/// The credential the owner sends: one field, `token`, nothing else. A host
/// or URL is never accepted, so a request cannot pick where the key goes.
fn parse_token(body: &Value, kind: &str) -> Outcome<String> {
    let obj = body.as_object().ok_or_else(|| Error::bad("Send the key as token."))?;
    if obj.keys().any(|k| k != "token") {
        return Err(Error::bad("Send the key as token, and nothing else."));
    }
    let token = obj
        .get("token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.len() <= MAX_SECRET && t.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or_else(|| Error::bad("Paste the key without spaces."))?;
    if kind == SLACK && !token.starts_with("xoxb-") {
        return Err(Error::bad("Use the Bot User OAuth Token. It starts with xoxb-."));
    }
    Ok(token.to_string())
}

fn kind_of(source: &str) -> Outcome<&'static str> {
    match source {
        "fireflies" => Ok(FIREFLIES),
        "slack" => Ok(SLACK),
        other => crate::inbound_extra::kind_of(other).ok_or_else(Error::missing),
    }
}

fn refused(e: CError) -> Error {
    Error::bad_text(e.message())
}

async fn credential(db: &Database, user: i64, kind: &'static str) -> Outcome<(String, Value)> {
    db.transact(move |conn, _| {
        let body = connectors::load(conn, user, kind)?;
        let meta = connectors::meta_of(conn, user, kind)?.unwrap_or(Value::Null);
        let token = body.as_ref().and_then(|b| b["token"].as_str()).map(str::to_string).ok_or_else(|| {
            Error::bad_text(format!("{} is not connected in this workspace. Connect it first.", provider_name(kind)))
        })?;
        Ok((token, meta))
    })
    .await
}

/// Statuses and labels only, never a key.
async fn status(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let one = |kind: &str| -> Outcome<Value> {
            Ok(match connectors::meta_of(conn, user, kind)? {
                Some(m) => json!({"status": "connected", "label": m["label"]}),
                None => json!({"status": "missing", "label": ""}),
            })
        };
        let mut out = Map::new();
        out.insert("fireflies".into(), one(FIREFLIES)?);
        out.insert("slack".into(), one(SLACK)?);
        if let Value::Object(extra) = crate::inbound_extra::statuses(conn, user)? {
            out.extend(extra);
        }
        Ok(Json(Value::Object(out)))
    })
    .await
}

/// Test the key against the provider, then keep it encrypted. Or, with
/// `{"remove": true}`, forget it.
async fn connect(State(db): State<Database>, h: HeaderMap, Path(source): Path<String>, Json(body): Json<Value>) -> Reply {
    let kind = kind_of(&source)?;
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if body == json!({"remove": true}) {
        return db.transact(move |conn, _| connectors::remove(conn, user, kind).map(|_| Json(json!({"ok": true})))).await;
    }
    if crate::inbound_extra::is_source(&source) {
        return crate::inbound_extra::connect(&db, user, &source, &body).await;
    }
    let token = parse_token(&body, kind)?;
    connectors::ready()?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    let meta = if kind == FIREFLIES {
        json!({"label": check_fireflies(&token).await.map_err(refused)?})
    } else {
        let (team, url) = check_slack(&token).await.map_err(refused)?;
        json!({"label": team, "url": url})
    };
    let label = meta["label"].clone();
    db.transact(move |conn, now| connectors::save(conn, user, kind, &json!({"token": token}), &meta, now)).await?;
    Ok(Json(json!({"ok": true, "label": label})))
}

async fn linear_teams(State(db): State<Database>, h: HeaderMap) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::inbound_extra::linear_teams(&db, user).await
}

async fn posthog_projects(State(db): State<Database>, h: HeaderMap) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::inbound_extra::posthog_projects(&db, user).await
}

async fn channels(State(db): State<Database>, h: HeaderMap) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let (token, _) = credential(&db, user, SLACK).await?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    Ok(Json(json!({"channels": slack_channels(&token).await.map_err(refused)?})))
}

fn chosen(body: &Value) -> Outcome<Vec<String>> {
    let list = body["channels"].as_array().ok_or_else(|| Error::bad("Choose 1 to 10 channels."))?;
    list.iter()
        .map(|c| c.as_str().filter(|c| valid_channel(c)).map(str::to_string).ok_or_else(|| Error::bad("Choose channels from the list.")))
        .collect()
}

async fn rows_for(db: &Database, user: i64, kind: &'static str, channels: &[String]) -> Outcome<Vec<Map<String, Value>>> {
    let (token, meta) = credential(db, user, kind).await?;
    let _slot = connectors::permit(user).await.map_err(refused)?;
    let rows = if kind == FIREFLIES {
        pull_fireflies(&token).await
    } else {
        pull_slack(&token, meta["url"].as_str().unwrap_or(""), channels).await
    }
    .map_err(refused)?;
    if rows.is_empty() {
        return Err(Error::bad_text(format!("{} returned no records yet.", provider_name(kind))));
    }
    Ok(rows)
}

/// A preview of a fresh pull, for the owner to review before saving it as a
/// list with the ordinary datasets route.
async fn pull(State(db): State<Database>, h: HeaderMap, Path(source): Path<String>, Json(body): Json<Value>) -> Reply {
    let kind = kind_of(&source)?;
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    if crate::inbound_extra::is_source(&source) {
        return crate::inbound_extra::pull(&db, user, &source, &body).await;
    }
    let channels = if kind == SLACK { chosen(&body)? } else { Vec::new() };
    let rows = rows_for(&db, user, kind, &channels).await?;
    Ok(Json(if kind == FIREFLIES {
        json!({"fields": FIREFLIES_FIELDS, "rows": rows, "key": "id", "origin": "fireflies",
            "description": "Call recordings from Fireflies: one record per meeting, newest first, with its summary, action items and the start of the transcript."})
    } else {
        json!({"fields": SLACK_FIELDS, "rows": rows, "key": "ts", "origin": channels.join(","),
            "description": "Slack messages from the chosen channels: one record per message, newest first. Read only."})
    }))
}

/// The tables and columns a database source scanned, for the table picker.
/// A POST, so only the owner or a builder can read it (members policy).
async fn schema(State(db): State<Database>, h: HeaderMap, Path(source): Path<String>, Json(_): Json<Value>) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::inbound_extra::schema(&db, user, &source).await
}

/// Pull again with the stored key and replace the list's records, keeping
/// the fields and key the owner approved.
async fn refresh(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>, Json(_): Json<Value>) -> Reply {
    let lookup = id.clone();
    let (user, set) = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            let set = crate::context::owned(conn, user, &lookup)?.ok_or_else(Error::missing)?;
            Ok((user, set))
        })
        .await?;
    let provider = set["provider"].as_str().unwrap_or_default().to_string();
    if !crate::context::LIVE_PROVIDERS.contains(&provider.as_str()) {
        return Err(Error::bad("Only lists from a connected source can be refreshed here. Add the data again to update it."));
    }
    let kind = kind_of(&provider)?;
    let rows = if crate::inbound_extra::is_source(&provider) {
        let origin = set["origin"].as_str().unwrap_or("").to_string();
        crate::inbound_extra::fetch_rows(&db, user, kind, &origin).await?
    } else {
        let channels: Vec<String> = set["origin"].as_str().unwrap_or("").split(',').filter(|c| valid_channel(c)).map(str::to_string).collect();
        rows_for(&db, user, kind, &channels).await?
    };
    db.transact(move |conn, now| crate::context::refresh_rows(conn, user, &id, rows, now).map(Json)).await
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/connected", get(status))
        .route("/api/connected/slack/channels", get(channels))
        .route("/api/connected/linear/teams", get(linear_teams))
        .route("/api/connected/posthog/projects", get(posthog_projects))
        .route("/api/connected/{source}", post(connect))
        .route("/api/connected/{source}/pull", post(pull))
        .route("/api/connected/{source}/schema", post(schema))
        .route("/api/datasets/{id}/refresh", post(refresh))
}

#[cfg(test)]
#[path = "inbound_tests.rs"]
mod tests;
