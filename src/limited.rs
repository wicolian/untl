// Time-limited access links for a named supplier or auditor. Each link shows
// only chosen fields of one run, ends on a fixed date and can be deleted.
use crate::{
    api::{self, Error, Outcome},
    db::{self, Database},
    model::token,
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

pub const FIELDS: [&str; 5] = ["title", "team", "detail", "rank", "complete"];

fn hosted() -> bool {
    std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some()
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS limited_access(
            token_hash TEXT PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
            run TEXT NOT NULL,
            person TEXT NOT NULL,
            purpose TEXT NOT NULL,
            fields TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS limited_by_run ON limited_access(owner, run);",
    )?;
    Ok(())
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(format!("untl-limited-v1:{value}")))
}

fn checked_text(value: &str, max: usize, message: &'static str) -> Outcome<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max || value.chars().any(char::is_control) {
        return Err(Error::bad(message));
    }
    Ok(value.to_owned())
}

fn checked_fields(fields: &[String]) -> Outcome<Vec<String>> {
    if fields.is_empty() || fields.len() > FIELDS.len() {
        return Err(Error::bad("Choose at least one field and no more than five."));
    }
    let mut chosen = Vec::new();
    for field in fields {
        if !FIELDS.contains(&field.as_str()) {
            return Err(Error::bad("Choose fields from the list."));
        }
        if !chosen.contains(field) {
            chosen.push(field.clone());
        }
    }
    Ok(chosen)
}

fn project(run: &Value, fields: &[String]) -> Vec<Value> {
    let results = run["results"].as_array().cloned().unwrap_or_default();
    results
        .iter()
        .map(|row| {
            let mut out = serde_json::Map::new();
            for field in fields {
                out.insert(field.clone(), row[field].clone());
            }
            Value::Object(out)
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Create {
    person: String,
    purpose: String,
    fields: Vec<String>,
    expires_at: i64,
}

pub fn create(
    c: &Connection,
    owner: i64,
    run_id: &str,
    input: Create,
    time: i64,
) -> Outcome<Value> {
    db::run(c, owner, run_id)?;
    let person = checked_text(&input.person, 120, "Enter the person's name.")?;
    let purpose = checked_text(&input.purpose, 300, "Enter the purpose of this access.")?;
    let fields = checked_fields(&input.fields)?;
    if input.expires_at <= time + 60_000 || input.expires_at > time + 90 * 86_400_000 {
        return Err(Error::bad("Choose an end date within the next 90 days."));
    }
    let count: i64 = c.query_row(
        "SELECT COUNT(*) FROM limited_access WHERE owner=? AND run=?",
        params![owner, run_id],
        |r| r.get(0),
    )?;
    if count >= 20 {
        return Err(Error::bad("Delete an older access link before adding another."));
    }
    let secret = token();
    let id = hash(&secret);
    c.execute(
        "INSERT INTO limited_access(token_hash,owner,run,person,purpose,fields,expires_at,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            id,
            owner,
            run_id,
            person,
            purpose,
            serde_json::to_string(&fields).map_err(|_| Error::internal())?,
            input.expires_at,
            time
        ],
    )?;
    Ok(json!({
        "id": id,
        "token": secret,
        "person": person,
        "purpose": purpose,
        "fields": fields,
        "expiresAt": input.expires_at,
        "createdAt": time
    }))
}

pub fn list(c: &Connection, owner: i64, run_id: &str, time: i64) -> Outcome<Value> {
    db::run(c, owner, run_id)?;
    let mut stmt = c.prepare(
        "SELECT token_hash,person,purpose,fields,expires_at,created_at
         FROM limited_access WHERE owner=? AND run=? ORDER BY created_at DESC",
    )?;
    let items = stmt
        .query_map(params![owner, run_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(id, person, purpose, fields, expires_at, created_at)| {
            let fields: Vec<String> = serde_json::from_str(&fields).unwrap_or_default();
            json!({
                "id": id,
                "person": person,
                "purpose": purpose,
                "fields": fields,
                "expiresAt": expires_at,
                "createdAt": created_at,
                "expired": expires_at <= time
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({"items": items}))
}

pub fn delete(c: &Connection, owner: i64, run_id: &str, id: &str) -> Outcome<Value> {
    db::run(c, owner, run_id)?;
    let changed = c.execute(
        "DELETE FROM limited_access WHERE token_hash=? AND owner=? AND run=?",
        params![id, owner, run_id],
    )?;
    if changed == 0 {
        return Err(Error::missing());
    }
    Ok(json!({"deleted": true}))
}

/// The partner reads one link by its secret. There is no listing route for
/// links, so a partner cannot discover or enumerate any other record.
pub fn read(c: &Connection, secret: &str, time: i64) -> Outcome<Value> {
    if secret.len() != 64 || !secret.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::missing());
    }
    let id = hash(secret);
    let row: Option<(i64, String, String, String, String, i64)> = c
        .query_row(
            "SELECT owner,run,person,purpose,fields,expires_at FROM limited_access WHERE token_hash=?",
            [&id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;
    let (owner, run_id, person, purpose, fields, expires_at) = row.ok_or_else(Error::missing)?;
    if expires_at <= time {
        return Err(Error::gone());
    }
    let fields: Vec<String> = serde_json::from_str(&fields).unwrap_or_default();
    let run = db::run(c, owner, &run_id)?;
    if run.closed_at.is_some() {
        return Err(Error::gone());
    }
    let owner_view = run.owner();
    let manifest = &owner_view["manifest"];
    let title = if fields.iter().any(|f| f == "title") {
        manifest["title"].clone()
    } else {
        Value::Null
    };
    Ok(json!({
        "person": person,
        "purpose": purpose,
        "fields": fields,
        "expiresAt": expires_at,
        "title": title,
        "rows": project(&owner_view, &fields),
        "notice": format!("Shared by the workspace owner for {purpose}. This is the owner's record, not your own entry.")
    }))
}

async fn create_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Create>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let owner = api::owner(c, &h)?;
        create(c, owner, &id, input, time).map(Json)
    })
    .await
}

async fn list_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let owner = api::owner(c, &h)?;
        list(c, owner, &id, time).map(Json)
    })
    .await
}

async fn delete_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path((run, id)): Path<(String, String)>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        delete(c, owner, &run, &id).map(Json)
    })
    .await
}

async fn read_route(
    State(db): State<Database>,
    Path(secret): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| read(c, &secret, time).map(Json))
        .await
}

pub fn routes() -> Router<Database> {
    if hosted() {
        return Router::new();
    }
    Router::new()
        .route("/api/runs/{id}/limited", get(list_route).post(create_route))
        .route("/api/runs/{run}/limited/{id}/delete", post(delete_route))
        .route("/api/limited/{token}", get(read_route))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);
             CREATE TABLE runs(owner INTEGER NOT NULL, id TEXT NOT NULL, deadline INTEGER, body TEXT NOT NULL, PRIMARY KEY(owner,id));
             CREATE TABLE grants(token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL);",
        )
        .unwrap();
        init(&c).unwrap();
        for (owner, id, title) in [(1, "run-a", "Lunch poll"), (2, "run-b", "Private audit")] {
            let body = json!({
                "id": id,
                "manifest": {
                    "version": 1, "kind": "checkin", "title": title, "sourceId": "s1",
                    "reviewers": ["Sam"], "reviewsPerItem": 1, "rubric": [],
                    "deadline": 9999999999999i64, "topN": 1
                },
                "created_at": 1,
                "closed_at": null,
                "reason": null,
                "links": [{"name": "Sam", "token": "guest-token-a"}],
                "tasks": [{
                    "item": {"id": "i1", "title": "Alpha", "detail": "d1", "team": "T1"},
                    "assigned": [], "votes": []
                }],
                "result_source_id": null
            });
            db::save(&c, owner, &serde_json::from_value(body).unwrap()).unwrap();
        }
        c
    }

    #[test]
    fn limited_access_is_owner_scoped_expires_and_never_enumerates() {
        let c = setup();
        let time = 1000;
        let input = || Create {
            person: "Dana at Supplier".into(),
            purpose: "Quarterly stock check".into(),
            fields: vec!["title".into(), "rank".into()],
            expires_at: time + 86_400_000,
        };
        let made = create(&c, 1, "run-a", input(), time).unwrap();
        let secret = made["token"].as_str().unwrap().to_owned();

        // A different owner cannot list, create for, or delete the access.
        assert!(list(&c, 2, "run-a", time).is_err());
        assert!(create(&c, 2, "run-a", input(), time).is_err());
        assert!(delete(&c, 2, "run-a", made["id"].as_str().unwrap()).is_err());
        assert!(list(&c, 1, "run-b", time).is_err());

        // The partner sees only the chosen fields of the named run.
        let view = read(&c, &secret, time).unwrap();
        let row = &view["rows"][0];
        assert_eq!(view["person"], "Dana at Supplier");
        assert_eq!(view["title"], "Lunch poll");
        assert_eq!(row["title"], "Alpha");
        assert!(row.get("rank").is_some());
        assert!(row.get("team").is_none());
        assert!(row.get("id").is_none());
        assert!(view.to_string().find("Private audit").is_none());
        assert!(view.to_string().find("guest-token-a").is_none());

        // A guessed or tampered link finds nothing.
        assert!(read(&c, &"0".repeat(64), time).is_err());
        assert!(read(&c, &secret[..63], time).is_err());

        // After the end date the link is gone.
        assert!(read(&c, &secret, time + 86_400_001).is_err());

        // Closing the run stops the link, like a guest link.
        let body: String = c
            .query_row("SELECT body FROM runs WHERE owner=1 AND id='run-a'", [], |r| r.get(0))
            .unwrap();
        c.execute(
            "UPDATE runs SET body=? WHERE owner=1 AND id='run-a'",
            [body.replace("\"closed_at\":null", "\"closed_at\":3")],
        )
        .unwrap();
        assert!(read(&c, &secret, time).is_err());
        c.execute(
            "UPDATE runs SET body=? WHERE owner=1 AND id='run-a'",
            [body],
        )
        .unwrap();

        // Deleting removes the record and the link at once.
        delete(&c, 1, "run-a", made["id"].as_str().unwrap()).unwrap();
        assert!(read(&c, &secret, time).is_err());
        assert_eq!(list(&c, 1, "run-a", time).unwrap()["items"].as_array().unwrap().len(), 0);
    }
}
