//! Recall: a local BM25 index over the workspace's call recordings (Fireflies)
//! and Slack messages, so the builder and Studio can pull the passages that
//! matter with a link back to the source record.
//!
//! The index is built only from saved lists (approved fields, never the
//! connection key or any field that looks like a credential). Each workspace
//! has its own rows in the index tables, and a query reads only the workspace
//! the session acts on. The index is rebuilt when a list is saved, refreshed
//! or removed, and lazily on query if the lists changed behind its back.
//!
//! BM25 is the usual Okapi formula (k1 = 1.2, b = 0.75), scored in Rust over
//! the per-document term counts stored in SQLite.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::post};
use rusqlite::{Connection, params, params_from_iter, types::Value as SqlValue};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

pub const MAX_QUERY_CHARS: usize = 500;
pub const MAX_QUERY_TERMS: usize = 32;
/// Most passages one workspace may hold in its index.
pub const MAX_CHUNKS: usize = 1_500;
/// Most (passage, term) rows one workspace may hold in its index.
pub const MAX_TERM_ROWS: usize = 80_000;
/// Longest passage kept in one chunk.
pub const MAX_PASSAGE_CHARS: usize = 1_000;
pub const MAX_LINK: usize = 500;
pub const DEFAULT_LIMIT: usize = 5;
pub const MAX_LIMIT: usize = 20;
/// Most passages the builder pulls into one build.
pub const BUILD_PASSAGES: usize = 3;
const MAX_TOKEN_CHARS: usize = 48;
const K1: f64 = 1.2;
const B: f64 = 0.75;

pub fn init(conn: &Connection) -> Outcome<()> {
    let legacy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('recall_terms') WHERE name='doc')",
        [],
        |row| row.get(0),
    )?;
    if !legacy {
        return ensure(conn);
    }

    // Rebuild each previously indexed workspace from its saved lists. A failed
    // rebuild must leave both the old index and its signatures intact.
    let tx = conn.unchecked_transaction()?;
    let workspaces = {
        let mut stmt = tx.prepare("SELECT workspace FROM recall_meta")?;
        stmt.query_map([], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    tx.execute_batch("DROP TABLE recall_terms; DROP TABLE recall_docs;")?;
    ensure(&tx)?;
    for workspace in workspaces {
        reindex(&tx, workspace)?;
    }
    tx.commit()?;

    // Hosted saves gzip the entire file, including pages freed by the upgrade.
    conn.execute_batch("VACUUM")?;
    Ok(())
}

fn ensure(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS recall_docs(
            doc_key INTEGER PRIMARY KEY, workspace INTEGER NOT NULL, id TEXT NOT NULL, dataset TEXT NOT NULL,
            dataset_name TEXT NOT NULL, kind TEXT NOT NULL, record_key TEXT NOT NULL,
            title TEXT NOT NULL, link TEXT NOT NULL, date TEXT NOT NULL, date_label TEXT NOT NULL,
            label TEXT NOT NULL, part TEXT NOT NULL, text TEXT NOT NULL, tokens INTEGER NOT NULL,
            UNIQUE(workspace, id));
        CREATE TABLE IF NOT EXISTS recall_terms(
            workspace INTEGER NOT NULL, doc_key INTEGER NOT NULL, term TEXT NOT NULL, tf INTEGER NOT NULL,
            PRIMARY KEY(workspace, doc_key, term)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS recall_terms_by_term ON recall_terms(workspace, term);
        CREATE TABLE IF NOT EXISTS recall_meta(
            workspace INTEGER PRIMARY KEY, signature TEXT NOT NULL,
            chunks INTEGER NOT NULL, truncated INTEGER NOT NULL);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new().route("/api/recall", post(recall))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    q: String,
    #[serde(default)]
    limit: Option<usize>,
}

async fn recall(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Query>,
) -> Outcome<Json<Value>> {
    let q = input.q.trim().to_string();
    if q.is_empty() {
        return Err(Error::bad("Type something to search for."));
    }
    if q.chars().count() > MAX_QUERY_CHARS {
        return Err(Error::bad("Keep the search under 500 characters."));
    }
    let limit = input.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    db.transact(move |conn, _| {
        let workspace = owner(conn, &h)?;
        let passages = search(conn, workspace, &q, limit)?;
        let count = passages.len();
        Ok(Json(json!({"passages": passages, "count": count})))
    })
    .await
}

/// Split text into lowercase alphanumeric terms.
pub fn tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = 0usize;
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            if chars < MAX_TOKEN_CHARS {
                for lc in ch.to_lowercase() {
                    cur.push(lc);
                }
                chars += 1;
            }
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
            chars = 0;
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Field names that can hold a credential are never indexed.
fn sensitive(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    matches!(
        n.as_str(),
        "key" | "token" | "api_key" | "apikey" | "secret" | "password" | "authorization"
            | "credential" | "cookie" | "access_token" | "bot_token" | "auth"
    ) || n.ends_with("_key")
        || n.ends_with("_token")
        || n.ends_with("_secret")
        || n.ends_with("password")
}

fn clean(s: &str, max: usize) -> String {
    let clean: String = s.chars().filter(|c| *c == '\n' || *c == '\t' || !c.is_control()).collect();
    let trimmed = clean.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        trimmed.chars().take(max.saturating_sub(1)).collect::<String>() + "…"
    }
}

fn field(row: &Map<String, Value>, name: &str, max: usize) -> String {
    if sensitive(name) {
        return String::new();
    }
    match row.get(name) {
        Some(Value::String(s)) => clean(s, max),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn date_label(date: &str) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let b = date.as_bytes();
    if b.len() >= 10 && b[4] == b'-' && b[7] == b'-'
        && let (Some(y), Some(m), Some(d)) = (
            date.get(0..4).and_then(|s| s.parse::<u32>().ok()),
            date.get(5..7).and_then(|s| s.parse::<usize>().ok()),
            date.get(8..10).and_then(|s| s.parse::<u32>().ok()),
        )
        && (1..=12).contains(&m)
    {
        return format!("{d} {} {y}", MONTHS[m - 1]);
    }
    clean(date, 24)
}

fn safe_link(raw: &str, fallback: &str) -> String {
    let clean: String = raw.trim().chars().filter(|c| !c.is_control() && !c.is_whitespace()).collect();
    if clean.starts_with("https://") && clean.len() <= MAX_LINK {
        return clean;
    }
    if fallback.starts_with("https://") && fallback.len() <= MAX_LINK {
        fallback.to_string()
    } else {
        String::new()
    }
}

fn split_chunks(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let end = (start + MAX_PASSAGE_CHARS).min(chars.len());
        let mut cut = end;
        if end < chars.len() {
            let floor = start + MAX_PASSAGE_CHARS * 3 / 4;
            if let Some(pos) = (floor..end).rev().find(|&i| chars[i] == '\n') {
                cut = pos + 1;
            } else if let Some(pos) = (floor..end).rev().find(|&i| chars[i].is_whitespace()) {
                cut = pos + 1;
            }
        }
        let piece: String = chars[start..cut].iter().collect();
        let piece = piece.trim().to_string();
        if !piece.is_empty() && !tokens(&piece).is_empty() {
            out.push(piece);
        }
        start = cut.max(start + 1);
    }
    out
}

struct Passage {
    dataset: String,
    dataset_name: String,
    kind: &'static str,
    record_key: String,
    title: String,
    link: String,
    date: String,
    date_label: String,
    label: String,
    part: &'static str,
    text: String,
}

fn record_key(row: &Map<String, Value>, key: &str, index: usize) -> String {
    let raw = if !key.is_empty() {
        field(row, key, 120)
    } else {
        let id = field(row, "id", 120);
        if !id.is_empty() { id } else { field(row, "ts", 120) }
    };
    if raw.is_empty() {
        format!("r{index}")
    } else {
        raw.chars()
            .map(|c| if c.is_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
            .collect()
    }
}

fn passages_for(set: &Value, dataset_id: &str, out: &mut Vec<Passage>) {
    let provider = set["provider"].as_str().unwrap_or_default();
    let kind = match provider {
        "fireflies" => "fireflies",
        "slack" => "slack",
        _ => return,
    };
    let name = clean(set["name"].as_str().unwrap_or_default(), 120);
    let key = set["key"].as_str().unwrap_or_default();
    let rows = set["rows"].as_array().cloned().unwrap_or_default();
    for (index, value) in rows.iter().enumerate() {
        let Some(row) = value.as_object() else { continue };
        let record = record_key(row, key, index);
        let date = field(row, "date", 40);
        let dlabel = date_label(&date);
        if kind == "fireflies" {
            let title = {
                let t = field(row, "title", 300);
                if t.is_empty() { "Untitled call".to_string() } else { t }
            };
            let link = safe_link(
                &field(row, "url", MAX_LINK),
                &format!("https://app.fireflies.ai/view/{record}"),
            );
            let label = format!("Call: {title}");
            let mut add = |part: &'static str, text: String| {
                for chunk in split_chunks(&text) {
                    out.push(Passage {
                        dataset: dataset_id.to_string(),
                        dataset_name: name.clone(),
                        kind,
                        record_key: record.clone(),
                        title: title.clone(),
                        link: link.clone(),
                        date: date.clone(),
                        date_label: dlabel.clone(),
                        label: label.clone(),
                        part,
                        text: chunk,
                    });
                }
            };
            let summary = field(row, "summary", 4_000);
            if !summary.is_empty() {
                add("summary", summary);
            }
            let actions = field(row, "action_items", 4_000);
            if !actions.is_empty() {
                add("action items", actions);
            }
            let transcript = field(row, "transcript_excerpt", 4_000);
            if !transcript.is_empty() {
                add("transcript", transcript);
            }
            let people = field(row, "participants", 1_000);
            let keywords = field(row, "keywords", 1_000);
            let mut meta = String::new();
            if !people.is_empty() {
                meta.push_str(&format!("Participants: {people}."));
            }
            if !keywords.is_empty() {
                if !meta.is_empty() {
                    meta.push(' ');
                }
                meta.push_str(&format!("Keywords: {keywords}."));
            }
            if !meta.is_empty() {
                add("keywords", meta);
            }
        } else {
            let channel = {
                let c = field(row, "channel", 80);
                if c.is_empty() { "Slack".to_string() } else { c }
            };
            let author = field(row, "author", 80);
            let title = if author.is_empty() {
                format!("{channel} message")
            } else {
                format!("{channel} message from {author}")
            };
            let label = if author.is_empty() {
                format!("Slack {channel}")
            } else {
                format!("Slack {channel}: {author}")
            };
            let link = safe_link(&field(row, "permalink", MAX_LINK), "");
            let text = field(row, "text", 4_000);
            for chunk in split_chunks(&text) {
                out.push(Passage {
                    dataset: dataset_id.to_string(),
                    dataset_name: name.clone(),
                    kind,
                    record_key: record.clone(),
                    title: title.clone(),
                    link: link.clone(),
                    date: date.clone(),
                    date_label: dlabel.clone(),
                    label: label.clone(),
                    part: "message",
                    text: chunk,
                });
            }
        }
    }
}

fn signature(conn: &Connection, workspace: i64) -> Outcome<String> {
    let mut stmt = conn.prepare("SELECT id, length(body) FROM datasets WHERE owner=?1 ORDER BY id")?;
    let rows = stmt.query_map([workspace], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    let mut out = String::new();
    for row in rows {
        let (id, len) = row?;
        out.push_str(&format!("{id}:{len};"));
    }
    Ok(out)
}

/// Rebuild one workspace's index from its Fireflies and Slack lists. Other
/// workspaces are never read or touched. Returns (passages indexed, truncated).
pub fn reindex(conn: &Connection, workspace: i64) -> Outcome<(usize, bool)> {
    ensure(conn)?;
    let sig = signature(conn, workspace)?;
    let sets: Vec<(String, Value)> = {
        let mut stmt = conn.prepare("SELECT id, body FROM datasets WHERE owner=?1 ORDER BY created, rowid")?;
        let rows = stmt.query_map([workspace], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, body) = row?;
            let Ok(set) = serde_json::from_str::<Value>(&body) else { continue };
            if matches!(set["provider"].as_str(), Some("fireflies" | "slack")) {
                out.push((id, set));
            }
        }
        out
    };
    conn.execute("DELETE FROM recall_terms WHERE workspace=?1", [workspace])?;
    conn.execute("DELETE FROM recall_docs WHERE workspace=?1", [workspace])?;

    let mut passages = Vec::new();
    'sets: for (id, set) in &sets {
        let mut next = Vec::new();
        passages_for(set, id, &mut next);
        for p in next {
            if passages.len() >= MAX_CHUNKS {
                break 'sets;
            }
            passages.push(p);
        }
    }

    let mut docs = 0usize;
    let mut term_rows = 0usize;
    let mut truncated = passages.len() >= MAX_CHUNKS;
    {
        let mut ins_doc = conn.prepare(
            "INSERT OR REPLACE INTO recall_docs(workspace,id,dataset,dataset_name,kind,record_key,
             title,link,date,date_label,label,part,text,tokens) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        )?;
        let mut ins_term = conn.prepare(
            "INSERT OR REPLACE INTO recall_terms(workspace,doc_key,term,tf) VALUES(?1,?2,?3,?4)",
        )?;
        let mut per_record: HashMap<&str, usize> = HashMap::new();
        for p in &passages {
            let searchable = format!("{} {} {}", p.label, p.date_label, p.text);
            let toks = tokens(&searchable);
            if toks.is_empty() {
                continue;
            }
            let mut tf: HashMap<String, i64> = HashMap::new();
            for t in &toks {
                *tf.entry(t.clone()).or_insert(0) += 1;
            }
            if term_rows + tf.len() > MAX_TERM_ROWS {
                truncated = true;
                break;
            }
            let counter = per_record.entry(p.record_key.as_str()).or_insert(0);
            let doc_id = format!("{}:{}:{}:{}", p.dataset, p.record_key, p.part, *counter);
            *counter += 1;
            let doc_key = ins_doc.insert(params![
                workspace,
                doc_id,
                p.dataset,
                p.dataset_name,
                p.kind,
                p.record_key,
                p.title,
                p.link,
                p.date,
                p.date_label,
                p.label,
                p.part,
                p.text,
                toks.len() as i64,
            ])?;
            let mut ordered: Vec<(String, i64)> = tf.into_iter().collect();
            ordered.sort();
            for (term, count) in &ordered {
                ins_term.execute(params![workspace, doc_key, term, count])?;
            }
            term_rows += ordered.len();
            docs += 1;
        }
    }
    conn.execute(
        "INSERT INTO recall_meta(workspace,signature,chunks,truncated) VALUES(?1,?2,?3,?4)
         ON CONFLICT(workspace) DO UPDATE SET signature=excluded.signature,chunks=excluded.chunks,truncated=excluded.truncated",
        params![workspace, sig, docs as i64, truncated],
    )?;
    Ok((docs, truncated))
}

/// Rebuild the index only when the workspace's lists changed since the last build.
pub fn ensure_current(conn: &Connection, workspace: i64) -> Outcome<()> {
    ensure(conn)?;
    let sig = signature(conn, workspace)?;
    let stored: Option<String> = conn
        .query_row("SELECT signature FROM recall_meta WHERE workspace=?1", [workspace], |r| r.get(0))
        .ok();
    if stored.as_deref() != Some(sig.as_str()) {
        reindex(conn, workspace)?;
    }
    Ok(())
}

/// Top passages for `query` in one workspace, best score first.
pub fn search(conn: &Connection, workspace: i64, query: &str, limit: usize) -> Outcome<Vec<Value>> {
    ensure_current(conn, workspace)?;
    let mut seen = HashSet::new();
    let terms: Vec<String> = tokens(query)
        .into_iter()
        .filter(|t| seen.insert(t.clone()))
        .take(MAX_QUERY_TERMS)
        .collect();
    if terms.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let (n, total_tokens): (i64, i64) = conn.query_row(
        "SELECT count(*), coalesce(sum(tokens),0) FROM recall_docs WHERE workspace=?1",
        [workspace],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if n == 0 {
        return Ok(Vec::new());
    }
    let avgdl = total_tokens as f64 / n as f64;
    let placeholders = vec!["?"; terms.len()].join(",");
    // Without statistics SQLite can scan every term in the workspace for
    // an IN list instead of seeking each query term.
    let sql = format!(
        "SELECT t.term, d.id, t.tf, d.tokens FROM recall_terms t INDEXED BY recall_terms_by_term
         JOIN recall_docs d ON d.workspace=t.workspace AND d.doc_key=t.doc_key
         WHERE t.workspace=? AND t.term IN ({placeholders})"
    );
    let mut values: Vec<SqlValue> = Vec::with_capacity(terms.len() + 1);
    values.push(SqlValue::Integer(workspace));
    values.extend(terms.iter().cloned().map(SqlValue::Text));
    let mut df: HashMap<String, f64> = HashMap::new();
    let mut candidates: HashMap<String, (i64, Vec<(String, i64)>)> = HashMap::new();
    {
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(values.iter()))?;
        while let Some(row) = rows.next()? {
            let term: String = row.get(0)?;
            let doc: String = row.get(1)?;
            let tf: i64 = row.get(2)?;
            let len: i64 = row.get(3)?;
            *df.entry(term.clone()).or_insert(0.0) += 1.0;
            candidates.entry(doc).or_insert_with(|| (len, Vec::new())).1.push((term, tf));
        }
    }
    let mut scored: Vec<(f64, String)> = candidates
        .into_iter()
        .map(|(doc, (len, list))| {
            let mut score = 0.0;
            for (term, tf) in list {
                let dfv = df.get(&term).copied().unwrap_or(0.0);
                let idf = ((n as f64 - dfv + 0.5) / (dfv + 0.5) + 1.0).ln();
                let tff = tf as f64;
                score += idf * (tff * (K1 + 1.0)) / (tff + K1 * (1.0 - B + B * len as f64 / avgdl));
            }
            (score, doc)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1)));
    scored.truncate(limit);
    if scored.is_empty() {
        return Ok(Vec::new());
    }
    let doc_marks = vec!["?"; scored.len()].join(",");
    let doc_sql = format!(
        "SELECT id, dataset, dataset_name, kind, record_key, title, link, date, date_label, label, part, text
         FROM recall_docs WHERE workspace=? AND id IN ({doc_marks})"
    );
    let mut doc_values: Vec<SqlValue> = Vec::with_capacity(scored.len() + 1);
    doc_values.push(SqlValue::Integer(workspace));
    doc_values.extend(scored.iter().map(|(_, id)| SqlValue::Text(id.clone())));
    let mut rows: HashMap<String, Value> = HashMap::new();
    {
        let mut stmt = conn.prepare(&doc_sql)?;
        let mut found = stmt.query(params_from_iter(doc_values.iter()))?;
        while let Some(row) = found.next()? {
            let id: String = row.get(0)?;
            let kind: String = row.get(3)?;
            let source = if kind == "fireflies" { "call" } else { "message" };
            rows.insert(
                id,
                json!({
                    "dataset": {"id": row.get::<_, String>(1)?, "name": row.get::<_, String>(2)?},
                    "source": source,
                    "recordKey": row.get::<_, String>(4)?,
                    "title": row.get::<_, String>(5)?,
                    "link": row.get::<_, String>(6)?,
                    "date": row.get::<_, String>(7)?,
                    "dateLabel": row.get::<_, String>(8)?,
                    "label": row.get::<_, String>(9)?,
                    "part": row.get::<_, String>(10)?,
                    "text": row.get::<_, String>(11)?,
                }),
            );
        }
    }
    let mut out = Vec::with_capacity(scored.len());
    for (score, id) in scored {
        if let Some(mut passage) = rows.remove(&id) {
            passage["id"] = json!(id);
            passage["score"] = json!((score * 10_000.0).round() / 10_000.0);
            out.push(passage);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::router,
        db::Database,
        model::token,
    };
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, header},
    };
    use std::path::PathBuf;
    use tower::ServiceExt;

    struct Fixture {
        path: PathBuf,
        db: Database,
        app: Router,
    }
    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from("target")
                .join(format!("recall-test-{}", token()))
                .join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self {
                app: router(db.clone(), path.with_extension("dist")),
                db,
                path,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        }
    }

    async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
        let req = Request::post(path)
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, cookie);
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let set = response
            .headers()
            .get(header::SET_COOKIE)
            .map(|h| h.to_str().unwrap().split(';').next().unwrap().to_owned())
            .unwrap_or_default();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null), set)
    }

    async fn get(app: &Router, cookie: &str, path: &str) -> (u16, Value) {
        let req = Request::get(path)
            .header("host", "test.ts.net")
            .header("origin", "https://test.ts.net")
            .header(header::COOKIE, cookie);
        let response = app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn signup(app: &Router, name: &str) -> String {
        let (code, out, cookie) = call(
            app,
            "",
            "/api/signup",
            json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        cookie
    }

    async fn save_list(app: &Router, cookie: &str, body: Value) -> String {
        let (code, out, _) = call(app, cookie, "/api/datasets", body).await;
        assert_eq!(code, 200, "{out}");
        out["id"].as_str().unwrap().to_owned()
    }

    async fn recall(app: &Router, cookie: &str, q: &str) -> (u16, Value) {
        let (code, out, _) = call(app, cookie, "/api/recall", json!({"q": q})).await;
        (code, out)
    }

    async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
        let (code, out, _) = call(
            app,
            owner,
            "/api/members/invite",
            json!({"email":format!("{name}@example.test"),"role":role}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let link = out["token"].as_str().unwrap().to_owned();
        let member = signup(app, name).await;
        let (code, out, _) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        member
    }

    fn call_list(rows: Value) -> Value {
        json!({
            "name": "calls", "provider": "fireflies",
            "fields": ["id","title","date","participants","organizer","summary","action_items","keywords","transcript_excerpt","url"],
            "key": "id", "origin": "fireflies", "rows": rows,
        })
    }

    #[test]
    fn long_message_ids_fit_in_a_small_workspace() {
        let conn = Connection::open_in_memory().unwrap();
        crate::context::init(&conn).unwrap();
        init(&conn).unwrap();
        let text = (0..80).map(|i| format!("topic{i}")).collect::<Vec<_>>().join(" ");
        let rows: Vec<_> = (0..100)
            .map(|i| json!({"id": format!("{}-{i}", "a".repeat(70)), "text": text}))
            .collect();
        crate::context::add(&conn, 1, json!({
            "name": "Messages", "provider": "slack", "key": "id",
            "fields": ["id", "text"], "rows": rows
        }), 0).unwrap();

        // Count the whole database including saved messages, indexes and free pages.
        let bytes: i64 = conn.query_row(
            "SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()",
            [], |row| row.get(0),
        ).unwrap();
        assert!(bytes < 1_000_000, "100 messages took {bytes} bytes");
        assert_eq!(search(&conn, 1, "topic79", 100).unwrap().len(), 100);
    }

    #[tokio::test]
    async fn recall_ranks_workspace_passages_and_never_crosses_workspaces() {
        let f = Fixture::new();
        let ann = signup(&f.app, "ann").await;
        let ben = signup(&f.app, "ben").await;
        let calls = save_list(
            &f.app,
            &ann,
            call_list(json!([
                {"id":"m1","title":"Acme renewal","date":"2026-12-12T10:00:00Z","participants":"Bo from Acme",
                 "organizer":"ana@example.test","summary":"Bo asked for a 2 year term and an annual pricing discount.",
                 "action_items":"Ana: send the pricing discount quote","keywords":"renewal, pricing",
                 "transcript_excerpt":"Bo: We need the discount on the annual plan.","url":"https://app.fireflies.ai/view/m1"},
                {"id":"m2","title":"Onboarding kickoff","date":"2026-12-10T09:00:00Z","participants":"Cara",
                 "organizer":"ana@example.test","summary":"Cara walked through the onboarding checklist.",
                 "action_items":"Cara: share the checklist","keywords":"onboarding",
                 "transcript_excerpt":"Cara: Here is the onboarding plan.","url":"https://app.fireflies.ai/view/m2"}
            ])),
        )
        .await;
        let messages = save_list(
            &f.app,
            &ann,
            json!({
                "name": "sales messages", "provider": "slack",
                "fields": ["ts","channel","author","text","thread_ts","reply_count","permalink","date","channel_id"],
                "key": "ts", "origin": "C0SALES0001",
                "rows": [
                    {"ts":"1766102400.000100","channel":"#sales","author":"Ana",
                     "text":"Acme wants single sign on for the enterprise rollout.","thread_ts":"","reply_count":0,
                     "permalink":"https://acme.slack.com/archives/C0SALES0001/p1766102400000100",
                     "date":"2026-12-12T10:00:00Z","channel_id":"C0SALES0001"}
                ]
            }),
        )
        .await;
        // Another workspace's calls never appear.
        save_list(
            &f.app,
            &ben,
            call_list(json!([
                {"id":"z1","title":"Zephyr private","date":"2026-12-11T10:00:00Z","participants":"Zed",
                 "organizer":"ben@example.test","summary":"Zephyr confidential pricing discount for Ben only.",
                 "action_items":"","keywords":"zephyr","transcript_excerpt":"","url":"https://app.fireflies.ai/view/z1"}
            ])),
        )
        .await;

        let (code, out) = recall(&f.app, &ann, "pricing discount annual").await;
        assert_eq!(code, 200, "{out}");
        let top = &out["passages"][0];
        assert_eq!(top["source"], "call");
        assert_eq!(top["label"], "Call: Acme renewal");
        assert_eq!(top["dateLabel"], "12 Dec 2026");
        assert_eq!(top["link"], "https://app.fireflies.ai/view/m1");
        assert_eq!(top["recordKey"], "m1");
        assert_eq!(top["dataset"]["id"], calls);
        assert_eq!(top["dataset"]["name"], "calls");
        assert!(top["text"].as_str().unwrap().contains("pricing discount"), "{top}");
        // Nothing from Ben's workspace leaks into Ann's search.
        let (code, out) = recall(&f.app, &ann, "zephyr confidential").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["passages"], json!([]), "{out}");
        // And Ann's lists do not appear in Ben's workspace.
        let (code, out) = recall(&f.app, &ben, "Acme renewal pricing discount").await;
        assert_eq!(code, 200, "{out}");
        assert!(out["passages"].as_array().unwrap().iter().all(|p| p["recordKey"] != "m1"), "{out}");

        // Slack messages are indexed with their permalink and channel author.
        let (code, out) = recall(&f.app, &ann, "single sign on enterprise").await;
        assert_eq!(code, 200, "{out}");
        let hit = &out["passages"][0];
        assert_eq!(hit["source"], "message");
        assert_eq!(hit["label"], "Slack #sales: Ana");
        assert_eq!(hit["link"], "https://acme.slack.com/archives/C0SALES0001/p1766102400000100");
        assert_eq!(hit["dataset"]["id"], messages);
        assert!(out["passages"].as_array().unwrap().len() <= DEFAULT_LIMIT);

        // The builder asks for three passages and gets at most three.
        let three = f
            .db
            .transact(|conn, _| search(conn, 1, "pricing onboarding enterprise", BUILD_PASSAGES))
            .await
            .unwrap();
        assert_eq!(three.len(), BUILD_PASSAGES, "{three:?}");

        // Empty, punctuation-only and huge queries are handled plainly.
        let (code, out) = recall(&f.app, &ann, "   ").await;
        assert_eq!(code, 400, "{out}");
        assert_eq!(out["error"], "Type something to search for.");
        let (code, out) = recall(&f.app, &ann, "!!! ...").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["passages"], json!([]));
        let huge = "pricing ".repeat(2_000);
        let (code, out) = recall(&f.app, &ann, &huge).await;
        assert_eq!(code, 400, "{out}");
        assert_eq!(out["error"], "Keep the search under 500 characters.");
        let (code, out, _) = call(&f.app, &ann, "/api/recall", json!({"q":"pricing","extra":1})).await;
        assert_eq!(code, 422, "{out}");
    }

    #[tokio::test]
    async fn a_viewer_can_search_only_the_workspace_they_act_on() {
        let f = Fixture::new();
        let ann = signup(&f.app, "ann").await;
        let ben = signup(&f.app, "ben").await;
        save_list(
            &f.app,
            &ann,
            call_list(json!([
                {"id":"m1","title":"Acme renewal","date":"2026-12-12T10:00:00Z","participants":"Bo",
                 "organizer":"ana@example.test","summary":"Acme asked for a rollout plan.","action_items":"",
                 "keywords":"rollout","transcript_excerpt":"","url":"https://app.fireflies.ai/view/m1"}
            ])),
        )
        .await;
        save_list(
            &f.app,
            &ben,
            call_list(json!([
                {"id":"b1","title":"Ben call","date":"2026-12-11T10:00:00Z","participants":"Zed",
                 "organizer":"ben@example.test","summary":"Secret rollout plan for Ben.","action_items":"",
                 "keywords":"rollout","transcript_excerpt":"","url":"https://app.fireflies.ai/view/b1"}
            ])),
        )
        .await;
        let viewer = join(&f.app, &ann, "viewer", "viewer").await;

        // A viewer can call recall and reads the shared workspace's list.
        let (code, out) = recall(&f.app, &viewer, "rollout plan").await;
        assert_eq!(code, 200, "{out}");
        let passages = out["passages"].as_array().unwrap();
        assert!(!passages.is_empty(), "{out}");
        assert!(passages.iter().all(|p| p["recordKey"] == "m1"), "{out}");
        // The other workspace's call never appears.
        assert!(passages.iter().all(|p| p["recordKey"] != "b1"), "{out}");

        // Switching to the viewer's own (empty) workspace shows nothing from Ann's lists.
        let (code, ws) = get(&f.app, &viewer, "/api/workspaces").await;
        assert_eq!(code, 200, "{ws}");
        let own = ws["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["role"] == "owner")
            .and_then(|w| w["id"].as_i64())
            .unwrap();
        let (code, out, _) = call(&f.app, &viewer, "/api/workspaces/switch", json!({"workspace": own})).await;
        assert_eq!(code, 200, "{out}");
        let (code, out) = recall(&f.app, &viewer, "rollout plan").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["passages"], json!([]), "{out}");
    }

    #[tokio::test]
    async fn the_index_never_stores_source_credentials() {
        let f = Fixture::new();
        let ann = signup(&f.app, "ann").await;
        save_list(
            &f.app,
            &ann,
            json!({
                "name": "messages", "provider": "slack",
                "fields": ["ts","channel","author","text","permalink","date","token","api_key","password"],
                "key": "ts", "origin": "C0SALES0001",
                "rows": [
                    {"ts":"1766102400.000100","channel":"#sales","author":"Ana",
                     "text":"Contract signed for the rollout.","permalink":"https://acme.slack.com/archives/C0SALES0001/p1",
                     "date":"2026-12-12T10:00:00Z","token":"xoxb-SECRET-BOT-456",
                     "api_key":"ff_SECRET_KEY_123","password":"hunter2"}
                ]
            }),
        )
        .await;
        let (code, out) = recall(&f.app, &ann, "contract signed").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["count"], 1);
        // A search for the credential text finds nothing, even though the list holds it.
        let (code, out) = recall(&f.app, &ann, "xoxb SECRET hunter2").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["passages"], json!([]), "{out}");
        // The raw index tables never hold the secret values either.
        let leaked: i64 = f
            .db
            .transact(|conn, _| {
                let docs: i64 = conn.query_row(
                    "SELECT count(*) FROM recall_docs WHERE text LIKE '%SECRET%' OR label LIKE '%SECRET%'
                     OR text LIKE '%xoxb%' OR text LIKE '%hunter2%' OR title LIKE '%SECRET%'",
                    [],
                    |r| r.get(0),
                )?;
                let terms: i64 = conn.query_row(
                    "SELECT count(*) FROM recall_terms WHERE term IN ('xoxb','secret','hunter2','ff_secret_key_123','bot')",
                    [],
                    |r| r.get(0),
                )?;
                Ok::<i64, Error>(docs + terms)
            })
            .await
            .unwrap();
        assert_eq!(leaked, 0, "a credential reached the index");
    }

    #[tokio::test]
    async fn the_index_rebuilds_on_refresh_and_is_capped_per_workspace() {
        let f = Fixture::new();
        let ann = signup(&f.app, "ann").await;
        let id = save_list(
            &f.app,
            &ann,
            call_list(json!([
                {"id":"m1","title":"First","date":"2026-12-12T10:00:00Z","participants":"Bo",
                 "organizer":"ana@example.test","summary":"Oldalpha topic.","action_items":"",
                 "keywords":"","transcript_excerpt":"","url":"https://app.fireflies.ai/view/m1"}
            ])),
        )
        .await;
        let (_, out) = recall(&f.app, &ann, "oldalpha").await;
        assert_eq!(out["count"], 1, "{out}");
        // Refreshing the list replaces the index entries.
        let owner: i64 = f
            .db
            .transact(|conn, _| {
                Ok::<i64, Error>(conn.query_row("SELECT id FROM owners WHERE email='ann@example.test'", [], |r| r.get(0))?)
            })
            .await
            .unwrap();
        let fresh = vec![{
            let mut m = Map::new();
            m.insert("id".into(), json!("m1"));
            m.insert("title".into(), json!("First"));
            m.insert("date".into(), json!("2026-12-12T10:00:00Z"));
            m.insert("participants".into(), json!("Bo"));
            m.insert("organizer".into(), json!("ana@example.test"));
            m.insert("summary".into(), json!("Newbeta topic."));
            m.insert("action_items".into(), json!(""));
            m.insert("keywords".into(), json!(""));
            m.insert("transcript_excerpt".into(), json!(""));
            m.insert("url".into(), json!("https://app.fireflies.ai/view/m1"));
            m
        }];
        let refreshed_id = id.clone();
        f.db.transact(move |conn, now| crate::context::refresh_rows(conn, owner, &refreshed_id, fresh, now))
            .await
            .unwrap();
        let (_, out) = recall(&f.app, &ann, "oldalpha").await;
        assert_eq!(out["passages"], json!([]), "{out}");
        let (_, out) = recall(&f.app, &ann, "newbeta").await;
        assert_eq!(out["count"], 1, "{out}");

        // A workspace with far more messages than the cap keeps at most MAX_CHUNKS passages.
        for list in 0..4 {
            let rows: Vec<Value> = (0..500)
                .map(|i| {
                    json!({
                        "ts": format!("176610{list}{i:03}.000100"),
                        "channel": "#big", "author": "Ana",
                        "text": format!("Message {list}-{i} about capacity planning."),
                        "permalink": format!("https://acme.slack.com/archives/C0BIG/p{list}{i}"),
                        "date": "2026-12-12T10:00:00Z",
                    })
                })
                .collect();
            save_list(
                &f.app,
                &ann,
                json!({
                    "name": format!("big {list}"), "provider": "slack",
                    "fields": ["ts","channel","author","text","permalink","date"],
                    "key": "ts", "origin": "C0BIG", "rows": rows,
                }),
            )
            .await;
        }
        let chunks: i64 = f
            .db
            .transact(move |conn, _| {
                Ok::<i64, Error>(conn.query_row(
                    "SELECT count(*) FROM recall_docs WHERE workspace=?1",
                    [owner],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(chunks, MAX_CHUNKS as i64, "index must be capped per workspace");
        let (code, out) = recall(&f.app, &ann, "capacity planning").await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["count"], DEFAULT_LIMIT, "{out}");
        // Removing the first list drops its passages from the index.
        let (code, out, _) = call(&f.app, &ann, &format!("/api/datasets/{id}/remove"), json!({})).await;
        assert_eq!(code, 200, "{out}");
        let gone_id = id.clone();
        let left: i64 = f
            .db
            .transact(move |conn, _| {
                Ok::<i64, Error>(conn.query_row(
                    "SELECT count(*) FROM recall_docs WHERE workspace=?1 AND dataset=?2",
                    params![owner, gone_id],
                    |r| r.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(left, 0);
    }
}
