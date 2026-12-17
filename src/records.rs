// Opt-in private work record for a participant: completed job, verified role
// and evidence source. Company item titles are left out unless the owner
// allows them. The participant controls sharing, corrections and deletion.
use crate::{
    api::{self, Error, Outcome},
    db::{self, Database},
    model::{Run, token},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS guest_links(
            token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS work_records(
            owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL,
            display_name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
            share_token TEXT UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY(owner, run, guest)
        );
        CREATE TABLE IF NOT EXISTS work_record_history(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL,
            kind TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS record_settings(
            owner INTEGER NOT NULL, run TEXT NOT NULL, allow_items INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(owner, run)
        );",
    )?;
    Ok(())
}

/// Resolve a guest link token, also after the run has closed. The token is
/// checked against the run's current links so a replaced link stops working.
pub(crate) fn resolve_guest(c: &Connection, link: &str) -> Outcome<(i64, Run, usize)> {
    if let Ok(found) = db::granted(c, link) {
        return Ok(found);
    }
    let cached: Option<(i64, String, i64)> = c
        .query_row(
            "SELECT owner,run,guest FROM guest_links WHERE token=?",
            [link],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((owner, run_id, guest)) = cached {
        let run = db::run(c, owner, &run_id)?;
        let valid = run
            .links
            .get(guest as usize)
            .is_some_and(|l| !l.token.is_empty() && l.token == link);
        if valid {
            return Ok((owner, run, guest as usize));
        }
        return Err(Error::gone());
    }
    let mut stmt = c.prepare("SELECT owner,body FROM runs")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (owner, body) in rows {
        let Ok(run) = serde_json::from_str::<Run>(&body) else {
            continue;
        };
        if let Some(guest) = run
            .links
            .iter()
            .position(|l| !l.token.is_empty() && l.token == link)
        {
            c.execute(
                "INSERT OR REPLACE INTO guest_links(token,owner,run,guest) VALUES(?1,?2,?3,?4)",
                params![link, owner, run.id, guest as i64],
            )?;
            return Ok((owner, run, guest));
        }
    }
    Err(Error::gone())
}

fn allow_items(c: &Connection, owner: i64, run: &str) -> Outcome<bool> {
    let value: Option<i64> = c
        .query_row(
            "SELECT allow_items FROM record_settings WHERE owner=? AND run=?",
            params![owner, run],
            |r| r.get(0),
        )
        .optional()?;
    Ok(value.unwrap_or(0) != 0)
}

fn history(c: &Connection, owner: i64, run: &str, guest: i64) -> Outcome<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT kind,detail,created_at FROM work_record_history
         WHERE owner=? AND run=? AND guest=? ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![owner, run, guest], |r| {
            Ok(json!({
                "kind": r.get::<_, String>(0)?,
                "detail": r.get::<_, String>(1)?,
                "createdAt": r.get::<_, i64>(2)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn build(c: &Connection, owner: i64, run: &Run, guest: usize) -> Outcome<Option<Value>> {
    let row: Option<(String, String, Option<String>, i64)> = c
        .query_row(
            "SELECT display_name,note,share_token,updated_at FROM work_records
             WHERE owner=? AND run=? AND guest=?",
            params![owner, run.id, guest as i64],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((display_name, note, share_token, updated_at)) = row else {
        return Ok(None);
    };
    let view = run.owner();
    let manifest = &view["manifest"];
    let kind = manifest["kind"].as_str().unwrap_or_default();
    let role = match kind {
        "review" => "Reviewer",
        "checkin" => "Check-in staff",
        "awards" => "Recipient",
        _ => "Participant",
    };
    let guest_view = run.guest(guest);
    let done = guest_view["done"].as_u64().unwrap_or(0);
    let total = guest_view["total"].as_u64().unwrap_or(0);
    let items: Option<Vec<String>> = if allow_items(c, owner, &run.id)? {
        let raw = serde_json::to_value(run).map_err(|_| Error::internal())?;
        Some(
            raw["tasks"]
                .as_array()
                .map(|tasks| {
                    tasks
                        .iter()
                        .filter(|t| {
                            let assigned = t["assigned"]
                                .as_array()
                                .is_some_and(|a| a.iter().any(|g| g.as_u64() == Some(guest as u64)));
                            let voted = t["votes"].as_array().is_some_and(|v| {
                                v.iter()
                                    .any(|vote| vote[0].as_u64() == Some(guest as u64))
                            });
                            assigned || voted
                        })
                        .filter_map(|t| t["item"]["title"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
        )
    } else {
        None
    };
    Ok(Some(json!({
        "displayName": display_name,
        "role": role,
        "verifiedRole": true,
        "job": {"title": manifest["title"], "kind": kind},
        "evidence": {
            "source": "Answers saved in Untl",
            "done": done,
            "total": total,
            "completed": total > 0 && done >= total,
            "completedAt": view["closedAt"]
        },
        "items": items,
        "note": note,
        "shareToken": share_token,
        "updatedAt": updated_at,
        "history": history(c, owner, &run.id, guest as i64)?
    })))
}

fn participant_view(c: &Connection, owner: i64, run: &Run, guest: usize) -> Outcome<Value> {
    match build(c, owner, run, guest)? {
        None => Ok(json!({"optIn": false})),
        Some(record) => Ok(json!({"optIn": true, "record": record})),
    }
}

fn opt_in(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    time: i64,
) -> Outcome<Value> {
    let exists: Option<i64> = c
        .query_row(
            "SELECT 1 FROM work_records WHERE owner=? AND run=? AND guest=?",
            params![owner, run.id, guest as i64],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        let view = run.guest(guest);
        let done = view["done"].as_u64().unwrap_or(0);
        let total = view["total"].as_u64().unwrap_or(0);
        if total == 0 || done < total {
            return Err(Error::bad(
                "Finish your work before creating a work record.",
            ));
        }
        let name = view["name"]
            .as_str()
            .unwrap_or("Participant")
            .to_owned();
        c.execute(
            "INSERT INTO work_records(owner,run,guest,display_name,note,created_at,updated_at)
             VALUES(?1,?2,?3,?4,'',?5,?5)",
            params![owner, run.id, guest as i64, name, time],
        )?;
        c.execute(
            "INSERT INTO work_record_history(owner,run,guest,kind,detail,created_at)
             VALUES(?1,?2,?3,'opt-in','Record created by the participant',?4)",
            params![owner, run.id, guest as i64, time],
        )?;
    }
    participant_view(c, owner, run, guest)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Correction {
    display_name: String,
    #[serde(default)]
    note: String,
}

fn correct(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    input: Correction,
    time: i64,
) -> Outcome<Value> {
    let current: Option<(String, String)> = c
        .query_row(
            "SELECT display_name,note FROM work_records WHERE owner=? AND run=? AND guest=?",
            params![owner, run.id, guest as i64],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((old_name, old_note)) = current else {
        return Err(Error::bad("Create the record before correcting it."));
    };
    let name = input.display_name.trim();
    let note = input.note.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(Error::bad("Enter a name up to 80 characters."));
    }
    if note.chars().count() > 300 || note.chars().any(char::is_control) {
        return Err(Error::bad("Keep the note up to 300 characters."));
    }
    if name == old_name && note == old_note {
        return participant_view(c, owner, run, guest);
    }
    c.execute(
        "UPDATE work_records SET display_name=?,note=?,updated_at=? WHERE owner=? AND run=? AND guest=?",
        params![name, note, time, owner, run.id, guest as i64],
    )?;
    let detail = if name != old_name {
        format!("Name corrected from {old_name} to {name}")
    } else {
        "Note corrected".to_owned()
    };
    c.execute(
        "INSERT INTO work_record_history(owner,run,guest,kind,detail,created_at)
         VALUES(?1,?2,?3,'correction',?4,?5)",
        params![owner, run.id, guest as i64, detail, time],
    )?;
    participant_view(c, owner, run, guest)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    share: bool,
}

fn share(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    on: bool,
    time: i64,
) -> Outcome<Value> {
    let exists: Option<Option<String>> = c
        .query_row(
            "SELECT share_token FROM work_records WHERE owner=? AND run=? AND guest=?",
            params![owner, run.id, guest as i64],
            |r| r.get(0),
        )
        .optional()?;
    let Some(current) = exists else {
        return Err(Error::bad("Create the record before sharing it."));
    };
    let value = if on {
        match current {
            Some(token) => token,
            None => {
                let created = token();
                c.execute(
                    "UPDATE work_records SET share_token=?,updated_at=? WHERE owner=? AND run=? AND guest=?",
                    params![created, time, owner, run.id, guest as i64],
                )?;
                created
            }
        }
    } else {
        c.execute(
            "UPDATE work_records SET share_token=NULL,updated_at=? WHERE owner=? AND run=? AND guest=?",
            params![time, owner, run.id, guest as i64],
        )?;
        String::new()
    };
    Ok(json!({"shareToken": if value.is_empty() { Value::Null } else { json!(value) }}))
}

fn delete(c: &Connection, owner: i64, run: &Run, guest: usize) -> Outcome<Value> {
    c.execute(
        "DELETE FROM work_records WHERE owner=? AND run=? AND guest=?",
        params![owner, run.id, guest as i64],
    )?;
    c.execute(
        "DELETE FROM work_record_history WHERE owner=? AND run=? AND guest=?",
        params![owner, run.id, guest as i64],
    )?;
    Ok(json!({"deleted": true}))
}

fn shared(c: &Connection, share_token: &str) -> Outcome<Value> {
    if share_token.len() != 64 || !share_token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    let row: Option<(i64, String, i64)> = c
        .query_row(
            "SELECT owner,run,guest FROM work_records WHERE share_token=?",
            [share_token],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (owner, run_id, guest) = row.ok_or_else(Error::missing)?;
    let run = db::run(c, owner, &run_id)?;
    let record = build(c, owner, &run, guest as usize)?.ok_or_else(Error::missing)?;
    let mut record = record;
    if let Some(obj) = record.as_object_mut() {
        obj.remove("shareToken");
        obj.remove("history");
    }
    Ok(json!({"record": record}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OptIn {
    opt_in: bool,
}

fn opt_in_route_body(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    input: OptIn,
    time: i64,
) -> Outcome<Value> {
    if !input.opt_in {
        return Err(Error::bad("Send optIn true to create a work record."));
    }
    opt_in(c, owner, run, guest, time)
}

async fn get_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let (owner, run, guest) = resolve_guest(c, &token)?;
        participant_view(c, owner, &run, guest).map(Json)
    })
    .await
}

async fn opt_in_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<OptIn>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let (owner, run, guest) = resolve_guest(c, &token)?;
        opt_in_route_body(c, owner, &run, guest, input, time).map(Json)
    })
    .await
}

async fn correct_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Correction>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let (owner, run, guest) = resolve_guest(c, &token)?;
        correct(c, owner, &run, guest, input, time).map(Json)
    })
    .await
}

async fn share_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Share>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let (owner, run, guest) = resolve_guest(c, &token)?;
        share(c, owner, &run, guest, input.share, time).map(Json)
    })
    .await
}

async fn delete_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let (owner, run, guest) = resolve_guest(c, &token)?;
        delete(c, owner, &run, guest).map(Json)
    })
    .await
}

async fn shared_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| shared(c, &token).map(Json)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Setting {
    allow_items: bool,
}

fn setting_value(c: &Connection, owner: i64, run_id: &str) -> Outcome<Value> {
    Ok(json!({"allowItems": allow_items(c, owner, run_id)?}))
}

async fn setting_get(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        db::run(c, owner, &id)?;
        setting_value(c, owner, &id).map(Json)
    })
    .await
}

async fn setting_post(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Setting>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        db::run(c, owner, &id)?;
        c.execute(
            "INSERT INTO record_settings(owner,run,allow_items) VALUES(?1,?2,?3)
             ON CONFLICT(owner,run) DO UPDATE SET allow_items=?3",
            params![owner, id, input.allow_items as i64],
        )?;
        setting_value(c, owner, &id).map(Json)
    })
    .await
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/guest/{token}/record", get(get_route).post(opt_in_route))
        .route("/api/guest/{token}/record/correct", post(correct_route))
        .route("/api/guest/{token}/record/share", post(share_route))
        .route("/api/guest/{token}/record/delete", post(delete_route))
        .route("/api/record/{token}", get(shared_route))
        .route(
            "/api/runs/{id}/record-settings",
            get(setting_get).post(setting_post),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::token as new_token;

    fn setup() -> (Connection, Run, String, String) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);
             CREATE TABLE runs(owner INTEGER NOT NULL, id TEXT NOT NULL, deadline INTEGER, body TEXT NOT NULL, PRIMARY KEY(owner,id));
             CREATE TABLE grants(token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL);",
        )
        .unwrap();
        init(&c).unwrap();
        let a = new_token();
        let b = new_token();
        let body = json!({
            "id": "run-w",
            "manifest": {
                "version": 1, "kind": "review", "title": "Spring review", "sourceId": "s1",
                "reviewers": ["Sam", "Lee"], "reviewsPerItem": 1, "rubric": ["Clarity"],
                "deadline": 9_999_999_999_999i64, "topN": 1
            },
            "created_at": 1,
            "closed_at": 2,
            "reason": "completed",
            "links": [{"name": "Sam", "token": a}, {"name": "Lee", "token": b}],
            "tasks": [
                {"item": {"id": "i1", "title": "Secret Project", "detail": "d1", "team": "Team Red"}, "assigned": [0], "votes": [[0, [5]]]},
                {"item": {"id": "i2", "title": "Other Project", "detail": "d2", "team": "Team Blue"}, "assigned": [1], "votes": []}
            ],
            "result_source_id": null
        });
        let run: Run = serde_json::from_value(body).unwrap();
        c.execute(
            "INSERT INTO runs(owner,id,deadline,body) VALUES(1,'run-w',NULL,?1)",
            [serde_json::to_string(&run).unwrap()],
        )
        .unwrap();
        (c, run, a, b)
    }

    #[test]
    fn work_record_is_opt_in_private_editable_deletable_and_leaves_company_data_out() {
        let (c, run, a, _b) = setup();
        let time = 1000;
        // No record until the participant opts in.
        assert_eq!(participant_view(&c, 1, &run, 0).unwrap()["optIn"], false);

        // The closed run's link still resolves for the participant's own record.
        let (owner, closed_run, guest) = resolve_guest(&c, &a).unwrap();
        assert_eq!((owner, guest), (1, 0));
        let made = opt_in(&c, owner, &closed_run, guest, time).unwrap();
        assert_eq!(made["optIn"], true);
        let record = &made["record"];
        assert_eq!(record["role"], "Reviewer");
        assert_eq!(record["verifiedRole"], true);
        assert_eq!(record["evidence"]["source"], "Answers saved in Untl");
        assert!(record.get("items").is_some_and(Value::is_null));
        assert!(!made.to_string().contains("Secret Project"));

        // Item titles appear only when the owner allows it for this run.
        c.execute("INSERT INTO record_settings(owner,run,allow_items) VALUES(1,'run-w',1)", []).unwrap();
        let with_items = participant_view(&c, 1, &run, 0).unwrap();
        assert!(with_items.to_string().contains("Secret Project"));
        assert!(allow_items(&c, 1, "run-w").unwrap());
        assert!(!allow_items(&c, 2, "run-w").unwrap());

        // Another guest cannot touch or see this record, and has not finished.
        assert_eq_optin(&c, 1, &run, 1);
        assert!(opt_in(&c, 1, &run, 1, time).is_err());
        let share_token = share(&c, 1, &run, 0, true, time + 1).unwrap()["shareToken"]
            .as_str()
            .unwrap()
            .to_owned();
        let public = shared(&c, &share_token).unwrap();
        assert_eq!(public["record"]["displayName"], "Sam");
        assert!(public["record"].get("shareToken").is_none());
        assert!(public["record"].get("history").is_none());
        assert!(shared(&c, &"0".repeat(64)).is_err());

        // Correction keeps history, and the share link shows the correction.
        let corrected = correct(
            &c,
            1,
            &run,
            0,
            Correction { display_name: "Sam Rivera".into(), note: "Reviewed two items".into() },
            time + 2,
        )
        .unwrap();
        let log = corrected["record"]["history"].as_array().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0]["kind"], "opt-in");
        assert_eq!(log[1]["kind"], "correction");
        assert!(shared(&c, &share_token).unwrap().to_string().contains("Sam Rivera"));

        // Sharing can be turned off by the participant.
        assert!(share(&c, 1, &run, 0, false, time + 3).unwrap()["shareToken"].is_null());
        assert!(shared(&c, &share_token).is_err());
        let back_on = share(&c, 1, &run, 0, true, time + 4).unwrap()["shareToken"]
            .as_str()
            .unwrap()
            .to_owned();

        // Deleting removes the record, its history and the share link.
        delete(&c, 1, &run, 0).unwrap();
        assert_eq_optin(&c, 1, &run, 0);
        assert!(shared(&c, &back_on).is_err());
    }

    fn assert_eq_optin(c: &Connection, owner: i64, run: &Run, guest: usize) {
        assert_eq!(participant_view(c, owner, run, guest).unwrap()["optIn"], false);
    }
}
