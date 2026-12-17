use crate::{
    api::router,
    db::Database,
    model::{now, token},
    steps,
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, atomic::{AtomicUsize, Ordering}},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("live-test-{}", token()))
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
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
    let mut req = if body.is_null() {
        Request::get(path)
    } else {
        Request::post(path)
    };
    req = req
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
    let out: Value = serde_json::from_slice(&bytes).unwrap();
    (code, out, cookie)
}

async fn ok(app: &Router, cookie: &str, path: &str, body: Value) -> Value {
    let (code, out, _) = call(app, cookie, path, body).await;
    assert_eq!(code, 200, "{path} returned {out}");
    out
}

async fn signup(app: &Router, name: &str) -> String {
    let (code, out, cookie) = call(
        app,
        "",
        "/api/signup",
        json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    cookie.split(';').next().unwrap().into()
}

fn steps_json() -> Value {
    json!([{
        "name": "triage",
        "label": "Triage",
        "kind": "record",
        "auto": true,
        "instruction": "Pick a category and write a short note.",
        "input": ["title"],
        "output": {"category": ["food", "other"], "note": "text", "urgent": "yesno", "score": "number"}
    }])
}

async fn launch(app: &Router, cookie: &str, steps: Value, ai_limit: Option<i64>) -> Value {
    let mut body = json!({
        "title": "Live board",
        "html": "<!doctype html><html><head><title>Live board</title></head><body><script>window.untl.records</script></body></html>",
        "selection": [],
        "deadline": now() + 600_000,
        "server": "",
        "steps": steps,
    });
    if let Some(limit) = ai_limit {
        body["aiLimit"] = json!(limit);
    }
    ok(app, cookie, "/api/apps", body).await
}

async fn fake_model(replies: Vec<&'static str>) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    tokio::spawn(async move {
        for content in replies {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            counter.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 16384];
            let _ = stream.read(&mut buf).await;
            let payload = json!({
                "model": "fake-model",
                "usage": {"total_tokens": 10, "cost": 0.001},
                "choices": [{"message": {"content": content}}]
            })
            .to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                payload.len(),
                payload
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    (url, hits)
}

pub(crate) static MODEL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
async fn two_guests_add_two_hundred_records_at_once_and_none_is_lost() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = launch(&f.app, &owner, json!([]), None).await;
    let token = app["token"].as_str().unwrap().to_string();
    let mut tasks = Vec::new();
    for guest in 0..2 {
        for i in 0..100 {
            let app = f.app.clone();
            let path = format!("/api/share/{token}/records");
            tasks.push(tokio::spawn(async move {
                call(&app, "", &path, json!({"fields":{"title":format!("item {guest}-{i}"),"guest":guest}})).await
            }));
        }
    }
    let mut added = 0;
    for task in tasks {
        let (code, out, _) = task.await.unwrap();
        assert_eq!(code, 200, "{out}");
        added += 1;
    }
    assert_eq!(added, 200);
    let poll = ok(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert_eq!(poll["count"], 200);
    assert_eq!(poll["pages"].as_object().unwrap().len(), 8);
    let mut ids = std::collections::HashSet::new();
    for page in poll["pages"].as_object().unwrap().values() {
        for record in page["records"].as_array().unwrap() {
            ids.insert(record["id"].as_str().unwrap().to_string());
        }
    }
    assert_eq!(ids.len(), 200);
}

#[tokio::test]
async fn one_app_token_cannot_read_change_or_run_on_another_app() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let a = launch(&f.app, &owner, steps_json(), None).await;
    let b = launch(&f.app, &owner, steps_json(), None).await;
    let ta = a["token"].as_str().unwrap();
    let tb = b["token"].as_str().unwrap();
    ok(&f.app, "", &format!("/api/share/{tb}/records"), json!({"fields":{"title":"b1"}})).await;
    ok(&f.app, "", &format!("/api/share/{tb}/records"), json!({"fields":{"title":"b2"}})).await;
    ok(&f.app, "", &format!("/api/share/{ta}/records"), json!({"fields":{"title":"a1"}})).await;
    let poll_b = ok(&f.app, "", &format!("/api/share/{tb}/records"), Value::Null).await;
    assert_eq!(poll_b["count"], 2);
    // Reading through A's token never shows B's records.
    let poll_a = ok(&f.app, "", &format!("/api/share/{ta}/records"), Value::Null).await;
    assert_eq!(poll_a["count"], 1);
    assert_eq!(poll_a["pages"]["0"]["records"][0]["fields"]["title"], "a1");
    // Changing B's second record through A's token fails: A has no r2.
    let (code, out, _) = call(&f.app, "", &format!("/api/share/{ta}/records/r2"), json!({"fields":{"title":"hacked"}})).await;
    assert_eq!(code, 404, "{out}");
    // Running a step through A's token on B's second record fails.
    let (code, out, _) = call(&f.app, "", &format!("/api/steps/{ta}"), json!({"step":"triage","id":"r2"})).await;
    assert_eq!(code, 404, "{out}");
    let poll_b2 = ok(&f.app, "", &format!("/api/share/{tb}/records"), Value::Null).await;
    assert_eq!(poll_b2["pages"]["0"]["records"][1]["fields"]["title"], "b2");
}

#[tokio::test]
async fn a_browser_cannot_write_ai_id_at_or_v() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = launch(&f.app, &owner, json!([]), None).await;
    let token = app["token"].as_str().unwrap();
    for body in [
        json!({"fields":{"title":"x"},"ai":{"triage":{"status":"done"}}}),
        json!({"fields":{"title":"x"},"id":"r99"}),
        json!({"fields":{"title":"x"},"at":1}),
        json!({"fields":{"title":"x"},"v":99}),
    ] {
        let (code, _, _) = call(&f.app, "", &format!("/api/share/{token}/records"), body).await;
        assert_eq!(code, 400);
    }
    let added = ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":"x"}})).await;
    assert_eq!(added["record"]["ai"], json!({}));
    let (code, _, _) = call(&f.app, "", &format!("/api/share/{token}/records/r1"), json!({"fields":{"title":"y"},"ai":{"triage":{"status":"done"}}})).await;
    assert_eq!(code, 400);
    let poll = ok(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert_eq!(poll["pages"]["0"]["records"][0]["ai"], json!({}));
}

#[tokio::test]
async fn a_step_not_in_the_app_is_refused() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = launch(&f.app, &owner, steps_json(), None).await;
    let token = app["token"].as_str().unwrap();
    ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":"x"}})).await;
    let (code, out, _) = call(&f.app, "", &format!("/api/steps/{token}"), json!({"step":"other","id":"r1"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("not in the app"));
}

#[tokio::test]
async fn the_app_ai_limit_holds_under_ten_parallel_calls() {
    let _guard = MODEL_LOCK.lock().await;
    let (url, hits) = fake_model(vec![
        "{\"category\":\"food\",\"note\":\"ok\",\"urgent\":true,\"score\":1}",
        "{\"category\":\"food\",\"note\":\"ok\",\"urgent\":true,\"score\":1}",
    ])
    .await;
    steps::set_test_key(Some("synthetic"));
    steps::set_test_endpoint(Some(&url));
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = launch(&f.app, &owner, steps_json(), Some(50)).await;
    let token = app["token"].as_str().unwrap().to_string();
    let id = app["id"].as_str().unwrap().to_string();
    ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":"x"}})).await;
    let ident = id.clone();
    f.db.transact(move |conn, _| {
        conn.execute("UPDATE live_apps SET ai_limit=2 WHERE app=?1", [&ident])?;
        Ok(())
    })
    .await
    .unwrap();
    for i in 2..=10 {
        ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":format!("x{i}")}})).await;
    }
    let mut tasks = Vec::new();
    for i in 1..=10 {
        let app = f.app.clone();
        let path = format!("/api/steps/{token}");
        tasks.push(tokio::spawn(async move {
            call(&app, "", &path, json!({"step":"triage","id":format!("r{i}")})).await
        }));
    }
    let mut ok_count = 0;
    let mut limited = 0;
    for task in tasks {
        let (code, out, _) = task.await.unwrap();
        if code == 200 {
            ok_count += 1;
        } else if code == 429 {
            limited += 1;
            assert!(out["error"].is_string());
        } else {
            panic!("unexpected status {code}: {out}");
        }
    }
    assert_eq!(ok_count, 2, "only the two allowed calls run");
    assert_eq!(limited, 8);
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    steps::set_test_key(None);
    steps::set_test_endpoint(None);
}

#[tokio::test]
async fn a_closed_app_refuses_poll_add_update_and_run() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = launch(&f.app, &owner, steps_json(), None).await;
    let token = app["token"].as_str().unwrap().to_string();
    let id = app["id"].as_str().unwrap().to_string();
    ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":"x"}})).await;
    ok(&f.app, &owner, &format!("/api/apps/{id}/close"), json!({})).await;
    for (path, body) in [
        (format!("/api/share/{token}/records"), json!({"fields":{"title":"y"}})),
        (format!("/api/share/{token}/records/r1"), json!({"fields":{"title":"y"}})),
        (format!("/api/steps/{token}"), json!({"step":"triage","id":"r1"})),
    ] {
        let (code, out, _) = call(&f.app, "", &path, body).await;
        assert_eq!(code, 410, "{path}: {out}");
    }
    let (code, out, _) = call(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert_eq!(code, 410, "{out}");
    // The owner still sees the records after close.
    let owned = ok(&f.app, &owner, &format!("/api/apps/{id}/records"), Value::Null).await;
    assert_eq!(owned["records"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_wrong_enum_fails_after_one_retry_without_leaking_the_instruction() {
    let _guard = MODEL_LOCK.lock().await;
    let wrong = "{\"category\":\"drink\",\"note\":\"ok\",\"urgent\":true,\"score\":1}";
    let (url, hits) = fake_model(vec![wrong, wrong]).await;
    steps::set_test_key(Some("synthetic"));
    steps::set_test_endpoint(Some(&url));
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let mut steps_value = steps_json();
    steps_value[0]["instruction"] = json!("SECRET_INSTRUCTION_DO_NOT_LEAK pick food or other");
    let app = launch(&f.app, &owner, steps_value, None).await;
    let token = app["token"].as_str().unwrap();
    ok(&f.app, "", &format!("/api/share/{token}/records"), json!({"fields":{"title":"soup"}})).await;
    let (code, out, _) = call(&f.app, "", &format!("/api/steps/{token}"), json!({"step":"triage","id":"r1"})).await;
    assert_eq!(code, 200, "{out}");
    let entry = &out["record"]["ai"]["triage"];
    assert_eq!(entry["status"], "failed");
    assert_eq!(entry["error"], "The AI reply did not match the required fields.");
    let text = out.to_string();
    assert!(!text.contains("SECRET_INSTRUCTION_DO_NOT_LEAK"));
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    steps::set_test_key(None);
    steps::set_test_endpoint(None);
}

#[tokio::test]
async fn an_old_database_and_an_old_app_without_records_still_open() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    // An app launched without steps has no live row and behaves as before.
    let old = launch(&f.app, &owner, json!([]), None).await;
    assert!(old.get("steps").is_none() || old["steps"] == json!([]));
    let token = old["token"].as_str().unwrap();
    let poll = ok(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert_eq!(poll["count"], 0);
    assert_eq!(poll["steps"], json!([]));
    assert_eq!(poll["pages"], json!({}));
    let guest = ok(&f.app, "", &format!("/api/share/{token}"), Value::Null).await;
    assert_eq!(guest["title"], "Live board");
    // Drop the new tables, then reopen the same file as an old database would.
    f.db.transact(|conn, _| {
        conn.execute_batch(
            "DROP TABLE live_apps; DROP TABLE live_records; DROP TABLE live_pages;
             DROP TABLE live_claims; DROP TABLE live_rates; DROP TABLE skill_steps;",
        )?;
        Ok(())
    })
    .await
    .unwrap();
    let reopened = Database::open(f.path.clone()).unwrap();
    let app = router(reopened, f.path.with_extension("dist"));
    let poll = ok(&app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert_eq!(poll["count"], 0);
    let owned = ok(&app, &owner, &format!("/api/apps/{}/records", old["id"].as_str().unwrap()), Value::Null).await;
    assert_eq!(owned["records"], json!([]));
    let _ = StatusCode::OK;
    let _ = Duration::from_secs(1);
}
