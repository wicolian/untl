// New cloud apps execute server actions in AWS. Existing local apps retain their original grants.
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
    crate::assignments::init(conn)?;
    crate::sheets::init(conn)?;
    crate::agent::init(conn)?;
    crate::standins::init(conn)?;
    context::init(conn)?;
    crate::cloud::init(conn)?;
    crate::slack::init(conn)?;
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
        .merge(crate::assignments::routes())
        .merge(crate::sheets::routes())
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
        .route("/api/share/{key}/action", post(action))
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
        context["products"] = crate::products::list(conn,user)?;
        context["skills"] = Value::Array(skills);
        context["apps"] = Value::Array(apps);
        context["guidance"]=json!(crate::guide::enabled());
        context["enabled"] = json!(crate::engine::enabled());
        context["runtime"] = json!(if crate::cloud::origin().is_some() {
            "aws"
        } else {
            "local"
        });
        context["slack"] =
            json!({"available":crate::slack::active(),"private":std::env::var_os("UNTL_SLACK_PRIVATE_USER").is_some(),"linked":crate::pairing::linked(conn,user)?});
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
pub struct Launch {
    #[serde(default, rename = "accessPlan")]
    pub access_plan: Option<Value>,
    #[serde(default, rename = "embedOrigin")]
    pub embed_origin: Option<String>,
    #[serde(default, rename = "productVersions")]
    pub product_versions: Option<std::collections::BTreeMap<String, i64>>,
    pub title: String,
    pub html: String,
    pub selection: Vec<Selection>,
    pub deadline: i64,
    #[serde(default)]
    pub server: String,
}
async fn launch(State(db): State<Database>, h: HeaderMap, Json(input): Json<Launch>) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    publish(&db, user, input).await.map(Json)
}

pub async fn publish(db: &Database, user: i64, input: Launch) -> Outcome<Value> {
    label(&input.title)?;
    generator::check(&input.html)?;
    if input.server.len() > 32_000 {
        return Err(Error::bad("Keep the action under 32 KB."));
    }
    let remote = crate::cloud::origin().is_some();
    if !remote && !input.server.is_empty() {
        return Err(Error::bad("Server actions need a configured AWS runtime."));
    }
    let access_plan = input.access_plan;
    if input.embed_origin.is_some() && access_plan.is_none() {
        return Err(Error::bad("Assign recipients before enabling embeds."));
    }
    if access_plan.is_some() && !remote {
        return Err(Error::bad("Assigned access requires the cloud runtime."));
    }
    let selection = input.selection;
    let (mut launch,versions,access_plan)=db.transact(move|conn,now|{
        if input.deadline<=now || input.deadline>now+365*86_400_000{return Err(Error::bad("Choose an end time within the next year."))}
        let snap=context::project(conn,user,&selection)?;
        if snap.to_string().len()>5_000_000{return Err(Error::bad("Reduce the selected data to under 5 MB."))}
        let versions=crate::products::versions(conn,user,&selection)?;
        if let Some(expected)=input.product_versions &&
          expected!=versions.iter().cloned().collect() {
            return Err(Error::conflict("A product view changed. Refresh the attached data and review the new preview before launching."));
        }
        let assignments=access_plan.as_ref().map(|plan|crate::scope::project(conn,user,&selection,plan,now,input.deadline)).transpose()?;
        let mut payload=json!({"id":token(),"token":token(),"createdAt":now,"deadline":input.deadline,
        "title":input.title.trim(),"html":input.html,"version":0,"state":{},"data":snap["data"],"links":snap["links"]});
        if let Some(slots)=assignments {
            payload["data"]=json!({});
            payload["links"]=json!([]);
            payload["assignments"]=slots;
            if let Some(origin)=input.embed_origin{payload["embedOrigin"]=json!(origin);}
        }
        Ok((payload,versions,access_plan))
    }).await?;
    let ident = launch["id"]
        .as_str()
        .ok_or_else(Error::internal)?
        .to_owned();
    let guest = if remote {
        Some(crate::cloud::deploy(launch.clone(), &input.server).await?)
    } else {
        None
    };
    let id = ident.clone();
    let saved=db.transact(move|conn,_|{
      let mut snap=json!({"data":launch["data"].take(),"links":launch["links"].take()});
      let mut initial=json!({});
      if let Some(plan)=access_plan {
        // No local public grant or unsliced snapshot for assigned deployments.
        snap["accessPlan"]=plan;
        snap["embedOrigin"]=launch["embedOrigin"].take();
        launch["token"]=Value::Null;
        let mut slots=launch["assignments"].take();
        for slot in slots.as_array_mut().ok_or_else(Error::internal)? {
            let obj=slot.as_object_mut().ok_or_else(Error::internal)?;
            obj.remove("data"); obj.remove("links");
            slot["revoked"]=json!(false);slot["version"]=json!(0);slot["state"]=json!({});
        }
        initial=json!({"assignments":slots,"history":[]});
      }
      conn.execute(
       "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access,state) VALUES(?,?,?,?,?,?,?,?,?)",
       params![id,user,launch["title"].as_str(),launch["html"].as_str(),snap.to_string(),launch["createdAt"].as_i64(),input.deadline,launch["token"].as_str(),initial.to_string()]
      )?;
      for (product,version) in versions {
          conn.execute("INSERT INTO product_runs(product,app,version) VALUES(?,?,?)",params![product,id,version])?;
      }
      if let Some(host)=guest{conn.execute("INSERT INTO deployments(id,origin,server) VALUES(?,?,?)",params![id,host,input.server])?;}
      Ok(read(conn,Some(user),&id)?.0)
    }).await;
    if saved.is_err() && remote {
        crate::cloud::discard(&ident).await;
    }
    saved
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
        if snapshot["accessPlan"].is_object() {
            value["accessPlan"] = snapshot["accessPlan"].take();
            value["embedOrigin"] = snapshot["embedOrigin"].take();
        } else {
            value["token"] = json!(r.get::<_, Option<String>>(9)?);
        }
        value["destinations"] = crate::products::destinations(conn, key)?;
        if let Some((host, server, _)) = crate::cloud::deployment(conn, key)? {
            value["guestOrigin"] = json!(host);
            value["serverEnabled"] = json!(!server.is_empty());
            value["server"] = json!(server);
        }
    }
    Ok(Json(value))
}
async fn inspect(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    status(&db, user, id, false).await.map(Json)
}
async fn close(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    status(&db, user, id, true).await.map(Json)
}
pub async fn status(db: &Database, user: i64, id: String, close: bool) -> Outcome<Value> {
    crate::cloud::sync(db, user, &id, close).await?;
    db.transact(move|conn,now|{
        if close {conn.execute("UPDATE custom_apps SET closed=?1,access=NULL WHERE id=?2 AND owner=?3 AND closed IS NULL", params![now,id,user])?;}
        Ok(read(conn,Some(user),&id)?.0)
    }).await
}
async fn open(State(db): State<Database>, Path(key): Path<String>) -> Reply {
    if let Some(reply) = crate::cloud::proxy(&db, &key, "", None).await? {
        return Ok(Json(reply));
    }
    db.transact(move |conn, _| read(conn, None, &key)).await
}
async fn action(
    State(db): State<Database>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Reply {
    crate::cloud::proxy(&db, &key, "/action", Some(body))
        .await?
        .map(Json)
        .ok_or_else(Error::gone)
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
    if let Some(reply) = crate::cloud::proxy(
        &db,
        &key,
        "",
        Some(json!({"state":body.state,"version":body.version})),
    )
    .await?
    {
        return Ok(Json(reply));
    }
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
    let headers = h.clone();
    let user = db.transact(move |conn, _| owner(conn, &headers)).await?;
    crate::cloud::sync(&db, user, &id, false).await?;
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
    if let Some(reply) = crate::cloud::proxy(&db, &key, "/status", None).await? {
        return Ok(Json(reply));
    }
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
    #[serde(default)]
    server: String,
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
        // Save only the title and code. Grants, data and results stay with the app.
        conn.execute(
            "INSERT INTO skills(id,owner,title,html,created) VALUES(?,?,?,?,?)",
            params![id, user, title, input.html, now],
        )?;
        if !input.server.is_empty() {
            if input.server.len() > 32000 {
                return Err(Error::bad("Keep the action under 32 KB."));
            }
            conn.execute(
                "INSERT INTO skill_actions(id,server) VALUES(?,?)",
                params![id, input.server],
            )?;
        }
        Ok(Json(json!({"id":id,"title":title,"createdAt":now})))
    })
    .await
}
async fn get_skill(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |conn, _| {
        conn.query_row(
            "SELECT title,html,server FROM skills LEFT JOIN skill_actions USING(id) WHERE owner=? AND id=?",
            params![owner(conn, &h)?, id],
            |row| {
                let mut value=json!({"title":row.get::<_,String>(0)?,"html":row.get::<_,String>(1)?});
                if let Some(server)=row.get::<_,Option<String>>(2)?{value["server"]=json!(server);}
                Ok(Json(value))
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
            params![owner(conn, &h)?, &id],
        )?;
        if count == 0 {
            return Err(Error::missing());
        }
        conn.execute("DELETE FROM skill_actions WHERE id=?", [id])?;
        Ok(Json(json!({})))
    })
    .await
}
