//! Boundary tests for editing the business map as a graph: roles on every
//! edit route, link preview counts against the lists the edges API links, and
//! layout positions kept per workspace.
use crate::{api::router, db::Database, model::token};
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
            .join(format!("map-test-{}", token()))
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

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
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
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn ok(app: &Router, cookie: &str, path: &str, body: Value) -> Value {
    let (code, out) = call(app, cookie, path, body).await;
    assert_eq!(code, 200, "{path} returned {out}");
    out
}

async fn signup(app: &Router, name: &str) -> String {
    let req = Request::post("/api/signup")
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"})
                .to_string(),
        ))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
    cookie.split(';').next().unwrap().into()
}

async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out) = call(
        app,
        owner,
        "/api/members/invite",
        json!({"email":format!("{name}@example.test"),"role":role}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let link = out["token"].as_str().unwrap().to_owned();
    let member = signup(app, name).await;
    let (code, out) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    member
}

fn refused(code: u16, out: &Value) -> bool {
    code == 403 && out["code"] == "ROLE_FORBIDDEN"
}

fn list(name: &str, key: &str, fields: Value, rows: Value) -> Value {
    json!({"name": name, "description": "", "provider": "csv", "origin": "", "key": key, "fields": fields, "rows": rows})
}

async fn two_lists(app: &Router, cookie: &str) -> (Value, Value) {
    let customers = ok(
        app,
        cookie,
        "/api/datasets",
        list(
            "customers",
            "email",
            json!(["email", "name"]),
            json!([
                {"email": "ada@acme.test", "name": "Ada"},
                {"email": "bo@globex.test", "name": "Bo"}
            ]),
        ),
    )
    .await;
    let orders = ok(
        app,
        cookie,
        "/api/datasets",
        list(
            "orders",
            "order",
            json!(["order", "customer", "note"]),
            json!([
                {"order": "o1", "customer": "ada@acme.test", "note": "first"},
                {"order": "o2", "customer": "bo@globex.test", "note": "second"},
                {"order": "o3", "customer": "nobody@nowhere.test", "note": "third"},
                {"order": "o4", "customer": "", "note": "blank"}
            ]),
        ),
    )
    .await;
    (customers, orders)
}

#[tokio::test]
async fn a_viewer_cannot_edit_the_map_and_a_builder_can() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "mapowner").await;
    let viewer = join(&fx.app, &owner, "mapviewer", "viewer").await;
    let builder = join(&fx.app, &owner, "mapbuilder", "builder").await;
    let (customers, orders) = two_lists(&fx.app, &owner).await;
    let rename = json!({"id": format!("list/{}", orders["id"].as_str().unwrap()), "name": "purchases"});
    let layout = json!({"positions": {"obj:list/x": {"x": 40, "y": 20}}});
    let preview = json!({
        "fromId": orders["id"], "fromField": "customer",
        "toId": customers["id"], "toField": "email",
    });
    for (path, body) in [
        ("/api/map/rename", rename.clone()),
        ("/api/map/layout", layout.clone()),
        ("/api/map/link/preview", preview.clone()),
    ] {
        let (code, out) = call(&fx.app, &viewer, path, body.clone()).await;
        assert!(refused(code, &out), "viewer on {path}: {code} {out}");
        let (code, out) = call(&fx.app, &builder, path, body).await;
        assert_eq!(code, 200, "builder on {path}: {out}");
    }
    // The viewer still reads the map, with the builder's edits in it.
    let map = ok(&fx.app, &viewer, "/api/map", Value::Null).await;
    assert_eq!(map["layout"]["obj:list/x"], json!({"x": 40.0, "y": 20.0}));
    assert!(map["objects"].as_array().unwrap().iter().any(|o| o["name"] == "purchases"));
}

#[tokio::test]
async fn link_preview_matches_the_match_count_the_edges_api_uses() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "previewowner").await;
    let other = signup(&fx.app, "previewother").await;
    let (customers, orders) = two_lists(&fx.app, &owner).await;
    let preview = |field: &str| {
        json!({
            "fromId": orders["id"], "fromField": field,
            "toId": customers["id"], "toField": "email",
        })
    };
    // Orders has four rows: two match a customer email, one is unknown, one is blank.
    let shown = ok(&fx.app, &owner, "/api/map/link/preview", preview("customer")).await;
    assert_eq!(shown, json!({"match": 2, "total": 4, "line": "2 of 4 match"}));
    // The same rule counted from the rows /api/context returns.
    let ctx = ok(&fx.app, &owner, "/api/context", Value::Null).await;
    let rows = ctx["datasets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == orders["id"])
        .unwrap()["rows"]
        .as_array()
        .unwrap()
        .clone();
    let targets: std::collections::HashSet<String> = ctx["datasets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == customers["id"])
        .unwrap()["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["email"].as_str().unwrap().to_owned())
        .collect();
    let hit = rows
        .iter()
        .filter(|r| {
            r["customer"]
                .as_str()
                .is_some_and(|v| !v.trim().is_empty() && targets.contains(v))
        })
        .count();
    assert_eq!(hit, 2);
    // The field the graph actually links saves through the existing edges API.
    ok(&fx.app, &owner, "/api/edges", preview("customer")).await;
    let map = ok(&fx.app, &owner, "/api/map", Value::Null).await;
    let line = map["links"].as_array().unwrap().iter().find(|l| l["kind"] == "list").unwrap();
    assert_eq!((line["field"].as_str(), line["toField"].as_str()), (Some("customer"), Some("email")));
    // Another owner cannot preview against lists they do not own.
    let (code, _) = call(&fx.app, &other, "/api/map/link/preview", preview("customer")).await;
    assert_eq!(code, 404);
    // A field that is not the target's key is refused by the same rule as /api/edges.
    let bad = json!({
        "fromId": orders["id"], "fromField": "customer",
        "toId": customers["id"], "toField": "name",
    });
    let (code, _) = call(&fx.app, &owner, "/api/map/link/preview", bad).await;
    assert_eq!(code, 400);
}

#[tokio::test]
async fn layout_is_saved_per_workspace_and_lists_rename_on_the_map() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "layoutowner").await;
    let other = signup(&fx.app, "layoutother").await;
    let (customers, orders) = two_lists(&fx.app, &owner).await;
    let saved = ok(
        &fx.app,
        &owner,
        "/api/map/layout",
        json!({"positions": {"list/a": {"x": 12.4, "y": -8.6}}}),
    )
    .await;
    assert_eq!(saved, json!({"list/a": {"x": 12.0, "y": -9.0}}));
    let map = ok(&fx.app, &owner, "/api/map", Value::Null).await;
    assert_eq!(map["layout"]["list/a"], json!({"x": 12.0, "y": -9.0}));
    // Positions belong to one workspace only.
    let theirs = ok(&fx.app, &other, "/api/map", Value::Null).await;
    assert_eq!(theirs["layout"], json!({}));
    // A position that is not two numbers is refused.
    let (code, _) = call(
        &fx.app,
        &owner,
        "/api/map/layout",
        json!({"positions": {"list/a": {"x": "left", "y": 1}}}),
    )
    .await;
    assert_eq!(code, 400);

    let orders_id = orders["id"].as_str().unwrap();
    ok(
        &fx.app,
        &owner,
        "/api/map/rename",
        json!({"id": format!("list/{orders_id}"), "name": "purchases"}),
    )
    .await;
    let map = ok(&fx.app, &owner, "/api/map", Value::Null).await;
    assert!(map["objects"].as_array().unwrap().iter().any(|o| o["name"] == "purchases"));
    let ctx = ok(&fx.app, &owner, "/api/context", Value::Null).await;
    let renamed = ctx["datasets"].as_array().unwrap().iter().find(|d| d["id"] == orders["id"]).unwrap();
    assert_eq!(renamed["name"], "purchases");
    // Another list cannot take a name already in use.
    let (code, _) = call(
        &fx.app,
        &owner,
        "/api/map/rename",
        json!({"id": format!("list/{}", customers["id"].as_str().unwrap()), "name": "purchases"}),
    )
    .await;
    assert_eq!(code, 409);
    // App tables and shared objects take their name from the app file.
    let (code, _) = call(
        &fx.app,
        &owner,
        "/api/map/rename",
        json!({"id": "map/customer", "name": "client"}),
    )
    .await;
    assert_eq!(code, 400);
    // Another owner cannot rename this workspace's list.
    let (code, _) = call(
        &fx.app,
        &other,
        "/api/map/rename",
        json!({"id": format!("list/{orders_id}"), "name": "theirs"}),
    )
    .await;
    assert_eq!(code, 404);
}
