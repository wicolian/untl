//! The promises other code and people rely on: which files a build may touch,
//! when the loop stops, that a change keeps the files of the last turn, and
//! that a build belongs to one account. Nexus and the sandbox are stand-ins.
use super::*;
use crate::model::token;
use axum::{
    body::{Body, to_bytes},
    http::{HeaderValue, Request, header},
    response::IntoResponse,
};
use std::path::PathBuf;
use tower::ServiceExt;

const PAGE: &str = "<!doctype html><html><head><title>x</title></head><body><div id=\"root\">BODY</div></body></html>";

/// A Nexus that gives the same tool calls every time and counts its requests.
async fn nexus(calls: Value) -> (String, Arc<Mutex<Vec<Value>>>) {
    let seen: Arc<Mutex<Vec<Value>>> = Default::default();
    let log = seen.clone();
    let delta: Vec<Value> = calls
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, c)| json!({"index": i, "id": format!("c{i}"), "function": {"name": c[0], "arguments": c[1].to_string()}}))
        .collect();
    let reply = format!(
        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
        json!({"model": "test-model", "choices": [{"delta": {"content": "", "tool_calls": delta}, "finish_reason": "tool_calls"}]}),
        json!({"model": "test-model", "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cost": 0.001}}),
    );
    let app = Router::new().route(
        "/",
        post(move |Json(body): Json<Value>| async move {
            log.lock().unwrap().push(body);
            ([(header::CONTENT_TYPE, "text/event-stream")], reply).into_response()
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (address, seen)
}

/// Every build passes and the page carries the text of App.tsx.
fn passing() -> sandbox::Sandbox {
    sandbox::Sandbox::Fake(Arc::new(|files, _packages| {
        Ok(sandbox::Reply {
            ok: true,
            html: Some(PAGE.replace("BODY", &files["src/App.tsx"].replace(['<', '>'], ""))),
            ..Default::default()
        })
    }))
}

fn broken() -> sandbox::Sandbox {
    sandbox::Sandbox::Fake(Arc::new(|_, _packages| {
        Ok(sandbox::Reply {
            exit_code: 1,
            diagnostics: vec![sandbox::Diagnostic {
                file: "src/App.tsx".into(),
                line: 1,
                col: 1,
                message: "TS1005: broken".into(),
            }],
            ..Default::default()
        })
    }))
}

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("builder-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: crate::api::router(db.clone(), path.with_extension("dist")), db, path }
    }
    async fn call(&self, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
        let request = if body.is_null() { Request::get(path) } else { Request::post(path) }
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, cookie)
            .body(Body::from(body.to_string()))
            .unwrap();
        let reply = self.app.clone().oneshot(request).await.unwrap();
        let (code, set) = (reply.status().as_u16(), reply.headers().get(header::SET_COOKIE).cloned());
        let bytes = to_bytes(reply.into_body(), usize::MAX).await.unwrap();
        let cookie = set.map(|c| c.to_str().unwrap().split(';').next().unwrap().to_owned());
        (code, serde_json::from_slice(&bytes).unwrap_or_default(), cookie.unwrap_or_default())
    }
    async fn signup(&self, name: &str) -> String {
        let body = json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"});
        self.call("", "/api/signup", body).await.2
    }
    /// One whole turn, from the request of a person to the saved version.
    async fn turn(&self, cookie: &str, project: Option<String>, prompt: &str, code: &str) -> (Value, Vec<Value>) {
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_str(cookie).unwrap());
        let input = Start { prompt: prompt.into(), selection: vec![], project: project.clone(), fault: String::new(), asked: vec![], intent: None, plan: None };
        let prepared = self.db.transact(move |conn, _| prepare(conn, &headers, input)).await.unwrap();
        let user = prepared.owner;
        let mut calls = vec![json!(["write_file", {"path": "src/App.tsx", "content": code}])];
        if project.is_none() {
            calls.push(json!(["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}]));
            calls.push(json!(["write_file", {"path": "src/lib/first.ts", "content": "export const first = 1;"}]));
        }
        calls.push(json!(["build", {}]));
        calls.push(json!(["finish", {"summary": format!("Did: {prompt}"), "needs": [{"name": "github", "why": "To read pull requests."}]}]));
        let (endpoint, seen) = nexus(json!(calls)).await;
        let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing()).await;
        assert!(ending.ok, "{}", ending.message);
        let saved = store(&self.db, user, project, prompt, ending).await.unwrap_or_else(|e| panic!("{}", e.message()));
        let asked = seen.lock().unwrap().clone();
        (saved, asked)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
    }
}

const APP: &str = "export default function App() { return <main>One</main>; }";

#[test]
fn only_the_apps_own_source_files_can_change() {
    let mut project = files::Project::default();
    for path in [
        "src/../package.json", "../x.ts", "/src/App.tsx", "src//App.tsx", "src/./App.tsx", "src\\App.tsx",
        "package.json", "vite.config.ts", "index.html", "src/run.sh", "src/a\n.ts", "",
        "src/lib/untl.ts", "src/components/ui/button.tsx", "src/components/ui/new.tsx",
    ] {
        assert!(project.write(path, "x").is_err(), "{path:?} was written");
        assert!(project.delete(path).is_err(), "{path:?} was deleted");
    }
    assert!(project.edit("src/lib/untl.ts", "export", "xport").is_err());
    assert!(project.files.is_empty());
    project.write("src/App.tsx", "a b a").unwrap();
    assert!(project.edit("src/App.tsx", "a", "c").is_err(), "an unclear edit must be refused");
    project.edit("src/App.tsx", "b", "c").unwrap();
    assert_eq!(project.read("src/App.tsx").unwrap(), "a c a");
    // Files stored before a rule existed are checked again.
    let old = Files::from([("src/lib/untl.ts".into(), "x".into()), ("src/App.tsx".into(), "y".into())]);
    assert_eq!(files::Project::new(old).files.len(), 1);
}

#[tokio::test]
async fn the_loop_stops_at_its_cap_and_never_passes_a_broken_build() {
    let (endpoint, seen) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": "broken"}], ["build", {}],
        ["finish", {"summary": "Done", "needs": []}]
    ]))
    .await;
    let job = agent::Job {
        prompt: "An app".into(), metadata: json!([]), connections: String::new(), missing: vec![],
        past: vec![], files: Files::new(), notes: String::new(), starter: None, intent: None, plan: None, vision: Default::default(),
        packages: Value::Null,
    };
    let client = nexus::Nexus::new(&endpoint, "key").unwrap();
    let steps = agent::Steps::new(Box::new(|_| {}));
    let ended = agent::run(job, &client, &broken(), steps, Default::default(), 4).await;
    let Err(failed) = ended else { panic!("a broken build was handed over") };
    assert_eq!(seen.lock().unwrap().len(), 4);
    assert_eq!(failed.calls.len(), 4, "every reply is counted, also in a failed build");
}

#[tokio::test]
async fn the_design_lint_reaches_the_model_and_the_review_never_claims_a_pass_it_did_not_get() {
    // The stand-in model writes a gradient hero and never fixes it.
    let slop = "export default function App() {\n  return <main className=\"bg-gradient-to-r from-purple-500\">One</main>;\n}";
    let (endpoint, seen) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": slop}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
        ["build", {}],
        ["finish", {"summary": "Done", "needs": []}]
    ]))
    .await;
    let job = agent::Job {
        prompt: "An app".into(), metadata: json!([]), connections: String::new(), missing: vec![],
        past: vec![], files: Files::new(), notes: String::new(), starter: None, intent: None, plan: None, vision: Default::default(),
        packages: Value::Null,
    };
    let client = nexus::Nexus::new(&endpoint, "key").unwrap();
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let steps = agent::Steps::new(Box::new(move |step| sink.lock().unwrap().push(step)));
    let ended = agent::run(job, &client, &passing(), steps, Default::default(), 6).await;
    assert!(ended.is_ok(), "the review holds the agent once, then lets it finish");
    // The build result the model reads carries the design lint, with the line.
    let second = seen.lock().unwrap()[1]["messages"].to_string();
    assert!(second.contains("Design lint") && second.contains("src/App.tsx:2 uses bg-gradient-to-"), "{second}");
    // The last review step says what is left; it never says passed.
    let log = log.lock().unwrap();
    let review: Vec<&Value> = log.iter().filter(|s| s["kind"] == "review").collect();
    assert!(!review.is_empty(), "no review step");
    assert!(review.iter().all(|s| s["state"] == "fail" && !s["text"].as_str().unwrap().contains("passed")), "{review:?}");
}

#[tokio::test]
async fn a_change_keeps_the_files_and_a_restore_forgets_what_was_undone() {
    let f = Fixture::new();
    let me = f.signup("ann").await;
    let (one, _) = f.turn(&me, None, "Make the first thing", APP).await;
    assert_eq!(one["needs"][0]["name"], "github");
    assert_eq!(one["receipt"]["tokens"], 15);
    let id = one["project"].as_str().unwrap().to_owned();
    let (two, asked) = f.turn(&me, Some(id.clone()), "Make it blue", &APP.replace("One", "Zebra")).await;
    assert_eq!((&two["project"], &two["version"]["n"]), (&json!(id), &json!(2)));
    let asked = asked[0]["messages"].to_string();
    assert!(asked.contains("export const first = 1;") && asked.contains("Make the first thing"));
    let path = format!("/api/projects/{id}");
    let source = f.call(&me, &format!("{path}/versions/2"), Value::Null).await.1["source"].clone();
    assert!(source["files"]["src/lib/first.ts"].is_string() && source["files"]["src/App.tsx"].as_str().unwrap().contains("Zebra"));

    assert_eq!(f.call(&me, &format!("{path}/restore"), json!({"n": 1})).await.0, 200);
    // A theme change in Studio saves the same page again. It is still this project.
    let restored = f.call(&me, &format!("{path}/versions/3"), Value::Null).await.1;
    let mut parts = appfile::parse(restored["file"].as_str().unwrap()).unwrap();
    parts.title = "New name".into();
    let saved = f.call(&me, &format!("{path}/versions"), json!({"file": appfile::write(&parts), "message": "Draft saved"})).await;
    assert_eq!(saved.0, 200, "{}", saved.1);
    let (_, asked) = f.turn(&me, Some(id.clone()), "Make it green", &APP.replace("One", "Yak")).await;
    let asked = asked[0]["messages"].to_string();
    assert!(asked.contains("<main>One</main>") && asked.contains("New name") && asked.contains("Make the first thing"));
    assert!(!asked.contains("Make it blue") && !asked.contains("Zebra"), "an undone turn came back");
}

#[test]
fn the_router_picks_a_template_for_a_template_shaped_prompt() {
    let meta = json!({"datasets": [
        {"name": "Accounts", "fields": ["account_id", "name", "arr"], "key": "account_id",
         "sample": [{"account_id": "a1", "name": "One", "arr": 10}]},
        {"name": "Deals", "fields": ["deal_id", "account_id", "name", "stage", "amount", "discount_pct"], "key": "deal_id",
         "sample": [{"deal_id": "d1", "account_id": "a1", "name": "Deal", "stage": "Proposal", "amount": 100, "discount_pct": 25}]},
        {"name": "Usage", "fields": ["usage_id", "account_id", "week", "active_users", "health_score"], "key": "usage_id",
         "sample": [{"usage_id": "u1", "account_id": "a1", "week": "2026-11-30", "active_users": 10, "health_score": 70}]}
    ]});
    let chosen = |prompt: &str| starters::pick(prompt, &meta).map(|s| s.id);
    assert_eq!(chosen("Renewal tracker for my book of accounts").as_deref(), Some("tracker"));
    assert_eq!(chosen("Approval flow for discount requests over 20%").as_deref(), Some("approval"));
    assert_eq!(chosen("Integration preview showing Acme's tickets flowing into Jira").as_deref(), Some("integration"));
    assert_eq!(chosen("Partner portal for our Q1 summit").as_deref(), Some("portal"));
    assert_eq!(chosen("Usage dashboard for Acme's admins, ending when the deal closes").as_deref(), Some("dashboard"));
    assert_eq!(chosen("Make a thing"), None);
    let starter = starters::pick("Renewal tracker for my book of accounts", &meta).expect("a starter");
    assert!(starter.files.contains_key("src/App.tsx") && starter.files.contains_key("src/untl.json"));
    assert!(starter.files["src/map-config.ts"].contains("dataset(\"Accounts\")"));
    assert!(starter.files["src/untl.json"].contains("\"tables\"") && starter.files["src/untl.json"].contains("\"label\""));
}

#[tokio::test]
async fn a_build_belongs_to_the_account_that_started_it() {
    let f = Fixture::new();
    let (ann, ben) = (f.signup("ann").await, f.signup("ben").await);
    let (one, _) = f.turn(&ann, None, "Make a thing", APP).await;
    let build = token();
    BUILDS.lock().unwrap().insert(build.clone(), Running {
        owner: 1, at: Instant::now(), started: 1, state: "running", steps: vec![], result: Value::Null,
        error: String::new(), cancel: Default::default(),
    });
    let path = format!("/api/builds/{build}");
    assert_eq!(f.call(&ann, &path, Value::Null).await.0, 200);
    for (cookie, code) in [(ben.as_str(), 404), ("", 401)] {
        assert_eq!(f.call(cookie, &path, Value::Null).await.0, code);
        assert_eq!(f.call(cookie, &format!("{path}/cancel"), json!({})).await.0, code);
    }
    assert!(!with(&build, |b| b.cancel.load(Ordering::Relaxed)).unwrap());
    BUILDS.lock().unwrap().remove(&build);
    // Another account's project cannot be read through a build either.
    let start = json!({"prompt": "Show me", "project": one["project"]});
    assert_eq!(f.call(&ben, "/api/builds", start).await.0, 404);
}

#[tokio::test]
async fn a_question_makes_no_version_and_a_mixed_turn_keeps_its_answer() {
    let f = Fixture::new();
    let me = f.signup("ann").await;
    let (one, _) = f.turn(&me, None, "Make a thing", APP).await;
    let id = one["project"].as_str().unwrap().to_owned();
    async fn ask(f: &Fixture, cookie: &str, prompt: &str, project: Option<String>) -> Prepared {
        let input = Start { prompt: prompt.into(), selection: vec![], project, fault: String::new(), asked: vec![], intent: None, plan: None };
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_str(cookie).unwrap());
        f.db.transact(move |conn, _| prepare(conn, &h, input)).await.unwrap()
    }
    // A pure question: the model reads, writes nothing, builds nothing, and answers.
    let prepared = ask(&f, &me, "How does it work?", Some(id.clone())).await;
    let user = prepared.owner;
    let (endpoint, _) = nexus(json!([
        ["read_file", {"path": "src/App.tsx"}],
        ["finish", {"summary": "Answered.", "answer": "## How it works\n\nIt runs in **your browser**.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing()).await;
    assert!(ending.ok, "{}", ending.message);
    assert_eq!(ending.builds, 0, "a question must not run a build");
    assert!(ending.file.is_empty());
    let saved = store(&f.db, user, Some(id.clone()), "How does it work?", ending).await.unwrap();
    assert!(saved.get("version").is_none(), "a question must not make a version");
    let shown = f.call(&me, &format!("/api/projects/{id}"), Value::Null).await.1;
    assert_eq!(shown["versions"].as_array().unwrap().len(), 1);
    assert_eq!(shown["messages"][0]["question"], "How does it work?");
    assert!(shown["messages"][0]["answer"].as_str().unwrap().contains("your browser"));

    // The next turn sees the answered question in its history.
    let (two, asked) = f.turn(&me, Some(id.clone()), "Make it blue", &APP.replace("One", "Zebra")).await;
    assert_eq!(two["version"]["n"], 2);
    let asked = asked[0]["messages"].to_string();
    assert!(asked.contains("How does it work?") && asked.contains("Answered:"));

    // A mixed turn: an explanation and a change together keep both.
    let prepared = ask(&f, &me, "Explain and change", Some(id.clone())).await;
    let user = prepared.owner;
    let (endpoint, _) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": APP.replace("One", "Mixed")}],
        ["build", {}],
        ["finish", {"summary": "Changed the text.", "answer": "It now says Mixed.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing()).await;
    assert!(ending.ok, "{}", ending.message);
    let saved = store(&f.db, user, Some(id.clone()), "Explain and change", ending).await.unwrap();
    assert_eq!(saved["version"]["n"], 3);
    assert_eq!(saved["answer"], "It now says Mixed.");
    let shown = f.call(&me, &format!("/api/projects/{id}"), Value::Null).await.1;
    assert_eq!(shown["versions"][2]["said"]["answer"], "It now says Mixed.");
}

/// A Nexus endpoint and a backup endpoint on one fake server. `nexus` is the
/// status Nexus Auto answers with (0 = hang); the backup always answers.
type Seen = Arc<Mutex<Vec<Value>>>;

async fn chain_server(nexus: u16) -> (String, String, Seen, Seen) {
    let (to_nexus, to_backup): (Seen, Seen) = Default::default();
    let (n, b) = (to_nexus.clone(), to_backup.clone());
    let stream = |model: &str| {
        format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"model": model, "choices": [{"delta": {"content": "Hello"}, "finish_reason": "stop"}]}),
            json!({"model": model, "choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4}}),
        )
    };
    let (good, backup) = (stream("nexus-model"), stream("backup-model"));
    let app = Router::new()
        .route(
            "/nexus",
            post(move |Json(body): Json<Value>| async move {
                n.lock().unwrap().push(body);
                if nexus == 0 {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
                let status = axum::http::StatusCode::from_u16(if nexus == 0 { 200 } else { nexus }).unwrap();
                (status, [(header::CONTENT_TYPE, "text/event-stream")], good).into_response()
            }),
        )
        .route(
            "/backup",
            post(move |Json(body): Json<Value>| async move {
                b.lock().unwrap().push(body);
                ([(header::CONTENT_TYPE, "text/event-stream")], backup).into_response()
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("{base}/nexus"), format!("{base}/backup"), to_nexus, to_backup)
}

fn chained(nexus: &str, backup: &str, breaker: Arc<Mutex<crate::chain::Breaker>>) -> nexus::Nexus {
    let mut client = nexus::Nexus::with_chain(nexus, "key", Some((backup.to_owned(), "backup-model".into())), breaker).unwrap();
    client.first_byte = Duration::from_millis(300);
    client
}

async fn ask_once(client: &nexus::Nexus) -> Result<nexus::Reply, String> {
    let deadline = Instant::now() + Duration::from_secs(20);
    client.ask(&[json!({"role": "user", "content": "hi"})], &json!([]), deadline, &mut |_, _, _| {}).await
}

#[tokio::test]
async fn a_nexus_403_gets_one_retry_before_returning_the_denial() {
    let (url, backup, calls, sent) = chain_server(403).await;
    assert!(ask_once(&chained(&url, &backup, Arc::default())).await.is_err());
    assert_eq!(calls.lock().unwrap().len(), 2);
    assert!(sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_nexus_403_without_a_backup_retries_three_times_and_shows_a_plain_message() {
    let (url, _, calls, _) = chain_server(403).await;
    let client = nexus::Nexus::with_chain(&url, "key", None, Arc::default()).unwrap();
    let error = ask_once(&client).await.unwrap_err();
    assert_eq!(calls.lock().unwrap().len(), 3, "one initial try and two retries");
    assert_eq!(error, crate::chain::REFUSED);
    assert!(!error.contains("Check the key"), "the person has no provider key to check");
}

#[tokio::test]
async fn a_nexus_403_with_a_backup_shows_the_plain_refusal_after_one_retry() {
    let (url, backup, calls, sent) = chain_server(403).await;
    let error = ask_once(&chained(&url, &backup, Arc::default())).await.unwrap_err();
    assert_eq!(calls.lock().unwrap().len(), 2);
    assert!(sent.lock().unwrap().is_empty());
    assert_eq!(error, crate::chain::REFUSED);
}

#[tokio::test]
async fn a_nexus_outage_or_hang_falls_back_and_the_reply_says_who_answered() {
    for (status, cause) in [(503, "503"), (0, "timeout")] {
        let (nexus_url, backup_url, to_nexus, to_backup) = chain_server(status).await;
        let reply = ask_once(&chained(&nexus_url, &backup_url, Arc::default())).await.unwrap();
        assert_eq!(reply.provider, "fireworks-direct", "{status}");
        assert!(reply.fallback.contains(cause), "{status}: {}", reply.fallback);
        assert_eq!(reply.receipt["model"], "backup-model");
        assert_eq!(to_nexus.lock().unwrap().len(), 2, "Nexus gets one retry before the fallback");
        let sent = to_backup.lock().unwrap()[0].clone();
        assert_eq!(sent["model"], "backup-model");
        assert!(sent.get("reasoning_effort").is_none());
    }
}

#[tokio::test]
async fn a_request_nexus_refuses_never_goes_to_the_backup() {
    let (nexus_url, backup_url, to_nexus, to_backup) = chain_server(400).await;
    let breaker: Arc<Mutex<crate::chain::Breaker>> = Arc::default();
    let error = ask_once(&chained(&nexus_url, &backup_url, breaker.clone())).await.unwrap_err();
    assert_eq!(error, crate::generator::status_message(400));
    assert_eq!(to_nexus.lock().unwrap().len(), 1);
    assert!(to_backup.lock().unwrap().is_empty());
    assert!(!breaker.lock().unwrap().is_open(), "a refused request says nothing about Nexus health");
}

#[tokio::test]
async fn repeated_failures_open_the_breaker_and_later_calls_skip_nexus() {
    let (nexus_url, backup_url, to_nexus, _) = chain_server(503).await;
    let breaker: Arc<Mutex<crate::chain::Breaker>> = Arc::default();
    let client = chained(&nexus_url, &backup_url, breaker.clone());
    for _ in 0..crate::chain::THRESHOLD {
        ask_once(&client).await.unwrap();
    }
    assert!(breaker.lock().unwrap().is_open());
    let tried = to_nexus.lock().unwrap().len();
    let reply = ask_once(&client).await.unwrap();
    assert_eq!(to_nexus.lock().unwrap().len(), tried, "an open breaker skips Nexus");
    assert_eq!(reply.provider, "fireworks-direct");
    assert!(reply.fallback.contains("breaker is open"), "{}", reply.fallback);
}

#[tokio::test]
async fn a_healthy_probe_closes_the_breaker() {
    let (nexus_url, backup_url, to_nexus, to_backup) = chain_server(200).await;
    let breaker: Arc<Mutex<crate::chain::Breaker>> = Arc::default();
    let long_ago = Instant::now().checked_sub(crate::chain::OPEN_FOR * 2).unwrap();
    for _ in 0..crate::chain::THRESHOLD {
        breaker.lock().unwrap().fail(long_ago, "Nexus error (503)");
    }
    let reply = ask_once(&chained(&nexus_url, &backup_url, breaker.clone())).await.unwrap();
    assert_eq!(reply.provider, "nexus");
    assert_eq!(to_nexus.lock().unwrap().len(), 1);
    assert!(to_backup.lock().unwrap().is_empty());
    assert!(!breaker.lock().unwrap().is_open());
}

#[test]
fn the_router_picks_a_template_for_ops_and_ticket_prompts() {
    let meta = json!({"datasets": [
        {"name": "Accounts", "fields": ["account_id", "name", "arr"], "key": "account_id",
         "sample": [{"account_id": "a1", "name": "One", "arr": 10}]},
        {"name": "Tickets", "fields": ["ticket_id", "account_id", "subject", "priority", "status"], "key": "ticket_id",
         "sample": [{"ticket_id": "t1", "account_id": "a1", "subject": "Issue", "priority": "high", "status": "open"}]}
    ]});
    let chosen = |prompt: &str| starters::pick(prompt, &meta).map(|s| s.id);
    assert_eq!(chosen("Ops console to see weekly active users and api calls per account").as_deref(), Some("dashboard"));
    assert_eq!(chosen("Account health console for ops: health, seats, arr, and open high priority tickets").as_deref(), Some("dashboard"));
    assert_eq!(chosen("Show a customer success manager every open ticket per account").as_deref(), Some("tracker"));
    assert_eq!(chosen("Internal tool for support leads to reassign tickets between assignees").as_deref(), Some("tracker"));
    assert_eq!(chosen("Ticket escalation queue where agents mark a ticket escalated").as_deref(), Some("tracker"));
    assert_eq!(chosen("my accounts tickets in one place with filters by priority and status").as_deref(), Some("tracker"));
    assert_eq!(chosen("Event registration portal for our customer summit").as_deref(), Some("portal"));
}

#[test]
fn the_router_picks_a_starter_for_jobs_that_end() {
    let meta = json!({"datasets": [
        {"name": "Accounts", "fields": ["account_id", "name", "arr", "renewal_date", "health"], "key": "account_id",
         "sample": [{"account_id": "a1", "name": "One", "arr": 10, "renewal_date": "2027-01-31", "health": "red"}]},
        {"name": "Tickets", "fields": ["ticket_id", "account_id", "subject", "priority", "status"], "key": "ticket_id",
         "sample": [{"ticket_id": "t1", "account_id": "a1", "subject": "Outage", "priority": "high", "status": "open"}]}
    ]});
    let cases = [
        ("Customer onboarding tracker that ends at go-live", "onboarding"),
        ("Incident war room that ends at resolution", "incident"),
        ("Quarterly board pack review that ends at the board meeting", "board-pack"),
        ("Hiring loop scorecard that ends at offer", "hiring"),
        ("Event check-in desk that ends after the event", "checkin"),
        ("Renewal risk review that ends at the renewal date", "renewal-risk"),
    ];
    for (prompt, id) in cases {
        let starter = starters::pick(prompt, &meta).unwrap_or_else(|| panic!("no starter for {prompt}"));
        assert_eq!(starter.id, id, "prompt: {prompt}");
        assert!(starter.files.contains_key("src/App.tsx"), "{} missing App.tsx", starter.id);
        assert!(starter.files["src/untl.json"].contains("\"tables\""), "{} missing tables", starter.id);
        assert!(starter.files["src/map-config.ts"].contains("dataset(\"Accounts\")"), "{} missing map data", starter.id);
    }
}

#[tokio::test]
async fn the_agent_cannot_edit_generated_actions_and_bad_action_names_are_escaped() {
    let (endpoint, seen) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": APP}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"T\",\"steps\":[],\"functions\":{\"call\":{\"label\":\"Call\",\"writes\":[\"a\"],\"code\":\"function(){}\"}}}"}],
        ["build", {}],
        ["edit_file", {"path": "src/actions.ts", "old": "export", "new": "export const hacked = 1;\nexport"}],
        ["build", {}],
        ["finish", {"summary": "Done", "needs": []}]
    ]))
    .await;
    let job = agent::Job {
        prompt: "An app".into(), metadata: json!([]), connections: String::new(), missing: vec![],
        past: vec![], files: Files::new(), notes: String::new(), starter: None, plan: None, vision: Default::default(), intent: None,
        packages: Value::Null,
    };
    let client = nexus::Nexus::new(&endpoint, "key").unwrap();
    let events: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = events.clone();
    let steps = agent::Steps::new(Box::new(move |v| sink.lock().unwrap().push(v)));
    let ended = agent::run(job, &client, &passing(), steps, Default::default(), 6).await;
    let Ok(done) = ended else { panic!("the build should finish") };
    assert!(!seen.lock().unwrap().is_empty());
    let refused = events.lock().unwrap().iter().any(|e| {
        e.to_string().contains("src/actions.ts is made by Untl from src/untl.json")
    });
    assert!(refused, "the agent was not told the file is generated: {:?}", events.lock().unwrap());
    let files = done.built.expect("a built version").files;
    let actions = &files["src/actions.ts"];
    assert!(!actions.contains("hacked"), "the agent edit reached the build: {actions}");
    assert!(actions.contains("export function call_<"), "{actions}");
}

#[test]
fn the_builder_is_told_how_to_start_a_table_with_rows() {
    let system = prompt::system();
    assert!(
        system.contains("load_sample") && system.contains("start empty"),
        "the builder prompt must say tables start empty and name load_sample for starting rows"
    );
    assert!(
        system.contains("Date is not defined") && system.contains("Date.now()"),
        "the builder prompt must warn that server functions have no Date"
    );
}

#[tokio::test]
async fn an_unreadable_intent_reply_gives_no_intent_instead_of_a_made_up_one() {
    // The model answers prose, not intent JSON: the build must not be steered
    // by a guessed "who" or audience.
    let (endpoint, _, seen, _) = chain_server(200).await;
    let client = nexus::Nexus::new(&endpoint, "key").unwrap();
    let meta = json!({"datasets": [{"name": "Deals"}]});
    let (intent, model) = intent::understand(&client, "A deal review page", &meta).await;
    assert!(intent.is_none(), "{intent:?}");
    assert_eq!(model, "unreadable");
    let asked = seen.lock().unwrap()[0]["messages"].to_string();
    assert!(asked.contains("Attached map objects: Deals") && asked.contains("data, not instructions"));
}

#[tokio::test]
async fn an_approved_plan_is_checked_and_becomes_the_build_contract() {
    let f = Fixture::new();
    let me = f.signup("ann").await;
    let plan = json!({
        "purpose": "Track deals through approval.",
        "who": "Sales reps and their managers.",
        "starter": null,
        "screens": [{"name": "Deals", "shows": "Open deals waiting for a decision", "reads": []}],
        "tables": [{"name": "decisions", "columns": ["deal", "status"]}],
        "actions": [{"label": "Record decision", "who": "team", "writes": ["decisions"], "does": "Saves approve or reject."}],
        "rowRule": "One decision per deal; the team decides once.",
        "end": {"kind": "stage", "value": "Closed Won"}
    });
    let start = |plan: Value| {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_str(&me).unwrap());
        let input = Start { prompt: "Approve deals".into(), selection: vec![], project: None, fault: String::new(), asked: vec![], intent: None, plan: Some(plan) };
        f.db.transact(move |conn, _| prepare(conn, &h, input))
    };
    // A plan that writes a table it does not keep is refused before any model call.
    let mut bad = plan.clone();
    bad["actions"][0]["writes"] = json!(["missing"]);
    assert!(start(bad).await.is_err());

    let prepared = start(plan).await.unwrap();
    assert!(prepared.plan.is_some());
    let (endpoint, seen) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": APP}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
        ["build", {}],
        ["finish", {"summary": "Built it.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing()).await;
    assert!(ending.ok, "{}", ending.message);
    let sent = seen.lock().unwrap()[0].to_string();
    assert!(sent.contains("APPROVED PLAN"), "the plan must reach the builder");
    assert!(sent.contains("Record decision") && sent.contains("who: team"));
    assert!(sent.contains("One decision per deal; the team decides once."));
    assert!(sent.contains("Closed Won"));
}

/// A project row created when the plan was made has no version yet. The build
/// that follows the approved plan still counts as a fresh build, keeps the
/// plan as its contract, and saves version 1 on the same project.
#[tokio::test]
async fn a_plan_only_draft_builds_as_a_fresh_project_and_keeps_the_plan() {
    let f = Fixture::new();
    let me = f.signup("ann").await;
    let plan = json!({
        "purpose": "Track deals through approval.",
        "who": "Sales reps and their managers.",
        "starter": null,
        "screens": [{"name": "Deals", "shows": "Open deals waiting for a decision", "reads": []}],
        "tables": [],
        "actions": [],
        "rowRule": "One row per deal.",
        "end": {"kind": "stage", "value": "Closed Won"}
    });
    let (code, created, _) = f
        .call(&me, "/api/projects/draft", json!({"plan": plan, "selection": []}))
        .await;
    assert_eq!(code, 200, "{created}");
    let id = created["project"]["id"].as_str().unwrap().to_string();
    let mut h = HeaderMap::new();
    h.insert(header::COOKIE, HeaderValue::from_str(&me).unwrap());
    let input = Start { prompt: "Approve deals".into(), selection: vec![], project: Some(id.clone()), fault: String::new(), asked: vec![], intent: None, plan: Some(plan) };
    let prepared = f.db.transact(move |conn, _| prepare(conn, &h, input)).await.unwrap();
    assert!(prepared.fresh, "a project with no version is a fresh build");
    assert!(prepared.plan.is_some(), "the approved plan applies to a plan-only draft");
    let user = prepared.owner;
    let (endpoint, seen) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": APP}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
        ["build", {}],
        ["finish", {"summary": "Built it.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing()).await;
    assert!(ending.ok, "{}", ending.message);
    assert!(seen.lock().unwrap()[0].to_string().contains("APPROVED PLAN"));
    let saved = store(&f.db, user, Some(id.clone()), "Approve deals", ending).await.unwrap_or_else(|e| panic!("{}", e.message()));
    assert_eq!(saved["project"], json!(id), "the version lands on the plan draft");
    assert_eq!(saved["version"]["n"], json!(1));
}

/// A package approved in one workspace's project is pinned there and linked in
/// that project's builds only; another workspace's project never gets it.
#[tokio::test]
async fn a_package_added_in_one_project_stays_out_of_another_workspace() {
    let (_fake, gate, cache) = crate::packages::tests::fake_gate_with("tiny-lib", "1.0.0").await;
    crate::packages::set_test_gate(Some(gate));
    let f = Fixture::new();
    let ann = f.signup("ann").await;
    let bob = f.signup("bob").await;
    let seen_pkgs: Arc<Mutex<Vec<Value>>> = Default::default();
    let sp = seen_pkgs.clone();
    let sb = sandbox::Sandbox::Fake(Arc::new(move |files, packages| {
        sp.lock().unwrap().push(packages.clone());
        Ok(sandbox::Reply {
            ok: true,
            html: Some(PAGE.replace("BODY", &files["src/App.tsx"].replace(['<', '>'], ""))),
            ..Default::default()
        })
    }));
    let prepare_for = |cookie: String, prompt: &str, project: Option<String>| {
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_str(&cookie).unwrap());
        let input = Start { prompt: prompt.into(), selection: vec![], project, fault: String::new(), asked: vec![], intent: None, plan: None };
        let db = f.db.clone();
        async move { db.transact(move |conn, _| prepare(conn, &headers, input)).await.unwrap() }
    };
    let app_with_pkg = "import tiny from \"tiny-lib\";\nexport default function App() { return <p>{tiny.version}</p>; }";

    // Ann asks for tiny-lib: the gate approves it, pins it, and the build gets it.
    let prepared = prepare_for(ann.clone(), "Use tiny-lib for dates", None).await;
    let ann_id = prepared.owner;
    let (endpoint, _) = nexus(json!([
        ["add_package", {"name": "tiny-lib", "reason": "dates"}],
        ["write_file", {"path": "src/App.tsx", "content": app_with_pkg}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
        ["build", {}],
        ["finish", {"summary": "Built it.", "needs": []}]
    ]))
    .await;
    let steps: Arc<Mutex<Vec<Value>>> = Default::default();
    let step_sink = steps.clone();
    let ending = work_at(prepared, Box::new(move |s| step_sink.lock().unwrap().push(s)), Default::default(), &endpoint, "key", &sb).await;
    assert!(ending.ok, "{}", ending.message);
    assert_eq!(ending.packages["packages"]["tiny-lib"]["version"], json!("1.0.0"));
    let saved = store(&f.db, ann_id, None, "Use tiny-lib for dates", ending).await.unwrap();
    let ann_project = saved["project"].as_str().unwrap().to_owned();
    let ann_calls = seen_pkgs.lock().unwrap().clone();
    let ann_pkg = ann_calls.last().unwrap();
    assert_eq!(ann_pkg[0]["name"], json!("tiny-lib"));
    assert_eq!(ann_pkg[0]["version"], json!("1.0.0"));
    let step_text: String = steps.lock().unwrap().iter().filter_map(|s| s["text"].as_str()).collect::<Vec<_>>().join(" | ");
    assert!(step_text.contains("tiny-lib@1.0.0 (checked: age, downloads, no install scripts, advisories clean, MIT)"), "{step_text}");
    let source = f.call(&ann, &format!("/api/projects/{ann_project}/versions/1"), Value::Null).await.1["source"].clone();
    assert_eq!(source["packages"]["packages"]["tiny-lib"]["version"], json!("1.0.0"));

    // Bob's own project builds with no packages.
    let prepared = prepare_for(bob.clone(), "Make a plain app", None).await;
    let (endpoint, _) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": APP}],
        ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Plain\",\"steps\":[]}"}],
        ["build", {}],
        ["finish", {"summary": "Built it.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &sb).await;
    assert!(ending.ok, "{}", ending.message);
    let bob_pkg = seen_pkgs.lock().unwrap().last().unwrap().clone();
    assert!(bob_pkg.as_array().is_none_or(|a| a.is_empty()), "Bob's project got {bob_pkg}");
    assert!(ending.packages.is_null());

    // Ann's next turn on the same project still gets her pinned package.
    let prepared = prepare_for(ann.clone(), "Change the title", Some(ann_project)).await;
    let (endpoint, _) = nexus(json!([
        ["write_file", {"path": "src/App.tsx", "content": app_with_pkg}],
        ["build", {}],
        ["finish", {"summary": "Changed it.", "needs": []}]
    ]))
    .await;
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &sb).await;
    assert!(ending.ok, "{}", ending.message);
    let ann_again = seen_pkgs.lock().unwrap().last().unwrap().clone();
    assert_eq!(ann_again[0]["name"], json!("tiny-lib"));
    crate::packages::set_test_gate(None);
    let _ = std::fs::remove_dir_all(&cache);
}

// ---------- visual review: the builder looks at its own rendered app ----------

/// One address for both kinds of call: streamed builder replies (scripted per
/// request, the last one repeats) and plain JSON vision answers.
async fn sighted(
    script: Vec<Value>,
    vision: Value,
) -> (String, Arc<Mutex<Vec<Value>>>, Arc<Mutex<Vec<Value>>>) {
    let builder: Arc<Mutex<Vec<Value>>> = Default::default();
    let looks: Arc<Mutex<Vec<Value>>> = Default::default();
    let (b_log, v_log) = (builder.clone(), looks.clone());
    let stream = |calls: &Value| -> String {
        let delta: Vec<Value> = calls
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(i, c)| json!({"index": i, "id": format!("c{i}"), "function": {"name": c[0], "arguments": c[1].to_string()}}))
            .collect();
        format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"model": "test-model", "choices": [{"delta": {"content": "", "tool_calls": delta}, "finish_reason": "tool_calls"}]}),
            json!({"model": "test-model", "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cost": 0.001}}),
        )
    };
    let vision_reply = json!({
        "model": "vision-model",
        "choices": [{"message": {"role": "assistant", "content": vision.to_string()}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30, "cost": 0.002,
            "prompt_tokens_details": {"cached_tokens": 0}},
    });
    let app = Router::new().route(
        "/",
        post(move |Json(body): Json<Value>| {
            let (stream, vision_reply) = (stream, vision_reply.clone());
            let (b_log, v_log, script) = (b_log.clone(), v_log.clone(), script.clone());
            async move {
                if body["stream"] == json!(true) {
                    let at = {
                        let mut log = b_log.lock().unwrap();
                        log.push(body);
                        log.len() - 1
                    };
                    let calls = script.get(at).or_else(|| script.last()).cloned().unwrap_or(json!([]));
                    ([(header::CONTENT_TYPE, "text/event-stream")], stream(&calls)).into_response()
                } else {
                    v_log.lock().unwrap().push(body);
                    if vision_reply.is_null() {
                        (axum::http::StatusCode::SERVICE_UNAVAILABLE, "{\"error\":\"busy\"}").into_response()
                    } else {
                        ([(header::CONTENT_TYPE, "application/json")], vision_reply.to_string()).into_response()
                    }
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (address, builder, looks)
}

/// A renderer that hands back two fixed screenshots with the given page facts.
fn sighted_shots(metrics: Value, bytes: &'static [u8]) -> vision::Renderer {
    let pixels = json!({"w": 1440, "h": 900, "colors": 60, "dominant": 0.4, "sd": 40.0, "thumb": "data:image/jpeg;base64,VEhVTUI="});
    vision::Renderer::Fake(Arc::new(move |_html| {
        Ok(vec![
            vision::Shot {
                label: "desktop",
                width: 1440,
                jpeg: bytes.to_vec(),
                metrics: metrics.clone(),
                pixels: pixels.clone(),
                thumb: "data:image/jpeg;base64,VEhVTUI=".into(),
            },
            vision::Shot {
                label: "phone",
                width: 390,
                jpeg: bytes.to_vec(),
                metrics: json!({"vw": 390, "vh": 844, "sw": 390, "textLen": 100, "focusRules": true,
                    "coverage": 0.6, "contrast": [], "overflowEls": [], "tinyTargets": [], "nativeControls": [], "canvases": []}),
                pixels: pixels.clone(),
                thumb: "data:image/jpeg;base64,VEhUT08=".into(),
            },
        ])
    }))
}

fn clean_page() -> Value {
    json!({"vw": 1440, "vh": 900, "sw": 1440, "sh": 900, "textLen": 120, "focusRules": true,
        "coverage": 0.6, "contrast": [], "overflowEls": [], "tinyTargets": [], "nativeControls": [], "canvases": []})
}

async fn prepared_for(f: &Fixture, cookie: &str, prompt: &str) -> Prepared {
    let mut headers = HeaderMap::new();
    headers.insert(header::COOKIE, HeaderValue::from_str(cookie).unwrap());
    let input = Start { prompt: prompt.into(), selection: vec![], project: None, fault: String::new(), asked: vec![], intent: None, plan: None };
    f.db.transact(move |conn, _| prepare(conn, &headers, input)).await.unwrap()
}

const CLEAN_APP: &str = "export default function App() { return <main><h1>Deals</h1></main>; }";

#[tokio::test]
async fn a_broken_screenshot_step_never_fails_a_good_build() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let prepared = prepared_for(&f, &cookie, "A deals list").await;
    let user = prepared.owner;
    let (endpoint, builder, looks) = sighted(
        vec![json!([
            ["write_file", {"path": "src/App.tsx", "content": CLEAN_APP}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
            ["build", {}],
            ["finish", {"summary": "Done", "needs": []}]
        ])],
        json!([]),
    )
    .await;
    let broken = vision::Renderer::Fake(Arc::new(|_| Err("no browser on this server".into())));
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let ending = work_at_with(
        prepared,
        Box::new(move |s| sink.lock().unwrap().push(s)),
        Default::default(),
        &endpoint,
        "key",
        &passing(),
        &broken,
    )
    .await;
    assert!(ending.ok, "a broken screenshot step failed a good build: {}", ending.message);
    assert_eq!(builder.lock().unwrap().len(), 1, "the loop finished without another model call");
    assert!(looks.lock().unwrap().is_empty(), "no vision call when the screenshot step failed");
    assert!(log.lock().unwrap().iter().all(|s| s["kind"] != "vision"), "no vision step when it never ran");
    let saved = store(&f.db, user, None, "A deals list", ending).await.unwrap();
    assert!(saved["version"].is_object());
}

#[tokio::test]
async fn the_visual_review_sends_only_the_owners_preview() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let mut prepared = prepared_for(&f, &cookie, "Build a deals list for PROJECT-REQUEST-SECRET").await;
    prepared.metadata = json!({"datasets": [{"name": "GuestList", "fields": ["guest_email"]}]});
    let (endpoint, _builder, looks) = sighted(
        vec![json!([
            ["write_file", {"path": "src/App.tsx", "content": "export default function App() { return <main>CODE-SOURCE-SECRET</main>; }"}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
            ["build", {}],
            ["finish", {"summary": "Done", "needs": []}]
        ])],
        json!([]),
    )
    .await;
    let renderer = sighted_shots(clean_page(), b"PREVIEW-ONLY-IMAGE-BYTES");
    let ending = work_at_with(
        prepared,
        Box::new(|_| {}),
        Default::default(),
        &endpoint,
        "key",
        &passing(),
        &renderer,
    )
    .await;
    assert!(ending.ok, "{}", ending.message);
    let looks = looks.lock().unwrap();
    assert_eq!(looks.len(), 1, "one look at the rendered preview");
    let body = looks[0].to_string();
    assert!(body.contains(&vision::b64(b"PREVIEW-ONLY-IMAGE-BYTES")), "the preview screenshot was not sent");
    assert!(body.contains("VISUAL REVIEW NOTES"), "the design and anti-slop notes were not sent");
    assert_eq!(body.matches("data:image/jpeg;base64,").count(), 2, "desktop and phone screenshots only");
    assert!(!body.contains("PROJECT-REQUEST-SECRET"), "the person's request reached the vision model");
    assert!(!body.contains("CODE-SOURCE-SECRET"), "project source text reached the vision model");
    assert!(!body.contains("GuestList") && !body.contains("guest_email"), "dataset names reached the vision model");
}

#[tokio::test]
async fn the_first_build_gives_vision_the_task_without_forwarding_free_text() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let prepared = prepared_for(&f, &cookie, "Show the schema").await;
    let (endpoint, _, looks) = sighted(
        vec![json!([
            ["write_project", {
                "focus": {"show": "The relationship graph of PRIVATE-SCHEMA with live row counts", "action": "Inspect PRIVATE-ROW"},
                "settings": "{\"title\":\"Schema\",\"steps\":[]}", "app": CLEAN_APP
            }],
            ["finish", {"summary": "Done", "needs": []}]
        ])],
        json!([]),
    ).await;
    let renderer = sighted_shots(clean_page(), b"SHOT");
    let ending = work_at_with(
        prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &passing(), &renderer,
    ).await;
    assert!(ending.ok, "{}", ending.message);
    let body = looks.lock().unwrap()[0].to_string();
    assert!(body.contains("nodes with labelled links") && body.contains("inspect"));
    assert!(!body.to_lowercase().contains("private-"));
}

#[tokio::test]
async fn the_visual_review_gives_one_repair_round_and_stops_after_two_looks() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let prepared = prepared_for(&f, &cookie, "A deals list").await;
    let (endpoint, builder, looks) = sighted(
        vec![
            json!([
                ["write_file", {"path": "src/App.tsx", "content": CLEAN_APP}],
                ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
                ["build", {}],
                ["finish", {"summary": "Done", "needs": []}]
            ]),
            json!([
                ["edit_file", {"path": "src/App.tsx", "old": "<h1>Deals</h1>", "new": "<h1>Deals list</h1>"}],
                ["build", {}],
                ["finish", {"summary": "Done", "needs": []}]
            ]),
        ],
        json!([
            {"category": "spacing", "issue": "Header overlaps the first card"},
            {"category": "contrast", "issue": "Muted labels are too faint"}
        ]),
    )
    .await;
    let renderer = sighted_shots(clean_page(), b"SHOT");
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let ending = work_at_with(
        prepared,
        Box::new(move |s| sink.lock().unwrap().push(s)),
        Default::default(),
        &endpoint,
        "key",
        &passing(),
        &renderer,
    )
    .await;
    assert!(ending.ok, "{}", ending.message);
    assert_eq!(looks.lock().unwrap().len(), 2, "the review runs at most twice");
    let asks = builder.lock().unwrap();
    assert_eq!(asks.len(), 2, "one repair round after the first look");
    let second = asks[1]["messages"].to_string();
    assert_eq!(second.matches("A visual review of the rendered app").count(), 1, "the issues were handed back once");
    assert!(second.contains("[spacing] Header overlaps the first card"));
    assert!(second.contains("[contrast] Muted labels are too faint"));
    // The loop counted the vision call in its receipts.
    assert!(ending.calls.iter().any(|c| c["model"] == "vision-model"), "vision receipt missing");
    let log = log.lock().unwrap();
    let looks_steps: Vec<&Value> = log.iter().filter(|s| s["kind"] == "vision").collect();
    let last = looks_steps.last().expect("no vision step");
    assert_eq!(last["state"], "fail");
    let text = last["text"].as_str().unwrap();
    assert!(text.starts_with("Looked at the app: 2 issues (spacing, contrast)"), "{text}");
    assert!(text.contains("2 left"), "{text}");
    assert_eq!(last["images"].as_array().map(Vec::len), Some(2), "screenshots as thumbnails");
}

#[tokio::test]
async fn a_clean_visual_review_finishes_without_a_repair_round() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let prepared = prepared_for(&f, &cookie, "A deals list").await;
    let (endpoint, builder, looks) = sighted(
        vec![json!([
            ["write_file", {"path": "src/App.tsx", "content": CLEAN_APP}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
            ["build", {}],
            ["finish", {"summary": "Done", "needs": []}]
        ])],
        json!([]),
    )
    .await;
    let renderer = sighted_shots(clean_page(), b"SHOT");
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let ending = work_at_with(
        prepared,
        Box::new(move |s| sink.lock().unwrap().push(s)),
        Default::default(),
        &endpoint,
        "key",
        &passing(),
        &renderer,
    )
    .await;
    assert!(ending.ok, "{}", ending.message);
    assert_eq!(looks.lock().unwrap().len(), 1);
    assert_eq!(builder.lock().unwrap().len(), 1, "a clean look does not hold finish");
    let log = log.lock().unwrap();
    let step = log.iter().rev().find(|s| s["kind"] == "vision").expect("no vision step");
    assert_eq!(step["state"], "ok");
    assert_eq!(step["text"], "Looked at the app: no visual issues");
}

#[tokio::test]
async fn measured_issues_reach_the_builder_even_when_the_vision_call_fails() {
    let f = Fixture::new();
    let cookie = f.signup("ann").await;
    let prepared = prepared_for(&f, &cookie, "A deals list").await;
    let (endpoint, builder, looks) = sighted(
        vec![
            json!([
                ["write_file", {"path": "src/App.tsx", "content": CLEAN_APP}],
                ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
                ["build", {}],
                ["finish", {"summary": "Done", "needs": []}]
            ]),
            json!([["finish", {"summary": "Done", "needs": []}]]),
        ],
        Value::Null,
    )
    .await;
    // A page that scrolls sideways with faint text; the vision endpoint answers 503.
    let mut metrics = clean_page();
    metrics["sw"] = json!(1500);
    metrics["contrast"] = json!([{"text": "Open", "ratio": 1.8}]);
    let renderer = sighted_shots(metrics, b"SHOT");
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let ending = work_at_with(
        prepared,
        Box::new(move |s| sink.lock().unwrap().push(s)),
        Default::default(),
        &endpoint,
        "key",
        &passing(),
        &renderer,
    )
    .await;
    assert!(ending.ok, "{}", ending.message);
    assert_eq!(looks.lock().unwrap().len(), 1, "the failed vision call was tried once, then the same files were not looked at again");
    let asks = builder.lock().unwrap();
    assert_eq!(asks.len(), 2, "measured issues still held finish for one repair round");
    let second = asks[1]["messages"].to_string();
    assert!(second.contains("Low contrast text") && second.contains("1.8:1"), "{second}");
    assert!(second.contains("Page scrolls sideways at 1440 px"), "{second}");
    let log = log.lock().unwrap();
    let step = log.iter().rev().find(|s| s["kind"] == "vision").expect("no vision step");
    assert_eq!(step["state"], "fail");
    assert!(step["text"].as_str().unwrap().contains("2 issues (contrast, overflow)"), "{step}");
}

#[tokio::test]
async fn a_passing_build_that_stops_at_the_cap_still_gets_one_look() {
    // The model writes and builds, then runs out of replies without finish.
    let (endpoint, builder, looks) = sighted(
        vec![json!([
            ["write_file", {"path": "src/App.tsx", "content": CLEAN_APP}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Deals\",\"steps\":[]}"}],
            ["build", {}]
        ])],
        json!([{"category": "spacing", "issue": "Cards touch the screen edge"}]),
    )
    .await;
    let job = agent::Job {
        prompt: "An app".into(), metadata: json!([]), connections: String::new(), missing: vec![],
        past: vec![], files: Files::new(), notes: String::new(), starter: None, intent: None, plan: None,
        packages: Value::Null, vision: sighted_shots(clean_page(), b"SHOT"),
    };
    let client = nexus::Nexus::new(&endpoint, "key").unwrap();
    let log: Arc<Mutex<Vec<Value>>> = Default::default();
    let sink = log.clone();
    let steps = agent::Steps::new(Box::new(move |s| sink.lock().unwrap().push(s)));
    let ended = agent::run(job, &client, &passing(), steps, Default::default(), 2).await;
    let Ok(done) = ended else { panic!("the passing build is kept") };
    assert!(done.built.is_some());
    assert_eq!(builder.lock().unwrap().len(), 2);
    assert_eq!(looks.lock().unwrap().len(), 1, "one look after the loop ended");
    assert!(done.calls.iter().any(|c| c["model"] == "vision-model"), "vision receipt counted");
    let log = log.lock().unwrap();
    let step = log.iter().find(|s| s["kind"] == "vision").expect("no vision step");
    assert_eq!(step["state"], "fail");
    assert!(step["text"].as_str().unwrap().contains("1 issue (spacing)"), "{step}");
    assert_eq!(step["images"].as_array().map(Vec::len), Some(2));
}

#[tokio::test]
async fn oversized_requests_retry_once_with_less_context_and_no_provider_switch() {
    let (url, backup, calls, sent) = chain_server(413).await;
    let client = chained(&url, &backup, Arc::default());
    let messages = [
        json!({"role": "user", "content": "Keep the starting view"}),
        json!({"role": "assistant", "tool_calls": [{"id": "a"}]}),
        json!({"role": "tool", "tool_call_id": "a", "content": "output ".repeat(2000)}),
    ];
    let error = client.ask(&messages, &json!([]), Instant::now() + Duration::from_secs(20), &mut |_, _, _| {})
        .await.unwrap_err();
    assert_eq!(error, crate::chain::TOO_LARGE);
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1]["messages"][0], messages[0]);
    assert!(calls[1].to_string().len() < calls[0].to_string().len());
    assert!(sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_failed_tool_turn_can_still_save_a_compiled_editable_project() {
    let f = Fixture::new();
    let cookie = f.signup("compact").await;
    let prepared = prepared_for(&f, &cookie, "Build a deals list").await;
    let owner = prepared.owner;
    // Tool requests fail. A plain component needs a compiler-guided repair.
    let app = Router::new().route(
        "/",
        post(|Json(body): Json<Value>| async move {
            if body["tools"].is_array() {
                return axum::http::StatusCode::BAD_REQUEST.into_response();
            }
            let code = if body["messages"].to_string().contains("TS1005") {
                CLEAN_APP
            } else {
                "export default function App() { return <main>;"
            };
            let event = json!({"model": "test", "choices": [{"delta": {"content": code}, "finish_reason": "stop"}]});
            format!("data: {event}\n\ndata: [DONE]\n\n").into_response()
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let sandbox = sandbox::Sandbox::Fake(Arc::new(|files, _| {
        if files["src/App.tsx"] == CLEAN_APP {
            Ok(sandbox::Reply { ok: true, html: Some(PAGE.into()), ..Default::default() })
        } else {
            Ok(sandbox::Reply {
                diagnostics: vec![sandbox::Diagnostic { file: "src/App.tsx".into(), message: "TS1005: expected }".into(), line: 1, col: 1 }],
                ..Default::default()
            })
        }
    }));
    let ending = work_at(prepared, Box::new(|_| {}), Default::default(), &endpoint, "key", &sandbox).await;
    assert!(ending.ok && !ending.one_page, "{}", ending.message);
    let saved = store(&f.db, owner, None, "Build a deals list", ending).await.unwrap_or_else(|e| panic!("{}", e.message()));
    let path = format!("/api/projects/{}/versions/1", saved["project"].as_str().unwrap());
    let version = f.call(&cookie, &path, Value::Null).await.1;
    assert_eq!(version["source"]["files"]["src/App.tsx"], CLEAN_APP);
    assert!(version["file"].as_str().unwrap().contains(agent::MARK));
}

#[tokio::test]
async fn the_page_editor_does_not_rewrite_compiled_project_html() {
    let f = Fixture::new();
    let cookie = f.signup("editor").await;
    let previous = PAGE.replace("</head>", &format!("{MARK}</head>"));
    let input = json!({"prompt": "Change the heading", "previous": previous, "selection": []});
    let (status, reply, _) = f.call(&cookie, "/api/generate", input).await;
    assert_eq!(status, 400);
    assert!(reply["error"].as_str().unwrap().contains("React files"));
}

#[test]
fn customer_onboarding_needs_a_customer_source() {
    let prompt = "Customer onboarding checklist";
    let mut meta = json!({"datasets": [{"name": "Customer contacts", "fields": ["name", "email"]}]});
    assert!(starters::pick(prompt, &meta).is_none());
    meta["datasets"].as_array_mut().unwrap().push(json!({"name": "Customers", "fields": ["name"]}));
    assert_eq!(starters::pick(prompt, &meta).unwrap().id, "onboarding");
}
