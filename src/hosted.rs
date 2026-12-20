// A single HTTP request enters the same router as the private server.
// The caller supplies a unique, private workspace directory per invocation.
use axum::{
    body::{Body, to_bytes},
    http::{Request, header},
};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::json;
use tower::ServiceExt;
#[derive(Deserialize)]
struct Input {
    method: String,
    path: String,
    host: String,
    cookie: String,
    agent: Option<String>,
    body: String,
    /// The member email the operator verified for a hosted shared workspace
    /// (the session's own scope is that email's account). Never from a client.
    #[serde(default)]
    member: Option<String>,
}
// Only the scheduled, IAM-invoked operator can enter this mode. It has
// no HTTP route and accepts no owner identity supplied by a client.
pub async fn retire() -> Result<(), Box<dyn std::error::Error>> {
    #[derive(Deserialize)]
    struct Job {
        id: String,
        deadline: i64,
        discard: bool,
        #[serde(default)]
        archive: bool,
    }
    let job: Job = serde_json::from_reader(std::io::stdin().lock())?;
    if job.id.len() != 64
        || !job.id.bytes().all(|c| c.is_ascii_hexdigit())
        || job.deadline > crate::model::now()
    {
        return Err("Invalid retirement".into());
    }
    let mut archive = None;
    if job.discard && job.archive {
        // Expired demo workspaces cannot be recreated by an archive job.
    } else if job.discard {
        // The demo workspace itself expired. Close its grant without
        // recreating the demo or extending the workspace lifetime.
        let result = crate::cloud::invoke("untl-runtime-v1", json!({"op":"close","id":job.id}))
            .await
            .map_err(|_| "Could not release deployment")?;
        if result["ok"] != true && result["status"] != 404 {
            return Err("Retirement failed".into());
        }
    } else {
        let file =
            std::path::PathBuf::from(std::env::var_os("UNTL_DB").ok_or("Database required")?);
        let db = crate::db::Database::open(file)?;
        if job.archive {
            crate::apps::retention::scheduled(&db, job.id, job.deadline)
                .await
                .map_err(|_| "Could not remove expired archive")?;
        } else {
            let id = job.id.clone();
            let owner = db
                .transact(move |c, now| {
                    let row = c
                        .query_row(
                            "SELECT a.owner,d.retired,a.deadline FROM custom_apps a JOIN deployments d USING(id)
              WHERE a.id=?1",
                            rusqlite::params![id],
                            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?, r.get::<_, i64>(2)?)),
                        )
                        .optional()?;
                    match row {
                        Some((_, _, deadline)) if deadline != job.deadline || deadline > now => Ok(None),
                        Some((owner, retired, _)) => Ok((!retired).then_some(owner)),
                        None if crate::apps::retention::was_removed(c, &id, job.deadline)? => Ok(None),
                        None => Err(crate::api::Error::missing()),
                    }
                })
                .await
                .map_err(|_| "No matching expired app")?;
            if let Some(owner) = owner {
                crate::cloud::sync(&db, owner, &job.id, true)
                    .await
                    .map_err(|_| "Could not archive app")?;
            }
        }
        archive = crate::apps::retention::next(&db)
            .await
            .map_err(|_| "Cannot schedule archive removal")?;
    }
    println!("{}", json!({"retired":true,"archive":archive}));
    Ok(())
}

/// Copy drafts from an anonymous sandbox database into a new account's
/// database. Used by the hosted operator right after sign-up when the same
/// browser session built the draft.
pub fn adopt_files(account: &std::path::Path, sandbox: &std::path::Path) -> crate::api::Outcome<usize> {
    let a = rusqlite::Connection::open(account)?;
    let s = rusqlite::Connection::open(sandbox)?;
    let from: i64 = s
        .query_row("SELECT id FROM owners ORDER BY id LIMIT 1", [], |r| r.get(0))
        .optional()?
        .ok_or_else(crate::api::Error::missing)?;
    let to: i64 = a
        .query_row("SELECT id FROM owners ORDER BY id LIMIT 1", [], |r| r.get(0))
        .optional()?
        .ok_or_else(crate::api::Error::missing)?;
    crate::projects::adopt_between(&s, &a, from, to)
}

pub async fn adopt() -> Result<(), Box<dyn std::error::Error>> {
    let account = std::path::PathBuf::from(
        std::env::var_os("UNTL_DB").ok_or("Database required")?,
    );
    let sandbox = std::path::PathBuf::from(
        std::env::var_os("UNTL_SANDBOX_DB").ok_or("Sandbox database required")?,
    );
    match adopt_files(&account, &sandbox) {
        Ok(n) => println!("{}", json!({"ok": true, "projects": n})),
        Err(error) => println!("{}", json!({"ok": false, "error": error.message()})),
    }
    Ok(())
}

/// Push the current footer flag to every live hosted app in the workspace
/// database. The operator runs this after a plan change so already-published
/// apps drop or regain the "Made with Untl" footer.
pub async fn footer() -> Result<(), Box<dyn std::error::Error>> {
    let file = std::path::PathBuf::from(std::env::var_os("UNTL_DB").ok_or("Database required")?);
    let db = crate::db::Database::open(file)?;
    match crate::brand::push_made_with(&db, None).await {
        Ok(n) => println!("{}", json!({"ok": true, "apps": n})),
        Err(error) => println!("{}", json!({"ok": false, "error": error.message()})),
    }
    Ok(())
}

pub async fn invoke() -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(std::io::stdin().lock())?;
    if !input.path.starts_with("/api/")
        || input.path.contains("..")
        || (input.path == "/api/slack" && std::env::var("UNTL_SLACK_INVOKE").as_deref() != Ok("1"))
    {
        return Err("Invalid hosted route".into());
    }
    let file = std::path::PathBuf::from(std::env::var_os("UNTL_DB").ok_or("Database required")?);
    let db = crate::db::Database::open(file)?;
    let req = Request::builder()
        .method(input.method.as_str())
        .uri(&input.path)
        .header(header::HOST, &input.host);
    let req = if input.path == "/api/slack" {
        req.header(
            header::AUTHORIZATION,
            format!("Bearer {}", std::env::var("UNTL_SLACK_BRIDGE_KEY")?),
        )
    } else if let Some(agent) = input.agent {
        req.header(header::AUTHORIZATION, format!("Bearer {agent}"))
    } else {
        req
    };
    let mut req = req
        .header("x-forwarded-proto", "https")
        .header(header::COOKIE, input.cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(input.body.clone()))?;
    if let Some(email) = input.member.filter(|e| !e.is_empty()) {
        req.extensions_mut().insert(crate::members::HostedMember(email));
    }
    let res = crate::api::router(db.clone(), "web/dist".into())
        .oneshot(req)
        .await?;
    let status = res.status().as_u16();
    let cookie = res
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let html = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/html"));
    let body = String::from_utf8(to_bytes(res.into_body(), 4_000_000).await?.to_vec())?;
    // A GitHub link lets the operator route signed webhooks to this workspace.
    let github = if status < 300 && input.path.starts_with("/api/connections/github/") {
        db.transact(|conn, _| crate::hands::installations(conn)).await.map_err(|_| "Could not index GitHub link")?
    } else {
        vec![]
    };
    let grants = if status < 300 && input.method == "POST" && input.path.starts_with("/api/runs") {
        db.transact(|conn, _| {
            let mut q = conn.prepare("SELECT token FROM grants")?;
            Ok(q.query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?)
        })
        .await
        .map_err(|_| "Could not index grants")?
    } else {
        vec![]
    };
    // Derive the deadline from the deployment created by this transaction,
    // never from a client-supplied ID or a future scheduler event.
    let mut retirement = None;
    if status < 300 && input.method == "POST" {
        let deadline_id = input
            .path
            .strip_prefix("/api/apps/")
            .and_then(|rest| rest.strip_suffix("/deadline"))
            .filter(|id| id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit()))
            .map(str::to_owned);
        let app_id = match input.path.as_str() {
            "/api/apps" => serde_json::from_str::<serde_json::Value>(&body)?["id"]
                .as_str()
                .map(str::to_owned),
            "/api/slack" => {
                let event: serde_json::Value = serde_json::from_str(&input.body)?;
                if event["op"] == "approve" {
                    db.transact(move|c,_|{
                        Ok(c.query_row("SELECT app FROM slack_requests WHERE team=? AND request=? AND app IS NOT NULL",
                        rusqlite::params![event["team"].as_str(),event["requestId"].as_str()],|r|r.get::<_,String>(0)).optional()?)
                    }).await.map_err(|_|"Could not index Slack request")?
                } else {
                    None
                }
            }
            _ => deadline_id,
        };
        if let Some(id) = app_id {
            retirement=db.transact(move|c,_|{
              Ok(c.query_row("SELECT deadline FROM custom_apps JOIN deployments USING(id) WHERE id=? AND retired=0",
              [&id],|r|Ok(json!({"id":id,"deadline":r.get::<_,i64>(0)?}))).optional()?)
            }).await.map_err(|_|"Could not index deadline")?;
        }
    }
    // After a members change, the operator updates or drops member session
    // mappings from this roster.
    let roster = if status < 300
        && input.method == "POST"
        && (input.path.starts_with("/api/members/") || input.path.starts_with("/api/invites/"))
    {
        Some(db.transact(|conn, _| crate::members::hosted_roster(conn)).await.map_err(|_| "Could not index members")?)
    } else {
        None
    };
    let archive = if status < 300 {
        crate::apps::retention::next(&db)
            .await
            .map_err(|_| "Cannot schedule archive cleanup")?
    } else {
        None
    };
    println!(
        "{}",
        json!({"archive":archive,"status":status,"cookie":cookie,"body":body,"grants":grants,"retirement":retirement,"html":html,"github":github,"roster":roster})
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn drafts_move_from_an_anonymous_sandbox_to_a_new_account() {
        let dir = std::env::temp_dir().join(format!("untl-adopt-{}", crate::model::token()));
        std::fs::create_dir_all(&dir).unwrap();
        let sandbox = dir.join("sandbox.sqlite3");
        let account = dir.join("account.sqlite3");
        let sdb = crate::db::Database::open(sandbox.clone()).unwrap();
        sdb.transact(|conn, now| {
            conn.execute(
                "INSERT INTO owners(name,email,hash) VALUES('Guest','try@demo.invalid','!guest')",
                [],
            )?;
            let id = conn.last_insert_rowid();
            crate::projects::new_project(conn, id, "Sandbox draft", "<html><head><title>Sandbox draft</title></head><body><p>hi</p></body></html>", "Created", "You", now)?;
            Ok(())
        })
        .await
        .unwrap();
        let adb = crate::db::Database::open(account.clone()).unwrap();
        adb.transact(|conn, _| {
            conn.execute(
                "INSERT INTO owners(name,email,hash) VALUES('Visitor','visitor@example.test','x')",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let moved = adopt_files(&account, &sandbox).unwrap();
        assert_eq!(moved, 1);
        let adb = crate::db::Database::open(account.clone()).unwrap();
        let (owner, title, real) = adb
            .transact(|conn, _| {
                let (owner, title): (i64, String) = conn.query_row(
                    "SELECT owner,title FROM projects",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let real: i64 = conn.query_row(
                    "SELECT id FROM owners WHERE email='visitor@example.test'",
                    [],
                    |r| r.get(0),
                )?;
                Ok((owner, title, real))
            })
            .await
            .unwrap();
        assert_eq!(title, "Sandbox draft");
        assert_eq!(owner, real);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
