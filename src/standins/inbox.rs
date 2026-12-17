// Offers and attempts are immutable. Completion comes from standin_events,
// so the inbox and scorecard cannot disagree after a committed write.
use super::*;
pub(crate) mod journal;
use sha2::{Digest, Sha256};

const LEASE_MS: i64 = 120_000;

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_inbox(
      standin TEXT NOT NULL REFERENCES standins(id), event_id TEXT NOT NULL,
      instruction TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(standin,event_id));
    CREATE TABLE IF NOT EXISTS standin_attempts(
      standin TEXT NOT NULL, event_id TEXT NOT NULL, worker TEXT NOT NULL,
      attempt INTEGER NOT NULL, digest BLOB NOT NULL, created INTEGER NOT NULL,
      expires INTEGER NOT NULL, PRIMARY KEY(standin,event_id,attempt),
      FOREIGN KEY(standin,event_id) REFERENCES standin_inbox(standin,event_id));
    CREATE INDEX IF NOT EXISTS active_attempts ON standin_attempts(standin,expires);",
    )?;
    let mut columns = conn.prepare("PRAGMA table_info(standin_inbox)")?;
    let names = columns
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !names.iter().any(|name| name == "kind") {
        conn.execute_batch("ALTER TABLE standin_inbox ADD COLUMN kind TEXT;")?;
    }
    journal::init(conn)
}
pub(super) fn routes() -> Router<Database> {
    Router::new()
        .merge(journal::routes())
        .route("/api/standins/{id}/inbox", get(list).post(offer))
        .route("/api/standins/{id}/claim", post(claim))
        .route("/api/standins/{id}/complete", post(complete))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Offer {
    pub(super) event_id: String,
    pub(super) instruction: String,
    #[serde(default)]
    pub(super) kind: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Claim {
    event_id: String,
    worker: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Completion {
    claim_id: String,
    event: Event,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Work {
    pub(super) id: String,
    pub(super) event_id: String,
    instruction: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) kind: Option<String>,
    created_at: i64,
    pub(super) status: &'static str,
    attempts: i64,
    worker: Option<String>,
    expires_at: Option<i64>,
    completed_at: Option<i64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Lease {
    #[serde(flatten)]
    work: Work,
    claim_id: String,
}

fn entries(conn: &Connection, s: &Standin, now: i64, event: Option<&str>) -> Outcome<Vec<Work>> {
    let mut stmt=conn.prepare("SELECT i.event_id,i.instruction,i.kind,i.created,a.attempt,a.worker,a.expires,e.created,
       (SELECT kind FROM standin_facts f WHERE f.standin=i.standin AND f.event_id=i.event_id ORDER BY seq DESC LIMIT 1)
       FROM standin_inbox i
       LEFT JOIN standin_attempts a ON a.standin=i.standin AND a.event_id=i.event_id
        AND a.attempt=(SELECT MAX(attempt) FROM standin_attempts WHERE standin=i.standin AND event_id=i.event_id)
       LEFT JOIN standin_events e ON e.standin=i.standin AND e.event_id=i.event_id
       WHERE i.standin=?1 AND (?2 IS NULL OR i.event_id=?2) ORDER BY i.created,i.rowid")?;
    let rows = stmt.query_map(params![s.id, event], |r| {
        let expires_at: Option<i64> = r.get(6)?;
        let completed_at: Option<i64> = r.get(7)?;
        let status = if completed_at.is_some() {
            "completed"
        } else if s.closed_at.is_some() || s.spec.deadline <= now {
            "cancelled"
        } else if r.get::<_, Option<String>>(8)?.as_deref() == Some("awaiting_sheet") {
            "waiting"
        } else if expires_at.is_some_and(|t| t > now) {
            "claimed"
        } else {
            "ready"
        };
        Ok(Work {
            id: s.id.clone(),
            event_id: r.get(0)?,
            instruction: r.get(1)?,
            kind: r.get(2)?,
            created_at: r.get(3)?,
            attempts: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
            worker: r.get(5)?,
            expires_at,
            completed_at,
            status,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
fn item(conn: &Connection, s: &Standin, now: i64, event: &str) -> Outcome<Work> {
    entries(conn, s, now, Some(event))?
        .pop()
        .ok_or_else(Error::missing)
}
#[cfg(test)]
pub(crate) fn worker_context(conn: &Connection, s: &Standin, event: &str) -> Outcome<Value> {
    let work = item(conn, s, 0, event)?;
    journal::context(conn, s, &work)
}
// A delivery waiting for evidence keeps one slot even if the worker exits.
// Count distinct events, not attempts. The same event can reclaim its slot.
fn available(conn: &Connection, s: &Standin, now: i64, event: Option<&str>) -> Outcome<bool> {
    if s.spec.goal == 0 {
        return Ok(true);
    }
    let held:i64=conn.query_row(
 "SELECT COUNT(*) FROM standin_inbox i WHERE i.standin=?1 AND (?3 IS NULL OR i.event_id<>?3)
  AND NOT EXISTS(SELECT 1 FROM standin_events e WHERE e.standin=?1 AND e.event_id=i.event_id)
  AND (EXISTS(SELECT 1 FROM standin_attempts a WHERE a.standin=?1 AND a.event_id=i.event_id AND a.expires>?2)
    OR EXISTS(SELECT 1 FROM standin_facts f WHERE f.standin=?1 AND f.event_id=i.event_id AND f.kind='awaiting_sheet'))",
 params![s.id,now,event],|r|r.get(0))?;
    Ok(s.score.runs + held < s.spec.goal)
}
fn reserve(conn: &Connection, s: &Standin, now: i64, event: Option<&str>) -> Outcome<()> {
    if !available(conn, s, now, event)? {
        return Err(Error::conflict("All remaining runs have been claimed."));
    }
    Ok(())
}
pub(super) fn enqueue(conn: &Connection, s: &Standin, now: i64, input: Offer) -> Outcome<Work> {
    let event = input.event_id.trim();
    let instruction = input.instruction.trim();
    label(event)?;
    if !valid_text(instruction, 2000) {
        return Err(Error::bad(
            "Give the worker an instruction up to 2,000 bytes.",
        ));
    }
    let kind = input
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());
    if let Some(k) = kind {
        label(k)?;
    }
    if let Some(existing) = entries(conn, s, now, Some(event))?.pop() {
        if existing.instruction != instruction {
            return Err(Error::conflict(
                "This event already has a different instruction.",
            ));
        }
        return Ok(existing);
    }
    if s.closed_at.is_some() || now >= s.spec.deadline {
        return Err(Error::gone());
    }
    let recorded: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM standin_events WHERE standin=? AND event_id=?)",
        params![s.id, event],
        |r| r.get(0),
    )?;
    if recorded {
        return Err(Error::conflict("This event already has a recorded result."));
    }
    conn.execute(
        "INSERT INTO standin_inbox(standin,event_id,instruction,kind,created) VALUES(?,?,?,?,?)",
        params![s.id, event, instruction, kind, now],
    )?;
    item(conn, s, now, event)
}
fn acquire(conn: &Connection, s: &Standin, now: i64, input: Claim) -> Outcome<Lease> {
    if s.closed_at.is_some() || now >= s.spec.deadline {
        return Err(Error::gone());
    }
    let event = input.event_id.trim();
    let worker = input.worker.trim();
    label(event)?;
    label(worker)?;
    let current = item(conn, s, now, event)?;
    if current.status != "ready" {
        return Err(Error::conflict(
            "The event is completed or already claimed.",
        ));
    }
    reserve(conn, s, now, Some(event))?;
    let claim_id = token();
    let expires = now.saturating_add(LEASE_MS).min(s.spec.deadline);
    conn.execute(
        "INSERT INTO standin_attempts(standin,event_id,worker,attempt,digest,created,expires)
      VALUES(?,?,?,?,?,?,?)",
        params![
            s.id,
            event,
            worker,
            current.attempts + 1,
            Sha256::digest(claim_id.as_bytes()).to_vec(),
            now,
            expires
        ],
    )?;
    Ok(Lease {
        claim_id,
        work: item(conn, s, now, event)?,
    })
}

// Called within the transaction that updates score and closure. Manual
// records may never spend a slot reserved for another in-flight task.
pub(super) fn permit(
    conn: &Connection,
    s: &Standin,
    now: i64,
    event: &Event,
    claim: Option<&str>,
    recorded: bool,
) -> Outcome<()> {
    let Some(work) = entries(conn, s, now, Some(&event.event_id))?.pop() else {
        if claim.is_some() {
            return Err(Error::missing());
        }
        return if recorded {
            Ok(())
        } else {
            reserve(conn, s, now, None)
        };
    };
    let invalid = || Error::conflict("Use the current claim for this event.");
    let claim = claim.ok_or_else(invalid)?;
    let matches:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM standin_attempts WHERE standin=? AND event_id=? AND attempt=? AND digest=?)",
        params![s.id,event.event_id,work.attempts,Sha256::digest(claim.as_bytes()).to_vec()],|r|r.get(0))?;
    if !matches {
        return Err(invalid());
    }
    if recorded {
        let payload: String = conn.query_row(
            "SELECT payload FROM standin_events WHERE standin=? AND event_id=?",
            params![s.id, event.event_id],
            |r| r.get(0),
        )?;
        if payload != serde_json::to_string(event)? {
            return Err(Error::conflict(
                "This result differs from the recorded outcome.",
            ));
        }
    } else if work.status != "claimed" {
        return Err(invalid());
    } else {
        journal::check_completion(conn, s, event)?;
    }
    Ok(())
}

async fn list(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Items<Work>>> {
    db.transact(move |c, now| {
        let s = find(c, owner(c, &h)?, &id)?;
        Ok(Json(Items {
            items: entries(c, &s, now, None)?,
        }))
    })
    .await
}
async fn offer(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Offer>,
) -> Outcome<Json<Work>> {
    db.transact(move |c, now| enqueue(c, &find(c, owner(c, &h)?, &id)?, now, input).map(Json))
        .await
}
async fn claim(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Claim>,
) -> Outcome<Json<Lease>> {
    db.transact(move |c, now| acquire(c, &find(c, owner(c, &h)?, &id)?, now, input).map(Json))
        .await
}
async fn complete(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Completion>,
) -> Outcome<Json<Standin>> {
    db.transact(move |c, now| {
        append_checked(
            c,
            owner(c, &h)?,
            &id,
            now,
            input.event,
            Some(&input.claim_id),
        )
        .map(Json)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(goal: i64) -> (Connection, Standin) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        crate::standins::init(&db).unwrap();
        let app = launch(
            &db,
            1,
            100,
            Launch {
                name: "Review".into(),
                gap: "Cover outage".into(),
                slot: "check".into(),
                deadline: 180_000,
                goal,
            },
        )
        .unwrap();
        (db, app)
    }
    fn offer(id: &str) -> Offer {
        Offer {
            event_id: id.into(),
            instruction: "Read the change".into(),
            kind: None,
        }
    }
    fn claim(id: &str) -> Claim {
        Claim {
            event_id: id.into(),
            worker: "reviewer".into(),
        }
    }
    fn result(id: &str) -> Event {
        Event {
            event_id: id.into(),
            summary: "Review".into(),
            outcome: "Done".into(),
            cost_micros: 1,
            input_tokens: 10,
            output_tokens: 2,
            matched: None,
            corrected: None,
        }
    }

    #[test]
    fn an_expired_worker_cannot_commit_or_spend_the_replacement_run() {
        let (db, s) = setup(1);
        let id = &s.id;
        enqueue(&db, &s, 101, offer("A")).unwrap();
        enqueue(&db, &s, 101, offer("A")).unwrap();
        assert_eq!(entries(&db, &s, 102, None).unwrap().len(), 1);
        let held = acquire(&db, &s, 110, claim("A")).unwrap();
        assert_eq!(held.work.expires_at, Some(120110));
        enqueue(&db, &s, 120, offer("B")).unwrap();
        assert!(acquire(&db, &s, 120, claim("A")).is_err());
        assert!(acquire(&db, &s, 120, claim("B")).is_err());
        assert!(append(&db, 1, id, 120, result("C")).is_err());
        assert!(append(&db, 1, id, 120, result("A")).is_err());
        assert!(append_checked(&db, 1, id, 120110, result("A"), Some(&held.claim_id)).is_err());
        let replacement = acquire(&db, &s, 120110, claim("A")).unwrap();
        assert_eq!(replacement.work.expires_at, Some(s.spec.deadline));
        assert_eq!(replacement.work.attempts, 2);
        assert!(append_checked(&db, 1, id, 120111, result("A"), Some(&held.claim_id)).is_err());
        let finish =
            |user, event| append_checked(&db, user, id, 120112, event, Some(&replacement.claim_id));
        assert!(finish(2, result("A")).is_err());
        let done = finish(1, result("A")).unwrap();
        assert_eq!(done.reason.as_deref(), Some("goal"));
        assert_eq!(finish(1, result("A")).unwrap().score.runs, 1);
        let mut different = result("A");
        different.outcome = "Changed".into();
        assert!(finish(1, different).is_err());
        assert!(append_checked(&db, 1, id, 120114, result("A"), Some(&held.claim_id)).is_err());
        assert_eq!(item(&db, &done, 120114, "B").unwrap().status, "cancelled");
        assert_eq!(item(&db, &done, 120114, "A").unwrap().status, "completed");
    }
    #[test]
    fn handback_fences_active_attempts_and_restart_has_a_fresh_inbox() {
        let (db, s) = setup(0);
        enqueue(&db, &s, 101, offer("A")).unwrap();
        let held = acquire(&db, &s, 102, claim("A")).unwrap();
        stop(&db, 1, &s.id, 103).unwrap();
        let next = resume(&db, 1, &s.id, 104, 200_000).unwrap();
        assert!(entries(&db, &next, 105, None).unwrap().is_empty());
        assert!(append_checked(&db, 1, &s.id, 105, result("A"), Some(&held.claim_id)).is_err());
        assert!(append_checked(&db, 1, &next.id, 105, result("A"), Some(&held.claim_id)).is_err());
        assert_eq!(
            append(&db, 1, &next.id, 105, result("A"))
                .unwrap()
                .score
                .runs,
            1
        );
    }
}
