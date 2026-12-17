// A tool shadow inferred from the reviewed sample: which repositories and event
// kinds the stand-in was observed to cover, with counts only. A step is frozen
// as a rule that runs without a model only when the sample proves it needs none.
use super::*;
use axum::extract::Path;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_rules(
            standin TEXT NOT NULL REFERENCES standins(id), repo TEXT NOT NULL,
            kind TEXT NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL,
            sample INTEGER NOT NULL, outcome_digest TEXT NOT NULL,
            PRIMARY KEY(standin, repo, kind, version));",
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/api/standins/{id}/shadow", get(shadow))
        .route("/api/standins/{id}/rules", post(freeze))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Freeze {
    repo: String,
    kind: String,
}

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn is_repo(token: &str) -> bool {
    let mut parts = token.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    !owner.is_empty()
        && !name.is_empty()
        && owner.len() <= 100
        && name.len() <= 100
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/'))
}

// A repository is the owner/name token in the event ID or the slot, if present.
fn parse_repo(slot: &str, event_id: &str) -> String {
    for source in [slot, event_id] {
        if let Some(found) = source
            .split([':', ' ', ',', ';'])
            .find(|part| is_repo(part.trim()))
        {
            return found.trim().to_owned();
        }
    }
    "Unknown".into()
}

struct Sample {
    created: i64,
    repo: String,
    kind: String,
    reviewed: bool,
    matched: Option<bool>,
    corrected: Option<bool>,
    outcome_digest: String,
    tokens: i64,
    model_calls: i64,
}

fn sample(conn: &Connection, id: &str, slot: &str) -> Outcome<Vec<Sample>> {
    let mut calls = std::collections::HashMap::new();
    let mut q = conn.prepare(
        "SELECT event_id,COUNT(*) FROM standin_facts WHERE standin=? AND kind='usage' GROUP BY event_id",
    )?;
    for row in q.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (event, count) = row?;
        calls.insert(event, count);
    }
    let mut out = Vec::new();
    let mut q = conn.prepare(
        "SELECT e.event_id,e.created,e.payload,i.kind
         FROM standin_events e
         LEFT JOIN standin_inbox i ON i.standin=e.standin AND i.event_id=e.event_id
         WHERE e.standin=? ORDER BY e.created,e.rowid",
    )?;
    for row in q.query_map([id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
        ))
    })? {
        let (event_id, created, payload, kind) = row?;
        let event: Event = serde_json::from_str(&payload)?;
        let repo = parse_repo(slot, &event_id);
        let kind = kind.unwrap_or_else(|| "Unclassified".into());
        let model_calls = calls.get(&event_id).copied().unwrap_or(0);
        out.push(Sample {
            reviewed: event.matched.is_some(),
            matched: event.matched,
            corrected: event.corrected,
            outcome_digest: digest(&event.outcome),
            tokens: event.input_tokens.saturating_add(event.output_tokens),
            model_calls,
            created,
            repo,
            kind,
        });
    }
    Ok(out)
}

fn latest_rule(
    conn: &Connection,
    id: &str,
    repo: &str,
    kind: &str,
) -> Outcome<Option<(i64, i64, i64, String)>> {
    Ok(conn
        .query_row(
            "SELECT version,created,sample,outcome_digest FROM standin_rules
             WHERE standin=? AND repo=? AND kind=? ORDER BY version DESC LIMIT 1",
            params![id, repo, kind],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?)
}

fn report(conn: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    let rows = sample(conn, id, &standin.spec.slot)?;
    let mut groups: Vec<((String, String), Vec<&Sample>)> = Vec::new();
    for row in &rows {
        let key = (row.repo.clone(), row.kind.clone());
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, list)) => list.push(row),
            None => groups.push((key, vec![row])),
        }
    }
    // Accepted webhook kinds with no reviewed event are shown as not observed,
    // never assumed covered.
    let mut extra: Vec<String> = Vec::new();
    let mut q = conn.prepare("SELECT accepted FROM standin_webhooks WHERE standin=?")?;
    if let Some(accepted) = q.query_row([id], |r| r.get::<_, String>(0)).optional()? {
        for kind in accepted.split(',').filter(|k| !k.is_empty()) {
            if !rows.iter().any(|r| r.kind == kind) && !extra.iter().any(|k| k == kind) {
                extra.push(kind.to_owned());
            }
        }
    }
    let mut coverage = Vec::new();
    for ((repo, kind), list) in &groups {
        let reviewed: Vec<&&Sample> = list.iter().filter(|s| s.reviewed).collect();
        let matched = reviewed
            .iter()
            .filter(|s| s.matched == Some(true))
            .count();
        let corrected = reviewed
            .iter()
            .filter(|s| s.corrected == Some(true))
            .count();
        let clean = reviewed.len() >= 2
            && reviewed.iter().all(|s| s.matched == Some(true) && s.corrected != Some(true));
        let distinct: std::collections::HashSet<&str> = list
            .iter()
            .map(|s| s.outcome_digest.as_str())
            .collect();
        let calls: i64 = list.iter().map(|s| s.model_calls).sum();
        let tokens: i64 = list.iter().map(|s| s.tokens).sum();
        let rule = latest_rule(conn, id, repo, kind)?;
        let (calls_before, calls_after, events_after) = match &rule {
            Some((_, created, _, _)) => {
                let before: i64 = list
                    .iter()
                    .filter(|s| s.created <= *created)
                    .map(|s| s.model_calls)
                    .sum();
                let after: i64 = list
                    .iter()
                    .filter(|s| s.created > *created)
                    .map(|s| s.model_calls)
                    .sum();
                let count = list.iter().filter(|s| s.created > *created).count() as i64;
                (before, after, count)
            }
            None => (calls, 0, 0),
        };
        let provable = clean && distinct.len() == 1 && tokens == 0 && calls == 0 && rule.is_none();
        coverage.push(json!({
            "repo": repo,
            "kind": kind,
            "observed": list.len(),
            "reviewed": reviewed.len(),
            "matched": matched,
            "misses": reviewed.len() - matched,
            "corrected": corrected,
            "unreviewed": list.len() - reviewed.len(),
            "outcomes": distinct.len(),
            "modelCalls": calls,
            "tokens": tokens,
            "basis": if reviewed.is_empty() { "not observed" } else { "observed" },
            "provable": provable,
            "rule": rule.map(|(version, created, sample, outcome_digest)| json!({
                "version": version,
                "createdAt": created,
                "sample": sample,
                "outcomeDigest": outcome_digest,
                "modelCallsBefore": calls_before,
                "modelCallsAfter": calls_after,
                "eventsAfter": events_after
            }))
        }));
    }
    for kind in extra {
        let repo = parse_repo(&standin.spec.slot, "");
        coverage.push(json!({
            "repo": repo,
            "kind": kind,
            "observed": 0,
            "reviewed": 0,
            "matched": 0,
            "misses": 0,
            "corrected": 0,
            "unreviewed": 0,
            "outcomes": 0,
            "modelCalls": 0,
            "tokens": 0,
            "basis": "not observed",
            "provable": false,
            "rule": Value::Null
        }));
    }
    let reviewed = rows.iter().filter(|r| r.reviewed).count();
    Ok(json!({
        "standin": {
            "id": standin.id,
            "slot": standin.spec.slot,
            "revision": standin.revision
        },
        "sample": {
            "events": rows.len(),
            "reviewed": reviewed,
            "unreviewed": rows.len() - reviewed
        },
        "coverage": coverage
    }))
}

fn freeze_rule(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    input: Freeze,
) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    let repo = input.repo.trim();
    let kind = input.kind.trim();
    let rows = sample(conn, id, &standin.spec.slot)?;
    let list: Vec<&Sample> = rows.iter().filter(|s| s.repo == repo && s.kind == kind).collect();
    if list.is_empty() {
        return Err(Error::missing());
    }
    let reviewed: Vec<&&Sample> = list.iter().filter(|s| s.reviewed).collect();
    let outcomes: std::collections::HashSet<&str> =
        list.iter().map(|s| s.outcome_digest.as_str()).collect();
    let tokens: i64 = list.iter().map(|s| s.tokens).sum();
    let calls: i64 = list.iter().map(|s| s.model_calls).sum();
    let clean = reviewed
        .iter()
        .all(|s| s.matched == Some(true) && s.corrected != Some(true));
    if reviewed.len() < 2 || !clean || outcomes.len() != 1 || tokens != 0 || calls != 0 {
        return Err(Error::conflict(
            "The sample does not prove this step can run without a model.",
        ));
    }
    if latest_rule(conn, id, repo, kind)?.is_some() {
        return Err(Error::conflict("This step already has a frozen rule."));
    }
    let version: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM standin_rules WHERE standin=? AND repo=? AND kind=?",
        params![id, repo, kind],
        |r| r.get(0),
    )?;
    let outcome = outcomes.into_iter().next().unwrap_or_default().to_owned();
    // Store counts, the rule and an outcome fingerprint only, never the text.
    conn.execute(
        "INSERT INTO standin_rules(standin,repo,kind,version,created,sample,outcome_digest)
         VALUES(?,?,?,?,?,?,?)",
        params![id, repo, kind, version, now, reviewed.len() as i64, outcome],
    )?;
    report(conn, user, id)
}

// The compact worker context names a frozen rule for a matching event so the
// worker can answer without a model call.
pub(in crate::standins) fn rule_for(c: &Connection, s: &Standin, work: &inbox::Work) -> Outcome<Option<Value>> {
    let Some(kind) = work.kind.as_deref() else {
        return Ok(None);
    };
    let repo = parse_repo(&s.spec.slot, &work.event_id);
    Ok(latest_rule(c, &s.id, &repo, kind)?.map(|(version, _, sample, outcome_digest)| {
        json!({
            "repo": repo,
            "kind": kind,
            "version": version,
            "sample": sample,
            "outcomeDigest": outcome_digest,
            "replayWithoutModel": true
        })
    }))
}

async fn shadow(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| report(c, owner(c, &h)?, &id).map(Json))
        .await
}

async fn freeze(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Freeze>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| freeze_rule(c, owner(c, &h)?, &id, now, input).map(Json))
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
    fn event(id: &str, outcome: &str, matched: Option<bool>, tokens: i64) -> Event {
        Event {
            event_id: id.into(),
            summary: "Review".into(),
            outcome: outcome.into(),
            cost_micros: 0,
            input_tokens: tokens,
            output_tokens: 0,
            matched,
            corrected: None,
        }
    }
    fn queue(db: &Connection, s: &Standin, id: &str, kind: &str) {
        crate::standins::inbox::enqueue(
            db,
            s,
            101,
            crate::standins::inbox::Offer {
                event_id: id.into(),
                instruction: "Check the change".into(),
                kind: Some(kind.into()),
            },
        )
        .unwrap();
    }
    // Marks a recorded event with the event kind its inbox row carried.
    fn tag(db: &Connection, id: &str, event: &str, kind: &str) {
        db.execute(
            "INSERT INTO standin_inbox(standin,event_id,instruction,kind,created) VALUES(?,?,?,?,?)",
            params![id, event, "Check the change", kind, 101],
        )
        .unwrap();
    }

    #[test]
    fn shadow_counts_observed_kinds_and_freezes_only_a_proven_step() {
        let (db, s) = setup();
        let id = &s.id;
        assert!(report(&db, 2, id).is_err());
        append(&db, 1, id, 102, event("github:acme/web:pr-1", "Approved", Some(true), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-1", "check");
        append(&db, 1, id, 103, event("github:acme/web:pr-2", "Approved", Some(true), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-2", "check");
        let view = report(&db, 1, id).unwrap();
        assert_eq!(view["sample"]["reviewed"], 2);
        let row = &view["coverage"][0];
        assert_eq!(row["repo"], "acme/web");
        assert_eq!(row["kind"], "check");
        assert_eq!(row["observed"], 2);
        assert_eq!(row["provable"], true);
        assert!(freeze_rule(&db, 2, id, 104, Freeze { repo: "acme/web".into(), kind: "check".into() }).is_err());
        let frozen = freeze_rule(
            &db,
            1,
            id,
            104,
            Freeze { repo: "acme/web".into(), kind: "check".into() },
        )
        .unwrap();
        let rule = &frozen["coverage"][0]["rule"];
        assert_eq!(rule["version"], 1);
        assert_eq!(rule["sample"], 2);
        assert_eq!(rule["modelCallsBefore"], 0);
        assert_eq!(rule["outcomeDigest"].as_str().unwrap().len(), 64);
        // The rule row holds the fingerprint only, never the outcome text.
        let stored: String = db
            .query_row("SELECT outcome_digest FROM standin_rules", [], |r| r.get(0))
            .unwrap();
        assert_eq!(stored.len(), 64);
        assert!(!stored.contains("Approved"));
        // A new matching event sees the frozen rule in its worker context.
        queue(&db, &s, "github:acme/web:pr-3", "check");
        let context = crate::standins::inbox::worker_context(&db, &s, "github:acme/web:pr-3").unwrap();
        assert_eq!(context["frozenRule"]["version"], 1);
        assert_eq!(context["frozenRule"]["replayWithoutModel"], true);
        assert_eq!(context["frozenRule"]["repo"], "acme/web");
    }

    #[test]
    fn a_mixed_or_model_using_sample_is_not_frozen_and_unseen_kinds_stay_unknown() {
        let (db, s) = setup();
        let id = &s.id;
        db.execute(
            "INSERT INTO standin_webhooks(standin,secret,accepted,created) VALUES(?,?,?,?)",
            params![id, "secret", "check,triage,quota", 101],
        )
        .unwrap();
        append(&db, 1, id, 102, event("github:acme/web:pr-1", "Approved", Some(true), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-1", "check");
        append(&db, 1, id, 103, event("github:acme/web:pr-2", "Changes", Some(true), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-2", "check");
        let view = report(&db, 1, id).unwrap();
        assert_eq!(view["coverage"][0]["provable"], false);
        assert!(freeze_rule(&db, 1, id, 104, Freeze { repo: "acme/web".into(), kind: "check".into() }).is_err());
        append(&db, 1, id, 105, event("github:acme/web:pr-3", "Approved", Some(true), 20)).unwrap();
        tag(&db, id, "github:acme/web:pr-3", "triage");
        append(&db, 1, id, 106, event("github:acme/web:pr-4", "Same wrong answer", Some(false), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-4", "diff");
        append(&db, 1, id, 107, event("github:acme/web:pr-5", "Same wrong answer", Some(false), 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-5", "diff");
        append(&db, 1, id, 108, event("github:acme/web:pr-6", "Unreviewed", None, 0)).unwrap();
        tag(&db, id, "github:acme/web:pr-6", "quota");
        let view = report(&db, 1, id).unwrap();
        let triage = view["coverage"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["kind"] == "triage")
            .unwrap();
        assert_eq!(triage["observed"], 1);
        assert_eq!(triage["provable"], false);
        let diff = view["coverage"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["kind"] == "diff")
            .unwrap();
        assert_eq!(diff["provable"], false, "a step the stand-in got wrong is not frozen");
        assert!(
            freeze_rule(&db, 1, id, 109, Freeze { repo: "acme/web".into(), kind: "diff".into() })
                .is_err()
        );
        let unreviewed = view["coverage"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["kind"] == "quota")
            .unwrap();
        assert_eq!(unreviewed["observed"], 1);
        assert_eq!(unreviewed["reviewed"], 0);
        assert_eq!(unreviewed["basis"], "not observed");
        assert_eq!(unreviewed["provable"], false);
    }
}
