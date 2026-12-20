use crate::{
    api::{Error, Outcome},
    model::{Run, Source, now},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone)]
pub struct Database(Arc<Store>);

enum Store {
    Sqlite(Mutex<Connection>),
    Pg(Arc<crate::pgstore::Pg>),
}

/// The app tables, created or upgraded on every start.
fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch("
        PRAGMA foreign_keys=ON;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS owners(
            id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(
            digest BLOB PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners, expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS expiry ON sessions(expires);
        CREATE TABLE IF NOT EXISTS sources(
            owner INTEGER NOT NULL REFERENCES owners, id TEXT NOT NULL, derived INTEGER NOT NULL,
            body TEXT NOT NULL, PRIMARY KEY(owner,id));
        CREATE TABLE IF NOT EXISTS runs(
            owner INTEGER NOT NULL REFERENCES owners, id TEXT NOT NULL, deadline INTEGER,
            body TEXT NOT NULL, PRIMARY KEY(owner,id));
        CREATE INDEX IF NOT EXISTS deadlines ON runs(deadline);
        CREATE TABLE IF NOT EXISTS grants(
            token TEXT PRIMARY KEY, owner INTEGER NOT NULL, run TEXT NOT NULL,
            FOREIGN KEY(owner,run) REFERENCES runs(owner,id));
        CREATE INDEX IF NOT EXISTS by_run ON grants(owner,run);
    ")?;
    crate::apps::init(conn)?;
    crate::members::init(conn)?;
    crate::recall::init(conn)?;
    crate::sources::init(conn)?;
    Ok(())
}

/// The app tables plus the state that a single server keeps in memory and
/// several servers must share (rate limit counters).
fn init_shared(conn: &Connection) -> Outcome<()> {
    init(conn)?;
    conn.execute_batch("
        CREATE TABLE IF NOT EXISTS shared_rates(
            bucket TEXT PRIMARY KEY, win INTEGER NOT NULL, n INTEGER NOT NULL, until INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS shared_rates_until ON shared_rates(until);
    ")?;
    Ok(())
}

/// Run `f` in one write transaction, as every request does: deadline
/// transitions first, then `f` in a savepoint that rolls back alone when `f`
/// fails.
fn run_local<T>(conn: &mut Connection, f: impl FnOnce(&Connection, i64) -> Outcome<T>) -> Outcome<T> {
    let mut tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let time = now();
    expire(&tx, time)?;
    // A rejected request must still persist any deadline transitions.
    let action = tx.savepoint()?;
    let result = f(&action, time);
    if result.is_ok() {
        action.commit()?;
    } else {
        action.finish()?;
    }
    tx.commit()?;
    result
}

/// The Postgres connection string, when this server stores state in Postgres.
/// Tests use their own variable, so a server setting never reaches them.
fn database_url() -> Option<String> {
    #[cfg(test)]
    let name = "UNTL_TEST_DATABASE_URL";
    #[cfg(not(test))]
    let name = "UNTL_DATABASE_URL";
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

impl Database {
    pub fn open(path: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(std::path::Path::new("."));
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
        let web = fs::canonicalize("web").unwrap_or(std::env::current_dir()?.join("web"));
        if parent.canonicalize()?.starts_with(web) || path.is_symlink() {
            return Err("Keep UNTL_DB outside the web directory.".into());
        }
        if let Some(url) = database_url() {
            return Self::open_postgres(url, path);
        }
        Self::open_sqlite(path)
    }

    pub(crate) fn open_sqlite(path: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(&path)?;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        let conn = Connection::open(path)?;
        init(&conn).map_err(|_| std::io::Error::other("Could not initialize the database tables"))?;
        Ok(Self(Arc::new(Store::Sqlite(Mutex::new(conn)))))
    }

    fn open_postgres(url: String, path: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        // Tests: a schema of its own for every database, and the local copy at
        // the test's own path, so a test that reads the file directly still can.
        if cfg!(test) {
            let schema = format!("t_{}", crate::model::token().to_ascii_lowercase().replace(|c: char| !c.is_ascii_alphanumeric(), ""));
            return Self::open_pg(&url, &schema[..schema.len().min(40)], path.clone(), Some(path));
        }
        // A server: the local copy is a cache of this process's own next to
        // UNTL_DB. An existing SQLite file at UNTL_DB is uploaded once, when
        // Postgres is still empty, and is never changed.
        let schema = std::env::var("UNTL_DATABASE_SCHEMA").unwrap_or_else(|_| "untl".into());
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("state");
        let cache = path.with_file_name(format!("{stem}.pgcache-{}.sqlite3", std::process::id()));
        Self::open_pg(&url, &schema, cache, Some(path))
    }

    pub(crate) fn open_pg(
        url: &str,
        schema: &str,
        cache: PathBuf,
        seed: Option<PathBuf>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let pg = crate::pgstore::Pg::open(url, schema, cache, seed, init_shared).map_err(|e| e.to_string())?;
        Ok(Self(Arc::new(Store::Pg(Arc::new(pg)))))
    }

    // Serialize read-modify-write, including the last vote, closure and any derived source.
    pub async fn transact<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection, i64) -> Outcome<T> + Send + 'static,
    ) -> Outcome<T> {
        match &*self.0 {
            Store::Sqlite(_) => {
                let db = self.clone();
                tokio::task::spawn_blocking(move || {
                    let Store::Sqlite(conn) = &*db.0 else { unreachable!() };
                    let mut conn = conn.lock().map_err(|_| Error::internal())?;
                    run_local(&mut conn, f)
                })
                .await
                .map_err(|_| Error::internal())?
            }
            // One transaction at a time across every server; see pgstore.rs.
            Store::Pg(pg) => pg.transact(move |conn| run_local(conn, f)).await,
        }
    }

    /// Run a background loop. With Postgres only the server that holds the
    /// leader lease runs it, so several servers never sweep at once; when
    /// that server loses the lease the loop stops and another server starts it.
    pub fn background<F>(&self, make: impl Fn() -> F + Send + 'static)
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let Store::Pg(pg) = &*self.0 else {
            tokio::spawn(make());
            return;
        };
        let pg = pg.clone();
        pg.lead();
        tokio::spawn(async move {
            loop {
                while !pg.is_leader() {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                let task = tokio::spawn(make());
                while pg.is_leader() && !task.is_finished() {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                task.abort();
                let _ = task.await;
            }
        });
    }

    #[cfg(test)]
    pub(crate) async fn export_for_tests(&self, target: String) -> Outcome<()> {
        match &*self.0 {
            Store::Pg(pg) => pg.export(target).await,
            Store::Sqlite(_) => Err(Error::internal()),
        }
    }

    #[cfg(test)]
    pub(crate) fn is_leader(&self) -> bool {
        matches!(&*self.0, Store::Pg(pg) if pg.is_leader())
    }

    pub async fn sweep(self) {
        let mut interval = tokio::time::interval(Duration::from_secs(2));
        loop {
            interval.tick().await;
            if self.transact(|_, _| Ok(())).await.is_err() {
                eprintln!("Untl could not finish the expiry sweep.");
            }
        }
    }
}

/// `untl --export-sqlite FILE`: a consistent SQLite copy of the whole
/// database, from Postgres storage or from the SQLite file. For backups, and
/// to move back to one server on SQLite (set UNTL_DB to the copy).
pub async fn export_sqlite(file: PathBuf, out: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    if out.exists() {
        return Err(format!("{} exists already; give a new file name.", out.display()).into());
    }
    if database_url().is_none() && !file.exists() {
        return Err(format!("There is no database at {}.", file.display()).into());
    }
    let db = Database::open(file)?;
    let target = out.to_string_lossy().to_string();
    match &*db.0 {
        Store::Sqlite(conn) => {
            let conn = conn.lock().map_err(|_| "database lock poisoned")?;
            conn.execute("VACUUM INTO ?1", [&target])?;
        }
        Store::Pg(pg) => pg.export(target).await.map_err(|_| "could not export the database")?,
    }
    eprintln!("Untl: wrote {}", out.display());
    Ok(())
}

/// `untl --upload-sqlite FILE`: put an existing SQLite database into an
/// empty Postgres (UNTL_DATABASE_URL, UNTL_DATABASE_SCHEMA). Refuses when
/// Postgres already holds data. The file itself is not changed.
pub fn upload_sqlite(file: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    let url = database_url().ok_or("Set UNTL_DATABASE_URL to the Postgres to upload to.")?;
    if !file.is_file() {
        return Err(format!("There is no SQLite file at {}.", file.display()).into());
    }
    let schema = std::env::var("UNTL_DATABASE_SCHEMA").unwrap_or_else(|_| "untl".into());
    let dir = std::env::temp_dir().join(format!("untl-upload-{}", std::process::id()));
    fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
    let cache = dir.join(format!("state.pgcache-{}.sqlite3", std::process::id()));
    let opened = crate::pgstore::Pg::open(&url, &schema, cache, Some(file.clone()), init_shared);
    let _ = fs::remove_dir_all(&dir);
    if !opened.map_err(|e| e.to_string())?.uploaded() {
        return Err(format!("Postgres schema {schema} already holds Untl data, so nothing was uploaded.").into());
    }
    eprintln!("Untl: uploaded {} to Postgres schema {schema}.", file.display());
    Ok(())
}

fn expire(db: &Connection, time: i64) -> Outcome<()> {
    crate::apps::expire(db, time)?;
    crate::standins::expire(db, time)?;
    db.execute("DELETE FROM sessions WHERE expires<=?1", [time])?;
    let mut stmt = db.prepare("SELECT owner,body FROM runs WHERE deadline<=?1")?;
    let due = stmt
        .query_map([time], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (owner, body) in due {
        let mut run: Run = serde_json::from_str(&body)?;
        let deadline = run.manifest.deadline;
        if let Some(s) = run.finish(deadline, "expired")? {
            insert_source(db, owner, &s, true)?;
        }
        save(db, owner, &run)?;
    }
    Ok(())
}

pub fn state(db: &Connection, owner: i64) -> Outcome<Value> {
    let user = db.query_row(
        "SELECT name,email FROM owners WHERE id=?1",
        [owner],
        |row| Ok(json!({"name":row.get::<_,String>(0)?,"email":row.get::<_,String>(1)?})),
    )?;
    let mut sources = Vec::new();
    let mut source_stmt =
        db.prepare("SELECT body FROM sources WHERE owner=?1 ORDER BY rowid DESC")?;
    for body in source_stmt.query_map([owner], |r| r.get::<_, String>(0))? {
        sources.push(serde_json::from_str::<Source>(&body?)?);
    }
    let mut runs = Vec::new();
    let mut run_stmt = db.prepare("SELECT body FROM runs WHERE owner=?1 ORDER BY rowid DESC")?;
    for body in run_stmt.query_map([owner], |r| r.get::<_, String>(0))? {
        runs.push(serde_json::from_str::<Run>(&body?)?.owner());
    }
    Ok(json!({"user":user,"sources":sources,"runs":runs}))
}

pub fn insert_source(db: &Connection, owner: i64, source: &Source, derived: bool) -> Outcome<()> {
    db.execute(
        "INSERT INTO sources(owner,id,derived,body) VALUES(?1,?2,?3,?4)",
        params![owner, source.id, derived, serde_json::to_string(source)?],
    )?;
    Ok(())
}

pub fn source(db: &Connection, owner: i64, id: &str) -> Outcome<(Source, bool)> {
    let (body, derived) = db
        .query_row(
            "SELECT body,derived FROM sources WHERE owner=?1 AND id=?2",
            params![owner, id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    Ok((serde_json::from_str(&body)?, derived))
}

pub fn run(db: &Connection, owner: i64, id: &str) -> Outcome<Run> {
    let body = db
        .query_row(
            "SELECT body FROM runs WHERE owner=?1 AND id=?2",
            params![owner, id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .ok_or_else(Error::missing)?;
    Ok(serde_json::from_str(&body)?)
}

pub fn granted(db: &Connection, token: &str) -> Outcome<(i64, Run, usize)> {
    let (owner, id) = db
        .query_row(
            "SELECT owner,run FROM grants WHERE token=?1",
            [token],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
        .ok_or_else(Error::gone)?;
    let run = run(db, owner, &id)?;
    run.live()?;
    let guest = run
        .links
        .iter()
        .position(|l| !l.token.is_empty() && l.token == token)
        .ok_or_else(Error::gone)?;
    Ok((owner, run, guest))
}

pub fn save(db: &Connection, owner: i64, run: &Run) -> Outcome<()> {
    let deadline = run.closed_at.is_none().then_some(run.manifest.deadline);
    db.execute(
        "INSERT INTO runs(owner,id,deadline,body) VALUES(?1,?2,?3,?4)
        ON CONFLICT(owner,id) DO UPDATE SET deadline=excluded.deadline, body=excluded.body",
        params![owner, run.id, deadline, serde_json::to_string(run)?],
    )?;
    if run.closed_at.is_some() {
        db.execute(
            "DELETE FROM grants WHERE owner=?1 AND run=?2",
            params![owner, run.id],
        )?;
    }
    Ok(())
}

pub fn sync_grants(db: &Connection, owner: i64, run: &Run) -> Outcome<()> {
    db.execute(
        "DELETE FROM grants WHERE owner=?1 AND run=?2",
        params![owner, run.id],
    )?;
    let mut insert = db.prepare("INSERT INTO grants(token,owner,run) VALUES(?1,?2,?3)")?;
    for link in run.links.iter().filter(|l| !l.token.is_empty()) {
        insert.execute(params![link.token, owner, run.id])?;
    }
    Ok(())
}
