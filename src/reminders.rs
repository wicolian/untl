// In-page reminders with consent. Nothing is sent outside Untl: a reminder
// appears once in the person's own work page, and the owner can copy a message.
use crate::{
    api::{self, Error, Outcome},
    db::{self, Database},
    model::Run,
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
        "CREATE TABLE IF NOT EXISTS reminder_plans(
            owner INTEGER NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
            run TEXT NOT NULL,
            quiet_start INTEGER NOT NULL,
            quiet_end INTEGER NOT NULL,
            max_per_person INTEGER NOT NULL,
            fallback INTEGER,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(owner, run)
        );
        CREATE TABLE IF NOT EXISTS reminder_consent(
            owner INTEGER NOT NULL,
            run TEXT NOT NULL,
            guest INTEGER NOT NULL,
            allowed INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(owner, run, guest)
        );
        CREATE TABLE IF NOT EXISTS reminders(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner INTEGER NOT NULL,
            run TEXT NOT NULL,
            guest INTEGER NOT NULL,
            target INTEGER NOT NULL,
            fallback INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            delivered_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS reminders_by_guest ON reminders(owner, run, guest);",
    )?;
    Ok(())
}

#[derive(Clone)]
struct Plan {
    quiet_start: i64,
    quiet_end: i64,
    max_per_person: i64,
    fallback: Option<i64>,
}

fn load_plan(c: &Connection, owner: i64, run: &str) -> Outcome<Option<Plan>> {
    Ok(c.query_row(
        "SELECT quiet_start,quiet_end,max_per_person,fallback FROM reminder_plans WHERE owner=? AND run=?",
        params![owner, run],
        |r| {
            Ok(Plan {
                quiet_start: r.get(0)?,
                quiet_end: r.get(1)?,
                max_per_person: r.get(2)?,
                fallback: r.get(3)?,
            })
        },
    )
    .optional()?)
}

fn quiet(plan: &Plan, time: i64) -> bool {
    let hour = (time / 3_600_000).rem_euclid(24);
    if plan.quiet_start == plan.quiet_end {
        return false;
    }
    if plan.quiet_start < plan.quiet_end {
        hour >= plan.quiet_start && hour < plan.quiet_end
    } else {
        hour >= plan.quiet_start || hour < plan.quiet_end
    }
}

struct GuestRow {
    index: usize,
    token: String,
    name: String,
    done: u64,
    total: u64,
}

fn title(run: &Run) -> String {
    run.owner()["manifest"]["title"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn guests(run: &Run) -> Outcome<Vec<GuestRow>> {
    let view = run.owner();
    let links = &run.links;
    let mut out = Vec::new();
    for g in view["guests"].as_array().cloned().unwrap_or_default() {
        let token = g["token"].as_str().unwrap_or_default().to_owned();
        let Some(index) = links
            .iter()
            .position(|l| !l.token.is_empty() && l.token == token)
        else {
            continue;
        };
        out.push(GuestRow {
            index,
            token,
            name: g["name"].as_str().unwrap_or_default().to_owned(),
            done: g["done"].as_u64().unwrap_or(0),
            total: g["total"].as_u64().unwrap_or(0),
        });
    }
    Ok(out)
}

fn consent(c: &Connection, owner: i64, run: &str, guest: i64) -> Outcome<Option<bool>> {
    let value: Option<i64> = c
        .query_row(
            "SELECT allowed FROM reminder_consent WHERE owner=? AND run=? AND guest=?",
            params![owner, run, guest],
            |r| r.get(0),
        )
        .optional()?;
    Ok(value.map(|v| v != 0))
}

fn count(c: &Connection, owner: i64, run: &str, guest: i64, fallback: Option<bool>) -> Outcome<i64> {
    Ok(match fallback {
        Some(f) => c.query_row(
            "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND guest=? AND fallback=?",
            params![owner, run, guest, f as i64],
            |r| r.get(0),
        )?,
        None => c.query_row(
            "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND guest=?",
            params![owner, run, guest],
            |r| r.get(0),
        )?,
    })
}

fn pending(c: &Connection, owner: i64, run: &str, guest: i64) -> Outcome<bool> {
    let n: i64 = c.query_row(
        "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND guest=? AND delivered_at IS NULL",
        params![owner, run, guest],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PlanInput {
    quiet_start: u32,
    quiet_end: u32,
    max_per_person: u32,
    #[serde(default)]
    fallback_token: Option<String>,
}

fn plan_value(plan: &Plan, run: &Run) -> Value {
    let fallback = plan
        .fallback
        .and_then(|i| run.links.get(i as usize))
        .filter(|l| !l.token.is_empty())
        .map(|l| l.token.clone());
    json!({
        "quietStart": plan.quiet_start,
        "quietEnd": plan.quiet_end,
        "maxPerPerson": plan.max_per_person,
        "fallbackToken": fallback
    })
}

fn save_plan(
    c: &Connection,
    owner: i64,
    run_id: &str,
    input: PlanInput,
    time: i64,
) -> Outcome<Value> {
    let run = db::run(c, owner, run_id)?;
    if input.quiet_start > 23 || input.quiet_end > 23 {
        return Err(Error::bad("Choose quiet hours between 0 and 23 UTC."));
    }
    if !(1..=5).contains(&input.max_per_person) {
        return Err(Error::bad("Choose a limit from 1 to 5 reminders per person."));
    }
    let fallback = match input.fallback_token.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(token) => Some(
            run.links
                .iter()
                .position(|l| !l.token.is_empty() && l.token == token)
                .ok_or_else(|| Error::bad("Choose a fallback person from this run."))?
                as i64,
        ),
    };
    let plan = Plan {
        quiet_start: input.quiet_start as i64,
        quiet_end: input.quiet_end as i64,
        max_per_person: input.max_per_person as i64,
        fallback,
    };
    c.execute(
        "INSERT INTO reminder_plans(owner,run,quiet_start,quiet_end,max_per_person,fallback,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(owner,run) DO UPDATE SET quiet_start=?3,quiet_end=?4,
         max_per_person=?5,fallback=?6",
        params![
            owner,
            run_id,
            plan.quiet_start,
            plan.quiet_end,
            plan.max_per_person,
            plan.fallback,
            time
        ],
    )?;
    Ok(json!({"plan": plan_value(&plan, &run)}))
}

fn owner_view(c: &Connection, owner: i64, run_id: &str, time: i64) -> Outcome<Value> {
    let run = db::run(c, owner, run_id)?;
    let plan = load_plan(c, owner, run_id)?;
    let rows = guests(&run)?;
    let mut list = Vec::new();
    for g in &rows {
        let left = g.total.saturating_sub(g.done);
        let consent = consent(c, owner, run_id, g.index as i64)?;
        let sent = count(c, owner, run_id, g.index as i64, Some(false))?;
        let fallback = plan
            .as_ref()
            .is_some_and(|p| p.fallback == Some(g.index as i64));
        let waiting = pending(c, owner, run_id, g.index as i64)?;
        let message = if left > 0 {
            format!(
                "Hi {}, {} still has {} {} waiting for you in Untl. Open your personal link to finish.",
                g.name,
                title(&run),
                left,
                if left == 1 { "item" } else { "items" }
            )
        } else {
            String::new()
        };
        list.push(json!({
            "token": g.token,
            "name": g.name,
            "done": g.done,
            "total": g.total,
            "finished": left == 0,
            "consent": consent,
            "sent": sent,
            "pending": waiting,
            "fallback": fallback,
            "message": message
        }));
    }
    Ok(json!({
        "plan": plan.as_ref().map(|p| plan_value(p, &run)),
        "guests": list,
        "quietNow": plan.as_ref().is_some_and(|p| quiet(p, time)),
        "reminders": c.query_row(
            "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND delivered_at IS NULL",
            params![owner, run_id],
            |r| r.get::<_, i64>(0),
        )?,
        "delivered": c.query_row(
            "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND delivered_at IS NOT NULL",
            params![owner, run_id],
            |r| r.get::<_, i64>(0),
        )?
    }))
}

fn send(c: &Connection, owner: i64, run_id: &str, time: i64) -> Outcome<Value> {
    let run = db::run(c, owner, run_id)?;
    run.live()?;
    let plan = load_plan(c, owner, run_id)?
        .ok_or_else(|| Error::bad("Set reminder rules first."))?;
    let rows = guests(&run)?;
    let mut created = 0;
    for g in &rows {
        let left = g.total.saturating_sub(g.done);
        if left == 0 {
            continue;
        }
        if consent(c, owner, run_id, g.index as i64)? != Some(true) {
            continue;
        }
        if pending(c, owner, run_id, g.index as i64)? {
            continue;
        }
        let sent = count(c, owner, run_id, g.index as i64, Some(false))?;
        if sent < plan.max_per_person {
            let body = format!(
                "Reminder from {}: you still have {} {} to finish.",
                title(&run),
                left,
                if left == 1 { "item" } else { "items" }
            );
            c.execute(
                "INSERT INTO reminders(owner,run,guest,target,fallback,body,created_at)
                 VALUES(?1,?2,?3,?4,0,?5,?6)",
                params![owner, run_id, g.index as i64, g.index as i64, body, time],
            )?;
            created += 1;
            continue;
        }
        let Some(f) = plan.fallback else {
            continue;
        };
        if f == g.index as i64 || consent(c, owner, run_id, f)? != Some(true) {
            continue;
        }
        if pending(c, owner, run_id, f)? {
            continue;
        }
        if count(c, owner, run_id, f, Some(true))? >= plan.max_per_person {
            continue;
        }
        let already: i64 = c.query_row(
            "SELECT COUNT(*) FROM reminders WHERE owner=? AND run=? AND guest=? AND target=? AND fallback=1",
            params![owner, run_id, f, g.index as i64],
            |r| r.get(0),
        )?;
        if already > 0 {
            continue;
        }
        let body = format!(
            "Reminder: {} still has {} {} in {}. You are the fallback contact.",
            g.name,
            left,
            if left == 1 { "item" } else { "items" },
            title(&run)
        );
        c.execute(
            "INSERT INTO reminders(owner,run,guest,target,fallback,body,created_at)
             VALUES(?1,?2,?3,?4,1,?5,?6)",
            params![owner, run_id, f, g.index as i64, body, time],
        )?;
        created += 1;
    }
    let mut view = owner_view(c, owner, run_id, time)?;
    view["created"] = json!(created);
    Ok(view)
}

fn stop(c: &Connection, owner: i64, run_id: &str) -> Outcome<Value> {
    db::run(c, owner, run_id)?;
    c.execute(
        "DELETE FROM reminders WHERE owner=? AND run=? AND delivered_at IS NULL",
        params![owner, run_id],
    )?;
    c.execute(
        "DELETE FROM reminder_plans WHERE owner=? AND run=?",
        params![owner, run_id],
    )?;
    Ok(json!({"stopped": true}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Consent {
    allow: bool,
}

fn set_consent(c: &Connection, token: &str, allow: bool, time: i64) -> Outcome<Value> {
    let (owner, run, guest) = db::granted(c, token)?;
    c.execute(
        "INSERT INTO reminder_consent(owner,run,guest,allowed,updated_at) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(owner,run,guest) DO UPDATE SET allowed=?4,updated_at=?5",
        params![owner, run.id, guest as i64, allow as i64, time],
    )?;
    if !allow {
        c.execute(
            "DELETE FROM reminders WHERE owner=? AND run=? AND delivered_at IS NULL
             AND (guest=? OR (target=? AND fallback=1))",
            params![owner, run.id, guest as i64, guest as i64],
        )?;
    }
    Ok(json!({"allowed": allow}))
}

/// Adds the reminder state to a guest's own view and hands over at most one
/// pending reminder. Once handed over it is marked delivered, so a reload
/// never shows the same reminder twice.
pub fn attach(
    c: &Connection,
    owner: i64,
    run: &Run,
    guest: usize,
    time: i64,
    view: &mut Value,
) -> Outcome<()> {
    if hosted() {
        return Ok(());
    }
    let Some(plan) = load_plan(c, owner, &run.id)? else {
        return Ok(());
    };
    let allowed = consent(c, owner, &run.id, guest as i64)?;
    let quiet_now = quiet(&plan, time);
    let mut info = json!({
        "planned": true,
        "allowed": allowed,
        "quiet": quiet_now,
        "shown": false
    });
    if allowed == Some(true) && !quiet_now {
        let row: Option<(i64, i64, i64, String)> = c
            .query_row(
                "SELECT id,guest,target,body FROM reminders
                 WHERE owner=? AND run=? AND guest=? AND delivered_at IS NULL
                 ORDER BY id LIMIT 1",
                params![owner, run.id, guest as i64],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((id, _recipient, target, body)) = row {
            let rows = guests(run)?;
            let target_row = rows.iter().find(|g| g.index as i64 == target);
            let target_unfinished =
                target_row.is_some_and(|g| g.done < g.total);
            if target_unfinished {
                c.execute(
                    "UPDATE reminders SET delivered_at=? WHERE id=?",
                    params![time, id],
                )?;
                info["shown"] = json!(true);
                info["id"] = json!(id);
                info["message"] = json!(body);
                info["fallback"] = json!(target != guest as i64);
            } else {
                c.execute("DELETE FROM reminders WHERE id=?", params![id])?;
            }
        }
    }
    view["reminders"] = info;
    Ok(())
}

async fn plan_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<PlanInput>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let owner = api::owner(c, &h)?;
        save_plan(c, owner, &id, input, time).map(Json)
    })
    .await
}

async fn view_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let owner = api::owner(c, &h)?;
        owner_view(c, owner, &id, time).map(Json)
    })
    .await
}

async fn send_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| {
        let owner = api::owner(c, &h)?;
        send(c, owner, &id, time).map(Json)
    })
    .await
}

async fn stop_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| {
        let owner = api::owner(c, &h)?;
        stop(c, owner, &id).map(Json)
    })
    .await
}

async fn consent_route(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Consent>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, time| set_consent(c, &token, input.allow, time).map(Json))
        .await
}

pub fn routes() -> Router<Database> {
    if hosted() {
        return Router::new();
    }
    Router::new()
        .route("/api/runs/{id}/reminders", get(view_route))
        .route("/api/runs/{id}/reminders/plan", post(plan_route))
        .route("/api/runs/{id}/reminders/send", post(send_route))
        .route("/api/runs/{id}/reminders/stop", post(stop_route))
        .route("/api/guest/{token}/reminders/consent", post(consent_route))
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
            "id": "run-r",
            "manifest": {
                "version": 1, "kind": "checkin", "title": "Stock count", "sourceId": "s1",
                "reviewers": ["Sam", "Lee"], "reviewsPerItem": 1, "rubric": [],
                "deadline": 9_999_999_999_999i64, "topN": 1
            },
            "created_at": 1,
            "closed_at": null,
            "reason": null,
            "links": [{"name": "Sam", "token": a}, {"name": "Lee", "token": b}],
            "tasks": [{
                "item": {"id": "i1", "title": "Alpha", "detail": "d1", "team": "T1"},
                "assigned": [], "votes": []
            }],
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
        (c, run, a, b)
    }

    fn plan_for(fallback: Option<String>, max: u32) -> PlanInput {
        PlanInput {
            quiet_start: 0,
            quiet_end: 0,
            max_per_person: max,
            fallback_token: fallback,
        }
    }

    #[test]
    fn reminders_need_consent_never_repeat_obey_limits_and_quiet_hours() {
        let (c, run, a, b) = setup();
        let noon = 12 * 3_600_000;
        let mut view = json!({});
        attach(&c, 1, &run, 0, noon, &mut view).unwrap();
        assert!(view.get("reminders").is_none(), "no plan means no change");

        save_plan(&c, 1, "run-r", plan_for(None, 1), noon).unwrap();
        // Without consent, sending creates nothing.
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 0);

        set_consent(&c, &a, true, noon).unwrap();
        set_consent(&c, &b, true, noon).unwrap();
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 2);

        // The same reminder is shown once, then never again.
        let mut first = json!({});
        attach(&c, 1, &run, 0, noon, &mut first).unwrap();
        assert_eq!(first["reminders"]["shown"], true);
        assert!(first["reminders"]["message"].as_str().unwrap().contains("Stock count"));
        let mut second = json!({});
        attach(&c, 1, &run, 0, noon, &mut second).unwrap();
        assert_eq!(second["reminders"]["shown"], false);

        // The per-person limit blocks a second reminder for Sam, and Lee's
        // still pending reminder is never duplicated.
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 0);

        // Opt-out stops delivery and removes pending reminders.
        set_consent(&c, &a, false, noon).unwrap();
        assert_eq_consent(&c, 1, 0, Some(false));
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 0);

        // Quiet hours hold a reminder until the quiet window ends.
        let quiet_plan = PlanInput {
            quiet_start: 20,
            quiet_end: 8,
            max_per_person: 3,
            fallback_token: None,
        };
        save_plan(&c, 1, "run-r", quiet_plan, noon).unwrap();
        c.execute("DELETE FROM reminders", []).unwrap();
        assert_eq!(send(&c, 1, "run-r", 22 * 3_600_000).unwrap()["created"], 1);
        let mut night = json!({});
        attach(&c, 1, &run, 1, 22 * 3_600_000, &mut night).unwrap();
        assert_eq!(night["reminders"]["shown"], false);
        assert_eq!(night["reminders"]["quiet"], true);
        let mut morning = json!({});
        attach(&c, 1, &run, 1, 9 * 3_600_000, &mut morning).unwrap();
        assert_eq!(morning["reminders"]["shown"], true);

        // Another owner cannot read, plan, send or stop this run's reminders.
        assert!(owner_view(&c, 2, "run-r", noon).is_err());
        assert!(save_plan(&c, 2, "run-r", plan_for(None, 1), noon).is_err());
        assert!(send(&c, 2, "run-r", noon).is_err());
        assert!(stop(&c, 2, "run-r").is_err());
    }

    fn assert_eq_consent(c: &Connection, owner: i64, guest: i64, want: Option<bool>) {
        assert_eq!(consent(c, owner, "run-r", guest).unwrap(), want);
    }

    #[test]
    fn fallback_person_gets_a_handoff_reminder_after_the_limit() {
        let (c, run, a, b) = setup();
        let noon = 12 * 3_600_000;
        save_plan(&c, 1, "run-r", plan_for(Some(b.clone()), 1), noon).unwrap();
        set_consent(&c, &a, true, noon).unwrap();
        set_consent(&c, &b, true, noon).unwrap();
        // Both get their own reminder first.
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 2);
        // Deliver both own reminders so nothing is pending.
        let mut view = json!({});
        attach(&c, 1, &run, 0, noon, &mut view).unwrap();
        assert_eq!(view["reminders"]["shown"], true);
        let mut other = json!({});
        attach(&c, 1, &run, 1, noon, &mut other).unwrap();
        assert_eq!(other["reminders"]["shown"], true);
        // Sam hit the limit, so the fallback person gets one handoff reminder.
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 1);
        let mut handoff = json!({});
        attach(&c, 1, &run, 1, noon, &mut handoff).unwrap();
        assert_eq!(handoff["reminders"]["shown"], true);
        assert_eq!(handoff["reminders"]["fallback"], true);
        assert!(handoff["reminders"]["message"].as_str().unwrap().contains("fallback contact"));
        // The handoff is created once and shown once.
        assert_eq!(send(&c, 1, "run-r", noon).unwrap()["created"], 0);
    }
}
