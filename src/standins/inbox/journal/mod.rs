// Facts are immutable and ordered within one inbox item. An agent may submit
// hashes of evidence. Only the owner-side delivery path can confirm a receipt.
mod facts;
use super::*;
use facts::{Fact, Kind, Summary};
use serde_json::{Value, json};

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_facts(
      standin TEXT NOT NULL,event_id TEXT NOT NULL,seq INTEGER NOT NULL,
      attempt INTEGER NOT NULL,created INTEGER NOT NULL,kind TEXT NOT NULL,
      fingerprint TEXT NOT NULL,payload TEXT NOT NULL,
      PRIMARY KEY(standin,event_id,seq),
      FOREIGN KEY(standin,event_id,attempt) REFERENCES standin_attempts(standin,event_id,attempt));
      CREATE INDEX IF NOT EXISTS standin_receipts ON standin_facts(kind,fingerprint);",
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/api/standins/{id}/checkpoint", post(checkpoint))
        .route("/api/standins/{id}/resume", post(resume))
        .route("/api/standins/{id}/next", post(next))
        .route("/api/standins/{id}/journal", get(history))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Post {
    event_id: String,
    claim_id: String,
    sequence: i64,
    fact: Fact,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Lookup {
    event_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Worker {
    worker: String,
}

fn summary(c: &Connection, id: &str, event: &str) -> Outcome<Summary> {
    let mut q =
        c.prepare("SELECT payload FROM standin_facts WHERE standin=? AND event_id=? ORDER BY seq")?;
    let mut log = Summary::default();
    for line in q.query_map(params![id, event], |r| r.get::<_, String>(0))? {
        log.push(&serde_json::from_str(&line?)?)?;
    }
    Ok(log)
}
fn store(
    c: &Connection,
    id: &str,
    event: &str,
    attempt: i64,
    now: i64,
    seq: i64,
    fact: &Fact,
) -> Outcome<()> {
    c.execute(
        "INSERT INTO standin_facts(standin,event_id,seq,attempt,created,kind,fingerprint,payload)
      VALUES(?,?,?,?,?,?,?,?)",
        params![
            id,
            event,
            seq,
            attempt,
            now,
            json!(fact.kind).as_str(),
            fact.digest,
            serde_json::to_string(fact)?
        ],
    )?;
    Ok(())
}

pub(super) fn check_completion(c: &Connection, s: &Standin, event: &Event) -> Outcome<()> {
    let log = summary(c, &s.id, &event.event_id)?;
    if log.sequence == 0 {
        return Ok(());
    }
    if log.verified != Some(true) || log.expected_receipt != log.receipt {
        return Err(Error::conflict(
            "Finish verification and reconcile pending deliveries first.",
        ));
    }
    if log.usage_count > 0
        && (event.input_tokens, event.output_tokens, event.cost_micros)
            != (log.input_tokens, log.output_tokens, log.cost_micros)
    {
        return Err(Error::conflict(
            "Submit the cumulative usage recorded across all attempts.",
        ));
    }
    Ok(())
}

pub(super) fn context(c: &Connection, s: &Standin, work: &Work) -> Outcome<Value> {
    let facts = summary(c, &s.id, &work.event_id)?;
    let phase = match (work.status, facts.verified, facts.plan.is_some()) {
        ("cancelled", _, _) => "cancelled",
        ("completed", _, _) => "completed",
        ("waiting", _, _) => "reconcile",
        (_, Some(true), _) => "complete",
        (_, Some(false), _) => "revise",
        (_, None, true) => "verify",
        _ => "plan",
    };
    // Do not include instructions, worker display names, vendor IDs, raw events,
    // model-provided text, receipts or claim material in the compact context.
    let mut body = json!({"id":s.id,"revision":s.revision,"deadline":s.spec.deadline,
    "inputDigest":format!("{:x}",Sha256::digest(work.instruction.as_bytes())),
    "attempt":work.attempts,"status":work.status,"expiresAt":work.expires_at,
    "phase":phase,"facts":facts});
    if let Some(rule) = crate::standins::shadow::rule_for(c, s, work)? {
        body["frozenRule"] = rule;
    }
    Ok(body)
}

fn append_fact(c: &Connection, s: &Standin, user: i64, now: i64, post: Post) -> Outcome<Value> {
    let event = post.event_id.trim();
    let work = item(c, s, now, event)?;
    if work.status == "cancelled"
        || work.status == "completed"
        || work.expires_at.is_none_or(|t| t <= now)
    {
        return Err(Error::gone());
    }
    let held:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM standin_attempts WHERE standin=? AND event_id=? AND attempt=? AND digest=?)",
    params![s.id,event,work.attempts,Sha256::digest(post.claim_id.as_bytes()).to_vec()],|r|r.get(0))?;
    if !held || post.fact.kind == Kind::SheetReceipt {
        return Err(Error::conflict(
            "Use the current claim. Only Untl can confirm a delivery.",
        ));
    }
    let mut log = summary(c, &s.id, event)?;
    if post.sequence <= log.sequence {
        let saved:Option<String>=c.query_row("SELECT payload FROM standin_facts WHERE standin=? AND event_id=? AND seq=? AND attempt=?",
        params![s.id,event,post.sequence,work.attempts],|r|r.get(0)).optional()?;
        if saved != Some(serde_json::to_string(&post.fact)?) {
            return Err(Error::conflict(
                "This checkpoint is already occupied. Read the run context.",
            ));
        }
        return context(c, s, &work);
    }
    if post.sequence != log.sequence + 1 {
        return Err(Error::conflict("Checkpoint missing. Read the run context."));
    }
    if post.fact.kind == Kind::Usage {
        let repeated:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM standin_facts WHERE standin=? AND event_id=? AND kind='usage' AND fingerprint=?)",
      params![s.id,event,post.fact.digest],|r|r.get(0))?;
        if repeated {
            return Err(Error::conflict("This model call has already been counted."));
        }
    }
    if post.fact.kind == Kind::AwaitingSheet {
        let known:bool=c.query_row(
            "SELECT EXISTS(SELECT 1 FROM sheet_review_fingerprints f JOIN sheet_reviews r ON f.review=r.id
             WHERE r.owner=?1 AND f.digest=?2 AND r.expires>?3)
             OR EXISTS(SELECT 1 FROM sheet_receipts WHERE owner=?1 AND digest=?2)",
             params![user,post.fact.digest,now],|r|r.get(0))?;
        if !known {
            return Err(Error::conflict(
                "Review this delivery in Sheets before reserving a run.",
            ));
        }
    }
    log.push(&post.fact)?;
    store(
        c,
        &s.id,
        event,
        work.attempts,
        now,
        log.sequence,
        &post.fact,
    )?;
    if post.fact.kind == Kind::AwaitingSheet {
        let verified: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM sheet_receipts WHERE owner=? AND digest=?)",
            params![user, post.fact.digest],
            |r| r.get(0),
        )?;
        if verified {
            sheet_verified(c, user, &post.fact.digest, now)?;
        }
    }
    context(c, s, &item(c, s, now, event)?)
}

pub(crate) fn sheet_verified(c: &Connection, user: i64, digest: &str, now: i64) -> Outcome<()> {
    let mut q=c.prepare("SELECT f.standin,f.event_id,f.attempt,f.seq FROM standin_facts f
     JOIN standins s ON s.id=f.standin WHERE f.kind='awaiting_sheet' AND f.fingerprint=? AND s.owner=?
     AND s.closed IS NULL AND s.deadline>? AND NOT EXISTS(SELECT 1 FROM standin_facts g
     WHERE g.standin=f.standin AND g.event_id=f.event_id AND g.seq>f.seq)")?;
    let waiting = q
        .query_map(params![digest, user, now], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, event, attempt, sequence) in waiting {
        let receipt = Fact {
            kind: Kind::SheetReceipt,
            digest: digest.into(),
            model: None,
            input_tokens: None,
            output_tokens: None,
            cost_micros: None,
        };
        store(c, &id, &event, attempt, now, sequence + 1, &receipt)?;
    }
    Ok(())
}

async fn checkpoint(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(post): Json<Post>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        append_fact(c, &find(c, user, &id)?, user, now, post).map(Json)
    })
    .await
}
async fn resume(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Lookup>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let s = find(c, owner(c, &h)?, &id)?;
        context(c, &s, &item(c, &s, now, input.event_id.trim())?).map(Json)
    })
    .await
}
fn take_next(c: &Connection, s: &Standin, now: i64, worker: String) -> Outcome<Value> {
    if s.closed_at.is_some() || s.spec.deadline <= now {
        return Err(Error::gone());
    }
    label(&worker)?;
    let items = entries(c, s, now, None)?;
    let free = available(c, s, now, None)?;
    for w in items.iter().filter(|w| w.status == "ready") {
        if !free && !available(c, s, now, Some(&w.event_id))? {
            continue;
        }
        let lease = acquire(
            c,
            s,
            now,
            Claim {
                event_id: w.event_id.clone(),
                worker: worker.clone(),
            },
        )?;
        return Ok(
            json!({"id":s.id,"eventId":w.event_id,"claimId":lease.claim_id,
         "expiresAt":lease.work.expires_at,"context":context(c,s,&lease.work)?}),
        );
    }
    let next = items
        .iter()
        .filter_map(|w| {
            w.expires_at
                .filter(|t| *t > now && w.completed_at.is_none())
        })
        .min()
        .unwrap_or(s.spec.deadline);
    Ok(json!({"id":s.id,"idle":true,"retryAfterMs":(next-now).clamp(250,5000)}))
}
async fn next(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(worker): Json<Worker>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        take_next(c, &find(c, owner(c, &h)?, &id)?, now, worker.worker).map(Json)
    })
    .await
}

async fn history(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move|c,now|{
    // Detailed history is for the signed-in operator only.
    let s=find(c,crate::api::owner(c,&h)?,&id)?;
    let mut events=c.prepare("SELECT event_id,attempt,created,expires,worker FROM standin_attempts WHERE standin=? ORDER BY created DESC,rowid DESC LIMIT 100")?;
    let attempts=events.query_map([&id],|r|Ok(json!({"eventId":r.get::<_,String>(0)?,"attempt":r.get::<_,i64>(1)?,"createdAt":r.get::<_,i64>(2)?,"expiresAt":r.get::<_,i64>(3)?,"worker":r.get::<_,String>(4)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut q=c.prepare("SELECT event_id,attempt,created,seq,payload FROM standin_facts WHERE standin=? ORDER BY rowid DESC LIMIT 100")?;
    let mut facts=vec![];
    for row in q.query_map([&id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?,r.get::<_,String>(4)?)))?{
      let (event,attempt,at,seq,body)=row?;
      facts.push(json!({"eventId":event,"attempt":attempt,"createdAt":at,"sequence":seq,"fact":serde_json::from_str::<Value>(&body)?}));
    }
    let items=entries(c,&s,now,None)?.into_iter().rev().take(100).map(|w|Ok(json!({"eventId":w.event_id,"context":context(c,&s,&w)?}))).collect::<Outcome<Vec<_>>>()?;
    Ok(Json(json!({"items":items,"attempts":attempts,"facts":facts})))
 }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::standins::{Launch, launch};
    fn seed() -> (Connection, Standin) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY);INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        crate::apps::init(&c).unwrap();
        let s = launch(
            &c,
            1,
            100,
            Launch {
                name: "Review".into(),
                slot: "proof".into(),
                gap: "One review".into(),
                deadline: 900000,
                goal: 1,
            },
        )
        .unwrap();
        for event in ["review", "other"] {
            enqueue(
                &c,
                &s,
                101,
                Offer {
                    event_id: event.into(),
                    instruction: "No raw instructions in the handoff".into(),
                    kind: None,
                },
            )
            .unwrap();
        }
        (c, s)
    }
    fn entry(claim: &str, seq: i64, kind: &str, digit: char) -> Post {
        let mut f = json!({"kind":kind,"digest":digit.to_string().repeat(64)});
        if kind == "usage" {
            f["model"] = json!("model-test");
            f["inputTokens"] = json!(30);
            f["outputTokens"] = json!(9);
            f["costMicros"] = json!(12);
        }
        serde_json::from_value(json!({"eventId":"review","sequence":seq,"claimId":claim,"fact":f}))
            .unwrap()
    }
    fn result() -> Event {
        Event {
            event_id: "review".into(),
            summary: "Done".into(),
            outcome: "Private result".into(),
            matched: None,
            corrected: None,
            input_tokens: 30,
            output_tokens: 9,
            cost_micros: 12,
        }
    }

    #[test]
    fn retry_recovers_plan_and_usage_but_cannot_submit_an_unverified_result() {
        let (c, s) = seed();
        let first = take_next(&c, &s, 102, "first".into()).unwrap();
        let claim = first["claimId"].as_str().unwrap();
        assert!(!first.to_string().contains("No raw instructions"));
        assert!(find(&c, 2, &s.id).is_err());
        assert_eq!(
            take_next(&c, &s, 103, "second".into()).unwrap()["idle"],
            true
        );
        let post = |seq, kind, d| append_fact(&c, &s, 1, 103, entry(claim, seq, kind, d));
        assert!(post(2, "verified", 'c').is_err());
        post(1, "plan", 'a').unwrap();
        assert!(post(1, "plan", 'c').is_err());
        post(2, "usage", 'b').unwrap();
        post(2, "usage", 'b').unwrap();
        assert!(post(3, "usage", 'b').is_err());
        assert!(append_checked(&c, 1, &s.id, 104, result(), Some(claim)).is_err());
        post(3, "failed", 'c').unwrap();
        assert!(post(4, "verified", 'd').is_err());
        let second = take_next(&c, &s, 120102, "replacement".into()).unwrap();
        assert_eq!(second["context"]["phase"], "revise");
        assert_eq!(second["context"]["facts"]["inputTokens"], 30);
        assert_eq!(second["context"]["facts"]["plan"], "a".repeat(64));
        assert!(!second["context"].to_string().contains("model-test"));
        assert!(append_fact(&c, &s, 1, 120103, entry(claim, 4, "plan", 'd')).is_err());
        let claim = second["claimId"].as_str().unwrap();
        append_fact(&c, &s, 1, 120103, entry(claim, 4, "plan", 'd')).unwrap();
        append_fact(&c, &s, 1, 120104, entry(claim, 5, "verified", 'e')).unwrap();
        let mut wrong = result();
        wrong.input_tokens = 0;
        assert!(append_checked(&c, 1, &s.id, 120105, wrong, Some(claim)).is_err());
        for _ in 0..2 {
            assert_eq!(
                append_checked(&c, 1, &s.id, 120106, result(), Some(claim))
                    .unwrap()
                    .score
                    .runs,
                1
            );
        }
        let current = find(&c, 1, &s.id).unwrap();
        assert!(take_next(&c, &current, 120107, "another".into()).is_err());
        let state = context(&c, &current, &item(&c, &current, 120107, "review").unwrap()).unwrap();
        assert_eq!(state["phase"], "completed");
        assert_eq!(state["facts"]["plans"], 2);
        assert!(!state.to_string().contains("Private result"));
    }
    #[test]
    fn pending_effect_holds_a_slot_until_a_matching_owner_receipt_arrives() {
        let (c, s) = seed();
        let first = take_next(&c, &s, 102, "worker".into()).unwrap();
        let claim = first["claimId"].as_str().unwrap();
        for (seq, kind, d) in [(1, "plan", 'a'), (2, "verified", 'b')] {
            append_fact(&c, &s, 1, 103, entry(claim, seq, kind, d)).unwrap();
        }
        c.execute(
            "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,closed)
                   VALUES ('app',1,'Review','<html></html>','{}',1,2,2)",
            [],
        )
        .unwrap();
        let digest = "d".repeat(64);
        assert!(append_fact(&c, &s, 1, 104, entry(claim, 3, "awaiting_sheet", 'd')).is_err());
        c.execute(
            "INSERT INTO sheet_reviews VALUES('r',1,'app','review',200000,0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO sheet_review_fingerprints VALUES('r',?)",
            [&digest],
        )
        .unwrap();
        append_fact(&c, &s, 1, 104, entry(claim, 3, "awaiting_sheet", 'd')).unwrap();
        assert!(append_fact(&c, &s, 1, 105, entry(claim, 4, "sheet_receipt", 'd')).is_err());
        assert!(append_checked(&c, 1, &s.id, 106, result(), Some(claim)).is_err());
        sheet_verified(&c, 2, &digest, 120105).unwrap();
        sheet_verified(&c, 1, &"c".repeat(64), 120106).unwrap();
        assert_eq!(
            take_next(&c, &s, 120107, "replacement".into()).unwrap()["idle"],
            true
        );
        for _ in 0..2 {
            sheet_verified(&c, 1, &digest, 120108).unwrap();
        }
        let next = take_next(&c, &s, 120109, "replacement".into()).unwrap();
        assert_eq!(next["eventId"], "review");
        assert_eq!(next["context"]["phase"], "complete");
        assert_eq!(next["context"]["facts"]["receipt"], digest);
        assert_eq!(next["context"]["facts"]["sequence"], 4);
        append_checked(&c, 1, &s.id, 120110, result(), next["claimId"].as_str()).unwrap();
    }
}
