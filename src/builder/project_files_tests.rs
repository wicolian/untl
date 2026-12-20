//! Boundary tests for the project files routes: the sandbox path rules hold
//! before any build, a viewer reads but never writes files, and another
//! workspace cannot read a project's files. Every case goes through the
//! router, so the role policy in api::guard is exercised too.
use super::*;
use crate::model::token;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use std::path::PathBuf;
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("project-files-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: crate::api::router(db.clone(), path.with_extension("dist")), db, path }
    }
    async fn send(&self, cookie: &str, path: &str, body: Option<(&str, Vec<u8>)>) -> (u16, Value, Vec<u8>) {
        let request = match &body {
            None => Request::get(path),
            Some((kind, _)) => Request::post(path).header(header::CONTENT_TYPE, *kind),
        }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::COOKIE, cookie)
        .body(Body::from(body.map(|(_, b)| b).unwrap_or_default()))
        .unwrap();
        let reply = self.app.clone().oneshot(request).await.unwrap();
        let code = reply.status().as_u16();
        let set = reply.headers().get(header::SET_COOKIE).cloned();
        let bytes = to_bytes(reply.into_body(), usize::MAX).await.unwrap().to_vec();
        let mut value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        if let Some(c) = set {
            value["_cookie"] = json!(c.to_str().unwrap().split(';').next().unwrap());
        }
        (code, value, bytes)
    }
    async fn json(&self, cookie: &str, path: &str, body: Value) -> (u16, Value) {
        let (code, value, _) = self.send(cookie, path, Some(("application/json", body.to_string().into_bytes()))).await;
        (code, value)
    }
    async fn get(&self, cookie: &str, path: &str) -> (u16, Value, Vec<u8>) {
        self.send(cookie, path, None).await
    }
    async fn signup(&self, name: &str) -> String {
        let body = json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"});
        let (code, out) = self.json("", "/api/signup", body).await;
        assert_eq!(code, 200, "{out}");
        out["_cookie"].as_str().unwrap().to_owned()
    }
    /// `owner` invites `name` with `role`; `name` signs up and accepts.
    async fn join(&self, owner: &str, name: &str, role: &str) -> String {
        let (code, out) =
            self.json(owner, "/api/members/invite", json!({"email": format!("{name}@example.test"), "role": role})).await;
        assert_eq!(code, 200, "{out}");
        let link = out["token"].as_str().unwrap().to_owned();
        let member = self.signup(name).await;
        let (code, out) = self.json(&member, &format!("/api/invites/{link}/accept"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        member
    }
    /// A project whose newest version (2) has React files, as a build stores them.
    async fn project(&self, cookie: &str) -> String {
        let page = "<!doctype html><html><head><title>Desk</title></head><body><div id=\"root\"></div></body></html>";
        let (code, out) = self.json(cookie, "/api/projects", json!({"file": page, "message": "Start"})).await;
        assert_eq!(code, 200, "{out}");
        let id = out["project"]["id"].as_str().unwrap().to_owned();
        let files = Files::from([
            ("src/App.tsx".to_owned(), "export default function App() { return <main>Desk</main>; }".to_owned()),
            ("src/untl.json".to_owned(), "{\"title\":\"Desk\"}".to_owned()),
        ]);
        let source = source_json(files, "Built", Value::Null).unwrap();
        let project = id.clone();
        self.db
            .transact(move |conn, now| {
                crate::projects::insert_built(conn, &project, page, Some(&source), "Built", "Nexus", now)?;
                Ok(())
            })
            .await
            .unwrap();
        id
    }
    async fn versions(&self, cookie: &str, id: &str) -> usize {
        let (code, out, _) = self.get(cookie, &format!("/api/projects/{id}")).await;
        assert_eq!(code, 200, "{out}");
        out["versions"].as_array().unwrap().len()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
    }
}

fn zip_of(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (path, text) in entries {
        zip.start_file(*path, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[tokio::test]
async fn files_outside_the_app_or_in_locked_kit_paths_are_refused_before_any_build() {
    let fx = Fixture::new();
    let owner = fx.signup("owner").await;
    let id = fx.project(&owner).await;
    let app = "export default function App() { return null; }";
    for bad in ["src/../package.json", "package.json", "src/kit/charts.tsx", "src/lib/untl.ts", "src/components/ui/button.tsx", "src//App.tsx"] {
        let files = json!({"src/App.tsx": app, bad: "export const x = 1;"});
        let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/files"), json!({"files": files, "save": true})).await;
        assert_eq!(code, 400, "{bad} was accepted: {out}");
    }
    // The same rules hold for a zip: a changed locked file is refused.
    let zip = zip_of(&[("desk/src/App.tsx", app), ("desk/src/lib/untl.ts", "export const changed = 1;")]);
    let (code, out, _) = fx.send(&owner, &format!("/api/projects/{id}/files/import"), Some(("application/zip", zip))).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("src/lib/untl.ts"), "{out}");
    assert_eq!(fx.versions(&owner, &id).await, 2, "a refused write stored a version");
}

#[tokio::test]
async fn a_viewer_reads_the_files_but_cannot_save_or_import_them() {
    let fx = Fixture::new();
    let owner = fx.signup("owner").await;
    let viewer = fx.join(&owner, "viewer", "viewer").await;
    let id = fx.project(&owner).await;
    let (code, tree, _) = fx.get(&viewer, &format!("/api/projects/{id}/files/2")).await;
    assert_eq!(code, 200, "{tree}");
    assert_eq!(tree["canEdit"], false);
    assert!(tree["files"]["src/App.tsx"].is_string());
    let files = json!({"src/App.tsx": "export default function App() { return <p>Changed</p>; }"});
    let (code, out) = fx.json(&viewer, &format!("/api/projects/{id}/files"), json!({"files": files, "save": true})).await;
    assert_eq!((code, out["code"].as_str()), (403, Some("ROLE_FORBIDDEN")), "{out}");
    let zip = zip_of(&[("src/App.tsx", "export default function App() { return null; }")]);
    let (code, out, _) = fx.send(&viewer, &format!("/api/projects/{id}/files/import"), Some(("application/zip", zip))).await;
    assert_eq!(code, 403, "{out}");
    assert_eq!(fx.versions(&owner, &id).await, 2);
    let (_, tree, _) = fx.get(&owner, &format!("/api/projects/{id}/files/2")).await;
    assert_eq!(tree["canEdit"], true);
}

#[tokio::test]
async fn another_workspace_cannot_read_a_projects_files() {
    let fx = Fixture::new();
    let owner = fx.signup("owner").await;
    let stranger = fx.signup("stranger").await;
    let id = fx.project(&owner).await;
    for path in ["files/2", "files/2/zip", "files/2/manifest"] {
        let (code, _, bytes) = fx.get(&owner, &format!("/api/projects/{id}/{path}")).await;
        assert_eq!(code, 200, "{path}");
        let (code, _, bytes_out) = fx.get(&stranger, &format!("/api/projects/{id}/{path}")).await;
        assert_eq!(code, 404, "{path} answered another workspace");
        assert!(!String::from_utf8_lossy(&bytes_out).contains("Desk"), "{path} leaked: {}", bytes.len());
    }
}

#[test]
fn project_writes_have_labels_without_becoming_connector_calls() {
    let app = r#"import { useRecords } from "@/lib/untl";
        type Vote = { vote: number };
        export default function App() {
            const { add } = useRecords<Vote>();
            return <button onClick={() => add({ vote: 1 })}>Vote</button>;
        }"#;
    let settings = json!({
        "title": "Judging",
        "tables": {"scores": {"columns": {"score": {"type": "number"}}}},
        "functions": {
            "save_score": {"writes": ["scores"], "who": ["owner"], "code": "function(input, db) { return db.insert('scores', input); }"},
            "reset_score": {"label": "Clear my score", "writes": ["scores"], "code": "function(input, db) { db.delete('scores', input.id); }"},
            "list_scores": {"writes": [], "code": "function(input, db) { return db.list('scores'); }"}
        },
        "actions": [{"name": "post_review", "label": "Post review", "tool": "github.comment",
            "with": {"number": "number", "body": "body"}, "mode": "ask"}]
    });
    let files = checked(Files::from([
        ("src/App.tsx".into(), app.into()),
        ("src/untl.json".into(), settings.to_string()),
    ])).unwrap();
    let mut saved: Value = serde_json::from_str(&files["src/untl.json"]).unwrap();
    let labels: Vec<_> = saved["actions"].as_array().unwrap().iter()
        .map(|a| (a["name"].as_str().unwrap(), a["label"].as_str().unwrap())).collect();
    assert_eq!(labels, [("post_review", "Post review"), ("reset_score", "Clear my score"),
        ("save_score", "Save score"), ("add_record", "Add a record")]);
    let html = "<!doctype html><html><head><title>Judging</title></head><body>Judging</body></html>";
    let (parts, _) = agent::assemble(html, Some(&files["src/untl.json"])).unwrap();
    assert_eq!(parts.actions.as_array().unwrap().len(), 1);
    assert_eq!(parts.actions[0]["tool"], "github.comment");
    assert_eq!(parts.functions["save_score"]["who"], json!(["owner"]));
    assert_eq!(parts.functions["save_score"]["label"], "Save score");
    assert!(!files["src/actions.ts"].contains("return act(\"add_record\""));
    assert_eq!(checked(files.clone()).unwrap(), files);

    saved["functions"] = json!({"list_scores": settings["functions"]["list_scores"]});
    let mut edited = files;
    edited.insert("src/untl.json".into(), saved.to_string());
    edited.insert("src/App.tsx".into(), "export default function App() { return null; }".into());
    let read: Value = serde_json::from_str(&checked(edited).unwrap()["src/untl.json"]).unwrap();
    assert_eq!(read["actions"], settings["actions"]);
}
