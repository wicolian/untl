//! The map store boundary: shared rows across apps, owner grants, guest views,
//! and rows that outlive the apps that wrote them.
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
            .join(format!("store-test-{}", token()))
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
    let req = if body.is_null() {
        Request::get(path)
    } else {
        Request::post(path)
    }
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
    (
        code,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        cookie,
    )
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

/// An app file with the given tables and two functions: add a row, list rows.
fn file(title: &str, tables: Value, table: &str) -> String {
    appfile::write(&appfile::Parts {
        title: title.into(),
        html: format!("<!doctype html><html><head><title>{title}</title></head><body><h1>{title}</h1></body></html>"),
        steps: json!([]),
        ai_limit: 200,
        tables: crate::tables::parse_tables(Some(&tables)).unwrap(),
        functions: crate::tables::parse_functions(Some(&json!({
            "add": {"code": format!("function (input, db) {{ return db.insert('{table}', input); }}")},
            "all": {"code": format!("function (input, db) {{ return db.list('{table}'); }}")},
            "rename": {"code": format!("function (input, db) {{ return db.update('{table}', input.id, {{name: input.name}}); }}")}
        })))
        .unwrap(),
        ..Default::default()
    })
}

async fn launch(app: &Router, owner: &str, file: &str) -> (u16, Value) {
    let (code, out, _) = call(
        app,
        owner,
        "/api/apps",
        json!({"title": "App", "html": file, "file": file, "selection": [], "deadline": now() + 600_000}),
    )
    .await;
    (code, out)
}

/// The owner sets what an app's bound table may do. Every launched app has
/// guests, so a new binding starts with no access until this runs.
async fn grant(app: &Router, owner: &str, id: &Value, table: &str, mode: &str) {
    ok(
        app,
        owner,
        "/api/map/bindings",
        json!({"app": id["id"], "table": table, "mode": mode}),
    )
    .await;
}

/// Add a version to a project and release it to the app.
async fn release(app: &Router, owner: &str, project: &str, id: &str, file: &str) -> (u16, Value) {
    let added = ok(
        app,
        owner,
        &format!("/api/projects/{project}/versions"),
        json!({"file": file, "message": "Change"}),
    )
    .await;
    let n = added["version"]["n"].as_i64().unwrap();
    let (code, out, _) = call(
        app,
        owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": n}),
    )
    .await;
    (code, out)
}

/// Launch a file as a project's app; returns (project, app id).
async fn launch_project(app: &Router, owner: &str, file: &str) -> (String, String) {
    let created = ok(app, owner, "/api/projects", json!({"file": file})).await;
    let project = created["project"]["id"].as_str().unwrap().to_owned();
    let a = ok(
        app,
        owner,
        "/api/apps",
        json!({"title": "App", "html": file, "file": file, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    (project, a["id"].as_str().unwrap().to_owned())
}

fn customers(access: Option<&str>, columns: Value) -> Value {
    let mut table = json!({"object": "customer", "columns": columns});
    if let Some(access) = access {
        table["access"] = json!(access);
    }
    json!({"customer": table})
}

#[tokio::test]
async fn two_apps_bound_to_one_object_share_rows_that_outlive_both() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let support = file(
        "Support desk",
        customers(
            None,
            json!({"name": {"type": "text", "required": true}, "email": {"type": "text", "unique": true}}),
        ),
        "customer",
    );
    // Refunds names its table "clients" but binds the same map object.
    let refunds = file(
        "Refunds",
        json!({"clients": {"object": "customer", "columns": {"name": {"type": "text"}, "email": {"type": "text"}}}}),
        "clients",
    );
    let (code, a) = launch(&f.app, &owner, &support).await;
    assert_eq!(code, 200, "{a}");
    let (code, b) = launch(&f.app, &owner, &refunds).await;
    assert_eq!(code, 200, "{b}");
    grant(&f.app, &owner, &a, "customer", "write").await;
    grant(&f.app, &owner, &b, "clients", "write").await;
    let (a_id, b_id) = (
        a["id"].as_str().unwrap().to_owned(),
        b["id"].as_str().unwrap().to_owned(),
    );

    // A save in one app shows in the other, to the owner and to its guests.
    let saved = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{a_id}/fn/add"),
        json!({"input": {"name": "Ada", "email": "ada@shop.test"}}),
    )
    .await;
    assert_eq!(saved["output"]["name"], "Ada");
    let seen = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/tables/clients"),
        Value::Null,
    )
    .await;
    assert_eq!(seen["rows"].as_array().unwrap().len(), 1, "{seen}");
    assert_eq!(seen["rows"][0]["email"], "ada@shop.test");
    let guest = b["token"].as_str().unwrap();
    let by_guest = ok(
        &f.app,
        "",
        &format!("/api/share/{guest}/tables/clients"),
        Value::Null,
    )
    .await;
    assert_eq!(by_guest["rows"][0]["name"], "Ada");

    // Uniqueness holds across apps: the second app cannot repeat the email.
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/fn/add"),
        json!({"input": {"name": "Ada 2", "email": "ada@shop.test"}}),
    )
    .await;
    assert_ne!(code, 200, "{out}");

    // Close both apps: the rows stay, and a new app that binds the object sees them.
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{a_id}/close"),
        json!({}),
    )
    .await;
    let closed = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/close"),
        json!({}),
    )
    .await;
    // Delete Refunds for good: its binding goes, the rows saved through it stay.
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/delete"),
        json!({"version": closed["version"], "confirm": "DELETE"}),
    )
    .await;
    let later = file(
        "Renewals",
        customers(Some("read"), json!({"name": {"type": "text"}})),
        "customer",
    );
    let (code, c) = launch(&f.app, &owner, &later).await;
    assert_eq!(code, 200, "{c}");
    grant(&f.app, &owner, &c, "customer", "read").await;
    let rows = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/tables/customer", c["id"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(rows["rows"][0]["name"], "Ada", "{rows}");

    // The map shows one object, in every app that bound it, with its row count.
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let objects = map["objects"].as_array().unwrap();
    let shared: Vec<&Value> = objects.iter().filter(|o| o["kind"] == "object").collect();
    assert_eq!(shared.len(), 1, "{map}");
    assert_eq!(shared[0]["id"], "map/customer");
    assert_eq!(shared[0]["records"], 1);
    let users: Vec<&str> = shared[0]["usedBy"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["appId"].as_str().unwrap())
        .collect();
    assert_eq!(users.len(), 2, "{map}");
    assert!(
        !users.contains(&b_id.as_str()),
        "a deleted app is not a user: {map}"
    );
    assert!(
        !objects
            .iter()
            .any(|o| o["kind"] == "table" && (o["name"] == "customer" || o["name"] == "clients")),
        "a bound table must not also show as an app's own object: {map}"
    );
    assert_eq!(map["store"]["on"], true);
}

#[tokio::test]
async fn the_owner_grants_and_revokes_and_other_workspaces_never_see_the_rows() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let rw = file(
        "Support desk",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );

    // Off by default: an app that binds a map object cannot launch.
    let (code, out) = launch(&f.app, &owner, &rw).await;
    assert_eq!(code, 400, "{out}");

    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let (_, a) = launch(&f.app, &owner, &rw).await;
    let ro = file(
        "Lookup",
        customers(Some("read"), json!({"name": {"type": "text"}})),
        "customer",
    );
    let (_, b) = launch(&f.app, &owner, &ro).await;
    grant(&f.app, &owner, &a, "customer", "write").await;
    grant(&f.app, &owner, &b, "customer", "write").await;
    let (a_id, b_id) = (
        a["id"].as_str().unwrap().to_owned(),
        b["id"].as_str().unwrap().to_owned(),
    );
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{a_id}/fn/add"),
        json!({"input": {"name": "Ada"}}),
    )
    .await;

    // A read binding reads but never writes, for the owner and for guests.
    assert_eq!(
        ok(
            &f.app,
            &owner,
            &format!("/api/apps/{b_id}/fn/all"),
            json!({"input": {}})
        )
        .await["output"][0]["name"],
        "Ada"
    );
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/fn/add"),
        json!({"input": {"name": "Bo"}}),
    )
    .await;
    assert_ne!(code, 200, "{out}");
    let guest = b["token"].as_str().unwrap();
    let (code, out, _) = call(
        &f.app,
        "",
        &format!("/api/share/{guest}/fn/add"),
        json!({"input": {"name": "Bo"}}),
    )
    .await;
    assert_ne!(code, 200, "{out}");
    assert_eq!(
        ok(
            &f.app,
            &owner,
            &format!("/api/apps/{a_id}/tables/customer"),
            Value::Null
        )
        .await["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // The owner cuts an app off: every call on that table is refused at once.
    ok(
        &f.app,
        &owner,
        "/api/map/bindings",
        json!({"app": a_id, "table": "customer", "mode": "none"}),
    )
    .await;
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{a_id}/tables/customer"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 403, "{out}");
    let guest_a = a["token"].as_str().unwrap();
    let (code, out, _) = call(
        &f.app,
        "",
        &format!("/api/share/{guest_a}/tables/customer"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 403, "{out}");

    // Switching the store off refuses every bound table, but keeps the rows.
    ok(&f.app, &owner, "/api/map/store", json!({"on": false})).await;
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/tables/customer"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 403, "{out}");
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    assert_eq!(
        ok(
            &f.app,
            &owner,
            &format!("/api/apps/{b_id}/tables/customer"),
            Value::Null
        )
        .await["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Another owner binding the same object name gets an empty store of their own,
    // and cannot change bindings of the first owner's app.
    let other = signup(&f.app, "other").await;
    ok(&f.app, &other, "/api/map/store", json!({"on": true})).await;
    let (_, c) = launch(&f.app, &other, &rw).await;
    grant(&f.app, &other, &c, "customer", "write").await;
    let theirs = ok(
        &f.app,
        &other,
        &format!("/api/apps/{}/tables/customer", c["id"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(theirs["rows"].as_array().unwrap().len(), 0, "{theirs}");
    let (code, _, _) = call(
        &f.app,
        &other,
        "/api/map/bindings",
        json!({"app": a_id, "table": "customer", "mode": "write"}),
    )
    .await;
    assert_eq!(code, 404);
}

#[tokio::test]
async fn a_guest_sees_only_the_fields_its_own_app_declares() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let full = file(
        "CRM",
        customers(
            None,
            json!({"name": {"type": "text"}, "phone": {"type": "text"}}),
        ),
        "customer",
    );
    let slim = file(
        "Board",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (_, a) = launch(&f.app, &owner, &full).await;
    let (_, b) = launch(&f.app, &owner, &slim).await;
    grant(&f.app, &owner, &a, "customer", "write").await;
    grant(&f.app, &owner, &b, "customer", "write").await;
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/fn/add", a["id"].as_str().unwrap()),
        json!({"input": {"name": "Ada", "phone": "555-0100"}}),
    )
    .await;
    let guest = b["token"].as_str().unwrap();
    let rows = ok(
        &f.app,
        "",
        &format!("/api/share/{guest}/tables/customer"),
        Value::Null,
    )
    .await;
    assert_eq!(rows["rows"][0]["name"], "Ada");
    assert!(
        rows["rows"][0].get("phone").is_none(),
        "Board never declared phone: {rows}"
    );
    // A write through the slim app keeps the field it cannot see.
    let id = rows["rows"][0]["id"].as_str().unwrap().to_owned();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/fn/rename", b["id"].as_str().unwrap()),
        json!({"input": {"id": id, "name": "Ada L"}}),
    )
    .await;
    let again = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/tables/customer", a["id"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(again["rows"][0]["name"], "Ada L");
    assert_eq!(again["rows"][0]["phone"], "555-0100");
    // A field type clash with the object is refused at launch.
    let clash = file(
        "Clash",
        customers(None, json!({"phone": {"type": "number"}})),
        "customer",
    );
    let (code, out) = launch(&f.app, &owner, &clash).await;
    assert_eq!(code, 400, "{out}");
}

#[tokio::test]
async fn a_release_never_raises_a_mode_the_owner_lowered() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let v1 = file(
        "Support desk",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let created = ok(&f.app, &owner, "/api/projects", json!({"file": v1})).await;
    let project = created["project"]["id"].as_str().unwrap().to_owned();
    let a = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": "App", "html": v1, "file": v1, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    let id = a["id"].as_str().unwrap().to_owned();
    ok(
        &f.app,
        &owner,
        "/api/map/bindings",
        json!({"app": id, "table": "customer", "mode": "read"}),
    )
    .await;
    let v2 = file(
        "Support desk v2",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let added = ok(
        &f.app,
        &owner,
        &format!("/api/projects/{project}/versions"),
        json!({"file": v2, "message": "Rename"}),
    )
    .await;
    let n = added["version"]["n"].as_i64().unwrap();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": n}),
    )
    .await;
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/fn/add"),
        json!({"input": {"name": "Bo"}}),
    )
    .await;
    assert_ne!(
        code, 200,
        "the owner set read; a release must not give write back: {out}"
    );
    // A release that drops the object makes the table the app's own again.
    let v3 = file(
        "Support desk v3",
        json!({"customer": {"columns": {"name": {"type": "text"}}}}),
        "customer",
    );
    let added = ok(
        &f.app,
        &owner,
        &format!("/api/projects/{project}/versions"),
        json!({"file": v3, "message": "Own rows"}),
    )
    .await;
    let n = added["version"]["n"].as_i64().unwrap();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": n}),
    )
    .await;
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/fn/add"),
        json!({"input": {"name": "Own"}}),
    )
    .await;
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let object = map["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == "map/customer")
        .cloned()
        .unwrap();
    assert_eq!(object["records"], 0, "{object}");
    assert_eq!(object["usedBy"].as_array().unwrap().len(), 0, "{object}");
}

/// The owner's level for an app and an object, and what the map shows for it.
async fn may_read_not_write(f: &Fixture, owner: &str, id: &str, table: &str) {
    ok(
        &f.app,
        owner,
        &format!("/api/apps/{id}/tables/{table}"),
        Value::Null,
    )
    .await;
    let (code, out, _) = call(
        &f.app,
        owner,
        &format!("/api/apps/{id}/fn/add"),
        json!({"input": {"name": "Bo"}}),
    )
    .await;
    assert_ne!(
        code, 200,
        "the owner set read; a release must not give write back: {out}"
    );
}

#[tokio::test]
async fn renaming_the_bound_table_keeps_the_level_the_owner_set() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let v1 = file(
        "Desk",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (project, id) = launch_project(&f.app, &owner, &v1).await;
    grant(&f.app, &owner, &json!({"id": id}), "customer", "write").await;
    grant(&f.app, &owner, &json!({"id": id}), "customer", "read").await;
    // v2 names the table "client"; it still binds the customer object.
    let v2 = file(
        "Desk v2",
        json!({"client": {"object": "customer", "columns": {"name": {"type": "text"}}}}),
        "client",
    );
    let (code, out) = release(&f.app, &owner, &project, &id, &v2).await;
    assert_eq!(code, 200, "{out}");
    may_read_not_write(&f, &owner, &id, "client").await;
    // The map shows the level the app really has, not the file's ask.
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let app = map["apps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["appId"] == id.as_str())
        .cloned()
        .unwrap();
    assert_eq!(app["uses"][0]["access"], "read", "{app}");
    let object = map["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == "map/customer")
        .cloned()
        .unwrap();
    assert_eq!(object["usedBy"][0]["mode"], "read", "{object}");
}

#[tokio::test]
async fn dropping_and_adding_the_object_again_keeps_the_level_the_owner_set() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let v1 = file(
        "Desk",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (project, id) = launch_project(&f.app, &owner, &v1).await;
    grant(&f.app, &owner, &json!({"id": id}), "customer", "write").await;
    grant(&f.app, &owner, &json!({"id": id}), "customer", "read").await;
    let v2 = file(
        "Desk v2",
        json!({"customer": {"columns": {"name": {"type": "text"}}}}),
        "customer",
    );
    let (code, out) = release(&f.app, &owner, &project, &id, &v2).await;
    assert_eq!(code, 200, "{out}");
    let v3 = file(
        "Desk v3",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (code, out) = release(&f.app, &owner, &project, &id, &v3).await;
    assert_eq!(code, 200, "{out}");
    may_read_not_write(&f, &owner, &id, "customer").await;
}

#[tokio::test]
async fn a_share_link_reads_no_shared_record_until_the_owner_grants_access() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let private = file(
        "Back office",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (_, a) = launch(&f.app, &owner, &private).await;
    grant(&f.app, &owner, &a, "customer", "write").await;
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{}/fn/add", a["id"].as_str().unwrap()),
        json!({"input": {"name": "Ada"}}),
    )
    .await;
    let public = file(
        "Status page",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    let (code, b) = launch(&f.app, &owner, &public).await;
    assert_eq!(code, 200, "{b}");
    let guest = b["token"].as_str().unwrap();
    let path = format!("/api/share/{guest}/tables/customer");
    let (code, out, _) = call(&f.app, "", &path, Value::Null).await;
    assert_eq!(code, 403, "{out}");
    assert!(!out.to_string().contains("Ada"), "{out}");
    // The map asks the owner to grant it, and names what guests will see.
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let object = map["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == "map/customer")
        .cloned()
        .unwrap();
    let waiting = object["usedBy"]
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["appId"] == b["id"])
        .cloned()
        .unwrap();
    assert_eq!(waiting["mode"], "none", "{waiting}");
    assert_eq!(waiting["granted"], false, "{waiting}");
    grant(&f.app, &owner, &b, "customer", "read").await;
    assert_eq!(
        ok(&f.app, "", &path, Value::Null).await["rows"][0]["name"],
        "Ada"
    );
}

#[tokio::test]
async fn a_field_cannot_become_unique_while_records_share_a_value() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let v1 = file(
        "Desk",
        customers(
            None,
            json!({"name": {"type": "text"}, "email": {"type": "text"}}),
        ),
        "customer",
    );
    let (project, id) = launch_project(&f.app, &owner, &v1).await;
    grant(&f.app, &owner, &json!({"id": id}), "customer", "write").await;
    for name in ["Ada", "Ada L"] {
        ok(
            &f.app,
            &owner,
            &format!("/api/apps/{id}/fn/add"),
            json!({"input": {"name": name, "email": "ada@shop.test"}}),
        )
        .await;
    }
    let v2 = file(
        "Desk v2",
        customers(
            None,
            json!({"name": {"type": "text"}, "email": {"type": "text", "unique": true}}),
        ),
        "customer",
    );
    let (code, out) = release(&f.app, &owner, &project, &id, &v2).await;
    assert_eq!(code, 400, "{out}");
    assert!(out.to_string().contains("share the same email"), "{out}");
    // Nothing changed: both records are still there and still editable.
    let rows = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/tables/customer"),
        Value::Null,
    )
    .await;
    let first = rows["rows"][0]["id"].as_str().unwrap().to_owned();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/fn/rename"),
        json!({"input": {"id": first, "name": "Ada B"}}),
    )
    .await;
}

/// A hosted launch or release works out its bindings before the runtime is
/// called. A field type that clashes with the object is refused there, so the
/// runtime never takes a version that this server then rolls back.
#[tokio::test]
async fn a_hosted_plan_refuses_a_field_type_clash_before_the_runtime_is_called() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let text = customers(None, json!({"name": {"type": "text"}, "email": {"type": "text"}}));
    let (code, _) = launch(&f.app, &owner, &file("Desk", text, "customer")).await;
    assert_eq!(code, 200);

    let conn = rusqlite::Connection::open(&f.path).unwrap();
    let owner_id: i64 = conn
        .query_row("SELECT id FROM owners ORDER BY id DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let clash = crate::tables::parse_tables(Some(&customers(
        None,
        json!({"name": {"type": "text"}, "email": {"type": "number"}}),
    )))
    .unwrap();
    let refused = crate::store::hosted_plan(&conn, owner_id, None, None, &clash).unwrap_err();
    assert!(
        format!("{refused:?}").contains("already has \\\"email\\\" as text"),
        "{refused:?}"
    );
    let fixed = crate::tables::parse_tables(Some(&customers(
        None,
        json!({"name": {"type": "text"}, "email": {"type": "text"}}),
    )))
    .unwrap();
    let plan = crate::store::hosted_plan(&conn, owner_id, None, None, &fixed).unwrap().unwrap();
    assert_eq!(plan["tables"]["customer"]["object"], "customer");
}

#[tokio::test]
async fn a_draft_grant_is_used_once_and_never_reaches_a_later_app() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let conn = rusqlite::Connection::open(&f.path).unwrap();
    let owner_id: i64 = conn
        .query_row("SELECT id FROM owners ORDER BY id DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let tables = crate::tables::parse_tables(Some(&customers(
        None,
        json!({"name": {"type": "text"}, "email": {"type": "text"}}),
    )))
    .unwrap();
    let mode = |app: &str| -> String {
        conn.query_row("SELECT cap FROM map_bindings WHERE app=?1", [app], |r| r.get(0)).unwrap()
    };
    let t = now();
    crate::store::grant_draft(&conn, owner_id, "proj-1", "customer", crate::store::Mode::Write, t).unwrap();
    crate::store::sync(&conn, owner_id, "app-a", Some("proj-1"), &tables, t).unwrap();
    assert_eq!(mode("app-a"), "write");
    // A second app launched later from the same project gets no copy of the draft grant.
    crate::store::sync(&conn, owner_id, "app-b", Some("proj-1"), &tables, t + 1).unwrap();
    assert_eq!(mode("app-b"), "none");
}

/// Make `owner` a new workspace on a server whose default turns shared objects on.
async fn new_workspace(f: &Fixture, email: &str, setting: Option<&'static str>) {
    let db = Database::open(f.path.clone()).unwrap();
    let email = email.to_owned();
    db.transact(move |conn, now| {
        let id: i64 = conn.query_row("SELECT id FROM owners WHERE email=?1", [&email], |r| r.get(0))?;
        crate::store::start_workspace_with(conn, id, now, setting)
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_new_workspace_starts_on_and_its_map_rows_outlive_a_deleted_app() {
    let f = Fixture::new();
    let owner = signup(&f.app, "fresh").await;
    new_workspace(&f, "fresh@example.test", Some("on")).await;
    let desk = file(
        "Support desk",
        customers(None, json!({"name": {"type": "text"}})),
        "customer",
    );
    // No switch was touched: the app binds the object and launches.
    let (code, a) = launch(&f.app, &owner, &desk).await;
    assert_eq!(code, 200, "{a}");
    grant(&f.app, &owner, &a, "customer", "write").await;
    let a_id = a["id"].as_str().unwrap().to_owned();
    ok(&f.app, &owner, &format!("/api/apps/{a_id}/fn/add"), json!({"input": {"name": "Ada"}})).await;
    let closed = ok(&f.app, &owner, &format!("/api/apps/{a_id}/close"), json!({})).await;
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{a_id}/delete"),
        json!({"version": closed["version"], "confirm": "DELETE"}),
    )
    .await;
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let object = map["objects"].as_array().unwrap().iter().find(|o| o["id"] == "map/customer").cloned();
    assert_eq!(object.map(|o| o["records"].clone()), Some(json!(1)), "{map}");

    // A workspace that already has a switch keeps it, whatever the default.
    let old = signup(&f.app, "older").await;
    ok(&f.app, &old, "/api/map/store", json!({"on": false})).await;
    new_workspace(&f, "older@example.test", Some("on")).await;
    let off = ok(&f.app, &old, "/api/map", Value::Null).await;
    assert_eq!(off["store"]["on"], false);
}

#[tokio::test]
async fn a_starter_on_a_map_object_binds_it_and_adds_no_copy() {
    let f = Fixture::new();
    let owner = signup(&f.app, "starter").await;
    new_workspace(&f, "starter@example.test", Some("on")).await;
    let desk = file("Support desk", customers(None, json!({"name": {"type": "text"}})), "customer");
    let (code, a) = launch(&f.app, &owner, &desk).await;
    assert_eq!(code, 200, "{a}");
    grant(&f.app, &owner, &a, "customer", "write").await;
    let a_id = a["id"].as_str().unwrap().to_owned();
    ok(&f.app, &owner, &format!("/api/apps/{a_id}/fn/add"), json!({"input": {"name": "Ada"}})).await;

    let picked = json!({"id": "admin-console", "object": {"name": "customer", "fields": [{"name": "name", "type": "text"}]}});
    let opened = ok(&f.app, &owner, "/api/templates/starter", picked).await;
    assert_eq!(opened["object"], "customer", "{opened}");
    let project = opened["project"]["id"].as_str().or(opened["project"].as_str()).unwrap().to_owned();
    let v1 = ok(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let starter = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned();
    let b = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": "Admin", "html": starter, "file": starter, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    grant(&f.app, &owner, &b, "records", "write").await;
    let b_id = b["id"].as_str().unwrap().to_owned();
    // The starter reads the map's row and its new row lands on the map.
    let seen = ok(&f.app, &owner, &format!("/api/apps/{b_id}/tables/records"), Value::Null).await;
    assert_eq!(seen["rows"].as_array().map(Vec::len), Some(1), "{seen}");
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{b_id}/fn/add_record"),
        json!({"input": {"name": "Grace", "at": "2026-12-20T01:00:00Z"}}),
    )
    .await;
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let object = map["objects"].as_array().unwrap().iter().find(|o| o["id"] == "map/customer").cloned();
    assert_eq!(object.map(|o| o["records"].clone()), Some(json!(2)), "{map}");
}

#[tokio::test]
async fn a_starter_opened_on_a_display_named_list_binds_by_key_and_shows_its_rows() {
    let f = Fixture::new();
    let owner = signup(&f.app, "display").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    ok(
        &f.app,
        &owner,
        "/api/datasets",
        json!({
            "name": "Deal",
            "provider": "csv",
            "description": "Sample deals.",
            "fields": ["id", "account_id", "name", "stage", "amount_usd", "close_date"],
            "key": "id",
            "rows": [
                {"id": "D-1", "account_id": "A-1", "name": "Arbor renewal", "stage": "Proposal", "amount_usd": 42000, "close_date": "2027-01-20"},
                {"id": "D-2", "account_id": "A-2", "name": "Bluepeak module", "stage": "Negotiation", "amount_usd": 86000, "close_date": "2027-01-15"}
            ]
        }),
    )
    .await;
    ok(
        &f.app,
        &owner,
        "/api/datasets",
        json!({
            "name": "Product usage",
            "provider": "csv",
            "description": "Sample usage.",
            "fields": ["id", "account_id", "week", "active_users"],
            "key": "id",
            "rows": [
                {"id": "U-1", "account_id": "A-1", "week": "2026-12-07", "active_users": 52},
                {"id": "U-2", "account_id": "A-2", "week": "2026-12-07", "active_users": 226}
            ]
        }),
    )
    .await;
    let picked = json!({"id": "sales-poc", "object": {"name": "Deal", "fields": [
        {"name": "id", "type": "text"}, {"name": "account_id", "type": "text"},
        {"name": "name", "type": "text"}, {"name": "stage", "type": "text"},
        {"name": "amount_usd", "type": "number"}, {"name": "close_date", "type": "date"}
    ]}});
    let opened = ok(&f.app, &owner, "/api/templates/starter", picked).await;
    assert_eq!(opened["object"], "deal", "{opened}");
    assert_eq!(opened["title"], "Sales POC: Deal", "{opened}");
    let project = opened["project"].as_str().or(opened["project"]["id"].as_str()).unwrap().to_owned();
    let v1 = ok(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let starter = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned();
    let parts = appfile::parse(&starter).unwrap();
    assert_eq!(parts.tables["records"]["object"], "deal", "{starter}");
    // The map shows the bound object with its rows, and the draft's contract reads it.
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let object = map["objects"].as_array().unwrap().iter().find(|o| o["id"] == "map/deal").cloned();
    assert_eq!(object.as_ref().map(|o| o["records"].clone()), Some(json!(2)), "{map}");
    let draft = map["apps"].as_array().unwrap().iter().find(|a| a["id"] == project.as_str()).cloned();
    let draft = draft.unwrap_or_else(|| panic!("draft missing from map: {map}"));
    assert!(
        draft["uses"].as_array().unwrap().iter().any(|u| u["object"] == "map/deal" && u["table"] == "records"),
        "{draft}"
    );
    // Launched and granted, the starter reads the list's rows from the store.
    let launched = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": opened["title"], "html": starter, "file": starter, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    grant(&f.app, &owner, &launched, "records", "read").await;
    let app_id = launched["id"].as_str().unwrap().to_owned();
    let seen = ok(&f.app, &owner, &format!("/api/apps/{app_id}/tables/records"), Value::Null).await;
    assert_eq!(seen["rows"].as_array().map(Vec::len), Some(2), "{seen}");

    // "Product usage" maps to the stored key product_usage for a POC starter.
    let dashboard = ok(
        &f.app,
        &owner,
        "/api/templates/starter",
        json!({"id": "poc-dashboard", "object": {"name": "Product usage", "fields": [
            {"name": "id", "type": "text"}, {"name": "account_id", "type": "text"},
            {"name": "week", "type": "date"}, {"name": "active_users", "type": "number"}
        ]}}),
    )
    .await;
    assert_eq!(dashboard["object"], "product_usage", "{dashboard}");
    let d_project = dashboard["project"].as_str().or(dashboard["project"]["id"].as_str()).unwrap();
    let d_v1 = ok(&f.app, &owner, &format!("/api/projects/{d_project}/versions/1"), Value::Null).await;
    let d_file = d_v1["version"]["file"].as_str().or(d_v1["file"].as_str()).unwrap().to_owned();
    assert_eq!(appfile::parse(&d_file).unwrap().tables["records"]["object"], "product_usage");
}

#[tokio::test]
async fn the_close_page_routes_save_a_template_count_rows_and_promote_a_spec() {
    let f = Fixture::new();
    let owner = signup(&f.app, "closer").await;
    let notes = file("Notes", json!({"notes": {"columns": {"body": {"type": "text", "required": true}}}}), "notes");
    let (code, a) = launch(&f.app, &owner, &notes).await;
    assert_eq!(code, 200, "{a}");
    let id = a["id"].as_str().unwrap().to_owned();
    for body in ["first", "second"] {
        ok(&f.app, &owner, &format!("/api/apps/{id}/fn/add"), json!({"input": {"body": body}})).await;
    }
    let closed = ok(&f.app, &owner, &format!("/api/apps/{id}/close"), json!({})).await;
    assert!(closed["closedAt"].is_i64(), "{closed}");

    // The app read carries the same outcome for the Close page.
    let app_read = ok(&f.app, &owner, &format!("/api/apps/{id}"), Value::Null).await;
    assert_eq!(app_read["outcome"]["records"], 2, "{app_read}");
    assert_eq!(app_read["outcome"]["tablesKept"], 1, "{app_read}");

    // The outcome summary counts the rows saved in the app's tables.
    let outcome = ok(&f.app, &owner, &format!("/api/apps/{id}/outcome"), Value::Null).await;
    assert_eq!(outcome["records"], 2, "{outcome}");
    assert_eq!(outcome["tablesKept"], 1, "{outcome}");
    assert_eq!(outcome["tables"][0]["name"], "notes");
    assert_eq!(outcome["tables"][0]["count"], 2);
    assert_eq!(outcome["tables"][0]["rows"].as_array().map(Vec::len), Some(2));

    // Save as a template with an empty body uses the app's own title.
    let saved = ok(&f.app, &owner, &format!("/api/apps/{id}/template"), json!({})).await;
    assert_eq!(saved["template"]["title"], "Notes", "{saved}");
    assert!(saved["template"]["description"].as_str().unwrap().contains("Saved from Notes"), "{saved}");

    // Promote to a spec returns the bundle.
    let promoted = ok(&f.app, &owner, &format!("/api/apps/{id}/promote"), json!({})).await;
    assert_eq!(promoted["format"], "untl/spec-v1", "{promoted}");
    assert_eq!(promoted["app"]["id"], id);
    assert!(promoted["spec"].as_str().unwrap().contains("Notes"), "{promoted}");
}

#[tokio::test]
async fn a_publish_request_cannot_strip_the_projects_stored_rule() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    // A starter binds only an existing map object, never an arbitrary label.
    ok(&f.app, &owner, "/api/datasets", json!({
        "name": "Product usage", "provider": "csv", "description": "Events per account.",
        "fields": ["id", "account_domain", "events"], "key": "id",
        "rows": [{"id": "U-1", "account_domain": "northwind.example", "events": 42}]
    })).await;
    let opened = ok(&f.app, &owner, "/api/templates/starter", json!({
        "id": "poc-dashboard", "object": {"name": "Product usage", "fields": [
            {"name": "account_domain", "type": "text"}, {"name": "events", "type": "number"}
        ]}
    })).await;
    let project = opened["project"].as_str().unwrap();
    let version = ok(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let file = version["file"].as_str().unwrap().replace("defaultRule", "discardedRule");
    let launched = ok(&f.app, &owner, "/api/apps", json!({
        "title": "Usage", "project": project, "html": "<p>Usage</p>", "file": file,
        "selection": [], "deadline": now() + 600_000
    })).await;
    let id = launched["id"].as_str().unwrap();
    let out = ok(&f.app, &owner, &format!("/api/apps/{id}/rows"), Value::Null).await;
    assert_eq!(out["rule"]["field"], "account_domain");
}

#[tokio::test]
async fn a_link_viewer_of_a_bound_poc_dashboard_cannot_read_another_prospects_rows() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    ok(
        &f.app,
        &owner,
        "/api/datasets",
        json!({
            "name": "Product usage",
            "provider": "csv",
            "description": "Usage of every customer.",
            "fields": ["id", "account", "account_domain", "events"],
            "key": "id",
            "rows": [
                {"id": "U-1", "account": "Northwind", "account_domain": "northwind.example", "events": 420},
                {"id": "U-2", "account": "Globex", "account_domain": "globex.example", "events": 300}
            ]
        }),
    )
    .await;
    let opened = ok(
        &f.app,
        &owner,
        "/api/templates/starter",
        json!({"id": "poc-dashboard", "prospect": "Northwind", "object": {"name": "Product usage", "fields": [
            {"name": "id", "type": "text"}, {"name": "account", "type": "text"},
            {"name": "account_domain", "type": "text"}, {"name": "events", "type": "number"}
        ]}}),
    )
    .await;
    let project = opened["project"].as_str().or(opened["project"]["id"].as_str()).unwrap().to_owned();
    let v1 = ok(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let file = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned();
    let launched = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": opened["title"], "html": file, "file": file, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    grant(&f.app, &owner, &launched, "records", "read").await;
    let id = launched["id"].as_str().unwrap().to_owned();
    let token = launched["token"].as_str().unwrap().to_owned();
    // The owner reads both customers' usage.
    let mine = ok(&f.app, &owner, &format!("/api/apps/{id}/tables/records"), Value::Null).await;
    assert_eq!(mine["rows"].as_array().map(Vec::len), Some(2), "{mine}");
    // The starter's default rule is the app's rule from launch, so the link
    // reads no customer's rows through the tables route, Globex's included.
    let rule = ok(&f.app, &owner, &format!("/api/apps/{id}/rows"), Value::Null).await;
    assert_eq!(rule["rule"], json!({"kind": "match", "field": "account_domain", "by": "domain"}), "{rule}");
    let seen = ok(&f.app, "", &format!("/api/share/{token}/tables/records"), Value::Null).await;
    assert!(
        !seen["rows"].as_array().unwrap().iter().any(|r| r["account"] == "Globex"),
        "a link viewer read another prospect's rows: {seen}"
    );
}

#[tokio::test]
async fn a_bound_poc_dashboard_with_no_domain_or_email_field_shows_a_link_viewer_no_rows() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    ok(
        &f.app,
        &owner,
        "/api/datasets",
        json!({
            "name": "Product usage",
            "provider": "csv",
            "description": "Usage of every customer.",
            "fields": ["id", "account", "events"],
            "key": "id",
            "rows": [
                {"id": "U-1", "account": "Northwind", "events": 420},
                {"id": "U-2", "account": "Globex", "events": 300}
            ]
        }),
    )
    .await;
    let opened = ok(
        &f.app,
        &owner,
        "/api/templates/starter",
        json!({"id": "poc-dashboard", "prospect": "Northwind", "object": {"name": "Product usage", "fields": [
            {"name": "id", "type": "text"}, {"name": "account", "type": "text"}, {"name": "events", "type": "number"}
        ]}}),
    )
    .await;
    let project = opened["project"].as_str().or(opened["project"]["id"].as_str()).unwrap().to_owned();
    let v1 = ok(&f.app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
    let file = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned();
    let launched = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({"title": opened["title"], "html": file, "file": file, "selection": [], "deadline": now() + 600_000, "project": project}),
    )
    .await;
    grant(&f.app, &owner, &launched, "records", "read").await;
    let id = launched["id"].as_str().unwrap().to_owned();
    let token = launched["token"].as_str().unwrap().to_owned();
    let mine = ok(&f.app, &owner, &format!("/api/apps/{id}/tables/records"), Value::Null).await;
    assert_eq!(mine["rows"].as_array().map(Vec::len), Some(2), "{mine}");
    // No usable rule field: the rule fails closed, so the link reads no rows at all.
    let seen = ok(&f.app, "", &format!("/api/share/{token}/tables/records"), Value::Null).await;
    assert_eq!(seen["rows"].as_array().map(Vec::len), Some(0), "a link viewer read rows: {seen}");
}

#[tokio::test]
async fn a_release_that_binds_a_table_gets_the_pages_default_rule() {
    let f = Fixture::new();
    let owner = signup(&f.app, "seller").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    ok(
        &f.app,
        &owner,
        "/api/datasets",
        json!({
            "name": "Product usage",
            "provider": "csv",
            "description": "Usage of every customer.",
            "fields": ["id", "account", "account_domain", "events"],
            "key": "id",
            "rows": [
                {"id": "U-1", "account": "Northwind", "account_domain": "northwind.example", "events": 420},
                {"id": "U-2", "account": "Globex", "account_domain": "globex.example", "events": 300}
            ]
        }),
    )
    .await;
    let file_of = |opened: Value| {
        let app = f.app.clone();
        let owner = owner.clone();
        async move {
            let project = opened["project"].as_str().or(opened["project"]["id"].as_str()).unwrap().to_owned();
            let v1 = ok(&app, &owner, &format!("/api/projects/{project}/versions/1"), Value::Null).await;
            v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned()
        }
    };
    // Version 1 has only the app's own sample rows: no rule at launch.
    let plain = ok(&f.app, &owner, "/api/templates/starter", json!({"id": "poc-dashboard", "prospect": "Northwind"})).await;
    let (project, id) = launch_project(&f.app, &owner, &file_of(plain).await).await;
    let rule = ok(&f.app, &owner, &format!("/api/apps/{id}/rows"), Value::Null).await;
    assert_eq!(rule["rule"], Value::Null, "{rule}");
    // Version 2 binds the table to the map object: its default rule applies.
    let bound = ok(
        &f.app,
        &owner,
        "/api/templates/starter",
        json!({"id": "poc-dashboard", "prospect": "Northwind", "object": {"name": "Product usage", "fields": [
            {"name": "id", "type": "text"}, {"name": "account", "type": "text"},
            {"name": "account_domain", "type": "text"}, {"name": "events", "type": "number"}
        ]}}),
    )
    .await;
    let (code, out) = release(&f.app, &owner, &project, &id, &file_of(bound).await).await;
    assert_eq!(code, 200, "{out}");
    let rule = ok(&f.app, &owner, &format!("/api/apps/{id}/rows"), Value::Null).await;
    assert_eq!(rule["rule"], json!({"kind": "match", "field": "account_domain", "by": "domain"}), "{rule}");
}
