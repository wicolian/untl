// Opt-in private work record for a participant: completed job, role and
// evidence source. Own-server only. The guest link can opt in while it is
// live; the record is then reached by a separate private link whose digest
// alone is stored. Company item titles are left out unless the owner allows
// them. The participant controls sharing, corrections and deletion.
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
use sha2::{Digest, Sha256};

const SHARE_DAYS: i64 = 30;
const MAX_CORRECTIONS: i64 = 50;

fn hosted() -> bool {
    std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some()
}

fn record_digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(format!("untl-record-v1:{value}")))
}

fn share_digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(format!("untl-share-v1:{value}")))
}

fn offer_digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(format!("untl-offer-v1:{value}")))
}

/// One-time offer for the person whose answer closed the run. Only the digest
/// is stored; it lasts 24 hours and works once.
pub(crate) fn issue_offer(
    c: &Connection,
    owner: i64,
    run: &str,
    guest: usize,
    time: i64,
) -> Outcome<String> {
    let secret = token();
    c.execute(
        "INSERT INTO record_offers(digest,owner,run,guest,expires,used,created)
         VALUES(?1,?2,?3,?4,?5,0,?6)",
        params![
            offer_digest(&secret),
            owner,
            run,
            guest as i64,
            time + 86_400_000,
            time
        ],
    )?;
    Ok(secret)
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS work_records(
            owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL,
            display_name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
            record_digest TEXT NOT NULL UNIQUE,
            share_digest TEXT UNIQUE, share_expires INTEGER,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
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
        );
        CREATE TABLE IF NOT EXISTS record_offers(
            digest TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL,
            expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
        );",
    )?;
    Ok(())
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

type RecordRow = (String, String, Option<String>, Option<i64>, i64);

fn row_for(c: &Connection, owner: i64, run: &str, guest: usize) -> Outcome<Option<RecordRow>> {
    Ok(c.query_row(
        "SELECT display_name,note,share_digest,share_expires,updated_at FROM work_records
         WHERE owner=? AND run=? AND guest=?",
        params![owner, run, guest as i64],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )
    .optional()?)
}

fn build(c: &Connection, owner: i64, run: &Run, guest: usize, time: i64) -> Outcome<Option<Value>> {
    let Some((display_name, note, share_digest, share_expires, updated_at)) =
        row_for(c, owner, &run.id, guest)?
    else {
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
    let share_active = share_digest.is_some() && share_expires.is_some_and(|e| e > time);
    Ok(Some(json!({
        "displayName": display_name,
        "role": role,
        "verifiedRole": true,
        "verificationNote": "Role and counts come from answers saved in Untl. Untl does not check who the person is.",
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
        "shareActive": share_active,
        "shareExpiresAt": if share_active { share_expires } else { None },
        "updatedAt": updated_at,
        "history": history(c, owner, &run.id, guest as i64)?
    })))
}

fn participant_view(c: &Connection, owner: i64, run: &Run, guest: usize, time: i64) -> Outcome<Value> {
    match build(c, owner, run, guest, time)? {
        None => Ok(json!({"optIn": false})),
        Some(record) => Ok(json!({"optIn": true, "record": record})),
    }
}

/// Opt in through a live guest link. The private record link is returned
/// once; only its digest is stored.
fn opt_in(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    time: i64,
) -> Outcome<Value> {
    let exists = row_for(c, owner, &run.id, guest)?.is_some();
    if exists {
        let mut view = participant_view(c, owner, run, guest, time)?;
        view["recordLinkShownBefore"] = json!(true);
        return Ok(view);
    }
    let view = run.guest(guest);
    let done = view["done"].as_u64().unwrap_or(0);
    let total = view["total"].as_u64().unwrap_or(0);
    if total == 0 || done < total {
        return Err(Error::bad(
            "Finish your work before creating a work record.",
        ));
    }
    let name = view["name"].as_str().unwrap_or("Participant").to_owned();
    let secret = token();
    c.execute(
        "INSERT INTO work_records(owner,run,guest,display_name,note,record_digest,created_at,updated_at)
         VALUES(?1,?2,?3,?4,'',?5,?6,?6)",
        params![owner, run.id, guest as i64, name, record_digest(&secret), time],
    )?;
    c.execute(
        "INSERT INTO work_record_history(owner,run,guest,kind,detail,created_at)
         VALUES(?1,?2,?3,'opt-in','Record created by the participant',?4)",
        params![owner, run.id, guest as i64, time],
    )?;
    let mut out = participant_view(c, owner, run, guest, time)?;
    out["recordToken"] = json!(secret);
    Ok(out)
}

/// Guest link route body. Only works while the guest link is live.
pub(crate) fn guest_state(c: &Connection, link: &str, time: i64) -> Outcome<Value> {
    let (owner, run, guest) = db::granted(c, link)?;
    participant_view(c, owner, &run, guest, time)
}

fn guest_opt_in(c: &Connection, link: &str, time: i64) -> Outcome<Value> {
    let (owner, run, guest) = db::granted(c, link)?;
    opt_in(c, owner, &run, guest, time)
}

fn private_row(c: &Connection, secret: &str) -> Outcome<(i64, String, i64)> {
    if secret.len() != 64 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    c.query_row(
        "SELECT owner,run,guest FROM work_records WHERE record_digest=?",
        [record_digest(secret)],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?
    .ok_or_else(Error::missing)
}

fn private_view(c: &Connection, secret: &str, time: i64) -> Outcome<Value> {
    let (owner, run_id, guest) = private_row(c, secret)?;
    let run = db::run(c, owner, &run_id)?;
    let record = build(c, owner, &run, guest as usize, time)?
        .ok_or_else(Error::missing)?;
    Ok(json!({"record": record}))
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
    secret: &str,
    input: Correction,
    time: i64,
) -> Outcome<Value> {
    let (owner, run_id, guest) = private_row(c, secret)?;
    let current: Option<(String, String)> = c
        .query_row(
            "SELECT display_name,note FROM work_records WHERE owner=? AND run=? AND guest=?",
            params![owner, run_id, guest],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((old_name, old_note)) = current else {
        return Err(Error::missing());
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
        return private_view(c, secret, time);
    }
    let corrections: i64 = c.query_row(
        "SELECT COUNT(*) FROM work_record_history
         WHERE owner=? AND run=? AND guest=? AND kind='correction'",
        params![owner, run_id, guest],
        |r| r.get(0),
    )?;
    if corrections >= MAX_CORRECTIONS {
        return Err(Error::bad(
            "This record reached the limit of 50 corrections. No more corrections can be saved.",
        ));
    }
    c.execute(
        "UPDATE work_records SET display_name=?,note=?,updated_at=? WHERE owner=? AND run=? AND guest=?",
        params![name, note, time, owner, run_id, guest],
    )?;
    let detail = if name != old_name {
        format!("Name corrected from {old_name} to {name}")
    } else {
        "Note corrected".to_owned()
    };
    c.execute(
        "INSERT INTO work_record_history(owner,run,guest,kind,detail,created_at)
         VALUES(?1,?2,?3,'correction',?4,?5)",
        params![owner, run_id, guest, detail, time],
    )?;
    private_view(c, secret, time)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    share: bool,
}

fn share(c: &Connection, secret: &str, on: bool, time: i64) -> Outcome<Value> {
    let (owner, run_id, guest) = private_row(c, secret)?;
    if on {
        let created = token();
        let expires = time + SHARE_DAYS * 86_400_000;
        c.execute(
            "UPDATE work_records SET share_digest=?,share_expires=?,updated_at=?
             WHERE owner=? AND run=? AND guest=?",
            params![share_digest(&created), expires, time, owner, run_id, guest],
        )?;
        Ok(json!({"shareToken": created, "shareExpiresAt": expires}))
    } else {
        c.execute(
            "UPDATE work_records SET share_digest=NULL,share_expires=NULL,updated_at=?
             WHERE owner=? AND run=? AND guest=?",
            params![time, owner, run_id, guest],
        )?;
        Ok(json!({"shareToken": null, "shareExpiresAt": null}))
    }
}

fn delete(c: &Connection, secret: &str) -> Outcome<Value> {
    let (owner, run_id, guest) = private_row(c, secret)?;
    c.execute(
        "DELETE FROM work_records WHERE owner=? AND run=? AND guest=?",
        params![owner, run_id, guest],
    )?;
    c.execute(
        "DELETE FROM work_record_history WHERE owner=? AND run=? AND guest=?",
        params![owner, run_id, guest],
    )?;
    Ok(json!({"deleted": true}))
}

fn shared(c: &Connection, share_token: &str, time: i64) -> Outcome<Value> {
    if share_token.len() != 64 || !share_token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    let row: Option<(i64, String, i64, Option<i64>)> = c
        .query_row(
            "SELECT owner,run,guest,share_expires FROM work_records WHERE share_digest=?",
            [share_digest(share_token)],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let (owner, run_id, guest, expires) = row.ok_or_else(Error::missing)?;
    if expires.is_none_or(|e| e <= time) {
        return Err(Error::gone());
    }
    let run = db::run(c, owner, &run_id)?;
    let record = build(c, owner, &run, guest as usize, time)?
        .ok_or_else(Error::missing)?;
    let mut record = record;
    if let Some(obj) = record.as_object_mut() {
        obj.remove("shareToken");
        obj.remove("history");
        obj.remove("updatedAt");
    }
    Ok(json!({"record": record}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OptIn {
    opt_in: bool,
}

fn offer_opt_in(c: &Connection, secret: &str, input: OptIn, time: i64) -> Outcome<Value> {
    if secret.len() != 64 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    let digest = offer_digest(secret);
    let row: Option<(i64, String, i64, i64, i64)> = c
        .query_row(
            "SELECT owner,run,guest,expires,used FROM record_offers WHERE digest=?",
            [&digest],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let (owner, run_id, guest, expires, used) = row.ok_or_else(Error::missing)?;
    if used != 0 {
        return Err(Error::missing());
    }
    if expires <= time {
        return Err(Error::gone());
    }
    if !input.opt_in {
        return Err(Error::bad("Send optIn true to create a work record."));
    }
    let run = db::run(c, owner, &run_id)?;
    let out = opt_in(c, owner, &run, guest as usize, time)?;
    c.execute(
        "UPDATE record_offers SET used=1 WHERE digest=?",
        [&digest],
    )?;
    Ok(out)
}

async fn offer_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<OptIn>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| offer_opt_in(c, &token, input, time).map(Json))
        .await
}

fn opt_in_route_body(c: &Connection, link: &str, input: OptIn, time: i64) -> Outcome<Value> {
    if !input.opt_in {
        return Err(Error::bad("Send optIn true to create a work record."));
    }
    guest_opt_in(c, link, time)
}

async fn get_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| guest_state(c, &token, time).map(Json))
        .await
}

async fn opt_in_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<OptIn>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| opt_in_route_body(c, &token, input, time).map(Json))
        .await
}

async fn private_get(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| private_view(c, &token, time).map(Json))
        .await
}

async fn private_correct(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Correction>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| correct(c, &token, input, time).map(Json))
        .await
}

async fn private_share(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Share>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| share(c, &token, input.share, time).map(Json))
        .await
}

async fn private_delete(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| delete(c, &token).map(Json)).await
}

async fn shared_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| shared(c, &token, time).map(Json))
        .await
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
    if hosted() {
        return Router::new();
    }
    Router::new()
        .route("/api/guest/{token}/record", get(get_route).post(opt_in_route))
        .route("/api/record-own/{token}", get(private_get))
        .route("/api/record-own/{token}/correct", post(private_correct))
        .route("/api/record-own/{token}/share", post(private_share))
        .route("/api/record-own/{token}/delete", post(private_delete))
        .route("/api/record-offer/{token}", post(offer_route))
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

    fn setup() -> (Connection, String, String) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);
             CREATE TABLE runs(owner INTEGER NOT NULL, id TEXT NOT NULL, deadline INTEGER, body TEXT NOT NULL, PRIMARY KEY(owner,id));
             CREATE TABLE grants(token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL);",
        )
        .unwrap();
        init(&c).unwrap();
        crate::referral::init(&c).unwrap();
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
            "closed_at": null,
            "reason": null,
            "links": [{"name": "Sam", "token": a}, {"name": "Lee", "token": b}],
            "tasks": [
                {"item": {"id": "i1", "title": "Secret Project", "detail": "d1", "team": "Team Red"}, "assigned": [0], "votes": [[0, [5]]]},
                {"item": {"id": "i2", "title": "Other Project", "detail": "d2", "team": "Team Blue"}, "assigned": [1], "votes": []}
            ],
            "result_source_id": null
        });
        let run: Run = serde_json::from_value(body).unwrap();
        c.execute(
            "INSERT INTO runs(owner,id,deadline,body) VALUES(1,'run-w',9999999999999,?1)",
            [serde_json::to_string(&run).unwrap()],
        )
        .unwrap();
        c.execute(
            "INSERT INTO grants(token,owner,run) VALUES(?1,1,'run-w'),(?2,1,'run-w')",
            params![a, b],
        )
        .unwrap();
        (c, a, b)
    }

    #[test]
    fn work_record_uses_a_private_link_and_leaves_company_data_out_by_default() {
        let (c, a, b) = setup();
        let time = 1000;
        // No record until the participant opts in; an unfinished guest is refused.
        assert_eq!(guest_state(&c, &a, time).unwrap()["optIn"], false);
        assert!(guest_opt_in(&c, &b, time).is_err());

        let made = guest_opt_in(&c, &a, time).unwrap();
        assert_eq!(made["optIn"], true);
        let record_token = made["recordToken"].as_str().unwrap().to_owned();
        let record = &made["record"];
        assert_eq!(record["role"], "Reviewer");
        assert_eq!(record["verifiedRole"], true);
        assert!(record["verificationNote"].as_str().unwrap().contains("does not check who the person is"));
        assert_eq!(record["evidence"]["source"], "Answers saved in Untl");
        assert!(record.get("items").is_some_and(Value::is_null));
        assert!(!made.to_string().contains("Secret Project"));
        // Only the digest is stored, not the private link.
        let stored: String = c
            .query_row("SELECT record_digest FROM work_records WHERE owner=1", [], |r| r.get(0))
            .unwrap();
        assert_ne!(stored, record_token);
        assert_eq!(stored, record_digest(&record_token));

        // Item titles appear only when the owner allows it, and only for the
        // guest's own assigned or voted items. Turning it off hides them from
        // an already shared page too.
        c.execute("INSERT INTO record_settings(owner,run,allow_items) VALUES(1,'run-w',1)", []).unwrap();
        let with_items = private_view(&c, &record_token, time).unwrap();
        let shown = with_items.to_string();
        assert!(shown.contains("Secret Project"));
        assert!(!shown.contains("Other Project"));
        let shared_token = share(&c, &record_token, true, time + 1).unwrap()["shareToken"]
            .as_str()
            .unwrap()
            .to_owned();
        let expires = time + 1 + SHARE_DAYS * 86_400_000;
        assert_eq!(shared(&c, &shared_token, time + 2).unwrap()["record"]["shareExpiresAt"], expires);
        assert!(shared(&c, &shared_token, time + 2).unwrap().to_string().contains("Secret Project"));
        c.execute("UPDATE record_settings SET allow_items=0 WHERE owner=1", []).unwrap();
        assert!(!shared(&c, &shared_token, time + 2).unwrap().to_string().contains("Secret Project"));
        // The public page never shows the share token or correction history.
        let public = shared(&c, &shared_token, time + 2).unwrap();
        assert!(public["record"].get("shareToken").is_none());
        assert!(public["record"].get("history").is_none());

        // Correction keeps history, and a share link ends after 30 days.
        let corrected = correct(
            &c,
            &record_token,
            Correction { display_name: "Sam Rivera".into(), note: "Reviewed two items".into() },
            time + 3,
        )
        .unwrap();
        let log = corrected["record"]["history"].as_array().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[1]["kind"], "correction");
        assert!(shared(&c, &shared_token, time + 3).unwrap().to_string().contains("Sam Rivera"));
        assert!(shared(&c, &shared_token, expires).is_err());
        // The participant can turn sharing off; turning it on again makes a new link.
        assert!(share(&c, &record_token, false, time + 4).unwrap()["shareToken"].is_null());
        assert!(shared(&c, &shared_token, time + 4).is_err());
        let second = share(&c, &record_token, true, time + 5).unwrap()["shareToken"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_ne!(second, shared_token);
        assert!(shared(&c, &shared_token, time + 6).is_err());
        assert!(shared(&c, &second, time + 6).is_ok());

        // Withdrawn guest link: every guest route gives the normal closed answer.
        c.execute("DELETE FROM grants WHERE token=?", [&a]).unwrap();
        assert!(guest_state(&c, &a, time).is_err());
        assert!(guest_opt_in(&c, &a, time).is_err());
        assert!(crate::referral::view_for_guest(&c, &a, time).is_err());
        assert!(crate::forward::state_for_guest(&c, &a).is_err());
        // The private record link still works until the participant deletes it.
        assert!(private_view(&c, &record_token, time + 7).is_ok());

        // Closed run: same closed answer on guest routes; private link still works.
        let body: String = c
            .query_row("SELECT body FROM runs WHERE owner=1 AND id='run-w'", [], |r| r.get(0))
            .unwrap();
        c.execute(
            "UPDATE runs SET body=? WHERE owner=1 AND id='run-w'",
            [body.replace("\"closed_at\":null", "\"closed_at\":9")],
        )
        .unwrap();
        assert!(guest_state(&c, &b, time).is_err());
        assert!(crate::referral::view_for_guest(&c, &b, time).is_err());
        assert!(crate::forward::state_for_guest(&c, &b).is_err());
        assert!(private_view(&c, &record_token, time + 8).is_ok());

        // Corrections are capped at 50; the next one gets a clear sentence.
        for i in 0..49 {
            let name = if i % 2 == 0 { "Sam A" } else { "Sam B" };
            correct(&c, &record_token, Correction { display_name: name.into(), note: String::new() }, time + 10 + i).unwrap();
        }
        let err = correct(&c, &record_token, Correction { display_name: "One too many".into(), note: String::new() }, time + 100).unwrap_err();
        assert!(format!("{err:?}").contains("limit of 50 corrections"));

        // Deleting removes the record, its history, the private link and the share link.
        delete(&c, &record_token).unwrap();
        assert!(private_view(&c, &record_token, time + 101).is_err());
        assert!(shared(&c, &second, time + 101).is_err());
        assert!(guest_state(&c, &b, time).is_err());
        let rows: i64 = c.query_row("SELECT COUNT(*) FROM work_record_history", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn record_offer_works_once_and_expires() {
        let (c, a, _b) = setup();
        let time = 5000;
        let secret = issue_offer(&c, 1, "run-w", 0, time).unwrap();
        assert_ne!(secret.len(), 0);
        let made = offer_opt_in(&c, &secret, OptIn { opt_in: true }, time + 1).unwrap();
        assert_eq!(made["optIn"], true);
        assert!(made["recordToken"].is_string());
        // The offer is used up after one success.
        assert!(offer_opt_in(&c, &secret, OptIn { opt_in: true }, time + 2).is_err());
        // Another offer lasts 24 hours and then gives the normal closed answer.
        let second = issue_offer(&c, 1, "run-w", 0, time + 10).unwrap();
        assert!(offer_opt_in(&c, &second, OptIn { opt_in: true }, time + 10 + 86_400_000).is_err());
        let _ = a;
    }
}
