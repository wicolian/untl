// Boundary tests for workspace roles: every case goes through the HTTP router
// and the real SQLite file, so the route policy in api::guard is exercised.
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
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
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
    let response = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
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
            json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}).to_string(),
        ))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
    cookie.split(';').next().unwrap().into()
}

async fn id(app: &Router, cookie: &str) -> i64 {
    let (_, out) = call(app, cookie, "/api/workspaces", Value::Null).await;
    out["workspaces"][0]["id"].as_i64().unwrap()
}

async fn workspace(app: &Router, cookie: &str) -> i64 {
    let (code, out) = call(app, cookie, "/api/members", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    out["workspace"]["id"].as_i64().unwrap()
}

/// Owner invites `name` with `role`; `name` signs up and accepts.
async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out) = call(app, owner, "/api/members/invite",
        json!({"email":format!("{name}@example.test"),"role":role})).await;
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

#[tokio::test]
async fn viewer_reads_the_shared_workspace_but_cannot_publish_edit_or_connect() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let viewer = join(&fx.app, &owner, "viewer", "viewer").await;
    assert_eq!(workspace(&fx.app, &viewer).await, id(&fx.app, &owner).await);
    let (code, _) = call(&fx.app, &viewer, "/api/state", Value::Null).await;
    assert_eq!(code, 200);
    for path in ["/api/apps", "/api/builds", "/api/sources", "/api/runs", "/api/connections",
        "/api/edges", "/api/projects"] {
        let (code, out) = call(&fx.app, &viewer, path, json!({})).await;
        assert!(refused(code, &out), "{path}: {code} {out}");
        // The owner reaches the same route (it may reject the empty body, but not the role).
        let (code, out) = call(&fx.app, &owner, path, json!({})).await;
        assert!(!refused(code, &out), "{path}: owner refused");
    }
}

#[tokio::test]
async fn builder_cannot_manage_members_billing_domains_or_shared_object_grants() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;
    let fake = "a".repeat(64);
    for path in [
        "/api/members/invite".to_string(),
        "/api/members/role".into(),
        "/api/members/remove".into(),
        "/api/billing/plan".into(),
        "/api/map/store".into(),
        "/api/map/bindings".into(),
        format!("/api/apps/{fake}/domain"),
        format!("/api/apps/{fake}/delete"),
        "/api/agent".into(),
        "/api/products".into(),
        "/api/retention".into(),
    ] {
        let (code, out) = call(&fx.app, &builder, &path, json!({"user":1})).await;
        assert!(refused(code, &out), "{path}: {code} {out}");
    }
    // Builder areas pass the role check.
    for path in ["/api/apps", "/api/sources", "/api/connections"] {
        let (code, out) = call(&fx.app, &builder, path, json!({})).await;
        assert!(!refused(code, &out), "{path}: builder refused");
    }
    // Owner-only shared-object grants pass for the owner.
    let (code, out) = call(&fx.app, &owner, "/api/map/store", json!({})).await;
    assert!(!refused(code, &out));
}

#[tokio::test]
async fn builder_can_use_plan_mode_and_the_intent_step_but_a_viewer_cannot() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;
    let viewer = join(&fx.app, &owner, "viewer", "viewer").await;
    for path in ["/api/builder/plan", "/api/builder/intent"] {
        // The handler may reject the empty body, but not the role.
        let (code, out) = call(&fx.app, &builder, path, json!({})).await;
        assert!(!refused(code, &out), "{path}: builder refused: {code} {out}");
        let (code, out) = call(&fx.app, &viewer, path, json!({})).await;
        assert!(refused(code, &out), "{path}: viewer allowed: {code} {out}");
    }
}

#[tokio::test]
async fn removed_member_loses_the_shared_workspace_at_once() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let shared = id(&fx.app, &owner).await;
    let member = join(&fx.app, &owner, "member", "builder").await;
    let own = id(&fx.app, &member).await;
    assert_eq!(workspace(&fx.app, &member).await, shared);
    let (code, _) = call(&fx.app, &owner, "/api/members/remove", json!({"user":own})).await;
    assert_eq!(code, 200);
    // Same session, next request: back on their own workspace, not the shared one.
    assert_eq!(workspace(&fx.app, &member).await, own);
    let (code, _) = call(&fx.app, &member, "/api/workspaces/switch", json!({"workspace":shared})).await;
    assert_eq!(code, 404);
}

#[tokio::test]
async fn invite_link_is_single_use_expires_and_only_works_for_the_invited_email() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let (_, out) = call(&fx.app, &owner, "/api/members/invite",
        json!({"email":"invited@example.test","role":"viewer"})).await;
    let link = out["token"].as_str().unwrap().to_owned();
    let accept = format!("/api/invites/{link}/accept");
    // Another signed-in person cannot use it.
    let stranger = signup(&fx.app, "stranger").await;
    let (code, _) = call(&fx.app, &stranger, &accept, json!({})).await;
    assert_eq!(code, 403);
    assert_eq!(workspace(&fx.app, &stranger).await, id(&fx.app, &stranger).await);
    // Signed out, it cannot be used.
    let (code, _) = call(&fx.app, "", &accept, json!({})).await;
    assert_eq!(code, 401);
    let invited = signup(&fx.app, "invited").await;
    let (code, _) = call(&fx.app, &invited, &accept, json!({})).await;
    assert_eq!(code, 200);
    // Used once: closed.
    let (code, _) = call(&fx.app, &invited, &accept, json!({})).await;
    assert_eq!(code, 410);

    // An expired link is closed.
    let (_, out) = call(&fx.app, &owner, "/api/members/invite",
        json!({"email":"late@example.test","role":"builder"})).await;
    let late_link = out["token"].as_str().unwrap().to_owned();
    fx.db.transact(|db, _| {
        db.execute("UPDATE invites SET expires=1 WHERE email='late@example.test'", [])?;
        Ok(())
    }).await.unwrap();
    let late = signup(&fx.app, "late").await;
    let (code, _) = call(&fx.app, &late, &format!("/api/invites/{late_link}/accept"), json!({})).await;
    assert_eq!(code, 410);
    assert_eq!(workspace(&fx.app, &late).await, id(&fx.app, &late).await);
}

#[tokio::test]
async fn a_member_of_one_workspace_never_reaches_another() {
    let fx = Fixture::new();
    let alpha = signup(&fx.app, "alpha").await;
    let beta = signup(&fx.app, "beta").await;
    let beta_id = id(&fx.app, &beta).await;
    let member = join(&fx.app, &alpha, "member", "owner").await;
    let (code, _) = call(&fx.app, &member, "/api/workspaces/switch", json!({"workspace":beta_id})).await;
    assert_eq!(code, 404);
    assert_eq!(workspace(&fx.app, &member).await, id(&fx.app, &alpha).await);
    // Even as an owner of alpha, the member cannot change beta's people.
    let (code, _) = call(&fx.app, &member, "/api/members/remove", json!({"user":beta_id})).await;
    assert_eq!(code, 404);
    let (_, list) = call(&fx.app, &beta, "/api/members", Value::Null).await;
    assert_eq!(list["members"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn the_last_owner_cannot_be_removed_or_demoted() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let founder = id(&fx.app, &owner).await;
    let co = join(&fx.app, &owner, "co", "owner").await;
    for cookie in [&owner, &co] {
        let (code, out) = call(&fx.app, cookie, "/api/members/remove", json!({"user":founder})).await;
        assert_eq!((code, out["code"].as_str()), (409, Some("LAST_OWNER")));
        let (code, _) = call(&fx.app, cookie, "/api/members/role", json!({"user":founder,"role":"viewer"})).await;
        assert_eq!(code, 409);
    }
    let (_, list) = call(&fx.app, &owner, "/api/members", Value::Null).await;
    assert_eq!(list["members"][0]["role"], "owner");
}

#[tokio::test]
async fn closed_signup_opens_only_for_the_holder_of_the_invite_link_and_only_for_that_email() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let (_, out) = call(&fx.app, &owner, "/api/members/invite",
        json!({"email":"invited@example.test","role":"viewer"})).await;
    let link = out["token"].as_str().unwrap().to_owned();
    let wrong = "b".repeat(64);
    fx.db.transact(move |db, time| {
        use crate::members::invited;
        // Knowing the invited email is not enough without the link.
        assert!(!invited(db, None, "invited@example.test", time)?);
        assert!(!invited(db, Some(&wrong), "invited@example.test", time)?);
        // The link does not open sign-up for another email.
        assert!(!invited(db, Some(&link), "squatter@example.test", time)?);
        assert!(invited(db, Some(&link), "invited@example.test", time)?);
        // An expired link opens nothing.
        assert!(!invited(db, Some(&link), "invited@example.test", time + crate::members::INVITE_MS + 1)?);
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
async fn a_member_signs_in_to_the_workspace_they_joined_and_an_owner_to_their_own() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let shared = id(&fx.app, &owner).await;
    let _ = join(&fx.app, &owner, "member", "viewer").await;
    let login = |email: &'static str| {
        let app = fx.app.clone();
        async move {
            let req = Request::post("/api/login")
                .header("host", "test.ts.net")
                .header("origin", "https://test.ts.net")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"email":email,"password":"test-password"}).to_string()))
                .unwrap();
            let response = app.oneshot(req).await.unwrap();
            assert_eq!(response.status().as_u16(), 200);
            let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
            cookie.split(';').next().unwrap().to_owned()
        }
    };
    let member = login("member@example.test").await;
    assert_eq!(workspace(&fx.app, &member).await, shared);
    let (code, out) = call(&fx.app, &member, "/api/apps", json!({})).await;
    assert!(refused(code, &out));
    let owner = login("owner@example.test").await;
    assert_eq!(workspace(&fx.app, &owner).await, shared);
    let (_, list) = call(&fx.app, &owner, "/api/members", Value::Null).await;
    assert_eq!(list["role"], "owner");
}

#[test]
fn a_viewer_cannot_run_the_session_previews_that_make_paid_model_calls() {
    use axum::http::Method;
    use crate::members::{Role, permitted};
    for path in ["/api/assist/preview", "/api/steps/preview"] {
        assert!(!permitted(Role::Viewer, &Method::POST, path), "{path}");
        assert!(permitted(Role::Builder, &Method::POST, path), "{path}");
    }
    // Token routes under the same prefixes stay open to the token holder.
    assert!(permitted(Role::Viewer, &Method::POST, "/api/assist/abc/run"));
}

#[tokio::test]
async fn builder_cannot_create_rotate_repoint_or_revoke_an_app_embed_key() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;
    let app = "a".repeat(64);
    for (path, body) in [
        (format!("/api/apps/{app}/embed-auth/secret"), json!({})),
        (format!("/api/apps/{app}/embed-auth/jwks"), json!({"url": "https://keys.example.test/jwks"})),
        (format!("/api/apps/{app}/embed-auth/revoke"), json!({})),
    ] {
        let (code, out) = call(&fx.app, &builder, &path, body.clone()).await;
        assert!(refused(code, &out), "{path}: {code} {out}");
        let (code, out) = call(&fx.app, &owner, &path, body).await;
        assert!(!refused(code, &out), "{path}: owner refused");
    }
}

#[tokio::test]
async fn builder_cannot_connect_or_disconnect_the_workspace_crm_by_oauth() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;
    for provider in ["hubspot", "salesforce"] {
        for step in ["start", "disconnect"] {
            let path = format!("/api/oauth/{provider}/{step}");
            let (code, out) = call(&fx.app, &builder, &path, json!({})).await;
            assert!(refused(code, &out), "{path}: {code} {out}");
            let (code, out) = call(&fx.app, &owner, &path, json!({})).await;
            assert!(!refused(code, &out), "{path}: owner refused");
        }
    }
    // A builder may still read sheets through Google.
    let (code, out) = call(&fx.app, &builder, "/api/oauth/google/disconnect", json!({})).await;
    assert!(!refused(code, &out), "google: {code} {out}");
}
