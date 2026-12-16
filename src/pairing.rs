use crate::api::{Error, Outcome};
use crate::model::token;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const CODE_TTL_MS: i64 = 10 * 60 * 1000;

fn hash_code(code: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(code.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn random_code() -> Outcome<String> {
    Ok(token()[..24].to_string())
}

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pair_codes (
            code_hash TEXT PRIMARY KEY NOT NULL,
            owner INTEGER NOT NULL,
            selection TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pair_bindings (
            owner INTEGER PRIMARY KEY NOT NULL,
            team TEXT NOT NULL,
            user TEXT NOT NULL,
            selection TEXT NOT NULL,
            UNIQUE (team, user)
        );",
    )?;
    Ok(())
}

pub fn issue(conn: &Connection, owner: i64, selection: Value, now: i64) -> Outcome<Value> {
    let code = random_code()?;
    let expires_at = now + CODE_TTL_MS;
    let selection_text = serde_json::to_string(&selection)?;

    conn.execute("DELETE FROM pair_codes WHERE owner = ?1", [owner])?;
    conn.execute(
        "INSERT INTO pair_codes (code_hash, owner, selection, expires_at) VALUES (?1, ?2, ?3, ?4)",
        (hash_code(&code), owner, selection_text, expires_at),
    )?;

    Ok(json!({ "code": code, "expiresAt": expires_at }))
}

pub fn link(conn: &Connection, team: &str, user: &str, code: &str, now: i64) -> Outcome<Value> {
    if team.is_empty() || user.is_empty() {
        return Err(Error::bad("team and user are required"));
    }
    if code.is_empty() {
        return Err(Error::bad("pairing code is required"));
    }

    let code_hash = hash_code(code);
    let row: Option<(i64, String, i64)> = conn
        .query_row(
            "SELECT owner, selection, expires_at FROM pair_codes WHERE code_hash = ?1",
            [&code_hash],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let (owner, selection_text, expires_at) = match row {
        Some(v) => v,
        None => return Err(Error::bad("Get a new code on Untl’s Slack page.")),
    };

    if now >= expires_at {
        conn.execute("DELETE FROM pair_codes WHERE code_hash = ?1", [&code_hash])?;
        return Err(Error::bad("pairing code expired"));
    }

    let existing_owner: Option<i64> = conn
        .query_row(
            "SELECT owner FROM pair_bindings WHERE team = ?1 AND user = ?2",
            (team, user),
            |r| r.get(0),
        )
        .optional()?;

    if existing_owner.is_some_and(|bound_owner| bound_owner != owner) {
        return Err(Error::conflict("slack user already bound to another owner"));
    }

    let owner_team_user: Option<(String, String)> = conn
        .query_row(
            "SELECT team, user FROM pair_bindings WHERE owner = ?1",
            [owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    if owner_team_user
        .is_some_and(|(bound_team, bound_user)| bound_team != team || bound_user != user)
    {
        return Err(Error::conflict("owner already bound to another slack user"));
    }

    conn.execute("DELETE FROM pair_codes WHERE code_hash = ?1", [&code_hash])?;

    conn.execute(
        "INSERT INTO pair_bindings (owner, team, user, selection)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(owner) DO UPDATE SET
            team = excluded.team,
            user = excluded.user,
            selection = excluded.selection",
        (owner, team, user, selection_text),
    )?;

    let selection: Value = serde_json::from_str(&conn.query_row(
        "SELECT selection FROM pair_bindings WHERE owner = ?1",
        [owner],
        |r| r.get::<_, String>(0),
    )?)?;

    Ok(json!({ "owner": owner, "team": team, "user": user, "selection": selection }))
}

pub fn unlink(conn: &Connection, owner: i64) -> Outcome<Value> {
    conn.execute("DELETE FROM slack_requests WHERE owner=?1", [owner])?;
    conn.execute("DELETE FROM pair_bindings WHERE owner = ?1", [owner])?;
    conn.execute("DELETE FROM pair_codes WHERE owner = ?1", [owner])?;
    Ok(json!({ "owner": owner, "unlinked": true }))
}

pub fn linked(conn: &Connection, owner: i64) -> Outcome<bool> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pair_bindings WHERE owner = ?1)",
        [owner],
        |r| r.get(0),
    )?;
    Ok(exists)
}

pub fn resolve(conn: &Connection, team: &str, user: &str) -> Outcome<(i64, Value)> {
    let row: Option<(i64, String)> = conn
        .query_row(
            "SELECT owner, selection FROM pair_bindings WHERE team = ?1 AND user = ?2",
            (team, user),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    let (owner, selection_text) = match row {
        Some(v) => v,
        None => {
            return Err(Error::bad(
                "Link your workspace first with /untl link CODE.",
            ));
        }
    };

    let selection: Value = serde_json::from_str(&selection_text)?;
    Ok((owner, selection))
}
