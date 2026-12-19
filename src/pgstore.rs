//! Postgres as the storage backend, so several Untl servers can run behind one
//! load balancer (self-host high availability). Turned on by
//! `UNTL_DATABASE_URL=postgres://...`; without it nothing here runs.
//!
//! Design. Every server keeps the SQLite database it always had, but only as a
//! local copy. Postgres holds the database pages, and Postgres is the source of
//! truth. One write lock for the whole cluster (a Postgres advisory transaction
//! lock) serializes every `Database::transact`, as the process mutex does on a
//! single server:
//!
//! 1. `BEGIN`, take the lock, read the newest page version.
//! 2. If another server wrote since this one last looked, fetch the pages it
//!    changed and write them into the local file.
//! 3. Run the SQLite transaction locally: the same SQL, the same single-writer
//!    semantics as today.
//! 4. Read the pages that the commit appended to the local WAL, write them to
//!    Postgres with the next version, `COMMIT` (this releases the lock).
//!
//! A failure after step 3 marks the local copy stale, so the next call loads
//! every page again: Postgres never holds half a transaction, and a server
//! never keeps a change that Postgres does not have.
//!
//! The SQL of the app does not change, so every existing test also runs on this
//! backend (`UNTL_TEST_DATABASE_URL`, see `docs/self-host.md`).

use crate::api::{Error, Outcome};
use rusqlite::Connection;
use std::{
    fs,
    io::Read,
    os::unix::fs::{FileExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio_postgres::{Client, Statement};

/// Set when this process stores state in Postgres. Code that keeps state in
/// process memory (rate limits) moves it into the shared database then.
static SHARED: AtomicBool = AtomicBool::new(false);

pub fn shared() -> bool {
    SHARED.load(Ordering::Relaxed)
}

type Boxed = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone)]
struct Conf {
    config: tokio_postgres::Config,
    tls: bool,
    schema: String,
    /// The cluster write lock. Derived from the schema, so test schemas do not wait on each other.
    key: i64,
}

pub struct Pg {
    conf: Conf,
    local: tokio::sync::Mutex<Local>,
    uploaded: bool,
    /// Transactions of this server waiting for the local copy.
    waiting: std::sync::atomic::AtomicUsize,
    leader: AtomicBool,
    leading: AtomicBool,
    /// Held while this process uses its cache file, so a later start can tell stale caches.
    _lock: Option<fs::File>,
}

struct Local {
    path: PathBuf,
    conn: Option<Connection>,
    remote: Option<Remote>,
    /// The page version the local file holds; -1 means unknown, load every page.
    version: i64,
    /// Salt and offset after the last WAL commit frame already sent to Postgres.
    wal: Option<(u32, u32, u64)>,
    /// Since when this server's connection holds the cluster lock (a session
    /// advisory lock). While it does, no other server writes, so the local
    /// copy is current and a read needs no round trip.
    held: Option<std::time::Instant>,
    /// Set when this start uploaded an existing SQLite file to an empty Postgres.
    uploaded: bool,
}

/// How long a busy server keeps the cluster lock before it lets another
/// server have a turn. An idle server gives it back at once.
const SLICE: Duration = Duration::from_millis(20);

struct Remote {
    client: Client,
    chunk: Statement,
    upsert: Statement,
    bump: Statement,
}

struct Locked {
    version: i64,
    count: i64,
    page_size: i64,
    pages: Vec<(i64, Vec<u8>)>,
}

/// A bytea in the text format Postgres uses by default (`\\x` and hex).
fn unhex_bytea(text: &str) -> Result<Vec<u8>, Boxed> {
    let hex = text.strip_prefix("\\x").ok_or("bytea is not in hex format")?;
    if hex.len() % 2 != 0 {
        return Err("odd bytea length".into());
    }
    (0..hex.len() / 2)
        .map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).map_err(|e| e.into()))
        .collect()
}

struct Captured {
    pages: Vec<(i64, Vec<u8>)>,
    count: i64,
    page_size: i64,
}

fn infra(what: &str, e: Boxed) -> Error {
    // The database's own message, never row data (pages are bytea parameters).
    let detail = match e.downcast_ref::<tokio_postgres::Error>().and_then(|p| p.as_db_error()) {
        Some(db) => format!("{} ({})", db.message(), db.code().code()),
        None => e.to_string(),
    };
    eprintln!("Untl Postgres storage: {what}: {detail}");
    Error::internal()
}

fn valid_schema(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 48
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        && !s.as_bytes()[0].is_ascii_digit()
}

fn lock_key(schema: &str) -> i64 {
    // FNV-1a: stable across builds and replicas.
    let mut h: u64 = 0xcbf29ce484222325;
    for b in format!("untl-storage:{schema}").bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h as i64
}

#[cfg(test)]
pub fn lock_key_for_tests(schema: &str) -> i64 {
    lock_key(schema)
}

fn make_tls() -> Result<tokio_postgres_rustls::MakeRustlsConnect, Boxed> {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    if let Some(file) = std::env::var_os("UNTL_DATABASE_CA_FILE") {
        for cert in CertificateDer::pem_file_iter(&file)? {
            roots.add(cert?)?;
        }
    }
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tokio_postgres_rustls::MakeRustlsConnect::new(config))
}

impl Conf {
    fn new(url: &str, schema: &str) -> Result<Self, Boxed> {
        if !valid_schema(schema) {
            return Err("UNTL_DATABASE_SCHEMA must be lower-case letters, digits and _".into());
        }
        let mut config: tokio_postgres::Config = url
            .parse()
            .map_err(|_| "UNTL_DATABASE_URL is not a Postgres connection string")?;
        config.application_name(&format!("untl:{schema}"));
        config.connect_timeout(Duration::from_secs(10));
        config.keepalives(true);
        config.keepalives_idle(Duration::from_secs(10));
        let tls = config.get_ssl_mode() != tokio_postgres::config::SslMode::Disable;
        Ok(Self { config, tls, schema: schema.into(), key: lock_key(schema) })
    }
    fn table(&self, name: &str) -> String {
        format!("\"{}\".{name}", self.schema)
    }
    async fn connect(&self) -> Result<Client, Boxed> {
        if self.tls {
            let (client, conn) = self.config.connect(make_tls()?).await?;
            tokio::spawn(async move {
                if let Err(e) = conn.await {
                    eprintln!("Untl Postgres storage: connection closed: {e}");
                }
            });
            Ok(client)
        } else {
            let (client, conn) = self.config.connect(tokio_postgres::NoTls).await?;
            tokio::spawn(async move {
                if let Err(e) = conn.await {
                    eprintln!("Untl Postgres storage: connection closed: {e}");
                }
            });
            Ok(client)
        }
    }
    async fn remote(&self) -> Result<Remote, Boxed> {
        let client = self.connect().await?;
        let (meta, pages) = (self.table("untl_meta"), self.table("untl_pages"));
        Ok(Remote {
            chunk: client
                .prepare(&format!("SELECT pgno, data FROM {pages} WHERE pgno > $1 ORDER BY pgno LIMIT 512"))
                .await?,
            upsert: client
                .prepare(&format!(
                    "INSERT INTO {pages}(pgno, version, data) SELECT p, $3, d FROM unnest($1::int8[], $2::bytea[]) AS t(p, d)
                     ON CONFLICT (pgno) DO UPDATE SET version=excluded.version, data=excluded.data"
                ))
                .await?,
            // Division by zero when the stored version is not $1 - 1: the
            // error aborts the transaction, so its pages are not kept either.
            bump: client
                .prepare(&format!(
                    "WITH gone AS (DELETE FROM {pages} WHERE pgno > $2::int8),
                     up AS (UPDATE {meta} SET version=$1::int8, page_count=$2::int8, page_size=$3::int4, updated_at=now()
                            WHERE id=1 AND version=$1::int8 - 1 RETURNING 1)
                     SELECT 1 / (SELECT count(*)::int FROM up)"
                ))
                .await?,
            client,
        })
    }
}

impl Remote {
    /// The cluster lock, the newest version and, with `since`, the pages
    /// written after that version, in one round trip. Separate statements:
    /// each takes its own snapshot, so the reads happen after the lock is
    /// granted and see the last writer. `lock` is the statement that takes
    /// the lock (empty when this session already holds it).
    async fn lock_and_read(&self, lock: &str, conf: &Conf, since: Option<i64>) -> Result<Locked, Boxed> {
        let mut sql = format!("{lock} SELECT version, page_count, page_size FROM {} WHERE id=1;", conf.table("untl_meta"));
        if let Some(v) = since {
            sql.push_str(&format!(" SELECT pgno, data FROM {} WHERE version > {v};", conf.table("untl_pages")));
        }
        let mut meta = None;
        let mut pages = Vec::new();
        for message in self.client.simple_query(&sql).await? {
            let tokio_postgres::SimpleQueryMessage::Row(row) = message else { continue };
            let num = |i: usize| -> Result<i64, Boxed> { Ok(row.get(i).ok_or("no value")?.parse::<i64>()?) };
            match row.len() {
                3 => meta = Some((num(0)?, num(1)?, num(2)?)),
                2 => pages.push((num(0)?, unhex_bytea(row.get(1).ok_or("no page")?)?)),
                _ => {}
            }
        }
        let (version, count, page_size) = meta.ok_or("the storage version row is missing")?;
        Ok(Locked { version, count, page_size, pages })
    }
    async fn all_pages(&self) -> Result<Vec<(i64, Vec<u8>)>, Boxed> {
        let mut out = Vec::new();
        let mut last = 0i64;
        loop {
            let rows = self.client.query(&self.chunk, &[&last]).await?;
            if rows.is_empty() {
                return Ok(out);
            }
            for r in rows {
                last = r.get(0);
                out.push((last, r.get(1)));
            }
        }
    }
    /// Send the pages, the new version and `COMMIT` in one transaction. With
    /// `begin` the transaction starts here. The last batch of pages, the
    /// version and the commit go out together (one round trip). The version
    /// update is fenced: it fails, and the whole transaction with it, unless
    /// the stored version is still `version - 1`, so a server can never
    /// overwrite pages it did not see.
    async fn push_commit(&self, version: i64, cap: &Captured, begin: bool) -> Result<(), Boxed> {
        let parts: Vec<_> = cap.pages.chunks(512).collect();
        let args = |part: &[(i64, Vec<u8>)]| -> (Vec<i64>, Vec<Vec<u8>>) {
            (part.iter().map(|p| p.0).collect(), part.iter().map(|p| p.1.clone()).collect())
        };
        let last = parts.len().saturating_sub(1);
        if last > 0 {
            if begin {
                self.client.batch_execute("BEGIN").await?;
            }
            for part in &parts[..last] {
                let (pgnos, data) = args(part);
                self.client.execute(&self.upsert, &[&pgnos, &data, &version]).await?;
            }
        }
        let open = async {
            if begin && last == 0 { self.client.batch_execute("BEGIN").await } else { Ok(()) }
        };
        let (pgnos, data) = args(parts.last().copied().unwrap_or(&[]));
        let page_size = cap.page_size as i32;
        let upsert = async {
            if pgnos.is_empty() { Ok(0) } else { self.client.execute(&self.upsert, &[&pgnos, &data, &version]).await }
        };
        let bump_args: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [&version, &cap.count, &page_size];
        let bump = self.client.execute(&self.bump, &bump_args);
        let commit = self.client.batch_execute("COMMIT");
        tokio::try_join!(open, upsert, bump, commit)?;
        Ok(())
    }
}

/// Open the local copy with the settings this backend relies on: WAL, so each
/// commit appends exactly the pages it changed; no automatic checkpoint, so
/// those pages are still in the WAL when they are read; no fsync, because
/// Postgres holds the durable copy.
fn open_local(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=OFF;")?;
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.query_row("PRAGMA wal_autocheckpoint=0", [], |_| Ok(()))?;
    Ok(conn)
}

fn wal_path(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn remove(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn be32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// The pages committed to the WAL since `pos`, the last version of each, and
/// the database size in pages at the last commit. Frames after the last
/// commit frame belong to no committed transaction and are left out.
fn capture(path: &Path, pos: &mut Option<(u32, u32, u64)>) -> std::io::Result<Option<Captured>> {
    let mut bytes = Vec::new();
    match fs::File::open(wal_path(path, "-wal")) {
        Ok(mut f) => {
            f.read_to_end(&mut bytes)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    if bytes.len() < 32 {
        return Ok(None);
    }
    let magic = be32(&bytes, 0);
    if magic != 0x377f0682 && magic != 0x377f0683 {
        return Err(std::io::Error::other("not a WAL file"));
    }
    let page_size = be32(&bytes, 8) as usize;
    let salts = (be32(&bytes, 16), be32(&bytes, 20));
    let mut off = match *pos {
        Some((a, b, o)) if (a, b) == salts => o as usize,
        _ => 32,
    };
    let frame = 24 + page_size;
    let mut pending = std::collections::BTreeMap::new();
    let mut committed = std::collections::BTreeMap::new();
    let mut count = None;
    let mut end = off;
    while off + frame <= bytes.len() {
        if (be32(&bytes, off + 8), be32(&bytes, off + 12)) != salts {
            break;
        }
        let pgno = be32(&bytes, off) as i64;
        pending.insert(pgno, bytes[off + 24..off + frame].to_vec());
        let size = be32(&bytes, off + 4);
        off += frame;
        if size != 0 {
            committed.append(&mut pending);
            count = Some(size as i64);
            end = off;
        }
    }
    *pos = Some((salts.0, salts.1, end as u64));
    Ok(count.map(|count| Captured {
        pages: committed.into_iter().collect(),
        count,
        page_size: page_size as i64,
    }))
}

/// Move the WAL into the main file and empty it, so the WAL holds only the
/// next transaction and the main file is a complete copy.
fn checkpoint(conn: &Connection, path: &Path, pos: &mut Option<(u32, u32, u64)>) -> rusqlite::Result<()> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    if fs::metadata(wal_path(path, "-wal")).map(|m| m.len() == 0).unwrap_or(true) {
        *pos = None;
    }
    Ok(())
}

/// Write pages fetched from Postgres into the local file. The connection is
/// closed, so SQLite reads the file again afterwards.
fn write_pages(path: &Path, page_size: i64, count: i64, pages: &[(i64, Vec<u8>)], full: bool) -> std::io::Result<()> {
    if full {
        remove(path)?;
    }
    remove(&wal_path(path, "-wal"))?;
    remove(&wal_path(path, "-shm"))?;
    let file = fs::OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(path)?;
    for (pgno, data) in pages {
        if *pgno < 1 || data.len() as i64 != page_size {
            return Err(std::io::Error::other("bad page from Postgres"));
        }
        file.write_all_at(data, ((pgno - 1) * page_size) as u64)?;
    }
    file.set_len((count * page_size) as u64)?;
    Ok(())
}

/// Every page of a closed SQLite file, for the first upload.
fn file_pages(path: &Path) -> std::io::Result<Captured> {
    let bytes = fs::read(path)?;
    if bytes.len() < 100 {
        return Err(std::io::Error::other("empty database file"));
    }
    let raw = u16::from_be_bytes([bytes[16], bytes[17]]) as usize;
    let page_size = if raw == 1 { 65536 } else { raw };
    if page_size < 512 || bytes.len() % page_size != 0 {
        return Err(std::io::Error::other("database file size is not whole pages"));
    }
    let pages = bytes
        .chunks(page_size)
        .enumerate()
        .map(|(i, p)| (i as i64 + 1, p.to_vec()))
        .collect::<Vec<_>>();
    Ok(Captured { count: pages.len() as i64, pages, page_size: page_size as i64 })
}

type Job<T> = Box<dyn FnOnce(&mut Connection) -> Outcome<T> + Send>;

impl Local {
    /// Connect if needed, take the cluster lock unless this server holds it,
    /// and fetch the pages other servers wrote. Changes nothing local, so a
    /// failure here can be retried on a new connection.
    async fn prepare(&mut self, conf: &Conf) -> Result<Prepared, Boxed> {
        if self.remote.is_none() {
            self.held = None;
            self.remote = Some(conf.remote().await?);
        }
        let remote = self.remote.as_ref().expect("connected");
        if self.held.is_some() && self.version > 0 {
            return Ok(Prepared { version: self.version, count: 0, page_size: 0, stale: false, full: false, fetched: Vec::new() });
        }
        let lock = if self.held.is_some() { String::new() } else { format!("SELECT pg_advisory_lock({});", conf.key) };
        // The pages written since this copy's version come in the same round trip.
        let since = (self.version > 0).then_some(self.version);
        let locked = remote.lock_and_read(&lock, conf, since).await?;
        self.held.get_or_insert_with(std::time::Instant::now);
        let Locked { version, count, page_size, pages } = locked;
        if version == 0 {
            return Err("Postgres storage is not initialised".into());
        }
        let stale = version != self.version;
        let full = stale && (self.version <= 0 || version < self.version);
        let fetched = if !stale {
            Vec::new()
        } else if full {
            remote.all_pages().await?
        } else {
            pages
        };
        Ok(Prepared { version, count, page_size, stale, full, fetched })
    }

    /// Give the cluster lock back. A failure drops the connection, which
    /// gives it back too.
    async fn release(&mut self, conf: &Conf) {
        if self.held.take().is_none() {
            return;
        }
        if let Some(remote) = &self.remote
            && remote.client.simple_query(&format!("SELECT pg_advisory_unlock({})", conf.key)).await.is_ok()
        {
            return;
        }
        self.remote = None;
    }

    /// One step under the cluster lock. The outer `Err` is a storage failure;
    /// the inner `Outcome` is what `f` returned.
    async fn step<T: Send + 'static>(&mut self, prepared: Prepared, f: Job<T>) -> Result<Outcome<T>, Boxed> {
        let Prepared { version, count, page_size, stale, full, fetched } = prepared;
        let remote = self.remote.as_ref().expect("connected");
        // From here the local file may change: until Postgres has the same
        // pages, the local copy counts as unknown.
        self.version = -1;
        let conn = self.conn.take();
        let path = self.path.clone();
        let mut wal = self.wal.take();
        let (conn, result, captured, wal) = tokio::task::spawn_blocking(move || -> Result<_, Boxed> {
            let mut conn = conn;
            if stale {
                drop(conn.take());
                write_pages(&path, page_size, count, &fetched, full)?;
                wal = None;
            }
            let mut conn = match conn {
                Some(c) => c,
                None => open_local(&path)?,
            };
            let result = f(&mut conn);
            let captured = capture(&path, &mut wal)?;
            checkpoint(&conn, &path, &mut wal)?;
            Ok((conn, result, captured, wal))
        })
        .await??;
        self.conn = Some(conn);
        self.wal = wal;
        let next = match captured.filter(|c| !c.pages.is_empty()) {
            Some(cap) => {
                remote.push_commit(version + 1, &cap, true).await?;
                version + 1
            }
            // A read: nothing to send.
            None => version,
        };
        self.version = next;
        Ok(result)
    }

    async fn run<T: Send + 'static>(&mut self, conf: &Conf, f: Job<T>) -> Outcome<T> {
        let prepared = match self.prepare(conf).await {
            Ok(p) => p,
            Err(first) => {
                // A dropped connection (Postgres restarted or failed over):
                // nothing changed yet, so connect again and retry once.
                self.remote = None;
                match self.prepare(conf).await {
                    Ok(p) => p,
                    Err(e) => {
                        self.remote = None;
                        eprintln!("Untl Postgres storage: retried after: {first}");
                        return Err(infra("cannot reach Postgres", e));
                    }
                }
            }
        };
        match self.step(prepared, f).await {
            Ok(result) => result,
            Err(e) => {
                // Drop the connection: Postgres rolls the transaction back and
                // frees the lock. The local copy loads again next time.
                self.remote = None;
                self.held = None;
                self.version = -1;
                Err(infra("transaction failed", e))
            }
        }
    }
}

struct Prepared {
    version: i64,
    count: i64,
    page_size: i64,
    stale: bool,
    full: bool,
    fetched: Vec<(i64, Vec<u8>)>,
}

impl Pg {
    /// Connect, create the storage tables under the cluster lock, and make the
    /// local copy. With an empty Postgres the first server uploads `seed` (an
    /// existing SQLite database) or a new database; every later server
    /// downloads the pages. `init` creates or upgrades the app tables.
    pub fn open(
        url: &str,
        schema: &str,
        cache: PathBuf,
        seed: Option<PathBuf>,
        init: fn(&Connection) -> Outcome<()>,
    ) -> Result<Self, Boxed> {
        let conf = Conf::new(url, schema)?;
        let lock = claim_cache(&cache)?;
        let boot = conf.clone();
        let local = std::thread::spawn(move || -> Result<Local, Boxed> {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
            rt.block_on(bootstrap(boot, cache, seed, init))
        })
        .join()
        .map_err(|_| "Postgres storage start-up panicked")??;
        SHARED.store(true, Ordering::Relaxed);
        Ok(Self {
            conf,
            uploaded: local.uploaded,
            local: tokio::sync::Mutex::new(local),
            waiting: std::sync::atomic::AtomicUsize::new(0),
            leader: AtomicBool::new(false),
            leading: AtomicBool::new(false),
            _lock: lock,
        })
    }

    pub async fn transact<T: Send + 'static>(
        self: &Arc<Self>,
        f: impl FnOnce(&mut Connection) -> Outcome<T> + Send + 'static,
    ) -> Outcome<T> {
        // A spawned task finishes even when the caller goes away (a closed
        // HTTP request), so a local commit is always followed by its upload.
        let pg = self.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        pg.waiting.fetch_add(1, Ordering::SeqCst);
        tokio::spawn(async move {
            let mut local = pg.local.lock().await;
            pg.waiting.fetch_sub(1, Ordering::SeqCst);
            let result = local.run(&pg.conf, Box::new(f)).await;
            let _ = tx.send(result);
            // Keep the lock while more work waits here, for one slice at most;
            // give it back when idle, after the caller already has its answer.
            let busy = pg.waiting.load(Ordering::SeqCst) > 0;
            if local.held.is_some_and(|since| !busy || since.elapsed() >= SLICE) {
                local.release(&pg.conf).await;
            }
        });
        rx.await.map_err(|_| Error::internal())?
    }

    /// Write a SQLite copy of the newest version to `target` (`VACUUM INTO`).
    pub async fn export(self: &Arc<Self>, target: String) -> Outcome<()> {
        let pg = self.clone();
        tokio::spawn(async move {
            let mut local = pg.local.lock().await;
            // An empty request brings the local copy to the newest version
            // and takes the cluster lock, so nothing changes while it is copied.
            local.run(&pg.conf, Box::new(|_| Ok(()))).await?;
            let conn = local.conn.take().ok_or_else(Error::internal)?;
            let copied = tokio::task::spawn_blocking(move || {
                let r = conn.execute("VACUUM INTO ?1", [&target]);
                (conn, r)
            })
            .await
            .map_err(|_| Error::internal())?;
            local.conn = Some(copied.0);
            local.release(&pg.conf).await;
            copied.1.map(|_| ()).map_err(|e| infra("export failed", e.into()))
        })
        .await
        .map_err(|_| Error::internal())?
    }

    /// Whether this start uploaded the SQLite file it was given.
    pub fn uploaded(&self) -> bool {
        self.uploaded
    }

    pub fn is_leader(&self) -> bool {
        self.leader.load(Ordering::Relaxed)
    }

    /// Hold a session advisory lock on a connection of its own while this
    /// server may run background sweeps. One server holds it at a time;
    /// Postgres frees it when that server's connection ends.
    pub fn lead(self: &Arc<Self>) {
        if self.leading.swap(true, Ordering::Relaxed) {
            return;
        }
        let pg = self.clone();
        tokio::spawn(async move {
            let key = pg.conf.key.wrapping_add(1);
            loop {
                let client = match pg.conf.connect().await {
                    Ok(c) => c,
                    Err(e) => {
                        eprintln!("Untl Postgres storage: leader lease cannot connect: {e}");
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        continue;
                    }
                };
                loop {
                    let ok = if pg.is_leader() {
                        client.simple_query("SELECT 1").await.is_ok()
                    } else {
                        match client.query_one("SELECT pg_try_advisory_lock($1)", &[&key]).await {
                            Ok(row) => {
                                if row.get::<_, bool>(0) {
                                    pg.leader.store(true, Ordering::Relaxed);
                                    eprintln!("Untl Postgres storage: this server now runs the background sweeps.");
                                }
                                true
                            }
                            Err(_) => false,
                        }
                    };
                    if !ok {
                        if pg.leader.swap(false, Ordering::Relaxed) {
                            eprintln!("Untl Postgres storage: lost the leader lease; background sweeps stop here.");
                        }
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(if pg.is_leader() { 1 } else { 3 })).await;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
    }
}

/// Use a cache file of this process's own, and remove cache files of
/// processes that ended (their lock file is no longer locked).
/// Only server caches (`<stem>.pgcache-<pid>.sqlite3`) are claimed; a test's
/// in-place copy may be opened twice, as a SQLite file may.
fn claim_cache(cache: &Path) -> Result<Option<fs::File>, Boxed> {
    if !cache.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.contains(".pgcache-")) {
        return Ok(None);
    }
    let lock_path = wal_path(cache, ".lock");
    if let (Some(dir), Some(name)) = (cache.parent(), cache.file_name().and_then(|n| n.to_str())) {
        if let Some(stem) = name.split(".pgcache-").next().filter(|_| name.contains(".pgcache-")) {
            for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
                let other = entry.file_name().to_string_lossy().to_string();
                if other.starts_with(&format!("{stem}.pgcache-")) && other.ends_with(".lock") && entry.path() != lock_path {
                    let Ok(f) = fs::OpenOptions::new().write(true).open(entry.path()) else { continue };
                    if f.try_lock().is_ok() {
                        let base = entry.path().with_extension("");
                        for suffix in ["", "-wal", "-shm"] {
                            let _ = remove(&wal_path(&base, suffix));
                        }
                        let _ = remove(&entry.path());
                    }
                }
            }
        }
        let file = fs::OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(&lock_path)?;
        file.try_lock().map_err(|_| "another process uses this Postgres cache file")?;
        return Ok(Some(file));
    }
    Ok(None)
}

async fn bootstrap(conf: Conf, cache: PathBuf, seed: Option<PathBuf>, init: fn(&Connection) -> Outcome<()>) -> Result<Local, Boxed> {
    let client = conf.connect().await?;
    let (meta, pages) = (conf.table("untl_meta"), conf.table("untl_pages"));
    // Migrations: idempotent, and under the cluster lock, so servers that
    // start together do not race.
    client
        .batch_execute(&format!(
            "BEGIN; SELECT pg_advisory_xact_lock({key});
             CREATE SCHEMA IF NOT EXISTS \"{schema}\";
             CREATE TABLE IF NOT EXISTS {meta}(
                 id int PRIMARY KEY CHECK (id = 1), version bigint NOT NULL, page_count bigint NOT NULL,
                 page_size int NOT NULL, format int NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now());
             CREATE TABLE IF NOT EXISTS {pages}(
                 pgno bigint PRIMARY KEY, version bigint NOT NULL, data bytea NOT NULL);
             CREATE INDEX IF NOT EXISTS untl_pages_version ON {pages}(version);
             INSERT INTO {meta}(id, version, page_count, page_size) VALUES (1, 0, 0, 0) ON CONFLICT DO NOTHING;
             COMMIT;",
            key = conf.key,
            schema = conf.schema,
        ))
        .await?;
    drop(client);
    let mut local = Local { path: cache.clone(), conn: None, remote: Some(conf.remote().await?), version: -1, wal: None, held: None, uploaded: false };
    let remote = local.remote.as_ref().expect("connected");
    let version = remote
        .lock_and_read(&format!("BEGIN; SELECT pg_advisory_xact_lock({});", conf.key), &conf, None)
        .await?
        .version;
    if version == 0 {
        // The first server: upload a database.
        let path = cache.clone();
        let cap = tokio::task::spawn_blocking(move || -> Result<(Captured, bool), Boxed> {
            let mut uploaded = false;
            match seed.filter(|s| s.exists()) {
                Some(s) if s != path => {
                    uploaded = true;
                    for suffix in ["", "-wal", "-shm"] {
                        remove(&wal_path(&path, suffix))?;
                    }
                    let src = Connection::open_with_flags(&s, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                    src.execute("VACUUM INTO ?1", [path.to_string_lossy()])?;
                    eprintln!("Untl Postgres storage: uploading the SQLite database {} to an empty Postgres.", s.display());
                }
                Some(_) => {}
                None => {
                    for suffix in ["", "-wal", "-shm"] {
                        remove(&wal_path(&path, suffix))?;
                    }
                }
            }
            let conn = open_local(&path)?;
            init(&conn).map_err(|_| "could not create the app tables")?;
            let mut pos = None;
            checkpoint(&conn, &path, &mut pos)?;
            drop(conn);
            Ok((file_pages(&path)?, uploaded))
        })
        .await??;
        let (cap, uploaded) = cap;
        local.uploaded = uploaded;
        remote.push_commit(1, &cap, false).await?;
        local.version = 1;
        local.conn = Some(open_local(&cache)?);
    } else {
        remote.client.batch_execute("ROLLBACK").await?;
        if seed.as_ref().is_some_and(|s| s != &cache && s.exists()) {
            eprintln!(
                "Untl Postgres storage: Postgres already holds data, so the SQLite file {} is not used.",
                seed.as_ref().expect("checked").display()
            );
        }
        // A later server: download every page, then create or upgrade the app
        // tables through the normal locked path.
        local.run(&conf, Box::new(move |conn: &mut Connection| init(conn))).await.map_err(|_| "could not create the app tables")?;
    }
    // The bootstrap connection belongs to this short-lived runtime; the
    // server connects again on its own runtime. Closing it frees the lock.
    local.remote = None;
    local.held = None;
    Ok(local)
}
