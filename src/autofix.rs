//! One automatic repair after an app is generated.
//!
//! When a generation returns an app, the server issues one short-lived token
//! bound to the owner and the exact returned source. The preview check may
//! spend that token once on a repair request. Nothing else can use it: not
//! another owner, not another app, not a later edit, and not a second time.
use crate::{
    api::{Error, Outcome},
    db::Database,
};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};

/// How long an automatic fix stays available after generation.
pub const WINDOW_MS: i64 = 10 * 60 * 1000;
pub const UNAVAILABLE: &str = "The automatic fix is no longer available. Fix with Nexus instead.";

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS auto_fixes (
            token TEXT PRIMARY KEY,
            owner INTEGER NOT NULL REFERENCES owners(id),
            digest BLOB NOT NULL,
            at INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX IF NOT EXISTS auto_fix_expiry ON auto_fixes(at);",
    )?;
    Ok(())
}

pub fn digest(html: &str, server: &str) -> Vec<u8> {
    let mut hash = Sha256::new();
    hash.update(html.as_bytes());
    hash.update(b"\0");
    hash.update(server.as_bytes());
    hash.finalize().to_vec()
}

/// Issue one token for the app a generation just returned.
pub async fn issue(db: &Database, owner: i64, html: &str, server: &str) -> Outcome<String> {
    let token = crate::model::token();
    let stored = token.clone();
    let digest = digest(html, server);
    db.transact(move |conn, now| {
        conn.execute("DELETE FROM auto_fixes WHERE at <= ?1", [now - WINDOW_MS])?;
        conn.execute(
            "INSERT INTO auto_fixes(token,owner,digest,at,used) VALUES(?1,?2,?3,?4,0)",
            params![stored, owner, digest, now],
        )?;
        Ok(())
    })
    .await?;
    Ok(token)
}

/// Spend the token once, for this owner and this exact app, inside the window.
pub async fn consume(
    db: &Database,
    owner: i64,
    token: &str,
    html: &str,
    server: &str,
) -> Outcome<()> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::bad(UNAVAILABLE));
    }
    let token = token.to_owned();
    let digest = digest(html, server);
    let used = db
        .transact(move |conn, now| {
            let changed = conn.execute(
                "UPDATE auto_fixes SET used=1
                 WHERE token=?1 AND owner=?2 AND digest=?3 AND used=0 AND at > ?4",
                params![token, owner, digest, now - WINDOW_MS],
            )?;
            Ok(changed == 1)
        })
        .await?;
    if used {
        Ok(())
    } else {
        Err(Error::bad(UNAVAILABLE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::token;
    use std::path::PathBuf;

    struct Temp(PathBuf, Database);
    impl Temp {
        fn new() -> Self {
            let dir = PathBuf::from("target").join(format!("test-autofix-{}", token()));
            let db = Database::open(dir.join("state.sqlite3")).unwrap();
            Self(dir, db)
        }
        async fn owner(&self, email: &str) -> i64 {
            let email = email.to_owned();
            self.1
                .transact(move |conn, _| {
                    conn.execute(
                        "INSERT INTO owners(email,name,hash) VALUES(?1,'Test','x')",
                        [email],
                    )?;
                    Ok(conn.last_insert_rowid())
                })
                .await
                .unwrap()
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const HTML: &str = "<!doctype html><html><head><title>Count</title></head><body><button>Go</button><script>window.untl.save({})</script></body></html>";

    #[tokio::test]
    async fn auto_fix_is_once_per_owner_and_only_for_the_returned_app() {
        let temp = Temp::new();
        let owner = temp.owner("owner@example.test").await;
        let other = temp.owner("other@example.test").await;
        let code = crate::autofix::issue(&temp.1, owner, HTML, "").await.unwrap();
        // Another owner cannot spend it.
        assert!(crate::autofix::consume(&temp.1, other, &code, HTML, "").await.is_err());
        // A different app cannot spend it.
        assert!(crate::autofix::consume(&temp.1, owner, &code, &HTML.replace("Go", "Stop"), "").await.is_err());
        // A different server action cannot spend it.
        assert!(crate::autofix::consume(&temp.1, owner, &code, HTML, "function handle(){}").await.is_err());
        // A malformed token cannot spend it.
        assert!(crate::autofix::consume(&temp.1, owner, "not-a-token", HTML, "").await.is_err());
        // The right owner and app spend it once.
        crate::autofix::consume(&temp.1, owner, &code, HTML, "").await.unwrap();
        // A second attempt fails.
        assert!(crate::autofix::consume(&temp.1, owner, &code, HTML, "").await.is_err());
        // Tokens are independent for separate generations.
        let second = crate::autofix::issue(&temp.1, owner, HTML, "").await.unwrap();
        assert_ne!(code, second);
        crate::autofix::consume(&temp.1, owner, &second, HTML, "").await.unwrap();
    }

    #[tokio::test]
    async fn auto_fix_expires_after_a_short_window() {
        let temp = Temp::new();
        let owner = temp.owner("expired@example.test").await;
        let code = crate::autofix::issue(&temp.1, owner, HTML, "").await.unwrap();
        temp.1
            .transact(move |conn, _| {
                conn.execute("UPDATE auto_fixes SET at=at-?1", [WINDOW_MS + 1])?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(crate::autofix::consume(&temp.1, owner, &code, HTML, "").await.is_err());
    }
}
