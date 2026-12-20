//! Slack as a front door: signed HTTP endpoints for slash commands, mentions
//! and buttons, plus usage alerts posted to the channel the owner picks.
//!
//! Every request from Slack is checked with the app's signing secret and a
//! five minute replay window. A Slack user acts through the workspace their
//! paired email belongs to; creating and closing an app needs the owner or
//! builder role, and only an owner chooses an alert channel.
use crate::{
    api::{Error, Outcome},
    context::{self, Selection},
    db::Database,
    generator, pairing,
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::Duration;
use subtle::ConstantTimeEq;

/// Slack rejects requests older than five minutes; the same window stops replays.
const SIGNATURE_WINDOW_SECS: i64 = 300;
const ALERT_RATE_WINDOW_MS: i64 = 60_000;
const MAX_ALERTS_PER_CHANNEL_PER_MINUTE: i64 = 5;
const REMINDER_MS: i64 = 24 * 3600 * 1000;
const SLACK_API: &str = "https://slack.com/api/";

#[cfg(test)]
static TEST_BASE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg(test)]
pub(crate) fn set_test_base(url: Option<&str>) {
    *TEST_BASE.lock().unwrap() = url.map(str::to_string);
}

fn slack_endpoint(method: &str) -> (String, bool) {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.lock().unwrap().clone() {
        return (format!("{base}/api/{method}"), true);
    }
    (format!("{SLACK_API}{method}"), false)
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS slack_drafts(
            team TEXT NOT NULL, request TEXT NOT NULL, owner INTEGER NOT NULL,
            id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
            created INTEGER NOT NULL, PRIMARY KEY(team, request));
        CREATE TABLE IF NOT EXISTS slack_alerts(
            app TEXT PRIMARY KEY, workspace INTEGER NOT NULL, channel TEXT NOT NULL,
            muted INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS slack_app_opens(
            app TEXT PRIMARY KEY, count INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS slack_alert_events(
            app TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY(app, kind, ref));
        CREATE TABLE IF NOT EXISTS slack_alert_posts(
            id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, app TEXT NOT NULL,
            kind TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS slack_alert_posts_by_channel ON slack_alert_posts(channel, at);
        CREATE TABLE IF NOT EXISTS slack_events(
            team TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY(team, event));",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/slack/command", post(http_command))
        .route("/api/slack/events", post(http_events))
        .route("/api/slack/interactions", post(http_interactions))
        .route("/api/slack/alerts", get(list_alerts).post(set_alerts))
}

// ------------------------------------------------------------ signatures

fn signing_secret() -> Option<String> {
    std::env::var("UNTL_SLACK_SIGNING_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        let digest = Sha256::digest(key);
        k[..32].copy_from_slice(&digest);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(k.iter().map(|b| b ^ 0x36).collect::<Vec<u8>>());
    inner.update(data);
    let inside = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(k.iter().map(|b| b ^ 0x5c).collect::<Vec<u8>>());
    outer.update(inside);
    let out = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&out);
    result
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Slack's v0 signature: HMAC-SHA256 over `v0:<timestamp>:<raw body>`.
pub(crate) fn verify_signature(
    secret: &str,
    timestamp: &str,
    signature: &str,
    body: &[u8],
    now_secs: i64,
) -> bool {
    let Ok(stamp) = timestamp.trim().parse::<i64>() else {
        return false;
    };
    if (now_secs - stamp).abs() > SIGNATURE_WINDOW_SECS {
        return false;
    }
    let Some(given) = signature.strip_prefix("v0=") else {
        return false;
    };
    let mut data = Vec::with_capacity(24 + body.len());
    data.extend_from_slice(b"v0:");
    data.extend_from_slice(timestamp.trim().as_bytes());
    data.push(b':');
    data.extend_from_slice(body);
    let expected = hex(&hmac_sha256(secret.as_bytes(), &data));
    bool::from(expected.as_bytes().ct_eq(given.as_bytes()))
}

fn verify_request(h: &HeaderMap, body: &[u8]) -> Outcome<()> {
    let Some(secret) = signing_secret() else {
        return Err(Error::new(
            StatusCode::UNAUTHORIZED,
            "Slack is not configured.",
            None,
        ));
    };
    let timestamp = h
        .get("x-slack-request-timestamp")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let signature = h
        .get("x-slack-signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let now_secs = crate::model::now() / 1000;
    if !verify_signature(&secret, timestamp, signature, body, now_secs) {
        return Err(Error::new(
            StatusCode::UNAUTHORIZED,
            "Slack signature check failed.",
            None,
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn sign_for_test(secret: &str, timestamp: i64, body: &[u8]) -> String {
    let mut data = Vec::new();
    data.extend_from_slice(b"v0:");
    data.extend_from_slice(timestamp.to_string().as_bytes());
    data.push(b':');
    data.extend_from_slice(body);
    format!("v0={}", hex(&hmac_sha256(secret.as_bytes(), &data)))
}

// ------------------------------------------------------------ form and text

fn decode_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hexpair = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(value) = u8::from_str_radix(hexpair, 16) {
                    out.push(value);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_form(body: &[u8]) -> HashMap<String, String> {
    let text = String::from_utf8_lossy(body);
    let mut out = HashMap::new();
    for pair in text.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        out.insert(decode_component(k), decode_component(v));
    }
    out
}

fn escape_mrkdwn(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() > max {
        format!("{}...", text.chars().take(max - 3).collect::<String>())
    } else {
        text.to_string()
    }
}

fn strip_prefix_ci<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    text.get(..prefix.len())
        .filter(|p| p.eq_ignore_ascii_case(prefix))
        .map(|_| &text[prefix.len()..])
}

fn command_tail<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let rest = strip_prefix_ci(text, word)?;
    if rest.is_empty() || rest.starts_with(char::is_whitespace) {
        Some(rest.trim())
    } else {
        None
    }
}

fn slack_date(epoch_ms: i64) -> String {
    let seconds = epoch_ms.div_euclid(1000);
    let fallback = chrono::DateTime::from_timestamp_millis(epoch_ms)
        .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_else(|| format!("{epoch_ms} ms"));
    format!("<!date^{seconds}^{{date_short_pretty}} at {{time}}|{fallback}>")
}

fn ephemeral(text: impl Into<String>) -> Value {
    json!({"response_type": "ephemeral", "text": text.into()})
}

fn section(text: impl Into<String>) -> Value {
    json!({"type": "section", "text": {"type": "mrkdwn", "text": clip(&text.into(), 2900)}})
}

fn context(text: impl Into<String>) -> Value {
    json!({"type": "context", "elements": [{"type": "mrkdwn", "text": clip(&text.into(), 2900)}]})
}

fn mute_button(app: &str) -> Value {
    json!({
        "type": "button",
        "action_id": "untl_mute",
        "text": {"type": "plain_text", "text": "Mute", "emoji": true},
        "value": json!({"a": app}).to_string()
    })
}

// ------------------------------------------------------------ Slack API

fn bot_token() -> Option<String> {
    std::env::var("UNTL_SLACK_BOT_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// One Slack Web API call. The token is sent in the Authorization header and
/// never appears in an error, log line or return value.
async fn slack_api(method: &str, body: &Value) -> Result<Value, ()> {
    let token = bot_token().ok_or(())?;
    let (url, internal) = slack_endpoint(method);
    let parsed = reqwest::Url::parse(&url).map_err(|_| ())?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    if !internal && parsed.scheme() != "https" {
        return Err(());
    }
    let addr = crate::connectors::checked_addr("Slack", &host, port, internal)
        .await
        .map_err(|_| ())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("Untl/", env!("CARGO_PKG_VERSION")))
        .resolve(&host, addr)
        .build()
        .map_err(|_| ())?;
    let response = client
        .post(parsed)
        .header("accept", "application/json")
        .bearer_auth(&token)
        .json(body)
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let bytes = response.bytes().await.map_err(|_| ())?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(());
    }
    Ok(value)
}

async fn post_message(
    channel: &str,
    text: &str,
    blocks: &Value,
    thread_ts: Option<&str>,
) -> Result<Value, ()> {
    let mut body = json!({
        "channel": channel,
        "text": text,
        "unfurl_links": false,
        "unfurl_media": false,
    });
    if blocks.is_array() {
        body["blocks"] = blocks.clone();
    }
    if let Some(ts) = thread_ts {
        body["thread_ts"] = json!(ts);
    }
    slack_api("chat.postMessage", &body).await
}

// ------------------------------------------------------------ roles and pairing

struct Member {
    workspace: i64,
    selection: Value,
    role: crate::members::Role,
}

fn can_build(role: crate::members::Role) -> bool {
    matches!(
        role,
        crate::members::Role::Owner | crate::members::Role::Builder
    )
}

fn role_for_email(
    conn: &Connection,
    workspace: i64,
    email: &str,
) -> Outcome<Option<crate::members::Role>> {
    let email = email.trim().to_ascii_lowercase();
    if email.is_empty() {
        return Ok(None);
    }
    let owner_email: Option<String> = conn
        .query_row("SELECT email FROM owners WHERE id=?1", [workspace], |r| {
            r.get(0)
        })
        .optional()?;
    if owner_email.is_some_and(|e| e.trim().to_ascii_lowercase() == email) {
        return Ok(Some(crate::members::Role::Owner));
    }
    let role: Option<String> = conn
        .query_row(
            "SELECT m.role FROM members m JOIN owners o ON o.id=m.user
             WHERE m.workspace=?1 AND lower(o.email)=?2",
            params![workspace, email],
            |r| r.get(0),
        )
        .optional()?;
    Ok(role.as_deref().and_then(|name| match name {
        "owner" => Some(crate::members::Role::Owner),
        "builder" => Some(crate::members::Role::Builder),
        "viewer" => Some(crate::members::Role::Viewer),
        _ => None,
    }))
}

fn member_for(conn: &Connection, team: &str, user: &str) -> Outcome<Member> {
    let (workspace, mut email, selection) = pairing::resolve_member(conn, team, user)?;
    if email.trim().is_empty() {
        // Pairings made before member emails were stored belong to the workspace owner.
        email = conn
            .query_row("SELECT email FROM owners WHERE id=?1", [workspace], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or_default();
    }
    let role = role_for_email(conn, workspace, &email)?
        .ok_or_else(|| Error::bad("Your Slack account is not a member of this workspace."))?;
    Ok(Member {
        workspace,
        selection,
        role,
    })
}

// ------------------------------------------------------------ drafts

fn studio_base() -> String {
    std::env::var("UNTL_STUDIO_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:4317".to_string())
}

fn studio_link(key: &str) -> String {
    format!("{}/#{}", studio_base(), key)
}

/// Template-first: a starter (or POC template) when the line names one,
/// otherwise the normal builder.
pub(crate) fn pick_template(line: &str) -> Option<&'static str> {
    let text = line.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if has(&[
        "hackathon",
        "leaderboard",
        "judging",
        "judge",
        "submit project",
        "submissions",
        "event portal",
    ]) {
        Some("hackathon")
    } else if has(&[
        "sales poc",
        "poc",
        "prospect",
        "pipeline",
        "deal",
        "account",
        "sales",
        "call notes",
    ]) {
        Some("sales-poc")
    } else if has(&[
        "admin console",
        "admin",
        "approval",
        "approve",
        "audit",
        "change records",
        "ops console",
        "record change",
    ]) {
        Some("admin-console")
    } else {
        None
    }
}

struct DraftInfo {
    title: String,
    url: String,
}

fn draft_message(info: &DraftInfo) -> Value {
    let title = escape_mrkdwn(&info.title);
    json!({
        "response_type": "in_channel",
        "text": format!("{} draft is ready in Studio: {}", info.title, info.url),
        "blocks": [
            section(format!("*{title}* draft is ready in Studio.\n<{}|Open it in Studio>", info.url)),
            {
                "type": "actions",
                "elements": [{
                    "type": "button",
                    "action_id": "untl_open",
                    "text": {"type": "plain_text", "text": "Open", "emoji": true},
                    "style": "primary",
                    "url": info.url
                }]
            }
        ]
    })
}

fn request_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.chars().any(char::is_control) {
        String::new()
    } else {
        trimmed.to_string()
    }
}

async fn create_draft(
    db: &Database,
    member: &Member,
    team: &str,
    request_id: &str,
    line: &str,
) -> Outcome<DraftInfo> {
    let request_id = request_key(request_id);
    let workspace = member.workspace;
    if let Some(starter) = pick_template(line) {
        let starter = starter.to_owned();
        let team = team.to_owned();
        let request_id = request_id.clone();
        return db
            .transact(move |conn, now| {
                if !request_id.is_empty() {
                    let existing: Option<(String, String, String)> = conn
                        .query_row(
                            "SELECT id,title,url FROM slack_drafts WHERE team=?1 AND request=?2",
                            params![team, request_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()?;
                    if let Some((_, title, url)) = existing {
                        return Ok(DraftInfo { title, url });
                    }
                }
                let (project, title) =
                    crate::templates::draft_starter(conn, workspace, &starter, now)?;
                let url = studio_link(&format!("project-{project}"));
                if !request_id.is_empty() {
                    conn.execute(
                        "INSERT OR REPLACE INTO slack_drafts(team,request,owner,id,kind,title,url,created)
                         VALUES(?1,?2,?3,?4,'template',?5,?6,?7)",
                        params![team, request_id, workspace, project, title, url, now],
                    )?;
                }
                Ok(DraftInfo { title, url })
            })
            .await;
    }
    // Normal builder: the same model draft the agent API saves, opened in Studio.
    let selection: Vec<Selection> =
        serde_json::from_value(member.selection.clone()).map_err(|_| {
            Error::bad("Your saved Slack data selection is invalid. Pair again in Untl.")
        })?;
    let selection_text = serde_json::to_string(&selection)?;
    let meta = db
        .transact({
            let selection = selection.clone();
            move |conn, _| context::describe(conn, workspace, &selection)
        })
        .await?;
    let result = generator::from_slack(line.to_owned(), selection, meta).await?;
    let title = result["title"]
        .as_str()
        .unwrap_or("Untitled app")
        .to_string();
    let html = result["html"]
        .as_str()
        .ok_or_else(Error::internal)?
        .to_string();
    let server = result["server"].as_str().unwrap_or("").to_string();
    let receipt_text = result.get("receipt").map(Value::to_string);
    let id = crate::model::token();
    let new_id = id.clone();
    let team = team.to_owned();
    let request_id = request_id.clone();
    let info = db
        .transact(move |conn, now| {
            if !request_id.is_empty() {
                let existing: Option<(String, String)> = conn
                    .query_row(
                        "SELECT title,url FROM slack_drafts WHERE team=?1 AND request=?2",
                        params![team, request_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((title, url)) = existing {
                    return Ok(DraftInfo { title, url });
                }
            }
            conn.execute(
                "INSERT INTO agent_drafts(id,owner,title,html,server,selection,receipt,created,request_id)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'')",
                params![
                    new_id,
                    workspace,
                    title,
                    html,
                    server,
                    selection_text,
                    receipt_text,
                    now
                ],
            )?;
            let url = studio_link(&format!("draft-{new_id}"));
            if !request_id.is_empty() {
                conn.execute(
                    "INSERT OR REPLACE INTO slack_drafts(team,request,owner,id,kind,title,url,created)
                     VALUES(?1,?2,?3,?4,'builder',?5,?6,?7)",
                    params![team, request_id, workspace, new_id, title, url, now],
                )?;
            }
            Ok(DraftInfo { title, url })
        })
        .await?;
    if info.url.ends_with(&id) {
        crate::receipts::record_json(db, workspace, result.get("receipt")).await?;
    }
    Ok(info)
}

// ------------------------------------------------------------ commands

fn help_message() -> Value {
    ephemeral(
        [
            "*Untl*",
            "`/untl <one line>` creates a draft app in Studio (a starter when the line names one).",
            "`/untl apps` lists active apps and when each ends.",
            "`/untl close <app>` closes an app. Owners and builders only.",
            "`/untl alerts <app> #channel` posts usage alerts for that app in one channel.",
            "`/untl alerts <app> off` turns alerts off for that app.",
            "`/untl link CODE` connects this Slack account to your Untl workspace.",
        ]
        .join("\n"),
    )
}

fn valid_channel(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some('C' | 'D' | 'G'))
        && (2..=32).contains(&id.len())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

fn parse_channel(token: &str) -> Option<String> {
    let token = token.trim();
    if let Some(inner) = token.strip_prefix("<#").and_then(|s| s.strip_suffix('>')) {
        let id = inner.split('|').next().unwrap_or("");
        return valid_channel(id).then(|| id.to_string());
    }
    valid_channel(token).then(|| token.to_string())
}

fn find_app(conn: &Connection, workspace: i64, query: &str) -> Outcome<Option<(String, String)>> {
    let query = query.trim().trim_matches('`').trim();
    if query.is_empty() {
        return Ok(None);
    }
    let by_id: Option<(String, String)> = conn
        .query_row(
            "SELECT id,title FROM custom_apps WHERE owner=?1 AND id=?2 AND closed IS NULL",
            params![workspace, query],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if by_id.is_some() {
        return Ok(by_id);
    }
    let mut stmt = conn.prepare(
        "SELECT id,title FROM custom_apps WHERE owner=?1 AND closed IS NULL ORDER BY created DESC",
    )?;
    let rows = stmt
        .query_map([workspace], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let lower = query.to_ascii_lowercase();
    let exact: Vec<_> = rows
        .iter()
        .filter(|(_, title)| title.to_ascii_lowercase() == lower)
        .cloned()
        .collect();
    if exact.len() == 1 {
        return Ok(exact.into_iter().next());
    }
    if exact.len() > 1 {
        return Err(Error::bad_text(
            "More than one active app has that title. Use its id from /untl apps.".into(),
        ));
    }
    let prefix: Vec<_> = rows
        .into_iter()
        .filter(|(_, title)| title.to_ascii_lowercase().starts_with(&lower))
        .collect();
    match prefix.len() {
        1 => Ok(prefix.into_iter().next()),
        0 => Ok(None),
        _ => Err(Error::bad_text(
            "More than one active app matches. Use its id from /untl apps.".into(),
        )),
    }
}

async fn list_apps(db: &Database, workspace: i64) -> Value {
    let items = db
        .transact(move |conn, now| {
            let mut stmt = conn.prepare(
                "SELECT id,title,deadline FROM custom_apps
                 WHERE owner=?1 AND closed IS NULL AND deadline>?2
                 ORDER BY deadline ASC LIMIT 20",
            )?;
            let rows = stmt
                .query_map(params![workspace, now], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await;
    let Ok(items) = items else {
        return ephemeral("Could not read active apps right now.");
    };
    if items.is_empty() {
        return ephemeral("No active apps in this workspace.");
    }
    let lines: Vec<String> = items
        .iter()
        .map(|(id, title, deadline)| {
            format!(
                "- *{}* (`{}`) ends {}",
                escape_mrkdwn(title),
                id,
                slack_date(*deadline)
            )
        })
        .collect();
    let text = format!("*Active apps*\n{}", lines.join("\n"));
    json!({
        "response_type": "ephemeral",
        "text": text,
        "blocks": [section(text)]
    })
}

async fn close_app(db: &Database, member: &Member, query: &str) -> Value {
    if !can_build(member.role) {
        return ephemeral("Viewers cannot close apps. Ask a workspace owner or builder.");
    }
    let workspace = member.workspace;
    let query = query.to_string();
    let found = db
        .transact(move |conn, _| find_app(conn, workspace, &query))
        .await;
    let (id, title) = match found {
        Ok(Some(found)) => found,
        Ok(None) => return ephemeral("No active app matches that name or id."),
        Err(e) => return ephemeral(e.message().to_string()),
    };
    match crate::apps::status(db, workspace, id, true).await {
        Ok(_) => ephemeral(format!(
            "Closed *{}*. Its link no longer works and the final state stays in Untl.",
            escape_mrkdwn(&title)
        )),
        Err(e) => ephemeral(format!("Could not close that app: {}", e.message())),
    }
}

async fn alerts_command(db: &Database, member: &Member, rest: &str) -> Value {
    if member.role != crate::members::Role::Owner {
        return ephemeral("Only a workspace owner can set alert channels.");
    }
    let rest = rest.trim();
    if rest.is_empty() {
        return ephemeral("Use `/untl alerts <app> #channel` or `/untl alerts <app> off`.");
    }
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    let (app_query, channel): (String, Option<String>) =
        if tokens.len() >= 2 && tokens.last().is_some_and(|t| t.eq_ignore_ascii_case("off")) {
            (tokens[..tokens.len() - 1].join(" "), None)
        } else if tokens.len() >= 2 && tokens[0].eq_ignore_ascii_case("off") {
            (tokens[1..].join(" "), None)
        } else if tokens.len() >= 2 {
            match parse_channel(tokens[tokens.len() - 1]) {
                Some(ch) => (tokens[..tokens.len() - 1].join(" "), Some(ch)),
                None => {
                    return ephemeral(
                        "Choose a channel mention like <#C01234567|general> or its id, or `off`.",
                    );
                }
            }
        } else {
            return ephemeral("Use `/untl alerts <app> #channel` or `/untl alerts <app> off`.");
        };
    let workspace = member.workspace;
    let app_query_owned = app_query.clone();
    let channel_for_job = channel.clone();
    let found = db
        .transact(move |conn, now| {
            let found = find_app(conn, workspace, &app_query_owned)?;
            let Some((id, title)) = found else {
                return Ok(None);
            };
            match &channel_for_job {
                Some(ch) => {
                    conn.execute(
                        "INSERT INTO slack_alerts(app,workspace,channel,muted,created,updated)
                         VALUES(?1,?2,?3,0,?4,?4)
                         ON CONFLICT(app) DO UPDATE SET
                            workspace=excluded.workspace, channel=excluded.channel,
                            muted=0, updated=excluded.updated",
                        params![id, workspace, ch, now],
                    )?;
                    Ok(Some((id, title, true)))
                }
                None => {
                    conn.execute(
                        "DELETE FROM slack_alerts WHERE app=?1 AND workspace=?2",
                        params![id, workspace],
                    )?;
                    Ok(Some((id, title, false)))
                }
            }
        })
        .await;
    match found {
        Ok(Some((_, title, true))) => {
            let ch = channel.unwrap_or_default();
            ephemeral(format!(
                "Alerts for *{}* will post in <#{}>. Use Mute on any alert to stop them.",
                escape_mrkdwn(&title),
                ch
            ))
        }
        Ok(Some((_, title, false))) => {
            ephemeral(format!("Alerts are off for *{}*.", escape_mrkdwn(&title)))
        }
        Ok(None) => ephemeral("No active app matches that name or id."),
        Err(e) => ephemeral(e.message().to_string()),
    }
}

async fn run_command(db: &Database, fields: &HashMap<String, String>) -> Value {
    let team = fields.get("team_id").map(String::as_str).unwrap_or("");
    let user = fields.get("user_id").map(String::as_str).unwrap_or("");
    let text = fields.get("text").map(|s| s.trim()).unwrap_or("");
    let request_id = fields
        .get("trigger_id")
        .or_else(|| fields.get("event_id"))
        .map(String::as_str)
        .unwrap_or("");
    if team.is_empty() || user.is_empty() {
        return ephemeral("Slack did not send a workspace and user.");
    }
    let lower = text.to_ascii_lowercase();
    if lower.is_empty() || lower == "help" {
        return help_message();
    }
    if let Some(code) = command_tail(text, "link") {
        if code.is_empty() {
            return ephemeral("Add the one-time code from Untl: `/untl link CODE`.");
        }
        let team_owned = team.to_string();
        let user_owned = user.to_string();
        let code_owned = code.trim().to_string();
        let linked = db
            .transact(move |conn, now| {
                pairing::link(conn, &team_owned, &user_owned, &code_owned, now)
            })
            .await;
        return match linked {
            Ok(_) => ephemeral("Connected to Untl. Use `/untl` followed by a request."),
            Err(e) => ephemeral(e.message().to_string()),
        };
    }
    let team_owned = team.to_string();
    let user_owned = user.to_string();
    let member = match db
        .transact(move |conn, _| member_for(conn, &team_owned, &user_owned))
        .await
    {
        Ok(member) => member,
        Err(e) => return ephemeral(e.message().to_string()),
    };
    if lower == "apps" {
        return list_apps(db, member.workspace).await;
    }
    if let Some(query) = command_tail(text, "close") {
        return close_app(db, &member, query).await;
    }
    if let Some(rest) = command_tail(text, "alerts") {
        return alerts_command(db, &member, rest).await;
    }
    if !can_build(member.role) {
        return ephemeral("Viewers cannot create apps. Ask a workspace owner or builder.");
    }
    match create_draft(db, &member, team, request_id, text).await {
        Ok(info) => draft_message(&info),
        Err(e) => ephemeral(format!("Could not create a draft: {}", e.message())),
    }
}

// ------------------------------------------------------------ HTTP handlers

async fn http_command(
    State(db): State<Database>,
    h: HeaderMap,
    body: Bytes,
) -> Outcome<Json<Value>> {
    verify_request(&h, &body)?;
    let fields = parse_form(&body);
    Ok(Json(run_command(&db, &fields).await))
}

fn parse_mention_line(text: &str) -> String {
    let mut rest = text.trim_start();
    while rest.starts_with("<@") {
        match rest.find('>') {
            Some(end) => rest = rest[end + 1..].trim_start(),
            None => break,
        }
    }
    if let Some(after) = strip_prefix_ci(rest, "create")
        && (after.is_empty() || after.starts_with(char::is_whitespace))
    {
        rest = after.trim_start();
    }
    rest.trim().to_string()
}

async fn http_events(
    State(db): State<Database>,
    h: HeaderMap,
    body: Bytes,
) -> Outcome<Json<Value>> {
    verify_request(&h, &body)?;
    let payload: Value =
        serde_json::from_slice(&body).map_err(|_| Error::bad("Invalid Slack payload."))?;
    match payload["type"].as_str() {
        Some("url_verification") => Ok(Json(json!({
            "challenge": payload["challenge"].clone()
        }))),
        Some("event_callback") => {
            let event = &payload["event"];
            if event["type"].as_str() == Some("app_mention") && !event["bot_id"].is_string() {
                let team = payload["team_id"].as_str().unwrap_or("").to_string();
                let event_id = payload["event_id"].as_str().unwrap_or("").to_string();
                let user = event["user"].as_str().unwrap_or("").to_string();
                let channel = event["channel"].as_str().unwrap_or("").to_string();
                let thread_ts = event["thread_ts"]
                    .as_str()
                    .or_else(|| event["ts"].as_str())
                    .map(str::to_string);
                let duplicate = if event_id.is_empty() {
                    false
                } else {
                    let team_check = team.clone();
                    let event_check = event_id.clone();
                    db.transact(move |conn, now| {
                        let inserted = conn.execute(
                            "INSERT OR IGNORE INTO slack_events(team,event,at) VALUES(?1,?2,?3)",
                            params![team_check, event_check, now],
                        )?;
                        Ok(inserted == 0)
                    })
                    .await?
                };
                if !duplicate {
                    let line = parse_mention_line(event["text"].as_str().unwrap_or(""));
                    let reply = if line.is_empty() {
                        ephemeral(
                            "Use `@Untl create <one line>`, for example `@Untl create a sales POC`.",
                        )
                    } else {
                        let team_owned = team.clone();
                        let user_owned = user.clone();
                        let member = db
                            .transact(move |conn, _| member_for(conn, &team_owned, &user_owned))
                            .await;
                        match member {
                            Err(e) => ephemeral(e.message().to_string()),
                            Ok(member) if !can_build(member.role) => ephemeral(
                                "Viewers cannot create apps. Ask a workspace owner or builder.",
                            ),
                            Ok(member) => match create_draft(&db, &member, &team, &event_id, &line)
                                .await
                            {
                                Ok(info) => draft_message(&info),
                                Err(e) => {
                                    ephemeral(format!("Could not create a draft: {}", e.message()))
                                }
                            },
                        }
                    };
                    let text = reply["text"].as_str().unwrap_or("Untl").to_string();
                    let blocks = reply.get("blocks").cloned().unwrap_or(Value::Null);
                    let _ = post_message(&channel, &text, &blocks, thread_ts.as_deref()).await;
                }
            }
            Ok(Json(json!({"ok": true})))
        }
        _ => Ok(Json(json!({"ok": true}))),
    }
}

async fn http_interactions(
    State(db): State<Database>,
    h: HeaderMap,
    body: Bytes,
) -> Outcome<Json<Value>> {
    verify_request(&h, &body)?;
    let fields = parse_form(&body);
    let raw = fields
        .get("payload")
        .ok_or_else(|| Error::bad("Missing Slack payload."))?;
    let payload: Value =
        serde_json::from_str(raw).map_err(|_| Error::bad("Invalid Slack payload."))?;
    let action = &payload["actions"][0];
    if action["action_id"].as_str() != Some("untl_mute") {
        return Ok(Json(json!({"ok": true})));
    }
    let team = payload["team"]["id"]
        .as_str()
        .or_else(|| payload["user"]["team_id"].as_str())
        .unwrap_or("")
        .to_string();
    let user = payload["user"]["id"].as_str().unwrap_or("").to_string();
    let channel = payload["channel"]["id"]
        .as_str()
        .or_else(|| payload["container"]["channel_id"].as_str())
        .unwrap_or("")
        .to_string();
    let value: Value =
        serde_json::from_str(action["value"].as_str().unwrap_or("{}")).unwrap_or(Value::Null);
    let app = value["a"].as_str().unwrap_or("").to_string();
    if app.is_empty() {
        return Ok(Json(ephemeral("This alert has no app attached.")));
    }
    let result = db
        .transact(move |conn, now| {
            let member = member_for(conn, &team, &user)?;
            if !can_build(member.role) {
                return Err(Error::bad("Your role cannot mute alerts."));
            }
            let row: Option<(String, i64)> = conn
                .query_row(
                    "SELECT channel, workspace FROM slack_alerts WHERE app=?1",
                    [&app],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((alert_channel, workspace)) = row else {
                return Err(Error::bad("Alerts are not set for this app."));
            };
            if workspace != member.workspace || (!channel.is_empty() && alert_channel != channel) {
                return Err(Error::missing());
            }
            let title: String = conn
                .query_row(
                    "SELECT title FROM custom_apps WHERE id=?1 AND owner=?2",
                    params![app, workspace],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            conn.execute(
                "UPDATE slack_alerts SET muted=1, updated=?1 WHERE app=?2",
                params![now, app],
            )?;
            Ok(title)
        })
        .await;
    Ok(Json(match result {
        Ok(title) => json!({
            "replace_original": true,
            "text": format!("Alerts muted for {title}."),
            "blocks": [context(format!(
                "Alerts are muted for *{}*.",
                escape_mrkdwn(&title)
            ))]
        }),
        Err(e) => ephemeral(e.message().to_string()),
    }))
}

// ------------------------------------------------------------ alert settings API

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AlertInput {
    app: String,
    #[serde(default)]
    channel: Option<String>,
    #[serde(default)]
    muted: Option<bool>,
}

async fn set_alerts(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<AlertInput>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        // The role guard already limits this POST to owners; check here too.
        let access = crate::members::access(conn, &h)?;
        if access.role != crate::members::Role::Owner {
            return Err(Error::forbidden("Only a workspace owner can set alert channels."));
        }
        let workspace = access.workspace;
        let title: String = conn
            .query_row(
                "SELECT title FROM custom_apps WHERE id=?1 AND owner=?2",
                params![input.app, workspace],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        match (&input.channel, input.muted) {
            (Some(channel), muted) => {
                let channel = parse_channel(channel)
                    .ok_or_else(|| Error::bad("Use a Slack channel id like C01234567."))?;
                let muted = if muted == Some(true) { 1 } else { 0 };
                conn.execute(
                    "INSERT INTO slack_alerts(app,workspace,channel,muted,created,updated)
                     VALUES(?1,?2,?3,?4,?5,?5)
                     ON CONFLICT(app) DO UPDATE SET
                        workspace=excluded.workspace, channel=excluded.channel,
                        muted=excluded.muted, updated=excluded.updated",
                    params![input.app, workspace, channel, muted, now],
                )?;
                Ok(Json(json!({
                    "app": input.app, "title": title,
                    "channel": channel, "muted": muted == 1
                })))
            }
            (None, Some(muted)) => {
                let changed = conn.execute(
                    "UPDATE slack_alerts SET muted=?1, updated=?2 WHERE app=?3 AND workspace=?4",
                    params![i64::from(muted), now, input.app, workspace],
                )?;
                if changed == 0 {
                    return Err(Error::missing());
                }
                Ok(Json(json!({
                    "app": input.app, "title": title, "muted": muted
                })))
            }
            (None, None) => Err(Error::bad("Send a channel or muted flag.")),
        }
    })
    .await
}

async fn list_alerts(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let workspace = crate::api::owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT a.app, c.title, a.channel, a.muted FROM slack_alerts a
             JOIN custom_apps c ON c.id=a.app AND c.owner=a.workspace
             WHERE a.workspace=?1 ORDER BY c.created DESC",
        )?;
        let items = stmt
            .query_map([workspace], |r| {
                Ok(json!({
                    "app": r.get::<_, String>(0)?,
                    "title": r.get::<_, String>(1)?,
                    "channel": r.get::<_, String>(2)?,
                    "muted": r.get::<_, i64>(3)? != 0,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"alerts": items})))
    })
    .await
}

// ------------------------------------------------------------ alerts

/// Reserves one alert post: once per (app, kind, reference), and at most
/// MAX_ALERTS_PER_CHANNEL_PER_MINUTE messages in a channel. A false answer
/// means it was already sent or the channel is cooling down; nothing is
/// recorded, so a later open or sweep can try again.
fn claim_alert(
    conn: &Connection,
    app: &str,
    kind: &str,
    reference: &str,
    channel: &str,
    now: i64,
) -> Outcome<bool> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM slack_alert_events WHERE app=?1 AND kind=?2 AND ref=?3)",
        params![app, kind, reference],
        |r| r.get(0),
    )?;
    if exists {
        return Ok(false);
    }
    let recent: i64 = conn.query_row(
        "SELECT COUNT(*) FROM slack_alert_posts WHERE channel=?1 AND at>?2",
        params![channel, now - ALERT_RATE_WINDOW_MS],
        |r| r.get(0),
    )?;
    if recent >= MAX_ALERTS_PER_CHANNEL_PER_MINUTE {
        return Ok(false);
    }
    conn.execute(
        "INSERT INTO slack_alert_events(app,kind,ref,at) VALUES(?1,?2,?3,?4)",
        params![app, kind, reference, now],
    )?;
    conn.execute(
        "INSERT INTO slack_alert_posts(channel,app,kind,at) VALUES(?1,?2,?3,?4)",
        params![channel, app, kind, now],
    )?;
    Ok(true)
}

fn alert_blocks(
    app: &str,
    title: &str,
    line: &str,
    detail: Option<&str>,
    mute: bool,
) -> (String, Value) {
    let text = format!("{title}: {line}");
    let mut blocks = vec![section(format!(
        "*{}*\n{}",
        escape_mrkdwn(title),
        escape_mrkdwn(line)
    ))];
    if let Some(detail) = detail {
        blocks.push(context(detail));
    }
    if mute {
        blocks.push(json!({"type": "actions", "elements": [mute_button(app)]}));
    }
    (text, Value::Array(blocks))
}

/// Called when a guest opens a shared app link. Posts once, on the first open,
/// to the channel chosen for that app.
pub async fn on_guest_open(db: &Database, access_key: &str) {
    let _ = notify_open(db, access_key).await;
}

async fn notify_open(db: &Database, access_key: &str) -> Outcome<()> {
    let key = access_key.to_string();
    let job = db
        .transact(move |conn, now| {
            let row: Option<(String, String, i64, Option<i64>, i64)> = conn
                .query_row(
                    "SELECT id,title,owner,closed,deadline FROM custom_apps WHERE access=?1",
                    [&key],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            let Some((id, title, workspace, closed, deadline)) = row else {
                return Ok(None);
            };
            let first_open: bool = conn.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM slack_app_opens WHERE app=?1)",
                [&id],
                |r| r.get(0),
            )?;
            conn.execute(
                "INSERT INTO slack_app_opens(app,count,first,last) VALUES(?1,1,?2,?2)
                 ON CONFLICT(app) DO UPDATE SET count=count+1, last=excluded.last",
                params![id, now],
            )?;
            if closed.is_some() || !first_open {
                return Ok(None);
            }
            let alert: Option<(String, i64)> = conn
                .query_row(
                    "SELECT channel, muted FROM slack_alerts WHERE app=?1 AND workspace=?2",
                    params![id, workspace],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((channel, muted)) = alert else {
                return Ok(None);
            };
            if muted != 0 || !claim_alert(conn, &id, "open", "first", &channel, now)? {
                return Ok(None);
            }
            Ok(Some((id, title, channel, deadline)))
        })
        .await?;
    let Some((id, title, channel, deadline)) = job else {
        return Ok(());
    };
    let detail = format!("Ends {}", slack_date(deadline));
    let (text, blocks) = alert_blocks(
        &id,
        &title,
        "was opened for the first time by a prospect.",
        Some(&detail),
        true,
    );
    if post_message(&channel, &text, &blocks, None).await.is_err() {
        let app_id = id.clone();
        let _ = db
            .transact(move |conn, _| {
                conn.execute(
                    "DELETE FROM slack_alert_events WHERE app=?1 AND kind='open' AND ref='first'",
                    [app_id],
                )?;
                Ok(())
            })
            .await;
    }
    Ok(())
}

struct AlertJob {
    app: String,
    title: String,
    channel: String,
    kind: &'static str,
    reference: String,
    line: String,
    detail: String,
    mute: bool,
}

/// Posts the 24 hour warning and the one-line end summary for configured
/// apps. Runs on a timer in the server and directly in tests.
pub async fn sweep_alerts(db: &Database, now: i64) -> Outcome<usize> {
    let jobs = db
        .transact(move |conn, _| {
            let mut mut_rows: Vec<(String, String, String, i64, Option<i64>)> = {
                let mut stmt = conn.prepare(
                    "SELECT a.app, a.channel, c.title, c.deadline, c.closed
                     FROM slack_alerts a JOIN custom_apps c ON c.id=a.app AND c.owner=a.workspace
                     WHERE a.muted=0",
                )?;
                stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
            };
            mut_rows.sort_by_key(|r| r.3);
            let mut jobs = Vec::new();
            for (app, channel, title, deadline, closed) in mut_rows {
                let ended_at = closed.or_else(|| (deadline <= now).then_some(deadline));
                if let Some(ended_at) = ended_at {
                    let reference = ended_at.to_string();
                    if claim_alert(conn, &app, "ended", &reference, &channel, now)? {
                        let opens: i64 = conn
                            .query_row(
                                "SELECT count FROM slack_app_opens WHERE app=?1",
                                [&app],
                                |r| r.get(0),
                            )
                            .optional()?
                            .unwrap_or(0);
                        let edited: bool = conn.query_row(
                            "SELECT EXISTS(SELECT 1 FROM app_saves WHERE app=?1)",
                            [&app],
                            |r| r.get(0),
                        )?;
                        let plural = if opens == 1 { "open" } else { "opens" };
                        let edits = if edited {
                            "edits saved"
                        } else {
                            "no edits saved"
                        };
                        jobs.push(AlertJob {
                            app: app.clone(),
                            title: title.clone(),
                            channel,
                            kind: "ended",
                            reference,
                            line: format!("ended. {opens} prospect {plural}, {edits}."),
                            detail: format!("Ended {}", slack_date(ended_at)),
                            mute: false,
                        });
                    }
                } else if deadline - now <= REMINDER_MS {
                    let reference = deadline.to_string();
                    if claim_alert(conn, &app, "reminder", &reference, &channel, now)? {
                        jobs.push(AlertJob {
                            app,
                            title,
                            channel,
                            kind: "reminder",
                            reference,
                            line: "ends in 24 hours.".to_string(),
                            detail: format!("Ends {}", slack_date(deadline)),
                            mute: true,
                        });
                    }
                }
            }
            Ok(jobs)
        })
        .await?;
    let mut posted = 0;
    for job in jobs {
        let (text, blocks) =
            alert_blocks(&job.app, &job.title, &job.line, Some(&job.detail), job.mute);
        if post_message(&job.channel, &text, &blocks, None)
            .await
            .is_ok()
        {
            posted += 1;
        } else {
            let app = job.app.clone();
            let kind = job.kind;
            let reference = job.reference.clone();
            let _ = db
                .transact(move |conn, _| {
                    conn.execute(
                        "DELETE FROM slack_alert_events WHERE app=?1 AND kind=?2 AND ref=?3",
                        params![app, kind, reference],
                    )?;
                    Ok(())
                })
                .await;
        }
    }
    Ok(posted)
}

pub async fn alert_sweep(db: Database) {
    let mut tick = tokio::time::interval(Duration::from_secs(30));
    loop {
        tick.tick().await;
        let _ = sweep_alerts(&db, crate::model::now()).await;
    }
}
