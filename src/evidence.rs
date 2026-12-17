//! Synthetic delivery evidence, commitments and sample settlement charges.
//! Local only: hosted request snapshots have no shared durable SQLite, so the
//! routes stay hidden there. Every record belongs to one owner and one app,
//! and deleting the app removes all of it through ON DELETE CASCADE.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use subtle::ConstantTimeEq;

type Reply = Outcome<Json<Value>>;
const TEXT_CAP: usize = 500;
const MAX_SCANS: i64 = 50;
const MAX_COMMITMENTS: i64 = 50;
const MAX_ENTRIES: i64 = 200;
const MAX_CENTS: i64 = 10_000_000;
type ScanRow = (String, String, String, String, i64, i64, i64, String, String);

pub fn init(c: &Connection) -> Outcome<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS evidence_scans(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            source TEXT NOT NULL, observed TEXT NOT NULL, observed_at INTEGER NOT NULL,
            uncertainty INTEGER NOT NULL, consent INTEGER NOT NULL, synthetic INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL, signed TEXT NOT NULL, signature TEXT NOT NULL,
            created INTEGER NOT NULL, review_note TEXT, reviewed_at INTEGER);
         CREATE INDEX IF NOT EXISTS scans_by_app ON evidence_scans(owner, app, created DESC);
         CREATE TABLE IF NOT EXISTS commitments(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            buyer TEXT NOT NULL, performer TEXT NOT NULL, scope TEXT NOT NULL,
            price_cents INTEGER NOT NULL, due_at INTEGER NOT NULL, proof TEXT NOT NULL,
            dispute_rule TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
            buyer_accepted_at INTEGER, performer_accepted_at INTEGER, created INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS commitments_by_app ON commitments(owner, app, created DESC);
         CREATE TABLE IF NOT EXISTS commitment_entries(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            commitment TEXT NOT NULL REFERENCES commitments(id) ON DELETE CASCADE,
            at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, body TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS entries_by_commitment ON commitment_entries(commitment, id);
         CREATE TABLE IF NOT EXISTS evidence_keys(id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS settlements(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            app TEXT NOT NULL REFERENCES custom_apps(id) ON DELETE CASCADE,
            commitment TEXT NOT NULL UNIQUE REFERENCES commitments(id) ON DELETE CASCADE,
            scan TEXT REFERENCES evidence_scans(id) ON DELETE SET NULL,
            outcome TEXT NOT NULL, price_cents INTEGER NOT NULL, charge_cents INTEGER NOT NULL,
            simulated INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    if std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some() {
        return Router::new();
    }
    Router::new()
        .route("/api/evidence", get(list).post(create_scan))
        .route("/api/evidence/{id}/review", post(review))
        .route("/api/commitments", post(create_commitment))
        .route("/api/commitments/{id}/accept", post(accept))
        .route("/api/commitments/{id}/correct", post(correct))
        .route("/api/commitments/{id}/settle", post(settle))
}

fn clean(value: &str, cap: usize, empty: &'static str) -> Outcome<String> {
    let text = value.trim();
    if text.is_empty() {
        return Err(Error::bad(empty));
    }
    if text.chars().count() > cap {
        return Err(Error::bad("Keep this text shorter."));
    }
    Ok(text.to_string())
}

fn money(cents: i64) -> String {
    format!("Simulated ${}.{:02}", cents / 100, cents % 100)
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

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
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

fn database_secret(c: &Connection) -> Outcome<String> {
    if let Some(secret) = c
        .query_row("SELECT secret FROM evidence_keys WHERE id=1", [], |r| r.get(0))
        .optional()?
    {
        return Ok(secret);
    }
    c.execute(
        "INSERT OR IGNORE INTO evidence_keys(id,secret) VALUES(1,?1)",
        [token()],
    )?;
    Ok(c.query_row("SELECT secret FROM evidence_keys WHERE id=1", [], |r| r.get(0))?)
}

fn signature_matches(secret: &str, signed: &str, signature: &str) -> bool {
    let Some(provided) = unhex(signature) else {
        return false;
    };
    let expected = hmac_sha256(secret.as_bytes(), signed.as_bytes());
    provided.len() == expected.len() && bool::from(provided.ct_eq(&expected))
}

fn owns_app(c: &Connection, user: i64, app: &str) -> Outcome<()> {
    let found: Option<i64> = c
        .query_row(
            "SELECT 1 FROM custom_apps WHERE id=?1 AND owner=?2",
            params![app, user],
            |r| r.get(0),
        )
        .optional()?;
    found.map(|_| ()).ok_or_else(Error::missing)
}

fn scan_json(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>(0)?, "appId": r.get::<_, String>(1)?, "appTitle": r.get::<_, String>(2)?,
        "source": r.get::<_, String>(3)?, "observed": r.get::<_, String>(4)?,
        "observedAt": r.get::<_, i64>(5)?, "uncertainty": r.get::<_, i64>(6)?,
        "consent": r.get::<_, i64>(7)? != 0, "synthetic": r.get::<_, i64>(8)? != 0,
        "status": r.get::<_, String>(9)?, "signed": r.get::<_, String>(10)?,
        "signature": r.get::<_, String>(11)?, "createdAt": r.get::<_, i64>(12)?,
        "reviewNote": r.get::<_, Option<String>>(13)?, "reviewedAt": r.get::<_, Option<i64>>(14)?,
    }))
}

const SCAN_SELECT: &str = "SELECT s.id,s.app,a.title,s.source,s.observed,s.observed_at,s.uncertainty,s.consent,
    s.synthetic,s.status,s.signed,s.signature,s.created,s.review_note,s.reviewed_at
    FROM evidence_scans s JOIN custom_apps a ON a.id=s.app";

fn load_scan(c: &Connection, user: i64, id: &str) -> Outcome<Value> {
    c.query_row(
        &format!("{SCAN_SELECT} WHERE s.owner=?1 AND s.id=?2"),
        params![user, id],
        scan_json,
    )
    .optional()?
    .ok_or_else(Error::missing)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ScanInput {
    app: String,
    source: String,
    observed: String,
    #[serde(default)]
    observed_at: Option<i64>,
    uncertainty: i64,
    consent: bool,
}

async fn create_scan(State(db): State<Database>, h: HeaderMap, Json(input): Json<ScanInput>) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        owns_app(c, user, &input.app)?;
        if !matches!(input.source.as_str(), "delivery_scan" | "shelf_evidence" | "provider_refund") {
            return Err(Error::bad("Choose a delivery scan, shelf evidence or provider refund."));
        }
        if !matches!(input.observed.as_str(), "delivered" | "partial" | "missed" | "cancelled") {
            return Err(Error::bad("Choose delivered, partial, missed or cancelled."));
        }
        if !input.consent {
            return Err(Error::bad("Record consent before saving evidence."));
        }
        if !(0..=100).contains(&input.uncertainty) {
            return Err(Error::bad("Uncertainty must be between 0 and 100."));
        }
        let observed_at = input.observed_at.unwrap_or(now);
        if observed_at <= 0 || observed_at > now + 60_000 {
            return Err(Error::bad("Use a real observation time."));
        }
        let count: i64 = c.query_row(
            "SELECT count(*) FROM evidence_scans WHERE owner=?1 AND app=?2",
            params![user, &input.app],
            |r| r.get(0),
        )?;
        if count >= MAX_SCANS {
            return Err(Error::limit("Keep up to 50 evidence scans per app.", "evidence_limit"));
        }
        let conflict: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM evidence_scans WHERE owner=?1 AND app=?2 AND observed<>?3 AND status<>'rejected')",
            params![user, &input.app, &input.observed],
            |r| r.get(0),
        )?;
        let status = if conflict || input.uncertainty >= 60 { "manual_review" } else { "verified" };
        let signed = json!({
            "v": 1, "synthetic": true, "app": input.app, "source": input.source,
            "observed": input.observed, "observedAt": observed_at,
            "uncertainty": input.uncertainty, "consent": true,
        })
        .to_string();
        let secret = database_secret(c)?;
        let signature = hex(&hmac_sha256(secret.as_bytes(), signed.as_bytes()));
        let id = token();
        c.execute(
            "INSERT INTO evidence_scans(id,owner,app,source,observed,observed_at,uncertainty,consent,
             synthetic,status,signed,signature,created) VALUES(?1,?2,?3,?4,?5,?6,?7,1,1,?8,?9,?10,?11)",
            params![id, user, &input.app, &input.source, &input.observed, observed_at,
                input.uncertainty, status, signed, signature, now],
        )?;
        Ok(Json(load_scan(c, user, &id)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewInput {
    accept: bool,
    note: String,
}

async fn review(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<ReviewInput>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let status: Option<String> = c
            .query_row(
                "SELECT status FROM evidence_scans WHERE owner=?1 AND id=?2",
                params![user, &id],
                |r| r.get(0),
            )
            .optional()?;
        let status = status.ok_or_else(Error::missing)?;
        if status != "manual_review" {
            return Err(Error::conflict("Only a scan waiting for manual review can be reviewed."));
        }
        let note = clean(&input.note, 300, "Add a short review note.")?;
        let next = if input.accept { "verified" } else { "rejected" };
        c.execute(
            "UPDATE evidence_scans SET status=?1, review_note=?2, reviewed_at=?3 WHERE owner=?4 AND id=?5",
            params![next, note, now, user, &id],
        )?;
        Ok(Json(load_scan(c, user, &id)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Terms {
    app: String,
    buyer: String,
    performer: String,
    scope: String,
    price_cents: i64,
    due_at: i64,
    proof: String,
    dispute_rule: String,
}

fn clean_terms(input: &Terms, now: i64) -> Outcome<Value> {
    let buyer = clean(&input.buyer, 120, "Add who is buying.")?;
    let performer = clean(&input.performer, 120, "Add who is performing.")?;
    let scope = clean(&input.scope, TEXT_CAP, "Add the agreed scope.")?;
    let proof = clean(&input.proof, TEXT_CAP, "Add what proof is required.")?;
    let dispute_rule = clean(&input.dispute_rule, TEXT_CAP, "Add the dispute rule.")?;
    if !(1..=MAX_CENTS).contains(&input.price_cents) {
        return Err(Error::bad("Use a price between 0.01 and 100000.00."));
    }
    if input.due_at <= 0 || input.due_at > now + 10 * 365 * 86_400_000 {
        return Err(Error::bad("Use a real due time."));
    }
    Ok(json!({
        "buyer": buyer, "performer": performer, "scope": scope, "priceCents": input.price_cents,
        "dueAt": input.due_at, "proof": proof, "disputeRule": dispute_rule,
    }))
}

fn commitment_json(c: &Connection, row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let id: String = row.get(0)?;
    let entries = {
        let mut q = c.prepare(
            "SELECT id,at,kind,actor,body FROM commitment_entries WHERE commitment=?1 ORDER BY id ASC LIMIT 200",
        )?;
        q.query_map([&id], |e| {
            let body: String = e.get(4)?;
            Ok(json!({
                "id": e.get::<_, i64>(0)?, "at": e.get::<_, i64>(1)?,
                "kind": e.get::<_, String>(2)?, "actor": e.get::<_, String>(3)?,
                "body": serde_json::from_str::<Value>(&body).unwrap_or(Value::Null),
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let price: i64 = row.get(6)?;
    Ok(json!({
        "id": id, "appId": row.get::<_, String>(1)?, "appTitle": row.get::<_, String>(2)?,
        "buyer": row.get::<_, String>(3)?, "performer": row.get::<_, String>(4)?,
        "scope": row.get::<_, String>(5)?, "priceCents": price, "priceLabel": money(price),
        "dueAt": row.get::<_, i64>(7)?, "proof": row.get::<_, String>(8)?,
        "disputeRule": row.get::<_, String>(9)?, "status": row.get::<_, String>(10)?,
        "revision": row.get::<_, i64>(11)?,
        "buyerAcceptedAt": row.get::<_, Option<i64>>(12)?,
        "performerAcceptedAt": row.get::<_, Option<i64>>(13)?,
        "createdAt": row.get::<_, i64>(14)?, "entries": entries,
    }))
}

const COMMITMENT_SELECT: &str = "SELECT m.id,m.app,a.title,m.buyer,m.performer,m.scope,m.price_cents,
    m.due_at,m.proof,m.dispute_rule,m.status,m.revision,m.buyer_accepted_at,m.performer_accepted_at,m.created
    FROM commitments m JOIN custom_apps a ON a.id=m.app";

fn load_commitment(c: &Connection, user: i64, id: &str) -> Outcome<Value> {
    let value = c
        .query_row(
            &format!("{COMMITMENT_SELECT} WHERE m.owner=?1 AND m.id=?2"),
            params![user, id],
            |row| commitment_json(c, row),
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    Ok(value)
}

fn append_entry(c: &Connection, commitment: &str, now: i64, kind: &str, actor: &str, body: Value) -> Outcome<()> {
    let count: i64 = c.query_row(
        "SELECT count(*) FROM commitment_entries WHERE commitment=?1",
        [commitment],
        |r| r.get(0),
    )?;
    if kind != "settled" && count >= MAX_ENTRIES {
        return Err(Error::limit("Keep up to 200 history entries per commitment.", "history_limit"));
    }
    c.execute(
        "INSERT INTO commitment_entries(commitment,at,kind,actor,body) VALUES(?1,?2,?3,?4,?5)",
        params![commitment, now, kind, actor, body.to_string()],
    )?;
    Ok(())
}

async fn create_commitment(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Terms>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        owns_app(c, user, &input.app)?;
        let terms = clean_terms(&input, now)?;
        let count: i64 = c.query_row(
            "SELECT count(*) FROM commitments WHERE owner=?1 AND app=?2",
            params![user, &input.app],
            |r| r.get(0),
        )?;
        if count >= MAX_COMMITMENTS {
            return Err(Error::limit("Keep up to 50 commitments per app.", "commitment_limit"));
        }
        let id = token();
        c.execute(
            "INSERT INTO commitments(id,owner,app,buyer,performer,scope,price_cents,due_at,proof,
             dispute_rule,status,revision,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'pending',1,?11)",
            params![id, user, &input.app, terms["buyer"].as_str().unwrap(), terms["performer"].as_str().unwrap(),
                terms["scope"].as_str().unwrap(), input.price_cents, input.due_at,
                terms["proof"].as_str().unwrap(), terms["disputeRule"].as_str().unwrap(), now],
        )?;
        append_entry(c, &id, now, "created", "terms", json!({"revision": 1, "terms": terms}))?;
        Ok(Json(load_commitment(c, user, &id)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AcceptInput {
    side: String,
}

async fn accept(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<AcceptInput>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let row: Option<(String, Option<i64>, Option<i64>, i64)> = c
            .query_row(
                "SELECT status,buyer_accepted_at,performer_accepted_at,revision
                 FROM commitments WHERE owner=?1 AND id=?2",
                params![user, &id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let (_, buyer, performer, revision) = row.ok_or_else(Error::missing)?;
        let (col, already) = match input.side.as_str() {
            "buyer" => ("buyer_accepted_at", buyer),
            "performer" => ("performer_accepted_at", performer),
            _ => return Err(Error::bad("Choose buyer or performer.")),
        };
        if already.is_some() {
            return Err(Error::conflict("This side already accepted these terms."));
        }
        let next = if col == "buyer_accepted_at" {
            (Some(now), performer)
        } else {
            (buyer, Some(now))
        };
        let status = if next.0.is_some() && next.1.is_some() { "active" } else { "pending" };
        c.execute(
            &format!("UPDATE commitments SET {col}=?1, status=?2 WHERE owner=?3 AND id=?4"),
            params![now, status, user, &id],
        )?;
        append_entry(c, &id, now, "accepted", &input.side, json!({"side": input.side, "revision": revision}))?;
        Ok(Json(load_commitment(c, user, &id)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CorrectInput {
    note: String,
    app: String,
    buyer: String,
    performer: String,
    scope: String,
    price_cents: i64,
    due_at: i64,
    proof: String,
    dispute_rule: String,
}

async fn correct(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<CorrectInput>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let row: Option<(String, i64, Option<String>)> = c
            .query_row(
                "SELECT m.app,m.revision,s.id FROM commitments m LEFT JOIN settlements s ON s.commitment=m.id
                 WHERE m.owner=?1 AND m.id=?2",
                params![user, &id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (app, revision, settled) = row.ok_or_else(Error::missing)?;
        if settled.is_some() {
            return Err(Error::conflict("This commitment is settled. Start a new commitment for a correction."));
        }
        if input.app != app {
            return Err(Error::bad("Keep the same app for a correction."));
        }
        let note = clean(&input.note, 300, "Add why these terms are corrected.")?;
        let terms = clean_terms(
            &Terms {
                app: input.app,
                buyer: input.buyer,
                performer: input.performer,
                scope: input.scope,
                price_cents: input.price_cents,
                due_at: input.due_at,
                proof: input.proof,
                dispute_rule: input.dispute_rule,
            },
            now,
        )?;
        let revision = revision + 1;
        c.execute(
            "UPDATE commitments SET buyer=?1, performer=?2, scope=?3, price_cents=?4, due_at=?5,
             proof=?6, dispute_rule=?7, status='pending', revision=?8,
             buyer_accepted_at=NULL, performer_accepted_at=NULL WHERE owner=?9 AND id=?10",
            params![terms["buyer"].as_str().unwrap(), terms["performer"].as_str().unwrap(),
                terms["scope"].as_str().unwrap(), input.price_cents, input.due_at,
                terms["proof"].as_str().unwrap(), terms["disputeRule"].as_str().unwrap(),
                revision, user, &id],
        )?;
        append_entry(c, &id, now, "corrected", "owner", json!({"note": note, "revision": revision, "terms": terms}))?;
        Ok(Json(load_commitment(c, user, &id)?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SettleInput {
    #[serde(default)]
    scan_id: Option<String>,
}

fn settlement_json(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let price: i64 = r.get(4)?;
    let charge: i64 = r.get(5)?;
    Ok(json!({
        "id": r.get::<_, String>(0)?, "commitmentId": r.get::<_, String>(1)?,
        "scanId": r.get::<_, Option<String>>(2)?, "outcome": r.get::<_, String>(3)?,
        "priceCents": price, "priceLabel": money(price),
        "chargeCents": charge, "chargeLabel": money(charge),
        "withheldCents": price - charge, "withheldLabel": money(price - charge),
        "simulated": r.get::<_, i64>(6)? != 0, "createdAt": r.get::<_, i64>(7)?,
    }))
}

async fn settle(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<SettleInput>,
) -> Reply {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let row: Option<(String, String, i64, i64, Option<String>)> = c
            .query_row(
                "SELECT app,status,price_cents,due_at,(SELECT id FROM settlements WHERE commitment=m.id)
                 FROM commitments m WHERE owner=?1 AND id=?2",
                params![user, &id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let (app, status, price, due_at, existing) = row.ok_or_else(Error::missing)?;
        if status != "active" {
            return Err(Error::conflict("Both sides must accept the terms before settlement."));
        }
        if existing.is_some() {
            return Err(Error::conflict("This commitment already has a sample charge."));
        }
        let mut outcome = "missed";
        let mut scan_id = None;
        if let Some(scan) = input.scan_id {
            let found: Option<ScanRow> = c
                .query_row(
                    "SELECT app,status,source,observed,observed_at,uncertainty,consent,signed,signature
                     FROM evidence_scans WHERE owner=?1 AND id=?2",
                    params![user, &scan],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)),
                )
                .optional()?;
            let (scan_app, scan_status, source, observed, observed_at, uncertainty, consent, signed, signature) =
                found.ok_or_else(Error::missing)?;
            if scan_app != app {
                return Err(Error::bad("Choose an evidence scan from the same app."));
            }
            let payload: Value = serde_json::from_str(&signed).unwrap_or(Value::Null);
            let same = payload["app"].as_str() == Some(scan_app.as_str())
                && payload["source"].as_str() == Some(source.as_str())
                && payload["observed"].as_str() == Some(observed.as_str())
                && payload["observedAt"].as_i64() == Some(observed_at)
                && payload["uncertainty"].as_i64() == Some(uncertainty)
                && payload["consent"].as_bool() == Some(consent != 0);
            let secret = database_secret(c)?;
            if !same || !signature_matches(&secret, &signed, &signature) {
                return Err(Error::conflict("This evidence scan failed its signature check and cannot be used."));
            }
            if scan_status == "manual_review" {
                return Err(Error::conflict("Resolve the manual review before settlement."));
            }
            if scan_status == "verified" {
                outcome = match observed.as_str() {
                    "delivered" if observed_at > due_at => "late",
                    "delivered" => "success",
                    "partial" => "partial",
                    "cancelled" => "cancelled",
                    _ => "missed",
                };
            }
            scan_id = Some(scan);
        }
        let charge = match outcome {
            "success" => price,
            "partial" => (price + 1) / 2,
            "late" => price * 90 / 100,
            _ => 0,
        };
        let sid = token();
        c.execute(
            "INSERT INTO settlements(id,owner,app,commitment,scan,outcome,price_cents,charge_cents,simulated,created)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9)",
            params![sid, user, &app, &id, scan_id, outcome, price, charge, now],
        )?;
        let settlement = c.query_row(
            "SELECT id,commitment,scan,outcome,price_cents,charge_cents,simulated,created
             FROM settlements WHERE id=?1",
            [&sid],
            settlement_json,
        )?;
        append_entry(c, &id, now, "settled", "sample", json!({
            "outcome": outcome, "chargeLabel": money(charge), "simulated": true,
        }))?;
        Ok(Json(json!({"settlement": settlement, "commitment": load_commitment(c, user, &id)?})))
    })
    .await
}

async fn list(
    State(db): State<Database>,
    h: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Reply {
    db.transact(move |c, _| {
        let user = owner(c, &h)?;
        let app = query.get("app").map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        if let Some(app) = &app {
            owns_app(c, user, app)?;
        }
        let scans = {
            let mut q = c.prepare(&format!(
                "{SCAN_SELECT} WHERE s.owner=?1 AND (?2 IS NULL OR s.app=?2) ORDER BY s.created DESC LIMIT 100"
            ))?;
            q.query_map(params![user, app], scan_json)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let commitments = {
            let mut q = c.prepare(&format!(
                "{COMMITMENT_SELECT} WHERE m.owner=?1 AND (?2 IS NULL OR m.app=?2) ORDER BY m.created DESC LIMIT 100"
            ))?;
            q.query_map(params![user, app], |row| commitment_json(c, row))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let settlements = {
            let mut q = c.prepare(
                "SELECT s.id,s.commitment,s.scan,s.outcome,s.price_cents,s.charge_cents,s.simulated,s.created
                 FROM settlements s WHERE s.owner=?1 AND (?2 IS NULL OR s.app=?2) ORDER BY s.created DESC LIMIT 100",
            )?;
            q.query_map(params![user, app], settlement_json)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(Json(json!({"scans": scans, "commitments": commitments, "settlements": settlements})))
    })
    .await
}
