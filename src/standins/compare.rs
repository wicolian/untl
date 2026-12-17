// One side-by-side view of the stand-in and the usual tool. Every number keeps
// its denominator; anything without a baseline is Unknown, and savings use
// only costs the owner typed. Nothing here cancels anything.
use super::*;
use axum::extract::Path;
use serde_json::{Value, json};

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_reviews(
            standin TEXT PRIMARY KEY REFERENCES standins(id),
            vendor_per_run INTEGER, vendor_monthly INTEGER, runtime_monthly INTEGER,
            baseline_note TEXT, baseline_at INTEGER,
            decision TEXT, decision_note TEXT, decision_at INTEGER);",
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/api/standins/{id}/comparison", get(view))
        .route("/api/standins/{id}/baseline", post(baseline))
        .route("/api/standins/{id}/decision", post(decide))
}

const MAX_USD: f64 = 1_000_000.0;
// The counts cover every run; the list shows the latest ones.
const MAX_ROWS: usize = 200;

fn note_ok(n: &str) -> bool {
    !n.trim().is_empty()
        && n.chars().count() <= 500
        && !n
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn to_micros(value: Option<f64>) -> Outcome<Option<i64>> {
    match value {
        None => Ok(None),
        Some(v) if v.is_finite() && (0.0..=MAX_USD).contains(&v) => {
            Ok(Some((v * 1_000_000.0).round() as i64))
        }
        _ => Err(Error::bad(
            "Enter typed costs between 0 and 1,000,000 US dollars.",
        )),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BaselineInput {
    #[serde(default)]
    vendor_per_run_usd: Option<f64>,
    #[serde(default)]
    vendor_monthly_usd: Option<f64>,
    #[serde(default)]
    runtime_monthly_usd: Option<f64>,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DecisionInput {
    keep: String,
    #[serde(default)]
    note: Option<String>,
}

struct Review {
    vendor_per_run: Option<i64>,
    vendor_monthly: Option<i64>,
    runtime_monthly: Option<i64>,
    baseline_note: Option<String>,
    baseline_at: Option<i64>,
    decision: Option<String>,
    decision_note: Option<String>,
    decision_at: Option<i64>,
}

fn review(conn: &Connection, id: &str) -> Outcome<Option<Review>> {
    Ok(conn
        .query_row(
            "SELECT vendor_per_run,vendor_monthly,runtime_monthly,baseline_note,baseline_at,
                    decision,decision_note,decision_at
             FROM standin_reviews WHERE standin=?",
            [id],
            |r| {
                Ok(Review {
                    vendor_per_run: r.get(0)?,
                    vendor_monthly: r.get(1)?,
                    runtime_monthly: r.get(2)?,
                    baseline_note: r.get(3)?,
                    baseline_at: r.get(4)?,
                    decision: r.get(5)?,
                    decision_note: r.get(6)?,
                    decision_at: r.get(7)?,
                })
            },
        )
        .optional()?)
}

fn comparison(conn: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    let mut starts = std::collections::HashMap::new();
    let mut q = conn.prepare(
        "SELECT event_id,MIN(created) FROM standin_attempts WHERE standin=? GROUP BY event_id",
    )?;
    for row in q.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (event, at) = row?;
        starts.insert(event, at);
    }
    let mut calls = std::collections::HashMap::new();
    let mut q = conn.prepare(
        "SELECT event_id,COUNT(*) FROM standin_facts WHERE standin=? AND kind='usage' GROUP BY event_id",
    )?;
    for row in q.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (event, count) = row?;
        calls.insert(event, count);
    }
    let mut rows = Vec::new();
    let (mut compared, mut matched, mut corrected, mut correction_unknown) = (0, 0, 0, 0);
    let (mut latency_sum, mut latency_measured, mut latency_unknown) = (0i64, 0i64, 0i64);
    let (mut model_calls, mut model_runs) = (0i64, 0i64);
    let mut q = conn.prepare(
        "SELECT created,payload FROM standin_events WHERE standin=? ORDER BY created,rowid",
    )?;
    let mut events = Vec::new();
    for row in q.query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
        let (created, payload) = row?;
        let event: Event = serde_json::from_str(&payload)?;
        events.push((created, event));
    }
    let runs = events.len() as i64;
    for (created, event) in &events {
        let latency = starts.get(&event.event_id).map(|start| (created - start).max(0));
        match latency {
            Some(ms) => {
                latency_sum += ms;
                latency_measured += 1;
            }
            None => latency_unknown += 1,
        }
        let calls = calls.get(&event.event_id).copied().unwrap_or(0);
        model_calls += calls;
        // Runs recorded by hand carry tokens but no per-call fact.
        if calls > 0 || event.input_tokens > 0 || event.output_tokens > 0 {
            model_runs += 1;
        }
        if event.matched.is_some() {
            compared += 1;
            if event.matched == Some(true) {
                matched += 1;
            }
        }
        match event.corrected {
            Some(true) => corrected += 1,
            Some(false) => {}
            None => correction_unknown += 1,
        }
        rows.push(json!({
            "eventId": event.event_id,
            "createdAt": created,
            "summary": event.summary,
            "outcome": event.outcome,
            "matched": event.matched,
            "corrected": event.corrected,
            "costMicros": event.cost_micros,
            "inputTokens": event.input_tokens,
            "outputTokens": event.output_tokens,
            "modelCalls": calls,
            "latencyMs": latency
        }));
    }
    rows.drain(..rows.len().saturating_sub(MAX_ROWS));
    let score = &standin.score;
    let reviewed = review(conn, id)?;
    let baseline = reviewed.as_ref().and_then(|r| {
        (r.baseline_at.is_some()).then(|| {
            json!({
                "vendorPerRunMicros": r.vendor_per_run,
                "vendorMonthlyMicros": r.vendor_monthly,
                "runtimeMonthlyMicros": r.runtime_monthly,
                "note": r.baseline_note,
                "updatedAt": r.baseline_at
            })
        })
    });
    let vendor_per_run = reviewed.as_ref().and_then(|r| r.vendor_per_run);
    let savings = match (vendor_per_run, runs > 0, compared > 0) {
        (Some(vendor), true, true) => {
            let vendor_cost = vendor.saturating_mul(runs);
            json!({
                "status": "ready",
                "vendorCostMicros": vendor_cost,
                "standinCostMicros": score.cost_micros,
                "savingsMicros": vendor_cost - score.cost_micros,
                "basis": "Owner-typed vendor cost per run times completed runs, minus recorded stand-in cost."
            })
        }
        (Some(_), false, _) => json!({
            "status": "unknown",
            "reason": "Complete at least one run before computing savings."
        }),
        (Some(_), _, false) => json!({
            "status": "unknown",
            "reason": "Add at least one compared run against the real tool before computing savings."
        }),
        (None, _, _) => json!({
            "status": "unknown",
            "reason": "Type the vendor cost per run to see savings. Untl does not guess it."
        }),
    };
    let decision = reviewed.as_ref().and_then(|r| {
        r.decision.as_ref().map(|keep| {
            json!({
                "keep": keep,
                "note": r.decision_note,
                "at": r.decision_at
            })
        })
    });
    Ok(json!({
        "standin": {
            "id": standin.id,
            "name": standin.spec.name,
            "slot": standin.spec.slot,
            "revision": standin.revision,
            "status": standin.status,
            "reason": standin.reason,
            "goal": standin.spec.goal
        },
        "counts": {
            "runs": runs,
            "compared": compared,
            "uncompared": runs - compared,
            "matched": matched,
            "misses": compared - matched,
            "corrected": corrected,
            "correctionUnknown": correction_unknown,
            "latencyMeasured": latency_measured,
            "latencyUnknown": latency_unknown,
            "latencyAvgMs": (latency_measured > 0).then(|| latency_sum / latency_measured),
            "modelCalls": model_calls,
            "modelRuns": model_runs,
            "costMicros": score.cost_micros,
            "inputTokens": score.input_tokens,
            "outputTokens": score.output_tokens,
            "costPerRunMicros": (runs > 0).then(|| score.cost_micros / runs)
        },
        "rows": rows,
        "baseline": baseline,
        "savings": savings,
        "decision": decision
    }))
}

fn set_baseline(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    input: BaselineInput,
) -> Outcome<Value> {
    find(conn, user, id)?;
    let vendor_per_run = to_micros(input.vendor_per_run_usd)?;
    let vendor_monthly = to_micros(input.vendor_monthly_usd)?;
    let runtime_monthly = to_micros(input.runtime_monthly_usd)?;
    let note = input.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    if let Some(n) = note
        && !note_ok(n)
    {
        return Err(Error::bad("Keep the cost note under 500 characters."));
    }
    if vendor_per_run.is_none() && vendor_monthly.is_none() && runtime_monthly.is_none() {
        return Err(Error::bad("Enter at least one cost you can verify."));
    }
    conn.execute(
        "INSERT INTO standin_reviews(standin,vendor_per_run,vendor_monthly,runtime_monthly,
            baseline_note,baseline_at) VALUES(?,?,?,?,?,?)
         ON CONFLICT(standin) DO UPDATE SET vendor_per_run=excluded.vendor_per_run,
            vendor_monthly=excluded.vendor_monthly,
            runtime_monthly=excluded.runtime_monthly,
            baseline_note=excluded.baseline_note,
            baseline_at=excluded.baseline_at",
        params![
            id,
            vendor_per_run,
            vendor_monthly,
            runtime_monthly,
            note,
            now
        ],
    )?;
    comparison(conn, user, id)
}

fn set_decision(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    input: DecisionInput,
) -> Outcome<Value> {
    find(conn, user, id)?;
    let keep = input.keep.trim().to_lowercase();
    if !matches!(keep.as_str(), "standin" | "tool") {
        return Err(Error::bad("Choose Keep stand-in or Keep the tool."));
    }
    let note = input.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    if let Some(n) = note
        && !note_ok(n)
    {
        return Err(Error::bad("Keep the decision note under 500 characters."));
    }
    // A decision is a record only. Nothing is cancelled, retired or restarted.
    conn.execute(
        "INSERT INTO standin_reviews(standin,decision,decision_note,decision_at)
         VALUES(?,?,?,?)
         ON CONFLICT(standin) DO UPDATE SET decision=excluded.decision,
            decision_note=excluded.decision_note,decision_at=excluded.decision_at",
        params![id, keep, note, now],
    )?;
    comparison(conn, user, id)
}

async fn view(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| comparison(c, owner(c, &h)?, &id).map(Json))
        .await
}

async fn baseline(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<BaselineInput>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| set_baseline(c, owner(c, &h)?, &id, now, input).map(Json))
        .await
}

async fn decide(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<DecisionInput>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| set_decision(c, owner(c, &h)?, &id, now, input).map(Json))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (Connection, Standin) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        crate::standins::init(&db).unwrap();
        let s = launch(
            &db,
            1,
            100,
            Launch {
                name: "Review".into(),
                gap: "Cover outage".into(),
                slot: "github:acme/web:review".into(),
                deadline: 900_000,
                goal: 0,
            },
        )
        .unwrap();
        (db, s)
    }
    fn event(id: &str, matched: Option<bool>, corrected: Option<bool>) -> Event {
        Event {
            event_id: id.into(),
            summary: "Review".into(),
            outcome: "Done".into(),
            cost_micros: 100,
            input_tokens: 10,
            output_tokens: 5,
            matched,
            corrected,
        }
    }
    fn baseline_input(vendor: Option<f64>) -> BaselineInput {
        BaselineInput {
            vendor_per_run_usd: vendor,
            vendor_monthly_usd: None,
            runtime_monthly_usd: None,
            note: None,
        }
    }

    #[test]
    fn savings_need_typed_costs_and_a_compared_run_and_decisions_cancel_nothing() {
        let (db, s) = setup();
        let id = &s.id;
        assert!(comparison(&db, 2, id).is_err());
        assert!(set_baseline(&db, 2, id, 101, baseline_input(Some(0.5))).is_err());
        append(&db, 1, id, 101, event("a", Some(true), Some(false))).unwrap();
        append(&db, 1, id, 102, event("b", Some(false), Some(true))).unwrap();
        append(&db, 1, id, 103, event("c", None, None)).unwrap();
        let view = comparison(&db, 1, id).unwrap();
        assert_eq!(view["counts"]["runs"], 3);
        assert_eq!(view["counts"]["compared"], 2);
        assert_eq!(view["counts"]["misses"], 1);
        assert_eq!(view["counts"]["corrected"], 1);
        assert_eq!(view["counts"]["correctionUnknown"], 1);
        assert_eq!(view["counts"]["latencyUnknown"], 3);
        assert_eq!(view["savings"]["status"], "unknown");
        assert!(view["baseline"].is_null());
        let saved = set_baseline(&db, 1, id, 104, baseline_input(Some(0.5))).unwrap();
        assert_eq!(saved["baseline"]["vendorPerRunMicros"], 500_000);
        assert_eq!(saved["savings"]["status"], "ready");
        assert_eq!(saved["savings"]["vendorCostMicros"], 1_500_000);
        assert_eq!(saved["savings"]["standinCostMicros"], 300);
        assert_eq!(saved["savings"]["savingsMicros"], 1_499_700);
        assert!(set_decision(&db, 2, id, 105, DecisionInput { keep: "tool".into(), note: None }).is_err());
        assert!(set_decision(&db, 1, id, 105, DecisionInput { keep: "cancel".into(), note: None }).is_err());
        let decided = set_decision(
            &db,
            1,
            id,
            105,
            DecisionInput {
                keep: "tool".into(),
                note: Some("Back to the usual tool".into()),
            },
        )
        .unwrap();
        assert_eq!(decided["decision"]["keep"], "tool");
        assert_eq!(decided["decision"]["at"], 105);
        let after = find(&db, 1, id).unwrap();
        assert_eq!(after.status, "active", "a decision never closes the stand-in");
        assert!(after.closed_at.is_none());
    }

    #[test]
    fn savings_stay_unknown_without_a_compared_run_and_old_events_still_load() {
        let (db, s) = setup();
        let id = &s.id;
        append(&db, 1, id, 101, event("a", None, None)).unwrap();
        db.execute(
            "UPDATE standin_events SET payload=? WHERE standin=?",
            params![
                r#"{"eventId":"a","summary":"Review","outcome":"Done","costMicros":100,"inputTokens":10,"outputTokens":5}"#,
                id
            ],
        )
        .unwrap();
        let view = comparison(&db, 1, id).unwrap();
        assert_eq!(view["counts"]["compared"], 0);
        assert_eq!(view["rows"][0]["corrected"], Value::Null);
        let saved = set_baseline(&db, 1, id, 102, baseline_input(Some(0.5))).unwrap();
        assert_eq!(saved["savings"]["status"], "unknown");
        assert!(saved["savings"]["reason"].as_str().unwrap().contains("compared run"));
    }
}
