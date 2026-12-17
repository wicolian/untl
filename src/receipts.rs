//! A receipt for each model call: what was asked for, what answered, tokens and time.
//! Receipts hold no prompt text and no rows.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::get};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const MAX_RECEIPTS: i64 = 50;

pub fn init(conn: &rusqlite::Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS receipts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner INTEGER NOT NULL REFERENCES owners(id),
            at INTEGER NOT NULL,
            body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS receipt_by_owner ON receipts(owner, id DESC);",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Receipt {
    /// nexus, byok (the user's own key) or operator (a server key for advisers).
    pub source: String,
    pub provider: String,
    pub kind: String,
    pub requested: String,
    pub model: String,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub tokens: u64,
    pub ms: u64,
    pub ultrafast: bool,
    pub at: i64,
}

pub fn ultrafast(model: &str) -> bool {
    model.ends_with("-ultrafast")
}

/// Build a receipt from the provider response. Only the response's `model`
/// field and token usage are read; content, messages and prompts are ignored.
pub fn make(
    source: &str,
    provider: &str,
    kind: &str,
    requested: &str,
    response: &Value,
    ms: u64,
) -> Receipt {
    let model = response["model"]
        .as_str()
        .filter(|m| !m.trim().is_empty())
        .unwrap_or(requested)
        .to_string();
    let usage = &response["usage"];
    let prompt_tokens = usage["prompt_tokens"]
        .as_u64()
        .or_else(|| usage["input_tokens"].as_u64())
        .unwrap_or(0);
    let completion_tokens = usage["completion_tokens"]
        .as_u64()
        .or_else(|| usage["output_tokens"].as_u64())
        .unwrap_or(0);
    let tokens = usage["total_tokens"]
        .as_u64()
        .unwrap_or(prompt_tokens + completion_tokens);
    Receipt {
        source: source.to_string(),
        provider: provider.to_string(),
        kind: kind.to_string(),
        requested: requested.to_string(),
        ultrafast: ultrafast(&model),
        model,
        prompt_tokens,
        completion_tokens,
        tokens,
        ms,
        at: crate::model::now(),
    }
}

pub async fn record(db: &Database, user: i64, receipt: &Receipt) -> Outcome<()> {
    let body = serde_json::to_string(receipt)?;
    let at = receipt.at;
    db.transact(move |conn, _| {
        conn.execute(
            "INSERT INTO receipts(owner,at,body) VALUES(?1,?2,?3)",
            params![user, at, body],
        )?;
        conn.execute(
            "DELETE FROM receipts WHERE owner=?1 AND id NOT IN
             (SELECT id FROM receipts WHERE owner=?1 ORDER BY id DESC LIMIT ?2)",
            params![user, MAX_RECEIPTS],
        )?;
        Ok(())
    })
    .await
}

/// Record a receipt returned as JSON by a model call. Unknown fields are
/// rejected, so a prompt or row can never be stored through this path.
pub async fn record_json(db: &Database, user: i64, value: Option<&Value>) -> Outcome<()> {
    let Some(value) = value else {
        return Ok(());
    };
    let Ok(receipt) = serde_json::from_value::<Receipt>(value.clone()) else {
        return Ok(());
    };
    record(db, user, &receipt).await
}

pub fn routes() -> Router<Database> {
    Router::new().route("/api/receipts", get(list))
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let data = db
        .transact(move |conn, _| {
            let mut stmt = conn.prepare(
                "SELECT body FROM receipts WHERE owner=?1 ORDER BY id DESC LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![user, MAX_RECEIPTS], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let receipts = rows
                .iter()
                .filter_map(|body| serde_json::from_str::<Receipt>(body).ok())
                .collect::<Vec<_>>();
            let mut models: Vec<(String, String, u64)> = Vec::new();
            let (mut tokens, mut prompt_tokens, mut completion_tokens) = (0u64, 0u64, 0u64);
            for r in &receipts {
                tokens += r.tokens;
                prompt_tokens += r.prompt_tokens;
                completion_tokens += r.completion_tokens;
                if let Some(entry) = models
                    .iter_mut()
                    .find(|(model, source, _)| model == &r.model && source == &r.source)
                {
                    entry.2 += 1;
                } else {
                    models.push((r.model.clone(), r.source.clone(), 1));
                }
            }
            models.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
            Ok(json!({
                "receipts": receipts,
                "totals": {
                    "calls": receipts.len(),
                    "tokens": tokens,
                    "promptTokens": prompt_tokens,
                    "completionTokens": completion_tokens,
                    "models": models
                        .into_iter()
                        .map(|(model, source, calls)| json!({"model":model,"source":source,"calls":calls}))
                        .collect::<Vec<_>>()
                }
            }))
        })
        .await
        .map_err(|_: Error| Error::internal())?;
    Ok(Json(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receipt_never_carries_prompt_text() {
        let response = json!({
            "model": "deepseek-v4p1-flash-1214-ultrafast",
            "choices": [{"message": {"content": "PRIVATE PROMPT AND ROWS"}}],
            "prompt": "PRIVATE PROMPT AND ROWS",
            "usage": {"prompt_tokens": 4610, "completion_tokens": 5, "total_tokens": 4615}
        });
        let receipt = make("nexus", "nexus", "app", "auto", &response, 1900);
        let value = serde_json::to_value(&receipt).unwrap();
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "at",
                "completionTokens",
                "kind",
                "model",
                "ms",
                "promptTokens",
                "provider",
                "requested",
                "source",
                "tokens",
                "ultrafast"
            ]
        );
        let text = value.to_string();
        assert!(!text.contains("PRIVATE"));
        assert_eq!(value["requested"], "auto");
        assert_eq!(value["model"], "deepseek-v4p1-flash-1214-ultrafast");
        assert_eq!(value["promptTokens"], 4610);
        assert_eq!(value["completionTokens"], 5);
        assert_eq!(value["tokens"], 4615);
        assert_eq!(value["ms"], 1900);
        assert_eq!(value["ultrafast"], true);
        assert!(serde_json::from_value::<Receipt>(
            json!({"source":"nexus","prompt":"leak"})
        )
        .is_err());
    }

    #[test]
    fn receipts_stay_newest_first_and_capped() {
        let path = std::path::PathBuf::from("target")
            .join(format!("receipts-test-{}", crate::model::token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            db.transact(|conn, _| {
                conn.execute(
                    "INSERT INTO owners(id,email,name,hash) VALUES(1,'a@example.test','A','x')",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
            for i in 0..55u64 {
                let mut r = Receipt {
                    source: "nexus".into(),
                    provider: "nexus".into(),
                    kind: "app".into(),
                    requested: "auto".into(),
                    model: if i % 2 == 0 {
                        "model-a-ultrafast".into()
                    } else {
                        "model-b".into()
                    },
                    prompt_tokens: 10,
                    completion_tokens: 5,
                    tokens: 15,
                    ms: 100 + i,
                    ultrafast: i % 2 == 0,
                    at: i as i64,
                };
                r.at = i as i64;
                record(&db, 1, &r).await.unwrap();
            }
            let stored: i64 = db
                .transact(|conn, _| Ok(conn.query_row("SELECT COUNT(*) FROM receipts", [], |r| r.get(0))?))
                .await
                .unwrap();
            assert_eq!(stored, MAX_RECEIPTS);
            let newest: (i64, String) = db
                .transact(|conn, _| {
                    Ok(conn.query_row(
                        "SELECT at,body FROM receipts ORDER BY id DESC LIMIT 1",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?)
                })
                .await
                .unwrap();
            assert_eq!(newest.0, 54);
            assert!(newest.1.contains("model-a-ultrafast"));
        });
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
