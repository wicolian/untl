//! The project as files people read and change in the Code tab: the file tree
//! of one version, "Build and preview" and save, the whole Vite project as a
//! zip, and that zip back in. Path rules are the sandbox contract
//! (docs/sandbox.md), checked here before any build. The built page stays the
//! output the runtime serves; the files are what a version is.
use super::{
    Source, agent, derived,
    files::{self, Files, Project, TEMPLATE},
    sandbox::{Reply, Sandbox},
};
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    db::Database,
    members::{self, Role},
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::DefaultBodyLimit,
    extract::{Path, Query, State},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, io::Write};

const DAY_MS: i64 = 86_400_000;

/// Files outside src/ that make the export a project that runs with npm.
const PROJECT_FILES: [(&str, &str); 6] = [
    ("package.json", include_str!("../../sandbox/template/package.json")),
    ("package-lock.json", include_str!("../../sandbox/template/package-lock.json")),
    ("index.html", include_str!("../../sandbox/template/index.html")),
    ("tsconfig.json", include_str!("../../sandbox/template/tsconfig.json")),
    ("vite.config.ts", include_str!("../../sandbox/template/vite.config.ts")),
    ("components.json", include_str!("../../sandbox/template/components.json")),
];

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/projects/{id}/files", post(save))
        .route(
            "/api/projects/{id}/files/import",
            post(import).layer(DefaultBodyLimit::max(crate::import::MAX_ZIP_BYTES + 4096)),
        )
        .route("/api/projects/{id}/files/{n}", get(tree))
        .route("/api/projects/{id}/files/{n}/zip", get(zip_out))
        .route("/api/projects/{id}/files/{n}/manifest", get(manifest_out))
        .route("/api/build-template", get(template_file))
}

/// Viewers read the code; owners and builders change it.
fn can_edit(conn: &Connection, h: &HeaderMap) -> bool {
    members::access(conn, h).map(|a| a.role != Role::Viewer).unwrap_or(true)
}

struct Stored {
    title: String,
    app: Option<String>,
    file: String,
    source: Option<Source>,
}

fn stored_for(conn: &Connection, user: i64, id: &str, n: i64) -> Outcome<Stored> {
    let project = crate::projects::project_row(conn, user, id)?;
    let (file, source): (String, Option<String>) = conn
        .query_row(
            "SELECT file,source FROM project_versions WHERE project=?1 AND n=?2",
            params![id, n],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    Ok(Stored {
        title: project["title"].as_str().unwrap_or("App").to_owned(),
        app: project["app"].as_str().map(str::to_owned),
        file,
        source: source.and_then(|s| serde_json::from_str(&s).ok()),
    })
}

fn stored(conn: &Connection, h: &HeaderMap, id: &str, n: i64) -> Outcome<(i64, Stored)> {
    let user = owner(conn, h)?;
    Ok((user, stored_for(conn, user, id, n)?))
}

/// The files a version exports: the template, the project files, the app's own
/// files, `untl.json` and a README. None for a one-page version, which has no
/// project files to push.
pub(crate) fn export_entries(
    conn: &Connection,
    user: i64,
    id: &str,
    n: i64,
    manifest_now: i64,
) -> Outcome<Option<(String, BTreeMap<String, String>)>> {
    let stored = stored_for(conn, user, id, n)?;
    let Some(source) = stored.source.as_ref() else {
        return Ok(None);
    };
    let own = own_files(source);
    let manifest = manifest(conn, user, &stored, manifest_now);
    let root = slug(&stored.title);
    let mut entries: BTreeMap<String, String> = TEMPLATE
        .iter()
        .map(|(p, t)| ((*p).to_owned(), (*t).to_owned()))
        .chain(PROJECT_FILES.iter().map(|(p, t)| ((*p).to_owned(), (*t).to_owned())))
        .collect();
    entries.extend(own);
    entries.insert("untl.json".into(), serde_json::to_string_pretty(&manifest)?);
    entries.insert("README.md".into(), readme(&stored.title));
    Ok(Some((root, entries)))
}

/// The app's own files of a version, with the made files filled in, so an old
/// version shows the same tree a new one stores.
fn own_files(source: &Source) -> Files {
    let mut files = Project::new(source.files.clone()).files;
    derived::restore(&mut files);
    files
}

async fn tree(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, n)): Path<(String, i64)>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let (_, stored) = stored(conn, &h, &id, n)?;
        let edit = can_edit(conn, &h);
        let template: Vec<Value> = TEMPLATE
            .iter()
            .map(|(path, text)| json!({"path": path, "bytes": text.len(), "locked": files::locked(path)}))
            .collect();
        Ok(Json(match stored.source {
            Some(source) => {
                let files = own_files(&source);
                let made: Vec<&str> =
                    [derived::BINDINGS, derived::ACTIONS].into_iter().filter(|p| derived::generated(&files, p)).collect();
                json!({"kind": "project", "n": n, "title": stored.title, "files": files, "made": made,
                    "template": template, "canEdit": edit})
            }
            // A one-page app: its page is the only file until chat turns it into a project.
            None => json!({"kind": "page", "n": n, "title": stored.title,
                "files": {"index.html": stored.file}, "made": [], "template": [], "canEdit": edit}),
        }))
    })
    .await
}

#[derive(Deserialize)]
struct TemplatePath {
    path: String,
}

async fn template_file(Query(q): Query<TemplatePath>) -> Outcome<Json<Value>> {
    let text = files::template(&q.path).ok_or_else(Error::missing)?;
    Ok(Json(json!({"path": q.path, "text": text, "locked": files::locked(&q.path)})))
}

/// Check every path and size with the sandbox rules, then add the made files.
fn checked(input: Files) -> Outcome<Files> {
    if input.is_empty() {
        return Err(Error::bad("Send the project files, starting with src/App.tsx."));
    }
    let mut project = Project::default();
    for (path, text) in &input {
        if derived::generated(&input, path) {
            continue;
        }
        project.write(path, text).map_err(Error::bad_text)?;
    }
    if !project.files.contains_key("src/App.tsx") {
        return Err(Error::bad("The project needs src/App.tsx. The app starts there."));
    }
    let mut files = project.files;
    derived::add(&mut files);
    Ok(files)
}

fn diagnostics(reply: &Reply) -> Value {
    json!(reply
        .diagnostics
        .iter()
        .map(|d| json!({"file": d.file, "line": d.line, "col": d.col, "message": d.message}))
        .collect::<Vec<_>>())
}

/// Build the files; on a pass, the page with the app's settings, ready to store.
async fn build(files: &Files, lock: &crate::packages::Lockfile, sandbox: &Sandbox) -> Outcome<Result<String, Value>> {
    let reply = sandbox
        .build(files, &lock.sandbox_packages())
        .await
        .map_err(|_| Error::bad("The build sandbox is not available. Try again in a moment."))?;
    if reply.ok {
        crate::vendor::store_all(&reply.vendor, lock, sandbox.vendor_ok())
            .map_err(|e| Error::bad_text(format!("The app built, but its vendor files could not be stored: {e}")))?;
    }
    let Some(html) = reply.html.as_deref().filter(|_| reply.ok) else {
        let log: String = reply.log.chars().rev().take(4000).collect::<Vec<_>>().into_iter().rev().collect();
        return Ok(Err(json!({"ok": false, "diagnostics": diagnostics(&reply), "log": log,
            "error": reply.error})));
    };
    let settings = files.get("src/untl.json").map(String::as_str).unwrap_or("{\"title\":\"App\"}");
    match agent::assemble(html, Some(settings)) {
        Ok((_, file)) => Ok(Ok(file)),
        Err(reason) => Ok(Err(json!({"ok": false, "diagnostics": [{"file": "src/untl.json", "line": 1, "col": 1,
            "message": format!("src/untl.json: {reason}")}], "log": ""}))),
    }
}

fn source_json(files: Files, message: &str, packages: Value) -> Outcome<String> {
    Ok(serde_json::to_string(&Source {
        files,
        page: String::new(),
        prompt: String::new(),
        summary: message.to_owned(),
        answer: String::new(),
        plan: Vec::new(),
        needs: Value::Null,
        cannot: Vec::new(),
        packages,
    })?)
}

/// Build, and when it passes and `save` is set, store it as the next version.
async fn build_and_store(
    db: &Database,
    h: &HeaderMap,
    id: &str,
    files: Files,
    message: String,
    save: bool,
    sandbox: &Sandbox,
) -> Outcome<Json<Value>> {
    let (h2, project) = (h.clone(), id.to_owned());
    let packages = db
        .transact(move |conn, _| {
            let user = owner(conn, &h2)?;
            crate::projects::project_row(conn, user, &project)?;
            // Keep the project's pinned packages when its code is saved by hand.
            let source: Option<String> = conn
                .query_row(
                    "SELECT source FROM project_versions WHERE project=?1 AND source IS NOT NULL ORDER BY n DESC LIMIT 1",
                    [&project],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(source
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .map(|v| v["packages"].clone())
                .filter(|v| !v.is_null())
                .unwrap_or(Value::Null))
        })
        .await?;
    let lock = crate::packages::Lockfile::from_value(&packages);
    let file = match build(&files, &lock, sandbox).await? {
        Ok(file) => file,
        Err(failed) => return Ok(Json(failed)),
    };
    if !save {
        return Ok(Json(json!({"ok": true, "file": file, "files": files})));
    }
    let source = source_json(files.clone(), &message, packages)?;
    let (h2, project, page) = (h.clone(), id.to_owned(), file.clone());
    let version = db
        .transact(move |conn, now| {
            let user = owner(conn, &h2)?;
            crate::projects::project_row(conn, user, &project)?;
            crate::projects::insert_built(conn, &project, &page, Some(&source), &message, "You", now)
        })
        .await?;
    crate::github_push::after_version(db, id);
    Ok(Json(json!({"ok": true, "file": file, "files": files, "version": version})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    files: Files,
    #[serde(default)]
    message: String,
    /// False for "Build and preview": build only, store nothing.
    #[serde(default)]
    save: bool,
}

async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Save>,
) -> Outcome<Json<Value>> {
    let message = clean_message(&input.message, "Edited in Code")?;
    let files = checked(input.files)?;
    build_and_store(&db, &h, &id, files, message, input.save, &Sandbox::configured()).await
}

fn clean_message(text: &str, fallback: &str) -> Outcome<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > crate::projects::MAX_MESSAGE {
        return Err(Error::bad("Use a message of up to 120 characters."));
    }
    Ok(if line.is_empty() { fallback.to_owned() } else { line })
}

/// The folder in the zip that holds src/, wherever the zip put it.
fn src_root(paths: &[&String]) -> Option<String> {
    paths
        .iter()
        .filter_map(|p| p.strip_suffix("src/App.tsx"))
        .filter(|root| root.is_empty() || root.ends_with('/'))
        .min_by_key(|root| root.len())
        .map(str::to_owned)
}

/// The app's own files from an exported zip. Template files that are unchanged
/// are skipped; a changed locked file is refused, as the sandbox refuses it.
fn files_from_zip(archive: BTreeMap<String, Vec<u8>>) -> Outcome<Files> {
    let paths: Vec<&String> = archive.keys().collect();
    let root = src_root(&paths).ok_or_else(|| {
        Error::bad("The zip has no src/App.tsx. Download a project from the Code tab and import that zip.")
    })?;
    let mut own = Files::new();
    let mut refused = Vec::new();
    for (path, bytes) in archive {
        let Some(path) = path.strip_prefix(&root).filter(|p| p.starts_with("src/")) else {
            continue;
        };
        let text = String::from_utf8(bytes)
            .map_err(|_| Error::bad_text(format!("{path} is not UTF-8 text.")))?;
        if files::template(path).is_some_and(|t| t == text) {
            continue;
        }
        if files::locked(path) {
            refused.push(path.to_owned());
            continue;
        }
        own.insert(path.to_owned(), text);
    }
    if !refused.is_empty() {
        return Err(Error::bad_text(format!(
            "These files are locked and were changed: {}. Undo those changes, or make your own component in src/components/.",
            refused.join(", ")
        )));
    }
    Ok(own)
}

#[derive(Deserialize)]
struct ImportQuery {
    #[serde(default)]
    message: String,
}

async fn import(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<ImportQuery>,
    body: Bytes,
) -> Outcome<Json<Value>> {
    let message = clean_message(&q.message, "Imported a project zip")?;
    let files = checked(files_from_zip(crate::import::read_zip(&body)?)?)?;
    build_and_store(&db, &h, &id, files, message, true, &Sandbox::configured()).await
}

/// Import a project's files from GitHub as the next version, with the same
/// path and locked-file rules as a zip import.
pub(crate) async fn import_archive(
    db: &Database,
    h: &HeaderMap,
    id: &str,
    message: &str,
    archive: BTreeMap<String, Vec<u8>>,
) -> Outcome<Json<Value>> {
    let message = clean_message(message, "Pulled from GitHub")?;
    let files = checked(files_from_zip(archive)?)?;
    build_and_store(db, h, id, files, message, true, &Sandbox::configured()).await
}

fn slug(title: &str) -> String {
    let s: String = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if s.is_empty() { "app".into() } else { s.chars().take(60).collect() }
}

/// The app manifest (docs/manifest.md): the app's own when the project has an
/// app, otherwise one made from this version that `/api/import` accepts.
fn manifest(conn: &Connection, user: i64, stored: &Stored, now: i64) -> Value {
    if let Some(app) = &stored.app
        && let Ok(value) = crate::manifest::export(conn, user, app)
    {
        return value;
    }
    let settings: Value = stored
        .source
        .as_ref()
        .and_then(|s| s.files.get("src/untl.json"))
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or(Value::Null);
    let actions: Vec<Value> = settings["functions"]
        .as_object()
        .map(|f| {
            f.iter()
                .map(|(name, spec)| {
                    json!({"name": name, "label": spec["label"].as_str().unwrap_or(name),
                        "ownerOnly": spec["ownerOnly"].as_bool().unwrap_or(false),
                        "code": spec["code"].as_str().unwrap_or_default()})
                })
                .collect()
        })
        .unwrap_or_default();
    let html = appfile::parse(&stored.file).map(|p| p.html).unwrap_or_default();
    json!({"version": 1, "name": stored.title, "html": html, "data": [], "actions": actions,
        "roles": {"signIn": {"mode": "open"}}, "rowRule": {"mode": "all"},
        "until": {"kind": "date", "at": now + 30 * DAY_MS}})
}

fn readme(title: &str) -> String {
    format!(
        "# {title}\n\nAn Untl app, exported from the Code tab.\n\n```\nnpm ci\nnpm run build\n```\n\n\
`src/App.tsx` is where the app starts. `src/untl.json` holds its title, theme, tables and actions.\n\
`src/data/bindings.ts` and `src/actions.ts` are made from it on every save.\n\
`src/components/ui`, `src/kit` and `src/lib/untl.ts` are locked: Untl provides them.\n\n\
Outside Untl the app has no data: `window.untl` is set only when Untl runs it.\n\
To bring changes back, zip this folder and use Import zip in the Code tab.\n\
`untl.json` is the app manifest; `POST /api/import` makes a new app from it.\n"
    )
}

async fn zip_out(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, n)): Path<(String, i64)>,
) -> Outcome<Response> {
    let (name, bytes) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let (root, entries) = export_entries(conn, user, &id, n, now)?.ok_or_else(|| {
                Error::bad("This version is one HTML page, not a project. Download the file instead.")
            })?;
            let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            let broken = |_| Error::bad("The zip could not be made. Try again.");
            for (path, text) in entries {
                zip.start_file(format!("{root}/{path}"), options).map_err(broken)?;
                zip.write_all(text.as_bytes()).map_err(|_| Error::bad("The zip could not be made. Try again."))?;
            }
            let bytes = zip.finish().map_err(broken)?.into_inner();
            Ok((format!("{root}-v{n}.zip"), bytes))
        })
        .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_owned()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        bytes,
    )
        .into_response())
}

async fn manifest_out(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, n)): Path<(String, i64)>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let (user, stored) = stored(conn, &h, &id, n)?;
        Ok(Json(manifest(conn, user, &stored, now)))
    })
    .await
}

#[cfg(test)]
#[path = "project_files_tests.rs"]
mod tests;
