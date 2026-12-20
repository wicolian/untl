//! The usage feed for the person who runs a POC: who opened the app, when,
//! and what they did. Untl records it itself, on this server, for every way
//! in: a shared link (the visitor has no name), a connected site (the person
//! signed in with their email) and the app's server functions.
//!
//! Only owners and builders of the app's workspace read it. A record holds the
//! app, the time, who, the kind (open, save, action) and an action label; never
//! a row value or a form input.
use crate::{api::Outcome, db::Database};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Who a shared-link visitor is: the link carries no identity.
pub const LINK_VISITOR: &str = "Link visitor";
/// Opens by the same person within this window count once.
const OPEN_WINDOW_MS: i64 = 30 * 60 * 1000;
/// Records kept per app; the oldest go first.
const KEEP: i64 = 5000;
const FEED: i64 = 200;
const DAY_MS: i64 = 86_400_000;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_usage(
            id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, at INTEGER NOT NULL,
            who TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS app_usage_by_app ON app_usage(app, at);",
    )?;
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Open,
    Save,
    Action,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Open => "open",
            Kind::Save => "save",
            Kind::Action => "action",
        }
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// Record one use of `app`. `label` is a function name for an action.
pub fn record(conn: &Connection, app: &str, who: &str, kind: Kind, label: &str, now: i64) -> Outcome<()> {
    let who = clip(who, 254);
    let label = if kind == Kind::Action { crate::templates::action_label(&clip(label, 64)) } else { String::new() };
    if kind == Kind::Open {
        let recent: Option<i64> = conn
            .query_row(
                "SELECT id FROM app_usage WHERE app=?1 AND who=?2 AND kind='open' AND at>?3 LIMIT 1",
                params![app, who, now - OPEN_WINDOW_MS],
                |r| r.get(0),
            )
            .optional()?;
        if recent.is_some() {
            return Ok(());
        }
    }
    conn.execute(
        "INSERT INTO app_usage(app,at,who,kind,label) VALUES(?1,?2,?3,?4,?5)",
        params![app, now, who, kind.as_str(), label],
    )?;
    conn.execute(
        "DELETE FROM app_usage WHERE app=?1 AND id <= (SELECT id FROM app_usage WHERE app=?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
        params![app, KEEP],
    )?;
    Ok(())
}

/// Record a use through a shared link key, after the request worked. Usage is
/// a side record: a failure here never fails the visitor's request.
pub async fn by_key(db: &Database, key: &str, kind: Kind, label: &str) {
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return;
    }
    let (key, label) = (key.to_owned(), label.to_owned());
    let _ = db
        .transact(move |conn, now| {
            let app: Option<String> = conn
                .query_row("SELECT id FROM custom_apps WHERE access=?1", [&key], |r| r.get(0))
                .optional()?;
            if let Some(app) = app {
                record(conn, &app, LINK_VISITOR, kind, &label, now)?;
            }
            Ok(())
        })
        .await;
}

/// Totals for one app: opens, saves, actions, people and the top actions.
/// "1 person, 3 opens, 2 actions, 0 saves" for a usage summary.
pub fn counts(usage: &Value) -> String {
    let one = |k: &str, a: &str, b: &str| {
        let v = usage[k].as_i64().unwrap_or(0);
        format!("{v} {}", if v == 1 { a } else { b })
    };
    format!(
        "{}, {}, {}, {}",
        one("people", "person", "people"),
        one("opens", "open", "opens"),
        one("actions", "action", "actions"),
        one("saves", "save", "saves")
    )
}

pub fn summary(conn: &Connection, app: &str) -> Outcome<Value> {
    let mut stmt = conn.prepare("SELECT at,who,kind,label FROM app_usage WHERE app=?1 ORDER BY at, id")?;
    let rows = stmt
        .query_map([app], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(totals(&rows))
}

fn totals(rows: &[(i64, String, String, String)]) -> Value {
    let (mut opens, mut saves, mut actions) = (0, 0, 0);
    let mut people: BTreeMap<&str, (i64, i64, i64, i64, i64)> = BTreeMap::new();
    let mut labels: BTreeMap<&str, i64> = BTreeMap::new();
    for (at, who, kind, label) in rows {
        let p = people.entry(who.as_str()).or_insert((0, 0, 0, *at, *at));
        p.3 = p.3.min(*at);
        p.4 = p.4.max(*at);
        match kind.as_str() {
            "open" => {
                opens += 1;
                p.0 += 1;
            }
            "save" => {
                saves += 1;
                p.2 += 1;
            }
            _ => {
                actions += 1;
                p.1 += 1;
                *labels.entry(label.as_str()).or_default() += 1;
            }
        }
    }
    let mut top: Vec<(&str, i64)> = labels.into_iter().collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let mut list: Vec<Value> = people
        .iter()
        .map(|(who, (o, a, s, first, last))| json!({"who": who, "opens": o, "actions": a, "saves": s, "firstAt": first, "lastAt": last}))
        .collect();
    list.sort_by(|a, b| b["lastAt"].as_i64().cmp(&a["lastAt"].as_i64()));
    json!({
        "opens": opens,
        "saves": saves,
        "actions": actions,
        "people": people.len(),
        "peopleList": list,
        "topActions": top.iter().map(|(l, c)| json!({"label": l, "count": c})).collect::<Vec<_>>(),
        "firstAt": rows.first().map(|r| r.0),
        "lastAt": rows.last().map(|r| r.0),
    })
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/usage", get(feed))
        .route("/api/usage/digest", get(digest))
}

/// The feed for one app: the latest events and the totals.
async fn feed(State(db): State<Database>, h: HeaderMap, Path(app): Path<String>) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let owner = crate::crm::builder(conn, &h)?;
        let title: String = conn
            .query_row("SELECT title FROM custom_apps WHERE id=?1 AND owner=?2", params![app, owner], |r| r.get(0))
            .optional()?
            .ok_or_else(crate::api::Error::missing)?;
        let mut stmt = conn.prepare("SELECT at,who,kind,label FROM app_usage WHERE app=?1 ORDER BY at DESC, id DESC LIMIT ?2")?;
        let events = stmt
            .query_map(params![app, FEED], |r| {
                Ok(json!({"at": r.get::<_, i64>(0)?, "who": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "label": r.get::<_, String>(3)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"app": app, "title": title, "summary": summary(conn, &app)?, "events": events})))
    })
    .await
}

#[derive(Deserialize)]
struct Window {
    #[serde(default)]
    days: Option<i64>,
}

/// Weekly digest data: per app, what happened in the last `days` (7 by default).
async fn digest(State(db): State<Database>, h: HeaderMap, Query(window): Query<Window>) -> Outcome<Json<Value>> {
    let days = window.days.unwrap_or(7).clamp(1, 31);
    db.transact(move |conn, now| {
        let owner = crate::crm::builder(conn, &h)?;
        let from = now - days * DAY_MS;
        let mut apps = conn.prepare(
            "SELECT id,title,closed FROM custom_apps WHERE owner=?1 AND (closed IS NULL OR closed>=?2) ORDER BY created DESC LIMIT 200",
        )?;
        let list = apps
            .query_map(params![owner, from], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<i64>>(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut stmt = conn.prepare("SELECT at,who,kind,label FROM app_usage WHERE app=?1 AND at>=?2 ORDER BY at, id")?;
        let mut out = Vec::new();
        let (mut opens, mut actions) = (0, 0);
        for (id, title, closed) in list {
            let rows = stmt
                .query_map(params![id, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let t = totals(&rows);
            opens += t["opens"].as_i64().unwrap_or(0);
            actions += t["actions"].as_i64().unwrap_or(0);
            let deal = crate::crm::deal_of(conn, owner, &id)?;
            out.push(json!({
                "id": id,
                "title": title,
                "status": if closed.is_some() { "closed" } else { "running" },
                "deal": deal,
                "opens": t["opens"],
                "actions": t["actions"],
                "saves": t["saves"],
                "people": t["people"],
                "topActions": t["topActions"],
                "lastAt": t["lastAt"],
            }));
        }
        Ok(Json(json!({"from": from, "to": now, "days": days, "opens": opens, "actions": actions, "apps": out})))
    })
    .await
}
