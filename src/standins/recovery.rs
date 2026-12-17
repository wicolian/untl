// Vendor recovery comes from one fixed public status page, read on the server.
// Two healthy readings in a row stop the stand-in and keep the evidence.
use super::*;
use axum::extract::Path;
use serde_json::{Value, json};

const STATUS_URL: &str = "https://www.githubstatus.com/api/v2/status.json";
const FETCH_TIMEOUT_MS: u64 = 5_000;
const PAGE_LIMIT: usize = 65_536;
const READINGS_KEPT: i64 = 20;

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_recovery(
            standin TEXT NOT NULL REFERENCES standins(id),
            created INTEGER NOT NULL, healthy INTEGER NOT NULL,
            indicator TEXT NOT NULL, description TEXT NOT NULL);",
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new().route("/api/standins/{id}/recovery", get(readings).post(check))
}

#[derive(Clone, Debug, PartialEq)]
struct Reading {
    healthy: bool,
    indicator: String,
    description: String,
}

fn slot_watches_github(slot: &str) -> bool {
    slot.trim()
        .split(':')
        .next()
        .is_some_and(|provider| provider.eq_ignore_ascii_case("github"))
}

fn parse_status(value: &Value) -> Option<Reading> {
    let status = value.get("status")?.as_object()?;
    let indicator = status.get("indicator")?.as_str()?.trim().to_lowercase();
    let description = status.get("description")?.as_str()?.trim().to_owned();
    if indicator.is_empty() || description.is_empty() || description.len() > 200 {
        return None;
    }
    Some(Reading {
        healthy: indicator == "none",
        indicator,
        description,
    })
}

async fn fetch_status() -> Outcome<Reading> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(FETCH_TIMEOUT_MS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Error::internal())?;
    let mut response = client
        .get(STATUS_URL)
        .send()
        .await
        .map_err(|_| Error::site_unavailable())?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > PAGE_LIMIT as u64)
    {
        return Err(Error::site_unavailable());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Error::site_unavailable())?
    {
        if body.len() + chunk.len() > PAGE_LIMIT {
            return Err(Error::site_unavailable());
        }
        body.extend_from_slice(&chunk);
    }
    let value: Value =
        serde_json::from_slice(&body).map_err(|_| Error::site_unavailable())?;
    parse_status(&value).ok_or_else(Error::site_unavailable)
}

fn streak(conn: &Connection, id: &str) -> Outcome<i64> {
    let mut stmt = conn.prepare(
        "SELECT healthy FROM standin_recovery WHERE standin=? ORDER BY rowid DESC LIMIT ?",
    )?;
    let mut count = 0;
    for healthy in stmt.query_map(params![id, READINGS_KEPT], |r| r.get::<_, i64>(0))? {
        if healthy? != 1 {
            break;
        }
        count += 1;
    }
    Ok(count)
}

fn list_readings(conn: &Connection, id: &str) -> Outcome<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT created,healthy,indicator,description FROM standin_recovery
         WHERE standin=? ORDER BY rowid DESC LIMIT ?",
    )?;
    let rows = stmt.query_map(params![id, READINGS_KEPT], |r| {
        Ok(json!({
            "createdAt": r.get::<_, i64>(0)?,
            "healthy": r.get::<_, i64>(1)? == 1,
            "indicator": r.get::<_, String>(2)?,
            "description": r.get::<_, String>(3)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn record(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    reading: &Reading,
) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    if !slot_watches_github(&standin.spec.slot) {
        return Err(Error::conflict(
            "Vendor recovery checks apply to github slots only.",
        ));
    }
    if standin.closed_at.is_some() || standin.spec.deadline <= now {
        return Err(Error::gone());
    }
    conn.execute(
        "INSERT INTO standin_recovery(standin,created,healthy,indicator,description)
         VALUES(?,?,?,?,?)",
        params![
            id,
            now,
            reading.healthy as i64,
            reading.indicator,
            reading.description
        ],
    )?;
    conn.execute(
        "DELETE FROM standin_recovery WHERE standin=?1 AND rowid NOT IN
           (SELECT rowid FROM standin_recovery WHERE standin=?1 ORDER BY rowid DESC LIMIT ?2)",
        params![id, READINGS_KEPT],
    )?;
    let streak = streak(conn, id)?;
    let mut closed = false;
    if streak >= 2 {
        closed = conn.execute(
            "UPDATE standins SET closed=?,reason='recovery' WHERE owner=? AND id=? AND closed IS NULL",
            params![now, user, id],
        )? > 0;
    }
    let current = find(conn, user, id)?;
    Ok(json!({
        "standin": current,
        "healthy": reading.healthy,
        "streak": streak,
        "closed": closed,
        "readings": list_readings(conn, id)?
    }))
}

fn state(conn: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    Ok(json!({
        "standin": standin,
        "streak": streak(conn, id)?,
        "readings": list_readings(conn, id)?
    }))
}

async fn check(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let target = id.clone();
    let first = h.clone();
    db.transact(move |c, now| {
        let user = owner(c, &first)?;
        let standin = find(c, user, &target)?;
        if !slot_watches_github(&standin.spec.slot) {
            return Err(Error::conflict(
                "Vendor recovery checks apply to github slots only.",
            ));
        }
        if standin.closed_at.is_some() || standin.spec.deadline <= now {
            return Err(Error::gone());
        }
        Ok(user)
    })
    .await?;
    let reading = fetch_status().await?;
    db.transact(move |c, now| record(c, owner(c, &h)?, &id, now, &reading).map(Json))
        .await
}

async fn readings(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| state(c, owner(c, &h)?, &id).map(Json))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(slot: &str) -> (Connection, Standin) {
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
                slot: slot.into(),
                deadline: 900_000,
                goal: 0,
            },
        )
        .unwrap();
        (db, s)
    }
    fn reading(indicator: &str) -> Reading {
        Reading {
            healthy: indicator == "none",
            indicator: indicator.into(),
            description: "Status".into(),
        }
    }

    #[test]
    fn two_healthy_readings_in_a_row_stop_the_standin() {
        let (db, s) = setup("github:acme/web:review");
        let sample = json!({"status":{"indicator":"none","description":"All Systems Operational"}});
        assert!(parse_status(&sample).unwrap().healthy);
        assert!(parse_status(&json!({"status":{"indicator":"none"}})).is_none());
        assert!(record(&db, 2, &s.id, 101, &reading("none")).is_err());
        let first = record(&db, 1, &s.id, 101, &reading("none")).unwrap();
        assert_eq!(first["streak"], 1);
        assert_eq!(first["closed"], false);
        let broken = record(&db, 1, &s.id, 102, &reading("major")).unwrap();
        assert_eq!(broken["streak"], 0);
        assert_eq!(broken["closed"], false);
        record(&db, 1, &s.id, 103, &reading("none")).unwrap();
        let done = record(&db, 1, &s.id, 104, &reading("none")).unwrap();
        assert_eq!(done["closed"], true);
        let standin = find(&db, 1, &s.id).unwrap();
        assert_eq!(standin.reason.as_deref(), Some("recovery"));
        assert_eq!(done["readings"].as_array().unwrap().len(), 4);
        assert!(record(&db, 1, &s.id, 105, &reading("none")).is_err());
    }

    #[test]
    fn recovery_watch_only_applies_to_github_slots_and_manual_handback_still_works() {
        let (db, s) = setup("slack:team:triage");
        assert!(record(&db, 1, &s.id, 101, &reading("none")).is_err());
        let (db, s) = setup("github:acme/web:review");
        stop(&db, 1, &s.id, 101).unwrap();
        assert_eq!(find(&db, 1, &s.id).unwrap().reason.as_deref(), Some("manual"));
        assert!(record(&db, 1, &s.id, 102, &reading("none")).is_err());
    }
}
