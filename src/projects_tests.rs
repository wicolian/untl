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
use std::{path::PathBuf, process::Command};
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("projects-test-{}", token()))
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
    let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (code, out, cookie)
}

async fn call_agent(app: &Router, token: &str, path: &str, body: Value) -> (u16, Value) {
    let mut req = if body.is_null() {
        Request::get(path)
    } else {
        Request::post(path)
    };
    req = req
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
    let response = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (code, out)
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

fn sample_file(title: &str, body: &str) -> String {
    appfile::write(&appfile::Parts {
        title: title.into(),
        html: format!(
            "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>{title}</title>\n</head>\n<body>\n{body}\n</body>\n</html>"
        ),
        server: String::new(),
        steps: json!([]),
        ai_limit: 200,
        theme: Some(appfile::Theme {
            accent: "#1c5a43".into(),
            background: "#f6f5f2".into(),
            surface: "#ffffff".into(),
            text: "#1b1a17".into(),
            radius: 12,
            font: "system".into(),
        }),
        assistant: None,
        embed: None,
        ..Default::default()
    })
}

#[test]
fn app_file_parse_write_is_stable_and_names_bad_keys() {
    let file = sample_file("Relief desk", "<h1>Relief desk</h1>");
    let parts = appfile::parse(&file).unwrap();
    assert_eq!(parts.title, "Relief desk");
    assert_eq!(parts.theme.as_ref().unwrap().accent, "#1c5a43");
    let again = appfile::write(&parts);
    assert_eq!(file, again);
    assert_eq!(appfile::parse(&again).unwrap(), parts);
    let unknown = file.replace("\"aiLimit\": 200,", "\"aiLimit\": 200,\n  \"wat\": 1,");
    let err = appfile::parse(&unknown).unwrap_err();
    assert!(err.message().contains("wat"), "{}", err.message());
    assert!(err.message().contains("Allowed keys"), "{}", err.message());
    let colour = file.replace("#1c5a43", "#12345");
    let err = appfile::parse(&colour).unwrap_err();
    assert!(err.message().contains("theme.accent"), "{}", err.message());
    let mut with_assistant = appfile::parse(&file).unwrap();
    with_assistant.assistant = Some(crate::assist::Assistant {
        name: "Ask".into(),
        instruction: "Never write </script> in an answer.".into(),
        suggestions: vec![],
        actions: false,
    });
    let written = appfile::write(&with_assistant);
    let back = appfile::parse(&written).unwrap();
    assert_eq!(
        back.assistant.as_ref().unwrap().instruction,
        "Never write </script> in an answer."
    );
    assert_eq!(appfile::write(&back), written);
    // A plain HTML file without the block still parses and keeps its HTML.
    let plain = "<!doctype html><html><head><title>Old</title></head><body>Hi</body></html>";
    let parts = appfile::parse(plain).unwrap();
    assert_eq!(parts.title, "Old");
    assert_eq!(parts.html, plain);
    assert_eq!(parts.server, "");
}

#[test]
fn deploy_and_release_use_the_same_workspace_marks() {
    use sha2::{Digest, Sha256};
    let demo = crate::cloud::scope_marks_for("demo:abc").unwrap();
    assert_eq!(
        demo["workspace"],
        format!("{:x}", Sha256::digest(b"demo:abc"))
    );
    assert_eq!(demo["demo"], true);
    let account = crate::cloud::scope_marks_for("account:xyz").unwrap();
    assert_eq!(
        account["workspace"],
        format!("{:x}", Sha256::digest(b"account:xyz"))
    );
    assert_eq!(account["demo"], false);
    assert!(crate::cloud::scope_marks_for("").is_none());
}

#[tokio::test]
async fn projects_are_owner_only_and_agent_push_needs_draft_permission() {
    let f = Fixture::new();
    let a = signup(&f.app, "alice").await;
    let b = signup(&f.app, "bob").await;
    let created = ok(
        &f.app,
        &a,
        "/api/projects",
        json!({"file": sample_file("Desk", "<h1>One</h1>"), "message": "First build", "author": "Nexus"}),
    )
    .await;
    let id = created["project"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["version"]["author"], "Nexus");
    // Another signed-in owner cannot read, change or download the project.
    let (code, _, _) = call(&f.app, &b, &format!("/api/projects/{id}"), Value::Null).await;
    assert_eq!(code, 404);
    let (code, _, _) = call(
        &f.app,
        &b,
        &format!("/api/projects/{id}/versions"),
        json!({"file": sample_file("Desk", "<h1>Hack</h1>"), "message": "mine"}),
    )
    .await;
    assert_eq!(code, 404);
    let (code, _, _) = call(
        &f.app,
        &b,
        &format!("/api/projects/{id}/versions/1"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 404);
    // An agent token without drafting permission cannot pull or push.
    let plain = ok(&f.app, &a, "/api/agent", json!({"drafts": false})).await;
    let (code, _) = call_agent(
        &f.app,
        plain["token"].as_str().unwrap(),
        &format!("/api/agent/projects/{id}"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 403);
    let draft = ok(&f.app, &a, "/api/agent", json!({"drafts": true})).await;
    let agent_token = draft["token"].as_str().unwrap();
    let (code, pulled) = call_agent(
        &f.app,
        agent_token,
        &format!("/api/agent/projects/{id}"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 200, "{pulled}");
    assert!(pulled["file"].as_str().unwrap().contains("<h1>One</h1>"));
    let pushed_file = sample_file("Desk", "<h1>Two</h1>");
    let (code, pushed) = call_agent(
        &f.app,
        agent_token,
        &format!("/api/agent/projects/{id}/push"),
        json!({"file": pushed_file, "message": "Add counter", "name": "Claude"}),
    )
    .await;
    assert_eq!(code, 200, "{pushed}");
    assert_eq!(pushed["version"]["n"], 2);
    assert_eq!(pushed["version"]["author"], "Agent Claude");
    // A push makes a version only. It never changes an app.
    let app = ok(
        &f.app,
        &a,
        "/api/apps",
        json!({
            "title": "Desk",
            "html": "<!doctype html><html><head><title>Desk</title></head><body><h1>One</h1></body></html>",
            "selection": [],
            "deadline": now() + 600_000,
            "server": ""
        }),
    )
    .await;
    let app_token = app["token"].as_str().unwrap().to_string();
    let opened = ok(&f.app, "", &format!("/api/share/{app_token}"), Value::Null).await;
    assert!(!opened["html"].as_str().unwrap().contains("<h1>Two</h1>"));
}

#[tokio::test]
async fn release_keeps_records_and_refuses_a_changed_server_action() {
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let app = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({
            "title": "Relief desk",
            "html": "<!doctype html><html><head><title>Relief desk</title></head><body><h1>Relief desk</h1><script>window.untl.records</script></body></html>",
            "selection": [],
            "deadline": now() + 600_000,
            "server": "",
            "steps": [{
                "name": "triage",
                "label": "Triage",
                "kind": "record",
                "auto": false,
                "instruction": "Pick a category and write a short note.",
                "input": ["title"],
                "output": {"category": ["food", "other"], "note": "text"}
            }]
        }),
    )
    .await;
    let id = app["id"].as_str().unwrap().to_string();
    let guest_token = app["token"].as_str().unwrap().to_string();
    ok(
        &f.app,
        "",
        &format!("/api/share/{guest_token}/records"),
        json!({"fields": {"title": "Water"}}),
    )
    .await;
    let created = ok(
        &f.app,
        &owner,
        "/api/projects",
        json!({"file": sample_file("Relief desk", "<h1>Relief desk v2</h1>")}),
    )
    .await;
    let project = created["project"]["id"].as_str().unwrap().to_string();
    let released = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": 1}),
    )
    .await;
    assert_eq!(released["release"], 1);
    // The same guest link, records and saved answers stay.
    let opened = ok(&f.app, "", &format!("/api/share/{guest_token}"), Value::Null).await;
    assert!(opened["html"].as_str().unwrap().contains("Relief desk v2"));
    assert_eq!(opened["release"], 1);
    let poll = ok(
        &f.app,
        "",
        &format!("/api/share/{guest_token}/records"),
        Value::Null,
    )
    .await;
    assert_eq!(poll["count"], 1);
    assert_eq!(poll["pages"]["0"]["records"][0]["fields"]["title"], "Water");
    let status = ok(&f.app, "", &format!("/api/share/{guest_token}/status"), Value::Null).await;
    assert_eq!(status["release"], 1);
    // Rolling back is releasing an older version again.
    ok(
        &f.app,
        &owner,
        &format!("/api/projects/{project}/restore"),
        json!({"n": 1}),
    )
    .await;
    let rolled = ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": 2}),
    )
    .await;
    assert_eq!(rolled["release"], 2);
    // A changed server action cannot be released in place.
    let with_server = appfile::write(&appfile::Parts {
        title: "Relief desk".into(),
        html: "<!doctype html><html><head><title>Relief desk</title></head><body><h1>v3</h1></body></html>".into(),
        server: "function handle(input, state) { return {state: state, output: {}}; }".into(),
        steps: json!([]),
        ai_limit: 200,
        theme: None,
        assistant: None,
        embed: None,
        ..Default::default()
    });
    let added = ok(
        &f.app,
        &owner,
        &format!("/api/projects/{project}/versions"),
        json!({"file": with_server, "message": "Server action"}),
    )
    .await;
    let n = added["version"]["n"].as_i64().unwrap();
    let (code, out, _) = call(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": n}),
    )
    .await;
    assert_eq!(code, 400, "{out}");
    assert_eq!(out["error"], "Close this app and launch the new version.");
}

#[tokio::test]
async fn guests_never_receive_private_settings_on_launch_or_release() {
    fn file_with(
        title: &str,
        body: &str,
        step: &str,
        assistant: &str,
        embed: &str,
        server: &str,
    ) -> String {
        appfile::write(&appfile::Parts {
            title: title.into(),
            html: format!(
                "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>{title}</title>\n</head>\n<body>\n{body}\n</body>\n</html>"
            ),
            server: server.into(),
            steps: json!([{
                "name": "triage",
                "label": "Triage",
                "kind": "record",
                "auto": false,
                "instruction": step,
                "input": ["title"],
                "output": {"note": "text"}
            }]),
            ai_limit: 200,
            theme: Some(appfile::Theme {
                accent: "#1c5a43".into(),
                background: "#f6f5f2".into(),
                surface: "#ffffff".into(),
                text: "#1b1a17".into(),
                radius: 12,
                font: "system".into(),
            }),
            assistant: Some(crate::assist::Assistant {
                name: "Ask".into(),
                instruction: assistant.into(),
                suggestions: vec![],
                actions: false,
            }),
            embed: Some(vec![embed.into()]),
            ..Default::default()
        })
    }
    let step_secret = "SECRET_STEP_INSTRUCTION";
    let assistant_secret = "SECRET_ASSISTANT_INSTRUCTION";
    let server_secret = "SECRET_SERVER_ACTION";
    let embed_secret = "https://secret-embed.example";
    let with_server = file_with(
        "Desk",
        "<h1>Desk</h1>",
        step_secret,
        assistant_secret,
        embed_secret,
        server_secret,
    );
    let parts = appfile::parse(&with_server).unwrap();
    let guest = appfile::guest_html(&parts);
    for secret in [step_secret, assistant_secret, server_secret, embed_secret] {
        assert!(!guest.contains(secret), "{secret} leaked into guest html");
    }
    assert!(guest.contains("\"accent\": \"#1c5a43\""));
    assert!(!guest.contains("\"steps\""));
    assert!(!guest.contains("\"assistant\""));
    assert!(!guest.contains("\"embed\""));

    let f = Fixture::new();
    let owner = signup(&f.app, "privacy").await;
    // Local launch refuses a server action, so launch without one and check
    // that the other three settings and the theme behave the same way.
    let launch_file = file_with(
        "Desk",
        "<h1>One</h1>",
        step_secret,
        assistant_secret,
        embed_secret,
        "",
    );
    let app = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({
            "title": "Desk",
            "html": "",
            "file": launch_file,
            "selection": [],
            "deadline": now() + 600_000
        }),
    )
    .await;
    let id = app["id"].as_str().unwrap().to_string();
    let token = app["token"].as_str().unwrap().to_string();
    let secrets = |reply: &Value| {
        let text = reply.to_string();
        for secret in [step_secret, assistant_secret, server_secret, embed_secret] {
            assert!(!text.contains(secret), "{secret} leaked into {text}");
        }
    };
    let opened = ok(&f.app, "", &format!("/api/share/{token}"), Value::Null).await;
    secrets(&opened);
    let html = opened["html"].as_str().unwrap();
    assert!(html.contains("\"accent\": \"#1c5a43\""), "{html}");
    assert!(!html.contains("\"steps\""));
    assert!(!html.contains("\"assistant\""));
    assert!(!html.contains("\"embed\""));
    assert!(!html.contains("untl-server"));
    let records = ok(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    secrets(&records);

    let release_file = file_with(
        "Desk",
        "<h1>Two</h1>",
        "SECRET_STEP_TWO",
        "SECRET_ASSISTANT_TWO",
        "https://secret-embed-two.example",
        "",
    );
    let created = ok(
        &f.app,
        &owner,
        "/api/projects",
        json!({"file": release_file, "message": "Second"}),
    )
    .await;
    let project = created["project"]["id"].as_str().unwrap().to_string();
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{id}/release"),
        json!({"project": project, "version": 1}),
    )
    .await;
    let opened = ok(&f.app, "", &format!("/api/share/{token}"), Value::Null).await;
    let text = opened.to_string();
    for secret in [
        "SECRET_STEP_TWO",
        "SECRET_ASSISTANT_TWO",
        "secret-embed-two",
    ] {
        assert!(!text.contains(secret), "{secret} leaked after release");
    }
    let html = opened["html"].as_str().unwrap();
    assert!(html.contains("<h1>Two</h1>"), "{html}");
    assert!(html.contains("\"accent\": \"#1c5a43\""), "{html}");
    let records = ok(&f.app, "", &format!("/api/share/{token}/records"), Value::Null).await;
    assert!(!records.to_string().contains("SECRET_"));
}

#[tokio::test]
async fn projects_keep_owner_separation_and_workspace_caps() {
    let f = Fixture::new();
    let alice = signup(&f.app, "alice").await;
    let bob = signup(&f.app, "bob").await;
    // Owner separation: Bob's project is invisible to Alice.
    let bob_project = ok(
        &f.app,
        &bob,
        "/api/projects",
        json!({"file": sample_file("Bob desk", "<h1>bob</h1>"), "message": "Bob"}),
    )
    .await;
    let bob_id = bob_project["project"]["id"].as_str().unwrap().to_string();
    let alice_list = ok(&f.app, &alice, "/api/projects", Value::Null).await;
    assert_eq!(alice_list["projects"].as_array().unwrap().len(), 0);
    let (code, _, _) = call(&f.app, &alice, &format!("/api/projects/{bob_id}"), Value::Null).await;
    assert_eq!(code, 404);

    // At most 10 projects that never became an app; the oldest is dropped.
    for i in 1..=11 {
        let created = ok(
            &f.app,
            &alice,
            "/api/projects",
            json!({
                "file": sample_file("Desk", &format!("<h1>P{i}</h1>")),
                "message": format!("P{i}"),
            }),
        )
        .await;
        assert_eq!(created["version"]["n"], 1);
    }
    let list = ok(&f.app, &alice, "/api/projects", Value::Null).await;
    let projects = list["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 10);
    assert!(projects.iter().all(|p| p["latest"]["message"] != "P1"));
    assert!(projects.iter().any(|p| p["latest"]["message"] == "P11"));
    let bob_list = ok(&f.app, &bob, "/api/projects", Value::Null).await;
    assert_eq!(bob_list["projects"].as_array().unwrap().len(), 1);

    // Saving the same file as the latest version returns that version and writes nothing.
    let same_file = sample_file("Same", "<h1>Same</h1>");
    let same = ok(
        &f.app,
        &alice,
        "/api/projects",
        json!({"file": same_file, "message": "Same"}),
    )
    .await;
    let same_id = same["project"]["id"].as_str().unwrap().to_string();
    let again = ok(
        &f.app,
        &alice,
        &format!("/api/projects/{same_id}/versions"),
        json!({"file": same_file, "message": "Again"}),
    )
    .await;
    assert_eq!(again["version"]["n"], 1);
    assert_eq!(again["version"]["message"], "Same");
    let shown = ok(&f.app, &alice, &format!("/api/projects/{same_id}"), Value::Null).await;
    assert_eq!(shown["versions"].as_array().unwrap().len(), 1);

    // 3 MB per owner: the oldest unreleased versions go first, but a released
    // version and the latest version of a project linked to an app stay.
    let app = ok(
        &f.app,
        &alice,
        "/api/apps",
        json!({
            "title": "Caps",
            "html": "<!doctype html><html><head><title>Caps</title></head><body><h1>Caps</h1></body></html>",
            "selection": [],
            "deadline": now() + 600_000,
            "server": ""
        }),
    )
    .await;
    let app_id = app["id"].as_str().unwrap().to_string();
    let app_project = ok(
        &f.app,
        &alice,
        "/api/projects",
        json!({"file": sample_file("App", "<h1>App v1</h1>"), "message": "App v1"}),
    )
    .await;
    let app_project_id = app_project["project"]["id"].as_str().unwrap().to_string();
    ok(
        &f.app,
        &alice,
        &format!("/api/apps/{app_id}/release"),
        json!({"project": app_project_id, "version": 1}),
    )
    .await;
    ok(
        &f.app,
        &alice,
        &format!("/api/projects/{app_project_id}/versions"),
        json!({"file": sample_file("App", "<h1>App v2</h1>"), "message": "App v2"}),
    )
    .await;
    let big = |i: usize| sample_file("Big", &format!("<p>{}{i}</p>", "a".repeat(325_000)));
    let x = ok(
        &f.app,
        &alice,
        "/api/projects",
        json!({"file": sample_file("X", "<h1>X</h1>"), "message": "X"}),
    )
    .await;
    let x_id = x["project"]["id"].as_str().unwrap().to_string();
    for i in 1..=5 {
        ok(
            &f.app,
            &alice,
            &format!("/api/projects/{x_id}/versions"),
            json!({"file": big(i), "message": format!("X big {i}")}),
        )
        .await;
    }
    let y = ok(
        &f.app,
        &alice,
        "/api/projects",
        json!({"file": sample_file("Y", "<h1>Y</h1>"), "message": "Y"}),
    )
    .await;
    let y_id = y["project"]["id"].as_str().unwrap().to_string();
    for i in 1..=6 {
        ok(
            &f.app,
            &alice,
            &format!("/api/projects/{y_id}/versions"),
            json!({"file": big(100 + i), "message": format!("Y big {i}")}),
        )
        .await;
    }
    let app_versions = ok(
        &f.app,
        &alice,
        &format!("/api/projects/{app_project_id}"),
        Value::Null,
    )
    .await;
    let vers = app_versions["versions"].as_array().unwrap();
    assert_eq!(vers.len(), 2);
    assert_eq!(vers[0]["released"], true);
    assert_eq!(vers[0]["live"], true);
    assert_eq!(vers[1]["live"], false);
    let x_versions = ok(&f.app, &alice, &format!("/api/projects/{x_id}"), Value::Null).await;
    let xv = x_versions["versions"].as_array().unwrap();
    assert_eq!(xv.first().unwrap()["n"], 4, "{xv:?}");
    assert_eq!(xv.len(), 3);
    let y_versions = ok(&f.app, &alice, &format!("/api/projects/{y_id}"), Value::Null).await;
    assert_eq!(y_versions["versions"].as_array().unwrap().len(), 7);
    let list = ok(&f.app, &alice, "/api/projects", Value::Null).await;
    let total: i64 = list["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["bytes"].as_i64().unwrap())
        .sum();
    assert!(total <= 3_000_000, "owner bytes {total}");
    // Deleting the app and its archive deletes its project too.
    let closed = ok(
        &f.app,
        &alice,
        &format!("/api/apps/{app_id}/close"),
        json!({}),
    )
    .await;
    let version = closed["version"].as_i64().unwrap_or(0);
    ok(
        &f.app,
        &alice,
        &format!("/api/apps/{app_id}/delete"),
        json!({"version": version, "confirm": "DELETE"}),
    )
    .await;
    let (code, _, _) = call(
        &f.app,
        &alice,
        &format!("/api/projects/{app_project_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(code, 404);
    let bob_list = ok(&f.app, &bob, "/api/projects", Value::Null).await;
    assert_eq!(bob_list["projects"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn launch_links_a_project_and_old_apps_get_one_built_from_stored_settings() {
    let f = Fixture::new();
    let owner = signup(&f.app, "history").await;
    let v1 = sample_file("History desk", "<h1>History v1</h1>");
    let created = ok(
        &f.app,
        &owner,
        "/api/projects",
        json!({"file": v1, "message": "First"}),
    )
    .await;
    let project = created["project"]["id"].as_str().unwrap().to_string();
    let app = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({
            "title": "History desk",
            "html": "",
            "file": v1,
            "project": project,
            "selection": [],
            "deadline": now() + 600_000
        }),
    )
    .await;
    let app_id = app["id"].as_str().unwrap().to_string();
    let token = app["token"].as_str().unwrap().to_string();
    assert_eq!(app["project"], project);
    let shown = ok(&f.app, &owner, &format!("/api/projects/{project}"), Value::Null).await;
    assert_eq!(shown["project"]["app"], app_id);
    let vers = shown["versions"].as_array().unwrap();
    assert_eq!(vers.len(), 1);
    assert_eq!(vers[0]["released"], true);
    assert_eq!(vers[0]["live"], true);
    // The code view opens the live version, then the next released one.
    let built = ok(&f.app, &owner, &format!("/api/apps/{app_id}/project"), json!({})).await;
    assert_eq!(built["project"]["id"], project);
    assert!(built["file"].as_str().unwrap().contains("<h1>History v1</h1>"));
    let v2 = sample_file("History desk", "<h1>History v2</h1>");
    ok(
        &f.app,
        &owner,
        &format!("/api/projects/{project}/versions"),
        json!({"file": v2, "message": "Second"}),
    )
    .await;
    ok(
        &f.app,
        &owner,
        &format!("/api/apps/{app_id}/release"),
        json!({"project": project, "version": 2}),
    )
    .await;
    let built = ok(&f.app, &owner, &format!("/api/apps/{app_id}/project"), json!({})).await;
    assert_eq!(built["project"]["id"], project);
    assert!(built["file"].as_str().unwrap().contains("<h1>History v2</h1>"));
    let guest = ok(&f.app, "", &format!("/api/share/{token}"), Value::Null).await;
    assert!(guest["html"].as_str().unwrap().contains("<h1>History v2</h1>"));

    // An app launched before projects existed gets one built from what is stored.
    let old = ok(
        &f.app,
        &owner,
        "/api/apps",
        json!({
            "title": "Old desk",
            "html": "<!doctype html><html><head><title>Old desk</title></head><body><h1>Old</h1></body></html>",
            "selection": [],
            "deadline": now() + 600_000,
            "steps": [{
                "name": "triage",
                "label": "Triage",
                "kind": "record",
                "auto": false,
                "instruction": "Read the note.",
                "input": ["title"],
                "output": {"note": "text"}
            }],
            "assistant": {"name": "Ask", "instruction": "Be brief.", "suggestions": [], "actions": false},
            "embed": {"origins": ["https://example.com"]}
        }),
    )
    .await;
    let old_id = old["id"].as_str().unwrap().to_string();
    let first = ok(&f.app, &owner, &format!("/api/apps/{old_id}/project"), json!({})).await;
    let built_id = first["project"]["id"].as_str().unwrap().to_string();
    let file = first["file"].as_str().unwrap();
    assert!(file.contains("<h1>Old</h1>"), "{file}");
    assert!(file.contains("Read the note."), "{file}");
    assert!(file.contains("Be brief."), "{file}");
    assert!(file.contains("https://example.com"), "{file}");
    let parts = appfile::parse(file).unwrap();
    assert_eq!(parts.title, "Old desk");
    assert_eq!(parts.ai_limit, 200);
    let second = ok(&f.app, &owner, &format!("/api/apps/{old_id}/project"), json!({})).await;
    assert_eq!(second["project"]["id"], built_id);
    assert_eq!(second["versions"].as_array().unwrap().len(), 1);
    // Another owner cannot open the project route for this app.
    let other = signup(&f.app, "other").await;
    let (code, _, _) = call(&f.app, &other, &format!("/api/apps/{old_id}/project"), json!({})).await;
    assert_eq!(code, 404);
}

#[tokio::test]
async fn git_bundle_clones_with_one_commit_per_version() {
    let f = Fixture::new();
    let owner = signup(&f.app, "bundle").await;
    let created = ok(
        &f.app,
        &owner,
        "/api/projects",
        json!({"file": sample_file("Relief desk", "<h1>One</h1>"), "message": "First build"}),
    )
    .await;
    let id = created["project"]["id"].as_str().unwrap().to_string();
    ok(
        &f.app,
        &owner,
        &format!("/api/projects/{id}/versions"),
        json!({"file": sample_file("Relief desk", "<h1>Two</h1>"), "message": "Add second line"}),
    )
    .await;
    let response = f
        .app
        .clone()
        .oneshot(
            Request::get(format!("/api/projects/{id}/repo.bundle"))
                .header("host", "test.ts.net")
                .header("origin", "https://test.ts.net")
                .header(header::COOKIE, &owner)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert!(bytes.starts_with(b"# v2 git bundle\n"));
    let dir = f.path.parent().unwrap().join("clone");
    let bundle = f.path.parent().unwrap().join("relief.bundle");
    std::fs::write(&bundle, &bytes).unwrap();
    let out = Command::new("git")
        .arg("clone")
        .arg(&bundle)
        .arg(&dir)
        .output();
    let Ok(out) = out else { return };
    assert!(
        out.status.success(),
        "git clone failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let log = Command::new("git")
        .args(["-C", dir.to_str().unwrap(), "log", "--format=%s", "--reverse"])
        .output()
        .unwrap();
    assert!(log.status.success(), "git log failed: {}", String::from_utf8_lossy(&log.stderr));
    let subjects = String::from_utf8_lossy(&log.stdout);
    let lines: Vec<&str> = subjects.trim().lines().collect();
    assert_eq!(lines, vec!["First build", "Add second line"]);
    let show = Command::new("git")
        .args(["-C", dir.to_str().unwrap(), "show", "HEAD:app.untl.html"])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&show.stdout).contains("<h1>Two</h1>"));
}

#[test]
fn an_older_steps_tag_moves_into_the_settings_and_never_reaches_guests() {
    let old = "<!doctype html><html><head><title>Desk</title></head><body><h1>Desk</h1><script type=\"application/json\" id=\"untl-steps\">[{\"name\":\"triage\",\"label\":\"Triage\",\"kind\":\"record\",\"auto\":false,\"instruction\":\"SECRET_OLD_STEP\",\"input\":[\"title\"],\"output\":{\"note\":\"text\"}}]</script></body></html>";
    let parts = appfile::parse(old).unwrap();
    assert_eq!(parts.steps[0]["instruction"], "SECRET_OLD_STEP");
    assert!(!appfile::guest_html(&parts).contains("SECRET_OLD_STEP"));
    assert!(!appfile::strip_blocks(old).contains("SECRET_OLD_STEP"));
    let file = appfile::write(&parts);
    assert_eq!(file.matches("SECRET_OLD_STEP").count(), 1);
}

#[test]
fn a_page_comes_back_byte_for_byte_from_its_file() {
    // Component views and stock counts are recognised by their exact text.
    for html in [
        "<!doctype html><html><body><script type=\"application/json\" id=\"untl-ui-v1\">{}</script></body></html>",
        "<!doctype html><html><head><title>a</title></head><body>a</body></html>",
        "<!doctype html>\n<html>\n<head>\n<title>a</title>\n</head><body>a</body></html>\n",
        "<html><body>a</body></html>",
        "<h1>a</h1>",
    ] {
        let mut parts = appfile::parse(html).unwrap();
        parts.server = "function handle(){}".into();
        let file = appfile::write(&parts);
        let back = appfile::parse(&file).unwrap();
        assert_eq!(back.html, html);
        assert_eq!(appfile::guest_html(&back), html);
        assert_eq!(appfile::write(&back), file);
    }
}

#[tokio::test]
async fn the_business_map_is_owner_only_and_shows_only_the_callers_apps() {
    let f = Fixture::new();
    let (code, out, _) = call(&f.app, "", "/api/map", Value::Null).await;
    assert_eq!(code, 401, "{out}");
    assert!(out.get("apps").is_none());
    let mine = signup(&f.app, "mapowner").await;
    let other = signup(&f.app, "mapother").await;
    let with_tables = |title: &str, table: &str| {
        let mut parts = appfile::parse(&sample_file(title, "<h1>x</h1>")).unwrap();
        parts.tables = json!({table: {"columns": {"name": {"type": "text", "required": true}}}});
        appfile::write(&parts)
    };
    ok(&f.app, &mine, "/api/projects", json!({"title": "Hiring", "file": with_tables("Hiring", "candidates")})).await;
    ok(&f.app, &other, "/api/projects", json!({"title": "Payroll", "file": with_tables("Payroll", "salaries")})).await;
    let map = ok(&f.app, &mine, "/api/map", Value::Null).await;
    let names: Vec<&str> = map["objects"].as_array().unwrap().iter().filter_map(|o| o["name"].as_str()).collect();
    assert_eq!(names, vec!["candidates"]);
    assert_eq!(map["apps"].as_array().unwrap().len(), 1);
    assert_eq!(map["apps"][0]["title"], "Hiring");
    let theirs = ok(&f.app, &other, "/api/map", Value::Null).await;
    assert!(!theirs.to_string().contains("candidates"));
}

#[tokio::test]
async fn a_map_link_carries_its_edge_id_and_only_its_owner_can_remove_it() {
    let f = Fixture::new();
    let mine = signup(&f.app, "maplinker").await;
    let other = signup(&f.app, "mapstranger").await;
    let list = |name: &str, key: &str, fields: Value, rows: Value| {
        json!({"name": name, "description": "", "provider": "csv", "origin": "", "key": key, "fields": fields, "rows": rows})
    };
    let customers = ok(&f.app, &mine, "/api/datasets",
        list("customers", "id", json!(["id", "name"]), json!([{"id": "c1", "name": "Ada"}]))).await;
    let orders = ok(&f.app, &mine, "/api/datasets",
        list("orders", "order", json!(["order", "customer"]), json!([{"order": "o1", "customer": "c1"}]))).await;
    ok(&f.app, &mine, "/api/edges", json!({
        "fromId": orders["id"], "fromField": "customer", "toId": customers["id"], "toField": "id", "label": "placed by",
    })).await;

    // The map line names the edge, so the map can remove it through the edges API.
    let map = ok(&f.app, &mine, "/api/map", Value::Null).await;
    let line = map["links"].as_array().unwrap().iter().find(|l| l["kind"] == "list").unwrap();
    assert_eq!((line["field"].as_str(), line["toField"].as_str()), (Some("customer"), Some("id")));
    let id = line["id"].as_str().expect("a map link has its edge id").to_owned();
    let remove = format!("/api/edges/{id}/remove");

    // Another owner cannot remove it, and it stays on the owner's map.
    let (code, out, _) = call(&f.app, &other, &remove, json!({})).await;
    assert_eq!(code, 404, "{out}");
    let (code, _, _) = call(&f.app, "", &remove, json!({})).await;
    assert_eq!(code, 401);
    let map = ok(&f.app, &mine, "/api/map", Value::Null).await;
    assert!(map["links"].as_array().unwrap().iter().any(|l| l["id"] == id.as_str()));

    ok(&f.app, &mine, &remove, json!({})).await;
    let map = ok(&f.app, &mine, "/api/map", Value::Null).await;
    assert!(!map["links"].as_array().unwrap().iter().any(|l| l["kind"] == "list"));
}

#[tokio::test]
async fn a_demo_guest_opens_on_the_sample_company_and_a_real_account_stays_empty() {
    let f = Fixture::new();
    let response = f
        .app
        .clone()
        .oneshot(
            Request::post("/api/signup")
                .header("host", "demo.untl.fyi")
                .header("origin", "https://demo.untl.fyi")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"name": "Guest", "email": "a1b2c3@demo.invalid", "password": "test-password"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let guest: String = response.headers()[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().into();
    let map = ok(&f.app, &guest, "/api/map", Value::Null).await;
    assert_eq!(map["sample"], true);
    let titles: Vec<&str> = map["apps"].as_array().unwrap().iter().filter_map(|a| a["title"].as_str()).collect();
    assert_eq!(titles, vec!["Support desk", "Refunds"]);
    let shared: Vec<&str> = map["shared"].as_array().unwrap().iter().filter_map(|s| s["name"].as_str()).collect();
    assert_eq!(shared, vec!["customer", "order"]);
    assert!(map["links"].as_array().unwrap().iter().any(|l| l["from"].as_str().unwrap().ends_with("/tickets") && l["field"] == "order"));
    // The support desk writes back to Jira, and that write waits for the owner.
    let desk = &map["apps"][0];
    assert_eq!(desk["actions"][0]["tool"], "jira.create");
    assert_eq!(desk["actions"][0]["confirm"], true);
    let jira = map["sources"].as_array().unwrap().iter().find(|s| s["kind"] == "jira").unwrap();
    assert_eq!(jira["usedBy"], json!([desk["id"]]));
    let list = map["objects"].as_array().unwrap().iter().find(|o| o["kind"] == "list").unwrap();
    assert_eq!((list["name"].as_str(), list["records"].as_i64()), (Some("Customers"), Some(6)));
    // A second sample list, Orders, is there to link on the map. It is not
    // linked yet, and its customer field can point at the Customers key.
    let orders = map["objects"].as_array().unwrap().iter().find(|o| o["kind"] == "list" && o["name"] == "Orders").unwrap();
    assert_eq!(orders["records"].as_i64(), Some(6));
    assert!(!map["links"].as_array().unwrap().iter().any(|l| l["kind"] == "list"));
    let lists = ok(&f.app, &guest, "/api/context", Value::Null).await;
    let named = |n: &str| lists["datasets"].as_array().unwrap().iter().find(|d| d["name"] == n).unwrap().clone();
    let (customers, orders) = (named("Customers"), named("Orders"));
    assert_eq!(customers["origin"], "Sample company");
    assert_eq!(orders["origin"], "Sample company");
    let emails: Vec<&Value> = customers["rows"].as_array().unwrap().iter().map(|r| &r["email"]).collect();
    assert!(orders["rows"].as_array().unwrap().iter().all(|r| emails.contains(&&r["customer"])));
    let link = ok(
        &f.app,
        &guest,
        "/api/edges",
        json!({"fromId": orders["id"], "fromField": "customer", "toId": customers["id"], "toField": "email", "label": "placed by"}),
    )
    .await;
    assert!(link["id"].is_string());

    // Shared objects are on for the demo workspace only. Both sample apps'
    // customers tables use one customer map object, seeded once with the six
    // sample customers.
    assert_eq!(map["store"]["on"], true);
    let object = map["objects"].as_array().unwrap().iter().find(|o| o["kind"] == "object").unwrap();
    assert_eq!((object["name"].as_str(), object["records"].as_i64()), (Some("customer"), Some(6)));
    for app in map["apps"].as_array().unwrap() {
        let uses = app["uses"].as_array().unwrap();
        assert!(uses.iter().any(|u| u["object"] == "map/customer" && u["table"] == "customers"), "{app}");
    }

    // The owner's grants are recorded for the drafts, so a hosted publish sends
    // write for the customers table of each, not the "none" a new app starts at.
    let conn = rusqlite::Connection::open(&f.path).unwrap();
    let owner: i64 = conn
        .query_row("SELECT id FROM owners WHERE email='a1b2c3@demo.invalid'", [], |r| r.get(0))
        .unwrap();
    let drafts: Vec<(String, String)> = {
        let mut q = conn
            .prepare(
                "SELECT p.id, v.file FROM projects p JOIN project_versions v ON v.project=p.id
                 WHERE p.owner=?1 ORDER BY p.created, p.id",
            )
            .unwrap();
        q.query_map([owner], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(drafts.len(), 2);
    for (project, file) in &drafts {
        let tables = appfile::parse(file).unwrap().tables;
        let plan = crate::store::hosted_plan(&conn, owner, None, Some(project), &tables).unwrap().unwrap();
        assert_eq!(plan["on"], true);
        assert_eq!(plan["tables"]["customers"]["object"], "customer");
        assert_eq!(plan["tables"]["customers"]["mode"], "write", "{plan}");
    }

    // Publish both drafts: both apps read the same customer records, a customer
    // saved in Support desk shows in Refunds, and loading Refunds' sample rows
    // reuses the shared customers instead of adding them again.
    let mut ids = Vec::new();
    for (project, file) in &drafts {
        let launched = ok(
            &f.app,
            &guest,
            "/api/apps",
            json!({"title": "App", "html": file, "file": file, "selection": [], "deadline": now() + 600_000, "project": project}),
        )
        .await;
        ids.push(launched["id"].as_str().unwrap().to_owned());
    }
    let (desk, refunds) = (&ids[0], &ids[1]);
    let rows = |v: &Value| {
        let mut out: Vec<(String, String)> = v["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["id"].as_str().unwrap().to_owned(), r["email"].as_str().unwrap().to_owned()))
            .collect();
        out.sort();
        out
    };
    let in_desk = ok(&f.app, &guest, &format!("/api/apps/{desk}/tables/customers"), Value::Null).await;
    let in_refunds = ok(&f.app, &guest, &format!("/api/apps/{refunds}/tables/customers"), Value::Null).await;
    assert_eq!(rows(&in_desk).len(), 6);
    assert_eq!(rows(&in_desk), rows(&in_refunds));
    ok(
        &f.app,
        &guest,
        &format!("/api/apps/{desk}/fn/add_customer"),
        json!({"input": {"name": "Ada Park", "email": "ada@example.com"}}),
    )
    .await;
    ok(&f.app, &guest, &format!("/api/apps/{refunds}/fn/load_sample"), json!({"input": {}})).await;
    let after = ok(&f.app, &guest, &format!("/api/apps/{refunds}/tables/customers"), Value::Null).await;
    let emails: Vec<String> = rows(&after).into_iter().map(|(_, e)| e).collect();
    assert_eq!(emails.len(), 7, "{after}");
    assert!(emails.contains(&"ada@example.com".to_owned()));
    let map = ok(&f.app, &guest, "/api/map", Value::Null).await;
    let object = map["objects"].as_array().unwrap().iter().find(|o| o["kind"] == "object").unwrap();
    assert_eq!(object["records"].as_i64(), Some(7));
    let used: Vec<(&str, &str, bool)> = object["usedBy"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| (u["appId"].as_str().unwrap(), u["mode"].as_str().unwrap(), u["granted"] == true))
        .collect();
    assert_eq!(used, vec![(desk.as_str(), "write", true), (refunds.as_str(), "write", true)]);

    // A real account signed up on its own host gets nothing.
    let real = signup(&f.app, "realowner").await;
    let empty = ok(&f.app, &real, "/api/map", Value::Null).await;
    assert_eq!(empty["sample"], false);
    assert!(empty["apps"].as_array().unwrap().is_empty());
    assert!(empty["objects"].as_array().unwrap().is_empty());
    let none = ok(&f.app, &real, "/api/context", Value::Null).await;
    assert!(none["datasets"].as_array().unwrap().is_empty());
    assert_eq!(empty["store"]["on"], false);
}

#[tokio::test]
async fn released_versions_are_thinned_before_the_project_cap_refuses_a_build() {
    let f = Fixture::new();
    let alice = signup(&f.app, "alice").await;
    let created = ok(
        &f.app,
        &alice,
        "/api/projects",
        json!({"file": sample_file("Cap", "<h1>Cap</h1>"), "message": "Cap"}),
    )
    .await;
    let id = created["project"]["id"].as_str().unwrap().to_string();
    let db = Database::open(f.path.clone()).unwrap();
    let source = json!({
        "files": {"src/App.tsx": "export default function App() { return null; }"},
        "page": "", "prompt": "", "summary": "", "answer": "", "plan": [], "needs": [], "cannot": []
    })
    .to_string();
    let (pid, src) = (id.clone(), source.clone());
    // Ten versions of a ~240 KB built page with sources, all released like a
    // project previewed in Studio. Together they exceed the 2 MB project cap
    // unless old released pages are thinned to their sources.
    db.transact(move |conn, now| {
        for i in 2..=10 {
            let file = sample_file("Cap", &format!("<p>{}{i}</p>", "a".repeat(240_000)));
            crate::projects::insert_built(conn, &pid, &file, Some(&src), "Build", "Nexus", now + i)?;
            conn.execute(
                "UPDATE project_versions SET released=1 WHERE project=?1 AND n=?2",
                rusqlite::params![pid, i],
            )?;
        }
        Ok(())
    })
    .await
    .expect("old released versions must be thinned instead of refusing the build");
    let shown = ok(&f.app, &alice, &format!("/api/projects/{id}"), Value::Null).await;
    let versions = shown["versions"].as_array().unwrap();
    assert_eq!(versions.len(), 10);
    let pid2 = id.clone();
    let db2 = Database::open(f.path.clone()).unwrap();
    let (built, total, released_thinned): (i64, i64, i64) = db2
        .transact(move |conn, _| {
            let built = conn.query_row(
                "SELECT COUNT(*) FROM project_versions WHERE project=?1 AND file<>''",
                [&pid2],
                |r| r.get(0),
            )?;
            let total = conn.query_row(
                "SELECT COALESCE(SUM(size),0) FROM project_versions WHERE project=?1",
                [&pid2],
                |r| r.get(0),
            )?;
            let released_thinned = conn.query_row(
                "SELECT COUNT(*) FROM project_versions WHERE project=?1 AND released=1 AND file=''",
                [&pid2],
                |r| r.get(0),
            )?;
            Ok((built, total, released_thinned))
        })
        .await
        .unwrap();
    assert!(built <= 4, "built pages kept: {built}");
    assert!(released_thinned > 0, "released versions were never thinned");
    assert!(total <= crate::projects::MAX_PROJECT_BYTES, "project bytes {total}");
}

#[tokio::test]
async fn a_plan_draft_keeps_its_plan_and_attached_sources_across_reopen() {
    let f = Fixture::new();
    let alice = signup(&f.app, "alice").await;
    let bob = signup(&f.app, "bob").await;
    let plan = json!({
        "purpose": "Customer 360 for support",
        "who": "Customer success team",
        "starter": null,
        "screens": [{"name": "Customers", "shows": "Accounts and their issues", "reads": []}],
        "tables": [],
        "actions": [],
        "rowRule": "One row per customer.",
        "end": {"kind": "stage", "value": "Renewed"}
    });
    let selection = json!([{"id": "ds1", "fields": ["name", "plan"]}]);
    let created = ok(
        &f.app,
        &alice,
        "/api/projects/draft",
        json!({"plan": plan, "selection": selection}),
    )
    .await;
    let id = created["project"]["id"].as_str().unwrap_or_else(|| panic!("{created}")).to_string();
    assert_eq!(created["project"]["title"], "Customer 360 for support");
    assert_eq!(created["project"]["plan"]["purpose"], "Customer 360 for support");

    // Reopening returns the plan and the attached sources, with no version yet.
    let shown = ok(&f.app, &alice, &format!("/api/projects/{id}"), Value::Null).await;
    assert_eq!(shown["versions"].as_array().unwrap().len(), 0);
    assert_eq!(shown["plan"]["purpose"], "Customer 360 for support");
    assert_eq!(shown["selection"][0]["id"], "ds1");
    assert_eq!(shown["selection"][0]["fields"][1], "plan");
    let list = ok(&f.app, &alice, "/api/projects", Value::Null).await;
    assert_eq!(list["projects"][0]["hasPlan"], true);

    // Saving an edited plan and a changed attachment updates the same draft.
    let mut next = plan.clone();
    next["purpose"] = json!("Customer 360 for success");
    let saved = ok(
        &f.app,
        &alice,
        &format!("/api/projects/{id}/draft"),
        json!({"plan": next, "selection": [{"id": "ds2", "fields": ["email"]}]}),
    )
    .await;
    assert_eq!(saved["project"]["plan"]["purpose"], "Customer 360 for success");
    let shown = ok(&f.app, &alice, &format!("/api/projects/{id}"), Value::Null).await;
    assert_eq!(shown["selection"][0]["id"], "ds2");

    // Another owner cannot read or change the draft, and bad shapes are refused.
    let (code, _, _) = call(&f.app, &bob, &format!("/api/projects/{id}"), Value::Null).await;
    assert_eq!(code, 404);
    let (code, _, _) = call(
        &f.app,
        &bob,
        &format!("/api/projects/{id}/draft"),
        json!({"plan": next}),
    )
    .await;
    assert_eq!(code, 404);
    let (code, _, _) = call(
        &f.app,
        &alice,
        &format!("/api/projects/{id}/draft"),
        json!({"selection": "not a list"}),
    )
    .await;
    assert_eq!(code, 400);
    let (code, _, _) = call(&f.app, &alice, "/api/projects/draft", json!({"plan": 7})).await;
    assert_eq!(code, 400);
}
