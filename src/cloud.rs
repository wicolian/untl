// Only the private operator process has IAM permission to deploy and retire apps.
use crate::{
    api::{Error, Outcome},
    db::Database,
};
use aws_sdk_lambda::{Client, primitives::Blob};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::OnceCell;
static CLIENT: OnceCell<Client> = OnceCell::const_new();

pub fn origin() -> Option<String> {
    std::env::var("UNTL_GUEST_ORIGIN")
        .ok()
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/').to_owned())
}
/// The workspace mark and demo flag sent with deploy and release, so the
/// runtime applies the same daily AI limits from launch onwards.
pub fn scope_marks_for(scope: &str) -> Option<Value> {
    if scope.is_empty() {
        return None;
    }
    use sha2::{Digest, Sha256};
    let mark = format!("{:x}", Sha256::digest(scope.as_bytes()));
    Some(json!({"workspace": mark, "demo": scope.starts_with("demo:")}))
}
pub fn scope_marks() -> Option<Value> {
    std::env::var("UNTL_WORKSPACE_SCOPE")
        .ok()
        .and_then(|scope| scope_marks_for(&scope))
}
fn trusted(url: &str) -> Outcome<()> {
    let value = reqwest::Url::parse(url).map_err(|_| Error::internal())?;
    if value.scheme() != "https"
        || value.path() != "/"
        || value.query().is_some()
        || value.fragment().is_some()
        || !value.username().is_empty()
        || value.password().is_some()
        || !value.host_str().is_some_and(|s| {
            s == "run.untl.fyi" || s.ends_with(".execute-api.us-east-1.amazonaws.com")
        })
    {
        return Err(Error::bad("Check the configured AWS guest origin."));
    }
    Ok(())
}
pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS deployments (
 id TEXT PRIMARY KEY, origin TEXT NOT NULL, server TEXT NOT NULL,
 retired INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS skill_actions(id TEXT PRIMARY KEY,server TEXT NOT NULL);",
    )?;
    Ok(())
}
pub fn deployment(conn: &Connection, id: &str) -> Outcome<Option<(String, String, bool)>> {
    Ok(conn
        .query_row(
            "SELECT origin,server,retired FROM deployments WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
}

pub(crate) async fn call(body: Value) -> Outcome<Value> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    if crate::tables::has_http_action(&body["snapshot"]["functions"]) {
        return Err(Error::bad(crate::tables::HTTP_ACTIONS_OFF));
    }
    let reply = invoke("untl-runtime-v1", body).await?;
    unpack(reply)
}
/// Keep a plain validation message from the runtime, such as an end time that
/// is too early for an assigned person's access.
pub(crate) async fn call_checked(body: Value) -> Outcome<Value> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = invoke("untl-runtime-v1", body).await?;
    if reply["ok"] == true {
        return Ok(reply["result"].clone());
    }
    if reply["status"].as_u64() == Some(400)
        && let Some(message) = reply["error"].as_str()
    {
        return Err(Error::bad_text(message.to_owned()));
    }
    unpack(reply)
}
/// Run an owner-only runtime operation (app tables and server functions) and
/// keep the runtime's plain message for a refused call.
pub(crate) async fn owner_call(body: Value) -> Outcome<Value> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = invoke("untl-runtime-v1", body).await?;
    if reply["ok"] == true {
        return Ok(reply["result"].clone());
    }
    if matches!(reply["status"].as_u64(), Some(400 | 422))
        && let Some(message) = reply["error"].as_str()
        && !message.is_empty()
        && message.len() <= 300
    {
        return Err(Error::bad_text(message.to_owned()));
    }
    unpack(reply)
}

/// Release replies 409 when the release number moved on, not for an assignment change.
pub(crate) async fn call_release(body: Value) -> Outcome<Value> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = invoke("untl-runtime-v1", body).await?;
    if reply["ok"] == true {
        return Ok(reply["result"].clone());
    }
    if let Some(error) = map_refusal(&reply) {
        return Err(error);
    }
    if reply["status"].as_u64() == Some(409) {
        return Err(match reply["error"].as_str() {
            Some("Close this app and launch the new version.") => {
                Error::conflict("Close this app and launch the new version.")
            }
            _ => Error::conflict("This app was updated already. Reload."),
        });
    }
    unpack(reply)
}
pub async fn invoke(function: &'static str, body: Value) -> Outcome<Value> {
    call_function(function, body, Duration::from_secs(23)).await
}
pub async fn call_function(function: &str, body: Value, wait: Duration) -> Outcome<Value> {
    let client = CLIENT
        .get_or_init(|| async {
            let settings = aws_config::defaults(aws_config::BehaviorVersion::latest())
                .region(aws_sdk_lambda::config::Region::new("us-east-1"))
                .load()
                .await;
            Client::new(&settings)
        })
        .await;
    let result = tokio::time::timeout(
        wait,
        client
            .invoke()
            .function_name(function)
            .payload(Blob::new(body.to_string().into_bytes()))
            .send(),
    )
    .await
    .map_err(|_| Error::bad("AWS did not respond in time. Check the app before retrying."))?
    .map_err(|_| Error::bad("Could not reach the Untl Lambda. Check the operator role."))?;
    if result.function_error().is_some() {
        return Err(Error::bad(
            "The cloud runtime failed. No new access was granted.",
        ));
    }
    let reply: Value =
        serde_json::from_slice(result.payload().ok_or_else(Error::internal)?.as_ref())?;
    Ok(reply)
}
/// Map object refusals come from our own runtime with plain words the owner can
/// act on, so they pass through as they are.
fn map_refusal(reply: &Value) -> Option<Error> {
    let message = reply["error"].as_str()?;
    const PLAIN: [&str; 11] = [
        // Named actions (actions.rs, runtime/tables.js): who may run it and what it may change.
        "Only the app's owner can do this.",
        "You cannot run this action.",
        "This action may not change ",
        "This action needs a reason.",
        "Confirm this action, then try again.",
        "This app uses a shared map object",
        "This app may ",
        "This map object belongs to another workspace.",
        "This app belongs to another workspace store.",
        "Shared objects have reached",
        "Invalid bindings.",
    ];
    let plain = PLAIN.iter().any(|p| message.starts_with(p))
        || (message.starts_with("Some ") && message.contains(" records share the same "));
    if !plain || message.len() > 300 {
        return None;
    }
    Some(match reply["status"].as_u64() {
        Some(403) => Error::forbidden_text(message.to_owned()),
        Some(409) => Error::conflict_text(message.to_owned()),
        _ => Error::bad_text(message.to_owned()),
    })
}
fn unpack(reply: Value) -> Outcome<Value> {
    if reply["ok"] == true {
        return Ok(reply["result"].clone());
    }
    if let Some(error) = map_refusal(&reply) {
        return Err(error);
    }
    Err(match reply["status"].as_u64() {
        Some(403) => Error::unassigned(),
        Some(409) => Error::conflict(
            "The assignment changed. Reload and check the recipient before trying again.",
        ),
        Some(429) => Error::throttled(),
        Some(503) => Error::site_unavailable(),
        Some(404 | 410) => Error::gone(),
        Some(413) => Error::bad("The app exceeds the cloud size limit. Attach less data."),
        Some(400 | 422) => {
            Error::bad("The runtime could not validate the app or its server action.")
        }
        _ => Error::bad("AWS could not complete the operation. Check the deployment status."),
    })
}
pub async fn deploy(mut app: Value, server: &str) -> Outcome<String> {
    let url = origin().ok_or_else(Error::internal)?;
    trusted(&url)?;
    let obj = app.as_object_mut().ok_or_else(Error::internal)?;
    obj.retain(|k, _| {
        matches!(
            k.as_str(),
            "id" | "title"
                | "customDomain"
                | "embedOrigin"
                | "assignments"
                | "html"
                | "data"
                | "links"
                | "createdAt"
                | "deadline"
                | "token"
                | "state"
                | "version"
                | "steps"
                | "aiLimit"
                | "assistant"
                | "embed"
                | "tables"
                | "functions"
                | "bindings"
                | "brand"
                | "madeWith"
                | "requireSignIn"
                | "rowRule"
                | "lockedContacts"
                | "demoStory"
        )
    });
    // The guest runtime refuses HTTP actions (501); refuse here so the owner
    // hears it before publishing, not their users after.
    if obj.get("functions").is_some_and(crate::tables::has_http_action) {
        return Err(Error::bad(crate::tables::HTTP_ACTIONS_OFF));
    }
    obj.insert("server".into(), json!(server));
    if std::env::var("UNTL_VOICE_AVAILABLE").as_deref() == Ok("1") {
        obj.insert("voice".into(), json!(true));
    }
    if let Some(Value::Object(marks)) = scope_marks() {
        for (key, value) in marks {
            obj.insert(key, value);
        }
    }
    if app.to_string().len() > 345_000 {
        return Err(Error::bad(
            "Use less than 345 KB for the app, action and data combined.",
        ));
    }
    call(json!({"op":"deploy","app":app})).await?;
    Ok(url)
}

pub async fn sync(db: &Database, user: i64, id: &str, close: bool) -> Outcome<()> {
    let ident = id.to_string();
    let op = db
        .transact(move |conn, _| {
            let Some((_, _, retired)) = deployment(conn, &ident)? else {
                return Ok(None);
            };
            let (closed, snapshot) = conn
                .query_row(
                    "SELECT closed IS NOT NULL,snapshot FROM custom_apps WHERE owner=? AND id=?",
                    params![user, ident],
                    |r| Ok((r.get::<_, bool>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            if retired {
                return Ok(None);
            }
            let snapshot: Value = serde_json::from_str(&snapshot)?;
            let op = if close || closed { "close" } else { "read" };
            Ok(Some((op, snapshot["tables"].clone())))
        })
        .await?;
    let Some((op, tables)) = op else { return Ok(()) };
    let response = call(json!({"op":op,"id":id,"withSaves":true,"archiveTables":tables})).await?;
    let state = response["state"].as_object().ok_or_else(Error::internal)?;
    let state = serde_json::to_string(state)?;
    let version = response["version"].as_i64().ok_or_else(Error::internal)?;
    let release = response["release"].as_i64().unwrap_or(0);
    let deadline = response["deadline"].as_i64();
    let ended = response["closedAt"].as_i64();
    if op == "close" && ended.is_none() {
        return Err(Error::internal());
    }
    let first_save = response["firstSave"].as_i64();
    let last_save = response["lastSave"].as_i64();
    let known = db
        .transact({
            let ident = id.to_string();
            move |conn, _| {
                let row = conn
                    .query_row(
                        "SELECT COALESCE((SELECT steps FROM live_apps WHERE app=?1),''), html, COALESCE((SELECT rev FROM live_apps WHERE app=?1),0) FROM custom_apps WHERE id=?1",
                        [&ident],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
                    )
                    .optional()?;
                Ok(row
                    .filter(|(steps, html, _)| {
                        (steps != "[]" && !steps.is_empty()) || html.contains("untl.records")
                    })
                    .map(|(_, _, rev)| rev))
            }
        })
        .await?;
    let pulled = if let Some(rev) = known {
        // An unchanged revision skips the copy of every record.
        Some(call(json!({"op":"records","id":id,"rev":rev})).await?)
    } else {
        None
    };
    let ident = id.to_string();
    db.transact(move |conn, _| {
        // Save the final app-owned tables in the same transaction as the
        // retirement flag. A missing table (including an older runtime) must
        // leave the deployment retryable, never look like an empty archive.
        if let Some(at) = ended {
            for table in crate::tables::schema_from(&tables)?.tables {
                if table.object.is_some() {
                    continue;
                }
                let rows = response["tableRows"][&table.name].as_array().ok_or_else(Error::internal)?;
                conn.execute("DELETE FROM app_rows WHERE app=?1 AND tbl=?2", params![ident, table.name])?;
                for (seq, row) in rows.iter().enumerate() {
                    let id = row["id"].as_str().ok_or_else(Error::internal)?;
                    conn.execute(
                        "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)",
                        params![ident, table.name, id, seq as i64, row.to_string(), at],
                    )?;
                }
            }
        }
        apply_sync(
            conn,
            user,
            &ident,
            &state,
            version,
            release,
            deadline,
            ended,
            (first_save, last_save),
            pulled.as_ref(),
        )
    })
    .await
}

/// Apply one runtime read's result to the workspace database. It writes only
/// what actually changed: the hosted operator saves the whole snapshot when
/// the bytes differ and refuses a concurrent save, so a read that rewrites
/// identical rows makes two page-load reads conflict (409) for no reason.
#[allow(clippy::too_many_arguments)]
fn apply_sync(
    conn: &Connection,
    user: i64,
    ident: &str,
    state: &str,
    version: i64,
    release: i64,
    deadline: Option<i64>,
    ended: Option<i64>,
    saves: (Option<i64>, Option<i64>),
    pulled: Option<&Value>,
) -> Outcome<()> {
    let current = conn
        .query_row(
            "SELECT state,version,release,deadline,closed FROM custom_apps WHERE id=?1 AND owner=?2",
            params![ident, user],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((old_state, old_version, old_release, old_deadline, old_closed)) = current else {
        return Ok(());
    };
    let changed = if version > old_version {
        true
    } else if version == old_version {
        old_state != state
            || release > old_release
            || deadline.is_some_and(|d| d != old_deadline)
    } else {
        false
    };
    if changed {
        conn.execute(
            "UPDATE custom_apps SET state=?1,version=?2,release=MAX(release,?3),deadline=COALESCE(?6,deadline) WHERE id=?4 AND owner=?5 AND version<=?2",
            params![state, version, release, ident, user, deadline],
        )?;
    }
    if let Some(reply) = pulled {
        crate::live::import_hosted(conn, ident, reply)?;
    }
    if let (Some(first), Some(last)) = saves {
        let known: Option<(i64, i64)> = conn
            .query_row("SELECT first,last FROM app_saves WHERE app=?1", [ident], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let next = match known {
            Some((f, l)) => (f.min(first), l.max(last)),
            None => (first, last),
        };
        if known != Some(next) {
            conn.execute(
                "INSERT INTO app_saves(app,first,last) VALUES(?1,?2,?3)
                 ON CONFLICT(app) DO UPDATE SET first=MIN(first,excluded.first), last=MAX(last,excluded.last)",
                params![ident, next.0, next.1],
            )?;
        }
    }
    if let Some(when) = ended {
        if old_closed != Some(when) {
            conn.execute(
                "UPDATE custom_apps SET closed=?1,access=NULL WHERE id=?2 AND owner=?3",
                params![when, ident, user],
            )?;
        }
        // A completed job may already have retired on its final submission.
        conn.execute("UPDATE deployments SET retired=1 WHERE id=? AND retired=0", [ident])?;
    }
    Ok(())
}

pub async fn reclaim(db: Database) {
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        tick.tick().await;
        if origin().is_none() {
            continue;
        }
        let pending = db
            .transact(|db, now| {
                let mut stmt = db.prepare(
                    "SELECT a.owner,d.id FROM deployments d JOIN custom_apps a ON a.id=d.id
    WHERE d.retired=0 AND a.closed IS NOT NULL AND d.retry_at<=? LIMIT 12",
                )?;
                let jobs = stmt
                    .query_map([now], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for (_, id) in &jobs {
                    db.execute(
                        "UPDATE deployments SET retry_at=? WHERE id=?",
                        params![now + 60_000, id],
                    )?;
                }
                Ok(jobs)
            })
            .await;
        if let Ok(jobs) = pending {
            for (owner, id) in jobs {
                if sync(&db, owner, &id, true).await.is_err() {
                    eprintln!("Cloud retirement will retry.")
                }
            }
        }
    }
}
/// A short-lived runtime session for a signed-in workspace viewer. The runtime
/// trusts it only for apps shared with the workspace or its owners, and only
/// the private operator can mint one (IAM).
pub async fn viewer_session(app: &str, viewer: &crate::apps::ShareViewer) -> Outcome<String> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = invoke(
        "untl-runtime-v1",
        json!({"op":"viewer","id":app,"email":viewer.email,"name":viewer.name,
            "member":viewer.id,"role":viewer.role}),
    )
    .await?;
    if reply["ok"] == true {
        return reply["result"]["token"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(Error::internal);
    }
    Err(Error::bad("Could not open this app. Try again."))
}

/// Mint a short-lived demo identity session on the hosted runtime for a
/// seeded story app. The runtime checks its own demo flag and the fixed
/// story emails, and marks the session as demo.
pub async fn demo_session(app: &str, email: &str) -> Outcome<Value> {
    if origin().is_none() {
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = invoke(
        "untl-runtime-v1",
        json!({"op": "demo-identity", "id": app, "email": email}),
    )
    .await?;
    if reply["ok"] == true {
        return Ok(reply["result"].clone());
    }
    if reply["status"] == 429 {
        return Err(Error::throttled());
    }
    Err(Error::missing())
}

/// Proxy a share-link call with a workspace viewer session or a verified
/// demo session for this app.
pub async fn proxy_as(
    db: &Database,
    key: &str,
    path: &str,
    body: Option<Value>,
    bearer: Option<&str>,
) -> Outcome<Option<Value>> {
    let id = key.to_string();
    let endpoint=db.transact(move|conn,_|{
   Ok(conn.query_row("SELECT d.origin FROM custom_apps a JOIN deployments d ON d.id=a.id WHERE a.access=? AND a.closed IS NULL",[id],|r|r.get::<_,String>(0)).optional()?)
 }).await?;
    let Some(host) = endpoint else {
        return Ok(None);
    };
    trusted(&host)?;
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let url = format!("{host}/api/share/{key}{path}");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Error::internal())?;
    let mut request = match body {
        Some(b) => client.post(url).json(&b),
        None => client.get(url),
    };
    if let Some(token) = bearer {
        request = request.header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let reply = request
    .send()
    .await
    .map_err(|_| Error::bad("The runtime did not respond."))?;
    match reply.status().as_u16() {
        200 => Ok(Some(reply.json().await.map_err(|_| Error::internal())?)),
        409 => Err(Error::conflict(
            "A newer change is available. Reload the app.",
        )),
        429 => Err(Error::throttled()),
        404 => Err(Error::missing()),
        410 => Err(Error::gone()),
        403 => {
            // A guest refused by a map object binding sees the runtime's plain words.
            let reply = reply.json::<Value>().await.unwrap_or(Value::Null);
            let reply = json!({"status": 403, "error": reply["error"]});
            Err(map_refusal(&reply)
                .unwrap_or_else(|| Error::bad("The runtime could not process this request.")))
        }
        400 | 422 => {
            let message = reply
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v["error"].as_str().map(str::to_owned));
            Err(match message {
                Some(text) if !text.is_empty() && text.len() <= 300 => Error::bad_text(text),
                _ => Error::bad(
                    "The server rejected the action. Check the current state and try again.",
                ),
            })
        }
        _ => Err(Error::bad("The runtime could not process this request.")),
    }
}

pub async fn discard(id: &str) {
    if call(json!({"op":"close","id":id})).await.is_err() {
        eprintln!("Cloud deployment cleanup failed. The grant will expire on its deadline.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A hosted page load fires several reads at once. A read that finds
    /// nothing new must not rewrite the snapshot, or the other reads conflict.
    #[tokio::test]
    async fn a_read_with_nothing_new_leaves_the_workspace_file_untouched() {
        let path = PathBuf::from("target")
            .join(format!("sync-test-{}", crate::model::token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let app = "a".repeat(64);
        let ident = app.clone();
        db.transact(move |conn, now| {
            conn.execute("INSERT INTO owners(id,email,name,hash) VALUES(1,'o@example.test','O','h')", [])?;
            conn.execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,state,version,release) VALUES(?1,1,'T','<p>x</p>','{}',?2,?3,'{}',1,1)",
                params![ident, now, now + 86_400_000],
            )?;
            conn.execute("INSERT INTO deployments(id,origin,server) VALUES(?1,'https://run.untl.fyi','')", [&ident])?;
            Ok(())
        })
        .await
        .unwrap();
        let before = std::fs::read(&path).unwrap();
        let ident = app.clone();
        db.transact(move |conn, _| {
            apply_sync(conn, 1, &ident, "{}", 1, 1, None, None, (None, None), None)
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before, "an unchanged read rewrote the snapshot");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
