// An owner has one active stand-in per slot. A restart creates an independent
// revision, including its own idempotency keys and score.
mod compare;
mod inbox;
mod recovery;
mod shadow;
mod webhook;
pub(crate) use inbox::journal::sheet_verified;

use crate::{
    agent::owner,
    api::{Error, Outcome},
    db::Database,
    model::{label, token},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standins (
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            name TEXT NOT NULL, gap TEXT NOT NULL, slot TEXT NOT NULL, slot_key TEXT NOT NULL,
            created INTEGER NOT NULL, deadline INTEGER NOT NULL, goal INTEGER NOT NULL,
            revision INTEGER NOT NULL, closed INTEGER, reason TEXT,
            runs INTEGER NOT NULL DEFAULT 0, matched INTEGER NOT NULL DEFAULT 0,
            compared INTEGER NOT NULL DEFAULT 0, cost INTEGER NOT NULL DEFAULT 0,
            input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
            UNIQUE(owner,slot_key,revision));
         CREATE UNIQUE INDEX IF NOT EXISTS active_standin_slot
            ON standins(owner,slot_key) WHERE closed IS NULL;
         CREATE INDEX IF NOT EXISTS standin_deadline ON standins(deadline) WHERE closed IS NULL;
         CREATE INDEX IF NOT EXISTS owner_standins ON standins(owner,created);
         CREATE TABLE IF NOT EXISTS standin_events (
            standin TEXT NOT NULL REFERENCES standins(id), event_id TEXT NOT NULL,
            created INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(standin,event_id));
         CREATE INDEX IF NOT EXISTS standin_history ON standin_events(standin,created);",
    )?;
    // Deployed databases gain the handback receipt column in place.
    let mut columns = conn.prepare("PRAGMA table_info(standins)")?;
    let names = columns
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !names.iter().any(|name| name == "handback") {
        conn.execute_batch("ALTER TABLE standins ADD COLUMN handback TEXT;")?;
    }
    inbox::init(conn)?;
    compare::init(conn)?;
    shadow::init(conn)?;
    recovery::init(conn)?;
    webhook::init(conn)?;
    Ok(())
}

pub fn expire(conn: &Connection, now: i64) -> Outcome<()> {
    conn.execute(
        "UPDATE standins SET closed=deadline,reason='deadline' WHERE closed IS NULL AND deadline<=?",
        [now],
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .merge(inbox::routes())
        .merge(compare::routes())
        .merge(shadow::routes())
        .merge(recovery::routes())
        .merge(webhook::routes())
        .route("/api/standins", get(list).post(create))
        .route("/api/standins/{id}/retire", post(retire))
        .route("/api/standins/{id}/restart", post(restart))
        .route("/api/standins/{id}/events", get(events).post(record))
}

#[derive(Serialize)]
struct Items<T> {
    items: Vec<T>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Launch {
    name: String,
    gap: String,
    slot: String,
    deadline: i64,
    goal: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restart {
    deadline: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Retire {}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Score {
    runs: i64,
    matched: i64,
    compared: i64,
    cost_micros: i64,
    input_tokens: i64,
    output_tokens: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Standin {
    id: String,
    #[serde(flatten)]
    spec: Launch,
    created_at: i64,
    closed_at: Option<i64>,
    status: &'static str,
    reason: Option<String>,
    revision: i64,
    score: Score,
    #[serde(skip_serializing_if = "Option::is_none")]
    handback: Option<Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    event_id: String,
    summary: String,
    outcome: String,
    cost_micros: i64,
    input_tokens: i64,
    output_tokens: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    matched: Option<bool>,
    // Whether a person had to correct this run's output. Older events omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    corrected: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedEvent {
    created_at: i64,
    #[serde(flatten)]
    event: Event,
}

fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Standin> {
    let closed_at: Option<i64> = row.get("closed")?;
    let handback: Option<String> = row.get("handback")?;
    Ok(Standin {
        id: row.get("id")?,
        spec: Launch {
            name: row.get("name")?,
            gap: row.get("gap")?,
            slot: row.get("slot")?,
            deadline: row.get("deadline")?,
            goal: row.get("goal")?,
        },
        created_at: row.get("created")?,
        closed_at,
        status: if closed_at.is_some() {
            "retired"
        } else {
            "active"
        },
        reason: row.get("reason")?,
        revision: row.get("revision")?,
        score: Score {
            runs: row.get("runs")?,
            matched: row.get("matched")?,
            compared: row.get("compared")?,
            cost_micros: row.get("cost")?,
            input_tokens: row.get("input_tokens")?,
            output_tokens: row.get("output_tokens")?,
        },
        handback: handback
            .as_deref()
            .and_then(|text| serde_json::from_str(text).ok()),
    })
}

fn find(conn: &Connection, user: i64, id: &str) -> Outcome<Standin> {
    conn.query_row(
        "SELECT * FROM standins WHERE owner=? AND id=?",
        params![user, id],
        read,
    )
    .optional()?
    .ok_or_else(Error::missing)
}

// A webhook knows a stand-in id and its own secret, never the owner.
fn locate(conn: &Connection, id: &str) -> Outcome<Standin> {
    conn.query_row("SELECT * FROM standins WHERE id=?", [id], read)
        .optional()?
        .ok_or_else(Error::missing)
}

fn valid_text(s: &str, max: usize) -> bool {
    !s.trim().is_empty()
        && s.len() <= max
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn launch(conn: &Connection, user: i64, now: i64, spec: Launch) -> Outcome<Standin> {
    let name = spec.name.trim();
    let slot = spec.slot.trim();
    label(name)?;
    label(slot)?;
    if !valid_text(&spec.gap, 4000) {
        return Err(Error::bad("Describe the gap in up to 4,000 bytes."));
    }
    if spec.deadline <= now || spec.deadline > now.saturating_add(365 * 86_400_000) {
        return Err(Error::bad("Choose a future deadline within the next year."));
    }
    if !(0..=1_000_000).contains(&spec.goal) {
        return Err(Error::bad("Set a run goal from 0 to 1,000,000."));
    }
    let id = token();
    let inserted = conn.execute(
        "INSERT INTO standins(id,owner,name,gap,slot,slot_key,created,deadline,goal,revision)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,
                (SELECT COALESCE(MAX(revision),0)+1 FROM standins WHERE owner=?2 AND slot_key=?6))
         ON CONFLICT(owner,slot_key) WHERE closed IS NULL DO NOTHING",
        params![
            id,
            user,
            name,
            spec.gap.trim(),
            slot,
            slot.to_lowercase(),
            now,
            spec.deadline,
            spec.goal
        ],
    )?;
    if inserted == 0 {
        return Err(Error::conflict(
            "Retire the stand-in using this slot first.",
        ));
    }
    find(conn, user, &id)
}

fn resume(conn: &Connection, user: i64, id: &str, now: i64, deadline: i64) -> Outcome<Standin> {
    let previous = find(conn, user, id)?;
    if previous.closed_at.is_none() {
        return Err(Error::conflict("Only a retired stand-in can restart."));
    }
    launch(
        conn,
        user,
        now,
        Launch {
            deadline,
            ..previous.spec
        },
    )
}

fn stop(conn: &Connection, user: i64, id: &str, now: i64) -> Outcome<Standin> {
    let updated = conn.execute(
        "UPDATE standins SET closed=?,reason='manual' WHERE owner=? AND id=? AND closed IS NULL",
        params![now, user, id],
    )?;
    if updated > 0 {
        // The handback receipt: what was still pending, what was fenced, and
        // what had completed when ownership of the slot moved on.
        let queued: i64 = conn.query_row(
            "SELECT COUNT(*) FROM standin_inbox i WHERE i.standin=?1 AND NOT EXISTS
               (SELECT 1 FROM standin_events e WHERE e.standin=i.standin AND e.event_id=i.event_id)",
            [id],
            |r| r.get(0),
        )?;
        let fenced: i64 = conn.query_row(
            "SELECT COUNT(*) FROM standin_attempts WHERE standin=? AND expires>?",
            params![id, now],
            |r| r.get(0),
        )?;
        let runs: i64 = conn.query_row(
            "SELECT runs FROM standins WHERE id=?",
            [id],
            |r| r.get(0),
        )?;
        let revision: i64 = conn.query_row(
            "SELECT revision FROM standins WHERE id=?",
            [id],
            |r| r.get(0),
        )?;
        let receipt = json!({
            "createdAt": now,
            "revision": revision,
            "queuedCancelled": queued,
            "claimsFenced": fenced,
            "completedRuns": runs
        });
        conn.execute(
            "UPDATE standins SET handback=? WHERE id=? AND handback IS NULL",
            params![receipt.to_string(), id],
        )?;
    }
    find(conn, user, id)
}

fn append(conn: &Connection, user: i64, id: &str, now: i64, event: Event) -> Outcome<Standin> {
    append_checked(conn, user, id, now, event, None)
}

fn append_checked(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    mut event: Event,
    claim: Option<&str>,
) -> Outcome<Standin> {
    let current = find(conn, user, id)?;
    event.event_id = event.event_id.trim().to_owned();
    label(&event.event_id)?;
    // Check idempotency before closure. The last event can itself retire the
    // stand-in, and a lost response must remain safe to retry.
    let seen: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM standin_events WHERE standin=? AND event_id=?)",
        params![id, event.event_id],
        |r| r.get(0),
    )?;
    inbox::permit(conn, &current, now, &event, claim, seen)?;
    if seen {
        return Ok(current);
    }
    if current.closed_at.is_some() || current.spec.deadline <= now {
        return Err(Error::gone());
    }
    if !valid_text(&event.summary, 2000) || !valid_text(&event.outcome, 8000) {
        return Err(Error::bad(
            "Provide a summary and outcome within 2,000 and 8,000 bytes.",
        ));
    }
    let score = &current.score;
    for (total, delta) in [
        (score.cost_micros, event.cost_micros),
        (score.input_tokens, event.input_tokens),
        (score.output_tokens, event.output_tokens),
    ] {
        if !(0..=1_000_000_000).contains(&delta) || total + delta > 9_007_199_254_740_991 {
            return Err(Error::bad("Check the cost and token counts."));
        }
    }
    conn.execute(
        "INSERT INTO standin_events(standin,event_id,created,payload) VALUES(?,?,?,?)",
        params![id, event.event_id, now, serde_json::to_string(&event)?],
    )?;
    let reached = current.spec.goal > 0 && score.runs + 1 >= current.spec.goal;
    conn.execute(
        "UPDATE standins SET runs=runs+1, matched=matched+?1, compared=compared+?2,
          cost=cost+?3, input_tokens=input_tokens+?4, output_tokens=output_tokens+?5,
          closed=?6, reason=?7 WHERE owner=?8 AND id=?9",
        params![
            event.matched == Some(true),
            event.matched.is_some(),
            event.cost_micros,
            event.input_tokens,
            event.output_tokens,
            reached.then_some(now),
            reached.then_some("goal"),
            user,
            id
        ],
    )?;
    find(conn, user, id)
}

fn history(conn: &Connection, user: i64, id: &str) -> Outcome<Items<SavedEvent>> {
    find(conn, user, id)?;
    let mut stmt=conn.prepare(
        "SELECT created,payload FROM standin_events WHERE standin=? ORDER BY created DESC,rowid DESC")?;
    let mut rows = stmt.query([id])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        items.push(SavedEvent {
            created_at: row.get(0)?,
            event: serde_json::from_str(&row.get::<_, String>(1)?)?,
        });
    }
    Ok(Items { items })
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Items<Standin>>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let mut stmt =
            conn.prepare("SELECT * FROM standins WHERE owner=? ORDER BY created DESC,rowid DESC")?;
        let items = stmt
            .query_map([user], read)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(Items { items }))
    })
    .await
}

async fn create(
    State(db): State<Database>,
    h: HeaderMap,
    Json(spec): Json<Launch>,
) -> Outcome<Json<Standin>> {
    db.transact(move |conn, now| launch(conn, owner(conn, &h)?, now, spec).map(Json))
        .await
}

async fn restart(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Restart>,
) -> Outcome<Json<Standin>> {
    db.transact(move |conn, now| resume(conn, owner(conn, &h)?, &id, now, input.deadline).map(Json))
        .await
}

async fn retire(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Retire>,
) -> Outcome<Json<Standin>> {
    db.transact(move |conn, now| stop(conn, owner(conn, &h)?, &id, now).map(Json))
        .await
}

async fn record(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(event): Json<Event>,
) -> Outcome<Json<Standin>> {
    db.transact(move |conn, now| append(conn, owner(conn, &h)?, &id, now, event).map(Json))
        .await
}

async fn events(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Items<SavedEvent>>> {
    db.transact(move |conn, _| history(conn, owner(conn, &h)?, &id).map(Json))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        init(&conn).unwrap();
        conn
    }
    fn spec(slot: &str, goal: i64) -> Launch {
        Launch {
            name: "Review backup".into(),
            gap: "Reviewer unavailable".into(),
            slot: slot.into(),
            goal,
            deadline: 200,
        }
    }
    fn event(id: &str, matched: Option<bool>) -> Event {
        Event {
            event_id: id.into(),
            summary: "Review".into(),
            outcome: "Done".into(),
            cost_micros: 12,
            input_tokens: 5,
            output_tokens: 2,
            matched,
            corrected: None,
        }
    }
    #[test]
    fn slot_is_exclusive_per_owner_and_a_restart_preserves_the_old_ledger() {
        let conn = setup();
        let first = launch(&conn, 1, 100, spec("github:Org/repo:review", 0)).unwrap();
        let id = &first.id;
        assert!(launch(&conn, 1, 101, spec(" GITHUB:ORG/REPO:REVIEW ", 0)).is_err());
        assert!(launch(&conn, 2, 101, spec("github:org/repo:review", 0)).is_ok());
        assert!(resume(&conn, 1, id, 101, 250).is_err());
        assert!(append(&conn, 2, id, 102, event("a", None)).is_err());
        assert!(history(&conn, 2, id).is_err());
        assert!(stop(&conn, 2, id, 103).is_err());
        append(&conn, 1, id, 105, event("a", None)).unwrap();
        expire(&conn, 201).unwrap();
        let retry = append(&conn, 1, id, 202, event("a", None)).unwrap();
        assert_eq!(retry.closed_at, Some(200));
        assert_eq!(retry.reason.as_deref(), Some("deadline"));
        assert!(append(&conn, 1, id, 202, event("b", None)).is_err());
        let next = resume(&conn, 1, id, 202, 300).unwrap();
        assert_ne!(next.id, *id);
        assert_eq!(next.revision, 2);
        assert_eq!(next.score.runs, 0);
        assert_eq!(history(&conn, 1, id).unwrap().items.len(), 1);
        assert_eq!(
            stop(&conn, 1, &next.id, 203).unwrap().reason.as_deref(),
            Some("manual")
        );
    }

    #[test]
    fn goal_counts_distinct_runs_and_only_explicit_comparisons_affect_matches() {
        let conn = setup();
        let run = launch(&conn, 1, 100, spec("slack:team:triage", 3)).unwrap();
        let id = &run.id;
        append(&conn, 1, id, 101, event("a", None)).unwrap();
        append(&conn, 1, id, 102, event("b", Some(false))).unwrap();
        append(&conn, 1, id, 103, event("c", Some(true))).unwrap();
        let result = append(&conn, 1, id, 104, event("c", Some(true))).unwrap();
        assert_eq!(result.reason.as_deref(), Some("goal"));
        assert_eq!(result.closed_at, Some(103));
        let s = result.score;
        assert_eq!((s.runs, s.compared, s.matched), (3, 2, 1));
        assert_eq!(
            (s.cost_micros, s.input_tokens, s.output_tokens),
            (36, 15, 6)
        );
        assert_eq!(history(&conn, 1, id).unwrap().items.len(), 3);
        assert!(append(&conn, 1, id, 105, event("d", None)).is_err());
    }

    #[test]
    fn manual_handback_drains_pending_work_and_leaves_one_receipt() {
        let conn = setup();
        let run = launch(&conn, 1, 100, spec("github:acme/web:review", 0)).unwrap();
        let id = &run.id;
        append(&conn, 1, id, 101, event("done", None)).unwrap();
        inbox::enqueue(
            &conn,
            &run,
            102,
            inbox::Offer {
                event_id: "waiting".into(),
                instruction: "Read the change".into(),
                kind: Some("check".into()),
            },
        )
        .unwrap();
        let handed = stop(&conn, 1, id, 103).unwrap();
        assert_eq!(handed.reason.as_deref(), Some("manual"));
        let receipt = handed.handback.unwrap();
        assert_eq!(receipt["queuedCancelled"], 1);
        assert_eq!(receipt["completedRuns"], 1);
        assert_eq!(receipt["revision"], 1);
        assert_eq!(receipt["createdAt"], 103);
        let again = stop(&conn, 1, id, 104).unwrap();
        assert_eq!(again.handback.unwrap(), receipt, "handback happens once");
        let next = resume(&conn, 1, id, 105, 300).unwrap();
        assert_eq!(next.revision, 2);
        assert!(next.handback.is_none());
        assert_eq!(find(&conn, 1, id).unwrap().handback.unwrap(), receipt);
        assert!(append(&conn, 1, id, 106, event("late", None)).is_err());
    }
}
