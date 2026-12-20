// Boundary tests for workspace sharing: an app published for the workspace
// opens only for signed-in members of that workspace, an owner-only preview
// only for its owners, and nobody outside ever receives the member list.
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
            .join(format!("test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db, path.with_extension("dist")), path }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(self.path.parent().unwrap()).unwrap();
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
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

async fn launch(app: &Router, owner: &str, share_with: Option<&str>) -> Value {
    let mut body = json!({
        "title": "Team console",
        "html": "<!doctype html><html><title>Team console</title><body><script>window.untl.save({})</script></body></html>",
        "selection": [],
        "deadline": crate::model::now() + 600_000,
    });
    if let Some(mode) = share_with {
        body["shareWith"] = json!(mode);
    }
    let (code, out) = call(app, owner, "/api/apps", body).await;
    assert_eq!(code, 200, "{out}");
    out
}

fn leaked(value: &Value) -> bool {
    let text = value.to_string();
    text.contains("@example.test") || value.get("people").is_some() || value.get("viewer").is_some()
}

#[tokio::test]
async fn workspace_share_opens_only_for_members_and_never_lists_people_to_outsiders() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let member = join(&fx.app, &owner, "member", "viewer").await;
    let outsider = signup(&fx.app, "outsider").await;

    // Shared with the workspace: members sign in and open it.
    let app = launch(&fx.app, &owner, Some("workspace")).await;
    let path = format!("/api/share/{}", app["token"].as_str().unwrap());
    assert_eq!(app["shareWith"], "workspace");

    // A visitor without a session is refused and learns nothing about people.
    let (code, out) = call(&fx.app, "", &path, Value::Null).await;
    assert_eq!(code, 401, "{out}");
    assert!(!leaked(&out), "anonymous response leaked people: {out}");
    // A signed-in person from another workspace is refused too.
    let (code, out) = call(&fx.app, &outsider, &path, Value::Null).await;
    assert_eq!(code, 403, "{out}");
    assert!(!leaked(&out), "outsider response leaked people: {out}");
    // Nobody anonymous can save or read status either.
    let (code, out) = call(&fx.app, "", &path, json!({"version":0,"state":{"x":1}})).await;
    assert_eq!(code, 401, "{out}");
    let (code, out) = call(&fx.app, "", &format!("{path}/status"), Value::Null).await;
    assert_eq!(code, 401, "{out}");
    assert!(!leaked(&out), "status leaked people: {out}");

    // The signed-in member opens it and sees who is in the workspace.
    let (code, out) = call(&fx.app, &member, &path, Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["viewer"]["email"], "member@example.test");
    assert_eq!(out["viewer"]["role"], "viewer");
    assert_eq!(out["viewer"]["name"], "member");
    assert_eq!(out["viewer"]["id"].as_str().map(str::len), Some(64));
    assert_eq!(out["shareWith"], "workspace");
    let people = out["people"].as_array().unwrap();
    assert_eq!(people.len(), 2, "{out}");
    let emails: Vec<&str> = people.iter().filter_map(|p| p["email"].as_str()).collect();
    assert!(emails.contains(&"owner@example.test") && emails.contains(&"member@example.test"));
    assert!(out.get("rowsScoped").is_none());
    // The member can save; an outsider cannot.
    let (code, out) = call(&fx.app, &member, &path, json!({"version":0,"state":{"x":1}})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&fx.app, &outsider, &path, json!({"version":1,"state":{"x":2}})).await;
    assert_eq!(code, 403, "{out}");
    // The owner sees their own role in the app.
    let (code, out) = call(&fx.app, &owner, &path, Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["viewer"]["role"], "owner");
    assert_eq!(out["viewer"]["email"], "owner@example.test");

    // Owner-only preview: only workspace owners open it; members are refused.
    let preview = launch(&fx.app, &owner, Some("owner")).await;
    let private = format!("/api/share/{}", preview["token"].as_str().unwrap());
    let (code, out) = call(&fx.app, &member, &private, Value::Null).await;
    assert_eq!(code, 403, "{out}");
    assert!(!leaked(&out), "refused member saw people: {out}");
    let (code, out) = call(&fx.app, "", &private, Value::Null).await;
    assert_eq!(code, 401, "{out}");
    let (code, out) = call(&fx.app, &owner, &private, Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["shareWith"], "owner");
    assert_eq!(out["people"].as_array().unwrap().len(), 1, "{out}");
    assert_eq!(out["people"][0]["email"], "owner@example.test");

    // A public link app keeps working for anonymous visitors and carries no people.
    let public = launch(&fx.app, &owner, None).await;
    let link = format!("/api/share/{}", public["token"].as_str().unwrap());
    let (code, out) = call(&fx.app, "", &link, Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert!(out.get("people").is_none() && out.get("viewer").is_none(), "{out}");

    // An unknown sharing mode is refused at publish.
    let (code, out) = call(
        &fx.app,
        &owner,
        "/api/apps",
        json!({"title":"Bad","html":"<!doctype html><html><body>Bad</body></html>",
            "selection":[],"deadline":crate::model::now() + 600_000,"shareWith":"everyone"}),
    )
    .await;
    assert_eq!(code, 400, "{out}");
}
