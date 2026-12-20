//! Boundary tests for pushing a project to GitHub and keeping it in sync:
//! workspace scoping and roles, repo names and visibility, the first commit,
//! auto-sync after a saved version, and the locked-file refusal on pull. The
//! GitHub API is a local fake; no network and no real token.
use super::*;
use crate::{
    builder::files::Files,
    github::set_test_api,
    model::token,
};
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::State,
    http::{Method, Request, Uri, header},
    response::{IntoResponse, Response},
    routing::any,
};
use base64::Engine as _;
use std::path::PathBuf;
use std::time::Duration;
use tower::ServiceExt;

const TEST_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQC4IBU+If6SytAm\nx0dIefgGiwkV4IfTa9aftnScZokQpjEavEyfBy277/aQU5F+2zmYZK7j9CCpgvLA\n62ohzi5nQqQCgfqVazqPA/w3j5XLSw0RpVLmp5LH9GiXaFRjDUTu7AKQSmJZptFw\nkl2IBUFYTSlhCTf87aDuab7/EX3Yf0KWzeWhDjrD/ND9D8y0pJz10bUSTcQci9m/\n+X3d8dkPGzSteYhMIbShJRtFR4XLQpckMBf496S0hMHrjZNcb07WdY3sFiMg7wih\n7d8xO/ElavLThkZmCaHXll0ffTQIqRqjWJLMh9QPZY1KHyOmm0Qo3qi+TAKpvIY6\ntvxtwtcBAgMBAAECggEAGVhXPDyHM7MlyHS9d/lMHjB00XVdFQn+2vDNZ/sISomp\n8D1zyZ8+GSTsuoy6Vi08piDT3y6LcXIEUvCE5T7hrdajR3IXaYp/XtDkXsyNyNRd\nqexpNzVhc9NNs2vJ0/GvZ7kGmFCY7bDUGywWomLgzhQfCkuv0InwUWkugKNqgIq1\nfneVkswbsosBE764reMul9ou/QNm3q2vISfUAfzj75FsasBNKoweNmdPn7jVa8JN\np8BI46lAbVGytrxWk1ufQc5eZygPES2XyghHiyD/+N8T40Zl43Rw4rx3GwCRZkoi\nhsNHKAvDcNTL6IosKgha5C7/+hGAZB2Mj4583DI+vQKBgQD+MQrL1gtxcSRQVh8L\nQowRGNrkt+jbOiE9uCva65TWWUmUaYJK6q0D56NmUdZAbvzyC3HRyHtPay2d/snE\nASxYBcCXvLYnA/zlzFLTIrMoPKFr3HFyjjRMgu0oq1WjLvD0YXm6iB8SHS4H2JJD\nW6wMnsOBQrVhY+B31eD/pf2xjQKBgQC5b23z/ZMHc6TxxY7vBEsWTTBlb30j6EDq\nDw4ORoMuL4bPMJIZCmLBaPMUvsLNaAcz6WPd47/DNir6HNITM45RMT5Nc7rtnNEw\n15q0VJx2MVb+3wJZYmmNoGPwp2KWKw4hl5VADGw79Znrm2P6fIJgny++nnx1xFbs\n8OQxVITsRQKBgGRyqNuICBmaJkmA3t+qOoN/GPENI/2N6RjksJ/gPH6/5e26C/zi\n4+AJJ28Fo+7ubRKRJzdJTEFED1DCIKVN+WIHU+YicrDUSJnetlQtADNEUl23TTWB\nsHUTv/g0TLEhmaJY6qulovGbilcbZCEuFr0d+BAadma3+zof0Lv1slz5AoGARv6N\nZyOHHgw9cz8CySmoocItrDgx/gRWjgXziK2gXZdekoZy+NlME+ZdYmziYgfY8hwB\n2xrt+QwNCjLsjuNnMlibFMYhJAWs5Xk2RqI6QNoFB5FT8erGpK1qdeFv0jRrtZq2\nTo4zBgWyx0x3y5fNxrZLbjx5RBFGgnJ7uxMzzM0CgYAwuaAWr9qowMU6mckB1Pki\naAjBG0XhEAx37V1+krQd1YvCSsrYZSHQifxCVMxDJo9oaDwYGmWkm7ArrxpAQkiL\nNwpEVcEBvekkokemluGjetIJKHRK0KIquPlOgPkapfcbGTy89X1oJE03nhMgsxUM\nMP3JkZwh0zS/Rl6W4eejCA==\n-----END PRIVATE KEY-----\n";

#[derive(Default)]
struct Fake {
    account_type: String,
    create_status: u16,
    visible: Vec<(String, bool)>,
    head: Option<String>,
    blobs: HashMap<String, String>,
    trees: HashMap<String, Vec<(String, String)>>,
    commits: HashMap<String, (String, String)>,
    requests: Vec<String>,
    counter: usize,
}

async fn fake_api(State(f): State<Arc<Mutex<Fake>>>, method: Method, uri: Uri, body: Bytes) -> Response {
    let path = uri.path().to_string();
    let input: Value = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body).unwrap_or(Value::Null)
    };
    let mut f = f.lock().unwrap();
    f.requests.push(format!("{} {path}", method.as_str()));
    let reply = |code: u16, v: Value| -> Response {
        (axum::http::StatusCode::from_u16(code).unwrap(), Json(v)).into_response()
    };
    let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    match (method.as_str(), parts.as_slice()) {
        ("POST", ["app", "installations", id, "access_tokens"]) => reply(201, json!({"token": format!("inst-token-{id}")})),
        ("GET", ["users", _]) => {
            let kind = if f.account_type.is_empty() { "User".to_string() } else { f.account_type.clone() };
            reply(200, json!({"type": kind}))
        }
        ("GET", ["installation", "repositories"]) => reply(
            200,
            json!({"repositories": f.visible.iter().map(|(n, p)| json!({"full_name": n, "private": p})).collect::<Vec<_>>()}),
        ),
        ("POST", ["orgs", _, "repos"]) | ("POST", ["user", "repos"]) => {
            let personal = parts[0] == "user";
            let status = if f.create_status != 0 {
                f.create_status
            } else if personal {
                403
            } else {
                201
            };
            if status != 201 {
                return reply(status, json!({"message": "Resource not accessible by integration"}));
            }
            let name = input["name"].as_str().unwrap_or("").to_string();
            let owner = if parts[0] == "orgs" { parts[1] } else { "wicolian" };
            reply(
                201,
                json!({"full_name": format!("{owner}/{name}"), "html_url": format!("https://github.com/{owner}/{name}"),
                    "default_branch": "main", "private": input["private"].as_bool().unwrap_or(true)}),
            )
        }
        ("GET", ["repos", owner, repo]) => reply(
            200,
            json!({"full_name": format!("{owner}/{repo}"), "html_url": format!("https://github.com/{owner}/{repo}"), "default_branch": "main"}),
        ),
        ("GET", ["repos", _, _, "commits"]) => match &f.head {
            Some(sha) => reply(200, json!([{"sha": sha}])),
            None => reply(200, json!([])),
        },
        ("GET", ["repos", _, _, "git", "ref", "heads", _]) => match &f.head {
            Some(sha) => reply(200, json!({"object": {"sha": sha}})),
            None => reply(404, json!({"message": "Not Found"})),
        },
        ("POST", ["repos", _, _, "git", "refs"]) => {
            f.head = input["sha"].as_str().map(str::to_string);
            reply(201, json!({"ref": input["ref"], "object": {"sha": f.head}}))
        }
        ("PATCH", ["repos", _, _, "git", "refs", "heads", _]) => {
            f.head = input["sha"].as_str().map(str::to_string);
            reply(200, json!({"object": {"sha": f.head}}))
        }
        ("GET", ["repos", _, _, "git", "commits", sha]) => match f.commits.get(*sha) {
            Some((tree, message)) => reply(200, json!({"tree": {"sha": tree}, "message": message})),
            None => reply(404, json!({"message": "Not Found"})),
        },
        ("POST", ["repos", _, _, "git", "commits"]) => {
            f.counter += 1;
            let sha = format!("c{}", f.counter);
            let tree = input["tree"].as_str().unwrap_or("").to_string();
            let message = input["message"].as_str().unwrap_or("").to_string();
            f.commits.insert(sha.clone(), (tree, message));
            reply(201, json!({"sha": sha}))
        }
        ("GET", ["repos", _, _, "git", "trees", sha]) => match f.trees.get(*sha) {
            Some(entries) => reply(
                200,
                json!({"tree": entries.iter().map(|(p, s)| json!({"path": p, "sha": s, "type": "blob"})).collect::<Vec<_>>(),
                    "truncated": false}),
            ),
            None => reply(404, json!({"message": "Not Found"})),
        },
        ("POST", ["repos", _, _, "git", "trees"]) => {
            f.counter += 1;
            let sha = format!("t{}", f.counter);
            let entries = input["tree"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter(|e| !e["sha"].is_null())
                .filter_map(|e| Some((e["path"].as_str()?.to_string(), e["sha"].as_str()?.to_string())))
                .collect::<Vec<_>>();
            f.trees.insert(sha.clone(), entries);
            reply(201, json!({"sha": sha}))
        }
        ("POST", ["repos", _, _, "git", "blobs"]) => {
            let text = input["content"].as_str().unwrap_or("").to_string();
            let mut full = format!("blob {}\0", text.len()).into_bytes();
            full.extend_from_slice(text.as_bytes());
            let out = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA1_FOR_LEGACY_USE_ONLY, &full);
            let sha: String = out.as_ref().iter().map(|b| format!("{b:02x}")).collect();
            f.blobs.insert(sha.clone(), text);
            reply(201, json!({"sha": sha}))
        }
        ("GET", ["repos", _, _, "git", "blobs", sha]) => match f.blobs.get(*sha) {
            Some(text) => reply(200, json!({"encoding": "base64", "content": base64::engine::general_purpose::STANDARD.encode(text)})),
            None => reply(404, json!({"message": "Not Found"})),
        },
        _ => reply(404, json!({"message": "Not Found"})),
    }
}

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
    fake: Arc<Mutex<Fake>>,
}
impl Fixture {
    async fn new() -> Self {
        let path = PathBuf::from("target").join(format!("github-push-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let fake = Arc::new(Mutex::new(Fake::default()));
        let api = Router::new().fallback(any(fake_api)).with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _ = axum::serve(listener, api).await;
        });
        set_test_api(Some(&url));
        let app_json = json!({"id": "1", "slug": "untl-apps", "client_id": "", "client_secret": "", "webhook_secret": "", "pem": TEST_PEM}).to_string();
        github::set_test_app(Some(&app_json), None);
        Self { app: crate::api::router(db.clone(), path.with_extension("dist")), db, path, fake }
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
    async fn owner_id(&self, email: &str) -> i64 {
        let email = email.to_owned();
        self.db
            .transact(move |conn, _| {
                Ok(conn.query_row("SELECT id FROM owners WHERE email=?1", [&email], |r| r.get(0))?)
            })
            .await
            .unwrap()
    }
    async fn link(&self, workspace: i64, installation: i64, login: &str, account: &str) {
        let (login, account) = (login.to_owned(), account.to_owned());
        self.db
            .transact(move |conn, now| {
                conn.execute(
                    "INSERT INTO hand_links(owner,installation,login,account,at) VALUES(?1,?2,?3,?4,?5)
                     ON CONFLICT(owner) DO UPDATE SET installation=excluded.installation, login=excluded.login, account=excluded.account, at=excluded.at",
                    params![workspace, installation, login, account, now],
                )?;
                Ok(())
            })
            .await
            .unwrap();
    }
    async fn project(&self, cookie: &str) -> String {
        let page = "<!doctype html><html><head><title>Desk</title></head><body><div id=\"root\"></div></body></html>";
        let (code, out) = self.json(cookie, "/api/projects", json!({"file": page, "message": "Start"})).await;
        assert_eq!(code, 200, "{out}");
        let id = out["project"]["id"].as_str().unwrap().to_owned();
        self.add_version(&id, "<main>Desk</main>", "Built").await;
        id
    }
    async fn add_version(&self, id: &str, body: &str, message: &str) {
        let page = format!("<!doctype html><html><head><title>Desk</title></head><body><div id=\"root\">{body}</div></body></html>");
        let files = Files::from([
            ("src/App.tsx".to_owned(), format!("export default function App() {{ return {body}; }}")),
            ("src/untl.json".to_owned(), "{\"title\":\"Desk\"}".to_owned()),
        ]);
        let source = json!({"files": files, "page": "", "prompt": "", "summary": message, "answer": "", "plan": [], "needs": null, "cannot": []}).to_string();
        let (project, message) = (id.to_owned(), message.to_owned());
        self.db
            .transact(move |conn, now| {
                crate::projects::insert_built(conn, &project, &page, Some(&source), &message, "You", now)?;
                Ok(())
            })
            .await
            .unwrap();
    }
    async fn versions(&self, cookie: &str, id: &str) -> usize {
        let (code, out, _) = self.get(cookie, &format!("/api/projects/{id}")).await;
        assert_eq!(code, 200, "{out}");
        out["versions"].as_array().unwrap().len()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        set_test_api(None);
        github::set_test_app(None, None);
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
    }
}

#[tokio::test]
async fn a_workspace_creates_a_repo_pushes_the_project_files_and_auto_syncs_each_version() {
    let _lock = crate::live_tests::MODEL_LOCK.lock().await;
    let fx = Fixture::new().await;
    let owner = fx.signup("owner").await;
    let uid = fx.owner_id("owner@example.test").await;
    let id = fx.project(&owner).await;
    fx.link(uid, 101, "wicolian", "acme").await;

    // A personal account installation cannot create repositories: the plain
    // permission error comes back and nothing is linked.
    fx.fake.lock().unwrap().account_type = "User".into();
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"name": "desk"})).await;
    assert_eq!(code, 400, "{out}");
    assert_eq_code(&out, "GITHUB_PERMISSION");
    assert!(out["error"].as_str().unwrap().contains("Repository administration"), "{out}");
    let (_, st, _) = fx.get(&owner, &format!("/api/projects/{id}/github")).await;
    assert_eq!(st["connected"], true);
    assert!(st["repo"].is_null(), "{st}");

    // On an organization the app can create the repository, then push the
    // same tree as the zip export as the first commit.
    fx.fake.lock().unwrap().account_type = "Organization".into();
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"name": "desk-app"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["repo"]["name"], "acme/desk-app");
    {
        let f = fx.fake.lock().unwrap();
        let head = f.head.clone().expect("first commit created");
        let (tree, message) = f.commits.get(&head).expect("commit stored").clone();
        assert_eq!(message, "Built");
        let paths: Vec<String> = f.trees.get(&tree).unwrap().iter().map(|(p, _)| p.clone()).collect();
        for want in ["src/App.tsx", "src/untl.json", "untl.json", "README.md", "package.json", "vite.config.ts"] {
            assert!(paths.iter().any(|p| p == want), "{want} missing from {paths:?}");
        }
        let app_sha = f.trees.get(&tree).unwrap().iter().find(|(p, _)| p == "src/App.tsx").unwrap().1.clone();
        assert!(f.blobs[&app_sha].contains("<main>Desk</main>"));
        let readme_sha = f.trees.get(&tree).unwrap().iter().find(|(p, _)| p == "README.md").unwrap().1.clone();
        assert!(f.blobs[&readme_sha].starts_with("# Desk"));
    }
    let (_, st, bytes) = fx.get(&owner, &format!("/api/projects/{id}/github")).await;
    assert_eq!(st["repo"]["name"], "acme/desk-app");
    assert_eq!(st["repo"]["url"], "https://github.com/acme/desk-app");
    assert_eq!(st["lastVersion"], 2);
    assert!(st["lastSync"].as_i64().is_some(), "{st}");
    assert!(!String::from_utf8_lossy(&bytes).contains("inst-token"), "a token reached the page");

    // Every new saved version pushes a commit with the version note.
    fx.add_version(&id, "<main>Desk v3</main>", "Version 3").await;
    after_version(&fx.db, &id);
    let mut pushed = false;
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        let f = fx.fake.lock().unwrap();
        if let Some(head) = &f.head
            && f.commits.get(head).is_some_and(|(_, m)| m == "Version 3")
        {
            pushed = true;
            break;
        }
    }
    assert!(pushed, "the new version was not pushed");
    // A manual sync with nothing new makes no empty commit.
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/sync"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["changed"], false);
    assert_eq!(out["version"], 3);
}

fn assert_eq_code(out: &Value, want: &str) {
    assert_eq!(out["code"].as_str(), Some(want), "{out}");
}

#[tokio::test]
async fn a_viewer_reads_the_link_but_cannot_push_and_another_workspace_cannot_see_it() {
    let _lock = crate::live_tests::MODEL_LOCK.lock().await;
    let fx = Fixture::new().await;
    let owner = fx.signup("owner").await;
    let uid = fx.owner_id("owner@example.test").await;
    let id = fx.project(&owner).await;
    fx.link(uid, 102, "wicolian", "wicolian").await;
    let (project, repo) = (id.clone(), "wicolian/private-app".to_string());
    fx.db
        .transact(move |conn, _| save_row(conn, &project, &repo, "main", "https://github.com/wicolian/private-app"))
        .await
        .unwrap();
    let viewer = fx.join(&owner, "viewer", "viewer").await;

    let (code, st, bytes) = fx.get(&viewer, &format!("/api/projects/{id}/github")).await;
    assert_eq!(code, 200, "{st}");
    assert_eq!(st["canEdit"], false);
    assert_eq!(st["repo"]["name"], "wicolian/private-app");
    assert!(!String::from_utf8_lossy(&bytes).contains("inst-token"));
    let (code, out) = fx.json(&viewer, &format!("/api/projects/{id}/github/sync"), json!({})).await;
    assert_eq!((code, out["code"].as_str()), (403, Some("ROLE_FORBIDDEN")), "{out}");
    let (code, out) = fx.json(&viewer, &format!("/api/projects/{id}/github/pull"), json!({})).await;
    assert_eq!(code, 403, "{out}");
    let (code, out) = fx.json(&viewer, &format!("/api/projects/{id}/github/repo"), json!({"name": "x"})).await;
    assert_eq!(code, 403, "{out}");

    let stranger = fx.signup("stranger").await;
    let (code, _, bytes) = fx.get(&stranger, &format!("/api/projects/{id}/github")).await;
    assert_eq!(code, 404);
    assert!(!String::from_utf8_lossy(&bytes).contains("private-app"), "another workspace read the repo link");
    for action in ["sync", "pull", "repo"] {
        let (code, out) = fx.json(&stranger, &format!("/api/projects/{id}/github/{action}"), json!({"name": "x"})).await;
        assert_eq!(code, 404, "{action}: {out}");
    }
}

#[tokio::test]
async fn repo_names_are_checked_and_only_repos_the_app_can_see_are_used() {
    let _lock = crate::live_tests::MODEL_LOCK.lock().await;
    let fx = Fixture::new().await;
    let owner = fx.signup("owner").await;
    let uid = fx.owner_id("owner@example.test").await;
    let id = fx.project(&owner).await;
    fx.link(uid, 103, "wicolian", "acme").await;
    fx.fake.lock().unwrap().account_type = "Organization".into();
    fx.fake.lock().unwrap().visible = vec![("acme/empty-one".into(), true)];

    for bad in ["../evil", "a/b", "-dash", ".dot", "has space"] {
        let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"name": bad})).await;
        assert_eq!(code, 400, "{bad} was accepted: {out}");
    }
    // The app lacks permission to create: the plain permission code comes back.
    fx.fake.lock().unwrap().create_status = 403;
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"name": "desk"})).await;
    assert_eq!(code, 400, "{out}");
    assert_eq_code(&out, "GITHUB_PERMISSION");

    // A repository the installation cannot see is refused.
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"repo": "other/repo"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("cannot see"), "{out}");

    // The list shows only what the app can see, with empty marked.
    let (code, list, _) = fx.get(&owner, &format!("/api/projects/{id}/github/repos")).await;
    assert_eq!(code, 200, "{list}");
    assert_eq!(list["repos"], json!([{"name": "acme/empty-one", "private": true, "empty": true}]));

    // Picking that empty repository pushes the first commit into it.
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/repo"), json!({"repo": "acme/empty-one"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["repo"]["name"], "acme/empty-one");
    assert!(fx.fake.lock().unwrap().head.is_some());
}

#[tokio::test]
async fn pull_refuses_changed_locked_kit_files_before_any_build() {
    let _lock = crate::live_tests::MODEL_LOCK.lock().await;
    let fx = Fixture::new().await;
    let owner = fx.signup("owner").await;
    let uid = fx.owner_id("owner@example.test").await;
    let id = fx.project(&owner).await;
    fx.link(uid, 104, "wicolian", "wicolian").await;
    let (project, repo) = (id.clone(), "wicolian/desk".to_string());
    fx.db
        .transact(move |conn, _| {
            save_row(conn, &project, &repo, "main", "https://github.com/wicolian/desk")?;
            conn.execute("UPDATE project_github SET last_sha='old' WHERE project=?1", [&project])?;
            Ok(())
        })
        .await
        .unwrap();
    {
        let mut f = fx.fake.lock().unwrap();
        f.head = Some("c1".into());
        f.commits.insert("c1".into(), ("t1".into(), "Edit on GitHub".into()));
        f.trees.insert(
            "t1".into(),
            vec![("src/App.tsx".into(), "blobA".into()), ("src/lib/untl.ts".into(), "blobL".into())],
        );
        f.blobs.insert("blobA".into(), "export default function App() { return <main>Changed</main>; }".into());
        f.blobs.insert("blobL".into(), "export const changed = 1;".into());
    }
    let (code, out) = fx.json(&owner, &format!("/api/projects/{id}/github/pull"), json!({})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("src/lib/untl.ts"), "{out}");
    assert_eq!(fx.versions(&owner, &id).await, 2, "a refused pull stored a version");
    let (_, st, _) = fx.get(&owner, &format!("/api/projects/{id}/github")).await;
    assert_eq!(st["lastSha"], "old");
}
