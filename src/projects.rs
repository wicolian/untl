//! Projects: a line of versions of one `.untl.html` file, restore, import,
//! release to a running app, a git bundle, and agent pull and push.
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    db::Database,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Built pages kept per project. Older versions keep only their sources.
const KEEP_BUILT: i64 = 3;
pub const MAX_VERSIONS: i64 = 60;
pub const MAX_PROJECT_BYTES: i64 = 2_000_000;
pub const MAX_OWNER_BYTES: i64 = 3_000_000;
pub const MAX_DRAFT_PROJECTS: i64 = 10;
pub const MAX_MESSAGE: usize = 120;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS projects(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            title TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
            bytes INTEGER NOT NULL DEFAULT 0, app TEXT, release INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS project_versions(
            project TEXT NOT NULL, n INTEGER NOT NULL, id TEXT NOT NULL,
            parent TEXT NOT NULL, message TEXT NOT NULL, author TEXT NOT NULL,
            at INTEGER NOT NULL, size INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 0,
            file TEXT NOT NULL, PRIMARY KEY(project,n));
        CREATE INDEX IF NOT EXISTS project_by_owner ON projects(owner,updated);
        CREATE TABLE IF NOT EXISTS project_messages(
            id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL,
            at INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL,
            author TEXT NOT NULL DEFAULT 'Nexus');
        CREATE INDEX IF NOT EXISTS project_messages_by_project ON project_messages(project,at);",
    )?;
    add_column(conn, "custom_apps", "release", "INTEGER NOT NULL DEFAULT 0")?;
    add_column(conn, "custom_apps", "project", "TEXT")?;
    add_column(conn, "projects", "live", "INTEGER NOT NULL DEFAULT 0")?;
    // The React project behind a built page. Missing for one-page apps.
    add_column(conn, "project_versions", "source", "TEXT")?;
    // Draft state that must survive a reload or reopen: the plan the person
    // is editing and the map sources they attached.
    add_column(conn, "projects", "plan", "TEXT")?;
    add_column(conn, "projects", "selection", "TEXT")?;
    Ok(())
}

fn add_column(conn: &Connection, table: &str, name: &str, kind: &str) -> Outcome<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !names.iter().any(|n| n == name) {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {name} {kind};"))?;
    }
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/projects", get(list).post(create))
        .route("/api/projects/draft", post(open_draft))
        .route("/api/projects/{id}/draft", post(save_draft))
        .route("/api/projects/{id}", get(show))
        .route("/api/projects/{id}/versions", post(add))
        .route("/api/projects/{id}/versions/{n}", get(version_file))
        .route("/api/projects/{id}/restore", post(restore))
        .route("/api/projects/{id}/import", post(import))
        .route("/api/projects/{id}/repo.bundle", get(bundle))
        .route("/api/apps/{id}/release", post(release_app))
        .route("/api/apps/{id}/project", post(app_project))
        .route("/api/agent/projects/{id}", get(agent_pull))
        .route("/api/agent/projects/{id}/push", post(agent_push))
}

/// Copy a workspace's drafts (projects, versions and chat messages) to another
/// owner in the same database. Used when an anonymous sandbox visitor signs up
/// in the same browser. An existing project id is left alone.
pub fn adopt(conn: &Connection, from: i64, to: i64) -> Outcome<usize> {
    adopt_between(conn, conn, from, to)
}

/// Copy drafts from one owner in `src` to another owner in `dst`. The two
/// connections may be the same database (local server) or separate workspace
/// databases (hosted sandbox to a new account). An existing project id is
/// left alone unless it belongs to `from` in the same database.
pub fn adopt_between(
    src: &Connection,
    dst: &Connection,
    from: i64,
    to: i64,
) -> Outcome<usize> {
    let mut q = src.prepare(
        "SELECT id,title,created,updated,bytes,app,release,live,plan,selection FROM projects WHERE owner=?1",
    )?;
    let rows = q
        .query_map([from], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut copied = 0;
    for (id, title, created, updated, bytes, app, release, live, plan, selection) in rows {
        let exists: bool = dst.query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1)",
            [&id],
            |r| r.get(0),
        )?;
        if exists {
            // Same database: move the draft to the new owner.
            let owner: Option<i64> = dst
                .query_row("SELECT owner FROM projects WHERE id=?1", [&id], |r| r.get(0))
                .optional()?;
            if owner == Some(from) {
                dst.execute(
                    "UPDATE projects SET owner=?1 WHERE id=?2 AND owner=?3",
                    params![to, id, from],
                )?;
                copied += 1;
            }
            continue;
        }
        // Only the draft moves: a published app, its release and live version
        // stay with the workspace that owns the app.
        let _ = (app, release, live);
        dst.execute(
            "INSERT INTO projects(id,owner,title,created,updated,bytes,app,release,live,plan,selection)
             VALUES(?1,?2,?3,?4,?5,?6,NULL,0,0,?7,?8)",
            params![id, to, title, created, updated, bytes, plan, selection],
        )?;
        let mut versions = src.prepare(
            "SELECT n,id,parent,message,author,at,size,released,file,source
             FROM project_versions WHERE project=?1 ORDER BY n",
        )?;
        let list = versions
            .query_map([&id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<String>>(9)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (n, vid, parent, message, author, at, size, _released, file, source) in list {
            dst.execute(
                "INSERT INTO project_versions(project,n,id,parent,message,author,at,size,released,file,source)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?10)",
                params![id, n, vid, parent, message, author, at, size, file, source],
            )?;
        }
        let mut messages = src.prepare(
            "SELECT at,question,answer,author FROM project_messages WHERE project=?1 ORDER BY id",
        )?;
        let list = messages
            .query_map([&id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (at, question, answer, author) in list {
            dst.execute(
                "INSERT INTO project_messages(project,at,question,answer,author)
                 VALUES(?1,?2,?3,?4,?5)",
                params![id, at, question, answer, author],
            )?;
        }
        copied += 1;
    }
    Ok(copied)
}

fn clean_message(text: &str, fallback: &str) -> Outcome<String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(fallback.to_owned());
    }
    if text.chars().count() > MAX_MESSAGE {
        return Err(Error::bad("Keep the version message to 120 characters."));
    }
    Ok(text.to_owned())
}

fn clean_author(author: &str) -> String {
    match author.trim() {
        "Nexus" => "Nexus".into(),
        "You" | "" => "You".into(),
        other => {
            let name: String = other.chars().take(40).collect();
            if let Some(rest) = name.strip_prefix("Agent") {
                let rest = rest.trim();
                if rest.is_empty() {
                    "Agent".into()
                } else {
                    format!("Agent {}", rest.chars().take(32).collect::<String>())
                }
            } else {
                "You".into()
            }
        }
    }
}

fn hash_version(parent: &str, file: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(parent.as_bytes());
    hasher.update(file.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(crate) fn project_row(conn: &Connection, owner_id: i64, id: &str) -> Outcome<Value> {
    conn.query_row(
        "SELECT id,title,created,updated,bytes,app,release,plan,selection FROM projects WHERE id=?1 AND owner=?2",
        params![id, owner_id],
        |r| {
            let plan: Option<String> = r.get(7)?;
            let selection: Option<String> = r.get(8)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "title": r.get::<_, String>(1)?,
                "created": r.get::<_, i64>(2)?,
                "updated": r.get::<_, i64>(3)?,
                "bytes": r.get::<_, i64>(4)?,
                "app": r.get::<_, Option<String>>(5)?,
                "release": r.get::<_, i64>(6)?,
                "plan": plan.and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(Value::Null),
                "selection": selection.and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(Value::Null),
            }))
        },
    )
    .optional()?
    .ok_or_else(Error::missing)
}

fn version_row(conn: &Connection, project: &str, n: i64) -> Outcome<Value> {
    conn.query_row(
        "SELECT v.n,v.id,v.parent,v.message,v.author,v.at,v.size,v.released,(v.n = p.live)
         FROM project_versions v JOIN projects p ON p.id=v.project
         WHERE v.project=?1 AND v.n=?2",
        params![project, n],
        |r| {
            Ok(json!({
                "n": r.get::<_, i64>(0)?,
                "id": r.get::<_, String>(1)?,
                "parent": r.get::<_, String>(2)?,
                "message": r.get::<_, String>(3)?,
                "author": r.get::<_, String>(4)?,
                "at": r.get::<_, i64>(5)?,
                "size": r.get::<_, i64>(6)?,
                "released": r.get::<_, i64>(7)? != 0,
                "live": r.get::<_, bool>(8)?,
            }))
        },
    )
    .optional()?
    .ok_or_else(Error::missing)
}

fn version_rows(conn: &Connection, id: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT v.n,v.id,v.parent,v.message,v.author,v.at,v.size,v.released,(v.n = p.live),
                CASE WHEN v.author='Nexus' AND v.source IS NOT NULL THEN json_object(
                    'summary',json_extract(v.source,'$.summary'),'plan',json_extract(v.source,'$.plan'),
                    'needs',json_extract(v.source,'$.needs'),'cannot',json_extract(v.source,'$.cannot'),
                    'answer',json_extract(v.source,'$.answer')) END
         FROM project_versions v JOIN projects p ON p.id=v.project
         WHERE v.project=?1 ORDER BY v.n ASC",
    )?;
    let rows = stmt
        .query_map([id], |r| {
            Ok(json!({
                "n": r.get::<_, i64>(0)?,
                "id": r.get::<_, String>(1)?,
                "parent": r.get::<_, String>(2)?,
                "message": r.get::<_, String>(3)?,
                "author": r.get::<_, String>(4)?,
                "at": r.get::<_, i64>(5)?,
                "size": r.get::<_, i64>(6)?,
                "released": r.get::<_, i64>(7)? != 0,
                "live": r.get::<_, bool>(8)?,
                "said": r.get::<_, Option<String>>(9)?
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok()),
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Chat turns that were only a question and an answer, with no version.
pub(crate) fn message_rows(conn: &Connection, project: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT id,at,question,answer,author FROM project_messages WHERE project=?1 ORDER BY at ASC, id ASC",
    )?;
    let rows = stmt
        .query_map([project], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "at": r.get::<_, i64>(1)?,
                "question": r.get::<_, String>(2)?,
                "answer": r.get::<_, String>(3)?,
                "author": r.get::<_, String>(4)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Save a question and its answer as a chat message on the project. No version is made.
pub(crate) fn insert_message(
    conn: &Connection,
    project: &str,
    question: &str,
    answer: &str,
    author: &str,
    now: i64,
) -> Outcome<Value> {
    let question: String = question.trim().chars().take(1000).collect();
    let answer: String = answer.trim().chars().take(6000).collect();
    if answer.is_empty() {
        return Err(Error::bad("The answer came back empty. Try asking again."));
    }
    conn.execute(
        "INSERT INTO project_messages(project,at,question,answer,author) VALUES(?1,?2,?3,?4,?5)",
        params![project, now, question, answer, author],
    )?;
    let id = conn.last_insert_rowid();
    conn.execute(
        "DELETE FROM project_messages WHERE project=?1 AND id NOT IN
            (SELECT id FROM project_messages WHERE project=?1 ORDER BY at DESC, id DESC LIMIT 60)",
        [project],
    )?;
    conn.execute("UPDATE projects SET updated=?1 WHERE id=?2", params![now, project])?;
    Ok(json!({"id": id, "at": now, "question": question, "answer": answer, "author": author}))
}

pub(crate) fn insert_version(
    conn: &Connection,
    project: &str,
    file: &str,
    message: &str,
    author: &str,
    now: i64,
) -> Outcome<Value> {
    insert_built(conn, project, file, None, message, author, now)
}

/// The sources this page was built from, in this project or another one of the
/// same owner (an app launched from a draft gets its own project). None when
/// the page was edited by hand.
fn carried_source(conn: &Connection, project: &str, parts: &appfile::Parts) -> Outcome<Option<String>> {
    let source: Option<String> = conn
        .query_row(
            "SELECT v.source FROM project_versions v JOIN projects p ON p.id=v.project
             WHERE p.owner=(SELECT owner FROM projects WHERE id=?1) AND v.source IS NOT NULL
               AND json_extract(v.source,'$.page')=?2
             ORDER BY v.project=?1 DESC, v.at DESC, v.n DESC LIMIT 1",
            params![project, crate::builder::page(&parts.html)],
            |r| r.get(0),
        )
        .optional()?;
    Ok(source.and_then(|source| crate::builder::with_new_settings(&source, parts)))
}

/// Keep the sources of an old version and drop its built page. It is built
/// again when somebody opens or restores it.
fn thin(conn: &Connection, project: Option<&str>, owner: i64) -> Outcome<Option<i64>> {
    let row: Option<(String, i64, i64, i64)> = conn
        .query_row(
            "SELECT v.project,v.n,v.size,LENGTH(CAST(v.source AS BLOB)) FROM project_versions v JOIN projects p ON p.id=v.project
             WHERE p.owner=?1 AND (?2 IS NULL OR v.project=?2) AND v.source IS NOT NULL AND v.file<>''
               AND v.n < (SELECT MAX(n) FROM project_versions WHERE project=v.project)
             ORDER BY v.at ASC, v.rowid ASC LIMIT 1",
            params![owner, project],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((id, n, size, kept)) = row else {
        return Ok(None);
    };
    conn.execute(
        "UPDATE project_versions SET file='',size=?1 WHERE project=?2 AND n=?3",
        params![kept, id, n],
    )?;
    conn.execute(
        "UPDATE projects SET bytes=MAX(0,bytes-?1) WHERE id=?2",
        params![size - kept, id],
    )?;
    Ok(Some(size - kept))
}

pub(crate) fn insert_built(
    conn: &Connection,
    project: &str,
    file: &str,
    source: Option<&str>,
    message: &str,
    author: &str,
    now: i64,
) -> Outcome<Value> {
    let parts = appfile::parse(file)?;
    let normalized = appfile::write(&parts);
    if normalized.len() > appfile::MAX_FILE_BYTES {
        return Err(Error::bad("The app file is over 345 KB."));
    }
    let source = match source {
        Some(source) => Some(crate::builder::with_page(source, &parts.html)?),
        None => carried_source(conn, project, &parts)?,
    };
    let last: Option<(i64, String)> = conn
        .query_row(
            "SELECT n,id FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
            [project],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (n, parent) = match last {
        Some((n, id)) => (n + 1, id),
        None => (1, String::new()),
    };
    let id = hash_version(&parent, &normalized);
    let size = (normalized.len() + source.as_deref().map_or(0, str::len)) as i64;
    let owner: i64 = conn.query_row(
        "SELECT owner FROM projects WHERE id=?1",
        [project],
        |r| r.get(0),
    )?;
    // Owner-wide 3 MB cap: drop the oldest unreleased versions first, never a
    // released version and never the latest version of a project linked to an app.
    let mut total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(v.size),0) FROM project_versions v JOIN projects p ON p.id=v.project WHERE p.owner=?1",
        [owner],
        |r| r.get(0),
    )?;
    while total + size > MAX_OWNER_BYTES {
        if let Some(saved) = thin(conn, None, owner)? {
            total -= saved;
            continue;
        }
        let oldest: Option<(String, i64, i64)> = conn
            .query_row(
                "SELECT v.project,v.n,v.size FROM project_versions v JOIN projects p ON p.id=v.project
                 WHERE p.owner=?1 AND v.released=0
                   AND NOT (p.app IS NOT NULL AND v.n = (SELECT MAX(n) FROM project_versions WHERE project=v.project))
                 ORDER BY v.at ASC, v.rowid ASC LIMIT 1",
                [owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((old_project, old_n, old_size)) = oldest else {
            return Err(Error::bad(
                "This workspace keeps 3 MB of project files. Release or remove an old version first.",
            ));
        };
        conn.execute(
            "DELETE FROM project_versions WHERE project=?1 AND n=?2",
            params![old_project, old_n],
        )?;
        conn.execute(
            "UPDATE projects SET bytes=MAX(0,bytes-?1) WHERE id=?2",
            params![old_size, old_project],
        )?;
        total -= old_size;
    }
    conn.execute(
        "INSERT INTO project_versions(project,n,id,parent,message,author,at,size,released,file,source)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?10)",
        params![project, n, id, parent, message, author, now, size, normalized, source],
    )?;
    // A built project page is about 200 KB and the hosted Studio reads the whole
    // workspace on every request, so only the newest few keep their page.
    while conn.query_row(
        "SELECT COUNT(*) FROM project_versions WHERE project=?1 AND source IS NOT NULL AND file<>''",
        [project],
        |r| r.get::<_, i64>(0),
    )? > KEEP_BUILT
        && thin(conn, Some(project), owner)?.is_some()
    {}
    let mut bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(size),0) FROM project_versions WHERE project=?1",
        [project],
        |r| r.get(0),
    )?;
    let mut count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_versions WHERE project=?1",
        [project],
        |r| r.get(0),
    )?;
    while count > MAX_VERSIONS || bytes > MAX_PROJECT_BYTES {
        if count <= MAX_VERSIONS
            && let Some(saved) = thin(conn, Some(project), owner)?
        {
            bytes -= saved;
            continue;
        }
        let oldest: Option<(i64, i64)> = conn
            .query_row(
                "SELECT n,size FROM project_versions WHERE project=?1 AND released=0 AND n<?2 ORDER BY n ASC LIMIT 1",
                params![project, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((old_n, old_size)) = oldest else {
            return Err(Error::bad(
                "This project keeps 60 versions or 2 MB of files. Release or remove an old version first.",
            ));
        };
        conn.execute(
            "DELETE FROM project_versions WHERE project=?1 AND n=?2",
            params![project, old_n],
        )?;
        bytes -= old_size;
        count -= 1;
    }
    conn.execute(
        "UPDATE projects SET title=?1,updated=?2,bytes=?3 WHERE id=?4",
        params![parts.title, now, bytes, project],
    )?;
    Ok(json!({
        "n": n, "id": id, "parent": parent, "message": message, "author": author,
        "at": now, "size": size, "released": false, "live": false,
    }))
}

fn latest_file(conn: &Connection, project: &str) -> Outcome<(i64, String)> {
    conn.query_row(
        "SELECT n,file FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
        [project],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or_else(Error::missing)
}

fn starter(title: &str) -> String {
    let safe: String = title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let html = format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>{safe}</title>\n</head>\n<body>\n<h1>{safe}</h1>\n</body>\n</html>"
    );
    appfile::write(&appfile::Parts {
        title: title.to_owned(),
        html,
        server: String::new(),
        steps: json!([]),
        ai_limit: crate::steps::DEFAULT_AI_LIMIT,
        theme: None,
        assistant: None,
        embed: None,
        ..Default::default()
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    author: String,
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let mut stmt = conn.prepare(
            "SELECT p.id,p.title,p.created,p.updated,p.bytes,p.app,p.release,
                (SELECT COUNT(*) FROM project_versions v WHERE v.project=p.id),
                (SELECT n FROM project_versions v WHERE v.project=p.id ORDER BY n DESC LIMIT 1),
                (SELECT message FROM project_versions v WHERE v.project=p.id ORDER BY n DESC LIMIT 1),
                (SELECT author FROM project_versions v WHERE v.project=p.id ORDER BY n DESC LIMIT 1),
                (SELECT at FROM project_versions v WHERE v.project=p.id ORDER BY n DESC LIMIT 1),
                p.plan IS NOT NULL
             FROM projects p WHERE p.owner=?1 ORDER BY p.updated DESC",
        )?;
        let projects = stmt
            .query_map([user], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "title": r.get::<_, String>(1)?,
                    "created": r.get::<_, i64>(2)?,
                    "updated": r.get::<_, i64>(3)?,
                    "bytes": r.get::<_, i64>(4)?,
                    "app": r.get::<_, Option<String>>(5)?,
                    "release": r.get::<_, i64>(6)?,
                    "versions": r.get::<_, i64>(7)?,
                    "latest": {
                        "n": r.get::<_, Option<i64>>(8)?,
                        "message": r.get::<_, Option<String>>(9)?,
                        "author": r.get::<_, Option<String>>(10)?,
                        "at": r.get::<_, Option<i64>>(11)?,
                    },
                    "hasPlan": r.get::<_, bool>(12)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"projects": projects})))
    })
    .await
}

/// Keep at most 10 projects that never became an app; drop the oldest.
fn prune_drafts(conn: &Connection, user: i64) -> Outcome<()> {
    while conn.query_row(
        "SELECT COUNT(*) FROM projects WHERE owner=?1 AND app IS NULL",
        [user],
        |r| r.get::<_, i64>(0),
    )? >= MAX_DRAFT_PROJECTS
    {
        let oldest: Option<String> = conn
            .query_row(
                "SELECT id FROM projects WHERE owner=?1 AND app IS NULL ORDER BY updated ASC, created ASC, id ASC LIMIT 1",
                [user],
                |r| r.get(0),
            )
            .optional()?;
        let Some(oldest) = oldest else { break };
        conn.execute("DELETE FROM project_versions WHERE project=?1", [&oldest])?;
        conn.execute("DELETE FROM project_messages WHERE project=?1", [&oldest])?;
        // A draft's map object grant goes with it.
        conn.execute("DELETE FROM map_caps WHERE app=?1 AND owner=?2", params![oldest, user])?;
        conn.execute(
            "DELETE FROM projects WHERE id=?1 AND owner=?2",
            params![oldest, user],
        )?;
    }
    Ok(())
}

pub(crate) fn new_project(
    conn: &Connection,
    user: i64,
    title: &str,
    file: &str,
    message: &str,
    author: &str,
    now: i64,
) -> Outcome<(String, Value)> {
    new_built(conn, user, title, file, None, message, author, now)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn new_built(
    conn: &Connection,
    user: i64,
    title: &str,
    file: &str,
    source: Option<&str>,
    message: &str,
    author: &str,
    now: i64,
) -> Outcome<(String, Value)> {
    // Validate before creating the row so a bad file never leaves an empty project.
    appfile::parse(file)?;
    prune_drafts(conn, user)?;
    let id = crate::model::token();
    conn.execute(
        "INSERT INTO projects(id,owner,title,created,updated) VALUES(?1,?2,?3,?4,?4)",
        params![id, user, title, now],
    )?;
    let version = insert_built(conn, &id, file, source, message, author, now)?;
    Ok((id, version))
}

async fn create(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Create>,
) -> Outcome<Json<Value>> {
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("Untitled app")
        .chars()
        .take(appfile::MAX_TITLE)
        .collect::<String>();
    let file = input.file.unwrap_or_else(|| starter(&title));
    let message = input.message.unwrap_or_else(|| "Created".into());
    let author = clean_author(&input.author);
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let message = clean_message(&message, "Created")?;
        let (id, version) = new_project(conn, user, &title, &file, &message, &author, now)?;
        Ok(Json(json!({
            "project": project_row(conn, user, &id)?,
            "version": version,
        })))
    })
    .await
}

/// The largest plan and attached-source list kept with a draft.
const MAX_DRAFT_JSON: usize = 64_000;

fn checked_plan(value: &Value) -> Outcome<String> {
    if !value.is_object() {
        return Err(Error::bad("The plan must be a JSON object."));
    }
    let text = serde_json::to_string(value).map_err(|_| Error::bad("The plan could not be saved."))?;
    if text.len() > MAX_DRAFT_JSON {
        return Err(Error::bad("The plan is too large to keep with the draft."));
    }
    Ok(text)
}

fn checked_selection(value: &Value) -> Outcome<String> {
    let list = value
        .as_array()
        .ok_or_else(|| Error::bad("Attached sources must be a list."))?;
    if list.len() > 50 {
        return Err(Error::bad("Too many sources are attached to this draft."));
    }
    for item in list {
        let id = item["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 200);
        let fields = item["fields"].as_array().filter(|f| {
            f.len() <= 500 && f.iter().all(|name| name.as_str().is_some_and(|n| n.len() <= 200))
        });
        if id.is_none() || fields.is_none() {
            return Err(Error::bad("Attached sources have the wrong shape."));
        }
    }
    let text = serde_json::to_string(list).map_err(|_| Error::bad("The attached sources could not be saved."))?;
    if text.len() > MAX_DRAFT_JSON {
        return Err(Error::bad("The attached sources are too large to keep with the draft."));
    }
    Ok(text)
}

fn draft_title(given: Option<&str>, plan: &Value) -> String {
    let raw = given
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .or_else(|| plan["purpose"].as_str().map(str::trim).filter(|t| !t.is_empty()))
        .unwrap_or("Untitled app");
    let short: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    short.chars().take(appfile::MAX_TITLE).collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenDraft {
    plan: Value,
    #[serde(default)]
    selection: Value,
    #[serde(default)]
    title: Option<String>,
}

/// Start a draft from a plan, before any build: the plan and attached sources
/// are saved with a project row so a reload or reopen keeps them.
async fn open_draft(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<OpenDraft>,
) -> Outcome<Json<Value>> {
    let plan = checked_plan(&input.plan)?;
    let selection = if input.selection.is_null() {
        "[]".to_owned()
    } else {
        checked_selection(&input.selection)?
    };
    let title = draft_title(input.title.as_deref(), &input.plan);
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        prune_drafts(conn, user)?;
        let id = crate::model::token();
        conn.execute(
            "INSERT INTO projects(id,owner,title,created,updated,bytes,app,release,plan,selection)
             VALUES(?1,?2,?3,?4,?4,0,NULL,0,?5,?6)",
            params![id, user, title, now, plan, selection],
        )?;
        Ok(Json(json!({"project": project_row(conn, user, &id)?})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveDraft {
    #[serde(default)]
    plan: Option<Value>,
    #[serde(default)]
    selection: Option<Value>,
    #[serde(default)]
    title: Option<String>,
}

/// Save the plan and attached sources on an existing draft.
async fn save_draft(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<SaveDraft>,
) -> Outcome<Json<Value>> {
    let plan = match &input.plan {
        Some(Value::Null) | None => None,
        Some(value) => Some(checked_plan(value)?),
    };
    let selection = match &input.selection {
        Some(Value::Null) | None => None,
        Some(value) => Some(checked_selection(value)?),
    };
    let title = input
        .title
        .as_deref()
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(appfile::MAX_TITLE).collect::<String>());
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        project_row(conn, user, &id)?;
        conn.execute(
            "UPDATE projects SET plan=COALESCE(?1, plan), selection=COALESCE(?2, selection),
                title=COALESCE(?3, title), updated=?4 WHERE id=?5 AND owner=?6",
            params![plan, selection, title, now, id, user],
        )?;
        Ok(Json(json!({"project": project_row(conn, user, &id)?})))
    })
    .await
}

async fn show(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let project = project_row(conn, user, &id)?;
        let versions = version_rows(conn, &id)?;
        let messages = message_rows(conn, &id)?;
        let plan = project["plan"].clone();
        let selection = project["selection"].clone();
        Ok(Json(json!({
            "project": project, "versions": versions, "messages": messages,
            "plan": plan, "selection": selection,
        })))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Add {
    file: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    author: String,
}

async fn add(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Add>,
) -> Outcome<Json<Value>> {
    let hook = id.clone();
    let reply = db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        project_row(conn, user, &id)?;
        let message = clean_message(&input.message, "Saved in Code")?;
        let author = clean_author(&input.author);
        let parts = appfile::parse(&input.file)?;
        let normalized = appfile::write(&parts);
        if normalized.len() > appfile::MAX_FILE_BYTES {
            return Err(Error::bad("The app file is over 345 KB."));
        }
        let latest: Option<(i64, String)> = conn
            .query_row(
                "SELECT n,file FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((n, file)) = latest
            && file == normalized
        {
            let version = version_row(conn, &id, n)?;
            return Ok(Json(
                json!({"project": project_row(conn, user, &id)?, "version": version}),
            ));
        }
        let version = insert_version(conn, &id, &normalized, &message, &author, now)?;
        Ok(Json(json!({"project": project_row(conn, user, &id)?, "version": version})))
    })
    .await?;
    crate::github_push::after_version(&db, &hook);
    Ok(reply)
}

async fn version_file(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, n)): Path<(String, i64)>,
) -> Outcome<Json<Value>> {
    fill(&db, &h, &id, n).await?;
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        project_row(conn, user, &id)?;
        let row = conn
            .query_row(
                "SELECT n,id,parent,message,author,at,size,released,file,source FROM project_versions WHERE project=?1 AND n=?2",
                params![id, n],
                |r| {
                    Ok(json!({
                        "n": r.get::<_, i64>(0)?,
                        "id": r.get::<_, String>(1)?,
                        "parent": r.get::<_, String>(2)?,
                        "message": r.get::<_, String>(3)?,
                        "author": r.get::<_, String>(4)?,
                        "at": r.get::<_, i64>(5)?,
                        "size": r.get::<_, i64>(6)?,
                        "released": r.get::<_, i64>(7)? != 0,
                        "file": r.get::<_, String>(8)?,
                        "source": r.get::<_, Option<String>>(9)?
                            .and_then(|s| serde_json::from_str::<Value>(&s).ok()),
                    }))
                },
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        Ok(Json(row))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    n: i64,
    #[serde(default)]
    message: Option<String>,
}

async fn restore(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Restore>,
) -> Outcome<Json<Value>> {
    fill(&db, &h, &id, input.n).await?;
    let hook = id.clone();
    let reply = db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        project_row(conn, user, &id)?;
        let (file, source): (String, Option<String>) = conn
            .query_row(
                "SELECT file,source FROM project_versions WHERE project=?1 AND n=?2",
                params![id, input.n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        let fallback = format!("Restored version {}", input.n);
        let message = clean_message(input.message.as_deref().unwrap_or(""), &fallback)?;
        let version = insert_built(conn, &id, &file, source.as_deref(), &message, "You", now)?;
        Ok(Json(json!({"project": project_row(conn, user, &id)?, "version": version})))
    })
    .await?;
    crate::github_push::after_version(&db, &hook);
    Ok(reply)
}

/// Build the page of an old version again when only its sources were kept.
async fn fill(db: &Database, h: &HeaderMap, id: &str, n: i64) -> Outcome<()> {
    let (h, project) = (h.clone(), id.to_owned());
    let source: Option<String> = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            project_row(conn, user, &project)?;
            Ok(conn
                .query_row(
                    "SELECT source FROM project_versions WHERE project=?1 AND n=?2 AND file=''",
                    params![project, n],
                    |r| r.get(0),
                )
                .optional()?
                .flatten())
        })
        .await?;
    let Some(source) = source else {
        return Ok(());
    };
    let file = crate::builder::rebuild(&source).await?;
    let project = id.to_owned();
    db.transact(move |conn, _| {
        let grown = file.len() as i64;
        if conn.execute(
            "UPDATE project_versions SET file=?1,size=size+?2 WHERE project=?3 AND n=?4 AND file=''",
            params![file, grown, project, n],
        )? == 1
        {
            conn.execute("UPDATE projects SET bytes=bytes+?1 WHERE id=?2", params![grown, project])?;
        }
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    file: String,
    #[serde(default)]
    message: Option<String>,
}

async fn import(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Import>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        project_row(conn, user, &id)?;
        let message = clean_message(input.message.as_deref().unwrap_or(""), "Imported file")?;
        let version = insert_version(conn, &id, &input.file, &message, "You", now)?;
        Ok(Json(json!({"project": project_row(conn, user, &id)?, "version": version})))
    })
    .await
}

fn live_file(conn: &Connection, project: &str) -> Outcome<Option<String>> {
    let live: i64 = conn.query_row(
        "SELECT live FROM projects WHERE id=?1",
        [project],
        |r| r.get(0),
    )?;
    let n: i64 = if live > 0 {
        live
    } else {
        conn.query_row(
            "SELECT COALESCE(MAX(n),0) FROM project_versions WHERE project=?1",
            [project],
            |r| r.get(0),
        )?
    };
    if n == 0 {
        return Ok(None);
    }
    Ok(conn
        .query_row(
            "SELECT file FROM project_versions WHERE project=?1 AND n=?2",
            params![project, n],
            |r| r.get::<_, String>(0),
        )
        .optional()?)
}

/// Build a project for an app that has none yet, from what is stored on it.
async fn app_project(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let (title, html, snapshot, project, release): (
            String,
            String,
            String,
            Option<String>,
            i64,
        ) = conn
            .query_row(
                "SELECT title,html,snapshot,project,release FROM custom_apps WHERE id=?1 AND owner=?2",
                params![id, user],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if let Some(project) = project
            && conn
                .query_row(
                    "SELECT 1 FROM projects WHERE id=?1 AND owner=?2",
                    params![project, user],
                    |_| Ok(()),
                )
                .optional()?
                .is_some()
        {
            return Ok(Json(json!({
                "project": project_row(conn, user, &project)?,
                "versions": version_rows(conn, &project)?,
                "messages": message_rows(conn, &project)?,
                "file": live_file(conn, &project)?,
            })));
        }
        let snap: Value = serde_json::from_str(&snapshot).unwrap_or_else(|_| json!({}));
        let parsed = appfile::parse(&html).ok();
        let theme = parsed.as_ref().and_then(|p| p.theme.clone()).or_else(|| {
            snap.get("theme")
                .cloned()
                .and_then(|v| serde_json::from_value::<appfile::Theme>(v).ok())
        });
        let server = snap["server"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                crate::cloud::deployment(conn, &id)
                    .ok()
                    .flatten()
                    .map(|(_, s, _)| s)
            })
            .unwrap_or_default();
        let (steps, ai_limit) = conn
            .query_row(
                "SELECT steps,ai_limit FROM live_apps WHERE app=?1",
                [&id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
            .map(|(s, l)| {
                (
                    serde_json::from_str(&s).unwrap_or_else(|_| json!([])),
                    l,
                )
            })
            .unwrap_or((json!([]), crate::steps::DEFAULT_AI_LIMIT));
        let (assistant, embed) = crate::assist::load(conn, &id)?;
        let parts = appfile::Parts {
            title: title.clone(),
            html: appfile::strip_blocks(&html),
            server,
            steps,
            ai_limit,
            theme,
            assistant,
            embed,
            ..Default::default()
        };
        let file = appfile::write(&parts);
        let (project_id, version) =
            new_project(conn, user, &title, &file, "From running app", "You", now)?;
        let n = version["n"].as_i64().ok_or_else(Error::internal)?;
        conn.execute(
            "UPDATE project_versions SET released=1 WHERE project=?1 AND n=?2",
            params![project_id, n],
        )?;
        conn.execute(
            "UPDATE projects SET app=?1,release=?2,live=?3,updated=?4 WHERE id=?5",
            params![id, release, n, now, project_id],
        )?;
        conn.execute(
            "UPDATE custom_apps SET project=?1 WHERE id=?2 AND owner=?3",
            params![project_id, id, user],
        )?;
        Ok(Json(json!({
            "project": project_row(conn, user, &project_id)?,
            "versions": version_rows(conn, &project_id)?,
            "messages": message_rows(conn, &project_id)?,
            "file": file,
        })))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    project: String,
    version: i64,
}

fn refusal() -> Error {
    Error::bad("Close this app and launch the new version.")
}

async fn release_app(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Release>,
) -> Outcome<Json<Value>> {
    let user = db.transact({
        let h = h.clone();
        move |conn, _| owner(conn, &h)
    }).await?;
    fill(&db, &h, &input.project, input.version).await?;
    crate::cloud::sync(&db, user, &id, false).await?;
    let ident = id.clone();
    let target = id.clone();
    let project_id = input.project.clone();
    let ruled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let ruled_tx = ruled.clone();
    let (release, hosted, snapshot_patch, steps, ai_limit, assistant_value, embed_value, new_snapshot, new_title, new_html, sent_bindings) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            project_row(conn, user, &input.project)?;
            let file: String = conn
                .query_row(
                    "SELECT file FROM project_versions WHERE project=?1 AND n=?2",
                    params![input.project, input.version],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            let (_html, snapshot, old_release): (String, String, i64) = conn
                .query_row(
                    "SELECT html,snapshot,release FROM custom_apps WHERE id=?1 AND owner=?2 AND closed IS NULL",
                    params![ident, user],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or_else(Error::gone)?;
            if now >= conn
                .query_row("SELECT deadline FROM custom_apps WHERE id=?1", [&ident], |r| r.get::<_, i64>(0))?
            {
                return Err(Error::gone());
            }
            let mut snap: Value = serde_json::from_str(&snapshot)?;
            if snap["accessPlan"].is_object() {
                return Err(refusal());
            }
            let parts = appfile::parse(&file)?;
            crate::tables::preflight(&crate::tables::functions_from(&parts.functions)?)?;
            // A release that binds a table gets the page's default rule, read
            // from the stored version file, unless the app has a rule already.
            if crate::rows::rule_of(conn, &ident)?.is_none()
                && let Some(rule) = crate::apps::default_rule(
                    &parts.html,
                    &crate::tables::schema_from(&parts.tables).unwrap_or_default(),
                )
            {
                crate::rows::store_rule(conn, user, &ident, Some(&rule), now)?;
                ruled_tx.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            let deployed_server = crate::cloud::deployment(conn, &ident)?
                .map(|(_, server, _)| server)
                .unwrap_or_default();
            let old_server = snap["server"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(&deployed_server)
                .to_owned();
            if old_server != parts.server && (!old_server.is_empty() || !parts.server.is_empty()) {
                return Err(refusal());
            }
            let steps = parts.steps.clone();
            let ai_limit = parts.ai_limit;
            let guest = appfile::guest_html(&parts);
            snap["title"] = json!(parts.title);
            snap["html"] = json!(guest);
            snap["server"] = json!(parts.server);
            for (key, value) in [("tables", &parts.tables), ("functions", &parts.functions)] {
                if value.is_object() {
                    snap[key] = value.clone();
                } else if let Some(map) = snap.as_object_mut() {
                    map.remove(key);
                }
            }
            if let Some(theme) = &parts.theme {
                snap["theme"] = json!(theme);
            } else {
                snap.as_object_mut().map(|m| m.remove("theme"));
            }
            if let Some(map) = snap.as_object_mut() {
                map.remove("verification");
                map.remove("assistant");
                map.remove("embed");
            }
            let release = old_release + 1;
            let hosted = crate::cloud::deployment(conn, &ident)?.is_some();
            let patch = json!({
                "title": parts.title,
                "html": guest,
                "server": parts.server,
                "theme": parts.theme,
                "tables": parts.tables,
                "functions": parts.functions,
            });
            let assistant_value = crate::assist::assistant_to_value(&parts.assistant);
            let embed_value = match &parts.embed {
                Some(origins) => json!({"origins": origins}),
                None => Value::Null,
            };
            if hosted {
                let combined = json!({
                    "title": &parts.title,
                    "html": &guest,
                    "server": &parts.server,
                    "data": &snap["data"],
                    "links": &snap["links"],
                    "steps": &steps,
                    "aiLimit": ai_limit,
                    "assistant": &assistant_value,
                    "embed": &embed_value,
                    "tables": &parts.tables,
                    "functions": &parts.functions,
                });
                if combined.to_string().len() > 345_000 {
                    return Err(Error::bad(
                        "Use less than 345 KB for the app, action and data combined.",
                    ));
                }
            }
            // A hosted app gets its map object bindings with the release, worked
            // out the same way `sync` stores them after the runtime accepts it.
            let bindings = if hosted {
                crate::store::hosted_plan(conn, user, Some(&ident), Some(&input.project), &parts.tables)?
            } else {
                None
            };
            crate::store::hosted_scope(&bindings)?;
            crate::hands::retool(conn, &ident, &parts.feeds, &parts.actions, &steps)?;
            let title = parts.title.clone();
            let html = guest;
            let new_snapshot = snap.to_string();
            if !hosted {
                conn.execute(
                    "UPDATE custom_apps SET title=?1,html=?2,snapshot=?3,release=?4,project=?5 WHERE id=?6",
                    params![title, html, new_snapshot, release, input.project, ident],
                )?;
                crate::live::save_steps(conn, &ident, &steps, ai_limit)?;
                crate::store::sync(conn, user, &ident, Some(&input.project), &parts.tables, now)?;
                let stored_assistant = crate::assist::parse_assistant(Some(&assistant_value))?;
                let stored_embed = crate::assist::parse_embed(Some(&embed_value), false)?;
                crate::assist::save(conn, &ident, &stored_assistant, &stored_embed)?;
                conn.execute(
                    "UPDATE project_versions SET released=1 WHERE project=?1 AND n=?2",
                    params![input.project, input.version],
                )?;
                conn.execute(
                    "UPDATE projects SET app=?1,release=?2,live=?3,updated=?4 WHERE id=?5",
                    params![ident, release, input.version, now, input.project],
                )?;
            }
            Ok((release, hosted, patch, steps, ai_limit, assistant_value, embed_value, new_snapshot, title, html, bindings))
        })
        .await?;
    if hosted {
        let mut body = json!({
            "op": "release",
            "id": target,
            "snapshot": snapshot_patch,
            "steps": steps,
            "aiLimit": ai_limit,
            "assistant": assistant_value,
            "embed": embed_value,
            "release": release,
            "madeWith": crate::brand::made_with(),
            "bindings": sent_bindings.clone().unwrap_or(Value::Null),
        });
        if let (Some(Value::Object(marks)), Some(obj)) = (crate::cloud::scope_marks(), body.as_object_mut()) {
            for (key, value) in marks {
                obj.insert(key, value);
            }
        }
        crate::cloud::call_release(body).await?;
        if ruled.load(std::sync::atomic::Ordering::SeqCst) {
            crate::rows::push_workspace(&db, user).await?;
        }
        if crate::hands::push(&db, &target).await.is_err() {
            eprintln!("App tool settings will be sent on the next change.");
        }
        let version = input.version;
        let mark_project = project_id.clone();
        let mark_app = target.clone();
        let mark_ident = target.clone();
        let grant_project = project_id.clone();
        let mark_steps = steps.clone();
        let mark_assistant = crate::assist::parse_assistant(Some(&assistant_value))?;
        let mark_embed = crate::assist::parse_embed(Some(&embed_value), true)?;
        let stored = db.transact(move |conn, now| {
            conn.execute(
                "UPDATE project_versions SET released=1 WHERE project=?1 AND n=?2",
                params![mark_project, version],
            )?;
            conn.execute(
                "UPDATE projects SET app=?1,release=?2,live=?3,updated=?4 WHERE id=?5",
                params![mark_app, release, version, now, mark_project],
            )?;
            conn.execute(
                "UPDATE custom_apps SET title=?1,html=?2,snapshot=?3,release=?4,project=?5 WHERE id=?6",
                params![new_title, new_html, new_snapshot, release, mark_project, mark_ident],
            )?;
            crate::live::save_steps(conn, &mark_ident, &mark_steps, ai_limit)?;
            crate::assist::save(conn, &mark_ident, &mark_assistant, &mark_embed)?;
            let tables = serde_json::from_str::<Value>(&new_snapshot)?["tables"].take();
            crate::store::sync(conn, user, &mark_ident, Some(&grant_project), &tables, now)?;
            crate::store::bindings_of(conn, &mark_ident)
        })
        .await?;
        if stored != sent_bindings
            && crate::cloud::owner_call(json!({"op": "bindings", "id": target, "bindings": stored
                .unwrap_or(json!({"on": false, "tables": {}}))}))
            .await
            .is_err()
        {
            eprintln!("Map object access will be sent on the next change.");
        }
    }
    let reply = db
        .transact(move |conn, _| {
            Ok(json!({
                "release": release,
                "version": input.version,
                "project": project_row(conn, user, &project_id)?,
            }))
        })
        .await?;
    Ok(Json(reply))
}

// ---------- agent pull and push ----------

fn agent_project(conn: &Connection, owner_id: i64, id: &str) -> Outcome<Value> {
    project_row(conn, owner_id, id)
}

async fn agent_pull(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = crate::agent::draft_owner(conn, &h)?;
        let project = agent_project(conn, user, &id)?;
        let versions = version_rows(conn, &id)?;
        let (n, file) = latest_file(conn, &id)?;
        Ok(Json(json!({
            "id": id,
            "project": project,
            "versions": versions,
            "version": n,
            "file": file,
        })))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Push {
    file: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    name: String,
}

async fn agent_push(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Push>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = crate::agent::draft_owner(conn, &h)?;
        project_row(conn, user, &id)?;
        let message = clean_message(&input.message, "Agent change")?;
        let name = input
            .name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
            .take(32)
            .collect::<String>();
        let author = if name.trim().is_empty() {
            "Agent".to_owned()
        } else {
            format!("Agent {}", name.trim())
        };
        let version = insert_version(conn, &id, &input.file, &message, &author, now)?;
        Ok(Json(json!({
            "id": id,
            "project": project_row(conn, user, &id)?,
            "version": version,
        })))
    })
    .await
}

// ---------- git bundle ----------

fn sha1(data: &[u8]) -> [u8; 20] {
    let out = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA1_FOR_LEGACY_USE_ONLY, data);
    let mut hash = [0u8; 20];
    hash.copy_from_slice(out.as_ref());
    hash
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + data.len() / 65535 * 5 + 16);
    out.push(0x78);
    out.push(0x01);
    if data.is_empty() {
        out.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    } else {
        let mut at = 0;
        while at < data.len() {
            let end = (at + 65535).min(data.len());
            let len = (end - at) as u16;
            let last = end == data.len();
            out.push(if last { 1 } else { 0 });
            out.extend_from_slice(&len.to_le_bytes());
            out.extend_from_slice(&(!len).to_le_bytes());
            out.extend_from_slice(&data[at..end]);
            at = end;
        }
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

fn git_object(kind: &str, data: &[u8]) -> ([u8; 20], Vec<u8>) {
    let mut full = format!("{} {}\0", kind, data.len()).into_bytes();
    full.extend_from_slice(data);
    (sha1(&full), full)
}

fn pack_object(out: &mut Vec<u8>, kind: u8, data: &[u8]) {
    let header = data.iter().position(|&b| b == 0).map_or(0, |at| at + 1);
    let mut size = data.len() - header;
    let mut first = ((kind & 7) << 4) | (size & 0x0f) as u8;
    size >>= 4;
    if size > 0 {
        first |= 0x80;
    }
    out.push(first);
    while size > 0 {
        let mut byte = (size & 0x7f) as u8;
        size >>= 7;
        if size > 0 {
            byte |= 0x80;
        }
        out.push(byte);
    }
    out.extend_from_slice(&zlib_stored(&data[header..]));
}

fn git_author(author: &str, at: i64) -> String {
    let (name, email) = if let Some(agent) = author.strip_prefix("Agent") {
        let agent = agent.trim();
        let name = if agent.is_empty() {
            "Agent".to_owned()
        } else {
            format!("Agent {agent}")
        };
        (name, "agent@untl.fyi".to_owned())
    } else if author == "Nexus" {
        ("Nexus".to_owned(), "nexus@untl.fyi".to_owned())
    } else {
        ("You".to_owned(), "you@untl.fyi".to_owned())
    };
    format!("{name} <{email}> {at} +0000")
}

fn build_bundle(versions: &[(i64, String, String, String, i64, String)]) -> Vec<u8> {
    // (n, id, message, author, at, file), oldest first.
    let mut objects: Vec<(u8, Vec<u8>)> = Vec::new();
    let mut commits: Vec<[u8; 20]> = Vec::new();
    let mut parent: Option<[u8; 20]> = None;
    for (_n, _vid, message, author, at, file) in versions {
        let (blob_sha, blob_full) = git_object("blob", file.as_bytes());
        let mut tree = Vec::new();
        tree.extend_from_slice(b"100644 app.untl.html\0");
        tree.extend_from_slice(&blob_sha);
        let (tree_sha, tree_full) = git_object("tree", &tree);
        let mut commit = format!("tree {}\n", hex(&tree_sha));
        if let Some(parent) = parent {
            commit.push_str(&format!("parent {}\n", hex(&parent)));
        }
        let who = git_author(author, *at / 1000);
        commit.push_str(&format!("author {who}\ncommitter {who}\n\n{message}\n"));
        let (commit_sha, commit_full) = git_object("commit", commit.as_bytes());
        objects.push((3, blob_full));
        objects.push((2, tree_full));
        objects.push((1, commit_full));
        parent = Some(commit_sha);
        commits.push(commit_sha);
    }
    let mut pack = Vec::new();
    pack.extend_from_slice(b"PACK");
    pack.extend_from_slice(&2u32.to_be_bytes());
    pack.extend_from_slice(&(objects.len() as u32).to_be_bytes());
    for (kind, data) in &objects {
        pack_object(&mut pack, *kind, data);
    }
    let pack_hash = sha1(&pack);
    pack.extend_from_slice(&pack_hash);
    let mut bundle = Vec::new();
    bundle.extend_from_slice(b"# v2 git bundle\n");
    if let Some(head) = commits.last() {
        let sha = hex(head);
        bundle.extend_from_slice(format!("{sha} refs/heads/main\n{sha} HEAD\n").as_bytes());
    }
    bundle.push(b'\n');
    bundle.extend_from_slice(&pack);
    bundle
}

fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b[2] & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

async fn bundle(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Response> {
    let (versions, title) = db
        .transact(move |conn, _| {
            let user = owner(conn, &h)?;
            let project = project_row(conn, user, &id)?;
            let mut stmt = conn.prepare(
                "SELECT n,id,message,author,at,
                    CASE WHEN file='' THEN '<!-- Only the sources of this version are kept. Restore it in Untl to build the page again. -->' ELSE file END
                 FROM project_versions WHERE project=?1 ORDER BY n ASC",
            )?;
            let rows = stmt
                .query_map([&id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((rows, project["title"].as_str().unwrap_or("app").to_owned()))
        })
        .await?;
    let bytes = build_bundle(&versions);
    let slug: String = title
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let filename = format!("{}.bundle", if slug.is_empty() { "app".into() } else { slug });
    if crate::cloud::origin().is_some() {
        // Hosted invocations carry text only, so the bundle travels as base64 JSON.
        return Ok(Json(json!({
            "filename": filename,
            "encoding": "base64",
            "bundle": base64(&bytes),
        }))
        .into_response());
    }
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/x-git-bundle".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        bytes,
    )
        .into_response())
}
