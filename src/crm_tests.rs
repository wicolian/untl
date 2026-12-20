// Boundary tests for the deal loop: CRM connections, the deal-stage end
// condition, the usage feed and promote to spec. Every case goes through the
// HTTP router and the real SQLite file; the CRMs are a fake server on this
// machine, so no request leaves it.
use crate::{api::router, crm, db::Database, model::token};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::State,
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const HUBSPOT_TOKEN: &str = "pat-na1-good-token-0123456789";
const SF_TOKEN: &str = "00Dfake!sf-access-token-abcdef";

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        crm::TEST_BASE.with(|b| *b.borrow_mut() = None);
        std::fs::remove_dir_all(self.path.parent().unwrap()).unwrap();
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, String) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
    let response = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, String::from_utf8_lossy(&bytes).into_owned())
}

fn json_of(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

async fn signup(app: &Router, name: &str) -> String {
    let req = Request::post("/api/signup")
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}).to_string()))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
    cookie.split(';').next().unwrap().into()
}

async fn workspace(app: &Router, cookie: &str) -> i64 {
    let (code, out) = call(app, cookie, "/api/members", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    json_of(&out)["workspace"]["id"].as_i64().unwrap()
}

async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out) = call(app, owner, "/api/members/invite", json!({"email":format!("{name}@example.test"),"role":role})).await;
    assert_eq!(code, 200, "{out}");
    let link = json_of(&out)["token"].as_str().unwrap().to_owned();
    let member = signup(app, name).await;
    let (code, out) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    member
}

/// A running app of `owner`, as a launch leaves it, with one owner row value
/// in its snapshot. Returns (app id, share key).
async fn launch(db: &Database, owner: i64, title: &str, code: &str) -> (String, String) {
    let (id, key) = (token(), token());
    let (title, code) = (title.to_owned(), code.to_owned());
    let (i, k) = (id.clone(), key.clone());
    db.transact(move |c, now| {
        let snapshot = json!({
            "data": {"Accounts": [{"account": "ROW-VALUE-NORTHWIND-77"}]},
            "tables": {"requests": {"columns": {"title": {"type": "text", "required": true}}}},
            "functions": {"submit_request": {"code": code}, "approve_request": {"ownerOnly": true, "code": "function (input, db) { return 1; }"}},
        });
        c.execute(
            "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            rusqlite::params![i, owner, title, "<!doctype html><html><body>POC</body></html>", snapshot.to_string(), now, now + 86_400_000, k],
        )?;
        Ok(())
    })
    .await
    .unwrap();
    (id, key)
}

async fn closed(db: &Database, app: &str) -> bool {
    let app = app.to_owned();
    db.transact(move |c, _| Ok(c.query_row("SELECT closed IS NOT NULL FROM custom_apps WHERE id=?1", [app], |r| r.get::<_, bool>(0))?))
        .await
        .unwrap()
}

// ---------- the fake CRM ----------

#[derive(Default)]
struct Crm {
    stage: String,
    sf_closed: bool,
    sf_won: bool,
    redirect: bool,
    hits: Vec<String>,
    notes: Vec<Value>,
}
type Shared = Arc<Mutex<Crm>>;

fn authorized(h: &HeaderMap, want: &str) -> bool {
    h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {want}"))
}

fn hubspot_deal(stage: &str) -> Value {
    json!({"id": "101", "properties": {
        "dealname": "Northwind pilot", "dealstage": stage, "amount": "42000",
        "hs_is_closed": (stage == "closedwon" || stage == "closedlost").to_string(),
        "hs_is_closed_won": (stage == "closedwon").to_string(),
    }})
}

async fn fake(state: Shared) -> String {
    async fn guard(s: &Shared, h: &HeaderMap, path: &str, want: &str) -> Option<Response> {
        s.lock().unwrap().hits.push(path.to_owned());
        (!authorized(h, want)).then(|| StatusCode::UNAUTHORIZED.into_response())
    }
    let app = Router::new()
        .route("/crm/v3/objects/deals", get(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "check", HUBSPOT_TOKEN).await { return r; }
            axum::Json(json!({"results": []})).into_response()
        }))
        .route("/crm/v3/objects/deals/search", post(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "search", HUBSPOT_TOKEN).await { return r; }
            if s.lock().unwrap().redirect {
                return (StatusCode::FOUND, [(header::LOCATION, "/followed")]).into_response();
            }
            let stage = s.lock().unwrap().stage.clone();
            axum::Json(json!({"results": [hubspot_deal(&stage)]})).into_response()
        }))
        .route("/followed", get(|State(s): State<Shared>| async move {
            s.lock().unwrap().hits.push("followed".into());
            axum::Json(json!({"results": [hubspot_deal("appointmentscheduled")]})).into_response()
        }))
        .route("/crm/v3/objects/deals/101", get(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "deal", HUBSPOT_TOKEN).await { return r; }
            let stage = s.lock().unwrap().stage.clone();
            axum::Json(hubspot_deal(&stage)).into_response()
        }))
        .route("/crm/v4/objects/deals/101/associations/contacts", get(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "links", HUBSPOT_TOKEN).await { return r; }
            axum::Json(json!({"results": [{"toObjectId": 7}]})).into_response()
        }))
        .route("/crm/v3/objects/contacts/batch/read", post(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "contacts", HUBSPOT_TOKEN).await { return r; }
            axum::Json(json!({"results": [{"id": "7", "properties": {"email": "Dana@Northwind.example", "firstname": "Dana", "lastname": "Lee"}}]})).into_response()
        }))
        .route("/crm/v3/objects/notes", post(|State(s): State<Shared>, h: HeaderMap, axum::Json(body): axum::Json<Value>| async move {
            if let Some(r) = guard(&s, &h, "note", HUBSPOT_TOKEN).await { return r; }
            s.lock().unwrap().notes.push(body);
            axum::Json(json!({"id": "9001"})).into_response()
        }))
        .route("/services/data/v62.0/query", get(|State(s): State<Shared>, h: HeaderMap| async move {
            if let Some(r) = guard(&s, &h, "soql", SF_TOKEN).await { return r; }
            let c = s.lock().unwrap();
            axum::Json(json!({"records": [{"Id": "006000000000001AAA", "Name": "Brightline rollout", "StageName": if c.sf_closed { if c.sf_won { "Closed Won" } else { "Closed Lost" } } else { "Negotiation" }, "IsClosed": c.sf_closed, "IsWon": c.sf_won, "Amount": 18000.0}]})).into_response()
        }))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    crm::TEST_BASE.with(|b| *b.borrow_mut() = Some(base.clone()));
    base
}

fn crm_state(stage: &str) -> Shared {
    Arc::new(Mutex::new(Crm { stage: stage.into(), ..Default::default() }))
}

async fn connect_hubspot(fx: &Fixture, owner: &str) {
    let (code, out) = call(&fx.app, owner, "/api/crm/hubspot", json!({"token": HUBSPOT_TOKEN})).await;
    assert_eq!(code, 200, "{out}");
}

// ---------- tests ----------

#[tokio::test]
async fn crm_tokens_are_sealed_owner_only_and_never_returned() {
    let fx = Fixture::new();
    let state = crm_state("appointmentscheduled");
    fake(state.clone()).await;
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;

    // A wrong token is refused before anything is kept.
    let (code, _) = call(&fx.app, &owner, "/api/crm/hubspot", json!({"token": "pat-na1-wrong-token-000"})).await;
    assert_eq!(code, 400);
    // Only an owner connects a CRM.
    let (code, out) = call(&fx.app, &builder, "/api/crm/hubspot", json!({"token": HUBSPOT_TOKEN})).await;
    assert_eq!(code, 403, "{out}");
    connect_hubspot(&fx, &owner).await;
    let (code, out) = call(&fx.app, &owner, "/api/crm/salesforce", json!({"instanceUrl": "https://acme.my.salesforce.com", "accessToken": SF_TOKEN})).await;
    assert_eq!(code, 200, "{out}");

    let mut seen = String::new();
    for path in ["/api/crm", "/api/crm/deals?q=north", "/api/crm/deals/hubspot:101/contacts", "/api/crm/results"] {
        let (code, out) = call(&fx.app, &builder, path, Value::Null).await;
        assert_eq!(code, 200, "{path}: {out}");
        seen.push_str(&out);
    }
    assert!(seen.contains("Northwind pilot") && seen.contains("dana@northwind.example"), "{seen}");
    assert!(!seen.contains(HUBSPOT_TOKEN) && !seen.contains(SF_TOKEN), "{seen}");
    // At rest the tokens are sealed, not plain text.
    let stored: String = fx
        .db
        .transact(|c, _| Ok(c.query_row("SELECT group_concat(body || meta, '|') FROM hand_connectors", [], |r| r.get(0))?))
        .await
        .unwrap();
    assert!(!stored.contains(HUBSPOT_TOKEN) && !stored.contains(SF_TOKEN) && stored.contains("v1:"));
}

#[tokio::test]
async fn crm_calls_go_only_to_fixed_hosts_and_never_follow_redirects() {
    for bad in [
        "http://acme.my.salesforce.com",
        "https://acme.my.salesforce.com.evil.example",
        "https://evil.example",
        "https://acme.my.salesforce.com:8443",
        "https://user@acme.my.salesforce.com",
        "https://acme.my.salesforce.com/services",
        "https://my.salesforce.com",
    ] {
        assert!(crm::valid_instance(bad).is_err(), "{bad}");
    }
    assert_eq!(crm::valid_instance("https://Acme.my.salesforce.com/").unwrap(), "https://acme.my.salesforce.com");
    assert!(crm::valid_instance("https://acme--uat.sandbox.my.salesforce.com").is_ok());

    let fx = Fixture::new();
    let state = crm_state("appointmentscheduled");
    fake(state.clone()).await;
    let owner = signup(&fx.app, "owner").await;
    let (code, _) = call(&fx.app, &owner, "/api/crm/salesforce", json!({"instanceUrl": "https://evil.example", "accessToken": SF_TOKEN})).await;
    assert_eq!(code, 400);
    assert!(state.lock().unwrap().hits.is_empty(), "nothing is sent for a refused host");

    connect_hubspot(&fx, &owner).await;
    state.lock().unwrap().redirect = true;
    let (code, out) = call(&fx.app, &owner, "/api/crm/deals?q=north", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    let out = json_of(&out);
    assert_eq!(out["deals"], json!([]));
    assert!(out["errors"][0]["error"].as_str().unwrap().contains("redirect"), "{out}");
    assert!(!state.lock().unwrap().hits.contains(&"followed".to_owned()));
}

#[tokio::test]
async fn a_deal_stage_closes_the_app_only_when_closed_won_or_closed_lost() {
    let fx = Fixture::new();
    let state = crm_state("appointmentscheduled");
    fake(state.clone()).await;
    let owner = signup(&fx.app, "owner").await;
    let ws = workspace(&fx.app, &owner).await;
    connect_hubspot(&fx, &owner).await;
    let (app, _) = launch(&fx.db, ws, "POC: approval flow", "function (input, db) { return 1; }").await;
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/until"), json!({"deal": "hubspot:101"})).await;
    assert_eq!(code, 200, "{out}");

    let future = crate::model::now() + 3_600_000;
    for stage in ["appointmentscheduled", "contractsent", "presentationscheduled"] {
        state.lock().unwrap().stage = stage.into();
        assert!(crm::sweep_once(&fx.db, future).await.unwrap().is_empty(), "{stage}");
        assert!(!closed(&fx.db, &app).await, "{stage} must not close the app");
    }
    state.lock().unwrap().stage = "closedlost".into();
    assert_eq!(crm::sweep_once(&fx.db, future).await.unwrap(), vec![app.clone()]);
    assert!(closed(&fx.db, &app).await);
    let (_, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/deal"), Value::Null).await;
    assert_eq!(json_of(&out)["deal"]["outcome"], "lost", "{out}");
    let (_, out) = call(&fx.app, &owner, "/api/crm/results", Value::Null).await;
    assert_eq!(json_of(&out)["results"][0]["outcome"], "lost", "{out}");

    // Salesforce: IsClosed and IsWon decide, the stage name does not.
    let (code, _) = call(&fx.app, &owner, "/api/crm/salesforce", json!({"instanceUrl": "https://acme.my.salesforce.com", "accessToken": SF_TOKEN})).await;
    assert_eq!(code, 200);
    let (other, _) = launch(&fx.db, ws, "POC: dashboard", "function (input, db) { return 1; }").await;
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{other}/until"), json!({"deal": "salesforce:006000000000001AAA"})).await;
    assert_eq!(code, 200, "{out}");
    assert!(crm::sweep_once(&fx.db, future).await.unwrap().is_empty());
    {
        let mut c = state.lock().unwrap();
        c.sf_closed = true;
        c.sf_won = true;
    }
    assert_eq!(crm::sweep_once(&fx.db, future).await.unwrap(), vec![other.clone()]);
    assert!(closed(&fx.db, &other).await);
}

#[tokio::test]
async fn promote_to_spec_holds_no_secrets_row_values_or_other_workspaces() {
    let fx = Fixture::new();
    let state = crm_state("appointmentscheduled");
    fake(state.clone()).await;
    let owner = signup(&fx.app, "owner").await;
    let stranger = signup(&fx.app, "stranger").await;
    let ws = workspace(&fx.app, &owner).await;
    connect_hubspot(&fx, &owner).await;
    // Owner code that pasted a CRM token in by mistake.
    let code = format!("function (input, db) {{ const k = '{HUBSPOT_TOKEN}'; return db.insert('requests', {{title: String(input.title)}}); }}");
    let (app, key) = launch(&fx.db, ws, "POC: approval flow", &code).await;
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/until"), json!({"deal": "hubspot:101"})).await;
    assert_eq!(code, 200, "{out}");

    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/spec"), Value::Null).await;
    assert_eq!(code, 200, "{out}");
    let spec = json_of(&out);
    assert_eq!(spec["format"], "untl/spec-v1");
    assert_eq!(spec["manifest"]["endCondition"]["deal"]["id"], "hubspot:101");
    let labels: Vec<&str> = spec["manifest"]["actions"].as_array().unwrap().iter().map(|a| a["label"].as_str().unwrap()).collect();
    assert!(labels.contains(&"Approve a request") && labels.contains(&"Submit a request"), "{labels:?}");
    assert!(spec["reference"]["text"].as_str().unwrap().contains("submit_request"));
    for leak in [HUBSPOT_TOKEN, key.as_str(), "ROW-VALUE-NORTHWIND-77"] {
        assert!(!out.contains(leak), "spec leaked {leak}");
    }
    // Another workspace cannot read it, by id or by guessing.
    let (code, out) = call(&fx.app, &stranger, &format!("/api/apps/{app}/spec"), Value::Null).await;
    assert_eq!(code, 404, "{out}");
}

#[tokio::test]
async fn the_usage_feed_is_for_owners_and_builders_of_the_app_only() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;
    let viewer = join(&fx.app, &owner, "viewer", "viewer").await;
    let stranger = signup(&fx.app, "stranger").await;
    let ws = workspace(&fx.app, &owner).await;
    let (app, key) = launch(&fx.db, ws, "POC: approval flow", "function (input, db) { return 1; }").await;
    // A visitor opens the shared link twice: one open in the window.
    for _ in 0..2 {
        let (code, out) = call(&fx.app, "", &format!("/api/share/{key}"), Value::Null).await;
        assert_eq!(code, 200, "{out}");
    }
    let path = format!("/api/apps/{app}/usage");
    let (code, out) = call(&fx.app, &builder, &path, Value::Null).await;
    assert_eq!(code, 200, "{out}");
    let out = json_of(&out);
    assert_eq!(out["summary"]["opens"], 1, "{out}");
    assert_eq!(out["events"][0]["who"], "Link visitor");
    let (code, _) = call(&fx.app, &owner, "/api/usage/digest", Value::Null).await;
    assert_eq!(code, 200);
    let (code, out) = call(&fx.app, &viewer, &path, Value::Null).await;
    assert_eq!(code, 403, "{out}");
    let (code, _) = call(&fx.app, &viewer, "/api/usage/digest", Value::Null).await;
    assert_eq!(code, 403);
    let (code, _) = call(&fx.app, &stranger, &path, Value::Null).await;
    assert_eq!(code, 404);
    let (code, _) = call(&fx.app, "", &path, Value::Null).await;
    assert_eq!(code, 401);
}

#[tokio::test]
async fn push_result_writes_a_note_on_the_deal_and_keeps_the_result() {
    let fx = Fixture::new();
    let state = crm_state("contractsent");
    fake(state.clone()).await;
    let owner = signup(&fx.app, "owner").await;
    let ws = workspace(&fx.app, &owner).await;
    connect_hubspot(&fx, &owner).await;
    let (app, key) = launch(&fx.db, ws, "POC: approval flow", "function (input, db) { return 1; }").await;
    call(&fx.app, "", &format!("/api/share/{key}"), Value::Null).await;
    call(&fx.app, &owner, &format!("/api/apps/{app}/until"), json!({"deal": "hubspot:101"})).await;
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/crm/push"), json!({"note": "Security review passed."})).await;
    assert_eq!(code, 200, "{out}");
    let notes = state.lock().unwrap().notes.clone();
    assert_eq!(notes.len(), 1);
    let body = notes[0]["properties"]["hs_note_body"].as_str().unwrap();
    assert!(body.contains("1 open,") && body.contains("Security review passed."), "{body}");
    assert_eq!(notes[0]["associations"][0]["to"]["id"], "101");
    let (_, out) = call(&fx.app, &owner, "/api/crm/results", Value::Null).await;
    let out = json_of(&out);
    assert_eq!(out["results"][0]["pushed"], true);
    assert_eq!(out["results"][0]["outcome"], "open");
}

#[tokio::test]
async fn a_poc_dashboard_answers_a_prospect_with_only_that_prospects_rows() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    let (code, out) = call(&f.app, &owner, "/api/templates/starter", json!({"id": "poc-dashboard", "prospect": "northwind"})).await;
    assert_eq!(code, 200, "{out}");
    let opened = json_of(&out);
    let project = opened["project"].as_str().unwrap();
    let (code, out) = call(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    assert_eq!(code, 200, "{out}");
    let file = json_of(&out)["file"].as_str().unwrap().to_owned();
    let deadline = crate::model::now() + 3_600_000;
    let (code, out) = call(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": opened["title"], "html": file, "file": file, "selection": [], "deadline": deadline, "project": project}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let id = json_of(&out)["id"].as_str().unwrap().to_owned();
    let (code, out) = call(&f.app, &owner, &format!("/api/apps/{id}/fn/load_sample"), json!({"input": {}})).await;
    assert_eq!(code, 200, "{out}");
    let (_, out) = call(&f.app, &owner, &format!("/api/apps/{id}"), Value::Null).await;
    let key = json_of(&out)["token"].as_str().unwrap().to_owned();
    // The sample holds rows for two accounts; the prospect's link sees one.
    let (code, out) = call(&f.app, "", &format!("/api/share/{key}/fn/view"), json!({"input": {}})).await;
    assert_eq!(code, 200, "{out}");
    let view = &json_of(&out)["output"];
    let rows = view["rows"].as_array().unwrap();
    assert_eq!(view["total"], 4, "{out}");
    // The sample's main account is the prospect as typed, so the filter keeps it.
    assert!(rows.iter().all(|r| r["account"] == "northwind"), "{out}");
}

#[tokio::test]
async fn the_end_route_saves_a_deal_goal_manual_and_a_date() {
    let fx = Fixture::new();
    let state = crm_state("appointmentscheduled");
    fake(state).await;
    let owner = signup(&fx.app, "owner").await;
    let ws = workspace(&fx.app, &owner).await;
    connect_hubspot(&fx, &owner).await;
    let (app, _) = launch(&fx.db, ws, "POC: approval flow", "function (input, db) { return 1; }").await;

    // Deal stage, with the deal id the Access sheet picked.
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "deal", "deal": "hubspot:101"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(json_of(&out)["kind"], "deal");
    let (_, app_out) = call(&fx.app, &owner, &format!("/api/apps/{app}"), Value::Null).await;
    assert_eq!(json_of(&app_out)["end"]["kind"], "deal", "{app_out}");
    let (_, deal_out) = call(&fx.app, &owner, &format!("/api/apps/{app}/deal"), Value::Null).await;
    assert_eq!(json_of(&deal_out)["deal"]["id"], "hubspot:101", "{deal_out}");

    // A goal needs words, then saves without changing the date.
    let (code, _) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "goal"})).await;
    assert_eq!(code, 400);
    let before = json_of(&app_out)["deadline"].as_i64().unwrap();
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "goal", "label": "Security review signed"})).await;
    assert_eq!(code, 200, "{out}");
    let (_, app_out) = call(&fx.app, &owner, &format!("/api/apps/{app}"), Value::Null).await;
    assert_eq!(json_of(&app_out)["end"]["kind"], "goal", "{app_out}");
    assert_eq!(json_of(&app_out)["end"]["label"], "Security review signed");
    assert_eq!(json_of(&app_out)["deadline"].as_i64(), Some(before));

    // By hand.
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "manual"})).await;
    assert_eq!(code, 200, "{out}");
    let (_, app_out) = call(&fx.app, &owner, &format!("/api/apps/{app}"), Value::Null).await;
    assert_eq!(json_of(&app_out)["end"]["kind"], "manual", "{app_out}");

    // A date moves the deadline.
    let at = crate::model::now() + 120_000;
    let (code, out) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "date", "at": at})).await;
    assert_eq!(code, 200, "{out}");
    let (_, app_out) = call(&fx.app, &owner, &format!("/api/apps/{app}"), Value::Null).await;
    assert_eq!(json_of(&app_out)["deadline"].as_i64(), Some(at));
    assert_eq!(json_of(&app_out)["end"]["kind"], "date");

    // An unknown kind is refused.
    let (code, _) = call(&fx.app, &owner, &format!("/api/apps/{app}/end"), json!({"kind": "whenever"})).await;
    assert_eq!(code, 400);
}

#[tokio::test]
async fn the_custom_dashboard_sample_rows_match_the_default_domain_rule() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    let (code, out) = call(&f.app, &owner, "/api/templates/starter", json!({"id": "poc-dashboard"})).await;
    assert_eq!(code, 200, "{out}");
    let opened = json_of(&out);
    let project = opened["project"].as_str().unwrap();
    let (_, out) = call(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let file = json_of(&out)["file"].as_str().unwrap().to_owned();
    assert!(file.contains("account_domain"), "starter has the domain column");
    assert!(file.contains("defaultRule"), "starter names its default rule");
    let deadline = crate::model::now() + 3_600_000;
    let (code, out) = call(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": opened["title"], "html": file, "file": file, "selection": [], "deadline": deadline, "project": project}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let id = json_of(&out)["id"].as_str().unwrap().to_owned();
    let (code, out) = call(&f.app, &owner, &format!("/api/apps/{id}/fn/load_sample"), json!({"input": {}})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/rows"),
        json!({"rule": {"kind": "match", "field": "account_domain", "by": "domain"}}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&f.app, &owner, &format!("/api/apps/{id}/view-as"), json!({"email": "ana@northwind.example"})).await;
    assert_eq!(code, 200, "{out}");
    let seen = json_of(&out);
    let rows = seen["tables"]["records"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 4, "{seen}");
    assert!(rows.iter().all(|r| r["account_domain"] == "northwind.example"), "{seen}");
    let (_, out) = call(&f.app, &owner, &format!("/api/apps/{id}/view-as"), json!({"email": "dana@acme.example"})).await;
    assert_eq!(json_of(&out)["tables"]["records"]["rows"].as_array().map(Vec::len), Some(0), "{out}");
}
