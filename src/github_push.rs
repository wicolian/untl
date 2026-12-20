//! Push an Untl project to a GitHub repository and keep it in sync. Uses the
//! workspace's existing GitHub App installation: the server creates the
//! repository through the installation token, pushes the same files as the
//! zip export as commits, and pulls commits made on GitHub back as a new
//! version through the same zip import rules. Tokens never reach the page.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    github::{self, Access, GhError},
    members::{self, Role},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
};

const BRANCH_DEFAULT: &str = "main";
const MAX_PULL_FILES: usize = 2_000;
const MAX_PULL_FILE_BYTES: usize = 5 * 1024 * 1024;
const MAX_PULL_TOTAL_BYTES: usize = 20 * 1024 * 1024;
/// Top-level files Untl writes and owns on every push.
const MANAGED_TOP: [&str; 8] = [
    "package.json",
    "package-lock.json",
    "index.html",
    "tsconfig.json",
    "vite.config.ts",
    "components.json",
    "untl.json",
    "README.md",
];

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_github(
            project TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL DEFAULT 'main',
            url TEXT NOT NULL DEFAULT '', last_sha TEXT, last_sync INTEGER,
            last_version INTEGER, last_error TEXT NOT NULL DEFAULT '');",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/projects/{id}/github", get(status))
        .route("/api/projects/{id}/github/repos", get(repos))
        .route("/api/projects/{id}/github/repo", post(create))
        .route("/api/projects/{id}/github/sync", post(sync))
        .route("/api/projects/{id}/github/pull", post(pull))
}

#[derive(Clone)]
struct Link {
    repo: String,
    branch: String,
    url: String,
    last_sha: Option<String>,
    last_sync: Option<i64>,
    last_version: Option<i64>,
    last_error: String,
}

fn link_row(conn: &Connection, project: &str) -> Outcome<Option<Link>> {
    Ok(conn
        .query_row(
            "SELECT repo,branch,url,last_sha,last_sync,last_version,last_error
             FROM project_github WHERE project=?1",
            [project],
            |r| {
                Ok(Link {
                    repo: r.get(0)?,
                    branch: r.get(1)?,
                    url: r.get(2)?,
                    last_sha: r.get(3)?,
                    last_sync: r.get(4)?,
                    last_version: r.get(5)?,
                    last_error: r.get(6)?,
                })
            },
        )
        .optional()?)
}

fn save_row(conn: &Connection, project: &str, repo: &str, branch: &str, url: &str) -> Outcome<()> {
    conn.execute(
        "INSERT INTO project_github(project,repo,branch,url) VALUES(?1,?2,?3,?4)
         ON CONFLICT(project) DO UPDATE SET repo=excluded.repo, branch=excluded.branch, url=excluded.url,
            last_sha=NULL, last_sync=NULL, last_version=NULL, last_error=''",
        params![project, repo, branch, url],
    )?;
    Ok(())
}

fn save_sync(conn: &Connection, project: &str, sha: &str, version: i64, now: i64) -> Outcome<()> {
    conn.execute(
        "UPDATE project_github SET last_sha=?1, last_sync=?2, last_version=?3, last_error='' WHERE project=?4",
        params![sha, now, version, project],
    )?;
    Ok(())
}

fn save_error(conn: &Connection, project: &str, error: &str) -> Outcome<()> {
    conn.execute(
        "UPDATE project_github SET last_error=?1 WHERE project=?2",
        params![error, project],
    )?;
    Ok(())
}

/// A repository name GitHub accepts: 1 to 100 characters, letters, digits,
/// dot, dash and underscore, not starting with a dot or a dash.
pub fn valid_repo_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('.')
        && !name.starts_with('-')
        && name != ".."
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn repo_slug(title: &str) -> String {
    let s: String = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '-' })
        .collect();
    let s = s
        .split('-')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let s: String = s.trim_matches(['.', '-']).chars().take(60).collect();
    if s.is_empty() || !valid_repo_name(&s) { "untl-app".into() } else { s }
}

fn latest_version(conn: &Connection, project: &str) -> Outcome<Option<(i64, String, i64)>> {
    Ok(conn
        .query_row(
            "SELECT n,message,at FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
            [project],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
}

/// The workspace's GitHub App installation, or the plain sentence to show.
fn installation_of(conn: &Connection, user: i64) -> Outcome<(i64, String)> {
    let Some((installation, _, account)) = crate::hands::link_of(conn, user)? else {
        return Err(Error::bad(
            "Connect GitHub first. Click Connect GitHub, choose the account, and pick the repositories the app can see.",
        ));
    };
    if github::app_config().is_none() {
        return Err(Error::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "GitHub is not set up on this server.",
            None,
        ));
    }
    Ok((installation, account))
}

async fn access_for(installation: i64) -> Result<Access, String> {
    github::installation_token(installation)
        .await
        .map(Access::Token)
        .map_err(|e| e.message())
}

fn refusal(status: u16, body: &Value) -> String {
    let raw = body["message"].as_str().unwrap_or("");
    let plain: String = raw.chars().filter(|c| !c.is_control()).take(160).collect();
    match status {
        401 => "GitHub did not accept the connection. Connect GitHub again.".into(),
        403 if plain.to_ascii_lowercase().contains("rate limit") => {
            "GitHub's rate limit was reached. Try again in a few minutes.".into()
        }
        403 | 404 => format!(
            "GitHub refused: {}. Check that the Untl GitHub app can see this repository and has Contents read and write.",
            if plain.is_empty() { "not allowed" } else { &plain }
        ),
        _ => format!("GitHub refused: {}.", if plain.is_empty() { "the request" } else { &plain }),
    }
}

async fn call(
    access: &Access,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<(u16, Value), String> {
    github::send(access, method, path, body)
        .await
        .map_err(|e: GhError| e.message())
}

fn sha1_hex(data: &[u8]) -> String {
    let out = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA1_FOR_LEGACY_USE_ONLY, data);
    out.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn blob_sha(text: &str) -> String {
    let mut full = format!("blob {}\0", text.len()).into_bytes();
    full.extend_from_slice(text.as_bytes());
    sha1_hex(&full)
}

fn managed_path(path: &str) -> bool {
    path.starts_with("src/") || MANAGED_TOP.contains(&path)
}

struct Pushed {
    sha: String,
    changed: bool,
}

/// Push `files` as one commit on `branch`. An empty repository gets its first
/// commit and `refs/heads/{branch}`; an existing one gets a child commit that
/// changes only what differs and removes deleted src files.
async fn push_files(
    installation: i64,
    repo: &str,
    branch: &str,
    files: &BTreeMap<String, String>,
    message: &str,
) -> Result<Pushed, String> {
    let access = access_for(installation).await?;
    let (status, reference) = call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/ref/heads/{branch}"), None).await?;
    let head = match status {
        200 => Some(reference["object"]["sha"].as_str().unwrap_or("").to_string()).filter(|s| !s.is_empty()),
        404 | 409 => None,
        _ => return Err(refusal(status, &reference)),
    };
    let mut base_tree: Option<String> = None;
    let mut remote: BTreeMap<String, (String, String)> = BTreeMap::new(); // path -> (sha, type)
    if let Some(head) = &head {
        let (status, commit) = call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/commits/{head}"), None).await?;
        if status != 200 {
            return Err(refusal(status, &commit));
        }
        let tree = commit["tree"]["sha"].as_str().unwrap_or("").to_string();
        let (status, listing) =
            call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/trees/{tree}?recursive=1"), None).await?;
        if status != 200 {
            return Err(refusal(status, &listing));
        }
        let truncated = listing["truncated"].as_bool().unwrap_or(false);
        if !truncated {
            for entry in listing["tree"].as_array().cloned().unwrap_or_default() {
                let Some(path) = entry["path"].as_str() else { continue };
                let Some(sha) = entry["sha"].as_str() else { continue };
                let kind = entry["type"].as_str().unwrap_or("").to_string();
                remote.insert(path.to_string(), (sha.to_string(), kind));
            }
        }
        base_tree = Some(tree);
    }

    let mut entries = Vec::new();
    let mut changed = head.is_none();
    for (path, text) in files {
        let local = blob_sha(text);
        let sha = match remote.get(path) {
            Some((remote_sha, kind)) if kind == "blob" && *remote_sha == local => local,
            _ => {
                changed = true;
                let (status, blob) = call(
                    &access,
                    reqwest::Method::POST,
                    &format!("/repos/{repo}/git/blobs"),
                    Some(&json!({"content": text, "encoding": "utf-8"})),
                )
                .await?;
                if status != 201 {
                    return Err(refusal(status, &blob));
                }
                let sha = blob["sha"].as_str().unwrap_or("").to_string();
                if sha.is_empty() {
                    return Err("GitHub did not return a blob id. Try again.".into());
                }
                sha
            }
        };
        entries.push(json!({"path": path, "mode": "100644", "type": "blob", "sha": sha}));
    }
    // Files deleted in Untl are deleted on GitHub, but only in the paths Untl manages.
    let mut removals = Vec::new();
    for (path, (_, kind)) in &remote {
        if kind == "blob" && managed_path(path) && !files.contains_key(path) {
            changed = true;
            removals.push(json!({"path": path, "mode": "100644", "type": "blob", "sha": Value::Null}));
        }
    }
    if let Some(head) = &head
        && !changed
    {
        return Ok(Pushed { sha: head.clone(), changed: false });
    }
    let mut tree_body = json!({"tree": entries.into_iter().chain(removals).collect::<Vec<_>>()});
    if let Some(base) = base_tree {
        tree_body["base_tree"] = json!(base);
    }
    let (status, tree) = call(&access, reqwest::Method::POST, &format!("/repos/{repo}/git/trees"), Some(&tree_body)).await?;
    if status != 201 {
        return Err(refusal(status, &tree));
    }
    let tree_sha = tree["sha"].as_str().unwrap_or("").to_string();
    let mut commit_body = json!({"message": message, "tree": tree_sha});
    if let Some(head) = &head {
        commit_body["parents"] = json!([head]);
    }
    let (status, commit) = call(&access, reqwest::Method::POST, &format!("/repos/{repo}/git/commits"), Some(&commit_body)).await?;
    if status != 201 {
        return Err(refusal(status, &commit));
    }
    let commit_sha = commit["sha"].as_str().unwrap_or("").to_string();
    if head.is_some() {
        let (status, updated) = call(
            &access,
            reqwest::Method::PATCH,
            &format!("/repos/{repo}/git/refs/heads/{branch}"),
            Some(&json!({"sha": commit_sha, "force": false})),
        )
        .await?;
        if status != 200 {
            return Err(if status == 409 || status == 422 {
                "The repository changed on GitHub while syncing. Try again.".to_string()
            } else {
                refusal(status, &updated)
            });
        }
    } else {
        let (status, created) = call(
            &access,
            reqwest::Method::POST,
            &format!("/repos/{repo}/git/refs"),
            Some(&json!({"ref": format!("refs/heads/{branch}"), "sha": commit_sha})),
        )
        .await?;
        if status != 201 {
            return Err(if status == 422 {
                "The repository already has commits on another branch. Choose an empty repository.".to_string()
            } else {
                refusal(status, &created)
            });
        }
    }
    Ok(Pushed { sha: commit_sha, changed: true })
}

async fn push_latest(db: &Database, user: i64, project: &str) -> Outcome<Result<Value, String>> {
    let pid = project.to_owned();
    let (link, latest, entries) = db
        .transact(move |conn, _now| {
            let Some(link) = link_row(conn, &pid)? else {
                return Err(Error::bad("Choose a GitHub repository first."));
            };
            let latest = latest_version(conn, &pid)?
                .ok_or_else(|| Error::bad("Save a version first so there is something to push."))?;
            let entries = crate::builder::project_files::export_entries(conn, user, &pid, latest.0, latest.2)?;
            Ok((link, latest, entries))
        })
        .await?;
    let Some((_, files)) = entries else {
        return Ok(Err(
            "This version is one HTML page, not a project. Open the Code tab and save a project version first."
                .to_string(),
        ));
    };
    let (installation, _) = db
        .transact(move |conn, _| installation_of(conn, user))
        .await?;
    let message = if latest.1.trim().is_empty() { "Sync from Untl".to_string() } else { latest.1.clone() };
    match push_files(installation, &link.repo, &link.branch, &files, &message).await {
        Ok(pushed) => {
            let project = project.to_owned();
            let sha = pushed.sha.clone();
            db.transact(move |conn, now| save_sync(conn, &project, &sha, latest.0, now)).await?;
            Ok(Ok(json!({"ok": true, "changed": pushed.changed, "sha": pushed.sha, "version": latest.0})))
        }
        Err(e) => {
            let project = project.to_owned();
            let message = e.clone();
            let _ = db.transact(move |conn, _| save_error(conn, &project, &message)).await;
            Ok(Err(e))
        }
    }
}

async fn status(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let project = crate::projects::project_row(conn, user, &id)?;
        let link = crate::hands::link_of(conn, user)?;
        let row = link_row(conn, &id)?;
        let edit = members::access(conn, &h).map(|a| a.role != Role::Viewer).unwrap_or(true);
        let title = project["title"].as_str().unwrap_or("App");
        let account = link
            .as_ref()
            .map(|l| if l.2.is_empty() { l.1.clone() } else { l.2.clone() });
        Ok(Json(json!({
            "app": github::app_config().is_some(),
            "connected": link.is_some(),
            "login": link.as_ref().map(|l| l.1.clone()),
            "account": account,
            "repo": row.as_ref().map(|r| json!({"name": r.repo, "url": r.url, "branch": r.branch})),
            "lastSync": row.as_ref().and_then(|r| r.last_sync),
            "lastSha": row.as_ref().and_then(|r| r.last_sha.clone()),
            "lastVersion": row.as_ref().and_then(|r| r.last_version),
            "lastError": row.as_ref().map(|r| r.last_error.clone()).unwrap_or_default(),
            "defaultName": repo_slug(title),
            "canEdit": edit,
        })))
    })
    .await
}

async fn is_empty_repo(access: &Access, repo: &str) -> Result<bool, String> {
    let (status, body) = call(access, reqwest::Method::GET, &format!("/repos/{repo}/commits?per_page=1"), None).await?;
    match status {
        200 => Ok(body.as_array().is_none_or(|a| a.is_empty())),
        409 => Ok(true),
        404 => Err("The Untl GitHub app cannot see that repository. Add it to the app's repositories on GitHub, then try again.".into()),
        _ => Err(refusal(status, &body)),
    }
}

/// Repositories the workspace's installation can see, and whether each is empty.
async fn repos(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let (installation, _) = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            crate::projects::project_row(conn, user, &id)?;
            installation_of(conn, user)
        })
        .await?;
    let list = github::installation_repos(installation).await.map_err(|e| Error::bad_text(e.message()))?;
    let access = access_for(installation).await.map_err(Error::bad_text)?;
    let mut out = Vec::new();
    for (name, private) in list.into_iter().take(60) {
        let empty = is_empty_repo(&access, &name).await.unwrap_or(false);
        out.push(json!({"name": name, "private": private, "empty": empty}));
    }
    Ok(Json(json!({"repos": out})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    private: Option<bool>,
    /// An existing empty repository to push to, `owner/name`.
    #[serde(default)]
    repo: Option<String>,
}

fn permission_error() -> Error {
    Error::new(
        StatusCode::BAD_REQUEST,
        "The Untl GitHub app cannot create repositories here. Create an empty repository on GitHub and choose it below, or give the app Repository administration read and write and Contents read and write.",
        Some("GITHUB_PERMISSION"),
    )
}

async fn create(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Create>,
) -> Outcome<Json<Value>> {
    let pid = id.clone();
    let (installation, _account, title, user) = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            let project = crate::projects::project_row(conn, user, &pid)?;
            let (installation, account) = installation_of(conn, user)?;
            Ok((installation, account, project["title"].as_str().unwrap_or("App").to_owned(), user))
        })
        .await?;
    let access = access_for(installation).await.map_err(Error::bad_text)?;

    let (repo, branch, url) = if let Some(chosen) = input.repo.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        if !github::valid_repo(chosen) {
            return Err(Error::bad("Use a repository name like owner/name."));
        }
        let visible = github::installation_repos(installation)
            .await
            .map_err(|e| Error::bad_text(e.message()))?;
        if !visible.iter().any(|(name, _)| name.eq_ignore_ascii_case(chosen)) {
            return Err(Error::bad(
                "The Untl GitHub app cannot see that repository. Add it to the app's repositories on GitHub, then try again.",
            ));
        }
        if !is_empty_repo(&access, chosen).await.map_err(Error::bad_text)? {
            return Err(Error::bad(
                "That repository already has commits. Choose an empty repository, or create a new one.",
            ));
        }
        let (status, info) = call(&access, reqwest::Method::GET, &format!("/repos/{chosen}"), None).await.map_err(Error::bad_text)?;
        if status != 200 {
            return Err(Error::bad_text(refusal(status, &info)));
        }
        let full = info["full_name"].as_str().unwrap_or(chosen).to_string();
        let branch = info["default_branch"].as_str().unwrap_or(BRANCH_DEFAULT).to_string();
        let url = info["html_url"].as_str().unwrap_or("").to_string();
        (full, branch, url)
    } else {
        let name = input
            .name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| repo_slug(&title));
        if !valid_repo_name(&name) {
            return Err(Error::bad(
                "Use 1 to 100 letters, digits, dots, dashes or underscores for the repository name.",
            ));
        }
        let private = input.private.unwrap_or(true);
        let (status, who) = call(&access, reqwest::Method::GET, &format!("/users/{_account}"), None).await.map_err(Error::bad_text)?;
        if status != 200 {
            return Err(Error::bad_text(refusal(status, &who)));
        }
        let org = who["type"].as_str() == Some("Organization");
        let path = if org { format!("/orgs/{_account}/repos") } else { "/user/repos".to_string() };
        let (status, made) = call(
            &access,
            reqwest::Method::POST,
            &path,
            Some(&json!({"name": name, "private": private, "auto_init": false})),
        )
        .await
        .map_err(Error::bad_text)?;
        if status != 201 {
            if status == 422 {
                return Err(Error::new(
                    StatusCode::BAD_REQUEST,
                    "A repository with that name already exists on GitHub. Choose another name, or pick an existing empty repository.",
                    Some("GITHUB_NAME"),
                ));
            }
            if status == 403 || status == 404 {
                return Err(permission_error());
            }
            return Err(Error::bad_text(refusal(status, &made)));
        }
        let full = made["full_name"].as_str().unwrap_or("").to_string();
        if !github::valid_repo(&full) {
            return Err(Error::bad_text("GitHub did not name the new repository. Try again.".into()));
        }
        let branch = made["default_branch"].as_str().unwrap_or(BRANCH_DEFAULT).to_string();
        let url = made["html_url"].as_str().unwrap_or("").to_string();
        (full, branch, url)
    };

    let project = id.clone();
    let (r, b, u) = (repo.clone(), branch.clone(), url.clone());
    db.transact(move |conn, _| save_row(conn, &project, &r, &b, &u)).await?;
    match push_latest(&db, user, &id).await? {
        Ok(pushed) => Ok(Json(json!({
            "ok": true, "repo": {"name": repo, "url": url, "branch": branch},
            "sha": pushed["sha"], "changed": pushed["changed"], "version": pushed["version"],
        }))),
        Err(e) => Err(Error::bad_text(e)),
    }
}

async fn sync(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let (hh, pid) = (h.clone(), id.clone());
    let user = db
        .transact(move |conn, _| {
            let user = owner(conn, &hh)?;
            crate::projects::project_row(conn, user, &pid)?;
            Ok(user)
        })
        .await?;
    match push_latest(&db, user, &id).await? {
        Ok(pushed) => Ok(Json(pushed)),
        Err(e) => Err(Error::bad_text(e)),
    }
}

async fn pull(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let (hh, pid) = (h.clone(), id.clone());
    let (_user, link, installation) = db
        .transact(move |conn, _| {
            let user = owner(conn, &hh)?;
            crate::projects::project_row(conn, user, &pid)?;
            let link = link_row(conn, &pid)?.ok_or_else(|| {
                Error::bad("Choose a GitHub repository first.")
            })?;
            let (installation, _) = installation_of(conn, user)?;
            Ok((user, link, installation))
        })
        .await?;
    let access = access_for(installation).await.map_err(Error::bad_text)?;
    let repo = &link.repo;
    let (status, reference) = call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/ref/heads/{}", link.branch), None).await.map_err(Error::bad_text)?;
    let head = match status {
        200 => reference["object"]["sha"].as_str().unwrap_or("").to_string(),
        404 | 409 => String::new(),
        _ => return Err(Error::bad_text(refusal(status, &reference))),
    };
    if head.is_empty() {
        return Err(Error::bad("This repository has no commits yet. Sync first."));
    }
    if link.last_sha.as_deref() == Some(head.as_str()) {
        return Ok(Json(json!({"ok": true, "upToDate": true, "lastSync": link.last_sync})));
    }
    let (status, commit) = call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/commits/{head}"), None).await.map_err(Error::bad_text)?;
    if status != 200 {
        return Err(Error::bad_text(refusal(status, &commit)));
    }
    let tree_sha = commit["tree"]["sha"].as_str().unwrap_or("").to_string();
    let raw_message = commit["message"].as_str().unwrap_or("").lines().next().unwrap_or("").trim().to_string();
    let message: String = if raw_message.is_empty() {
        "Pulled from GitHub".into()
    } else {
        raw_message.chars().take(crate::projects::MAX_MESSAGE).collect()
    };
    let (status, listing) =
        call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/trees/{tree_sha}?recursive=1"), None).await.map_err(Error::bad_text)?;
    if status != 200 {
        return Err(Error::bad_text(refusal(status, &listing)));
    }
    if listing["truncated"].as_bool().unwrap_or(false) {
        return Err(Error::bad("The repository is too large for Untl to read in one go."));
    }
    let blobs: Vec<(String, String)> = listing["tree"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter(|e| e["type"] == json!("blob"))
        .filter_map(|e| {
            let path = e["path"].as_str()?.to_string();
            let sha = e["sha"].as_str()?.to_string();
            path.starts_with("src/").then_some((path, sha))
        })
        .collect();
    if blobs.len() > MAX_PULL_FILES {
        return Err(Error::bad("The repository has more files than Untl imports."));
    }
    if !blobs.iter().any(|(p, _)| p == "src/App.tsx") {
        return Err(Error::bad("The repository has no src/App.tsx, so there is nothing to import."));
    }
    let mut archive = BTreeMap::new();
    let mut total = 0usize;
    for (path, sha) in blobs {
        let (status, blob) = call(&access, reqwest::Method::GET, &format!("/repos/{repo}/git/blobs/{sha}"), None).await.map_err(Error::bad_text)?;
        if status != 200 {
            return Err(Error::bad_text(refusal(status, &blob)));
        }
        let bytes = if blob["encoding"] == json!("base64") {
            blob["content"].as_str().and_then(github::decode_b64)
        } else {
            None
        }
        .ok_or_else(|| Error::bad_text(format!("{path} could not be read from GitHub.")))?;
        if bytes.len() > MAX_PULL_FILE_BYTES {
            return Err(Error::bad_text(format!("{path} is over 5 MB. Untl does not import files that large.")));
        }
        total += bytes.len();
        if total > MAX_PULL_TOTAL_BYTES {
            return Err(Error::bad("The repository is over 20 MB. Untl does not import it in one go."));
        }
        archive.insert(path, bytes);
    }
    let reply = crate::builder::project_files::import_archive(&db, &h, &id, &message, archive).await?;
    if reply["ok"] != json!(true) {
        return Ok(Json(json!({
            "ok": false,
            "error": reply["error"].as_str().unwrap_or("The GitHub files did not build. Nothing was saved."),
            "diagnostics": reply["diagnostics"],
            "log": reply["log"],
        })));
    }
    let n = reply["version"]["n"].as_i64().unwrap_or(0);
    let (project, sha) = (id.clone(), head.clone());
    db.transact(move |conn, now| save_sync(conn, &project, &sha, n, now)).await?;
    Ok(Json(json!({
        "ok": true, "version": reply["version"], "file": reply["file"], "sha": head, "lastSync": crate::model::now(),
    })))
}

// ---------- sync after every saved version ----------

static LOCKS: Mutex<Option<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = Mutex::new(None);

fn project_lock(project: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut guard = LOCKS.lock().unwrap();
    guard
        .get_or_insert_with(HashMap::new)
        .entry(project.to_owned())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

/// Push the newest version of `project` when it is linked to GitHub. Runs in
/// the background after a version is saved; failures stay on the link row.
pub(crate) fn after_version(db: &Database, project: &str) {
    let db = db.clone();
    let project = project.to_owned();
    tokio::spawn(async move {
        let _ = auto_push(&db, &project).await;
    });
}

async fn auto_push(db: &Database, project: &str) -> Outcome<()> {
    let lock = project_lock(project);
    let _held = lock.lock().await;
    let check = {
        let project = project.to_owned();
        db.transact(move |conn, _| {
            let Some(link) = link_row(conn, &project)? else {
                return Ok(None);
            };
            let Some((n, _, _)) = latest_version(conn, &project)? else {
                return Ok(None);
            };
            if link.last_version.is_some_and(|v| v >= n) && link.last_sha.is_some() {
                return Ok(None);
            }
            let owner: i64 = conn.query_row("SELECT owner FROM projects WHERE id=?1", [&project], |r| r.get(0))?;
            Ok(Some(owner))
        })
        .await?
    };
    let Some(user) = check else {
        return Ok(());
    };
    if let Ok(Err(e)) = push_latest(db, user, project).await {
        let project = project.to_owned();
        let _ = db.transact(move |conn, _| save_error(conn, &project, &e)).await;
    }
    Ok(())
}

#[cfg(test)]
#[path = "github_push_tests.rs"]
mod tests;
