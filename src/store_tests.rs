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
