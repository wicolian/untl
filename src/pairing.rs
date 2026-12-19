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
            owner INTEGER NOT NULL,
            team TEXT NOT NULL,
            user TEXT NOT NULL,
            selection TEXT NOT NULL,
            email TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (team, user)
        );",
    )?;
    add_email(conn, "pair_codes")?;
    add_email(conn, "pair_bindings")?;
    // Older databases allowed one Slack user per workspace. Workspace members
    // now pair their own Slack accounts, so the key is (team, user).
    let mut info = conn.prepare("PRAGMA table_info(pair_bindings)")?;
    let owner_is_key = info
        .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(5)?)))?
        .filter_map(Result::ok)
        .any(|(name, pk)| name == "owner" && pk > 0);
    if owner_is_key {
        conn.execute_batch(
            "CREATE TABLE pair_bindings_next(
                owner INTEGER NOT NULL, team TEXT NOT NULL, user TEXT NOT NULL,
                selection TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (team, user));
             INSERT OR IGNORE INTO pair_bindings_next(owner,team,user,selection,email)
                SELECT owner,team,user,selection,email FROM pair_bindings;
             DROP TABLE pair_bindings;
             ALTER TABLE pair_bindings_next RENAME TO pair_bindings;",
        )?;
    }
    Ok(())
}

/// Older databases stored no paired email. Add it once; existing rows stay empty.
fn add_email(conn: &Connection, table: &str) -> Outcome<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !names.iter().any(|name| name == "email") {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN email TEXT NOT NULL DEFAULT '';"))?;
    }
    Ok(())
}

#[cfg(test)]
pub fn issue(conn: &Connection, owner: i64, selection: Value, now: i64) -> Outcome<Value> {
    let email: String = match conn.prepare("SELECT email FROM owners WHERE id = ?1") {
        Ok(mut stmt) => stmt
            .query_row([owner], |r| r.get(0))
            .optional()?
            .unwrap_or_default(),
        Err(_) => String::new(),
    };
    issue_for(conn, owner, &email, selection, now)
}

/// Issues a one-time code for a member of the workspace. The email is the
/// member who will link their Slack account, checked against workspace roles
/// when a Slack command creates or closes an app.
pub fn issue_for(
    conn: &Connection,
    owner: i64,
    email: &str,
    selection: Value,
    now: i64,
) -> Outcome<Value> {
    let code = random_code()?;
    let expires_at = now + CODE_TTL_MS;
    let selection_text = serde_json::to_string(&selection)?;
    let email = email.trim().to_ascii_lowercase();

    conn.execute(
        "DELETE FROM pair_codes WHERE owner = ?1 AND email = ?2",
        (owner, &email),
    )?;
    conn.execute(
        "INSERT INTO pair_codes (code_hash, owner, selection, expires_at, email) VALUES (?1, ?2, ?3, ?4, ?5)",
        (hash_code(&code), owner, selection_text, expires_at, email),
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
    let row: Option<(i64, String, i64, String)> = conn
        .query_row(
            "SELECT owner, selection, expires_at, email FROM pair_codes WHERE code_hash = ?1",
            [&code_hash],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;

    let (owner, selection_text, expires_at, email) = match row {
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

    conn.execute("DELETE FROM pair_codes WHERE code_hash = ?1", [&code_hash])?;

    conn.execute(
        "INSERT INTO pair_bindings (owner, team, user, selection, email)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(team, user) DO UPDATE SET
            owner = excluded.owner,
            selection = excluded.selection,
            email = excluded.email",
        (owner, team, user, selection_text, email),
    )?;

    let selection: Value = serde_json::from_str(&conn.query_row(
        "SELECT selection FROM pair_bindings WHERE team = ?1 AND user = ?2",
        (team, user),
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
    let (owner, _, selection) = resolve_member(conn, team, user)?;
    Ok((owner, selection))
}

/// The workspace, the paired member's email and the saved field selection.
pub fn resolve_member(
    conn: &Connection,
    team: &str,
    user: &str,
) -> Outcome<(i64, String, Value)> {
    let row: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT owner, selection, email FROM pair_bindings WHERE team = ?1 AND user = ?2",
            (team, user),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let (owner, selection_text, email) = match row {
        Some(v) => v,
        None => {
            return Err(Error::bad(
                "Link your workspace first with /untl link CODE.",
            ));
        }
    };

    let selection: Value = serde_json::from_str(&selection_text)?;
    Ok((owner, email, selection))
}
