//! Boundary tests for Fireflies and Slack lists, against one fake provider
//! server on this machine: the key never reaches a page and is encrypted at
//! rest, another owner cannot read or refresh the list, calls go only to the
//! provider's fixed paths, and a provider error reads as a plain message.
use super::*;
use crate::{api::router, model::token};
use axum::{
    body::{Body, to_bytes},
    extract::{Path as UrlPath, State as Fake},
    http::{HeaderMap as Headers, Request, StatusCode, header},
    response::{IntoResponse, Response},
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tower::ServiceExt;

const KEY: &str = "ff_SECRET_KEY_123";
const BOT: &str = "xoxb-SECRET-BOT-456";
const UPSTREAM: &str = "SECRET_UPSTREAM_DETAIL";

/// The tests share one override of the provider address: run one at a time.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Default)]
struct Provider {
    mode: Arc<Mutex<&'static str>>,
    seen: Arc<Mutex<Vec<String>>>,
    base: Arc<Mutex<String>>,
}

impl Provider {
    fn note(&self, line: String) {
        self.seen.lock().unwrap().push(line);
    }
    fn mode(&self) -> &'static str {
        *self.mode.lock().unwrap()
    }
}

fn special(p: &Provider) -> Option<Response> {
    match p.mode() {
        "boom" => Some((StatusCode::INTERNAL_SERVER_ERROR, UPSTREAM).into_response()),
        "redirect" => {
            let to = format!("{}/elsewhere", p.base.lock().unwrap());
            Some((StatusCode::FOUND, [(header::LOCATION, to)], "").into_response())
        }
        _ => None,
    }
}

async fn graphql(Fake(p): Fake<Provider>, h: Headers, body: String) -> Response {
    p.note(format!("POST /graphql {}", h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("")));
    if let Some(r) = special(&p) {
        return r;
    }
    if p.mode() == "refuse" {
        return Json(json!({"errors": [{"message": UPSTREAM, "extensions": {"code": "invalid_api_key"}}]})).into_response();
    }
    if body.contains("user {") {
        return Json(json!({"data": {"user": {"name": "Ana Rep", "email": "ana@example.test"}}})).into_response();
    }
    Json(json!({"data": {"transcripts": [
        {"id": "m1", "title": "Acme renewal", "date": 1766102400000.0, "duration": 31.5,
         "organizer_email": "ana@example.test", "participants": ["ana@example.test", "bo@acme.test"],
         "meeting_attendees": [{"displayName": "Ana", "email": "ana@example.test"}, {"displayName": "Bo", "email": "bo@acme.test"}],
         "summary": {"overview": "Bo wants a 2 year term.", "action_items": "Ana: send the quote", "keywords": ["renewal", "pricing"]},
         "sentences": [{"speaker_name": "Bo", "text": "We want two years."}]},
        {"id": "m2", "title": "Intro call", "date": 1766016000000.0, "duration": 12.0, "participants": [],
         "summary": {"short_summary": "First call."}, "sentences": []}
    ]}}))
    .into_response()
}

async fn slack_api(Fake(p): Fake<Provider>, UrlPath(method): UrlPath<String>, h: Headers) -> Response {
    p.note(format!("GET /api/{method} {}", h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("")));
    if let Some(r) = special(&p) {
        return r;
    }
    Json(match method.as_str() {
        "auth.test" => json!({"ok": true, "team": "Acme", "url": "https://acme.slack.com/"}),
        "conversations.list" if p.mode() == "missing_scope" => {
            json!({"ok": false, "error": "missing_scope", "needed": "channels:read,groups:read,mpim:read,im:read"})
        }
        "users.info" if p.mode() == "no_user_scope" => json!({"ok": false, "error": "missing_scope", "needed": "users:read"}),
        "users.info" if p.mode() == "gone_user" => json!({"ok": false, "error": "user_not_found"}),
        "conversations.list" => json!({"ok": true, "channels": [
            {"id": "C0SALES0001", "name": "sales", "is_member": true},
            {"id": "C0RANDOM001", "name": "random", "is_member": false}
        ], "response_metadata": {"next_cursor": ""}}),
        "conversations.history" if p.mode() == "refuse" => json!({"ok": false, "error": "not_in_channel", "detail": UPSTREAM}),
        "conversations.history" => json!({"ok": true, "messages": [
            {"ts": "1766102400.000100", "user": "U1", "text": "Deal closed", "thread_ts": "1766102400.000100", "reply_count": 2},
            {"ts": "1766102300.000100", "user": "U2", "subtype": "channel_join", "text": "joined"}
        ]}),
        "users.info" => json!({"ok": true, "user": {"name": "ana", "profile": {"display_name": "Ana"}}}),
        _ => json!({"ok": false, "error": "unknown_method"}),
    })
    .into_response()
}

async fn fake_provider() -> Provider {
    let p = Provider::default();
    *p.mode.lock().unwrap() = "ok";
    let elsewhere = |Fake(p): Fake<Provider>| async move {
        p.note("GET /elsewhere".into());
        "followed"
    };
    let app = Router::new()
        .route("/graphql", post(graphql))
        .route("/api/{method}", get(slack_api))
        .route("/elsewhere", get(elsewhere).post(elsewhere))
        .with_state(p.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    *p.base.lock().unwrap() = base.clone();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    set_test_base(Some(&base));
    p
}

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}

impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("inbound-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        set_test_base(None);
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
    let response = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let code = response.status().as_u16();
    let cookie = response.headers().get(header::SET_COOKIE).map(|h| h.to_str().unwrap().to_owned()).unwrap_or_default();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let mut out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !cookie.is_empty() {
        out["_cookie"] = json!(cookie.split(';').next().unwrap());
    }
    (code, out)
}

async fn signup(app: &Router, name: &str) -> String {
    let (code, out) = call(app, "", "/api/signup", json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"})).await;
    assert_eq!(code, 200, "{out}");
    out["_cookie"].as_str().unwrap().to_string()
}

/// Connect, pull, save as a list: the reply of each step, for the caller.
async fn connected_list(app: &Router, cookie: &str, source: &str, key: &str, name: &str) -> Value {
    let (code, out) = call(app, cookie, &format!("/api/connected/{source}"), json!({"token": key})).await;
    assert_eq!(code, 200, "{out}");
    let pull_body = if source == "slack" { json!({"channels": ["C0SALES0001"]}) } else { json!({}) };
    let (code, pulled) = call(app, cookie, &format!("/api/connected/{source}/pull"), pull_body).await;
    assert_eq!(code, 200, "{pulled}");
    let (code, saved) = call(app, cookie, "/api/datasets", json!({
        "name": name, "provider": source, "fields": pulled["fields"], "rows": pulled["rows"],
        "key": pulled["key"], "origin": pulled["origin"], "description": pulled["description"],
    }))
    .await;
    assert_eq!(code, 200, "{saved}");
    saved
}

#[tokio::test]
async fn keys_are_sealed_and_never_reach_a_page_and_lists_stay_with_their_owner() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let other = signup(&f.app, "other").await;

    let calls = connected_list(&f.app, &owner, "fireflies", KEY, "calls").await;
    assert_eq!(calls["rows"][0]["title"], "Acme renewal");
    assert_eq!(calls["rows"][0]["participants"], "Ana, Bo");
    assert_eq!(calls["rows"][0]["action_items"], "Ana: send the quote");
    assert_eq!(calls["rows"][0]["transcript_excerpt"], "Bo: We want two years.");
    assert_eq!(calls["rows"][1]["summary"], "First call.");
    let messages = connected_list(&f.app, &owner, "slack", BOT, "slack_messages").await;
    assert_eq!(messages["rows"].as_array().unwrap().len(), 1, "a channel join is not a message");
    assert_eq!(messages["rows"][0]["author"], "Ana");
    assert_eq!(messages["rows"][0]["permalink"], "https://acme.slack.com/archives/C0SALES0001/p1766102400000100");

    // Every page the owner reads, and every reply above, is free of both keys.
    let mut pages = vec![calls.clone(), messages.clone()];
    for path in ["/api/connected", "/api/context", "/api/connections", "/api/map", "/api/connected/slack/channels"] {
        let (code, out) = call(&f.app, &owner, path, Value::Null).await;
        assert_eq!(code, 200, "{path}: {out}");
        pages.push(out);
    }
    let (_, refreshed) = call(&f.app, &owner, &format!("/api/datasets/{}/refresh", calls["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(refreshed["rows"].as_array().unwrap().len(), 2, "{refreshed}");
    pages.push(refreshed);
    let map = &pages[5];
    let entity = |name: &str| map["objects"].as_array().unwrap().iter().find(|o| o["name"] == name).unwrap()["entity"].clone();
    assert_eq!((entity("calls"), entity("slack_messages")), (json!("Call"), json!("Slack message")));
    for page in &pages {
        let text = page.to_string();
        assert!(!text.contains(KEY) && !text.contains(BOT), "a key reached a page: {text}");
    }
    let status = &pages[2];
    assert_eq!(status["fireflies"], json!({"status": "connected", "label": "Ana Rep"}));
    assert_eq!(status["slack"], json!({"status": "connected", "label": "Acme"}));

    // At rest the keys are sealed, not plain text.
    let stored: Vec<String> = f
        .db
        .transact(|conn, _| {
            let mut q = conn.prepare("SELECT body FROM hand_connectors WHERE kind IN ('fireflies','slack_read')")?;
            let bodies = q.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(bodies)
        })
        .await
        .unwrap();
    assert_eq!(stored.len(), 2);
    assert!(stored.iter().all(|b| b.starts_with("v1:") && !b.contains("SECRET")));
    // The provider got each key as a bearer token, and nothing else did.
    let seen = provider.seen.lock().unwrap().clone();
    assert!(seen.iter().any(|l| l.ends_with(&format!("Bearer {KEY}"))));
    assert!(seen.iter().any(|l| l.ends_with(&format!("Bearer {BOT}"))));

    // Another owner sees neither list nor status, and cannot refresh or pull.
    let (_, theirs) = call(&f.app, &other, "/api/context", Value::Null).await;
    assert_eq!(theirs["datasets"], json!([]));
    let (_, status) = call(&f.app, &other, "/api/connected", Value::Null).await;
    assert_eq!(status["fireflies"]["status"], "missing");
    for id in [&calls["id"], &messages["id"]] {
        let (code, _) = call(&f.app, &other, &format!("/api/datasets/{}/refresh", id.as_str().unwrap()), json!({})).await;
        assert_eq!(code, 404);
    }
    let (code, out) = call(&f.app, &other, "/api/connected/fireflies/pull", json!({})).await;
    assert_eq!(code, 400);
    assert!(out.to_string().contains("not connected"), "{out}");
    let before = provider.seen.lock().unwrap().len();
    let (code, _) = call(&f.app, &other, "/api/connected/slack/channels", Value::Null).await;
    assert_eq!(code, 400);
    assert_eq!(provider.seen.lock().unwrap().len(), before, "another owner's request used the stored key");
}

#[tokio::test]
async fn calls_go_only_to_the_fixed_provider_paths_and_never_follow_a_redirect() {
    let _one = SERIAL.lock().await;
    set_test_base(None);
    // With no test server, the only addresses are the providers' own.
    let (ff, private) = endpoint(FIREFLIES_URL, "");
    assert_eq!((ff.as_str(), private), ("https://api.fireflies.ai/graphql", false));
    let (sl, private) = endpoint(SLACK_URL, "auth.test");
    assert_eq!((sl.as_str(), private), ("https://slack.com/api/auth.test", false));

    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    // The request cannot name a host, a URL or another field.
    for body in [json!({"token": KEY, "host": "evil.example"}), json!({"token": KEY, "url": "https://evil.example"}), json!({"token": "has space"})] {
        let (code, _) = call(&f.app, &owner, "/api/connected/fireflies", body).await;
        assert_eq!(code, 400);
    }
    let (code, out) = call(&f.app, &owner, "/api/connected/slack", json!({"token": "xoxp-user-token"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out.to_string().contains("xoxb-"));
    let (code, _) = call(&f.app, &owner, "/api/connected/slack", json!({"token": BOT})).await;
    assert_eq!(code, 200);
    for channels in [json!(["../users.list"]), json!(["C0SALES0001?x=1"]), json!([]), json!(["C0RANDOM001"])] {
        let (code, _) = call(&f.app, &owner, "/api/connected/slack/pull", json!({"channels": channels})).await;
        assert_eq!(code, 400, "{channels}");
    }
    // A provider that redirects is refused, and the redirect target is never called.
    *provider.mode.lock().unwrap() = "redirect";
    let (code, out) = call(&f.app, &owner, "/api/connected/fireflies", json!({"token": KEY})).await;
    assert_eq!(code, 400);
    assert!(out.to_string().contains("redirect"), "{out}");
    let seen = provider.seen.lock().unwrap().clone();
    assert!(!seen.iter().any(|l| l.contains("/elsewhere")), "{seen:?}");
    let allowed = ["POST /graphql ", "GET /api/auth.test ", "GET /api/conversations.list ", "GET /api/conversations.history ", "GET /api/users.info "];
    assert!(seen.iter().all(|l| allowed.iter().any(|a| l.starts_with(a))), "{seen:?}");
}

#[tokio::test]
async fn a_provider_error_reads_as_a_plain_message_without_the_providers_text() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, _) = call(&f.app, &owner, "/api/connected/slack", json!({"token": BOT})).await;
    assert_eq!(code, 200);

    *provider.mode.lock().unwrap() = "refuse";
    let (code, key) = call(&f.app, &owner, "/api/connected/fireflies", json!({"token": KEY})).await;
    assert_eq!(code, 400);
    assert!(key.to_string().contains("Fireflies did not accept the API key"), "{key}");
    let (code, invite) = call(&f.app, &owner, "/api/connected/slack/pull", json!({"channels": ["C0SALES0001"]})).await;
    assert_eq!(code, 400);
    assert!(invite.to_string().contains("/invite"), "{invite}");

    *provider.mode.lock().unwrap() = "boom";
    let (code, out) = call(&f.app, &owner, "/api/connected/slack/pull", json!({"channels": ["C0SALES0001"]})).await;
    assert_eq!(code, 400);
    assert!(out.to_string().contains("Slack could not answer (status 500)"), "{out}");
    let (_, status) = call(&f.app, &owner, "/api/connected", Value::Null).await;
    assert_eq!(status["fireflies"]["status"], "missing", "a refused key was saved");
    for text in [key.to_string(), invite.to_string(), out.to_string(), status.to_string()] {
        assert!(!text.contains(UPSTREAM) && !text.contains("127.0.0.1"), "{text}");
    }
}

#[tokio::test]
async fn slack_asks_only_for_channel_scopes_and_names_every_author() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, _) = call(&f.app, &owner, "/api/connected/slack", json!({"token": BOT})).await;
    assert_eq!(code, 200);

    // Slack lists direct message scopes for conversations.list; Untl asks
    // only for the channel scopes it reads.
    *provider.mode.lock().unwrap() = "missing_scope";
    let (code, out) = call(&f.app, &owner, "/api/connected/slack/channels", Value::Null).await;
    assert_eq!(code, 400, "{out}");
    let text = out["error"].as_str().unwrap_or("");
    assert!(text.contains("channels:read") && text.contains("groups:read"), "{text}");
    assert!(!text.contains("im:read") && !text.contains("mpim:read"), "{text}");

    // Authors are display names, never raw member ids.
    *provider.mode.lock().unwrap() = "no_user_scope";
    let (code, out) = call(&f.app, &owner, "/api/connected/slack/pull", json!({"channels": ["C0SALES0001"]})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap_or("").contains("users:read"), "{out}");
    *provider.mode.lock().unwrap() = "gone_user";
    let (code, out) = call(&f.app, &owner, "/api/connected/slack/pull", json!({"channels": ["C0SALES0001"]})).await;
    assert_eq!(code, 200, "{out}");
    let author = out["rows"][0]["author"].as_str().unwrap_or("");
    assert!(!author.is_empty() && !author.starts_with('U'), "{author}");
    *provider.mode.lock().unwrap() = "ok";
}
