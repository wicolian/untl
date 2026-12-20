use super::*;

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS owner_retention (
        owner INTEGER PRIMARY KEY REFERENCES owners(id),
        days INTEGER NOT NULL CHECK(days IN (1,7,30,90)));
        CREATE TABLE IF NOT EXISTS app_retention (
        app TEXT PRIMARY KEY REFERENCES custom_apps(id) ON DELETE CASCADE,
        days INTEGER NOT NULL CHECK(days IN (1,7,30,90)), queued INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS removed_apps (
        id TEXT PRIMARY KEY, owner INTEGER NOT NULL, deadline INTEGER NOT NULL,
        removed INTEGER NOT NULL);",
    )?;
    Ok(())
}

pub fn policy(c: &Connection, user: i64) -> Outcome<i64> {
    let days = c
        .query_row(
            "SELECT days FROM owner_retention WHERE owner=?1",
            [user],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(days.unwrap_or(0))
}

pub fn set_policy(c: &Connection, user: i64, days: i64) -> Outcome<()> {
    if days == 0 {
        c.execute("DELETE FROM owner_retention WHERE owner=?1", [user])?;
    } else if matches!(days, 1 | 7 | 30 | 90) {
        c.execute(
            "INSERT INTO owner_retention(owner,days) VALUES(?1,?2)
             ON CONFLICT(owner) DO UPDATE SET days=excluded.days",
            params![user, days],
        )?;
    } else {
        return Err(Error::bad(
            "Retention must be manual or 1, 7, 30 or 90 days.",
        ));
    }
    Ok(())
}

pub fn capture(c: &Connection, user: i64, id: &str) -> Outcome<()> {
    let days = policy(c, user)?;
    if days > 0 {
        c.execute(
            "INSERT INTO app_retention(app,days) SELECT id,?2 FROM custom_apps WHERE id=?1 AND owner=?3",
            params![id, days,user],
        )?;
    }
    Ok(())
}

pub fn days(c: &Connection, id: &str) -> Outcome<i64> {
    let days = c
        .query_row("SELECT days FROM app_retention WHERE app=?1", [id], |row| {
            row.get::<_, i64>(0)
        })
        .optional()?;
    Ok(days.unwrap_or(0))
}

pub fn due(c: &Connection, id: &str) -> Outcome<Option<i64>> {
    Ok(c.query_row("SELECT closed+days*86400000 FROM app_retention JOIN custom_apps ON app=id WHERE id=? AND closed IS NOT NULL",[id], |r|r.get(0)).optional()?)
}

pub fn was_removed(c: &Connection, id: &str, deadline: i64) -> Outcome<bool> {
    let found = c
        .query_row(
            "SELECT 1 FROM removed_apps WHERE id=?1 AND deadline=?2",
            params![id, deadline],
            |_| Ok(()),
        )
        .optional()?;
    Ok(found.is_some())
}

pub fn check_closed(c: &Connection, user: i64, id: &str, version: i64) -> Outcome<(i64, bool)> {
    let row = c
        .query_row(
            "SELECT a.deadline,a.closed,a.version,d.id IS NOT NULL,d.retired
             FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id
             WHERE a.owner=?1 AND a.id=?2",
            params![user, id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    let (deadline, closed, current, cloud, retired) = row;
    if closed.is_none() {
        return Err(Error::conflict("Close this app before erasing it."));
    }
    if current != version {
        return Err(Error::conflict(
            "The app changed. Reopen it before trying again.",
        ));
    }
    if cloud && retired != Some(1) {
        return Err(Error::conflict(
            "The hosted deployment is still active. Close it before erasing.",
        ));
    }
    Ok((deadline, cloud))
}

pub fn erase(c: &Connection, user: i64, id: &str, version: i64, now: i64) -> Outcome<()> {
    let (deadline, _) = check_closed(c, user, id, version)?;
    c.execute(
        "DELETE FROM sheet_reviews WHERE owner=?1 AND app=?2",
        params![user, id],
    )?;
    c.execute(
        "DELETE FROM sheet_receipts WHERE owner=?1 AND app=?2",
        params![user, id],
    )?;
    c.execute("DELETE FROM outbox WHERE app=?1", params![id])?;
    c.execute("DELETE FROM product_runs WHERE app=?1", params![id])?;
    c.execute(
        "DELETE FROM slack_skill_refs WHERE (team,request) IN
         (SELECT team,request FROM slack_requests WHERE app=?1 AND owner=?2)",
        params![id, user],
    )?;
    c.execute(
        "UPDATE slack_requests SET status='closed',prompt='',selection='[]',app=NULL
         WHERE app=?1 AND owner=?2",
        params![id, user],
    )?;
    let project: Option<String> = c
        .query_row(
            "SELECT project FROM custom_apps WHERE owner=?1 AND id=?2",
            params![user, id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    if let Some(project) = project {
        c.execute(
            "DELETE FROM project_versions WHERE project=?1",
            [&project],
        )?;
        c.execute(
            "DELETE FROM project_messages WHERE project=?1",
            [&project],
        )?;
        c.execute(
            "DELETE FROM projects WHERE id=?1 AND owner=?2",
            params![project, user],
        )?;
    }
    c.execute("DELETE FROM deployments WHERE id=?1", params![id])?;
    c.execute("DELETE FROM app_rows WHERE app=?1", [id])?;
    c.execute("DELETE FROM app_table_meta WHERE app=?1", [id])?;
    c.execute("DELETE FROM app_saves WHERE app=?1", params![id])?;
    c.execute("DELETE FROM live_records WHERE app=?1", params![id])?;
    c.execute("DELETE FROM live_pages WHERE app=?1", params![id])?;
    c.execute("DELETE FROM live_claims WHERE app=?1", params![id])?;
    c.execute("DELETE FROM live_rates WHERE app=?1", params![id])?;
    c.execute("DELETE FROM live_apps WHERE app=?1", params![id])?;
    // The app's bindings go with it; the shared rows of its map objects stay.
    c.execute("DELETE FROM map_bindings WHERE app=?1", params![id])?;
    c.execute("DELETE FROM map_caps WHERE app=?1", params![id])?;
    c.execute(
        "DELETE FROM custom_apps WHERE owner=?1 AND id=?2",
        params![user, id],
    )?;
    c.execute(
        "INSERT OR REPLACE INTO removed_apps(id,owner,deadline,removed) VALUES(?1,?2,?3,?4)",
        params![id, user, deadline, now],
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/api/retention", post(settings))
        .route("/api/apps/{id}/delete", post(remove))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    days: i64,
    previous: i64,
}

async fn settings(
    State(db): State<Database>,
    h: HeaderMap,
    Json(request): Json<Settings>,
) -> Reply {
    db.transact(move |c, _| {
        let user = owner(c, &h)?;
        if policy(c, user)? != request.previous {
            return Err(Error::conflict(
                "Another session changed the retention period. Reload before saving.",
            ));
        }
        set_policy(c, user, request.days)?;
        Ok(Json(json!({"days":request.days})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delete {
    version: i64,
    confirm: String,
}

async fn remove(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(change): Json<Delete>,
) -> Reply {
    if change.confirm != "DELETE" {
        return Err(Error::bad("Type DELETE to remove this archive."));
    }
    let user = db.transact(move |c, _| owner(c, &h)).await?;
    purge(&db, user, id, change.version).await?;
    Ok(Json(json!({"deleted":true})))
}

// A cloud copy may be cleared only after a final archive was committed.
// Losing the workspace compare-and-swap leaves that copy available for retry.
async fn purge(db: &Database, user: i64, id: String, version: i64) -> Outcome<()> {
    let key = id.clone();
    let (deadline, remote) = db
        .transact(move |c, _| check_closed(c, user, &key, version))
        .await?;
    if remote {
        let result = crate::cloud::invoke(
            "untl-runtime-v1",
            json!({"op":"purge","id":id,"deadline":deadline,"version":version}),
        )
        .await?;
        if result["ok"] != true || result["result"]["purged"] != true {
            return Err(Error::conflict(
                "Could not clear the runtime copy. Reopen the archive and try again.",
            ));
        }
    }
    db.transact(move |c, now| erase(c, user, &id, version, now))
        .await
}

const READY: &str = "SELECT a.id,a.owner,a.version,a.closed+r.days*86400000 AS due_at
 FROM app_retention r JOIN custom_apps a ON r.app=a.id LEFT JOIN deployments d ON d.id=a.id
 WHERE a.closed IS NOT NULL AND (d.id IS NULL OR d.retired=1)";

// Called inside the hosted workspace commit. The operator persists the queue
// entry and this flag together or discards both on a concurrent update.
pub async fn next(db: &Database) -> Outcome<Option<Value>> {
    db.transact(|c, _| {
        let job: Option<(String, i64)> = c
            .query_row(
                &format!("{READY} AND r.queued=0 ORDER BY due_at LIMIT 1"),
                [],
                |r| Ok((r.get(0)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((id, at)) = job {
            c.execute("UPDATE app_retention SET queued=1 WHERE app=?", [&id])?;
            return Ok(Some(json!({"id":id,"deadline":at})));
        }
        Ok(None)
    })
    .await
}

pub async fn scheduled(db: &Database, id: String, at: i64) -> Outcome<()> {
    let key = id.clone();
    let row = db
        .transact(move |c, now| {
            if at > now {
                return Err(Error::bad("This archive is not due."));
            }
            if c.query_row(
                "SELECT EXISTS(SELECT 1 FROM removed_apps WHERE id=?)",
                [&key],
                |r| r.get::<_, bool>(0),
            )? {
                return Ok(None);
            }
            if due(c, &key)? != Some(at) {
                return Err(Error::conflict("The retention period does not match."));
            }
            Ok(Some(c.query_row(
                &format!("{READY} AND a.id=?"),
                [key],
                |r| Ok((r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
            )?))
        })
        .await?;
    if let Some((owner, version)) = row {
        purge(db, owner, id, version).await?
    }
    Ok(())
}

pub async fn sweep(db: Database) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
    loop {
        tick.tick().await;
        let jobs = db
            .transact(|c, now| {
                let mut q = c.prepare(&format!(
                    "{READY} AND a.closed+r.days*86400000<=? ORDER BY due_at LIMIT 32"
                ))?;
                let items = q
                    .query_map([now], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(3)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(items)
            })
            .await;
        if let Ok(jobs) = jobs {
            for (id, at) in jobs {
                if scheduled(&db, id, at).await.is_err() {
                    eprintln!("Archive cleanup will retry.")
                }
            }
        }
    }
}
