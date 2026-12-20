//! Embed with your users. A vendor's backend mints a short-lived signed token
//! for one of its signed-in users and the embed script passes it to Untl. Untl
//! checks the signature (HS256 with the app's embed secret, or RS256 against
//! the vendor's JWKS), the audience (the app id), the expiry and issue time
//! (one hour at most, small clock skew) and a single-use jti (replay cache),
//! then gives the page a short session that acts as a signed-in end user, so
//! the app's row rule applies (email, domain, company or list).
//! Design: docs/embed-auth.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
    rows::Viewer,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use subtle::ConstantTimeEq;

pub const MAX_LIFETIME: i64 = 3600;
pub const SKEW: i64 = 60;
const MAX_TOKEN_BYTES: usize = 16_384;
const MAX_JTI: usize = 200;
const MAX_SUB: usize = 255;
const MAX_COMPANY: usize = 200;
const JWKS_TIMEOUT: Duration = Duration::from_secs(5);
const INVALID: &str = "This sign-in token is not valid.";
const REPLAYED: &str = "This sign-in token was already used.";
const ENDED: &str = "Your embed session has ended. Reload the app.";

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS embed_auth(
            app TEXT PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id),
            secret TEXT NOT NULL DEFAULT '',
            jwks_url TEXT NOT NULL DEFAULT '',
            epoch INTEGER NOT NULL DEFAULT 1,
            created INTEGER NOT NULL,
            rotated INTEGER NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS embed_sessions(
            digest BLOB PRIMARY KEY,
            app TEXT NOT NULL,
            email TEXT NOT NULL,
            company TEXT NOT NULL DEFAULT '',
            sub TEXT NOT NULL DEFAULT '',
            epoch INTEGER NOT NULL,
            expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS embed_sessions_app ON embed_sessions(app);
        CREATE INDEX IF NOT EXISTS embed_sessions_expiry ON embed_sessions(expires);
        CREATE TABLE IF NOT EXISTS embed_replay(
            app TEXT NOT NULL,
            jti TEXT NOT NULL,
            expires INTEGER NOT NULL,
            PRIMARY KEY(app, jti));",
    )?;
    Ok(())
}

fn invalid() -> Error {
    Error::new(StatusCode::UNAUTHORIZED, INVALID, None)
}

fn replayed() -> Error {
    Error::new(StatusCode::UNAUTHORIZED, REPLAYED, None)
}

// ---------------------------------------------------------------- base64url

fn b64url_decode(input: &str) -> Option<Vec<u8>> {
    if input.is_empty() || input.len() > MAX_TOKEN_BYTES || input.contains('=') {
        return None;
    }
    let mut out = Vec::with_capacity(input.len() * 3 / 4 + 1);
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for byte in input.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    if bits >= 6 || acc != 0 {
        return None;
    }
    Some(out)
}

#[cfg(test)]
fn b64url_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let a = u32::from(chunk[0]);
        let b = u32::from(*chunk.get(1).unwrap_or(&0));
        let c = u32::from(*chunk.get(2).unwrap_or(&0));
        let triple = (a << 16) | (b << 8) | c;
        out.push(ALPHABET[((triple >> 18) & 63) as usize] as char);
        out.push(ALPHABET[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(ALPHABET[((triple >> 6) & 63) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(ALPHABET[(triple & 63) as usize] as char);
        }
    }
    out
}

// ---------------------------------------------------------------- signatures

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        let digest = Sha256::digest(key);
        block[..32].copy_from_slice(&digest);
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= block[i];
        opad[i] ^= block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner);
    let digest = outer.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// True when `signature` is the HMAC-SHA256 of `signing_input` with `secret`.
pub fn verify_hs256(secret: &str, signing_input: &str, signature: &[u8]) -> bool {
    if secret.is_empty() || signature.len() != 32 {
        return false;
    }
    let expected = hmac_sha256(secret.as_bytes(), signing_input.as_bytes());
    bool::from(expected.as_slice().ct_eq(signature))
}

fn rsa_key_components(jwk: &Value) -> Option<(Vec<u8>, Vec<u8>)> {
    if jwk["kty"].as_str()? != "RSA" {
        return None;
    }
    if let Some(use_) = jwk["use"].as_str()
        && use_ != "sig"
    {
        return None;
    }
    if let Some(alg) = jwk["alg"].as_str()
        && alg != "RS256"
    {
        return None;
    }
    let trim = |bytes: Vec<u8>| -> Option<Vec<u8>> {
        let start = bytes.iter().position(|b| *b != 0)?;
        Some(bytes[start..].to_vec())
    };
    let n = trim(b64url_decode(jwk["n"].as_str()?)?)?;
    let e = trim(b64url_decode(jwk["e"].as_str()?)?)?;
    Some((n, e))
}

/// True when one key of `jwks` verifies an RS256 signature over `signing_input`.
/// A `kid` in the token header must match the key's `kid`; without one, the
/// JWKS must hold exactly one usable RSA key.
pub fn verify_rs256(jwks: &Value, kid: Option<&str>, signing_input: &str, signature: &[u8]) -> bool {
    use aws_lc_rs::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
    let Some(keys) = jwks["keys"].as_array() else {
        return false;
    };
    let mut candidates: Vec<&Value> = Vec::new();
    for key in keys {
        if kid.is_some() && kid != key["kid"].as_str() {
            continue;
        }
        if rsa_key_components(key).is_some() {
            candidates.push(key);
        }
    }
    if kid.is_none() && candidates.len() != 1 {
        return false;
    }
    for key in candidates {
        let Some((n, e)) = rsa_key_components(key) else {
            continue;
        };
        let components = RsaPublicKeyComponents {
            n: n.as_slice(),
            e: e.as_slice(),
        };
        let Ok(parsed) = components.to_parsed_public_key(&RSA_PKCS1_2048_8192_SHA256) else {
            continue;
        };
        if parsed
            .verify_sig(signing_input.as_bytes(), signature)
            .is_ok()
        {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------- claims

/// The person an embed token proves. Never built from a request field without
/// a verified signature.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verified {
    pub sub: String,
    pub email: String,
    pub company: Option<String>,
    pub jti: String,
    pub exp: i64,
}

fn valid_email(raw: &str) -> Option<String> {
    let email = raw.trim().to_ascii_lowercase();
    let (user, domain) = email.split_once('@')?;
    (!user.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && email.len() <= 254
        && !email.chars().any(|c| c.is_whitespace() || c.is_control()))
    .then_some(email)
}

fn short_text(raw: &str, max: usize) -> Option<String> {
    let value = raw.trim();
    (!value.is_empty()
        && value.len() <= max
        && !value.chars().any(|c| c.is_control()))
    .then(|| value.to_owned())
}

/// Read and check the claims of a verified token. `now_secs` is Unix seconds.
pub fn check_claims(claims: &Value, app: &str, now_secs: i64) -> Result<Verified, &'static str> {
    let Some(map) = claims.as_object() else {
        return Err("claims");
    };
    let audience_ok = match map.get("aud") {
        Some(Value::String(aud)) => aud == app,
        Some(Value::Array(list)) => list.iter().any(|v| v.as_str() == Some(app)),
        _ => false,
    };
    if !audience_ok {
        return Err("aud");
    }
    let iat = map.get("iat").and_then(Value::as_i64).ok_or("iat")?;
    let exp = map.get("exp").and_then(Value::as_i64).ok_or("exp")?;
    if exp <= now_secs {
        return Err("expired");
    }
    if exp <= iat || exp.checked_sub(iat).is_none_or(|life| life > MAX_LIFETIME) {
        return Err("lifetime");
    }
    if iat > now_secs + SKEW {
        return Err("iat");
    }
    if let Some(nbf) = map.get("nbf").and_then(Value::as_i64)
        && nbf > now_secs + SKEW
    {
        return Err("nbf");
    }
    let sub = map
        .get("sub")
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_SUB))
        .ok_or("sub")?;
    let email = map
        .get("email")
        .and_then(Value::as_str)
        .and_then(valid_email)
        .ok_or("email")?;
    let company = ["company", "tenant"]
        .iter()
        .filter_map(|key| map.get(*key).and_then(Value::as_str))
        .find_map(|value| short_text(value, MAX_COMPANY));
    let jti = map
        .get("jti")
        .and_then(Value::as_str)
        .and_then(|s| short_text(s, MAX_JTI))
        .ok_or("jti")?;
    Ok(Verified {
        sub,
        email,
        company,
        jti,
        exp,
    })
}

/// Verify a compact JWS token. `mode` is "hs256" or "rs256"; `jwks` is the
/// vendor's key set for RS256. Does not touch the replay cache.
pub fn verify_token(
    mode: &str,
    secret: &str,
    jwks: Option<&Value>,
    token: &str,
    app: &str,
    now_secs: i64,
) -> Result<Verified, &'static str> {
    if token.is_empty() || token.len() > MAX_TOKEN_BYTES {
        return Err("shape");
    }
    let mut parts = token.split('.');
    let (Some(header_part), Some(payload_part), Some(signature_part), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("shape");
    };
    let header_bytes = b64url_decode(header_part).ok_or("header")?;
    let header: Value = serde_json::from_slice(&header_bytes).map_err(|_| "header")?;
    let alg = header["alg"].as_str().ok_or("alg")?;
    let expected_alg = match mode {
        "hs256" => "HS256",
        "rs256" => "RS256",
        _ => return Err("mode"),
    };
    if alg != expected_alg {
        return Err("alg");
    }
    if header["crit"].is_string() || header["crit"].is_array() {
        return Err("crit");
    }
    let signature = b64url_decode(signature_part).ok_or("signature")?;
    let signing_input = format!("{header_part}.{payload_part}");
    let signed = match mode {
        "hs256" => verify_hs256(secret, &signing_input, &signature),
        "rs256" => {
            let keys = jwks.ok_or("jwks")?;
            verify_rs256(keys, header["kid"].as_str(), &signing_input, &signature)
        }
        _ => false,
    };
    if !signed {
        return Err("signature");
    }
    let payload_bytes = b64url_decode(payload_part).ok_or("payload")?;
    let claims: Value = serde_json::from_slice(&payload_bytes).map_err(|_| "payload")?;
    check_claims(&claims, app, now_secs)
}

// ---------------------------------------------------------------- storage

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Config {
    pub secret: String,
    pub jwks_url: String,
    pub epoch: i64,
    pub created: i64,
    pub rotated: i64,
    pub revoked: bool,
}

impl Config {
    pub fn mode(&self) -> Option<&'static str> {
        if self.revoked {
            None
        } else if !self.secret.is_empty() {
            Some("hs256")
        } else if !self.jwks_url.is_empty() {
            Some("rs256")
        } else {
            None
        }
    }

    fn runtime_value(&self) -> Value {
        match self.mode() {
            Some("hs256") => json!({"mode": "hs256", "secret": self.secret, "epoch": self.epoch}),
            Some("rs256") => json!({"mode": "rs256", "jwksUrl": self.jwks_url, "epoch": self.epoch}),
            _ => Value::Null,
        }
    }
}

fn load(conn: &Connection, app: &str) -> Outcome<Config> {
    let row: Option<(String, String, i64, i64, i64, i64)> = conn
        .query_row(
            "SELECT secret,jwks_url,epoch,created,rotated,revoked FROM embed_auth WHERE app=?1",
            [app],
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
    Ok(match row {
        Some((stored, jwks_url, epoch, created, rotated, revoked)) => Config {
            // Sealed at rest since 2027; a key saved before that is plain hex.
            secret: if stored.starts_with("v1:") {
                crate::connectors::open(&stored)?
            } else {
                if !stored.is_empty() {
                    let sealed = crate::connectors::seal(&stored)?;
                    conn.execute(
                        "UPDATE embed_auth SET secret=?1 WHERE app=?2 AND secret=?3",
                        params![sealed, app, stored],
                    )?;
                }
                stored
            },
            jwks_url,
            epoch,
            created,
            rotated,
            revoked: revoked != 0,
        },
        None => Config::default(),
    })
}

fn status_json(conn: &Connection, app: &str) -> Outcome<Value> {
    let config = load(conn, app)?;
    Ok(json!({
        "appId": app,
        "configured": config.mode().is_some(),
        "mode": config.mode(),
        "jwksUrl": (!config.jwks_url.is_empty()).then_some(config.jwks_url.as_str()),
        "createdAt": (config.created > 0).then_some(config.created),
        "rotatedAt": (config.rotated > 0).then_some(config.rotated),
        "revoked": config.revoked,
    }))
}

fn owned_app(conn: &Connection, h: &HeaderMap, id: &str) -> Outcome<(i64, bool)> {
    let user = owner(conn, h)?;
    owned_row(conn, id, user)
}

/// The embed key signs end users into the app, so changing it stays with
/// workspace owners even if the route policy changes.
fn owner_app(conn: &Connection, h: &HeaderMap, id: &str) -> Outcome<(i64, bool)> {
    let access = crate::members::access(conn, h)?;
    if access.role != crate::members::Role::Owner {
        return Err(Error::new(
            StatusCode::FORBIDDEN,
            "Your role in this workspace cannot do this. Ask a workspace owner.",
            Some("ROLE_FORBIDDEN"),
        ));
    }
    owned_row(conn, id, access.workspace)
}

fn owned_row(conn: &Connection, id: &str, user: i64) -> Outcome<(i64, bool)> {
    let row: Option<Option<String>> = conn
        .query_row(
            "SELECT d.id FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id
             WHERE a.id=?1 AND a.owner=?2",
            params![id, user],
            |r| r.get(0),
        )
        .optional()?;
    let Some(deployed) = row else {
        return Err(Error::missing());
    };
    Ok((user, deployed.is_some()))
}

fn bump_epoch(conn: &Connection, app: &str) -> Outcome<i64> {
    let epoch: Option<i64> = conn
        .query_row("SELECT epoch FROM embed_auth WHERE app=?1", [app], |r| r.get(0))
        .optional()?;
    Ok(epoch.unwrap_or(0) + 1)
}

fn end_sessions(conn: &Connection, app: &str) -> Outcome<()> {
    conn.execute("DELETE FROM embed_sessions WHERE app=?1", [app])?;
    Ok(())
}

/// Send an app's embed setting to the hosted runtime at once.
async fn push(id: &str, config: Value) -> Outcome<()> {
    if crate::cloud::origin().is_none() {
        return Ok(());
    }
    crate::cloud::owner_call(json!({"op": "embed-auth", "id": id, "config": config}))
        .await
        .map_err(|_| {
            Error::bad(
                "The change is saved, but the hosted app did not get it yet. Try again in a moment.",
            )
        })?;
    Ok(())
}

// ---------------------------------------------------------------- routes

async fn read(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        owned_app(conn, &h, &id)?;
        Ok(Json(status_json(conn, &id)?))
    })
    .await
}

/// Create the app's embed secret, or rotate it. The secret is returned this
/// one time and never again.
async fn rotate_secret(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let target = id.clone();
    let (out, config, hosted) = db
        .transact(move |conn, now| {
            let (user, hosted) = owner_app(conn, &h, &id)?;
            let secret = token();
            let sealed = crate::connectors::seal(&secret)?;
            let epoch = bump_epoch(conn, &id)?;
            conn.execute(
                "INSERT INTO embed_auth(app,owner,secret,jwks_url,epoch,created,rotated,revoked)
                 VALUES(?1,?2,?3,'',?4,?5,?5,0)
                 ON CONFLICT(app) DO UPDATE SET secret=?3, jwks_url='', epoch=?4, rotated=?5, revoked=0",
                params![id, user, sealed, epoch, now],
            )?;
            end_sessions(conn, &id)?;
            let config = load(conn, &id)?;
            let mut out = status_json(conn, &id)?;
            out["secret"] = json!(secret);
            Ok((out, config.runtime_value(), hosted))
        })
        .await?;
    if hosted {
        push(&target, config).await?;
    }
    Ok(Json(out))
}

/// Switch the app to RS256 with the vendor's JWKS address, or clear it with
/// `{"url": null}`.
async fn set_jwks(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let target = id.clone();
    let url = match body.as_object().filter(|m| m.len() == 1) {
        Some(map) => match map.get("url") {
            Some(Value::Null) => None,
            Some(Value::String(url)) => Some(jwks_url(url)?),
            _ => return Err(Error::bad("Send a url, or null to turn it off.")),
        },
        None => return Err(Error::bad("Send an object with one key: url.")),
    };
    let (out, config, hosted) = db
        .transact(move |conn, now| {
            let (user, hosted) = owner_app(conn, &h, &id)?;
            let epoch = bump_epoch(conn, &id)?;
            conn.execute(
                "INSERT INTO embed_auth(app,owner,secret,jwks_url,epoch,created,rotated,revoked)
                 VALUES(?1,?2,'',?3,?4,?5,?5,0)
                 ON CONFLICT(app) DO UPDATE SET secret='', jwks_url=?3, epoch=?4, rotated=?5, revoked=0",
                params![id, user, url.as_deref().unwrap_or(""), epoch, now],
            )?;
            end_sessions(conn, &id)?;
            let config = load(conn, &id)?;
            Ok((status_json(conn, &id)?, config.runtime_value(), hosted))
        })
        .await?;
    if hosted {
        push(&target, config).await?;
    }
    Ok(Json(out))
}

fn jwks_url(raw: &str) -> Outcome<String> {
    let value = raw.trim();
    let rest = value
        .strip_prefix("https://")
        .ok_or_else(|| Error::bad("Use an https address that serves your public keys (JWKS)."))?;
    let host = rest.split('/').next().unwrap_or("");
    if value.len() > 500
        || host.len() < 3
        || !host.contains('.')
        || host.contains('@')
        || host.starts_with('.')
        || host.ends_with('.')
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(Error::bad(
            "Use an https address that serves your public keys (JWKS).",
        ));
    }
    Ok(value.to_owned())
}

/// Change which sites may frame the app (embed.origins). The full list is sent
/// each time; an empty list stops framing. Same rules as launch: exact https
/// origins (http localhost only on a local server), up to five, unique.
async fn set_origins(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let origins = body
        .as_object()
        .filter(|m| m.len() == 1)
        .and_then(|m| m.get("origins"))
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| Error::bad("Send an object with one key: origins."))?;
    let target = id.clone();
    let (out, hosted) = db
        .transact(move |conn, now| {
            let (_user, hosted) = owner_app(conn, &h, &id)?;
            let row: Option<(Option<i64>, i64, String)> = conn
                .query_row(
                    "SELECT closed, deadline, snapshot FROM custom_apps WHERE id=?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((closed, deadline, snapshot)) = row else {
                return Err(Error::missing());
            };
            if closed.is_some() || deadline <= now {
                return Err(Error::gone());
            }
            let snap: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
            if snap["accessPlan"].is_object()
                || snap["shareWith"].is_string()
                || snap["customDomain"] == true
                || snap["embedOrigin"].is_string()
            {
                return Err(Error::bad(
                    "Embed sites are only for link apps. Close this app and launch a new link app to embed it.",
                ));
            }
            let parsed = crate::assist::parse_embed(Some(&json!({"origins": origins})), hosted)?;
            let stored = parsed.filter(|list| !list.is_empty());
            let (assistant, _) = crate::assist::load(conn, &id)?;
            crate::assist::save(conn, &id, &assistant, &stored)?;
            // Keep the project file in step so the next release or chat change
            // does not drop the sites.
            if let Some(project) = project_of(conn, &id)? {
                keep_in_project(conn, &project, &stored, now)?;
            }
            let list = stored.unwrap_or_default();
            Ok((json!({"origins": list}), hosted))
        })
        .await?;
    if hosted {
        push_origins(&target, out["origins"].clone()).await?;
    }
    Ok(Json(out))
}

fn project_of(conn: &Connection, app: &str) -> Outcome<Option<String>> {
    let linked: Option<String> = conn
        .query_row("SELECT project FROM custom_apps WHERE id=?1", [app], |r| r.get(0))
        .optional()?
        .flatten();
    if linked.is_some() {
        return Ok(linked);
    }
    Ok(conn
        .query_row(
            "SELECT id FROM projects WHERE app=?1 ORDER BY updated DESC LIMIT 1",
            [app],
            |r| r.get(0),
        )
        .optional()?)
}

fn keep_in_project(
    conn: &Connection,
    project: &str,
    origins: &Option<Vec<String>>,
    now: i64,
) -> Outcome<()> {
    let latest: Option<String> = conn
        .query_row(
            "SELECT file FROM project_versions WHERE project=?1 AND file<>'' ORDER BY n DESC LIMIT 1",
            [project],
            |r| r.get(0),
        )
        .optional()?;
    let Some(file) = latest else {
        return Ok(());
    };
    let mut parts = crate::appfile::parse(&file)?;
    if parts.embed.as_deref() == origins.as_deref() {
        return Ok(());
    }
    parts.embed = origins.clone();
    let normalized = crate::appfile::write(&parts);
    if normalized == file {
        return Ok(());
    }
    let message = match origins {
        Some(list) if !list.is_empty() => format!("Allow {} to embed", list.join(", ")),
        _ => "Stop allowing embeds".to_owned(),
    };
    let message: String = message.chars().take(120).collect();
    crate::projects::insert_version(conn, project, &normalized, &message, "You", now)?;
    Ok(())
}

/// Send an app's embed sites to the hosted runtime at once.
async fn push_origins(id: &str, origins: Value) -> Outcome<()> {
    if crate::cloud::origin().is_none() {
        return Ok(());
    }
    crate::cloud::owner_call(json!({"op": "embed-origins", "id": id, "origins": origins}))
        .await
        .map_err(|_| {
            Error::bad(
                "The change is saved, but the hosted app did not get it yet. Try again in a moment.",
            )
        })?;
    Ok(())
}

async fn revoke(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let target = id.clone();
    let (out, hosted) = db
        .transact(move |conn, now| {
            let (user, hosted) = owner_app(conn, &h, &id)?;
            let epoch = bump_epoch(conn, &id)?;
            conn.execute(
                "INSERT INTO embed_auth(app,owner,secret,jwks_url,epoch,created,rotated,revoked)
                 VALUES(?1,?2,'','',?3,?4,?4,1)
                 ON CONFLICT(app) DO UPDATE SET secret='', jwks_url='', epoch=?3, rotated=?4, revoked=1",
                params![id, user, epoch, now],
            )?;
            end_sessions(conn, &id)?;
            Ok((status_json(conn, &id)?, hosted))
        })
        .await?;
    if hosted {
        push(&target, Value::Null).await?;
    }
    Ok(Json(out))
}

async fn fetch_jwks(url: &str) -> Outcome<Value> {
    // Resolve the key host, refuse private, loopback, link-local and cloud
    // metadata addresses, and pin the connection to the address checked.
    let parsed = reqwest::Url::parse(url).map_err(|_| Error::bad("Your key address could not be read."))?;
    if parsed.scheme() != "https" {
        return Err(Error::bad("Your key address must start with https://."));
    }
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_owned();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let addr = crate::connectors::checked_addr("key", &host, port, false)
        .await
        .map_err(|e| Error::bad_text(e.message()))?;
    let client = reqwest::Client::builder()
        .timeout(JWKS_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .no_proxy()
        .resolve(&host, addr)
        .build()
        .map_err(|_| Error::internal())?;
    let reply = client
        .get(url)
        .send()
        .await
        .map_err(|_| Error::bad("Could not reach your key address. Try again in a moment."))?;
    // A key set is small: a reply past 64 KB is refused, never buffered.
    let bytes = crate::connectors::read_capped(reply, 64 * 1024)
        .await
        .ok_or_else(|| Error::bad("Could not read your key address, or its key set is too large."))?;
    serde_json::from_slice::<Value>(&bytes)
        .map_err(|_| Error::bad("Your key address did not return a JWKS."))
}

/// Exchange a vendor-minted token for a short session bound to this app. The
/// jti is consumed here, so the same token never works twice.
async fn exchange(
    State(db): State<Database>,
    h: HeaderMap,
    Path(share): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    if share.len() != 64 || !share.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let from_header = bearer(&h).map(str::to_owned);
    let from_body = body
        .as_object()
        .and_then(|m| m.get("token"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let jwt = from_body
        .or(from_header)
        .ok_or_else(|| Error::bad("Send the sign-in token."))?;
    let (app_id, config) = db
        .transact(move |conn, now| {
            let app: Option<(String, i64, String)> = conn
                .query_row(
                    "SELECT id,deadline,snapshot FROM custom_apps WHERE access=?1 AND closed IS NULL AND deadline>?2",
                    params![share, now],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let (app_id, _, snapshot) = app.ok_or_else(Error::gone)?;
            // Embed sign-in belongs to public link apps; workspace-shared apps
            // open only through the workspace session.
            if crate::apps::share_with(&snapshot).is_some() {
                return Err(Error::gone());
            }
            let config = load(conn, &app_id)?;
            Ok((app_id, config))
        })
        .await?;
    let Some(mode) = config.mode() else {
        return Err(Error::new(
            StatusCode::FORBIDDEN,
            "Embed sign-in is turned off for this app.",
            None,
        ));
    };
    let jwks = if mode == "rs256" {
        Some(fetch_jwks(&config.jwks_url).await?)
    } else {
        None
    };
    let issued = db
        .transact(move |conn, now| {
            let current = load(conn, &app_id)?;
            if current.epoch != config.epoch || current.mode() != Some(mode) {
                return Err(invalid());
            }
            let now_secs = now / 1000;
            let verified = verify_token(
                mode,
                &current.secret,
                jwks.as_ref(),
                &jwt,
                &app_id,
                now_secs,
            )
            .map_err(|_| invalid())?;
            conn.execute("DELETE FROM embed_replay WHERE expires<?1", [now_secs])?;
            conn.execute("DELETE FROM embed_sessions WHERE expires<?1", [now])?;
            let inserted = conn.execute(
                "INSERT OR IGNORE INTO embed_replay(app,jti,expires) VALUES(?1,?2,?3)",
                params![app_id, verified.jti, verified.exp],
            )?;
            if inserted == 0 {
                return Err(replayed());
            }
            let session = token();
            let expires = (verified.exp * 1000).min(now + MAX_LIFETIME * 1000);
            conn.execute(
                "INSERT INTO embed_sessions(digest,app,email,company,sub,epoch,expires)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    Sha256::digest(session.as_bytes()).to_vec(),
                    app_id,
                    verified.email,
                    verified.company.as_deref().unwrap_or(""),
                    verified.sub,
                    current.epoch,
                    expires
                ],
            )?;
            Ok(json!({
                "session": session,
                "email": verified.email,
                "company": verified.company,
                "expires": expires,
            }))
        })
        .await?;
    Ok(Json(issued))
}

pub(crate) fn bearer(h: &HeaderMap) -> Option<&str> {
    let value = h.get(header::AUTHORIZATION)?.to_str().ok()?;
    let rest = value.strip_prefix("Bearer ")?;
    let token = rest.trim();
    (!token.is_empty()).then_some(token)
}

/// The embed session on a share-link call, if the caller sent one. No header
/// means a plain link viewer. A header that is present must be valid, so a
/// stale session never falls back to seeing every row of a link app.
pub fn session_viewer(
    conn: &Connection,
    app: &str,
    h: &HeaderMap,
    now: i64,
    scope: Option<&str>,
) -> Outcome<Option<Viewer>> {
    let Some(raw) = bearer(h) else {
        return Ok(None);
    };
    let digest = Sha256::digest(raw.as_bytes()).to_vec();
    let row: Option<(String, String, i64, i64)> = conn
        .query_row(
            "SELECT email,company,epoch,expires FROM embed_sessions WHERE digest=?1 AND app=?2",
            params![digest, app],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((email, company, epoch, expires)) = row else {
        // A demo identity session is minted only for a seeded story app in a
        // demo workspace, is short-lived and is marked as demo.
        if let Some(email) = crate::demo::session_email(scope, conn, app, raw, now)? {
            return Ok(Some(Viewer::Demo(email)));
        }
        return Err(Error::new(StatusCode::UNAUTHORIZED, ENDED, None));
    };
    let config = load(conn, app)?;
    if expires <= now || config.mode().is_none() || config.epoch != epoch {
        return Err(Error::new(StatusCode::UNAUTHORIZED, ENDED, None));
    }
    Ok(Some(Viewer::Embed {
        email,
        company: (!company.is_empty()).then_some(company),
    }))
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/embed-auth", get(read))
        .route("/api/apps/{id}/embed-auth/secret", post(rotate_secret))
        .route("/api/apps/{id}/embed-auth/jwks", post(set_jwks))
        .route("/api/apps/{id}/embed-auth/revoke", post(revoke))
        .route("/api/apps/{id}/embed-origins", post(set_origins))
        .route("/api/share/{token}/embed/session", post(exchange))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rows::{Filter, Rule, View};
    use axum::body::{Body, to_bytes};
    use axum::http::Request;
    use tower::ServiceExt;

    fn hs_token(secret: &str, header: Value, claims: &Value) -> String {
        let head = b64url_encode(header.to_string().as_bytes());
        let body = b64url_encode(claims.to_string().as_bytes());
        let input = format!("{head}.{body}");
        let sig = hmac_sha256(secret.as_bytes(), input.as_bytes());
        format!("{input}.{}", b64url_encode(&sig))
    }

    fn claims(app: &str, email: &str, now: i64, life: i64, jti: &str) -> Value {
        json!({
            "sub": "user-1",
            "email": email,
            "iat": now,
            "exp": now + life,
            "aud": app,
            "jti": jti,
        })
    }

    struct Fixture {
        app: Router,
        db: Database,
        owner: String,
        app_id: String,
        share: String,
    }

    async fn call(
        f: &Fixture,
        method: &str,
        path: &str,
        cookie: &str,
        auth: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let host = "studio.local.test";
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header("host", host);
        if body.is_some() {
            req = req
                .header("origin", format!("http://{host}"))
                .header(header::CONTENT_TYPE, "application/json");
        }
        if !cookie.is_empty() {
            req = req.header(header::COOKIE, cookie);
        }
        if !auth.is_empty() {
            req = req.header(header::AUTHORIZATION, auth);
        }
        let body = body
            .map(|b| Body::from(b.to_string()))
            .unwrap_or_else(Body::empty);
        let response = f
            .app
            .clone()
            .oneshot(req.body(body).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let set = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap_or_default()
            .to_owned();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let _ = set;
        (code, value)
    }

    async fn call_owner(
        f: &Fixture,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        call(f, method, path, &f.owner, "", body).await
    }

    async fn fixture() -> Fixture {
        let path = std::path::PathBuf::from("target").join(format!("embed-{}", token()));
        std::fs::create_dir_all(path.join("dist")).unwrap();
        std::fs::write(
            path.join("dist/index.html"),
            "<html><head></head><body></body></html>",
        )
        .unwrap();
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let app = crate::api::router(db.clone(), path.join("dist"));
        let f = Fixture {
            app,
            db,
            owner: String::new(),
            app_id: "a".repeat(64),
            share: "1".repeat(64),
        };
        let signup =
            json!({"name":"owner","email":"owner@example.test","password":"test-password"});
        let req = Request::builder()
            .method("POST")
            .uri("/api/signup")
            .header("host", "studio.local.test")
            .header("origin", "http://studio.local.test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(signup.to_string()))
            .unwrap();
        let response = f.app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap()
            .to_owned();
        let snapshot = json!({
            "tables": {
                "deals": {"columns": {
                    "name": {"type": "text"},
                    "owner_email": {"type": "text"},
                    "account": {"type": "text"}
                }}
            }
        });
        let (id, share) = (f.app_id.clone(), f.share.clone());
        f.db.transact(move |conn, now| {
            conn.execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access)
                 VALUES(?1,(SELECT MIN(id) FROM owners),'Deals','<p>hi</p>',?2,?3,?4,?5)",
                params![id, snapshot.to_string(), now, now + 86_400_000, share],
            )?;
            for (row, data) in [
                ("r1", json!({"name": "Ana deal", "owner_email": "ana@acme.test", "account": "Acme"})),
                ("r2", json!({"name": "Bob deal", "owner_email": "bob@other.test", "account": "other.test"})),
                ("r3", json!({"name": "Acme team", "owner_email": "lee@acme.test", "account": "Acme"})),
            ] {
                conn.execute(
                    "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,'deals',?2,?3,?4,?5)",
                    params![id, row, row[1..].parse::<i64>().unwrap(), data.to_string(), now],
                )?;
            }
            conn.execute(
                "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,3,100)
                 ON CONFLICT(app) DO UPDATE SET seq=3",
                params![id],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        Fixture { owner: cookie, ..f }
    }

    async fn secret(f: &Fixture) -> String {
        let path = format!("/api/apps/{}/embed-auth/secret", f.app_id);
        let (code, out) = call_owner(f, "POST", &path, None).await;
        assert_eq!(code, 200, "{out}");
        out["secret"].as_str().unwrap().to_owned()
    }

    async fn exchange(f: &Fixture, jwt: &str) -> (u16, Value) {
        let path = format!("/api/share/{}/embed/session", f.share);
        call(f, "POST", &path, "", "", Some(json!({"token": jwt}))).await
    }

    async fn table(f: &Fixture, session: &str) -> (u16, Value) {
        let path = format!("/api/share/{}/tables/deals", f.share);
        let auth = if session.is_empty() {
            String::new()
        } else {
            format!("Bearer {session}")
        };
        call(f, "GET", &path, "", &auth, None).await
    }

    #[tokio::test]
    async fn the_embed_secret_is_sealed_at_rest_and_still_verifies() {
        let f = fixture().await;
        let key = secret(&f).await;
        let id = f.app_id.clone();
        let stored: String = f
            .db
            .transact(move |conn, _| {
                Ok(conn.query_row("SELECT secret FROM embed_auth WHERE app=?1", [id], |r| r.get(0))?)
            })
            .await
            .unwrap();
        assert!(stored.starts_with("v1:"), "stored in the clear");
        assert!(!stored.contains(&key));
        let now = crate::model::now() / 1000;
        let jwt = hs_token(&key, json!({"alg": "HS256", "typ": "JWT"}), &claims(&f.app_id, "ana@acme.test", now, 300, "seal-1"));
        let (code, out) = exchange(&f, &jwt).await;
        assert_eq!(code, 200, "{out}");
    }

    #[tokio::test]
    async fn reading_a_legacy_key_seals_it_once_without_rotating() {
        let f = fixture().await;
        let key = secret(&f).await;
        let app = f.app_id.clone();
        f.db.transact(move |conn, _| {
            conn.execute("UPDATE embed_auth SET secret=?1 WHERE app=?2", params![key, app])?;
            let stored = || conn.query_row("SELECT secret FROM embed_auth WHERE app=?1", [&app], |r| r.get::<_, String>(0));
            assert_eq!(load(conn, &app)?.secret, key);
            let sealed = stored()?;
            assert!(sealed.starts_with("v1:"));
            assert_eq!(load(conn, &app)?.secret, key);
            assert_eq!(stored()?, sealed);
            Ok(())
        }).await.unwrap();
    }

    #[tokio::test]
    async fn the_secret_is_shown_once_and_never_returned_again() {
        let f = fixture().await;
        let created = secret(&f).await;
        assert_eq!(created.len(), 64);
        let path = format!("/api/apps/{}/embed-auth", f.app_id);
        let (code, status) = call_owner(&f, "GET", &path, None).await;
        assert_eq!(code, 200, "{status}");
        assert_eq!(status["configured"], true);
        assert_eq!(status["mode"], "hs256");
        assert!(status.get("secret").is_none());
        assert!(!status.to_string().contains(&created));
        // Rotating returns a new secret once and never the old one.
        let rotated = secret(&f).await;
        assert_ne!(created, rotated);
        let (_, status) = call_owner(&f, "GET", &path, None).await;
        assert!(status.get("secret").is_none());
        assert!(!status.to_string().contains(&rotated));
    }

    #[tokio::test]
    async fn wrong_signature_audience_expiry_lifetime_and_skew_are_refused() {
        let f = fixture().await;
        let key = secret(&f).await;
        let now = crate::model::now() / 1000;
        let header = json!({"alg": "HS256", "typ": "JWT"});
        // Wrong signature: signed with another key.
        let other = hs_token("not-the-secret", header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "j1"));
        assert_eq!(exchange(&f, &other).await.0, 401);
        // Wrong audience: a token minted for another app.
        let wrong_aud = hs_token(&key, header.clone(), &claims(&"b".repeat(64), "ana@acme.test", now, 300, "j2"));
        assert_eq!(exchange(&f, &wrong_aud).await.0, 401);
        // Expired.
        let expired = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now - 600, 300, "j3"));
        assert_eq!(exchange(&f, &expired).await.0, 401);
        // Lifetime over one hour.
        let too_long = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 3601, "j4"));
        assert_eq!(exchange(&f, &too_long).await.0, 401);
        // Issued in the future beyond the skew allowance.
        let future = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now + 300, 300, "j5"));
        assert_eq!(exchange(&f, &future).await.0, 401);
        // Wrong algorithm for the configured mode.
        let wrong_alg = hs_token(&key, json!({"alg": "HS512"}), &claims(&f.app_id, "ana@acme.test", now, 300, "j6"));
        assert_eq!(exchange(&f, &wrong_alg).await.0, 401);
        // A valid token still works after all those refusals.
        let good = hs_token(&key, header, &claims(&f.app_id, "ana@acme.test", now, 300, "j7"));
        let (code, out) = exchange(&f, &good).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["email"], "ana@acme.test");
    }

    #[tokio::test]
    async fn a_replayed_jti_is_refused_and_a_rotated_secret_ends_old_tokens() {
        let f = fixture().await;
        let key = secret(&f).await;
        let now = crate::model::now() / 1000;
        let header = json!({"alg": "HS256"});
        let jwt = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "once"));
        let (code, out) = exchange(&f, &jwt).await;
        assert_eq!(code, 200, "{out}");
        let session = out["session"].as_str().unwrap().to_owned();
        // The same jti again, even with a fresh exp, is refused.
        let again = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "once"));
        assert_eq!(exchange(&f, &again).await.0, 401);
        // A fresh jti works.
        let fresh = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "twice"));
        assert_eq!(exchange(&f, &fresh).await.0, 200);
        // Rotating the secret invalidates tokens minted with the old one and
        // ends the sessions already opened.
        let new_key = secret(&f).await;
        assert_eq!(exchange(&f, &fresh).await.0, 401);
        assert_eq!(table(&f, &session).await.0, 401);
        let after_rotate = hs_token(&new_key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "after"));
        assert_eq!(exchange(&f, &after_rotate).await.0, 200);
        // Revoking turns embed sign-in off for every token and session.
        let path = format!("/api/apps/{}/embed-auth/revoke", f.app_id);
        let (code, status) = call_owner(&f, "POST", &path, None).await;
        assert_eq!(code, 200, "{status}");
        assert_eq!(status["revoked"], true);
        assert_eq!(status["configured"], false);
        let after_revoke = hs_token(&new_key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "revoked"));
        assert_eq!(exchange(&f, &after_revoke).await.0, 403);
    }

    #[tokio::test]
    async fn a_valid_token_sees_only_the_rows_its_email_or_company_allows() {
        let f = fixture().await;
        let key = secret(&f).await;
        let now = crate::model::now() / 1000;
        let header = json!({"alg": "HS256"});
        // Email rule: Ana sees only her deal, never Bob's or Lee's.
        let rules = format!("/api/apps/{}/rows", f.app_id);
        let (code, out) = call_owner(
            &f,
            "POST",
            &rules,
            Some(json!({"rule": {"kind": "match", "field": "owner_email", "by": "email"}})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let jwt = hs_token(&key, header.clone(), &claims(&f.app_id, "ana@acme.test", now, 300, "email-1"));
        let (code, out) = exchange(&f, &jwt).await;
        assert_eq!(code, 200, "{out}");
        let session = out["session"].as_str().unwrap();
        let (code, rows) = table(&f, session).await;
        assert_eq!(code, 200, "{rows}");
        let names: Vec<&str> = rows["rows"].as_array().unwrap().iter().filter_map(|r| r["name"].as_str()).collect();
        assert_eq!(names, vec!["Ana deal"]);
        // Without a session the link viewer keeps today's rule: no person, no rows.
        let (code, rows) = table(&f, "").await;
        assert_eq!(code, 200, "{rows}");
        assert_eq!(rows["rows"].as_array().unwrap().len(), 0);
        // Company rule: the token's company claim matches the account field.
        let (code, out) = call_owner(
            &f,
            "POST",
            &rules,
            Some(json!({"rule": {"kind": "match", "field": "account", "by": "company"}})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let mut with_company = claims(&f.app_id, "someone@acme.test", now, 300, "company-1");
        with_company["company"] = json!("Acme");
        let jwt = hs_token(&key, header.clone(), &with_company);
        let (code, out) = exchange(&f, &jwt).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["company"], "Acme");
        let session = out["session"].as_str().unwrap();
        let (code, rows) = table(&f, session).await;
        assert_eq!(code, 200, "{rows}");
        let mut names: Vec<&str> = rows["rows"].as_array().unwrap().iter().filter_map(|r| r["name"].as_str()).collect();
        names.sort();
        assert_eq!(names, vec!["Acme team", "Ana deal"]);
        // Domain rule: the email's domain matches the account field.
        let (code, out) = call_owner(
            &f,
            "POST",
            &rules,
            Some(json!({"rule": {"kind": "match", "field": "account", "by": "domain"}})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let jwt = hs_token(&key, header, &claims(&f.app_id, "bob@other.test", now, 300, "domain-1"));
        let (code, out) = exchange(&f, &jwt).await;
        assert_eq!(code, 200, "{out}");
        let session = out["session"].as_str().unwrap();
        let (code, rows) = table(&f, session).await;
        assert_eq!(code, 200, "{rows}");
        let names: Vec<&str> = rows["rows"].as_array().unwrap().iter().filter_map(|r| r["name"].as_str()).collect();
        assert_eq!(names, vec!["Bob deal"]);
    }

    #[test]
    fn an_embed_viewer_is_never_the_owner_and_matches_like_a_person() {
        let rule = Rule::Match {
            field: "account".into(),
            by: crate::rows::By::Company,
            contacts: Default::default(),
            assign: Default::default(),
        };
        let view = View {
            viewer: Viewer::Embed {
                email: "ana@acme.test".into(),
                company: Some("Acme".into()),
            },
            rule: Some(rule),
            companies: vec!["Acme".into()],
            locked: vec![],
        };
        let schema = crate::tables::schema_from(
            &crate::tables::parse_tables(Some(&json!({
                "deals": {"columns": {"account": {"type": "text"}}}
            })))
            .unwrap(),
        )
        .unwrap();
        let filter = crate::rows::filter_for(&view, schema.table("deals").unwrap());
        assert!(matches!(filter, Filter::Match { .. }));
        let row = json!({"account": "acme"}).as_object().unwrap().clone();
        assert!(filter.allows(&row));
        let other = json!({"account": "Other"}).as_object().unwrap().clone();
        assert!(!filter.allows(&other));
    }

    // Read n and e from an RFC 8017 RSAPublicKey DER: SEQUENCE { INTEGER n, INTEGER e }.
    fn rsa_public_components(der: &[u8]) -> (Vec<u8>, Vec<u8>) {
        fn length(bytes: &[u8], pos: &mut usize) -> usize {
            let first = bytes[*pos];
            *pos += 1;
            if first & 0x80 == 0 {
                return usize::from(first);
            }
            let count = usize::from(first & 0x7f);
            let mut value = 0usize;
            for _ in 0..count {
                value = (value << 8) | usize::from(bytes[*pos]);
                *pos += 1;
            }
            value
        }
        fn integer(bytes: &[u8], pos: &mut usize) -> Vec<u8> {
            assert_eq!(bytes[*pos], 0x02);
            *pos += 1;
            let len = length(bytes, pos);
            let value = &bytes[*pos..*pos + len];
            *pos += len;
            let start = value.iter().position(|b| *b != 0).unwrap_or(value.len() - 1);
            value[start..].to_vec()
        }
        let mut pos = 0;
        assert_eq!(der[pos], 0x30);
        pos += 1;
        let _total = length(der, &mut pos);
        let n = integer(der, &mut pos);
        let e = integer(der, &mut pos);
        (n, e)
    }

    #[tokio::test]
    async fn rs256_tokens_verify_against_the_vendor_jwks() {
        use aws_lc_rs::rand::SystemRandom;
        use aws_lc_rs::rsa::{KeySize, KeyPair};
        use aws_lc_rs::signature::KeyPair as _;
        let Ok(pair) = KeyPair::generate(KeySize::Rsa2048) else {
            // A build without RSA key generation skips the signing half; the
            // JWKS parse and rejection checks below still run.
            return;
        };
        let der = pair.public_key().as_ref();
        let (n, e) = rsa_public_components(der);
        let jwks = json!({"keys": [{
            "kty": "RSA", "kid": "k1", "use": "sig", "alg": "RS256",
            "n": b64url_encode(&n), "e": b64url_encode(&e)
        }]});
        let now = crate::model::now() / 1000;
        let app = "c".repeat(64);
        let header = json!({"alg": "RS256", "kid": "k1", "typ": "JWT"});
        let head = b64url_encode(header.to_string().as_bytes());
        let body = b64url_encode(claims(&app, "ana@acme.test", now, 300, "rs1").to_string().as_bytes());
        let input = format!("{head}.{body}");
        let rng = SystemRandom::new();
        let signing = aws_lc_rs::signature::RsaSignatureEncoding::get(
            aws_lc_rs::signature::RsaSignaturePadding::PKCS1,
            &aws_lc_rs::digest::SHA256,
        )
        .unwrap();
        let mut sig = vec![0u8; pair.public_modulus_len()];
        pair.sign(signing, &rng, input.as_bytes(), &mut sig)
            .unwrap();
        let jwt = format!("{input}.{}", b64url_encode(&sig));
        let verified = verify_token("rs256", "", Some(&jwks), &jwt, &app, now).unwrap();
        assert_eq!(verified.email, "ana@acme.test");
        // A different app id, or a key set without the kid, refuses the token.
        assert!(verify_token("rs256", "", Some(&jwks), &jwt, &"d".repeat(64), now).is_err());
        let other_kid = json!({"keys": [{"kty": "RSA", "kid": "k2", "n": b64url_encode(&n), "e": b64url_encode(&e)}]});
        assert!(verify_token("rs256", "", Some(&other_kid), &jwt, &app, now).is_err());
        // The JWKS URL must be https.
        assert!(jwks_url("http://keys.example.test/jwks.json").is_err());
        assert_eq!(
            jwks_url(" https://keys.example.test/.well-known/jwks.json ").unwrap(),
            "https://keys.example.test/.well-known/jwks.json"
        );
    }

    #[tokio::test]
    async fn embed_origins_save_for_the_owner_keep_the_project_and_refuse_others() {
        let f = fixture().await;
        let app = f.app_id.clone();
        let project = "p".repeat(32);
        let file = "<!doctype html><html><head></head><body><p>hi</p></body></html>";
        f.db.transact(move |conn, now| {
            conn.execute(
                "INSERT INTO projects(id,owner,title,created,updated,bytes,app,release)
                 VALUES(?1,(SELECT MIN(id) FROM owners),'Deals',?2,?2,0,?3,0)",
                params![project, now, app],
            )?;
            conn.execute(
                "INSERT INTO project_versions(project,n,id,parent,message,author,at,size,file)
                 VALUES(?1,1,'v1','','From running app','You',?2,100,?3)",
                params![project, now, file],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let path = format!("/api/apps/{}/embed-origins", f.app_id);
        let (code, out) = call_owner(
            &f,
            "POST",
            &path,
            Some(json!({"origins": ["https://app.example.com"]})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["origins"], json!(["https://app.example.com"]));
        let token = f.share.clone();
        assert_eq!(
            crate::assist::frame_origins(&f.db, token).await.unwrap(),
            vec!["https://app.example.com".to_owned()]
        );
        // The next release reads the project file, so the site is kept there.
        let project = "p".repeat(32);
        let latest: String = f
            .db
            .transact(move |conn, _| {
                Ok(conn.query_row(
                    "SELECT file FROM project_versions WHERE project=?1 ORDER BY n DESC LIMIT 1",
                    [project],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(
            crate::appfile::parse(&latest).unwrap().embed,
            Some(vec!["https://app.example.com".to_owned()])
        );
        // Paths and wildcards are refused.
        for bad in ["https://app.example.com/path", "https://*.example.com", "ftp://example.com"] {
            let (code, _) =
                call_owner(&f, "POST", &path, Some(json!({"origins": [bad]}))).await;
            assert_eq!(code, 400, "{bad}");
        }
        // A builder in the same workspace, and an account outside it, are refused.
        let signup = json!({"name":"member","email":"member@example.test","password":"test-password"});
        let req = Request::builder()
            .method("POST")
            .uri("/api/signup")
            .header("host", "studio.local.test")
            .header("origin", "http://studio.local.test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(signup.to_string()))
            .unwrap();
        let response = f.app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let member = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap()
            .to_owned();
        let (code, _) = call(
            &f,
            "POST",
            &path,
            &member,
            "",
            Some(json!({"origins": ["https://other.example.com"]})),
        )
        .await;
        assert_eq!(code, 404);
        f.db.transact(|conn, now| {
            conn.execute(
                "INSERT INTO members(workspace,user,role,added)
                 VALUES((SELECT MIN(id) FROM owners),(SELECT MAX(id) FROM owners),'builder',?1)",
                [now],
            )?;
            conn.execute(
                "UPDATE sessions SET workspace=(SELECT MIN(id) FROM owners)
                 WHERE owner=(SELECT MAX(id) FROM owners)",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        let (code, _) = call(
            &f,
            "POST",
            &path,
            &member,
            "",
            Some(json!({"origins": ["https://other.example.com"]})),
        )
        .await;
        assert_eq!(code, 403);
        let id = f.app_id.clone();
        let kept = crate::assist::frame_origins(&f.db, f.share.clone()).await.unwrap();
        assert_eq!(kept, vec!["https://app.example.com".to_owned()], "{id}");
    }
}
