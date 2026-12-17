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
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS agent_grants(owner INTEGER PRIMARY KEY, digest BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL, drafts INTEGER NOT NULL DEFAULT 0);")?;
    // Tokens issued before app drafting existed have no permission column row.
    let mut columns = db.prepare("PRAGMA table_info(agent_grants)")?;
    let names = columns
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !names.iter().any(|name| name == "drafts") {
        db.execute_batch(
            "ALTER TABLE agent_grants ADD COLUMN drafts INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    Ok(())
}
fn token_digest(h: &HeaderMap) -> Outcome<Vec<u8>> {
    let auth = h.get("authorization").ok_or_else(Error::signed_out)?;
    let token = auth
        .to_str()
        .ok()
        .and_then(|s| s.strip_prefix("Bearer untl_"))
        .filter(|s| s.len() == 64)
        .ok_or_else(Error::signed_out)?;
    Ok(Sha256::digest(token.as_bytes()).to_vec())
}
pub fn owner(db: &Connection, h: &HeaderMap) -> Outcome<i64> {
    if !h.contains_key("authorization") {
        return api::owner(db, h);
    }
    let digest = token_digest(h)?;
    db.query_row(
        "SELECT owner FROM agent_grants WHERE digest=? AND expires>?",
        params![digest, model::now()],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(Error::signed_out)
}
/// App drafting needs a separate permission that older tokens never have.
pub fn draft_owner(db: &Connection, h: &HeaderMap) -> Outcome<i64> {
    let digest = token_digest(h)?;
    let row: Option<(i64, i64)> = db
        .query_row(
            "SELECT owner, drafts FROM agent_grants WHERE digest=? AND expires>?",
            params![digest, model::now()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Err(Error::signed_out()),
        Some((owner, drafts)) if drafts != 0 => Ok(owner),
        Some(_) => Err(Error::forbidden(
            "This agent token cannot draft apps. Create a token with app drafting turned on in Studio.",
        )),
    }
}
pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/agent", get(status).post(issue))
        .route("/api/agent/revoke", post(revoke))
}
async fn status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let grant: Option<(i64, i64)> = c
            .query_row(
                "SELECT expires, drafts FROM agent_grants WHERE owner=? AND expires>?",
                params![api::owner(c, &h)?, now],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(Json(match grant {
            Some((expires, drafts)) => json!({"expires":expires,"drafts":drafts != 0}),
            None => json!({"expires":null,"drafts":false}),
        }))
    })
    .await
}
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Issue {
    #[serde(default)]
    drafts: bool,
}
async fn issue(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Issue>,
) -> Outcome<Json<Value>> {
    db.transact(move|c,now|{
        let user=api::owner(c,&h)?;
        let token=model::token();
        let expires=now+86400000;
        let drafts = if input.drafts { 1 } else { 0 };
        c.execute("INSERT INTO agent_grants(owner,digest,expires,drafts) VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,expires=excluded.expires,drafts=excluded.drafts",params![user,Sha256::digest(token.as_bytes()).to_vec(),expires,drafts])?;
        Ok(Json(json!({"token":format!("untl_{token}"),"expires":expires,"drafts":input.drafts})))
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
