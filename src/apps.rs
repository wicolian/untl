// Custom apps run exclusively inside the browser's isolated frame. The server stores
// immutable app source and projections, and serializes writes to each shared state.
use crate::{
    api::{Error, Outcome, owner},
    context::{self, Selection},
    db::Database,
    generator,
    model::{label, token},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
type Reply = Outcome<Json<Value>>;

pub fn init(conn: &Connection) -> Outcome<()> {
    context::init(conn)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
        title TEXT NOT NULL, html TEXT NOT NULL, created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS saved_by_owner ON skills(owner,created);",
    )?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS custom_apps (
 id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id), title TEXT NOT NULL,
 html TEXT NOT NULL, snapshot TEXT NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL,
 closed INTEGER, access TEXT UNIQUE, version INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT '{}');
 CREATE INDEX IF NOT EXISTS app_by_owner ON custom_apps(owner,created);
 CREATE INDEX IF NOT EXISTS app_expiry ON custom_apps(deadline) WHERE closed IS NULL;")?;
    Ok(())
}
pub fn expire(conn: &Connection, now: i64) -> Outcome<()> {
    conn.execute(
        "UPDATE custom_apps SET closed=deadline,access=NULL WHERE closed IS NULL AND deadline<=?1",
        [now],
    )?;
    Ok(())
}
pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/context", get(workspace))
        .route("/api/connect", post(connect))
        .route("/api/skills", post(save_skill))
        .route("/api/skills/{id}", get(get_skill))
        .route("/api/skills/{id}/remove", post(remove_skill))
        .route("/api/datasets", post(dataset))
        .route("/api/edges", post(link))
        .route("/api/datasets/{id}/remove", post(remove_dataset))
        .route("/api/edges/{id}/remove", post(remove_link))
        .route("/api/generate", post(generate))
        .route("/api/apps", post(launch))
        .route("/api/apps/{id}", get(inspect))
        .route("/api/apps/{id}/status", get(owner_status))
        .route("/api/share/{key}/status", get(guest_status))
        .route("/api/apps/{id}/close", post(close))
        .route("/api/share/{key}", get(open).post(save))
}
async fn workspace(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let mut context = context::read(conn, user)?;
        let mut q = conn.prepare(
            "SELECT id,title,created,deadline,closed,version FROM custom_apps
         WHERE owner=?1 ORDER BY created DESC",
        )?;
        let apps = q
            .query_map([user], summary)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut saved = conn
            .prepare("SELECT id,title,created FROM skills WHERE owner=? ORDER BY created DESC")?;
        let skills = saved
            .query_map([user], |row| {
                Ok(json!({
                    "id": row.get::<_,String>(0)?,
                    "title": row.get::<_,String>(1)?,
                    "createdAt": row.get::<_,i64>(2)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        context["skills"] = Value::Array(skills);
        context["apps"] = Value::Array(apps);
        context["enabled"] = json!(crate::engine::enabled());
        Ok(Json(context))
    })
    .await
}
fn summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,"createdAt":row.get::<_,i64>(2)?,
 "deadline":row.get::<_,i64>(3)?,"closedAt":row.get::<_,Option<i64>>(4)?,"version":row.get::<_,i64>(5)?}),
    )
}

async fn connect(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<crate::connect::ConnectRequest>,
) -> Reply {
    db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::connect::fetch(input).await.map(Json)
}
async fn dataset(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Reply {
    db.transact(move |conn, now| context::add(conn, owner(conn, &h)?, body, now).map(Json))
        .await
}
async fn link(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Reply {
    db.transact(move |conn, _| context::link(conn, owner(conn, &h)?, body).map(Json))
        .await
}
async fn remove_dataset(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| context::remove(conn, owner(conn, &h)?, &id, false).map(Json))
        .await
}
async fn remove_link(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| context::remove(conn, owner(conn, &h)?, &id, true).map(Json))
        .await
}
async fn generate(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<generator::Generate>,
) -> Reply {
    let selection = input.selection.clone();
    let meta = db
        .transact(move |conn, _| context::describe(conn, owner(conn, &h)?, &selection))
        .await?;
    generator::make(input, meta).await.map(Json)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Launch {
    title: String,
    html: String,
    selection: Vec<Selection>,
    deadline: i64,
}
async fn launch(State(db): State<Database>, h: HeaderMap, Json(input): Json<Launch>) -> Reply {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        label(&input.title)?;
        if input.deadline <= now || input.deadline > now + 365 * 86_400_000 {
            return Err(Error::bad("Choose an end time within the next year."));
        }
        generator::check(&input.html)?;
        let snap = context::project(conn, user, &input.selection)?.to_string();
        if snap.len() > 5_000_000 {
            return Err(Error::bad("Reduce the selected data to under 5 MB."));
        }
        let id = token();
        conn.execute(
            "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access)
    VALUES(?,?,?,?,?,?,?,?)",
            params![
                id,
                user,
                input.title.trim(),
                input.html,
                snap,
                now,
                input.deadline,
                token()
            ],
        )?;
        read(conn, Some(user), &id)
    })
    .await
}
fn read(conn: &Connection, user: Option<i64>, key: &str) -> Reply {
    let predicate = if user.is_some() {
        "owner=?1 AND id=?2"
    } else {
        "closed IS NULL AND access=?2 AND ?1 IS NULL"
    };
    let sql = format!(
        "SELECT id,title,created,deadline,closed,version,html,snapshot,state,access FROM custom_apps WHERE {predicate}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params![user, key])?;
    let r = rows.next()?.ok_or_else(|| {
        if user.is_some() {
            Error::missing()
        } else {
            Error::gone()
        }
    })?;
    let mut value = summary(r)?;
    value["html"] = json!(r.get::<_, String>(6)?);
    let mut snapshot: Value = serde_json::from_str(&r.get::<_, String>(7)?)?;
    value["data"] = snapshot["data"].take();
    value["links"] = snapshot["links"].take();
    value["state"] = serde_json::from_str(&r.get::<_, String>(8)?)?;
    if user.is_some() {
        value["token"] = json!(r.get::<_, Option<String>>(9)?);
    }
    Ok(Json(value))
}
async fn inspect(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |conn, _| read(conn, Some(owner(conn, &h)?), &id))
        .await
}
async fn close(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        conn.execute(
            "UPDATE custom_apps SET closed=?1,access=NULL
   WHERE id=?2 AND owner=?3 AND closed IS NULL",
            params![now, id, user],
        )?;
        read(conn, Some(user), &id)
    })
    .await
}
async fn open(State(db): State<Database>, Path(key): Path<String>) -> Reply {
    db.transact(move |conn, _| read(conn, None, &key)).await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write {
    version: i64,
    state: Value,
}
async fn save(
    State(db): State<Database>,
    Path(key): Path<String>,
    Json(body): Json<Write>,
) -> Reply {
    let data = body.state.to_string();
    if !body.state.is_object() || data.len() > 256_000 {
        return Err(Error::bad("Store an object up to 256 KB."));
    }
    db.transact(move |conn, _| {
        let current = conn
            .query_row(
                "SELECT version FROM custom_apps WHERE access=?1 AND closed IS NULL",
                [&key],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .ok_or_else(Error::gone)?;
        if current != body.version {
            return Err(Error::conflict(
                "Another viewer saved changes. Reload before editing.",
            ));
        }
        conn.execute(
            "UPDATE custom_apps SET state=?1,version=version+1 WHERE access=?2",
            params![data, key],
        )?;
        Ok(Json(json!({"version":current+1})))
    })
    .await
}

async fn owner_status(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |conn, _| {
        let result = conn
            .query_row(
                "SELECT version,closed IS NOT NULL FROM custom_apps WHERE owner=? AND id=?",
                params![owner(conn, &h)?, id],
                |r| Ok(json!({"version":r.get::<_,i64>(0)?,"closed":r.get::<_,bool>(1)?})),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        Ok(Json(result))
    })
    .await
}
async fn guest_status(State(db): State<Database>, Path(key): Path<String>) -> Reply {
    db.transact(move |conn, _| {
        let v = conn
            .query_row(
                "SELECT version FROM custom_apps WHERE access=? AND closed IS NULL",
                [key],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .ok_or_else(Error::gone)?;
        Ok(Json(json!({"version":v,"closed":false})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    title: String,
    html: String,
}
async fn save_skill(State(db): State<Database>, h: HeaderMap, Json(input): Json<Skill>) -> Reply {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let title = input.title.trim();
        label(title)?;
        generator::check(&input.html)?;
        let id = token();
        // Only the reusable document and title can cross this boundary.
        conn.execute(
            "INSERT INTO skills(id,owner,title,html,created) VALUES(?,?,?,?,?)",
            params![id, user, title, input.html, now],
        )?;
        Ok(Json(json!({"id":id,"title":title,"createdAt":now})))
    })
    .await
}
async fn get_skill(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |conn, _| {
        conn.query_row(
            "SELECT title,html FROM skills WHERE owner=? AND id=?",
            params![owner(conn, &h)?, id],
            |row| {
                Ok(Json(
                    json!({"title":row.get::<_,String>(0)?,"html":row.get::<_,String>(1)?}),
                ))
            },
        )
        .optional()?
        .ok_or_else(Error::missing)
    })
    .await
}
async fn remove_skill(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| {
        let count = conn.execute(
            "DELETE FROM skills WHERE owner=? AND id=?",
            params![owner(conn, &h)?, id],
        )?;
        if count == 0 {
            return Err(Error::missing());
        }
        Ok(Json(json!({})))
    })
    .await
}
