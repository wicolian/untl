// Voluntary participant-to-organizer referral: after a finished job one quiet
// line starts an empty new workspace. Only aggregate views and starts are
// counted. No data is copied and nobody is enrolled automatically.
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

fn hosted() -> bool {
    std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some()
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS referral_links(
            token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS referral_viewed(
            owner INTEGER NOT NULL, run TEXT NOT NULL, guest INTEGER NOT NULL, viewed_at INTEGER NOT NULL,
            PRIMARY KEY(owner, run, guest)
        );
        CREATE TABLE IF NOT EXISTS referral_counts(
            owner INTEGER NOT NULL, run TEXT NOT NULL,
            views INTEGER NOT NULL DEFAULT 0, starts INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(owner, run)
        );",
    )?;
    Ok(())
}

fn link_for(c: &Connection, owner: i64, run: &str, time: i64) -> Outcome<String> {
    let existing: Option<String> = c
        .query_row(
            "SELECT token FROM referral_links WHERE owner=? AND run=?",
            params![owner, run],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(token) = existing {
        return Ok(token);
    }
    let created = token();
    c.execute(
        "INSERT INTO referral_links(token,owner,run,created_at) VALUES(?1,?2,?3,?4)",
        params![created, owner, run, time],
    )?;
    Ok(created)
}

/// Counts one view per guest for this run and returns the run's referral token.
pub(crate) fn issue(
    c: &Connection,
    owner: i64,
    run: &str,
    guest: usize,
    time: i64,
) -> Outcome<String> {
    let ref_token = link_for(c, owner, run, time)?;
    let inserted = c.execute(
        "INSERT OR IGNORE INTO referral_viewed(owner,run,guest,viewed_at) VALUES(?1,?2,?3,?4)",
        params![owner, run, guest as i64, time],
    )?;
    if inserted > 0 {
        c.execute(
            "INSERT INTO referral_counts(owner,run,views,starts) VALUES(?1,?2,1,0)
             ON CONFLICT(owner,run) DO UPDATE SET views=views+1",
            params![owner, run],
        )?;
    }
    Ok(ref_token)
}

fn view(c: &Connection, owner: i64, run: &str, guest: usize, time: i64) -> Outcome<Value> {
    Ok(json!({"ref": issue(c, owner, run, guest, time)?}))
}

fn start(c: &Connection, ref_token: &str) -> Outcome<Value> {
    let found: Option<(i64, String)> = c
        .query_row(
            "SELECT owner,run FROM referral_links WHERE token=?",
            [ref_token],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (owner, run) = found.ok_or_else(Error::missing)?;
    c.execute(
        "INSERT INTO referral_counts(owner,run,views,starts) VALUES(?1,?2,0,1)
         ON CONFLICT(owner,run) DO UPDATE SET starts=CASE WHEN starts<10000 THEN starts+1 ELSE starts END",
        params![owner, run],
    )?;
    Ok(json!({"counted": true}))
}

fn counts(c: &Connection, owner: i64, run_id: &str) -> Outcome<Value> {
    db::run(c, owner, run_id)?;
    let row: Option<(i64, i64)> = c
        .query_row(
            "SELECT views,starts FROM referral_counts WHERE owner=? AND run=?",
            params![owner, run_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (views, starts) = row.unwrap_or((0, 0));
    Ok(json!({"views": views, "starts": starts}))
}

pub(crate) fn view_for_guest(c: &Connection, link: &str, time: i64) -> Outcome<Value> {
    let (owner, run, guest) = db::granted(c, link)?;
    view(c, owner, &run.id, guest, time)
}

async fn view_route(
    State(db): State<Database>,
    Path(token): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| view_for_guest(c, &token, time).map(Json))
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    #[serde(rename = "ref")]
    ref_token: String,
}

async fn start_route(
    State(db): State<Database>,
    Json(input): Json<Start>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| start(c, &input.ref_token).map(Json))
        .await
}

async fn counts_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        counts(c, owner, &id).map(Json)
    })
    .await
}

pub fn routes() -> Router<Database> {
    if hosted() {
        return Router::new();
    }
    Router::new()
        .route("/api/guest/{token}/referral/view", post(view_route))
        .route("/api/referral/start", post(start_route))
        .route("/api/runs/{id}/referral", get(counts_route))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Run, token as new_token};

    fn setup() -> (Connection, String, String) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);
             CREATE TABLE sessions(digest BLOB PRIMARY KEY, owner INTEGER NOT NULL, expires INTEGER NOT NULL);
             CREATE TABLE runs(owner INTEGER NOT NULL, id TEXT NOT NULL, deadline INTEGER, body TEXT NOT NULL, PRIMARY KEY(owner,id));
             CREATE TABLE grants(token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL);",
        )
        .unwrap();
        init(&c).unwrap();
        let a = new_token();
        let b = new_token();
        let body = json!({
            "id": "run-r",
            "manifest": {
                "version": 1, "kind": "review", "title": "Spring review", "sourceId": "s1",
                "reviewers": ["Sam", "Lee"], "reviewsPerItem": 1, "rubric": ["Clarity"],
                "deadline": 9_999_999_999_999i64, "topN": 1
            },
            "created_at": 1,
            "closed_at": null,
            "reason": null,
            "links": [{"name": "Sam", "token": a}, {"name": "Lee", "token": b}],
            "tasks": [],
            "result_source_id": null
        });
        let run: Run = serde_json::from_value(body).unwrap();
        c.execute(
            "INSERT INTO runs(owner,id,deadline,body) VALUES(1,'run-r',9999999999999,?1)",
            [serde_json::to_string(&run).unwrap()],
        )
        .unwrap();
        c.execute(
            "INSERT INTO grants(token,owner,run) VALUES(?1,1,'run-r'),(?2,1,'run-r')",
            params![a, b],
        )
        .unwrap();
        (c, a, b)
    }

    #[test]
    fn referral_counts_only_views_and_starts_without_enrolling_anyone() {
        let (c, a, _b) = setup();
        let time = 1000;
        let first = view_for_guest(&c, &a, time).unwrap();
        let ref_token = first["ref"].as_str().unwrap().to_owned();
        // Reloading the same guest page does not count another view.
        view_for_guest(&c, &a, time + 1).unwrap();
        // A second guest is a second view.
        view_for_guest(&c, &_b, time + 2).unwrap();
        assert_eq!(counts(&c, 1, "run-r").unwrap(), json!({"views": 2, "starts": 0}));
        // A withdrawn guest link gives the normal closed answer.
        c.execute("DELETE FROM grants WHERE token=?", [&_b]).unwrap();
        assert!(view_for_guest(&c, &_b, time + 3).is_err());

        // Starting counts once per click and creates no owner, session or row of data.
        start(&c, &ref_token).unwrap();
        assert_eq!(counts(&c, 1, "run-r").unwrap(), json!({"views": 2, "starts": 1}));
        let owners: i64 = c.query_row("SELECT COUNT(*) FROM owners", [], |r| r.get(0)).unwrap();
        let sessions: i64 = c.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0)).unwrap();
        assert_eq!((owners, sessions), (2, 0));
        assert!(start(&c, &"0".repeat(64)).is_err());

        // Another owner cannot read these counts.
        assert!(counts(&c, 2, "run-r").is_err());
        assert!(counts(&c, 2, "run-other").is_err());
    }

    #[test]
    fn referral_starts_are_capped_at_ten_thousand() {
        let (c, a, _b) = setup();
        let ref_token = view_for_guest(&c, &a, 1000).unwrap()["ref"]
            .as_str()
            .unwrap()
            .to_owned();
        c.execute("UPDATE referral_counts SET starts=9999 WHERE owner=1 AND run='run-r'", []).unwrap();
        start(&c, &ref_token).unwrap();
        assert_eq!(counts(&c, 1, "run-r").unwrap()["starts"], 10000);
        start(&c, &ref_token).unwrap();
        start(&c, &ref_token).unwrap();
        assert_eq!(counts(&c, 1, "run-r").unwrap()["starts"], 10000);
    }
}
