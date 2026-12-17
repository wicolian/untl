// IAM bridge for assigned access: server resolves the actor from the session
// and the member id from the database; the client controls neither.
use crate::{
    api::{self, Error, Outcome},
    cloud,
    db::Database,
    model,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS member_ids(
            owner INTEGER PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
            id TEXT NOT NULL UNIQUE
        );",
    )?;
    crate::participant_agents::init(db)?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/access", post(access))
        .route("/api/identity", get(identity_get).post(identity_post))
        .route("/api/participate/{id}", get(read).post(save))
        .route("/api/participate/{id}/status", get(status))
        .route("/api/participate/{id}/embed", post(embed))
        .route("/api/participate/{id}/action", post(action))
        .merge(crate::participant_agents::routes())
}

/// Resolve the stable member id for the signed-in account without creating one.
pub(crate) fn member(c: &Connection, owner: i64) -> Outcome<String> {
    c.query_row("SELECT id FROM member_ids WHERE owner=?", [owner], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(Error::unassigned)
}

// A view is a freshness check for forms left open across a change of account.
// It has no authority of its own. Only the session can identify the recipient.
pub(crate) fn view_id(id: &str, member: &str) -> String {
    use sha2::{Digest, Sha256};
    format!(
        "{:x}",
        Sha256::digest(format!("untl-view-v1:{id}:{member}"))
    )
}

/// All participation calls enforce a signed-in session and use only the
/// server-resolved owner and member id. The URL id selects the shared run,
/// not the actor.
async fn forward(
    db: Database,
    h: HeaderMap,
    id: String,
    method: &'static str,
    mut body: Value,
) -> Outcome<Json<Value>> {
    let member = db
        .transact(move |c, _| member(c, api::owner(c, &h)?))
        .await?;
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    let view = view_id(&id, &member);
    let reading = matches!(method, "read" | "status");
    if !reading && body.as_object_mut().and_then(|m| m.remove("view")) != Some(json!(view)) {
        return Err(Error::unassigned());
    }
    let mut result = cloud::call(
        json!({"op":"participant","id":id,"member":member,"method":method,"body":body}),
    )
    .await?;
    if reading {
        result["view"] = json!(view);
    }
    Ok(Json(result))
}

async fn access(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(change): Json<Value>,
) -> Outcome<Json<Value>> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Change {
        slot: String,
        version: i64,
        member: Option<String>,
        deadline: i64,
    }
    if change.get("member").is_none() {
        return Err(Error::bad(
            "Select a recipient or explicitly revoke access.",
        ));
    }
    let change: Change =
        serde_json::from_value(change).map_err(|_| Error::bad("Invalid access change."))?;
    let checked = id.clone();
    db.transact(move |c, _| {
        let user = api::owner(c, &h)?;
        let snapshot = c
            .query_row(
                "SELECT snapshot FROM custom_apps WHERE id=? AND owner=? AND closed IS NULL",
                params![checked, user],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if !serde_json::from_str::<Value>(&snapshot)?["accessPlan"].is_object() {
            return Err(Error::missing());
        }
        Ok(())
    })
    .await?;
    let latest = cloud::call(
        json!({"op":"access","id":id,"slot":change.slot,"version":change.version,
        "member":change.member,"deadline":change.deadline}),
    )
    .await?;
    // Never allow a grant to follow a reassigned slot or a reactivated member.
    db.transact(move |c, _| {
        c.execute("DELETE FROM participant_agent_tokens WHERE app=?", [&id])?;
        if let (Some(state), Some(version))=(latest["state"].as_object(),latest["version"].as_i64()) {
            c.execute("UPDATE custom_apps SET state=?1, version=?2 WHERE id=?3 AND version<=?2 AND EXISTS(SELECT 1 FROM assignment_steps WHERE app=?3)",
                params![serde_json::to_string(state)?,version,id])?;
        }
        Ok(())
    })
    .await?;
    Ok(Json(json!({"updated":true})))
}

async fn identity_get(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let id = member(c, api::owner(c, &h)?)?;
        Ok(Json(json!({"id":id})))
    })
    .await
}

async fn identity_post(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    if body != json!({}) {
        return Err(Error::bad("Empty body required."));
    }
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        // INSERT OR IGNORE inside the serialized transaction keeps the id
        // stable across concurrent requests from the same account.
        let id = model::token();
        c.execute(
            "INSERT OR IGNORE INTO member_ids(owner,id) VALUES(?,?)",
            params![owner, id],
        )?;
        let id: String = c.query_row("SELECT id FROM member_ids WHERE owner=?", [owner], |r| {
            r.get(0)
        })?;
        Ok(Json(json!({"id":id})))
    })
    .await
}

async fn read(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    forward(db, h, id, "read", Value::Null).await
}

async fn status(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    forward(db, h, id, "status", Value::Null).await
}

async fn action(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    forward(db, h, id, "action", body).await
}

async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    forward(db, h, id, "save", body).await
}

async fn embed(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    forward(db, h, id, "embed", body).await
}
