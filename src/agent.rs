// Agent access is limited to stand-ins. Account and issuance endpoints always
// authenticate with a signed-in browser session.
use crate::{
    api::{self, Error, Outcome},
    db::Database,
    model,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS agent_grants(owner INTEGER PRIMARY KEY, digest BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL);")?;
    Ok(())
}
pub fn owner(db: &Connection, h: &HeaderMap) -> Outcome<i64> {
    let Some(auth) = h.get("authorization") else {
        return api::owner(db, h);
    };
    let token = auth
        .to_str()
        .ok()
        .and_then(|s| s.strip_prefix("Bearer untl_"))
        .filter(|s| s.len() == 64)
        .ok_or_else(Error::signed_out)?;
    db.query_row(
        "SELECT owner FROM agent_grants WHERE digest=? AND expires>?",
        params![Sha256::digest(token.as_bytes()).to_vec(), model::now()],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(Error::signed_out)
}
pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/agent", get(status).post(issue))
        .route("/api/agent/revoke", post(revoke))
}
async fn status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let expires: Option<i64> = c
            .query_row(
                "SELECT expires FROM agent_grants WHERE owner=? AND expires>?",
                params![api::owner(c, &h)?, now],
                |r| r.get(0),
            )
            .optional()?;
        Ok(Json(json!({"expires":expires})))
    })
    .await
}
async fn issue(
    State(db): State<Database>,
    h: HeaderMap,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move|c,now|{
        let user=api::owner(c,&h)?;
        let token=model::token();
        let expires=now+86400000;
        c.execute("INSERT INTO agent_grants(owner,digest,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",params![user,Sha256::digest(token.as_bytes()).to_vec(),expires])?;
        Ok(Json(json!({"token":format!("untl_{token}"),"expires":expires})))
    }).await
}
async fn revoke(
    State(db): State<Database>,
    h: HeaderMap,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        c.execute(
            "DELETE FROM agent_grants WHERE owner=?",
            [api::owner(c, &h)?],
        )?;
        Ok(Json(json!({})))
    })
    .await
}
