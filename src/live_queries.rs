//! Live requests ask the customer's SDK to run its approved named query now.
//! The request binds allowed parameters, the signed-in actor, a deadline and a
//! row budget. Raw SQL is refused: only the approved view name and its declared
//! parameters travel to the connector. When rows change, the owner reviews them
//! before they replace the shared snapshot.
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
use serde::Deserialize;
use serde_json::{Map, Value, json};

const MAX_WAITING: i64 = 5;
const MAX_DEADLINE_MS: i64 = 86_400_000;
const MAX_ROWS: usize = 500;
const MAX_TEXT: usize = 10_000;
const MAX_RESULT_BYTES: usize = 512 * 1024;
const MAX_HISTORY: i64 = 50;
const RAW_SQL: &str =
    "Live requests use the approved named query and allowed parameters only. Raw SQL is refused.";

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS live_requests(
 id TEXT PRIMARY KEY,
 product TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
 owner INTEGER NOT NULL,
 actor INTEGER NOT NULL,
 query TEXT NOT NULL,
 params TEXT NOT NULL,
 deadline INTEGER NOT NULL,
 row_budget INTEGER NOT NULL,
 created INTEGER NOT NULL,
 status TEXT NOT NULL,
 completed INTEGER,
 duration INTEGER,
 rows INTEGER,
 changed INTEGER NOT NULL DEFAULT 0,
 error TEXT,
 result TEXT,
 reviewed INTEGER,
 base_version INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS live_request_product ON live_requests(product, created);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/products/{id}/requests", post(create))
        .route("/api/products/{id}/requests/{request}/review", post(review))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub id: String,
    #[serde(default)]
    pub rows: Vec<Value>,
    #[serde(default)]
    pub duration_ms: i64,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    approve: bool,
}

fn product_for(c: &Connection, user: i64, id: &str) -> Outcome<(String, Value)> {
    let raw: String = c
        .query_row(
            "SELECT spec FROM products WHERE owner=? AND id=?",
            params![user, id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    let spec = serde_json::from_str::<Value>(&raw)?;
    Ok((raw, spec))
}

fn expire(c: &Connection, now: i64) -> Outcome<()> {
    c.execute(
        "UPDATE live_requests SET status='expired' WHERE status='waiting' AND deadline<=?",
        [now],
    )?;
    Ok(())
}

/// Waiting requests for the connector, capped and never including SQL.
pub fn pending(c: &Connection, product: &str, now: i64) -> Outcome<Value> {
    expire(c, now)?;
    let mut q = c.prepare(
        "SELECT id,query,params,row_budget,deadline FROM live_requests
         WHERE product=? AND status='waiting' AND deadline>? ORDER BY created,id LIMIT 5",
    )?;
    let mut rows = q.query(params![product, now])?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        out.push(json!({
            "id": row.get::<_, String>(0)?,
            "query": row.get::<_, String>(1)?,
            "params": serde_json::from_str::<Value>(&row.get::<_, String>(2)?)?,
            "rowBudget": row.get::<_, i64>(3)?,
            "deadline": row.get::<_, i64>(4)?,
        }));
    }
    Ok(Value::Array(out))
}

/// Recent requests for the owner screen, newest first and capped.
pub fn list(c: &Connection, owner_id: i64, product: &str, now: i64) -> Outcome<Value> {
    expire(c, now)?;
    let mut q = c.prepare(
        "SELECT id,query,params,deadline,row_budget,created,status,completed,duration,rows,changed,error
         FROM live_requests WHERE owner=? AND product=?
         ORDER BY CASE WHEN status IN ('waiting','review') THEN 0 ELSE 1 END, created DESC, id DESC LIMIT 10",
    )?;
    let mut rows = q.query(params![owner_id, product])?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        out.push(json!({
            "id": row.get::<_, String>(0)?,
            "query": row.get::<_, String>(1)?,
            "params": serde_json::from_str::<Value>(&row.get::<_, String>(2)?)?,
            "deadline": row.get::<_, i64>(3)?,
            "rowBudget": row.get::<_, i64>(4)?,
            "createdAt": row.get::<_, i64>(5)?,
            "status": row.get::<_, String>(6)?,
            "completedAt": row.get::<_, Option<i64>>(7)?,
            "durationMs": row.get::<_, Option<i64>>(8)?,
            "rowsReturned": row.get::<_, Option<i64>>(9)?,
            "changed": row.get::<_, i64>(10)?,
            "error": row.get::<_, Option<String>>(11)?,
        }));
    }
    Ok(Value::Array(out))
}

fn scalar(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) | Value::Number(_) => true,
        Value::String(s) => s.chars().count() <= 200 && !s.chars().any(char::is_control),
        _ => false,
    }
}

async fn create(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let (_, spec) = product_for(c, user, &id)?;
        let map = body.as_object().ok_or(Error::bad(RAW_SQL))?;
        if map
            .keys()
            .any(|k| !["params", "deadline", "rowBudget"].contains(&k.as_str()))
        {
            return Err(Error::bad(RAW_SQL));
        }
        let allowed: Vec<String> = spec["params"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let params = map.get("params").cloned().unwrap_or_else(|| json!({}));
        let values = params.as_object().ok_or(Error::bad(
            "Send allowed parameters as a JSON object of simple values.",
        ))?;
        if values.len() > 10 {
            return Err(Error::bad("Send at most 10 parameters."));
        }
        for (key, value) in values {
            if !allowed.contains(key) {
                return Err(Error::bad(
                    "Use only the allowed parameters declared on this product view.",
                ));
            }
            if !scalar(value) {
                return Err(Error::bad(
                    "Each parameter must be a short text, number, true or false.",
                ));
            }
        }
        let deadline = map
            .get("deadline")
            .and_then(Value::as_i64)
            .filter(|d| *d > now && *d <= now + MAX_DEADLINE_MS)
            .ok_or(Error::bad(
                "Choose a deadline between now and the next 24 hours.",
            ))?;
        let budget = map
            .get("rowBudget")
            .and_then(Value::as_i64)
            .filter(|b| (1..=MAX_ROWS as i64).contains(b))
            .ok_or(Error::bad("Choose a row budget from 1 to 500."))?;
        expire(c, now)?;
        let waiting: i64 = c.query_row(
            "SELECT count(*) FROM live_requests WHERE product=? AND status='waiting'",
            [&id],
            |r| r.get(0),
        )?;
        let pending_review: i64 = c.query_row(
            "SELECT count(*) FROM live_requests WHERE product=? AND status IN ('waiting','review')",
            [&id],
            |r| r.get(0),
        )?;
        if waiting >= MAX_WAITING || pending_review >= 10 {
            return Err(Error::bad(
                "Wait for a pending live request to finish or expire first.",
            ));
        }
        // Keep a short history: finished requests beyond the newest 50 are removed.
        c.execute(
            "DELETE FROM live_requests WHERE product=?1 AND status NOT IN ('waiting','review')
             AND id NOT IN (SELECT id FROM live_requests WHERE product=?1
                            AND status NOT IN ('waiting','review')
                            ORDER BY created DESC,id DESC LIMIT ?2)",
            params![id, MAX_HISTORY],
        )?;
        let request = token();
        let query = spec["name"].as_str().unwrap_or_default();
        c.execute(
            "INSERT INTO live_requests(id,product,owner,actor,query,params,deadline,row_budget,created,status)
             VALUES(?,?,?,?,?,?,?,?,?,'waiting')",
            params![
                request,
                id,
                user,
                user,
                query,
                params.to_string(),
                deadline,
                budget,
                now
            ],
        )?;
        Ok(Json(json!({"id":request,"status":"waiting"})))
    })
    .await
}

fn normalize(rows: &[Value], fields: &[String]) -> Value {
    Value::Array(
        rows.iter()
            .map(|row| {
                let mut out = Map::new();
                for f in fields {
                    out.insert(
                        f.clone(),
                        row.get(f).cloned().unwrap_or(Value::Null),
                    );
                }
                Value::Object(out)
            })
            .collect(),
    )
}

fn changed_rows(old: &Value, new: &Value) -> i64 {
    let a = old.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let b = new.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let mut changed = (a.len() as i64 - b.len() as i64).abs();
    for i in 0..a.len().min(b.len()) {
        if a[i] != b[i] {
            changed += 1;
        }
    }
    changed
}

/// Record answers from the connector. A changed result waits for owner review.
pub fn receive(
    c: &Connection,
    user: i64,
    product: &str,
    spec: &Value,
    answers: Vec<Answer>,
    now: i64,
) -> Outcome<()> {
    if answers.len() > 5 {
        return Err(Error::bad("Answer at most five live requests at a time."));
    }
    let fields: Vec<String> = spec["fields"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    for answer in answers {
        let found: Option<(i64,)> = c
            .query_row(
                "SELECT row_budget FROM live_requests
                 WHERE id=? AND product=? AND status='waiting' AND deadline>?",
                params![answer.id, product, now],
                |r| Ok((r.get(0)?,)),
            )
            .optional()?;
        let Some((budget,)) = found else {
            // A late or repeated answer is ignored so it cannot block other work.
            continue;
        };
        if let Some(error) = answer.error {
            let error: String = error
                .chars()
                .filter(|c| !c.is_control())
                .take(300)
                .collect();
            c.execute(
                "UPDATE live_requests SET status='failed',completed=?,error=? WHERE id=?",
                params![now, error, answer.id],
            )?;
            continue;
        }
        let fail = |message: &str| -> Outcome<()> {
            c.execute(
                "UPDATE live_requests SET status='failed',completed=?,error=? WHERE id=?",
                params![now, message, answer.id],
            )?;
            Ok(())
        };
        if answer.rows.len() > budget as usize {
            fail("The connector returned more rows than the row budget.")?;
            continue;
        }
        if answer.duration_ms < 0 || answer.duration_ms > MAX_DEADLINE_MS {
            fail("The connector reported an invalid run time.")?;
            continue;
        }
        let mut invalid: Option<&'static str> = None;
        let mut keys = std::collections::HashSet::new();
        let key_field = spec["key"].as_str().unwrap_or("");
        for row in &answer.rows {
            let Some(obj) = row.as_object() else {
                invalid = Some("Live request rows must be flat records.");
                break;
            };
            if obj.keys().any(|k| !fields.contains(k)) {
                invalid = Some("Live request rows must use only the approved view fields.");
                break;
            }
            if fields.iter().any(|f| !obj.contains_key(f)) {
                invalid = Some("Missing a configured product field. Check the view schema.");
                break;
            }
            let blank = |v: &Value| {
                v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())
            };
            if obj.values().all(blank) {
                invalid = Some("Remove empty records before saving.");
                break;
            }
            for v in obj.values() {
                match v {
                    Value::Null | Value::Bool(_) | Value::Number(_) => {}
                    Value::String(s) if s.chars().count() <= MAX_TEXT => {}
                    _ => {
                        invalid = Some(
                            "Live request values must be text, numbers, true/false or empty.",
                        );
                    }
                }
            }
            if invalid.is_some() {
                break;
            }
            if !key_field.is_empty() {
                let value = &obj[key_field];
                if blank(value) || !keys.insert(value.to_string()) {
                    invalid =
                        Some("Key values must be present and unique in every record.");
                    break;
                }
            }
        }
        if let Some(message) = invalid {
            fail(message)?;
            continue;
        }
        let fresh = normalize(&answer.rows, &fields);
        if fresh.to_string().len() > MAX_RESULT_BYTES {
            fail("The live result is larger than 512 KB. Lower the row budget.")?;
            continue;
        }
        let old: Value = c
            .query_row(
                "SELECT body FROM datasets WHERE owner=? AND id=?",
                params![user, product],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|b| serde_json::from_str::<Value>(&b).ok())
            .map(|d| normalize(d["rows"].as_array().map(Vec::as_slice).unwrap_or(&[]), &fields))
            .unwrap_or_else(|| json!([]));
        let changed = changed_rows(&old, &fresh);
        let status = if changed == 0 { "applied" } else { "review" };
        let base_version: i64 = c.query_row(
            "SELECT version FROM products WHERE owner=? AND id=?",
            params![user, product],
            |r| r.get(0),
        )?;
        c.execute(
            "UPDATE live_requests SET status=?,completed=?,duration=?,rows=?,changed=?,result=?,base_version=? WHERE id=?",
            params![
                status,
                now,
                answer.duration_ms,
                answer.rows.len() as i64,
                changed,
                if changed == 0 {
                    None
                } else {
                    Some(fresh.to_string())
                },
                base_version,
                answer.id
            ],
        )?;
    }
    Ok(())
}

async fn review(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, request)): Path<(String, String)>,
    Json(body): Json<Review>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let (_, spec) = product_for(c, user, &id)?;
        let (status, result, base): (String, Option<String>, i64) = c
            .query_row(
                "SELECT status,result,base_version FROM live_requests WHERE id=? AND product=? AND owner=?",
                params![request, id, user],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        if status != "review" {
            return Err(Error::conflict(
                "This live request has no changed results waiting for review.",
            ));
        }
        // A stale result can always be dismissed, so it never blocks new requests.
        if !body.approve {
            c.execute(
                "UPDATE live_requests SET status='rejected',reviewed=?,result=NULL WHERE id=?",
                params![now, request],
            )?;
            return Ok(Json(json!({"status":"rejected"})));
        }
        let current: i64 = c.query_row(
            "SELECT version FROM products WHERE owner=? AND id=?",
            params![user, id],
            |r| r.get(0),
        )?;
        if current != base {
            return Err(Error::conflict(
                "The snapshot changed after this live result. Request fresh rows again.",
            ));
        }
        let rows: Value = serde_json::from_str(result.as_deref().ok_or(Error::internal())?)?;
        let fields: Vec<String> = spec["fields"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let snapshot = json!({
            "name": spec["name"],
            "fields": fields,
            "key": spec["key"],
            "provider": "product",
            "origin": "Product SDK",
            "description": spec["description"],
            "rows": rows
        });
        context::save_dataset(c, user, snapshot, now, Some(&id))?;
        let version = current;
        // Keep the connector's last revision so an unchanged scheduled sync
        // does not replace the approved live snapshot.
        c.execute(
            "UPDATE products SET version=?,updated=? WHERE owner=? AND id=?",
            params![version + 1, now, user, id],
        )?;
        c.execute(
            "UPDATE live_requests SET status='applied',reviewed=?,result=NULL WHERE id=?",
            params![now, request],
        )?;
        Ok(Json(json!({"status":"applied","version":version + 1})))
    })
    .await
}
