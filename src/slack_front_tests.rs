//! Boundary tests for the Slack front door: signed HTTP requests, workspace
//! roles through the paired email, template-first drafts and alerts that go
//! only to the channel the owner picked. Slack itself is a local fake server.
use crate::{
    api::router,
    db::Database,
    model::token,
    slack_front::{set_test_base, sign_for_test, sweep_alerts},
};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Path as UrlPath, State as Fake},
    http::{HeaderMap as Headers, Request, header},
    response::{IntoResponse, Response},
    routing::post,
};
use rusqlite::params;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tower::ServiceExt;

const SECRET: &str = "slack-signing-secret-for-tests-0123456789";
const BOT: &str = "xoxb-SECRET-BOT-TOKEN-987";

static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Default)]
struct FakeSlack {
    posts: Arc<Mutex<Vec<Value>>>,
    auth: Arc<Mutex<Vec<String>>>,
}

async fn slack_api(
    Fake(slack): Fake<FakeSlack>,
    UrlPath(method): UrlPath<String>,
    h: Headers,
    Json(body): Json<Value>,
) -> Response {
    if method == "chat.postMessage" {
        slack.posts.lock().unwrap().push(body);
    }
    slack.auth.lock().unwrap().push(
        h.get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string(),
    );
    Json(json!({"ok": true, "ts": "1800000000.000100"})).into_response()
}

async fn start_fake_slack() -> FakeSlack {
    let slack = FakeSlack::default();
    let app = Router::new()
        .route("/api/{method}", post(slack_api))
        .with_state(slack.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    set_test_base(Some(&base));
    slack
}

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
    slack: FakeSlack,
}

impl Fixture {
    async fn new() -> Self {
        let slack = start_fake_slack().await;
        // Tests share one process environment: they run one at a time.
        unsafe {
            std::env::set_var("UNTL_SLACK_SIGNING_SECRET", SECRET);
            std::env::set_var("UNTL_SLACK_BOT_TOKEN", BOT);
            std::env::remove_var("UNTL_STUDIO_URL");
        }
        let path = PathBuf::from("target")
            .join(format!("slack-front-test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        db.transact(|conn, _| {
            conn.execute(
                "INSERT INTO owners(id,email,name,hash) VALUES
                 (1,'owner@example.test','Owner','x'),
                 (2,'builder@example.test','Builder','x'),
                 (3,'viewer@example.test','Viewer','x')",
                [],
            )?;
            conn.execute(
                "INSERT INTO members(workspace,user,role,added) VALUES
                 (1,2,'builder',1),(1,3,'viewer',1)",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let app = router(db.clone(), path.with_extension("dist"));
        Self {
            path,
            db,
            app,
            slack,
        }
    }

    fn posts(&self) -> Vec<Value> {
        self.slack.posts.lock().unwrap().clone()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        set_test_base(None);
        unsafe {
            std::env::remove_var("UNTL_SLACK_SIGNING_SECRET");
            std::env::remove_var("UNTL_SLACK_BOT_TOKEN");
            std::env::remove_var("UNTL_STUDIO_URL");
        }
    }
}

fn enc(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn send(f: &Fixture, req: Request<Body>) -> (u16, Value) {
    let response = f.app.clone().oneshot(req).await.unwrap();
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

fn signed_request(path: &str, content_type: &str, body: &str, ts: i64, sig: &str) -> Request<Body> {
    Request::post(path)
        .header(header::CONTENT_TYPE, content_type)
        .header("x-slack-request-timestamp", ts.to_string())
        .header("x-slack-signature", sig)
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn post_signed(f: &Fixture, path: &str, content_type: &str, body: &str) -> (u16, Value) {
    let ts = crate::model::now() / 1000;
    let sig = sign_for_test(SECRET, ts, body.as_bytes());
    send(f, signed_request(path, content_type, body, ts, &sig)).await
}

async fn command(f: &Fixture, user: &str, text: &str, trigger: &str) -> (u16, Value) {
    let body = format!(
        "team_id=T1&user_id={}&channel_id=C_ROOM&text={}&trigger_id={}",
        enc(user),
        enc(text),
        enc(trigger)
    );
    post_signed(
        f,
        "/api/slack/command",
        "application/x-www-form-urlencoded",
        &body,
    )
    .await
}

async fn pair(f: &Fixture, slack_user: &str, email: &str) {
    let now = crate::model::now();
    let email = email.to_string();
    let code =
        f.db.transact(move |conn, _| crate::pairing::issue_for(conn, 1, &email, json!([]), now))
            .await
            .unwrap()["code"]
            .as_str()
            .unwrap()
            .to_string();
    let (status, out) = command(f, slack_user, &format!("link {code}"), "").await;
    assert_eq!(status, 200, "{out}");
    assert!(out["text"].as_str().unwrap().contains("Connected"));
}

async fn add_app(f: &Fixture, id: &str, title: &str, deadline: i64) -> String {
    let access = token();
    let stored = access.clone();
    let (id, title) = (id.to_string(), title.to_string());
    f.db.transact(move |conn, _| {
        conn.execute(
            "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,closed,access,version,state)
             VALUES(?1,1,?2,'<!doctype html><html><body>ok</body></html>','{}',1,?3,NULL,?4,0,'{}')",
            params![id, title, deadline, stored],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    access
}

async fn open_share(f: &Fixture, access: &str) -> (u16, Value) {
    let req = Request::get(format!("/api/share/{access}"))
        .header("host", "test.ts.net")
        .body(Body::empty())
        .unwrap();
    send(f, req).await
}

async fn set_alert(f: &Fixture, owner: &str, app: &str, channel: &str) -> Value {
    let (status, out) = command(f, owner, &format!("alerts {app} <#{channel}>"), "").await;
    assert_eq!(status, 200, "{out}");
    assert!(
        out["text"].as_str().unwrap().contains("will post in"),
        "{out}"
    );
    out
}

async fn mute(f: &Fixture, user: &str, app: &str, channel: &str) -> (u16, Value) {
    let payload = json!({
        "type": "block_actions",
        "team": {"id": "T1"},
        "channel": {"id": channel},
        "user": {"id": user, "team_id": "T1"},
        "actions": [{"action_id": "untl_mute", "value": json!({"a": app}).to_string()}]
    });
    let body = format!("payload={}", enc(&payload.to_string()));
    post_signed(
        f,
        "/api/slack/interactions",
        "application/x-www-form-urlencoded",
        &body,
    )
    .await
}

#[tokio::test]
async fn unsigned_or_stale_slack_requests_are_refused() {
    let _one = SERIAL.lock().await;
    let f = Fixture::new().await;

    let body = "team_id=T1&user_id=U1&channel_id=C1&text=help&trigger_id=t1";
    let (status, out) = post_signed(
        &f,
        "/api/slack/command",
        "application/x-www-form-urlencoded",
        body,
    )
    .await;
    assert_eq!(status, 200, "{out}");

    // Missing signature headers.
    let unsigned = Request::post("/api/slack/command")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from(body))
        .unwrap();
    let (status, out) = send(&f, unsigned).await;
    assert_eq!(status, 401);
    assert!(!out.to_string().contains(SECRET));
    assert!(!out.to_string().contains(BOT));

    // Signed with an old timestamp: outside the replay window.
    let old = crate::model::now() / 1000 - 600;
    let old_sig = sign_for_test(SECRET, old, body.as_bytes());
    let (status, _) = send(
        &f,
        signed_request(
            "/api/slack/command",
            "application/x-www-form-urlencoded",
            body,
            old,
            &old_sig,
        ),
    )
    .await;
    assert_eq!(status, 401);

    // Right timestamp, wrong secret.
    let now = crate::model::now() / 1000;
    let wrong = sign_for_test("another-secret", now, body.as_bytes());
    let (status, _) = send(
        &f,
        signed_request(
            "/api/slack/command",
            "application/x-www-form-urlencoded",
            body,
            now,
            &wrong,
        ),
    )
    .await;
    assert_eq!(status, 401);

    // Events and interactions are checked the same way.
    let event = json!({"type": "url_verification", "challenge": "c-123"}).to_string();
    let (status, out) = post_signed(&f, "/api/slack/events", "application/json", &event).await;
    assert_eq!(status, 200);
    assert_eq!(out["challenge"], "c-123");
    let unsigned_event = Request::post("/api/slack/events")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(event))
        .unwrap();
    assert_eq!(send(&f, unsigned_event).await.0, 401);

    let payload = format!("payload={}", enc("{}"));
    let (status, _) = post_signed(
        &f,
        "/api/slack/interactions",
        "application/x-www-form-urlencoded",
        &payload,
    )
    .await;
    assert_eq!(status, 200);
    let unsigned_click = Request::post("/api/slack/interactions")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from(payload))
        .unwrap();
    assert_eq!(send(&f, unsigned_click).await.0, 401);
}

#[tokio::test]
async fn only_paired_owners_and_builders_can_create_and_close_apps() {
    let _one = SERIAL.lock().await;
    let f = Fixture::new().await;
    pair(&f, "U_OWNER", "owner@example.test").await;
    pair(&f, "U_BUILDER", "builder@example.test").await;
    pair(&f, "U_VIEWER", "viewer@example.test").await;

    let projects = |db: Database| async move {
        db.transact(|conn, _| {
            Ok(conn.query_row("SELECT COUNT(*) FROM projects", [], |r| r.get::<_, i64>(0))?)
        })
        .await
        .unwrap()
    };

    // A Slack user who never paired cannot create anything.
    let (status, out) = command(&f, "U_STRANGER", "build a hackathon portal", "t0").await;
    assert_eq!(status, 200);
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("Link your workspace"),
        "{out}"
    );
    assert_eq!(projects(f.db.clone()).await, 0);

    // A builder creates a draft from a starter line, with a Studio link and Open button.
    let (status, out) = command(&f, "U_BUILDER", "build a hackathon portal", "t1").await;
    assert_eq!(status, 200, "{out}");
    let text = out["text"].as_str().unwrap();
    assert!(text.contains("Hackathon portal"), "{out}");
    assert!(text.contains("/#project-"), "{out}");
    let open = out["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["type"] == "actions")
        .and_then(|b| b["elements"][0].get("url"))
        .and_then(Value::as_str)
        .unwrap();
    assert!(open.contains("/#project-"));
    assert_eq!(projects(f.db.clone()).await, 1);

    // A POC line matches the Sales POC template before the normal builder.
    let (status, out) = command(&f, "U_OWNER", "a sales POC for the call", "t2").await;
    assert_eq!(status, 200, "{out}");
    assert!(out["text"].as_str().unwrap().contains("Sales POC"), "{out}");
    assert_eq!(projects(f.db.clone()).await, 2);

    // A viewer cannot create.
    let (status, out) = command(&f, "U_VIEWER", "build an admin console", "t3").await;
    assert_eq!(status, 200);
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("Viewers cannot create"),
        "{out}"
    );
    assert_eq!(projects(f.db.clone()).await, 2);

    let deadline = crate::model::now() + 3 * 24 * 3600 * 1000;
    add_app(&f, "app-alpha", "Alpha review", deadline).await;
    add_app(&f, "app-beta", "Beta review", deadline).await;

    let closed = |db: Database, id: &'static str| async move {
        db.transact(move |conn, _| {
            Ok(conn.query_row(
                "SELECT closed IS NOT NULL FROM custom_apps WHERE id=?1",
                [id],
                |r| r.get::<_, bool>(0),
            )?)
        })
        .await
        .unwrap()
    };

    // Unpaired and viewer close attempts change nothing.
    let (_, out) = command(&f, "U_STRANGER", "close app-alpha", "t4").await;
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("Link your workspace"),
        "{out}"
    );
    assert!(!closed(f.db.clone(), "app-alpha").await);
    let (_, out) = command(&f, "U_VIEWER", "close app-alpha", "t5").await;
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("Viewers cannot close"),
        "{out}"
    );
    assert!(!closed(f.db.clone(), "app-alpha").await);

    // The active app list shows the end date.
    let (_, out) = command(&f, "U_BUILDER", "apps", "t6").await;
    let text = out["text"].as_str().unwrap();
    assert!(
        text.contains("Alpha review") && text.contains("Beta review"),
        "{out}"
    );
    assert!(text.contains("ends"), "{out}");

    // A builder closes by title.
    let (_, out) = command(&f, "U_BUILDER", "close Alpha review", "t7").await;
    assert!(out["text"].as_str().unwrap().contains("Closed"), "{out}");
    assert!(closed(f.db.clone(), "app-alpha").await);

    // Only the owner picks the alert channel.
    let (_, out) = command(&f, "U_BUILDER", "alerts app-beta <#C0ALERT01>", "t8").await;
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("Only a workspace owner"),
        "{out}"
    );

    // A mention replies in its thread with the draft link and Open button,
    // once even when Slack retries the same event.
    let event = json!({
        "type": "event_callback",
        "team_id": "T1",
        "event_id": "Ev-100",
        "event": {
            "type": "app_mention",
            "user": "U_BUILDER",
            "channel": "C_ROOM",
            "text": "<@UBOT> create a hackathon portal",
            "ts": "111.100",
            "thread_ts": "100.100"
        }
    })
    .to_string();
    for _ in 0..2 {
        let (status, out) = post_signed(&f, "/api/slack/events", "application/json", &event).await;
        assert_eq!(status, 200, "{out}");
        assert_eq!(out["ok"], json!(true));
    }
    let posts = f.posts();
    assert_eq!(posts.len(), 1, "{posts:?}");
    assert_eq!(posts[0]["channel"], "C_ROOM");
    assert_eq!(posts[0]["thread_ts"], "100.100");
    assert!(posts[0]["text"].as_str().unwrap().contains("/#project-"));
    let has_open = posts[0]["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| b.get("elements").and_then(Value::as_array))
        .flatten()
        .any(|e| {
            e.get("url")
                .and_then(Value::as_str)
                .is_some_and(|u| u.contains("/#project-"))
        });
    assert!(has_open, "{posts:?}");
}

#[tokio::test]
async fn alerts_go_only_to_the_chosen_channel_and_can_be_muted() {
    let _one = SERIAL.lock().await;
    let f = Fixture::new().await;
    pair(&f, "U_OWNER", "owner@example.test").await;

    let now = crate::model::now();
    let deadline = now + 3 * 24 * 3600 * 1000;
    let access_a = add_app(&f, "app-a", "Prospect POC", deadline).await;
    let access_b = add_app(&f, "app-b", "Other POC", deadline).await;
    set_alert(&f, "U_OWNER", "app-a", "C0ALERT01").await;
    set_alert(&f, "U_OWNER", "app-b", "C0OTHER01").await;

    // First guest open posts one alert to the chosen channel.
    let (status, _) = open_share(&f, &access_a).await;
    assert_eq!(status, 200);
    let posts = f.posts();
    assert_eq!(posts.len(), 1, "{posts:?}");
    assert_eq!(posts[0]["channel"], "C0ALERT01");
    let blocks = posts[0]["blocks"].as_array().unwrap();
    let mute_action = blocks
        .iter()
        .find(|b| b["type"] == "actions")
        .and_then(|b| b["elements"][0].get("action_id"))
        .and_then(Value::as_str);
    assert_eq!(mute_action, Some("untl_mute"));
    assert!(
        f.slack
            .auth
            .lock()
            .unwrap()
            .iter()
            .all(|a| a == &format!("Bearer {BOT}"))
    );

    // A second open does not post again.
    open_share(&f, &access_a).await;
    assert_eq!(f.posts().len(), 1);

    // Mute app B from its alert button, then its opens and end post nothing.
    let (status, out) = mute(&f, "U_OWNER", "app-b", "C0OTHER01").await;
    assert_eq!(status, 200, "{out}");
    assert_eq!(out["replace_original"], json!(true));
    open_share(&f, &access_b).await;
    assert_eq!(f.posts().len(), 1, "a muted app must not post");

    // 24 hours before the end: one reminder to the same channel.
    let posted = sweep_alerts(&f.db, deadline - 3_600_000).await.unwrap();
    assert_eq!(posted, 1);
    let posts = f.posts();
    assert_eq!(posts.len(), 2);
    assert_eq!(posts[1]["channel"], "C0ALERT01");
    assert!(
        posts[1]["text"]
            .as_str()
            .unwrap()
            .contains("ends in 24 hours")
    );
    assert_eq!(sweep_alerts(&f.db, deadline - 3_600_000).await.unwrap(), 0);

    // At the end: one-line summary for A, none for muted B.
    let posted = sweep_alerts(&f.db, deadline + 1).await.unwrap();
    assert_eq!(posted, 1);
    let posts = f.posts();
    assert_eq!(posts.len(), 3);
    assert_eq!(posts[2]["channel"], "C0ALERT01");
    let summary = posts[2]["text"].as_str().unwrap();
    assert!(summary.contains("ended"), "{summary}");
    assert!(summary.contains("prospect"), "{summary}");

    // Only the chosen channels ever received a message.
    assert!(posts.iter().all(|p| p["channel"] == "C0ALERT01"));
    assert!(f.posts().iter().all(|p| p["channel"] != "C0OTHER01"));

    // A channel gets at most five alert posts a minute.
    for i in 0..6 {
        let id = format!("rate-{i}");
        let access = add_app(
            &f,
            &id,
            &format!("Rate app {i}"),
            deadline + 7 * 24 * 3600 * 1000,
        )
        .await;
        set_alert(&f, "U_OWNER", &id, "C0RATE01").await;
        open_share(&f, &access).await;
    }
    let rate_posts = f
        .posts()
        .iter()
        .filter(|p| p["channel"] == "C0RATE01")
        .count();
    assert_eq!(rate_posts, 5);
}
