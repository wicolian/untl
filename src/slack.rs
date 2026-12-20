// Socket Mode runs as a separate process. This endpoint is never routed to Lambda.
// The bot authenticates the event; the owner plane independently checks the binding,
// requester, channel, original data selection, deadline and idempotency key.
use crate::{
    api::{Error, Outcome, owner},
    apps, cloud,
    context::{self, Selection},
    db::Database,
    duration, generator, pairing,
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::post};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use subtle::ConstantTimeEq;
type Reply = Outcome<Json<Value>>;

pub fn init(db: &Connection) -> Outcome<()> {
    pairing::init(db)?;
    crate::slack_front::init(db)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS slack_requests(
 team TEXT NOT NULL, request TEXT NOT NULL, channel TEXT NOT NULL, actor TEXT NOT NULL, owner INTEGER NOT NULL,
 prompt TEXT NOT NULL, selection TEXT NOT NULL, deadline INTEGER NOT NULL, status TEXT NOT NULL, app TEXT, created INTEGER NOT NULL,
 PRIMARY KEY(team,request));
 CREATE TABLE IF NOT EXISTS slack_skill_refs (
 team TEXT NOT NULL, request TEXT NOT NULL, skill TEXT NOT NULL,
 PRIMARY KEY(team,request));")?;
    Ok(())
}
pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/slack", post(bridge))
        .route("/api/slack/pair", post(pair))
        .route("/api/slack/unlink", post(unlink))
        .merge(crate::slack_front::routes())
}
fn secret() -> Option<String> {
    std::env::var("UNTL_SLACK_BRIDGE_KEY")
        .ok()
        .filter(|key| key.len() >= 32)
}
pub fn active() -> bool {
    secret().is_some()
        && std::env::var("UNTL_SLACK_CONNECTED").as_deref() == Ok("1")
        && cloud::origin().is_some()
}
pub fn authorized(h: &HeaderMap) -> bool {
    let Some(saved) = secret() else { return false };
    let Some(given) = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    else {
        return false;
    };
    bool::from(Sha256::digest(saved.as_bytes()).ct_eq(&Sha256::digest(given.as_bytes())))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    selection: Value,
}
async fn pair(State(db): State<Database>, h: HeaderMap, Json(input): Json<Pair>) -> Reply {
    if secret().is_none() {
        return Err(Error::bad("Slack is not configured."));
    }
    db.transact(move |conn, now| {
        let access = crate::members::access(conn, &h)?;
        let selection: Vec<Selection> = serde_json::from_value(input.selection.clone())
            .map_err(|_| Error::bad("Check selected fields."))?;
        context::describe(conn, access.workspace, &selection)?;
        let email: String = conn
            .query_row(
                "SELECT email FROM owners WHERE id=?1",
                [access.user],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();
        pairing::issue_for(conn, access.workspace, &email, input.selection, now).map(Json)
    })
    .await
}
async fn unlink(State(db): State<Database>, h: HeaderMap, Json(_): Json<Value>) -> Reply {
    db.transact(move |conn, _| pairing::unlink(conn, owner(conn, &h)?).map(Json))
        .await
}

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    op: String,
    team: String,
    user: String,
    channel: String,
    request_id: String,
    text: String,
}
// A retry must read the revision seen on the first plan. Pairing only
// determines which fields are permitted, not which revision was reviewed.
#[derive(Serialize, Deserialize)]
struct ReviewedData {
    selection: Value,
    versions: BTreeMap<String, i64>,
}
impl ReviewedData {
    fn capture(db: &Connection, owner: i64, selection: Value) -> Outcome<Self> {
        let fields: Vec<Selection> = serde_json::from_value(selection.clone())?;
        let versions = crate::products::versions(db, owner, &fields)?
            .into_iter()
            .collect();
        Ok(Self {
            selection,
            versions,
        })
    }
    fn read(raw: &str) -> Outcome<Self> {
        let stored: Value = serde_json::from_str(raw)?;
        // Older requests stored a bare selection. They can proceed only if
        // the selected sources are still static.
        if stored.is_array() {
            return Ok(Self {
                selection: stored,
                versions: BTreeMap::new(),
            });
        }
        Ok(serde_json::from_value(stored)?)
    }
}
fn stale_card(e: &Event) -> Value {
    let mut card = response(
        e,
        "failed",
        "The product data changed. Send a new request to review the latest data.",
    );
    card["requiresNewRequest"] = json!(true);
    card
}

enum Next {
    Respond(Value),
    Publish {
        owner: i64,
        prompt: String,
        scope: ReviewedData,
        deadline: i64,
    },
    Existing {
        owner: i64,
        id: String,
    },
}
fn response(e: &Event, status: &str, message: &str) -> Value {
    json!({"requestId":e.request_id,"status":status,"message":message})
}
// Bind the plan to a specific immutable version. Deleting and recreating
// a skill of the same name must never change the code under an approval.
fn named_skill(prompt: &str) -> Outcome<Option<&str>> {
    let Some(prefix) = prompt
        .get(..10)
        .filter(|p| p.eq_ignore_ascii_case("use skill "))
    else {
        return Ok(None);
    };
    let invalid = || Error::bad("Use skill followed by the name in quotes, then a duration.");
    let tail = prompt[prefix.len()..].trim_start();
    let (title, rest) = if let Some(t) = tail.strip_prefix('"') {
        t.split_once('"').ok_or_else(invalid)?
    } else {
        tail.strip_prefix('“')
            .and_then(|t| t.split_once('”'))
            .ok_or_else(invalid)?
    };
    let suffix = rest.trim().to_ascii_lowercase();
    if title.trim().is_empty()
        || !(suffix.is_empty() || suffix.starts_with("for ") || suffix.starts_with("until "))
    {
        return Err(invalid());
    }
    Ok(Some(title.trim()))
}
fn booking(prompt: &str) -> bool {
    let p = prompt.trim().to_ascii_lowercase();
    let Some(rest) = p.strip_prefix("seat booking") else {
        return false;
    };
    if rest.is_empty() || rest.starts_with(" until ") {
        return true;
    }
    let Some(length) = rest.strip_prefix(" for ") else {
        return false;
    };
    let parts = length
        .trim_end_matches(['.', '!', '?'])
        .split_whitespace()
        .collect::<Vec<_>>();
    matches!(parts.as_slice(),[unit] if unit.ends_with(['h','m','d']) && unit[..unit.len()-1].parse::<u32>().is_ok())
        || matches!(
            parts.as_slice(),
            [
                _,
                "minutes"
                    | "minute"
                    | "min"
                    | "mins"
                    | "hour"
                    | "hours"
                    | "hr"
                    | "hrs"
                    | "day"
                    | "days"
                    | "week"
                    | "weeks"
                    | "h"
                    | "m"
                    | "d"
            ]
        )
}
fn plan(
    e: &Event,
    deadline: i64,
    prompt: &str,
    meta: &Value,
    saved: bool,
    fields: &[Selection],
    versions: &BTreeMap<String, i64>,
) -> Value {
    let datasets = meta["datasets"].as_array().into_iter().flatten();
    let labels = datasets
        .zip(fields)
        .map(|(d, selection)| {
            let name = d["name"].as_str().unwrap_or_default();
            let short: String = name.chars().take(24).collect();
            let count = selection.fields.len();
            let plural = if count == 1 { "" } else { "s" };
            let version = versions
                .get(&selection.id)
                .map(|v| format!(", version {v}"))
                .unwrap_or_default();
            format!("{short} ({count} field{plural}{version})")
        })
        .collect::<Vec<_>>();
    let data = if labels.is_empty() {
        "No attached data".to_owned()
    } else {
        labels.join(", ")
    };
    let build = if saved {
        "Run your saved skill without a model call"
    } else if booking(prompt) {
        "Use the saved Seat booking skill"
    } else {
        "Generate with Nexus Auto"
    };
    let delivery = if std::env::var("UNTL_SLACK_PRIVATE_USER").is_ok_and(|v| !v.is_empty()) {
        "Only you receive the link in Slack."
    } else {
        "Approval posts the link in this channel."
    };
    json!({"requestId":e.request_id,"status":"pending","title":"Review app request","message":format!("{build} on AWS. {delivery} Anyone with it can see all selected fields and use this app.\n{data}\n{prompt}"),"deadline":deadline})
}
fn decide(db: &Connection, now: i64, e: &Event) -> Outcome<Next> {
    for s in [&e.team, &e.user, &e.channel, &e.request_id] {
        crate::model::label(s)?
    }
    if e.op == "link" {
        pairing::link(db, &e.team, &e.user, e.text.trim(), now)?;
        return Ok(Next::Respond(response(
            e,
            "linked",
            "Connected to Untl. Use /untl followed by a request.",
        )));
    }
    if !matches!(
        e.op.as_str(),
        "plan" | "approve" | "status" | "close" | "prepare"
    ) {
        return Err(Error::bad("Unknown Slack operation."));
    }
    let (user, selection) = pairing::resolve(db, &e.team, &e.user)?;
    if e.op == "plan" {
        let prompt = e.text.trim();
        if prompt.is_empty() || prompt.chars().count() > 1600 {
            return Err(Error::bad("Use a request up to 1600 characters."));
        }
        let deadline = duration::deadline(prompt, now)?;
        let binding = ReviewedData::capture(db, user, selection.clone())?;
        let inserted=db.execute("INSERT INTO slack_requests(team,request,channel,actor,owner,prompt,selection,deadline,status,created)
   VALUES(?,?,?,?,?,?,?,?,'pending',?) ON CONFLICT(team,request) DO NOTHING",
   params![e.team,e.request_id,e.channel,e.user,user,prompt,serde_json::to_string(&binding)?,deadline,now])?;
        if inserted == 1
            && let Some(name) = named_skill(prompt)?
        {
            let mut lookup = db.prepare(
                "SELECT id FROM skills WHERE owner=? AND title=? COLLATE NOCASE LIMIT 2",
            )?;
            let ids = lookup
                .query_map(params![user, name], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let [skill] = ids.as_slice() else {
                return Err(Error::bad(
                    "Choose a unique saved skill name in your Untl workspace.",
                ));
            };
            db.execute(
                "INSERT INTO slack_skill_refs(team,request,skill) VALUES(?,?,?)",
                params![e.team, e.request_id, skill],
            )?;
        }
    }
    let (status, text, raw, deadline, id, created) = db
        .query_row(
            "SELECT status,prompt,selection,deadline,app,created FROM slack_requests
   WHERE team=? AND request=? AND channel=? AND actor=? AND owner=?",
            params![e.team, e.request_id, e.channel, e.user, user],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    if let Some(id) = id {
        return Ok(Next::Existing { owner: user, id });
    }
    if e.op == "close" || deadline <= now || now - created > 30 * 60_000 {
        db.execute(
            "UPDATE slack_requests SET status='closed',prompt='' WHERE team=? AND request=?",
            params![e.team, e.request_id],
        )?;
        return Ok(Next::Respond(response(e, "closed", "Request closed.")));
    }
    if status == "stale" {
        return Ok(Next::Respond(stale_card(e)));
    }
    if status != "pending" {
        return Ok(Next::Respond(response(
            e,
            &status,
            match status.as_str() {
                "building" => "Deployment in progress.",
                "failed" => "The build failed. Try a new request.",
                "closed" => "Request closed.",
                _ => "Check the workspace.",
            },
        )));
    }
    let reviewed = ReviewedData::read(&raw)?;
    if reviewed.selection != selection {
        return Err(Error::bad(
            "Your selected data changed. Make a new request.",
        ));
    }
    let fields: Vec<Selection> = serde_json::from_value(selection.clone())?;
    let current = crate::products::versions(db, user, &fields)?;
    if reviewed.versions != current.into_iter().collect() {
        db.execute(
            "UPDATE slack_requests SET status='stale',prompt='' WHERE team=? AND request=?",
            params![e.team, e.request_id],
        )?;
        return Ok(Next::Respond(stale_card(e)));
    }
    let meta = context::describe(db, user, &fields)?;
    if e.op == "prepare" {
        return Ok(Next::Respond(
            if booking(&text) || named_skill(&text)?.is_some() {
                json!({"generate":false})
            } else {
                json!({"generate":true,"prompt":text,"selection":selection,"meta":meta})
            },
        ));
    }
    if e.op != "approve" {
        return Ok(Next::Respond(plan(
            e,
            deadline,
            &text,
            &meta,
            named_skill(&text)?.is_some(),
            &fields,
            &reviewed.versions,
        )));
    }
    if cloud::origin().is_none() {
        return Err(Error::bad(
            "Configure the AWS guest runtime before sharing from Slack.",
        ));
    }
    db.execute(
        "UPDATE slack_requests SET status='building' WHERE team=? AND request=?",
        params![e.team, e.request_id],
    )?;
    Ok(Next::Publish {
        owner: user,
        prompt: text,
        scope: reviewed,
        deadline,
    })
}

async fn build(
    db: &Database,
    e: &Event,
    user: i64,
    prompt: String,
    scope: ReviewedData,
    deadline: i64,
) -> Outcome<Value> {
    let selected: Vec<Selection> = serde_json::from_value(scope.selection.clone())?;
    let sel = selected.clone();
    let meta = db
        .transact(move |conn, _| context::describe(conn, user, &sel))
        .await?;
    let (title, html, server, steps) = if named_skill(&prompt)?.is_some() {
        let ev = e.clone();
        let (title, html, server, steps): (String, String, String, Option<String>) = db.transact(move|conn,_|{
            conn.query_row(
                "SELECT s.title,s.html,COALESCE(a.server,''),t.steps FROM skills s LEFT JOIN skill_actions a USING(id)
                 LEFT JOIN skill_steps t USING(id)
                 JOIN slack_skill_refs ON skill=s.id WHERE team=? AND request=? AND owner=?",
                params![ev.team,ev.request_id,user],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))
            ).optional()?.ok_or_else(||Error::bad("That skill is no longer available. Make a new request."))
        }).await?;
        (title, html, server, steps.and_then(|s| serde_json::from_str(&s).ok()))
    } else if booking(&prompt) {
        (
            "Seat booking".into(),
            include_str!("../web/src/starters/booking.html").into(),
            include_str!("../web/src/starters/booking-server.js").into(),
            None,
        )
    } else {
        let draft = if std::env::var("UNTL_SLACK_INVOKE").as_deref() == Ok("1") {
            serde_json::from_str(&e.text).map_err(|_| Error::bad("No approved draft."))?
        } else {
            generator::from_slack(prompt, selected.clone(), meta).await?
        };
        if let Some(receipt) = draft.get("receipt") {
            crate::receipts::record_json(db, user, Some(receipt)).await?;
        }
        let field = |k: &str| draft[k].as_str().unwrap_or_default().to_string();
        (field("title"), field("html"), field("server"), draft.get("steps").cloned())
    };
    let ev = e.clone();
    db.transact(move |conn, _| {
        let (who, still) = pairing::resolve(conn, &ev.team, &ev.user)?;
        if user != who || scope.selection != still {
            return Err(Error::bad("Slack connection changed."));
        }
        let valid: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM slack_requests
             WHERE team=? AND request=? AND status='building')",
            params![ev.team, ev.request_id],
            |r| r.get(0),
        )?;
        if !valid {
            return Err(Error::conflict("Request cancelled."));
        }
        Ok(())
    })
    .await?;
    apps::publish(
        db,
        user,
        apps::Launch {
            checks: None,
            retention_days: None,
            access_plan: None,
            require_sign_in: false,
            share_with: None,
            embed_origin: None,
            custom_domain: false,
            product_versions: Some(scope.versions),
            title,
            html,
            server,
            deadline,
            selection: selected,
            draft_id: None,
            steps,
            ai_limit: None,
            file: None,
            assistant: None,
            embed: None,
            project: None,
        },
    )
    .await
}

fn show(e: &Event, app: Value) -> Value {
    let closed = !app["closedAt"].is_null();
    let mut v = response(
        e,
        if closed { "closed" } else { "live" },
        if closed {
            "Link revoked. Results stay in your Untl workspace."
        } else {
            "Open the app below. Only share with intended participants."
        },
    );
    for k in ["title", "deadline", "version"] {
        v[k] = app[k].clone();
    }
    if !closed
        && let (Some(host), Some(token)) = (app["guestOrigin"].as_str(), app["token"].as_str())
    {
        v["url"] = json!(format!("{host}/a/{token}"))
    }
    v
}
async fn dispatch(db: Database, e: Event) -> Reply {
    let ev = e.clone();
    let next = db.transact(move |conn, now| decide(conn, now, &ev)).await?;
    let out = match next {
        Next::Respond(v) => v,
        Next::Existing { owner, id } => {
            show(&e, apps::status(&db, owner, id, e.op == "close").await?)
        }
        Next::Publish {
            owner,
            prompt,
            scope,
            deadline,
        } => {
            let result = build(&db, &e, owner, prompt, scope, deadline).await;
            let id = result
                .as_ref()
                .ok()
                .and_then(|r| r["id"].as_str())
                .map(str::to_string);
            let ev = e.clone();
            let recorded = db
                .transact(move |conn, _| {
                    let status = if id.is_some() { "live" } else { "failed" };
                    let n = conn.execute(
                        "UPDATE slack_requests SET app=?,status=?,prompt=''
                     WHERE team=? AND request=? AND status='building'",
                        params![id, status, ev.team, ev.request_id],
                    )?;
                    Ok(n == 1)
                })
                .await?;
            if !recorded {
                if let Ok(app) = result
                    && let Some(id) = app["id"].as_str()
                {
                    apps::status(&db, owner, id.into(), true).await?;
                }
                response(&e, "closed", "This request was cancelled.")
            } else {
                match result {
                    Ok(app) => show(&e, app),
                    Err(_) => response(
                        &e,
                        "failed",
                        "Build failed. Check your connection or try a smaller request.",
                    ),
                }
            }
        }
    };
    Ok(Json(out))
}
// The private bot alone can invoke this path. No model key or data rows
// travel between the two services. A plan is resolved again before launch.
async fn hosted_call(e: &Event) -> Outcome<Value> {
    // The relay adds this only for the configured owner and room. It is
    // outside the Slack payload and never accepted from a public HTTP body.
    let mut request = json!({"privateSlack":e});
    if allowed_pilot_channel(e) {
        request["ownerChannel"] = json!(&e.channel);
    }
    let reply = cloud::invoke("untl-studio-v1", request).await?;
    let result: Value = serde_json::from_str(reply["body"].as_str().ok_or_else(Error::internal)?)?;
    match reply["statusCode"].as_u64() {
        Some(200) => Ok(result),
        Some(401 | 404) => Err(Error::bad("Connect Slack in your Untl workspace first.")),
        Some(409) => Err(Error::conflict(
            "The workspace changed. Check status or request a new code.",
        )),
        _ => Err(Error::bad(
            "Check your pairing code or app request and try again.",
        )),
    }
}
async fn hosted(mut e: Event) -> Reply {
    if e.op == "approve" {
        e.op = "prepare".into();
        let plan = hosted_call(&e).await?;
        if plan["status"] == "failed" {
            return Ok(Json(plan));
        }
        if plan["generate"] == true {
            let prompt = plan["prompt"]
                .as_str()
                .ok_or_else(Error::internal)?
                .to_owned();
            let selected = serde_json::from_value(plan["selection"].clone())?;
            e.text = generator::from_slack(prompt, selected, plan["meta"].clone())
                .await?
                .to_string();
        }
        e.op = "approve".into();
    }
    hosted_call(&e).await.map(Json)
}
fn allowed_pilot_channel(e: &Event) -> bool {
    let configured = |key: &str, value: &str| {
        !value.is_empty() && std::env::var(key).is_ok_and(|expected| expected == value)
    };
    e.channel.starts_with('C')
        && e.channel.len() > 1
        && e.channel
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        && configured("UNTL_SLACK_PILOT_CHANNEL", &e.channel)
        && configured("UNTL_SLACK_PRIVATE_USER", &e.user)
        && configured("UNTL_SLACK_TEAM", &e.team)
        && std::env::var("UNTL_SLACK_CHANNEL").is_ok_and(|ch| ch.starts_with('D'))
}

async fn bridge(State(db): State<Database>, h: HeaderMap, Json(e): Json<Event>) -> Reply {
    if !authorized(&h) {
        return Err(Error::missing());
    }
    for (key, actual) in [
        ("UNTL_SLACK_TEAM", &e.team),
        ("UNTL_SLACK_PRIVATE_USER", &e.user),
    ] {
        if std::env::var(key).is_ok_and(|expected| !expected.is_empty() && expected != *actual) {
            return Err(Error::missing());
        }
    }
    if std::env::var("UNTL_SLACK_CHANNEL").is_ok_and(|room| !room.is_empty() && room != e.channel)
        && !allowed_pilot_channel(&e)
    {
        return Err(Error::missing());
    }
    if std::env::var("UNTL_SLACK_HOSTED").as_deref() == Ok("1") {
        return tokio::spawn(hosted(e))
            .await
            .map_err(|_| Error::internal())?;
    }
    // Finish the build and record its result even if the Slack client times out.
    tokio::spawn(dispatch(db, e))
        .await
        .map_err(|_| Error::internal())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(who: &str, op: &str, text: &str) -> Event {
        Event {
            team: "T1".into(),
            user: who.into(),
            channel: "C1".into(),
            request_id: "E1".into(),
            op: op.into(),
            text: text.into(),
        }
    }
    #[test]
    fn pairing_is_one_use_expiring_and_approval_is_bound_to_the_requester_and_channel() {
        let conn = Connection::open_in_memory().unwrap();
        init(&conn).unwrap();
        context::init(&conn).unwrap();
        let t = 1_800_000_000_000;
        let expired = pairing::issue(&conn, 1, json!([]), t - 700_000).unwrap();
        assert!(
            decide(
                &conn,
                t,
                &event("U1", "link", expired["code"].as_str().unwrap())
            )
            .is_err()
        );
        for (owner, who) in [(1, "U1"), (2, "U2")] {
            let code = pairing::issue(&conn, owner, json!([]), t).unwrap();
            let e = event(who, "link", code["code"].as_str().unwrap());
            assert!(decide(&conn, t, &e).is_ok());
            assert!(decide(&conn, t, &e).is_err());
        }
        let Next::Respond(v) =
            decide(&conn, t, &event("U1", "plan", "Build a queue for 2h")).unwrap()
        else {
            panic!()
        };
        assert_eq!(v["status"], "pending");
        assert_eq!(v["deadline"], t + 7_200_000);
        let Next::Respond(same) =
            decide(&conn, t + 300, &event("U1", "plan", "Different request")).unwrap()
        else {
            panic!()
        };
        assert_eq!(v, same);
        for op in ["approve", "close", "status"] {
            assert!(decide(&conn, t, &event("U2", op, "")).is_err());
            let mut bad = event("U1", op, "");
            bad.channel = "C2".into();
            assert!(decide(&conn, t, &bad).is_err());
        }
        let Next::Respond(v) = decide(&conn, t, &event("U1", "close", "")).unwrap() else {
            panic!()
        };
        assert_eq!(v["status"], "closed");
        let Next::Respond(v) = decide(&conn, t, &event("U1", "approve", "")).unwrap() else {
            panic!()
        };
        assert_eq!(v["status"], "closed");
        pairing::unlink(&conn, 1).unwrap();
        assert!(decide(&conn, t, &event("U1", "plan", "new")).is_err());
    }
    #[test]
    fn stop_rule_parses_explicit_duration_and_does_not_misread_headcounts() {
        let t = 1_800_000_000_000;
        for (prompt, mins) in [
            ("for 20 people", 1440),
            ("timer for 2h", 120),
            ("queue for a day", 1440),
            ("for teams for 15 minutes.", 15),
        ] {
            assert_eq!(duration::deadline(prompt, t).unwrap(), t + mins * 60_000);
        }
        for bad in [
            "for 31 days",
            "for 0 hours",
            "until next Christmas",
            "for 9223372036854775807 weeks",
        ] {
            assert!(duration::deadline(bad, t).is_err())
        }
    }
    #[test]
    fn a_product_refresh_requires_a_fresh_request_even_when_the_fields_match() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        context::init(&db).unwrap();
        let t = 1_800_000_000_000;
        let id = crate::model::token();
        db.execute(
            "INSERT INTO products(id,owner,name,spec,digest,expires,feedback,version)
            VALUES(?,1,'Stock','{}',X'00',?,0,1)",
            params![id, t + 60_000],
        )
        .unwrap();
        let refresh = |qty: i64| {
            context::save_dataset(
                &db,
                1,
                json!({"name":"Stock","provider":"product","fields":["qty"],
                "rows":[{"qty":qty}]}),
                t,
                Some(&id),
            )
            .unwrap();
        };
        refresh(18);
        let fields = json!([{"id":id,"fields":["qty"]}]);
        let code = pairing::issue(&db, 1, fields.clone(), t).unwrap();
        decide(&db, t, &event("U1", "link", code["code"].as_str().unwrap())).unwrap();
        let ask = |op: &str, request: &str| {
            let mut e = event("U1", op, "Display the available stock");
            e.request_id = request.into();
            let Next::Respond(v) = decide(&db, t + 1, &e).unwrap() else {
                panic!("Expected a card")
            };
            v
        };
        for request in ["pending", "building", "replayed", "legacy"] {
            assert_eq!(ask("plan", request)["status"], "pending");
        }
        assert_eq!(ask("prepare", "building")["generate"], true);
        db.execute(
            "UPDATE slack_requests SET selection=? WHERE request='legacy'",
            [fields.to_string()],
        )
        .unwrap();
        refresh(23);
        db.execute("UPDATE products SET version=2 WHERE id=?", [&id])
            .unwrap();
        for (op, request) in [
            ("prepare", "pending"),
            ("approve", "building"),
            ("plan", "replayed"),
            ("prepare", "legacy"),
        ] {
            let card = ask(op, request);
            assert_eq!(card["status"], "failed", "{op}");
            assert!(card.get("generate").is_none());
        }
        assert_eq!(ask("plan", "fresh")["status"], "pending");
        assert_eq!(ask("prepare", "fresh")["generate"], true);
    }
}
