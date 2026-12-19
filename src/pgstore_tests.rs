//! Postgres storage with several servers. These run only with
//! `UNTL_TEST_DATABASE_URL` set (a throwaway Postgres 17, see docs/self-host.md);
//! without it every test returns at once.
use crate::{db::Database, model::token};
use rusqlite::{OptionalExtension, params};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

fn url() -> Option<String> {
    std::env::var("UNTL_TEST_DATABASE_URL").ok().filter(|v| !v.is_empty())
}

fn schema() -> String {
    format!("r_{}", token().to_ascii_lowercase().replace(|c: char| !c.is_ascii_alphanumeric(), ""))[..30].to_string()
}

fn dir() -> PathBuf {
    let d = PathBuf::from("target").join(format!("pg-{}", token()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// One "server": its own cache file, the shared schema.
fn replica(url: &str, schema: &str, dir: &std::path::Path, name: &str) -> Database {
    Database::open_pg(url, schema, dir.join(format!("{name}.sqlite3")), None).unwrap()
}

async fn add_owner(db: &Database, email: &str) -> i64 {
    let email = email.to_string();
    db.transact(move |c, _| {
        c.execute("INSERT INTO owners(email,name,hash) VALUES(?1,'n','h')", [&email])?;
        Ok(c.last_insert_rowid())
    })
    .await
    .unwrap()
}

async fn owners(db: &Database) -> Vec<String> {
    db.transact(|c, _| {
        let mut s = c.prepare("SELECT email FROM owners ORDER BY id")?;
        let v = s.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        Ok(v)
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replicas_see_each_others_writes() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    add_owner(&a, "one@example.com").await;
    assert_eq!(owners(&b).await, ["one@example.com"]);
    add_owner(&b, "two@example.com").await;
    add_owner(&a, "three@example.com").await;
    assert_eq!(owners(&a).await, owners(&b).await);
    assert_eq!(owners(&b).await.len(), 3);
    // A third server that starts later downloads everything.
    let c = replica(&url, &schema, &dir, "c");
    assert_eq!(owners(&c).await, owners(&a).await);
    // A unique constraint holds across servers.
    let dup = b
        .transact(|c, _| {
            c.execute("INSERT INTO owners(email,name,hash) VALUES('one@example.com','n','h')", [])?;
            Ok(())
        })
        .await;
    assert!(dup.is_err());
    // A rolled-back request leaves nothing behind on any server.
    let failed: crate::api::Outcome<()> = a
        .transact(|c, _| {
            c.execute("INSERT INTO owners(email,name,hash) VALUES('gone@example.com','n','h')", [])?;
            Err(crate::api::Error::internal())
        })
        .await;
    assert!(failed.is_err());
    assert!(!owners(&c).await.contains(&"gone@example.com".to_string()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn concurrent_writes_on_two_replicas_lose_nothing() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    a.transact(|c, _| {
        c.execute_batch("CREATE TABLE IF NOT EXISTS counter(id INTEGER PRIMARY KEY, n INTEGER NOT NULL); INSERT INTO counter VALUES(1,0);")?;
        Ok(())
    })
    .await
    .unwrap();
    let mut tasks = Vec::new();
    for i in 0..80 {
        let db = if i % 2 == 0 { a.clone() } else { b.clone() };
        tasks.push(tokio::spawn(async move {
            // Read, then write: the pattern that loses updates without one writer at a time.
            db.transact(|c, _| {
                let n: i64 = c.query_row("SELECT n FROM counter WHERE id=1", [], |r| r.get(0))?;
                c.execute("UPDATE counter SET n=?1 WHERE id=1", [n + 1])?;
                Ok(())
            })
            .await
            .unwrap()
        }));
    }
    for t in tasks {
        t.await.unwrap();
    }
    for db in [&a, &b] {
        let n: i64 = db.transact(|c, _| Ok(c.query_row("SELECT n FROM counter WHERE id=1", [], |r| r.get(0))?)).await.unwrap();
        assert_eq!(n, 80);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_replica_runs_the_sweepers_and_another_takes_over() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let runs = Arc::new(AtomicUsize::new(0));
    let sweeper = |running: Arc<AtomicUsize>, most: Arc<AtomicUsize>, runs: Arc<AtomicUsize>| {
        move || {
            let (running, most, runs) = (running.clone(), most.clone(), runs.clone());
            async move {
                // Count this sweeper as running until it is stopped.
                struct Running(Arc<AtomicUsize>);
                impl Drop for Running {
                    fn drop(&mut self) {
                        self.0.fetch_sub(1, Ordering::SeqCst);
                    }
                }
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                let _guard = Running(running.clone());
                most.fetch_max(now, Ordering::SeqCst);
                loop {
                    runs.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }
    };
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    a.background(sweeper(running.clone(), most.clone(), runs.clone()));
    b.background(sweeper(running.clone(), most.clone(), runs.clone()));
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if running.load(Ordering::SeqCst) == 1 {
            break;
        }
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(running.load(Ordering::SeqCst), 1, "exactly one replica sweeps");
    assert_eq!(most.load(Ordering::SeqCst), 1, "never two at once");
    assert!(a.is_leader() ^ b.is_leader());
    // The leader's Postgres sessions end (a crashed server, a cut network).
    let leader_is_a = a.is_leader();
    let admin = connect(&url).await;
    admin
        .execute(
            "SELECT pg_terminate_backend(l.pid) FROM pg_locks l WHERE l.locktype='advisory' AND l.granted
               AND l.objsubid=1 AND ((l.classid::bigint << 32) | l.objid::bigint) = $1 AND l.pid<>pg_backend_pid()",
            &[&crate::pgstore::lock_key_for_tests(&schema).wrapping_add(1)],
        )
        .await
        .unwrap();
    let before = runs.load(Ordering::SeqCst);
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if (a.is_leader() || b.is_leader()) && running.load(Ordering::SeqCst) == 1 && runs.load(Ordering::SeqCst) > before + 5 {
            break;
        }
    }
    assert_eq!(most.load(Ordering::SeqCst), 1, "never two at once, also during takeover");
    assert_eq!(running.load(Ordering::SeqCst), 1);
    assert!(a.is_leader() ^ b.is_leader());
    // Either server may win the lease again; the point is one runs.
    let _ = leader_is_a;
    // Both servers still read and write after their connections were cut.
    add_owner(&a, "after@example.com").await;
    assert!(owners(&b).await.contains(&"after@example.com".to_string()));
}

async fn connect(url: &str) -> tokio_postgres::Client {
    let (client, conn) = tokio_postgres::connect(url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(conn);
    client
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cut_connection_reconnects_and_resyncs() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    add_owner(&a, "x@example.com").await;
    let admin = connect(&url).await;
    admin
        .execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name=$1 AND pid<>pg_backend_pid()",
            &[&format!("untl:{schema}")],
        )
        .await
        .unwrap();
    // The first call after the cut may fail; the next one reconnects.
    let _ = owners(&a).await.len();
    let _ = a.transact(|_, _| Ok(())).await;
    add_owner(&b, "y@example.com").await;
    assert_eq!(owners(&a).await, ["x@example.com", "y@example.com"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_existing_sqlite_database_is_uploaded_once() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let file = dir.join("state.sqlite3");
    let old = Database::open_sqlite(file.clone()).unwrap();
    add_owner(&old, "kept@example.com").await;
    drop(old);
    let before = std::fs::read(&file).unwrap();
    let a = Database::open_pg(&url, &schema, dir.join("a.sqlite3"), Some(file.clone())).unwrap();
    assert_eq!(owners(&a).await, ["kept@example.com"]);
    add_owner(&a, "new@example.com").await;
    // The SQLite file itself is never changed.
    assert_eq!(std::fs::read(&file).unwrap(), before);
    // A second server with the same file does not upload it again.
    let b = Database::open_pg(&url, &schema, dir.join("b.sqlite3"), Some(file.clone())).unwrap();
    assert_eq!(owners(&b).await, ["kept@example.com", "new@example.com"]);
    let shared_rates: Option<String> = b
        .transact(|c, _| Ok(c.query_row("SELECT name FROM sqlite_master WHERE name='shared_rates'", [], |r| r.get(0)).optional()?))
        .await
        .unwrap();
    assert!(shared_rates.is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn servers_starting_together_create_the_tables_once() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let mut starts = Vec::new();
    for i in 0..4 {
        let (url, schema, dir) = (url.clone(), schema.clone(), dir.clone());
        starts.push(std::thread::spawn(move || replica(&url, &schema, &dir, &format!("s{i}"))));
    }
    let dbs: Vec<Database> = starts.into_iter().map(|t| t.join().unwrap()).collect();
    add_owner(&dbs[0], "a@example.com").await;
    for db in &dbs {
        assert_eq!(owners(db).await, ["a@example.com"]);
    }
    let n: i64 = dbs[3]
        .transact(|c, _| {
            Ok(c.query_row("SELECT count(*) FROM owners WHERE email=?1", params!["a@example.com"], |r| r.get(0))?)
        })
        .await
        .unwrap();
    assert_eq!(n, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn large_transactions_and_shrinking_files_replicate() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    // Larger than the page cache, so SQLite spills pages to the WAL before commit.
    a.transact(|c, _| {
        c.execute_batch("CREATE TABLE blob(id INTEGER PRIMARY KEY, body TEXT NOT NULL)")?;
        let mut s = c.prepare("INSERT INTO blob(body) VALUES(?1)")?;
        let body = "x".repeat(4000);
        for _ in 0..3000 {
            s.execute([&body])?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let n: i64 = b.transact(|c, _| Ok(c.query_row("SELECT count(*) FROM blob", [], |r| r.get(0))?)).await.unwrap();
    assert_eq!(n, 3000);
    b.transact(|c, _| {
        c.execute("DELETE FROM blob WHERE id>10", [])?;
        Ok(())
    })
    .await
    .unwrap();
    let (n, check): (i64, String) = a
        .transact(|c, _| {
            Ok((
                c.query_row("SELECT count(*) FROM blob", [], |r| r.get(0))?,
                c.query_row("PRAGMA integrity_check", [], |r| r.get(0))?,
            ))
        })
        .await
        .unwrap();
    assert_eq!((n, check.as_str()), (10, "ok"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_write_that_missed_another_write_is_refused_and_leaves_nothing() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    let b = replica(&url, &schema, &dir, "b");
    add_owner(&a, "first@example.com").await;
    // While A runs a request (it holds the cluster lock), the stored version
    // moves on without the lock: what a server with a cut, unnoticed
    // connection would see. A's write must not land on top of it.
    let admin = connect(&url).await;
    let slow = {
        let a = a.clone();
        tokio::spawn(async move {
            a.transact(|c, _| {
                std::thread::sleep(Duration::from_millis(400));
                c.execute("INSERT INTO owners(email,name,hash) VALUES('lost@example.com','n','h')", [])?;
                Ok(())
            })
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(150)).await;
    admin
        .execute(&format!("UPDATE \"{schema}\".untl_meta SET version=version+1 WHERE id=1"), &[])
        .await
        .unwrap();
    assert!(slow.await.unwrap().is_err(), "the fenced write fails");
    // Neither server keeps the refused write; both still work.
    assert_eq!(owners(&b).await, ["first@example.com"]);
    assert_eq!(owners(&a).await, ["first@example.com"]);
    add_owner(&a, "next@example.com").await;
    assert_eq!(owners(&b).await, ["first@example.com", "next@example.com"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn export_writes_a_sqlite_copy_that_opens_on_its_own() {
    let Some(url) = url() else { return };
    let (schema, dir) = (schema(), dir());
    let a = replica(&url, &schema, &dir, "a");
    add_owner(&a, "kept@example.com").await;
    let b = replica(&url, &schema, &dir, "b");
    let out = dir.join("export.sqlite3");
    b.export_for_tests(out.to_string_lossy().to_string()).await.unwrap();
    let copy = Database::open_sqlite(out).unwrap();
    assert_eq!(owners(&copy).await, ["kept@example.com"]);
}
