//! Boundary tests for app import and the manifest: roles, archive safety, the
//! GitHub host allowlist, proposal matching and the manifest round trip.
use crate::{
    api::router,
    db::Database,
    import::MAX_ZIP_BYTES,
    model::{now, token},
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, header},
};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Write},
    path::PathBuf,
};
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("import-test-{}", token()))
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

async fn call_raw(
    app: &Router,
    cookie: &str,
    path: &str,
    content_type: &str,
    body: Vec<u8>,
) -> (u16, Value) {
    let req = Request::post(path)
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, content_type)
        .header(header::COOKIE, cookie);
    let response = app
        .clone()
        .oneshot(req.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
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

async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out, _) = call(
        app,
        owner,
        "/api/members/invite",
        json!({"email": format!("{name}@example.test"), "role": role}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let link = out["token"].as_str().unwrap().to_owned();
    let member = signup(app, name).await;
    let (code, out, _) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    member
}

fn page(title: &str, body: &str) -> String {
    format!(
        "<!doctype html><html><head><title>{title}</title></head><body>{body}</body></html>"
    )
}

fn manifest(name: &str, body: &str) -> Value {
    json!({
        "version": 1,
        "name": name,
        "html": page(name, body),
        "data": [{"object": "customer", "fields": ["email", "name"], "access": "read"}],
        "actions": [{
            "name": "log_call",
            "label": "Log a call",
            "code": "function (input, db) { return {ok: true}; }"
        }],
        "roles": {"signIn": {"mode": "domain", "domain": "acme.test"}},
        "rowRule": {"mode": "match", "field": "email"},
        "until": {"kind": "date", "at": now() + 600_000}
    })
}

fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut buf);
        for (name, data) in entries {
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }
    buf.into_inner()
}

#[tokio::test]
async fn a_viewer_cannot_import_and_a_builder_can() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let viewer = join(&f.app, &owner, "viewer", "viewer").await;
    let builder = join(&f.app, &owner, "builder", "builder").await;
    let body = json!({"html": page("Imported", "<h1>Hello</h1>")});
    let (code, out, _) = call(&f.app, &viewer, "/api/import", body.clone()).await;
    assert_eq!(code, 403, "{out}");
    assert_eq!(out["code"], "ROLE_FORBIDDEN");
    let (code, out, _) = call(&f.app, &builder, "/api/import", body).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["manifest"]["name"], "Imported");
}

#[tokio::test]
async fn zip_path_traversal_and_oversize_are_refused() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let evil = zip(&[
        ("../escape.txt", b"outside"),
        ("index.html", b"<!doctype html><html><body><h1>x</h1></body></html>"),
    ]);
    let (code, out) = call_raw(&f.app, &owner, "/api/import", "application/zip", evil).await;
    assert_eq!(code, 400, "{out}");
    assert!(
        out["error"].as_str().unwrap_or("").contains("unsafe path"),
        "{out}"
    );
    let absolute = zip(&[
        ("/etc/passwd", b"outside"),
        ("index.html", b"<!doctype html><html><body><h1>x</h1></body></html>"),
    ]);
    let (code, out) = call_raw(&f.app, &owner, "/api/import", "application/zip", absolute).await;
    assert_eq!(code, 400, "{out}");
    let huge = vec![0u8; MAX_ZIP_BYTES + 1];
    let (code, out) = call_raw(&f.app, &owner, "/api/import", "application/zip", huge).await;
    assert_eq!(code, 400, "{out}");
    assert!(
        out["error"].as_str().unwrap_or("").contains("MB"),
        "{out}"
    );
    // Nothing was created by any refused upload.
    let state = ok(&f.app, &owner, "/api/context", Value::Null).await;
    assert_eq!(state["apps"].as_array().unwrap().len(), 0, "{state}");
}

#[tokio::test]
async fn a_built_vite_zip_is_inlined_and_its_storage_calls_are_mapped() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let html = b"<!doctype html><html><head><title>Deal desk</title><link rel=\"stylesheet\" href=\"/assets/app.css\"><script type=\"module\" crossorigin src=\"/assets/app.js\"></script></head><body><div id=\"root\"></div></body></html>";
    let js = b"var x = localStorage.getItem('cart'); localStorage.setItem('cart', x || 'one'); fetch('https://api.example.com/items');";
    let css = b"body { color: #111; }";
    let archive = zip(&[
        ("dist/index.html", html.as_slice()),
        ("dist/assets/app.js", js.as_slice()),
        ("dist/assets/app.css", css.as_slice()),
    ]);
    let (code, out) = call_raw(&f.app, &owner, "/api/import", "application/zip", archive).await;
    assert_eq!(code, 200, "{out}");
    let inlined = out["manifest"]["html"].as_str().unwrap();
    assert!(inlined.contains("window.untl"), "{inlined}");
    assert!(!inlined.contains("localStorage.getItem"), "{inlined}");
    assert!(inlined.contains("body { color: #111; }"), "{inlined}");
    let warnings = out["warnings"].as_array().unwrap();
    assert!(
        warnings
            .iter()
            .any(|w| w["detail"].as_str() == Some("api.example.com")),
        "{out}"
    );
}

#[tokio::test]
async fn github_import_only_reaches_codeload() {
    use crate::import::tarball_url;
    assert_eq!(
        tarball_url("https://github.com/acme/demo").unwrap(),
        "https://codeload.github.com/acme/demo/tar.gz/HEAD"
    );
    assert_eq!(
        tarball_url("https://github.com/acme/demo/tree/main").unwrap(),
        "https://codeload.github.com/acme/demo/tar.gz/main"
    );
    for bad in [
        "http://github.com/acme/demo",
        "https://codeload.github.com/acme/demo/tar.gz/HEAD",
        "https://evil.example/acme/demo",
        "https://github.com/acme/demo/blob/main/x",
        "https://user@github.com/acme/demo",
        "https://github.com:444/acme/demo",
        "https://github.com/acme/demo?x=1",
        "https://github.com/../demo",
        "https://github.com/acme/demo/tree/../main",
    ] {
        assert!(tarball_url(bad).is_err(), "{bad} was accepted");
    }
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, out, _) = call(
        &f.app,
        &owner,
        "/api/import",
        json!({"github": "https://example.com/acme/demo"}),
    )
    .await;
    assert_eq!(code, 400, "{out}");
}

#[tokio::test]
async fn manifest_round_trip_keeps_bindings_actions_roles_and_end() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let input = manifest("Deal room", "<h1>Deal room</h1>");
    let created = ok(
        &f.app,
        &owner,
        "/api/import",
        json!({"manifest": input, "confirm": true}),
    )
    .await;
    let id = created["id"].as_str().unwrap().to_owned();
    let exported = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/manifest"),
        Value::Null,
    )
    .await;
    assert_eq!(exported["version"], 1);
    assert_eq!(exported["name"], "Deal room");
    assert_eq!(exported["data"], input["data"], "{exported}");
    assert_eq!(exported["actions"], input["actions"], "{exported}");
    assert_eq!(exported["roles"], input["roles"], "{exported}");
    assert_eq!(exported["rowRule"], input["rowRule"], "{exported}");
    assert_eq!(exported["until"], input["until"], "{exported}");
    // Import the exported manifest again: the bindings come out the same.
    let again = ok(
        &f.app,
        &owner,
        "/api/import",
        json!({"manifest": exported, "confirm": true}),
    )
    .await;
    let second = again["id"].as_str().unwrap().to_owned();
    let exported2 = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{second}/manifest"),
        Value::Null,
    )
    .await;
    assert_eq!(exported2["data"], exported["data"], "{exported2}");
    assert_eq!(exported2["actions"], exported["actions"], "{exported2}");
    assert_eq!(exported2["roles"], exported["roles"], "{exported2}");
    assert_eq!(exported2["rowRule"], exported["rowRule"], "{exported2}");
    assert_eq!(exported2["until"], exported["until"], "{exported2}");
    // Both apps share the one map object.
    let map = ok(&f.app, &owner, "/api/map", Value::Null).await;
    let customer = map["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["name"] == "customer")
        .unwrap();
    assert_eq!(customer["kind"], "object");
    assert_eq!(customer["usedBy"].as_array().unwrap().len(), 2, "{map}");
}

#[tokio::test]
async fn import_proposes_bindings_warns_on_outside_fetch_and_maps_storage() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    ok(
        &f.app,
        &owner,
        "/api/import",
        json!({"manifest": manifest("Seed", "<h1>Seed</h1>"), "confirm": true}),
    )
    .await;
    let html = page(
        "Deal desk",
        "<script>fetch('https://api.example.com/data'); var x = localStorage.getItem('cart'); localStorage.setItem('cart', x || 'one');</script><p>customer email name</p>",
    );
    let out = ok(&f.app, &owner, "/api/import", json!({"html": html})).await;
    let data = out["manifest"]["data"].as_array().unwrap();
    assert_eq!(data.len(), 1, "{out}");
    assert_eq!(data[0]["object"], "customer");
    assert_eq!(data[0]["fields"], json!(["email", "name"]));
    assert_eq!(data[0]["access"], "read");
    let inlined = out["manifest"]["html"].as_str().unwrap();
    assert!(inlined.contains("window.untl"), "{inlined}");
    assert!(!inlined.contains("localStorage.getItem"), "{inlined}");
    let warnings = out["warnings"].as_array().unwrap();
    assert!(
        warnings
            .iter()
            .any(|w| w["kind"] == "external-fetch" && w["detail"] == "api.example.com"),
        "{out}"
    );
    // Confirming creates a real app that runs in the runtime with a link and end.
    let created = ok(
        &f.app,
        &owner,
        "/api/import",
        json!({"manifest": out["manifest"], "confirm": true}),
    )
    .await;
    assert!(created["id"].is_string(), "{created}");
    assert!(created["token"].is_string(), "{created}");
    assert!(created["deadline"].as_i64().unwrap() > now());
}

#[tokio::test]
async fn manifest_validation_refuses_unknown_keys_and_bad_shapes() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let mut bad = manifest("Deal room", "<h1>x</h1>");
    bad["extra"] = json!(true);
    let (code, out, _) = call(&f.app, &owner, "/api/import", json!({"manifest": bad})).await;
    assert_eq!(code, 400, "{out}");
    let mut bad = manifest("Deal room", "<h1>x</h1>");
    bad["rowRule"] = json!({"mode": "match"});
    let (code, out, _) = call(&f.app, &owner, "/api/import", json!({"manifest": bad})).await;
    assert_eq!(code, 400, "{out}");
    let mut bad = manifest("Deal room", "<h1>x</h1>");
    bad["roles"] = json!({"signIn": {"mode": "domain", "domain": "not a domain"}});
    let (code, out, _) = call(&f.app, &owner, "/api/import", json!({"manifest": bad})).await;
    assert_eq!(code, 400, "{out}");
    let mut bad = manifest("Deal room", "<h1>x</h1>");
    bad["html"] = json!("<h1>not a page</h1>");
    let (code, out, _) = call(&f.app, &owner, "/api/import", json!({"manifest": bad})).await;
    assert_eq!(code, 400, "{out}");
    let mut bad = manifest("Deal room", "<h1>x</h1>");
    bad["actions"] = json!([{"name": "Bad Name", "label": "x"}]);
    let (code, out, _) = call(&f.app, &owner, "/api/import", json!({"manifest": bad})).await;
    assert_eq!(code, 400, "{out}");
}

#[tokio::test]
async fn an_import_that_chose_sign_in_stays_private_and_applies_its_row_rule() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let input = json!({
        "version": 1,
        "name": "Deal room",
        "html": page("Deal room", "<h1>Deal room</h1>"),
        "data": [{"object": "customer", "fields": ["email", "name"], "access": "write"}],
        "actions": [{
            "name": "add_customer",
            "label": "Add customer",
            "code": "function (input, db) { return db.insert('customer', input); }"
        }],
        // Anyone with the email code signs in; each person sees rows matching their email.
        "roles": {"signIn": {"mode": "open"}},
        "rowRule": {"mode": "match", "field": "email"},
        "until": {"kind": "date", "at": now() + 600_000}
    });
    let created = ok(&f.app, &owner, "/api/import", json!({"manifest": input, "confirm": true})).await;
    let id = created["id"].as_str().unwrap().to_owned();
    let token = created["token"].as_str().unwrap().to_owned();
    ok(&f.app, &owner, "/api/map/bindings", json!({"app": id, "table": "customer", "mode": "write"})).await;
    ok(&f.app, &owner, &format!("/api/apps/{id}/fn/add_customer"), json!({"input": {"email": "ana@acme.test", "name": "Ana"}})).await;
    ok(&f.app, &owner, &format!("/api/apps/{id}/fn/add_customer"), json!({"input": {"email": "bob@beta.test", "name": "Bob"}})).await;

    // The anonymous link guest cannot open the app or call its tables and actions.
    for path in [
        format!("/api/share/{token}"),
        format!("/api/share/{token}/status"),
        format!("/api/share/{token}/tables/customer"),
    ] {
        let (code, out, _) = call(&f.app, "", &path, Value::Null).await;
        assert_eq!(code, 410, "{path} returned {code} {out}");
    }
    let (code, out, _) = call(&f.app, "", &format!("/api/share/{token}/fn/add_customer"), json!({"input": {"email": "eve@evil.test", "name": "Eve"}})).await;
    assert_eq!(code, 410, "{out}");

    // The review's row rule is the app's rule, and each person sees only their rows.
    let rule = ok(&f.app, &owner, &format!("/api/apps/{id}/rows"), Value::Null).await;
    assert_eq!(rule["rule"], json!({"kind": "match", "field": "email", "by": "email"}), "{rule}");
    let ana = ok(&f.app, &owner, &format!("/api/apps/{id}/view-as"), json!({"email": "ana@acme.test"})).await;
    let rows = ana["tables"]["customer"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{ana}");
    assert_eq!(rows[0]["email"], "ana@acme.test");
}

/// A hosted import: the app has a runtime deployment, so every share route
/// would otherwise ask the runtime. The refusal must come first.
#[tokio::test]
async fn a_hosted_import_that_chose_sign_in_refuses_every_share_route_before_the_runtime() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    ok(&f.app, &owner, "/api/map/store", json!({"on": true})).await;
    let input = json!({
        "version": 1,
        "name": "Deal room",
        "html": page("Deal room", "<h1>Deal room</h1>"),
        "data": [{"object": "customer", "fields": ["email", "name"], "access": "write"}],
        "actions": [{
            "name": "add_customer",
            "label": "Add customer",
            "code": "function (input, db) { return db.insert('customer', input); }"
        }],
        "roles": {"signIn": {"mode": "open"}},
        "rowRule": {"mode": "match", "field": "email"},
        "until": {"kind": "date", "at": now() + 600_000}
    });
    let created = ok(&f.app, &owner, "/api/import", json!({"manifest": input, "confirm": true})).await;
    let id = created["id"].as_str().unwrap().to_owned();
    let token = created["token"].as_str().unwrap().to_owned();
    // The runtime this deployment names cannot answer: any call to it fails
    // with something other than a closed link.
    rusqlite::Connection::open(&f.path)
        .unwrap()
        .execute(
            "INSERT INTO deployments(id,origin,server) VALUES(?1,'https://untl-none.execute-api.us-east-1.amazonaws.com','')",
            [&id],
        )
        .unwrap();
    for (path, body) in [
        (format!("/api/share/{token}"), Value::Null),
        (format!("/api/share/{token}/status"), Value::Null),
        (format!("/api/share/{token}/tables/customer"), Value::Null),
        (format!("/api/share/{token}/records"), Value::Null),
        (format!("/api/share/{token}"), json!({"state": {}, "version": 0})),
        (format!("/api/share/{token}/action"), json!({"input": {}, "version": 0})),
        (format!("/api/share/{token}/fn/add_customer"), json!({"input": {"email": "eve@evil.test", "name": "Eve"}})),
        (format!("/api/share/{token}/records"), json!({"fields": {"title": "x"}})),
        (format!("/api/share/{token}/records/r1"), json!({"fields": {"title": "x"}})),
    ] {
        let (code, out, _) = call(&f.app, "", &path, body).await;
        assert_eq!(code, 410, "{path} returned {code} {out}");
    }
}

#[tokio::test]
async fn an_imported_apps_own_domain_sign_in_keeps_the_people_chosen_at_import() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let input = json!({
        "version": 1,
        "name": "Partner room",
        "html": page("Partner room", "<h1>Partner room</h1>"),
        "data": [],
        "actions": [],
        "roles": {"signIn": {"mode": "domain", "domain": "acme.test"}},
        "rowRule": {"mode": "all"},
        "until": {"kind": "date", "at": now() + 600_000}
    });
    let created = ok(&f.app, &owner, "/api/import", json!({"manifest": input, "confirm": true})).await;
    let id = created["id"].as_str().unwrap().to_owned();
    let domain = format!("/api/apps/{id}/domain");
    for wider in [
        json!({"mode": "open"}),
        json!({"mode": "domain", "domain": "beta.test"}),
        json!({"mode": "emails", "emails": ["ana@acme.test", "eve@evil.test"]}),
    ] {
        let body = json!({"method": "attach", "hostname": "partners.example.test", "signIn": wider});
        let (code, out, _) = call(&f.app, &owner, &domain, body).await;
        assert_eq!(code, 400, "{wider} returned {code} {out}");
        assert!(out.to_string().contains("acme.test"), "{out}");
    }
    let body = json!({"method": "attach", "hostname": "partners.example.test", "signIn": {"mode": "emails", "emails": ["ana@acme.test"]}});
    let (code, out, _) = call(&f.app, &owner, &domain, body).await;
    assert_eq!(code, 200, "{out}");
}
