//! Agent work for an assigned participant. The owner declares the steps an
//! agent may complete and marks steps that need a person. A signed-in
//! participant makes one short-lived token for one assignment. The token
//! carries the step schema, the evidence each step must give and an end time
//! no later than the assignment. Every submission is bound to that token and
//! leaves a record attributed as "Done by an agent for NAME".
use crate::{
    api::{Error, Outcome},
    cloud,
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const DEFAULT_TTL_MS: i64 = 15 * 60 * 1000;
const MAX_TTL_MS: i64 = 60 * 60 * 1000;
const MAX_STEPS: usize = 20;
const MAX_INPUT_BYTES: usize = 8 * 1024;
const MAX_EVIDENCE_CHARS: usize = 1000;

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Step {
    id: String,
    label: String,
    #[serde(default)]
    fields: Vec<String>,
    #[serde(default = "require_person")]
    needs_person: bool,
    #[serde(default)]
    evidence: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepsInput {
    steps: Vec<Step>,
}

fn require_person() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenInput {
    #[serde(default, rename = "ttlMs")]
    ttl_ms: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubmitInput {
    #[serde(rename = "requestId")]
    request_id: String,
    step: String,
    version: i64,
    input: Value,
    evidence: Value,
    #[serde(default)]
    uncertain: bool,
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS assignment_steps (
            app TEXT PRIMARY KEY REFERENCES custom_apps(id) ON DELETE CASCADE,
            owner INTEGER NOT NULL REFERENCES owners(id),
            steps TEXT NOT NULL,
            updated INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS participant_agent_tokens (
            digest BLOB PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id),
            member TEXT NOT NULL,
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            expires INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS participant_agent_token_owner
            ON participant_agent_tokens(owner, app, member);
         CREATE TABLE IF NOT EXISTS participant_agent_work (
            id TEXT PRIMARY KEY,
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            grant_digest BLOB NOT NULL,
            action TEXT NOT NULL,
            version INTEGER NOT NULL,
            member TEXT NOT NULL,
            owner INTEGER NOT NULL REFERENCES owners(id),
            label TEXT NOT NULL,
            step TEXT NOT NULL,
            input_hash TEXT NOT NULL,
            evidence TEXT NOT NULL,
            request_id TEXT NOT NULL,
            status TEXT NOT NULL,
            reply TEXT,
            created INTEGER NOT NULL,
            completed INTEGER,
            UNIQUE(app, member, request_id));
         CREATE INDEX IF NOT EXISTS participant_agent_work_app
            ON participant_agent_work(app, created DESC);
         CREATE TRIGGER IF NOT EXISTS expire_agent_approvals AFTER DELETE ON participant_agent_tokens
         BEGIN
           UPDATE participant_agent_work SET status='expired'
           WHERE grant_digest=OLD.digest AND status='needs_person';
         END;",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/steps", get(read_steps).post(save_steps))
        .route("/api/apps/{id}/agent-work", get(owner_work))
        .route(
            "/api/participate/{id}/agent-token",
            get(token_status).post(issue_token),
        )
        .route("/api/participate/{id}/agent-revoke", post(revoke))
        .route(
            "/api/participate/{id}/agent-work",
            get(participant_work).post(confirm),
        )
        .route("/api/agent/work", get(agent_status))
        .route("/api/agent/work/submit", post(agent_submit))
}

fn valid_name(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn clean_steps(steps: Vec<Step>) -> Outcome<Vec<Step>> {
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return Err(Error::bad("List between 1 and 20 steps for agent work."));
    }
    let mut ids = std::collections::HashSet::new();
    for step in &steps {
        let label = step.label.trim();
        if !valid_name(&step.id, 40) || !ids.insert(step.id.as_str()) {
            return Err(Error::bad(
                "Give each step a distinct short ID of letters, digits, dashes or underscores.",
            ));
        }
        if label.is_empty() || label.chars().count() > 80 || label.chars().any(char::is_control) {
            return Err(Error::bad(
                "Give each step a plain label of up to 80 characters.",
            ));
        }
        let mut names = std::collections::HashSet::new();
        if step.fields.len() > 40
            || step.fields.iter().any(|s| {
                matches!(
                    s.as_str(),
                    "step" | "__proto__" | "constructor" | "prototype" | "_untlProof"
                )
            })
            || step.evidence.is_empty()
            || step.evidence.len() > 10
            || step
                .fields
                .iter()
                .chain(step.evidence.iter())
                .any(|name| !valid_name(name, 40) || !names.insert(name.as_str()))
        {
            return Err(Error::bad(
                "Use distinct input and evidence names of up to 40 letters, digits, dashes, dots or underscores.",
            ));
        }
    }
    Ok(steps)
}

struct Assignment {
    label: String,
    deadline: i64,
    version: i64,
}

fn assignment(conn: &Connection, app: &str, member: &str) -> Outcome<Assignment> {
    // Reassignment changes the runtime state, never the original access plan.
    let state: String = conn.query_row(
        "SELECT CASE WHEN json_type(state,'$.assignments')='array' THEN state
         WHEN NOT EXISTS(SELECT 1 FROM deployments WHERE id=custom_apps.id)
         THEN json_extract(snapshot,'$.accessPlan') ELSE '{}' END
         FROM custom_apps WHERE id=? AND closed IS NULL AND json_type(snapshot,'$.accessPlan')='object'",
        [app], |r| r.get(0)
    ).optional()?.ok_or_else(Error::unassigned)?;
    let state: Value = serde_json::from_str(&state)?;
    let slot = state["assignments"]
        .as_array()
        .and_then(|slots| {
            slots
                .iter()
                .find(|s| s["member"] == member && s["revoked"] != true)
        })
        .ok_or_else(Error::unassigned)?;
    let deadline: i64 =
        conn.query_row("SELECT deadline FROM custom_apps WHERE id=?", [app], |r| {
            r.get(0)
        })?;
    Ok(Assignment {
        label: slot["label"]
            .as_str()
            .ok_or_else(Error::unassigned)?
            .to_owned(),
        deadline: slot["deadline"]
            .as_i64()
            .ok_or_else(Error::unassigned)?
            .min(deadline),
        version: slot["version"].as_i64().unwrap_or(0),
    })
}

fn stored_steps(conn: &Connection, app: &str) -> Outcome<Option<Vec<Step>>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT steps FROM assignment_steps WHERE app=?",
            [app],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match raw {
        Some(text) => Some(serde_json::from_str(&text)?),
        None => None,
    })
}

fn evidence_schema(steps: &[Step]) -> Value {
    Value::Object(
        steps
            .iter()
            .map(|s| (s.id.clone(), json!(s.evidence)))
            .collect(),
    )
}

async fn save_steps(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<StepsInput>,
) -> Outcome<Json<Value>> {
    let steps = clean_steps(input.steps)?;
    let text = serde_json::to_string(&steps)?;
    db.transact(move |conn, now| {
        let user = crate::api::owner(conn, &h)?;
        let owned: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM custom_apps WHERE id=? AND owner=? AND closed IS NULL AND json_type(snapshot,'$.accessPlan')='object')",
            params![&id, user],
            |r| r.get(0),
        )?;
        if !owned {
            return Err(Error::missing());
        }
        // A token issued for yesterday's steps must never gain new rights.
        conn.execute("DELETE FROM participant_agent_tokens WHERE app=?", [&id])?;
        conn.execute(
            "INSERT INTO assignment_steps(app,owner,steps,updated) VALUES(?,?,?,?)
             ON CONFLICT(app) DO UPDATE SET owner=excluded.owner, steps=excluded.steps, updated=excluded.updated",
            params![&id, user, &text, now],
        )?;
        Ok(Json(json!({"steps":steps})))
    })
    .await
}

async fn read_steps(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = crate::api::owner(conn, &h)?;
        let owned: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM custom_apps WHERE id=? AND owner=?)",
            params![&id, user],
            |r| r.get(0),
        )?;
        if !owned {
            return Err(Error::missing());
        }
        let steps = stored_steps(conn, &id)?.unwrap_or_default();
        Ok(Json(
            json!({"steps":steps,"evidence":evidence_schema(&steps)}),
        ))
    })
    .await
}

fn token_from(h: &HeaderMap) -> Outcome<String> {
    let auth = h.get("authorization").ok_or_else(Error::signed_out)?;
    let token = auth
        .to_str()
        .ok()
        .and_then(|s| s.strip_prefix("Bearer untl_p_"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(Error::signed_out)?;
    Ok(token.to_owned())
}

struct Token {
    owner: i64,
    member: String,
    app: String,
    label: String,
    expires: i64,
    version: i64,
}

fn resolve_token(conn: &Connection, secret: &str, now: i64) -> Outcome<Token> {
    let (owner, member, app, expires): (i64,String,String,i64) = conn.query_row(
        "SELECT owner,member,app,expires FROM participant_agent_tokens WHERE digest=? AND expires>?",
        params![Sha256::digest(secret.as_bytes()).to_vec(), now],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).optional()?.ok_or_else(Error::signed_out)?;
    let slot = assignment(conn, &app, &member).map_err(|_| Error::signed_out())?;
    if slot.deadline <= now {
        return Err(Error::signed_out());
    }
    Ok(Token {
        owner,
        member,
        app,
        label: slot.label,
        expires: expires.min(slot.deadline),
        version: slot.version,
    })
}

fn schema(
    conn: &Connection,
    id: &str,
    label: &str,
    version: i64,
    expires: Option<i64>,
) -> Outcome<Value> {
    let steps = stored_steps(conn, id)?
        .ok_or_else(|| Error::bad("The owner has not set up agent steps."))?;
    Ok(
        json!({"assignment":id,"participant":label,"version":version,"expires":expires,
        "schema":{"steps":steps},"evidence":evidence_schema(&steps)}),
    )
}

fn participant(
    conn: &Connection,
    h: &HeaderMap,
    id: &str,
    now: i64,
) -> Outcome<(i64, String, Assignment)> {
    if h.contains_key("authorization") {
        return Err(Error::signed_out());
    }
    let user = crate::api::owner(conn, h)?;
    let member = crate::assignments::member(conn, user)?;
    let slot = assignment(conn, id, &member)?;
    if slot.deadline <= now {
        return Err(Error::gone());
    }
    Ok((user, member, slot))
}

async fn token_status(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn,now|{
        let (owner,member,slot)=participant(conn,&h,&id,now)?;
        let expires=conn.query_row("SELECT min(expires,?) FROM participant_agent_tokens WHERE owner=? AND member=? AND app=? AND expires>?",
            params![slot.deadline,owner,member,id,now],|r|r.get(0)).optional()?;
        schema(conn,&id,&slot.label,slot.version,expires).map(Json)
    }).await
}

async fn issue_token(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<TokenInput>,
) -> Outcome<Json<Value>> {
    let ttl = input.ttl_ms.unwrap_or(DEFAULT_TTL_MS);
    if !(60_000..=MAX_TTL_MS).contains(&ttl) {
        return Err(Error::bad(
            "Choose a token lifetime between 1 minute and 1 hour.",
        ));
    }
    db.transact(move|conn,now|{
        let (owner,member,slot)=participant(conn,&h,&id,now)?;
        let expires=(now+ttl).min(slot.deadline);
        let mut result=schema(conn,&id,&slot.label,slot.version,Some(expires))?;
        let secret=token();
        conn.execute("DELETE FROM participant_agent_tokens WHERE owner=? AND member=? AND app=?",params![owner,member,id])?;
        conn.execute("INSERT INTO participant_agent_tokens(digest,owner,member,app,expires) VALUES(?,?,?,?,?)",
            params![Sha256::digest(secret.as_bytes()).to_vec(),owner,member,id,expires])?;
        result["token"]=json!(format!("untl_p_{secret}"));
        Ok(Json(result))
    }).await
}

async fn revoke(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Outcome<Json<Value>> {
    if body.is_some_and(|Json(body)| body != json!({})) {
        return Err(Error::bad("Empty body required."));
    }
    db.transact(move |conn, now| {
        let (owner, member, _) = participant(conn, &h, &id, now)?;
        conn.execute(
            "DELETE FROM participant_agent_tokens WHERE owner=? AND member=? AND app=?",
            params![owner, member, &id],
        )?;
        Ok(Json(json!({"revoked": true})))
    })
    .await
}

async fn agent_status(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let secret = token_from(&h)?;
    let init = secret.clone();
    let (app, owner) = db
        .transact(move |conn, now| {
            let tok = resolve_token(conn, &init, now)?;
            let user: i64 = conn.query_row(
                "SELECT owner FROM custom_apps WHERE id=?",
                [&tok.app],
                |r| r.get(0),
            )?;
            Ok((tok.app, user))
        })
        .await?;
    cloud::sync(&db, owner, &app, false).await?;
    db.transact(move |conn, now| {
        let tok = resolve_token(conn, &secret, now)?;
        schema(conn, &tok.app, &tok.label, tok.version, Some(tok.expires)).map(Json)
    })
    .await
}

fn clean_request_id(raw: &str) -> Outcome<String> {
    let id = raw.trim();
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(Error::bad(
            "Use a request ID of up to 128 letters, digits, dashes, dots or underscores.",
        ));
    }
    Ok(id.to_owned())
}

fn input_hash(input: &Value) -> String {
    format!("{:x}", Sha256::digest(input.to_string().as_bytes()))
}

fn work_view(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let label: String = row.get("label")?;
    let status: String = row.get("status")?;
    Ok(json!({
        "id": row.get::<_, String>("id")?,
        "assignment": row.get::<_, String>("app")?,
        "participant": label,
        "step": row.get::<_, String>("step")?,
        "inputHash": row.get::<_, String>("input_hash")?,
        "evidence": serde_json::from_str::<Value>(&row.get::<_, String>("evidence")?).unwrap_or(Value::Null),
        "requestId": row.get::<_, String>("request_id")?,
        "version": row.get::<_, i64>("version")?,
        "status": status,
        "input": serde_json::from_str::<Value>(&row.get::<_, String>("action")?).unwrap_or(Value::Null),
        "attribution": (status=="completed").then(||format!("Done by an agent for {label}")),
        "createdAt": row.get::<_, i64>("created")?,
        "completedAt": row.get::<_, Option<i64>>("completed")?,
        "reply": row.get::<_, Option<String>>("reply")?.and_then(|t| serde_json::from_str::<Value>(&t).ok()),
    }))
}

#[derive(Deserialize)]
struct Page {
    before: Option<i64>,
}

fn work_list(
    conn: &Connection,
    now: i64,
    id: &str,
    member: Option<&str>,
    page: Page,
) -> Outcome<Json<Value>> {
    conn.execute(
        "DELETE FROM participant_agent_tokens WHERE app=? AND expires<=?",
        params![id, now],
    )?;
    let mut stmt = conn.prepare(
        "SELECT rowid,* FROM participant_agent_work WHERE app=?1 AND (?2 IS NULL OR member=?2)
        AND rowid<?3 ORDER BY rowid DESC LIMIT 101",
    )?;
    let mut items = stmt
        .query_map(params![id, member, page.before.unwrap_or(i64::MAX)], |r| {
            Ok((r.get::<_, i64>(0)?, work_view(r)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next = (items.len() > 100).then(|| items[99].0);
    items.truncate(100);
    Ok(Json(
        json!({"items":items.into_iter().map(|(_,v)|v).collect::<Vec<_>>(),"before":next}),
    ))
}

async fn owner_work(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(page): Query<Page>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = crate::api::owner(conn, &h)?;
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM custom_apps WHERE id=? AND owner=?)",
            params![id, user],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::missing());
        }
        work_list(conn, now, &id, None, page)
    })
    .await
}

async fn participant_work(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(page): Query<Page>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let (_, member, _) = participant(conn, &h, &id, now)?;
        work_list(conn, now, &id, Some(&member), page)
    })
    .await
}

pub(crate) struct Prepared {
    human: bool,
    id: String,
    app: String,
    member: String,
    label: String,
    version: i64,
    input_hash: String,
    request_id: String,
    input: Value,
}

pub(crate) enum Submission {
    Replay(Value),
    NeedsPerson,
    Ready(Prepared),
}

/// Validate one agent submission against the token, the owner's step schema
/// and the evidence the step requires. A repeat of a completed request ID
/// returns the stored reply without sending again. A step marked as needing a
/// person stops here and leaves a record for the participant to confirm.
pub(crate) fn prepare(
    conn: &Connection,
    secret: &str,
    body: &Value,
    now: i64,
) -> Outcome<Submission> {
    let tok = resolve_token(conn, secret, now)?;
    let input: SubmitInput = serde_json::from_value(body.clone())
        .map_err(|_| Error::bad("Check the submitted step, input and evidence."))?;
    let request_id = clean_request_id(&input.request_id)?;
    if input.version < 0 {
        return Err(Error::bad("Send the current assignment version."));
    }
    let hash = input_hash(
        &json!({"assignment":tok.app,"member":tok.member,"step":input.step,
        "version": input.version, "input": input.input, "evidence":input.evidence,"uncertain":input.uncertain}),
    );
    let existing = conn
        .query_row(
            "SELECT * FROM participant_agent_work WHERE app=? AND member=? AND request_id=? AND grant_digest=?",
            params![&tok.app, &tok.member, &request_id,Sha256::digest(secret.as_bytes()).to_vec()],
            work_view,
        )
        .optional()?;
    if let Some(existing) = existing {
        if existing["step"].as_str() != Some(input.step.as_str())
            || existing["inputHash"].as_str() != Some(hash.as_str())
        {
            return Err(Error::conflict(
                "That request ID was used for a different submission. Use a new request ID.",
            ));
        }
        if existing["status"] == "completed" {
            return Ok(Submission::Replay(json!({
                "requestId": existing["requestId"],
                "step": existing["step"],
                "status": "completed",
                "attribution": existing["attribution"],
                "reply": existing["reply"],
                "replayed": true,
            })));
        }
        return match existing["status"].as_str() {
            Some("needs_person") => Ok(Submission::NeedsPerson),
            _ => Err(Error::conflict(
                "This request is already being sent. Check the assignment before retrying.",
            )),
        };
    }
    let steps = stored_steps(conn, &tok.app)?
        .ok_or_else(|| Error::bad("The owner has not set up steps for agent work on this app."))?;
    let step = steps
        .iter()
        .find(|s| s.id == input.step)
        .ok_or_else(|| Error::bad("Choose one of the steps the owner listed."))?;
    let evidence = input
        .evidence
        .as_object()
        .ok_or_else(|| Error::bad("Give the evidence object the step requires."))?;
    if evidence.len() != step.evidence.len()
        || step.evidence.iter().any(|name| {
            evidence.get(name).and_then(Value::as_str).is_none_or(|v| {
                let v = v.trim();
                v.is_empty()
                    || v.chars().count() > MAX_EVIDENCE_CHARS
                    || v.chars().any(char::is_control)
            })
        })
    {
        return Err(Error::bad(
            "Give every evidence field the step requires, up to 1,000 characters each.",
        ));
    }
    let fields = input
        .input
        .as_object()
        .ok_or_else(|| Error::bad("Send the step input as a plain object."))?;
    if fields.len() != step.fields.len()
        || fields
            .values()
            .any(|v| v.is_object() || v.is_array() || v.is_null())
        || input.input.to_string().len() > MAX_INPUT_BYTES
        || fields
            .keys()
            .any(|key| !step.fields.iter().any(|allowed| allowed == key))
    {
        return Err(Error::bad(
            "Send only the input fields the step allows, up to 8 KB.",
        ));
    }
    if input.version != tok.version {
        return Err(Error::conflict(
            "Read the assignment again before submitting.",
        ));
    }
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM participant_agent_work WHERE app=? AND member=? AND status!='expired'",
        params![tok.app, tok.member],
        |r| r.get(0),
    )?;
    if count >= 100 {
        return Err(Error::throttled());
    }
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM participant_agent_work WHERE app=? AND member=? AND request_id=?)",params![tok.app,tok.member,request_id],|r|r.get::<_,bool>(0))? {
        return Err(Error::conflict("That request ID belongs to a previous token."));
    }
    let id = token();
    let human = step.needs_person || input.uncertain || conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM participant_agent_work WHERE app=? AND member=? AND step=? AND version=?
         AND status IN ('needs_person','unknown','sending'))",
        params![tok.app,tok.member,step.id,input.version],|r|r.get::<_,bool>(0))?;
    let mut action = input.input;
    action["step"] = json!(step.id);
    conn.execute(
        "INSERT INTO participant_agent_work(id,app,member,owner,label,step,input_hash,evidence,request_id,status,created,action,version,grant_digest)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![id,tok.app,tok.member,tok.owner,tok.label,step.id,hash,input.evidence.to_string(),request_id,
            if human {"needs_person"} else {"sending"},now,action.to_string(),input.version,Sha256::digest(secret.as_bytes()).to_vec()],
    )?;
    if human {
        return Ok(Submission::NeedsPerson);
    }
    Ok(Submission::Ready(Prepared {
        id,
        app: tok.app,
        member: tok.member,
        label: tok.label,
        version: input.version,
        input_hash: hash,
        request_id,
        input: action,
        human: false,
    }))
}

pub(crate) fn complete(
    conn: &Connection,
    prepared: &Prepared,
    reply: &Value,
    now: i64,
) -> Outcome<Value> {
    // The runtime response may include the participant's entire private state.
    let receipt = json!({"version":reply["version"],"completed":reply["completed"]==true});
    let changed=conn.execute(
        "UPDATE participant_agent_work SET status='completed', completed=?, reply=? WHERE id=? AND status='sending'",
        params![now,receipt.to_string(),prepared.id],
    )?;
    if changed != 1 {
        return Err(Error::conflict("Check the existing receipt."));
    }
    Ok(json!({"requestId":prepared.request_id,"status":"completed",
        "attribution":format!("Done by an agent for {}",prepared.label),
        "inputHash":prepared.input_hash,"reply":receipt}))
}

fn clear_sending(conn: &Connection, p: &Prepared) -> Outcome<()> {
    if p.human {
        conn.execute("UPDATE participant_agent_work SET status='needs_person' WHERE id=? AND status='sending'",[&p.id])?;
    } else {
        conn.execute(
            "DELETE FROM participant_agent_work WHERE id=? AND status='sending'",
            [&p.id],
        )?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Confirmation {
    id: String,
    input_hash: String,
    confirm: bool,
}

async fn confirm(
    State(db): State<Database>,
    h: HeaderMap,
    Path(app): Path<String>,
    Json(approval): Json<Confirmation>,
) -> Outcome<Json<Value>> {
    let prepared=db.transact(move|conn,now|{
        let (owner,member,slot)=participant(conn,&h,&app,now)?;
        if !approval.confirm {return Err(Error::bad("Confirm this exact action before sending."));}
        let (request_id,action):(String,String)=conn.query_row(
            "SELECT w.request_id,w.action FROM participant_agent_work w JOIN participant_agent_tokens t ON t.digest=w.grant_digest
             WHERE w.owner=? AND w.member=? AND w.app=? AND w.id=? AND w.input_hash=? AND w.status IN ('needs_person','unknown')
             AND t.expires>? AND w.version=?",
            params![owner,member,app,approval.id,approval.input_hash,now,slot.version],|r|Ok((r.get(0)?,r.get(1)?))
        ).optional()?.ok_or_else(Error::missing)?;
        conn.execute("UPDATE participant_agent_work SET status='sending' WHERE id=?",[&approval.id])?;
        Ok(Prepared{id:approval.id,app,member,label:slot.label,version:slot.version,input_hash:approval.input_hash,
            request_id,input:serde_json::from_str(&action)?,human:true})
    }).await?;
    dispatch(db, prepared).await
}

async fn agent_submit(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let secret = token_from(&h)?;
    let submission = db
        .transact({
            let secret = secret.clone();
            let body = body.clone();
            move |conn, now| prepare(conn, &secret, &body, now)
        })
        .await?;
    let prepared = match submission {
        Submission::Replay(value) => return Ok(Json(value)),
        Submission::NeedsPerson => {
            return Err(Error::conflict(
                "This step needs a person. Ask the participant to confirm it in Untl.",
            ));
        }
        Submission::Ready(prepared) => prepared,
    };
    dispatch(db, prepared).await
}

async fn dispatch(db: Database, prepared: Prepared) -> Outcome<Json<Value>> {
    if cloud::origin().is_none() {
        db.transact(move |conn, _| clear_sending(conn, &prepared))
            .await?;
        return Err(Error::bad("The AWS runtime is offline."));
    }
    let reply = cloud::invoke(
        "untl-runtime-v1",
        json!({
            "op": "participant",
            "id": prepared.app,
            "member": prepared.member,
            "method": "action",
            "body": {"version": prepared.version, "input": prepared.input},
        }),
    )
    .await;
    let reply = match reply {
        Ok(reply) => reply,
        Err(_) => {
            // Only a participant may authorize another attempt at the original version.
            record_status(&db, prepared, "unknown").await?;
            return Err(Error::conflict(
                "The action did not finish. Check the assignment before retrying.",
            ));
        }
    };
    if reply["ok"] == true {
        let result = reply["result"].clone();
        if result["version"]
            .as_i64()
            .is_some_and(|v| v > prepared.version)
            && result["output"]["ok"] != false
        {
            let saved = db
                .transact(move |conn, now| complete(conn, &prepared, &result, now))
                .await?;
            return Ok(Json(saved));
        }
        record_status(&db, prepared, "rejected").await?;
        return Err(Error::conflict(
            "The step was not accepted. Check the assignment.",
        ));
    }
    let status = reply["status"].as_u64().unwrap_or(500);
    if matches!(status, 400 | 403 | 404 | 409 | 410 | 413 | 422 | 429) {
        record_status(&db, prepared, "rejected").await?;
    } else {
        record_status(&db, prepared, "unknown").await?;
    }
    Err(match status {
        403 => Error::unassigned(),
        409 => Error::conflict("The assignment changed. Reload it before trying again."),
        429 => Error::throttled(),
        503 => Error::site_unavailable(),
        404 | 410 => Error::gone(),
        413 => Error::bad("The app exceeds the cloud size limit."),
        _ => Error::bad("The runtime could not complete this step. Check the input."),
    })
}

async fn record_status(db: &Database, p: Prepared, status: &'static str) -> Outcome<()> {
    db.transact(move |conn, _| {
        conn.execute(
            "UPDATE participant_agent_work SET status=? WHERE id=? AND status='sending'",
            params![status, p.id],
        )?;
        Ok(())
    })
    .await
}
