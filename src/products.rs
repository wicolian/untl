//! Product views are updated by an outbound connector. Its credential grants
//! exactly one sync endpoint and never authorizes a workspace request.
use crate::{
    api::{Error, Outcome, owner},
    context,
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
type Reply = Outcome<Json<Value>>;
const LIFETIME: i64 = 90 * 86_400_000;

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS products(
 id TEXT PRIMARY KEY, owner INTEGER NOT NULL, name TEXT NOT NULL, spec TEXT NOT NULL,
 digest BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL, feedback INTEGER NOT NULL,
 version INTEGER NOT NULL DEFAULT 0, updated INTEGER, revision TEXT NOT NULL DEFAULT '',
 UNIQUE(owner,name));
 CREATE TABLE IF NOT EXISTS product_runs(
 product TEXT REFERENCES products(id) ON DELETE CASCADE, app TEXT NOT NULL, version INTEGER NOT NULL,
 PRIMARY KEY(product,app));
 CREATE INDEX IF NOT EXISTS product_app ON product_runs(app);
 CREATE TABLE IF NOT EXISTS outbox(
 id TEXT PRIMARY KEY, product TEXT REFERENCES products(id) ON DELETE CASCADE,
 app TEXT NOT NULL,path TEXT NOT NULL,body TEXT NOT NULL,approved INTEGER NOT NULL,delivered INTEGER,
 UNIQUE(product,app,path));
 CREATE INDEX IF NOT EXISTS pending_results ON outbox(product,delivered,approved);")?;
    crate::live_queries::init(c)?;
    Ok(())
}
pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/products", post(create))
        .route("/api/products/github", post(github))
        .route("/api/products/sync", post(sync))
        .route("/api/products/{id}/rotate", post(rotate))
        .route("/api/products/{id}/disconnect", post(disconnect))
        .route("/api/products/{id}/approve", post(queue))
        .merge(crate::live_queries::routes())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Spec {
    name: String,
    description: String,
    fields: Vec<String>,
    key: String,
    feedback: bool,
    #[serde(default)]
    params: Vec<String>,
}
pub fn list(c: &Connection, user: i64) -> Outcome<Value> {
    let mut q = c.prepare(
        "SELECT id,spec,version,updated,revision,expires,
 (SELECT count(*) FROM outbox WHERE product=p.id AND delivered IS NULL),
 (SELECT count(*) FROM outbox WHERE product=p.id AND delivered IS NOT NULL)
 FROM products p WHERE owner=? ORDER BY name",
    )?;
    let mut rs = q.query([user])?;
    let mut result = vec![];
    while let Some(row) = rs.next()? {
        let id: String = row.get(0)?;
        let spec: Spec = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let version: i64 = row.get(2)?;
        result.push(json!({"id":id,"name":spec.name,"description":spec.description,"fields":spec.fields,
 "feedback":spec.feedback,"key":spec.key,"version":version,"datasetId":(version>0).then_some(&id),
 "updatedAt":row.get::<_,Option<i64>>(3)?,"revision":row.get::<_,String>(4)?,"expiresAt":row.get::<_,i64>(5)?,
 "pending":row.get::<_,i64>(6)?,"delivered":row.get::<_,i64>(7)?,
 "params":spec.params,"requests":crate::live_queries::list(c,user,&id,crate::model::now())?}));
    }
    Ok(Value::Array(result))
}
fn issued(c: &Connection, user: i64, id: &str, secret: String) -> Reply {
    let view = list(c, user)?
        .as_array_mut()
        .and_then(|a| a.iter_mut().find(|x| x["id"] == id).map(Value::take))
        .ok_or_else(Error::missing)?;
    Ok(Json(json!({"product":view,"token":secret})))
}
fn credential() -> (String, Vec<u8>) {
    let raw = format!("untlview_{}", token());
    let digest = Sha256::digest(raw.as_bytes()).to_vec();
    (raw, digest)
}
async fn create(State(db): State<Database>, h: HeaderMap, Json(spec): Json<Spec>) -> Reply {
    db.transact(move |c, now| create_view(c, owner(c, &h)?, spec, now))
        .await
}
fn create_view(c: &Connection, user: i64, mut spec: Spec, now: i64) -> Reply {
    spec.name = spec.name.trim().to_string();
    context::safe_name(&spec.name)?;
    spec.fields = context::field_list(spec.fields)?;
    spec.params = spec
        .params
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if spec.params.len() > 10 {
        return Err(Error::bad("Choose up to 10 allowed query parameters."));
    }
    let mut seen = HashSet::new();
    for p in &spec.params {
        context::safe_name(p)?;
        if !seen.insert(p.clone()) {
            return Err(Error::bad("Parameter names must be unique."));
        }
    }
    spec.key = spec.key.trim().to_string();
    if !spec.key.is_empty() && !spec.fields.contains(&spec.key) {
        return Err(Error::bad("Select a key from the approved fields."));
    }
    context::text(
        &spec.description,
        2000,
        true,
        "Keep product context under 2,000 characters.",
    )?;
    if spec.description.trim().is_empty() {
        return Err(Error::bad("Describe what this product view means."));
    }
    if c.query_row("SELECT EXISTS(SELECT 1 FROM products WHERE owner=?1 AND name=?2 UNION ALL SELECT 1 FROM datasets WHERE owner=?1 AND name=?2)",params![user,spec.name],|r|r.get::<_,bool>(0))?{return Err(Error::conflict("A source with this name already exists."))}
    let count: i64 = c.query_row("SELECT count(*) FROM products WHERE owner=?", [user], |r| {
        r.get(0)
    })?;
    if count >= 50 {
        return Err(Error::bad("Disconnect an unused product view first."));
    }
    let id = token();
    let (raw, digest) = credential();
    c.execute(
        "INSERT INTO products(id,owner,name,spec,digest,expires,feedback) VALUES(?,?,?,?,?,?,?)",
        params![
            id,
            user,
            spec.name,
            serde_json::to_string(&spec)?,
            digest,
            now + LIFETIME,
            spec.feedback
        ],
    )?;
    issued(c, user, &id, raw)
}
async fn rotate(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let (raw, digest) = credential();
        if c.execute(
            "UPDATE products SET digest=?,expires=? WHERE owner=? AND id=?",
            params![digest, now + LIFETIME, user, id],
        )? != 1
        {
            return Err(Error::missing());
        }
        issued(c, user, &id, raw)
    })
    .await
}
async fn disconnect(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |c, _| {
        let user = owner(c, &h)?;
        if c.execute(
            "DELETE FROM products WHERE owner=? AND id=?",
            params![user, id],
        )? != 1
        {
            return Err(Error::missing());
        }
        c.execute(
            "UPDATE datasets SET body=json_set(body,'$.provider','json',
                '$.origin','Disconnected product snapshot') WHERE owner=? AND id=?",
            params![user, id],
        )?;
        Ok(Json(json!({})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SyncInput {
    rows: Vec<Value>,
    revision: String,
    #[serde(default)]
    acknowledged: Vec<String>,
    #[serde(default, rename = "ackOnly")]
    ack_only: bool,
    #[serde(default)]
    live: Vec<crate::live_queries::Answer>,
}
async fn sync(State(db): State<Database>, h: HeaderMap, Json(input): Json<SyncInput>) -> Reply {
    let key = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| s.starts_with("untlview_") && s.len() == 73)
        .ok_or_else(Error::signed_out)?;
    let digest = Sha256::digest(key.as_bytes()).to_vec();
    db.transact(move |c, now| synchronize(c, &digest, input, now))
        .await
}

fn synchronize(c: &Connection, digest: &[u8], input: SyncInput, now: i64) -> Reply {
    let (id,user,spec,mut version,last,mut updated):(String,i64,String,i64,String,Option<i64>)=
 c.query_row("SELECT id,owner,spec,version,revision,updated FROM products WHERE digest=? AND expires>?",
 params![digest,now],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?.ok_or_else(Error::signed_out)?;
    let spec: Spec = serde_json::from_str(&spec)?;
    if input.acknowledged.len() > 10 {
        return Err(Error::bad("Acknowledge at most ten results."));
    }
    // A late write receipt must not overwrite a newer view, even if a second
    // connector refreshed the rows while the first was writing to PostgreSQL.
    if !input.ack_only {
        if input.revision.trim().is_empty()
            || input.revision.len() > 128
            || input.revision.chars().any(char::is_control)
        {
            return Err(Error::bad("Provide a short source revision."));
        }
        if last != input.revision {
            let snapshot = json!({
             "name":spec.name,"fields":spec.fields,"key":spec.key,"provider":"product",
             "origin":"Product SDK","description":spec.description,"rows":input.rows
            });
            context::save_dataset(c, user, snapshot, now, Some(&id))?;
            version += 1;
        }
        updated = Some(now);
        c.execute(
            "UPDATE products SET revision=?,version=?,updated=? WHERE id=?",
            params![input.revision, version, now, id],
        )?;
    }
    for item in input.acknowledged {
        if c.execute(
            "UPDATE outbox SET delivered=coalesce(delivered,?) WHERE id=? AND product=?",
            params![now, item, id],
        )? != 1
        {
            return Err(Error::missing());
        }
    }
    let mut q=c.prepare("SELECT body FROM outbox WHERE product=? AND delivered IS NULL ORDER BY approved,id LIMIT 10")?;
    let mut feedback = vec![];
    for v in q.query_map([&id], |r| r.get::<_, String>(0))? {
        feedback.push(serde_json::from_str::<Value>(&v?)?)
    }
    crate::live_queries::receive(c, user, &id, &serde_json::to_value(&spec)?, input.live, now)?;
    let live = crate::live_queries::pending(c, &id, now)?;
    Ok(Json(
        json!({"version":version,"updatedAt":updated,"feedback":feedback,"supportsAckOnly":true,"live":live}),
    ))
}

pub fn versions(
    c: &Connection,
    user: i64,
    selection: &[context::Selection],
) -> Outcome<Vec<(String, i64)>> {
    let mut versions = vec![];
    for s in selection {
        if let Some(version) = c
            .query_row(
                "SELECT version FROM products WHERE owner=? AND id=?",
                params![user, s.id],
                |r| r.get(0),
            )
            .optional()?
        {
            versions.push((s.id.clone(), version))
        }
    }
    Ok(versions)
}
pub fn destinations(c: &Connection, app: &str) -> Outcome<Value> {
    let mut q=c.prepare("SELECT p.id,p.name,r.version FROM product_runs r JOIN products p ON p.id=r.product WHERE r.app=? AND p.feedback=1 ORDER BY p.name")?;
    let mut rs = q.query([app])?;
    let mut targets = vec![];
    while let Some(r) = rs.next()? {
        let id: String = r.get(0)?;
        let mut history =
            c.prepare("SELECT path,delivered IS NOT NULL FROM outbox WHERE product=? AND app=?")?;
        let mut rows = history.query(params![id, app])?;
        let mut deliveries = vec![];
        while let Some(v) = rows.next()? {
            deliveries.push(json!({"path":serde_json::from_str::<Value>(&v.get::<_,String>(0)?)?,"delivered":v.get::<_,bool>(1)?}));
        }
        targets.push(json!({"id":id,"name":r.get::<_,String>(1)?,"version":r.get::<_,i64>(2)?,"deliveries":deliveries}));
    }
    Ok(Value::Array(targets))
}
async fn queue(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Approval>,
) -> Reply {
    db.transact(move |c, now| approve(c, owner(c, &h)?, &id, input, now).map(Json))
        .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Approval {
    app_id: String,
    path: Vec<String>,
    fields: Vec<String>,
}

fn approve(
    conn: &Connection,
    owner: i64,
    product: &str,
    body: Approval,
    now: i64,
) -> Outcome<Value> {
    if body.path.is_empty() || body.path.len() > 4 {
        return Err(Error::bad(
            "Select a flat results table with up to 500 rows.",
        ));
    }
    for key in &body.path {
        if key.trim().is_empty() {
            return Err(Error::bad(
                "Select a flat results table with up to 500 rows.",
            ));
        }
        context::safe_name(key)?;
    }
    let fields = context::field_list(body.fields)?;
    let record: Option<(String, String)> = conn
        .query_row(
            "SELECT ca.title, ca.state \
             FROM custom_apps ca \
             JOIN product_runs pr ON pr.app = ca.id \
             JOIN products p ON p.id = pr.product AND p.owner = ca.owner \
             WHERE ca.owner = ?1 AND ca.id = ?2 AND pr.product = ?3 \
             AND ca.closed IS NOT NULL AND p.feedback = 1",
            params![owner, body.app_id, product],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (app_title, state_text) = record.ok_or(Error::missing())?;

    let state: Value = serde_json::from_str(&state_text)?;
    let mut current = &state;
    for key in &body.path {
        if current.is_array() {
            return Err(Error::bad(
                "Select a flat results table with up to 500 rows.",
            ));
        }
        let map = current
            .as_object()
            .ok_or_else(|| Error::bad("Select a results table."))?;
        current = map.get(key.as_str()).ok_or(Error::missing())?;
    }
    let table = current
        .as_array()
        .ok_or_else(|| Error::bad("Select a results table."))?;
    if table.is_empty() || table.len() > 500 {
        return Err(Error::bad(
            "Select a flat results table with up to 500 rows.",
        ));
    }

    let mut rows: Vec<Value> = Vec::with_capacity(table.len());
    for entry in table {
        let entry = entry
            .as_object()
            .ok_or_else(|| Error::bad("Select a results table."))?;
        let mut row = Map::new();
        for field in &fields {
            let value = entry.get(field.as_str()).ok_or(Error::missing())?;
            if value.is_object() || value.is_array() {
                return Err(Error::bad(
                    "Select a flat results table with up to 500 rows.",
                ));
            }
            row.insert(field.clone(), value.clone());
        }
        if row
            .values()
            .all(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()))
        {
            return Err(Error::bad(
                "Every approved record needs at least one nonempty value.",
            ));
        }
        rows.push(Value::Object(row));
    }

    let approval_id = token();
    let payload = json!({
        "id": approval_id,
        "appId": body.app_id,
        "appTitle": app_title,
        "table": body.path.join("."),
        "rows": rows,
        "approvedAt": now,
    });
    let payload_text = serde_json::to_string(&payload)?;
    if payload_text.len() > 128 * 1024 {
        return Err(Error::bad(
            "Select fewer fields to keep the result under 128 KB.",
        ));
    }
    let path_text = serde_json::to_string(&body.path)?;

    let existing: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT id, delivered FROM outbox WHERE product = ?1 AND app = ?2 AND path = ?3",
            params![product, body.app_id, path_text],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((id, delivered)) = existing {
        return Ok(json!({ "id": id, "delivered": delivered.is_some() }));
    }

    conn.execute(
        "INSERT INTO outbox (id, product, app, path, body, approved, delivered) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
        params![
            approval_id,
            product,
            body.app_id,
            path_text,
            payload_text,
            now
        ],
    )?;

    Ok(json!({ "id": approval_id, "delivered": false }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Repo {
    repo: String,
    path: String,
    #[serde(rename = "ref")]
    branch: String,
}
async fn github(State(db): State<Database>, h: HeaderMap, Json(spec): Json<Repo>) -> Reply {
    db.transact(move |c, _| owner(c, &h)).await?;
    let segment = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.bytes()
                .all(|x| x.is_ascii_alphanumeric() || b"_.-".contains(&x))
    };
    if spec.repo.split('/').count() != 2
        || [&spec.repo, &spec.path, &spec.branch]
            .iter()
            .any(|v| v.len() > 256 || !v.split('/').all(segment))
        || ![".md", ".txt", ".json", ".yaml", ".yml"]
            .iter()
            .any(|ext| spec.path.to_lowercase().ends_with(ext))
    {
        return Err(Error::bad(
            "Choose a public GitHub repository, ref and a Markdown, text, JSON or YAML file.",
        ));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| Error::internal())?;
    let bad = || {
        Error::bad(
            "Could not read this public file. Check the repository, file and ref, or paste a description.",
        )
    };
    let mut r = client
        .get(format!(
            "https://api.github.com/repos/{}/contents/{}?ref={}",
            spec.repo, spec.path, spec.branch
        ))
        .header("user-agent", "Untl-product-views")
        .header("accept", "application/vnd.github.raw+json")
        .send()
        .await
        .map_err(|_| bad())?;
    if !r.status().is_success() {
        return Err(bad());
    }
    let mut bytes = vec![];
    while let Some(chunk) = r.chunk().await.map_err(|_| bad())? {
        if bytes.len() + chunk.len() > 512 * 1024 {
            return Err(Error::bad(
                "Select a smaller context file (512 KB or less).",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let revision = format!("{:x}", Sha256::digest(&bytes));
    let description: String = std::str::from_utf8(&bytes)
        .map_err(|_| bad())?
        .replace('\r', "")
        .trim()
        .chars()
        .take(2000)
        .collect();
    if description.is_empty() {
        return Err(bad());
    }
    Ok(Json(json!({"description":description,"revision":revision})))
}
