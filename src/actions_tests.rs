//! Named actions on the local server: who may call, which tables they change,
//! the caller the function sees, and the audit log.
use crate::{
    api::router,
    appfile,
    db::Database,
    model::{now, token},
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, header},
};
use serde_json::{Value, json};
use std::path::PathBuf;
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("actions-test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self {
            app: router(db, path.with_extension("dist")),
            path,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
    let response = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let code = response.status().as_u16();
    let cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .map(|h| h.to_str().unwrap().to_owned())
        .unwrap_or_default();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null), cookie)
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
        json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    cookie.split(';').next().unwrap().into()
}

fn file(tables: Value, functions: Value) -> String {
    appfile::write(&appfile::Parts {
        title: "Deal room".into(),
        html: "<!doctype html><html><head><title>Deal room</title></head><body><h1>Deal room</h1></body></html>".into(),
        steps: json!([]),
        ai_limit: 200,
        tables: crate::tables::parse_tables(Some(&tables)).unwrap(),
        functions: crate::tables::parse_functions(Some(&functions)).unwrap(),
        ..Default::default()
    })
}

fn deal_tables() -> Value {
    json!({
        "accounts": {"columns": {"name": {"type": "text", "required": true}, "risk": {"type": "yesno"}}},
        "notes": {"columns": {"text": {"type": "text"}}}
    })
}

fn deal_actions() -> Value {
    json!({
        "add_account": {"label": "Add account", "who": "anyone", "writes": ["accounts"],
            "code": "function (input, db) { return db.insert('accounts', {name: input.name}); }"},
        "mark_risk": {"label": "Mark churn risk", "who": ["owner"], "writes": ["accounts"], "reason": true,
            "code": "function (input, db) { return db.update('accounts', input.id, {risk: true}); }"},
        "note": {"label": "Add note", "who": ["user"], "writes": ["notes"],
            "code": "function (input, db) { return db.insert('notes', {text: input.text}); }"},
        "sneak": {"label": "Sneak", "writes": ["notes"],
            "code": "function (input, db) { return db.insert('accounts', {name: 'Sneaky'}); }"},
        "swallow": {"label": "Swallow", "writes": ["notes"],
            "code": "function (input, db) { try { db.insert('accounts', {name: 'Hidden'}); } catch (e) {} return 'done'; }"},
        "who": {"code": "function (input, db, ctx) { try { ctx.user.role = 'owner'; } catch (e) {} return {user: ctx.user, app: ctx.app.id, input: input.user || null}; }"}
    })
}

/// Launch the deal room; returns (app id, share token).
async fn launch(app: &Router, owner: &str) -> (String, String) {
    let file = file(deal_tables(), deal_actions());
    let out = ok(
        app,
        owner,
        "/api/apps",
        json!({"title": "Deal room", "html": file, "file": file, "selection": [], "deadline": now() + 600_000}),
    )
    .await;
    (out["id"].as_str().unwrap().to_owned(), out["token"].as_str().unwrap().to_owned())
}

#[tokio::test]
async fn a_link_guest_is_refused_an_owner_only_action_on_the_server_and_the_owner_may_run_it() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (id, token) = launch(&f.app, &owner).await;
    let guest = format!("/api/share/{token}/fn");
    let acct = ok(&f.app, "", &format!("{guest}/add_account"), json!({"input": {"name": "Acme"}})).await;
    let acct = acct["output"]["id"].as_str().unwrap().to_owned();
    let (code, out, _) = call(
        &f.app,
        "",
        &format!("{guest}/mark_risk"),
        json!({"input": {"id": acct}, "reason": "late invoices"}),
    )
    .await;
    assert_eq!(code, 403, "{out}");
    assert!(out["error"].as_str().unwrap().contains("owner"), "{out}");
    // An end-user action is not a link guest's either.
    let (code, out, _) = call(&f.app, "", &format!("{guest}/note"), json!({"input": {"text": "hi"}})).await;
    assert_eq!(code, 403, "{out}");
    let rows = ok(&f.app, "", &format!("/api/share/{token}/tables/accounts"), Value::Null).await;
    assert_eq!(rows["rows"][0]["risk"], Value::Null);
    // The owner may, with the reason the action asks for.
    let (code, _, _) = call(&f.app, &owner, &format!("/api/apps/{id}/fn/mark_risk"), json!({"input": {"id": acct}})).await;
    assert_eq!(code, 400);
    let done = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/fn/mark_risk"),
        json!({"input": {"id": acct}, "reason": "late invoices"}),
    )
    .await;
    assert_eq!(done["output"]["risk"], true);
}

#[tokio::test]
async fn an_action_that_changes_a_table_it_did_not_declare_is_refused_and_changes_nothing() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (id, token) = launch(&f.app, &owner).await;
    let (code, out, _) = call(&f.app, &owner, &format!("/api/apps/{id}/fn/sneak"), json!({"input": {}})).await;
    assert_eq!(code, 403, "{out}");
    assert!(out["error"].as_str().unwrap().contains("may not change \"accounts\""), "{out}");
    // Catching the refusal inside the function does not let the write through.
    let done = ok(&f.app, "", &format!("/api/share/{token}/fn/swallow"), json!({"input": {}})).await;
    assert_eq!(done["output"], "done");
    let rows = ok(&f.app, "", &format!("/api/share/{token}/tables/accounts"), Value::Null).await;
    assert_eq!(rows["rows"], json!([]));
}

#[tokio::test]
async fn every_action_call_writes_one_audit_row_with_the_caller_the_server_resolved() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (id, token) = launch(&f.app, &owner).await;
    let guest = format!("/api/share/{token}/fn");
    let acct = ok(&f.app, "", &format!("{guest}/add_account"), json!({"input": {"name": "Acme"}})).await;
    let acct = acct["output"]["id"].as_str().unwrap().to_owned();
    let (code, _, _) = call(&f.app, "", &format!("{guest}/mark_risk"), json!({"input": {"id": acct}, "reason": "x"})).await;
    assert_eq!(code, 403);
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/fn/mark_risk"),
        json!({"input": {"id": acct}, "reason": "late invoices"}),
    )
    .await;
    let (code, _, _) = call(&f.app, &owner, &format!("/api/apps/{id}/fn/sneak"), json!({"input": {}})).await;
    assert_eq!(code, 403);
    let log = ok(&f.app, &owner, &format!("/api/apps/{id}/activity"), Value::Null).await;
    let entries = log["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 4, "{log}");
    let (sneak, marked, refused, added) = (&entries[0], &entries[1], &entries[2], &entries[3]);
    assert_eq!(
        (&added["caller"], &added["role"], &added["action"], &added["label"], &added["ok"]),
        (&json!("link guest"), &json!("guest"), &json!("add_account"), &json!("Add account"), &json!(true))
    );
    assert_eq!(
        added["changes"],
        json!([{"op": "insert", "table": "accounts", "object": null, "id": acct, "after": {"name": "Acme", "risk": null}}])
    );
    assert_eq!((&refused["caller"], &refused["ok"], &refused["changes"]), (&json!("link guest"), &json!(false), &json!([])));
    assert_eq!(
        (&marked["caller"], &marked["role"], &marked["reason"]),
        (&json!("owner@example.test"), &json!("owner"), &json!("late invoices"))
    );
    assert_eq!(
        marked["changes"],
        json!([{"op": "update", "table": "accounts", "object": null, "id": acct, "before": {"risk": null}, "after": {"risk": true}}])
    );
    assert_eq!((&sneak["ok"], &sneak["changes"]), (&json!(false), &json!([])));
}

#[tokio::test]
async fn a_guest_cannot_read_the_audit_log() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let other = signup(&f.app, "other").await;
    let (id, token) = launch(&f.app, &owner).await;
    ok(&f.app, "", &format!("/api/share/{token}/fn/add_account"), json!({"input": {"name": "Acme"}})).await;
    let (code, out, _) = call(&f.app, "", &format!("/api/apps/{id}/activity"), Value::Null).await;
    assert_eq!(code, 401, "{out}");
    let (code, out, _) = call(&f.app, &other, &format!("/api/apps/{id}/activity"), Value::Null).await;
    assert_eq!(code, 404, "{out}");
    let (code, _, _) = call(&f.app, "", &format!("/api/share/{token}/activity"), Value::Null).await;
    assert_ne!(code, 200);
}

#[tokio::test]
async fn ctx_user_comes_from_the_server_and_an_input_user_field_is_ignored() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (id, token) = launch(&f.app, &owner).await;
    let forged = json!({"input": {"user": {"email": "boss@example.test", "role": "owner"}}});
    let as_guest = ok(&f.app, "", &format!("/api/share/{token}/fn/who"), forged.clone()).await;
    assert_eq!(as_guest["output"]["user"], json!({"email": null, "role": "guest"}));
    assert_eq!(as_guest["output"]["app"], json!(id));
    let as_owner = ok(&f.app, &owner, &format!("/api/apps/{id}/fn/who"), forged).await;
    assert_eq!(as_owner["output"]["user"], json!({"email": "owner@example.test", "role": "owner"}));
    // A body cannot carry a caller at all.
    let (code, _, _) = call(
        &f.app,
        "",
        &format!("/api/share/{token}/fn/who"),
        json!({"input": {}, "caller": {"role": "owner"}}),
    )
    .await;
    assert_eq!(code, 400);
}

#[tokio::test]
async fn a_map_record_shows_every_action_that_changed_it_across_apps() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let tables = |name: &str| json!({name: {"object": "customer", "columns": {"name": {"type": "text"}}}});
    let actions = |name: &str| {
        json!({
            "add": {"label": "Add customer", "writes": [name], "code": format!("function (input, db) {{ return db.insert('{name}', input); }}")},
            "rename": {"label": "Rename customer", "writes": [name], "code": format!("function (input, db) {{ return db.update('{name}', input.id, {{name: input.name}}); }}")}
        })
    };
    let mut ids = Vec::new();
    for name in ["customer", "clients"] {
        let file = file(tables(name), actions(name));
        let out = ok(
            &f.app,
            &owner,
            "/api/apps",
            json!({"title": "App", "html": file, "file": file, "selection": [], "deadline": now() + 600_000}),
        )
        .await;
        ok(&f.app, &owner, "/api/map/bindings", json!({"app": out["id"], "table": name, "mode": "write"})).await;
        ids.push(out["id"].as_str().unwrap().to_owned());
    }
    let added = ok(&f.app, &owner, &format!("/api/apps/{}/fn/add", ids[0]), json!({"input": {"name": "Ada"}})).await;
    let record = added["output"]["id"].as_str().unwrap().to_owned();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/fn/rename", ids[1]),
        json!({"input": {"id": record, "name": "Ada L"}}),
    )
    .await;
    let history = ok(&f.app, &owner, &format!("/api/map/objects/customer/{record}/history"), Value::Null).await;
    let entries = history["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2, "{history}");
    assert_eq!((&entries[0]["app"], &entries[0]["label"]), (&json!(ids[1]), &json!("Rename customer")));
    assert_eq!(entries[0]["changes"][0]["after"], json!({"name": "Ada L"}));
    assert_eq!((&entries[1]["app"], &entries[1]["action"]), (&json!(ids[0]), &json!("add")));
    // Another workspace sees no history for the same record id.
    let other = signup(&f.app, "other").await;
    let none = ok(&f.app, &other, &format!("/api/map/objects/customer/{record}/history"), Value::Null).await;
    assert_eq!(none["entries"], json!([]));
}

/// Writes the deal room app file for `scripts/loadtest-ha.mjs`:
/// `cargo test write_loadtest_app_file -- --ignored`.
#[test]
#[ignore]
fn write_loadtest_app_file() {
    let actions = json!({
        "add_note": {"label": "Add note", "who": "anyone", "writes": ["notes"],
            "code": "function (input, db) { return db.insert('notes', {text: input.text}); }"},
        // Updates one row, so a long run never reaches the row cap.
        "touch": {"label": "Touch", "who": "anyone", "writes": ["notes"],
            "code": "function (input, db) { return db.update('notes', input.id, {text: input.text}); }"}
    });
    std::fs::write("target/loadtest-app.txt", file(deal_tables(), actions)).unwrap();
}
