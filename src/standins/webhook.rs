// One signed webhook per stand-in. The signature covers "<timestamp>.<raw body>",
// so a redelivery or a restarted process lands on the same inbox row.
use super::*;
use axum::{body::Bytes, extract::Path};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

const WINDOW_MS: i64 = 10 * 60 * 1000;
const BODY_LIMIT: usize = 4096;
const SIGNATURE_HEADER: &str = "x-untl-signature";
const TIMESTAMP_HEADER: &str = "x-untl-timestamp";

pub(super) fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS standin_webhooks(
            standin TEXT PRIMARY KEY REFERENCES standins(id),
            secret TEXT NOT NULL, accepted TEXT NOT NULL, created INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS standin_stop_events(
            standin TEXT NOT NULL REFERENCES standins(id), event_id TEXT NOT NULL,
            kind TEXT NOT NULL, created INTEGER NOT NULL,
            PRIMARY KEY(standin,event_id));",
    )?;
    Ok(())
}

pub(super) fn routes() -> Router<Database> {
    Router::new()
        .route("/api/webhooks/{id}", post(receive))
        .route("/api/standins/{id}/webhook", get(status).post(install))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Types {
    types: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delivery {
    #[serde(rename = "type")]
    kind: String,
    event_id: String,
    #[serde(default)]
    instruction: Option<String>,
    #[serde(default)]
    stop: bool,
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> Vec<u8> {
    let mut key = if key.len() > 64 {
        Sha256::digest(key).to_vec()
    } else {
        key.to_vec()
    };
    key.resize(64, 0);
    let mut inner = Sha256::new();
    let mut outer = Sha256::new();
    let (mut ipad, mut opad) = ([0x36u8; 64], [0x5cu8; 64]);
    for (i, byte) in key.iter().enumerate() {
        ipad[i] ^= byte;
        opad[i] ^= byte;
    }
    inner.update(ipad);
    inner.update(message);
    outer.update(opad);
    outer.update(inner.finalize());
    outer.finalize().to_vec()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

fn signature_matches(
    secret: &str,
    timestamp: Option<&str>,
    body: &[u8],
    header: Option<&str>,
) -> bool {
    let Some(stamp) = timestamp else {
        return false;
    };
    let Some(provided) = header.and_then(|h| h.trim().strip_prefix("sha256=")) else {
        return false;
    };
    let Some(provided) = unhex(provided) else {
        return false;
    };
    // Sign "<timestamp>.<raw body>" so a captured request cannot be replayed
    // with a fresh timestamp.
    let mut message = Vec::with_capacity(stamp.len() + 1 + body.len());
    message.extend_from_slice(stamp.as_bytes());
    message.push(b'.');
    message.extend_from_slice(body);
    let expected = hmac_sha256(secret.as_bytes(), &message);
    provided.len() == expected.len() && bool::from(provided.ct_eq(&expected))
}

fn hosted() -> bool {
    std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some()
}

fn clean_types(types: &[String]) -> Outcome<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for value in types {
        let value = value.trim().to_lowercase();
        if value.is_empty() {
            continue;
        }
        label(&value)?;
        if value.len() > 40 || value.contains(',') {
            return Err(Error::bad(
                "Event types are up to 40 characters without commas.",
            ));
        }
        if !out.contains(&value) {
            out.push(value);
        }
    }
    if out.is_empty() || out.len() > 8 {
        return Err(Error::bad("List from one to eight event types."));
    }
    Ok(out)
}

struct Webhook {
    secret: String,
    accepted: Vec<String>,
    created: i64,
}

fn load(conn: &Connection, id: &str) -> Outcome<Option<Webhook>> {
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT secret,accepted,created FROM standin_webhooks WHERE standin=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(row.map(|(secret, accepted, created)| Webhook {
        secret,
        accepted: accepted.split(',').map(str::to_owned).collect(),
        created,
    }))
}

fn install_webhook(
    conn: &Connection,
    user: i64,
    id: &str,
    now: i64,
    types: &[String],
) -> Outcome<Value> {
    let standin = find(conn, user, id)?;
    if hosted() {
        return Err(Error::conflict(
            "Signed webhooks need your own Untl server.",
        ));
    }
    if standin.closed_at.is_some() || standin.spec.deadline <= now {
        return Err(Error::gone());
    }
    let accepted = clean_types(types)?;
    let secret = token();
    conn.execute(
        "INSERT INTO standin_webhooks(standin,secret,accepted,created) VALUES(?,?,?,?)
         ON CONFLICT(standin) DO UPDATE SET secret=excluded.secret,
           accepted=excluded.accepted,created=excluded.created",
        params![id, secret, accepted.join(","), now],
    )?;
    Ok(json!({
        "endpoint": format!("/api/webhooks/{id}"),
        "secret": secret,
        "accepted": accepted,
        "createdAt": now
    }))
}

fn webhook_status(conn: &Connection, user: i64, id: &str) -> Outcome<Value> {
    find(conn, user, id)?;
    if hosted() {
        return Ok(json!({
            "enabled": false,
            "available": false,
            "reason": "Signed webhooks need your own Untl server."
        }));
    }
    Ok(match load(conn, id)? {
        Some(h) => json!({
            "enabled": true,
            "endpoint": format!("/api/webhooks/{id}"),
            "accepted": h.accepted,
            "createdAt": h.created
        }),
        None => json!({"enabled": false}),
    })
}

fn deliver(
    conn: &Connection,
    id: &str,
    now: i64,
    body: &[u8],
    signature: Option<&str>,
    timestamp: Option<&str>,
) -> Outcome<Value> {
    let standin = locate(conn, id)?;
    let webhook = load(conn, id)?.ok_or_else(Error::missing)?;
    if body.len() > BODY_LIMIT {
        return Err(Error::bad("Webhook bodies are limited to 4 KB."));
    }
    if !signature_matches(&webhook.secret, timestamp, body, signature) {
        return Err(Error::forbidden("This webhook signature does not match."));
    }
    let stamp = timestamp
        .and_then(|t| t.trim().parse::<i64>().ok())
        .ok_or_else(|| Error::bad("Send the webhook timestamp in milliseconds."))?;
    if stamp < now.saturating_sub(WINDOW_MS) || stamp > now.saturating_add(WINDOW_MS) {
        return Err(Error::bad(
            "The webhook timestamp is outside the ten minute window.",
        ));
    }
    let input: Delivery = serde_json::from_slice(body)
        .map_err(|_| Error::bad("The webhook body is not a valid event."))?;
    let kind = input.kind.trim().to_lowercase();
    label(&kind)?;
    if !webhook.accepted.contains(&kind) {
        return Err(Error::forbidden(
            "This stand-in's webhook does not accept that event type.",
        ));
    }
    if input.stop {
        return stop_event(conn, &standin, now, &kind, input.event_id.trim());
    }
    let instruction = match input.instruction.as_deref().map(str::trim) {
        Some(text) if !text.is_empty() => text.to_owned(),
        _ => format!("Handle the {kind} webhook event."),
    };
    let work = inbox::enqueue(
        conn,
        &standin,
        now,
        inbox::Offer {
            event_id: input.event_id.trim().to_owned(),
            instruction,
            kind: Some(kind.clone()),
        },
    )?;
    Ok(json!({
        "standin": standin.id,
        "accepted": kind,
        "eventId": work.event_id,
        "status": work.status,
        "job": work.id
    }))
}

fn stop_event(
    conn: &Connection,
    standin: &Standin,
    now: i64,
    kind: &str,
    event: &str,
) -> Outcome<Value> {
    label(event)?;
    let seen: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM standin_stop_events WHERE standin=? AND event_id=?)",
        params![standin.id, event],
        |r| r.get(0),
    )?;
    if seen {
        let current = locate(conn, &standin.id)?;
        return Ok(json!({
            "standin": current.id,
            "accepted": kind,
            "eventId": event,
            "status": current.status,
            "reason": current.reason,
            "duplicate": true
        }));
    }
    if standin.closed_at.is_some() || standin.spec.deadline <= now {
        return Err(Error::gone());
    }
    conn.execute(
        "INSERT INTO standin_stop_events(standin,event_id,kind,created) VALUES(?,?,?,?)",
        params![standin.id, event, kind, now],
    )?;
    conn.execute(
        "UPDATE standins SET closed=?,reason='webhook' WHERE id=? AND closed IS NULL",
        params![now, standin.id],
    )?;
    Ok(json!({
        "standin": standin.id,
        "accepted": kind,
        "eventId": event,
        "status": "retired",
        "reason": "webhook"
    }))
}

async fn install(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Types>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        install_webhook(c, owner(c, &h)?, &id, now, &input.types).map(Json)
    })
    .await
}

async fn status(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, _| webhook_status(c, owner(c, &h)?, &id).map(Json))
        .await
}

async fn receive(
    State(db): State<Database>,
    Path(id): Path<String>,
    h: HeaderMap,
    body: Bytes,
) -> Outcome<Json<Value>> {
    let signature = h
        .get(SIGNATURE_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let timestamp = h
        .get(TIMESTAMP_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    db.transact(move |c, now| {
        deliver(
            c,
            &id,
            now,
            &body,
            signature.as_deref(),
            timestamp.as_deref(),
        )
        .map(Json)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (Connection, Standin, Standin) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1),(2);",
        )
        .unwrap();
        crate::standins::init(&db).unwrap();
        let make = |user, slot: &str| {
            launch(
                &db,
                user,
                100,
                Launch {
                    name: "Review".into(),
                    gap: "Cover outage".into(),
                    slot: slot.into(),
                    deadline: 900_000,
                    goal: 0,
                },
            )
            .unwrap()
        };
        let mine = make(1, "github:acme/web:review");
        let other = make(2, "github:acme/web:review");
        (db, mine, other)
    }
    fn sign(secret: &str, stamp: &str, body: &str) -> String {
        let message = format!("{stamp}.{body}");
        let digest = hmac_sha256(secret.as_bytes(), message.as_bytes());
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        "sha256=".to_owned() + &hex
    }
    fn inbox_count(db: &Connection, id: &str) -> i64 {
        db.query_row(
            "SELECT COUNT(*) FROM standin_inbox WHERE standin=?",
            [id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn a_signed_event_queues_once_and_unrelated_events_are_refused() {
        let (db, s, other) = setup();
        assert!(
            install_webhook(&db, 2, &s.id, 100, &["check".into()]).is_err(),
            "another owner cannot install a webhook"
        );
        let installed = install_webhook(&db, 1, &s.id, 100, &["check".into(), "Stop".into()])
            .unwrap();
        assert!(install_webhook(&db, 1, &s.id, 100, &["a,b".into()]).is_err());
        let secret = installed["secret"].as_str().unwrap().to_owned();
        assert_eq!(installed["accepted"], json!(["check", "stop"]));
        assert!(webhook_status(&db, 1, &s.id).unwrap().get("secret").is_none());
        assert!(webhook_status(&db, 2, &s.id).is_err());
        let body = r#"{"type":"check","eventId":"pr-1"}"#;
        let stamp = "100000";
        assert!(deliver(&db, &s.id, 101_000, body.as_bytes(), None, Some(stamp)).is_err());
        assert!(
            deliver(
                &db,
                &s.id,
                101_000,
                body.as_bytes(),
                Some(&sign(&"0".repeat(64), stamp, body)),
                Some(stamp)
            )
            .is_err()
        );
        assert!(
            deliver(
                &db,
                &s.id,
                101_000,
                body.as_bytes(),
                Some(&sign(&secret, stamp, body)),
                Some("100001")
            )
            .is_err(),
            "the signature is bound to the timestamp"
        );
        assert!(
            deliver(
                &db,
                &s.id,
                700_000,
                body.as_bytes(),
                Some(&sign(&secret, "1000", body)),
                Some("1000")
            )
            .is_err(),
            "a stale timestamp is refused"
        );
        let extreme = i64::MIN.to_string();
        assert!(
            deliver(
                &db,
                &s.id,
                101_000,
                body.as_bytes(),
                Some(&sign(&secret, &extreme, body)),
                Some(&extreme)
            )
            .is_err(),
            "an extreme timestamp is refused without panicking"
        );
        let unrelated = r#"{"type":"push","eventId":"pr-2"}"#;
        let refused = deliver(
            &db,
            &s.id,
            101_000,
            unrelated.as_bytes(),
            Some(&sign(&secret, stamp, unrelated)),
            Some(stamp),
        )
        .unwrap_err();
        assert!(format!("{refused:?}").contains("does not accept that event type"));
        assert_eq!(inbox_count(&db, &s.id), 0);
        let first = deliver(
            &db,
            &s.id,
            101_000,
            body.as_bytes(),
            Some(&sign(&secret, stamp, body)),
            Some(stamp),
        )
        .unwrap();
        assert_eq!(first["status"], "ready");
        assert_eq!(inbox_count(&db, &s.id), 1);
        let again = deliver(
            &db,
            &s.id,
            102_000,
            body.as_bytes(),
            Some(&sign(&secret, "101000", body)),
            Some("101000"),
        )
        .unwrap();
        assert_eq!(again["status"], "ready");
        assert_eq!(inbox_count(&db, &s.id), 1, "a redelivery adds no job");
        assert_eq!(again["eventId"], "pr-1");
        let cross = deliver(
            &db,
            &other.id,
            101_000,
            body.as_bytes(),
            Some(&sign(&secret, stamp, body)),
            Some(stamp),
        );
        assert!(cross.is_err(), "a secret only signs for its own stand-in");
    }

    #[test]
    fn a_restart_keeps_the_inbox_and_a_stop_event_closes_once() {
        let dir = std::env::temp_dir().join(format!("untl-webhook-{}", token()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("db.sqlite");
        let id;
        let secret;
        {
            let db = Connection::open(&path).unwrap();
            db.execute_batch(
                "CREATE TABLE owners(id INTEGER PRIMARY KEY); INSERT INTO owners VALUES(1);",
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
            id = s.id.clone();
            secret = install_webhook(&db, 1, &id, 100, &["check".into(), "quota".into()])
                .unwrap()["secret"]
                .as_str()
                .unwrap()
                .to_owned();
            let body = r#"{"type":"check","eventId":"pr-9"}"#;
            deliver(
                &db,
                &id,
                101_000,
                body.as_bytes(),
                Some(&sign(&secret, "100000", body)),
                Some("100000"),
            )
            .unwrap();
        }
        let db = Connection::open(&path).unwrap();
        crate::standins::init(&db).unwrap();
        let body = r#"{"type":"check","eventId":"pr-9"}"#;
        deliver(
            &db,
            &id,
            101_000,
            body.as_bytes(),
            Some(&sign(&secret, "100000", body)),
            Some("100000"),
        )
        .unwrap();
        assert_eq!(inbox_count(&db, &id), 1, "no second job after restart");
        let stop = r#"{"type":"quota","eventId":"quota-reset-1","stop":true}"#;
        let closed = deliver(
            &db,
            &id,
            101_000,
            stop.as_bytes(),
            Some(&sign(&secret, "100000", stop)),
            Some("100000"),
        )
        .unwrap();
        assert_eq!(closed["status"], "retired");
        assert_eq!(closed["reason"], "webhook");
        let again = deliver(
            &db,
            &id,
            102_000,
            stop.as_bytes(),
            Some(&sign(&secret, "101000", stop)),
            Some("101000"),
        )
        .unwrap();
        assert_eq!(again["duplicate"], true);
        let count: i64 = db
            .query_row("SELECT COUNT(*) FROM standin_stop_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            find(&db, 1, &id).unwrap().reason.as_deref(),
            Some("webhook")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
