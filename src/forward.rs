// One extra input on a check-in: a pasted forwarded message. A deterministic
// text match reads a candidate, the person confirms or corrects it, and the
// original message and every correction stay in the history. No model call.
use crate::{
    api::{Error, Outcome},
    db::{self, Database},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

fn hosted() -> bool {
    std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some()
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS forward_inputs(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL,
            original TEXT NOT NULL, read_item TEXT, read_confidence TEXT NOT NULL,
            consent_at INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS forward_history(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            input_id INTEGER NOT NULL, owner INTEGER NOT NULL, run TEXT NOT NULL,
            guest INTEGER NOT NULL, kind TEXT NOT NULL, item_id TEXT,
            confidence TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS forward_by_guest ON forward_history(owner, run, guest);",
    )?;
    Ok(())
}

fn pending_items(run: &crate::model::Run, guest: usize) -> Vec<Value> {
    run.guest(guest)["items"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn history(c: &Connection, owner: i64, run: &str, guest: i64) -> Outcome<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT id,input_id,kind,item_id,confidence,text,created_at FROM forward_history
         WHERE owner=? AND run=? AND guest=? ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![owner, run, guest], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "inputId": r.get::<_, i64>(1)?,
                "kind": r.get::<_, String>(2)?,
                "itemId": r.get::<_, Option<String>>(3)?,
                "confidence": r.get::<_, String>(4)?,
                "text": r.get::<_, String>(5)?,
                "createdAt": r.get::<_, i64>(6)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn candidates(items: &[Value]) -> Vec<Value> {
    items
        .iter()
        .take(5)
        .map(|i| json!({"id": i["id"], "title": i["title"], "team": i["team"]}))
        .collect()
}

/// A simple text match, not a model. Whole title first, then team name.
fn read_message(text: &str, items: &[Value]) -> (Option<String>, String, &'static str) {
    let needle = text.to_lowercase();
    let title_matches: Vec<&Value> = items
        .iter()
        .filter(|i| {
            i["title"]
                .as_str()
                .is_some_and(|t| !t.trim().is_empty() && needle.contains(&t.to_lowercase()))
        })
        .collect();
    if title_matches.len() == 1 {
        let i = title_matches[0];
        return (
            i["id"].as_str().map(str::to_owned),
            i["title"].as_str().unwrap_or_default().to_owned(),
            "high",
        );
    }
    if title_matches.len() > 1 {
        let i = title_matches[0];
        return (
            i["id"].as_str().map(str::to_owned),
            i["title"].as_str().unwrap_or_default().to_owned(),
            "medium",
        );
    }
    if let Some(i) = items.iter().find(|i| {
        i["team"]
            .as_str()
            .is_some_and(|t| !t.trim().is_empty() && needle.contains(&t.to_lowercase()))
    }) {
        return (
            i["id"].as_str().map(str::to_owned),
            i["title"].as_str().unwrap_or_default().to_owned(),
            "low",
        );
    }
    (None, String::new(), "low")
}

fn state(c: &Connection, owner: i64, run: &crate::model::Run, guest: usize) -> Outcome<Value> {
    Ok(json!({
        "candidates": candidates(&pending_items(run, guest)),
        "history": history(c, owner, &run.id, guest as i64)?
    }))
}

fn read_route_state(
    c: &Connection,
    owner: i64,
    run: &crate::model::Run,
    guest: usize,
) -> Outcome<Value> {
    state(c, owner, run, guest)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Paste {
    consent: bool,
    text: String,
}

fn paste(
    c: &Connection,
    owner: i64,
    run: &crate::model::Run,
    guest: usize,
    input: Paste,
    time: i64,
) -> Outcome<Value> {
    if !input.consent {
        return Err(Error::bad(
            "Agree before pasting a forwarded message.",
        ));
    }
    let text = input.text.trim();
    if text.is_empty() || text.chars().count() > 2000 || text.contains('\0') {
        return Err(Error::bad("Paste a message up to 2,000 characters."));
    }
    let used: i64 = c.query_row(
        "SELECT COUNT(*) FROM forward_inputs WHERE owner=? AND run=? AND guest=?",
        params![owner, run.id, guest as i64],
        |r| r.get(0),
    )?;
    if used >= 50 {
        return Err(Error::bad(
            "This page reached the limit of 50 forwarded messages.",
        ));
    }
    let items = pending_items(run, guest);
    if items.is_empty() {
        return Err(Error::bad("There is no one left to check in."));
    }
    let (item_id, title, confidence) = read_message(text, &items);
    c.execute(
        "INSERT INTO forward_inputs(owner,run,guest,original,read_item,read_confidence,consent_at,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
        params![owner, run.id, guest as i64, text, item_id, confidence, time],
    )?;
    let id = c.last_insert_rowid();
    c.execute(
        "INSERT INTO forward_history(input_id,owner,run,guest,kind,item_id,confidence,text,created_at)
         VALUES(?1,?2,?3,?4,'original',?5,?6,?7,?8)",
        params![id, owner, run.id, guest as i64, item_id, confidence, text, time],
    )?;
    Ok(json!({
        "inputId": id,
        "original": text,
        "read": {
            "itemId": item_id,
            "title": title,
            "confidence": confidence
        },
        "candidates": candidates(&items),
        "history": history(c, owner, &run.id, guest as i64)?
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirm {
    item_id: String,
}

fn confirm(
    c: &Connection,
    owner: i64,
    mut run: crate::model::Run,
    guest: usize,
    input_id: i64,
    input: Confirm,
    time: i64,
) -> Outcome<Value> {
    let read_item: Option<String> = c
        .query_row(
            "SELECT read_item FROM forward_inputs WHERE id=? AND owner=? AND run=? AND guest=?",
            params![input_id, owner, run.id, guest as i64],
            |r| r.get(0),
        )
        .map_err(|_| Error::missing())?;
    let used: i64 = c.query_row(
        "SELECT COUNT(*) FROM forward_history WHERE input_id=? AND kind IN ('confirm','correction')",
        [input_id],
        |r| r.get(0),
    )?;
    if used > 0 {
        return Err(Error::bad("This message was already confirmed."));
    }
    let items = pending_items(&run, guest);
    let chosen = items
        .iter()
        .find(|i| i["id"].as_str() == Some(input.item_id.as_str()))
        .ok_or_else(|| Error::bad("Choose someone who is still waiting to check in."))?;
    let title = chosen["title"].as_str().unwrap_or_default().to_owned();
    let kind = if read_item.as_deref() == Some(input.item_id.as_str()) {
        "confirm"
    } else {
        "correction"
    };
    c.execute(
        "INSERT INTO forward_history(input_id,owner,run,guest,kind,item_id,confidence,text,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,'confirmed',?7,?8)",
        params![
            input_id,
            owner,
            run.id,
            guest as i64,
            kind,
            input.item_id,
            title,
            time
        ],
    )?;
    run.submit(guest, &input.item_id, vec![])?;
    if run.complete()
        && let Some(s) = run.finish(time, "completed")?
    {
        db::insert_source(c, owner, &s, true)?;
    }
    db::save(c, owner, &run)?;
    let mut view = run.guest(guest);
    crate::reminders::attach(c, owner, &run, guest, time, &mut view)?;
    crate::api::mark_own_server(&mut view);
    if run.closed_at.is_some() && crate::api::own_server() {
        view["recordOffer"] = json!(crate::records::issue_offer(c, owner, &run.id, guest, time)?);
        view["referralToken"] =
            json!(crate::referral::issue(c, owner, &run.id, guest, time)?);
    }
    Ok(json!({
        "guest": view,
        "candidates": candidates(&pending_items(&run, guest)),
        "history": history(c, owner, &run.id, guest as i64)?
    }))
}

pub(crate) fn state_for_guest(c: &Connection, link: &str) -> Outcome<Value> {
    let (owner, run, guest) = db::granted(c, link)?;
    read_route_state(c, owner, &run, guest)
}

async fn get_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| state_for_guest(c, &token).map(Json))
        .await
}

async fn paste_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Paste>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let (owner, run, guest) = db::granted(c, &token)?;
        paste(c, owner, &run, guest, input, time).map(Json)
    })
    .await
}

async fn confirm_route(
    State(db): State<Database>,
    Path((token, id)): Path<(String, i64)>,
    Json(input): Json<Confirm>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let (owner, run, guest) = db::granted(c, &token)?;
        confirm(c, owner, run, guest, id, input, time).map(Json)
    })
    .await
}

pub fn routes() -> Router<Database> {
    if hosted() {
        return Router::new();
    }
    Router::new()
        .route("/api/guest/{token}/forward", get(get_route).post(paste_route))
        .route("/api/guest/{token}/forward/{id}/confirm", post(confirm_route))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Run, token as new_token};

    fn setup() -> (Connection, Run, String, String) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);
             CREATE TABLE runs(owner INTEGER NOT NULL, id TEXT NOT NULL, deadline INTEGER, body TEXT NOT NULL, PRIMARY KEY(owner,id));
             CREATE TABLE grants(token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL);
             CREATE TABLE sources(owner INTEGER NOT NULL, id TEXT NOT NULL, derived INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(owner,id));",
        )
        .unwrap();
        init(&c).unwrap();
        crate::reminders::init(&c).unwrap();
        let a = new_token();
        let b = new_token();
        let body = json!({
            "id": "run-c",
            "manifest": {
                "version": 1, "kind": "checkin", "title": "Friday check-in", "sourceId": "s1",
                "reviewers": ["Sam", "Lee"], "reviewsPerItem": 1, "rubric": [],
                "deadline": 9_999_999_999_999i64, "topN": 1
            },
            "created_at": 1,
            "closed_at": null,
            "reason": null,
            "links": [{"name": "Sam", "token": a}, {"name": "Lee", "token": b}],
            "tasks": [
                {"item": {"id": "i1", "title": "Alpha Person", "detail": "d1", "team": "Team Red"}, "assigned": [], "votes": []},
                {"item": {"id": "i2", "title": "Beta Person", "detail": "d2", "team": "Team Blue"}, "assigned": [], "votes": []}
            ],
            "result_source_id": null
        });
        let run: Run = serde_json::from_value(body).unwrap();
        c.execute(
            "INSERT INTO runs(owner,id,deadline,body) VALUES(1,'run-c',9999999999999,?1)",
            [serde_json::to_string(&run).unwrap()],
        )
        .unwrap();
        c.execute(
            "INSERT INTO grants(token,owner,run) VALUES(?1,1,'run-c'),(?2,1,'run-c')",
            params![a, b],
        )
        .unwrap();
        (c, run, a, b)
    }

    #[test]
    fn forwarded_message_needs_consent_keeps_history_and_stays_with_one_guest() {
        let (c, run, _a, b) = setup();
        let time = 1000;
        // Consent is required before a message is stored.
        assert!(paste(&c, 1, &run, 0, Paste { consent: false, text: "Alpha Person is here".into() }, time).is_err());
        assert_eq!(history(&c, 1, "run-c", 0).unwrap().len(), 0);

        let made = paste(
            &c,
            1,
            &run,
            0,
            Paste { consent: true, text: "Please check in Alpha Person from Team Red".into() },
            time,
        )
        .unwrap();
        assert_eq!(made["read"]["itemId"], "i1");
        assert_eq!(made["read"]["confidence"], "high");
        let input_id = made["inputId"].as_i64().unwrap();

        // The other guest's token sees none of this history.
        let (_, run_b, _) = db::granted(&c, &b).unwrap();
        assert_eq!(read_route_state(&c, 1, &run_b, 1).unwrap()["history"].as_array().unwrap().len(), 0);
        assert!(confirm(&c, 1, run_b, 1, input_id, Confirm { item_id: "i1".into() }, time).is_err());

        // Correcting to another item appends a correction; the original stays.
        let fresh = || -> Run {
            serde_json::from_str(
                &c.query_row("SELECT body FROM runs WHERE owner=1", [], |r| r.get::<_, String>(0))
                    .unwrap(),
            )
            .unwrap()
        };
        let corrected = confirm(&c, 1, fresh(), 0, input_id, Confirm { item_id: "i2".into() }, time + 1).unwrap();
        let log = corrected["history"].as_array().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0]["kind"], "original");
        assert_eq!(log[0]["text"], "Please check in Alpha Person from Team Red");
        assert_eq!(log[1]["kind"], "correction");
        assert_eq!(log[1]["itemId"], "i2");
        assert_eq!(corrected["guest"]["done"], 1);

        // The same message cannot check in another person, and a used item
        // cannot be confirmed again.
        let before = history(&c, 1, "run-c", 0).unwrap().len();
        assert!(confirm(&c, 1, fresh(), 0, input_id, Confirm { item_id: "i1".into() }, time + 2).is_err());
        assert!(confirm(&c, 1, fresh(), 0, input_id, Confirm { item_id: "i2".into() }, time + 2).is_err());
        assert_eq!(history(&c, 1, "run-c", 0).unwrap().len(), before);
    }

    #[test]
    fn forwarded_messages_are_capped_at_fifty_per_guest() {
        let (c, run, _a, _b) = setup();
        for i in 0..50 {
            paste(
                &c,
                1,
                &run,
                0,
                Paste { consent: true, text: "Alpha Person is here".into() },
                1000 + i,
            )
            .unwrap();
        }
        let err = paste(
            &c,
            1,
            &run,
            0,
            Paste { consent: true, text: "Alpha Person is here".into() },
            2000,
        )
        .unwrap_err();
        assert!(format!("{err:?}").contains("limit of 50 forwarded messages"));
        // Another guest in the same run still has their own allowance.
        assert!(paste(&c, 1, &run, 1, Paste { consent: true, text: "Alpha Person is here".into() }, 2001).is_ok());
    }
}
