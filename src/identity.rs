//! Identity matching: the same account in more than one source becomes one
//! record on the map. Narrow first: account-like map objects (account,
//! customer, company, organization, client) and the connected lists with
//! those names, inside one workspace only.
//!
//! 1. Candidates: exact keys first (CRM id, website or email domain, the name
//!    with legal suffixes, case and punctuation set aside), then similar names
//!    (Jaro-Winkler or word overlap). Never across workspaces: every read is
//!    keyed by the workspace on the server side.
//! 2. The owner accepts or rejects each pair. An accepted pair becomes one
//!    canonical record that links to each source record. Nothing is deleted at
//!    a source. A rejected pair is never proposed again, also not through a
//!    record it joins later. Auto-accept takes exact CRM id and domain pairs
//!    only, when the owner turns it on.
//! 3. Apps bound to the object read the canonical record: one row with fields
//!    merged by the owner's per-field precedence. Row scoping applies to the
//!    merged row and to every record inside it, so a merge never shows a person
//!    a record they could not see before. Every merge and split is an event on
//!    the record's history.
//! 4. A split removes the canonical record and the separate records read as
//!    they did before.
//!
//! Design: docs/identity.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    model::token,
    rows::Filter,
    store::{Place, key_of},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// At most this many pairs are proposed at once.
const MAX_CANDIDATES: usize = 200;
/// Similar names at or above this score are proposed.
const SIMILAR: f64 = 0.9;
/// A key or name word shared by more records than this says nothing.
const COMMON: usize = 50;
/// Fields shown per record in the review.
const SHOWN_FIELDS: usize = 8;
const MAX_PRECEDENCE: usize = 100;
/// A store row as `tables.rs` reads it: id, insert order and values.
pub type Row = (String, i64, Map<String, Value>);
/// One merged record: the id apps see, its order, the merged values, and
/// whether the viewer may see it.
type Merged = (String, i64, Map<String, Value>, bool);

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS identity_records(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id), object TEXT NOT NULL,
            anchor TEXT NOT NULL, made INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS identity_records_by_object ON identity_records(owner, object);
        CREATE TABLE IF NOT EXISTS identity_links(
            owner INTEGER NOT NULL REFERENCES owners(id), record TEXT NOT NULL, source TEXT NOT NULL,
            rid TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(owner, source, rid));
        CREATE INDEX IF NOT EXISTS identity_links_by_record ON identity_links(record);
        CREATE TABLE IF NOT EXISTS identity_rejects(
            owner INTEGER NOT NULL REFERENCES owners(id), a TEXT NOT NULL, b TEXT NOT NULL,
            at INTEGER NOT NULL, PRIMARY KEY(owner, a, b));
        CREATE TABLE IF NOT EXISTS identity_settings(
            owner INTEGER NOT NULL REFERENCES owners(id), object TEXT NOT NULL,
            auto INTEGER NOT NULL DEFAULT 0, precedence TEXT NOT NULL DEFAULT '{}',
            updated INTEGER NOT NULL, PRIMARY KEY(owner, object));
        CREATE TABLE IF NOT EXISTS identity_events(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id), object TEXT NOT NULL,
            record TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
            detail TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS identity_event_refs(
            event TEXT NOT NULL, owner INTEGER NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(event, ref));
        CREATE INDEX IF NOT EXISTS identity_event_refs_by_ref ON identity_event_refs(owner, ref);",
    )?;
    Ok(())
}

// --- Words: which objects, lists and fields take part. ---

const KINDS: &[&str] = &[
    "account",
    "customer",
    "company",
    "organization",
    "organisation",
    "client",
];

/// The last word of a name, lowercase and singular: "HubSpot companies" is
/// "company", "crm_accounts" is "account".
fn last_word(name: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut prev_lower = false;
    for c in name.chars() {
        if !c.is_alphanumeric() {
            if !cur.is_empty() {
                words.push(std::mem::take(&mut cur));
            }
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower && !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
        prev_lower = c.is_lowercase();
        cur.extend(c.to_lowercase());
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    let word = words.pop().unwrap_or_default();
    if let Some(stem) = word.strip_suffix("ies") {
        format!("{stem}y")
    } else if word.ends_with('s') && !word.ends_with("ss") {
        word[..word.len() - 1].to_owned()
    } else {
        word
    }
}

/// Map objects and lists that hold accounts.
pub fn account_like(name: &str) -> bool {
    KINDS.contains(&last_word(name).as_str())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role {
    Name,
    Domain,
    Email,
    Crm,
}

fn role(field: &str) -> Option<Role> {
    let f: String = field
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect::<String>()
        .to_ascii_lowercase();
    match f.as_str() {
        "name" | "company" | "companyname" | "account" | "accountname" | "organization"
        | "organisation" | "organizationname" | "org" | "orgname" | "customer"
        | "customername" | "businessname" | "legalname" | "client" | "clientname" => {
            Some(Role::Name)
        }
        "domain" | "website" | "url" | "web" | "homepage" | "site" | "companydomain"
        | "websiteurl" | "domainname" | "emaildomain" => Some(Role::Domain),
        "email" | "contactemail" | "billingemail" | "primaryemail" | "adminemail" => {
            Some(Role::Email)
        }
        "crmid" | "hsobjectid" | "sfid" => Some(Role::Crm),
        _ if f.ends_with("id")
            && ["crm", "hubspot", "salesforce", "sfdc"]
                .iter()
                .any(|w| f.contains(w)) =>
        {
            Some(Role::Crm)
        }
        _ => None,
    }
}

fn text_of(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(s) => s.trim().to_owned(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

fn fold(c: char) -> char {
    match c {
        'à'..='å' => 'a',
        'ç' => 'c',
        'è'..='ë' => 'e',
        'ì'..='ï' => 'i',
        'ñ' => 'n',
        'ò'..='ö' | 'ø' => 'o',
        'ù'..='ü' => 'u',
        'ý' | 'ÿ' => 'y',
        _ => c,
    }
}

/// Legal and filler words at the end of a company name.
const SUFFIXES: &[&str] = &[
    "inc", "incorporated", "ltd", "limited", "llc", "llp", "lp", "gmbh", "corp", "corporation",
    "co", "company", "plc", "sa", "ag", "bv", "nv", "pty", "pvt", "private", "srl", "sarl", "oy",
    "ab", "kk", "spa", "sas", "se", "as", "group",
];

/// A company name with case, accents, punctuation and legal suffixes set
/// aside: "The Acme Corp., Inc." and "ACME corp" are both "acme".
pub fn normalize_name(raw: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for c in raw.chars().flat_map(char::to_lowercase).map(fold) {
        if c == '&' || c == '+' {
            if !cur.is_empty() {
                words.push(std::mem::take(&mut cur));
            }
            words.push("and".into());
        } else if c.is_alphanumeric() {
            cur.push(c);
        } else if c == '\'' || c == '\u{2019}' {
            // McDonald's and McDonalds are the same name.
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    if words.len() > 1 && words[0] == "the" {
        words.remove(0);
    }
    while words.len() > 1 && words.last().is_some_and(|w| SUFFIXES.contains(&w.as_str())) {
        words.pop();
    }
    words.join(" ")
}

pub(crate) const FREE_MAIL: &[&str] = &[
    "gmail.com",
    "googlemail.com",
    "yahoo.com",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "icloud.com",
    "me.com",
    "aol.com",
    "proton.me",
    "protonmail.com",
    "gmx.com",
    "yandex.com",
    "zoho.com",
    "mail.com",
];

/// The domain of a website or an email. A personal mail domain says nothing
/// about the company, so it is not a key.
pub fn domain_of(raw: &str) -> Option<String> {
    let text = raw.trim().to_ascii_lowercase();
    let host = match text.rsplit_once('@') {
        Some((_, domain)) => domain.to_owned(),
        None => {
            let rest = text.split_once("://").map_or(text.as_str(), |(_, r)| r);
            rest.split(['/', '?', '#', ':']).next().unwrap_or("").to_owned()
        }
    };
    let host = host.trim_start_matches("www.").trim_end_matches('.');
    let ok = host.contains('.')
        && host.len() <= 253
        && !host.starts_with('.')
        && !host.contains("..")
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.');
    (ok && !FREE_MAIL.contains(&host)).then(|| host.to_owned())
}

// --- Similarity. ---

/// Jaro similarity of two strings, from 0 to 1. After the strsim crate
/// (github.com/rapidfuzz/strsim-rs, MIT).
fn jaro(a: &str, b: &str) -> f64 {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let range = (a.len().max(b.len()) / 2).saturating_sub(1);
    let mut used = vec![false; b.len()];
    let mut a_hits = Vec::new();
    for (i, ca) in a.iter().enumerate() {
        let lo = i.saturating_sub(range);
        let hi = (i + range + 1).min(b.len());
        for j in lo..hi {
            if !used[j] && b[j] == *ca {
                used[j] = true;
                a_hits.push(*ca);
                break;
            }
        }
    }
    if a_hits.is_empty() {
        return 0.0;
    }
    let b_hits: Vec<char> = b
        .iter()
        .zip(&used)
        .filter(|(_, u)| **u)
        .map(|(c, _)| *c)
        .collect();
    let swaps = a_hits.iter().zip(&b_hits).filter(|(x, y)| x != y).count() as f64 / 2.0;
    let m = a_hits.len() as f64;
    (m / a.len() as f64 + m / b.len() as f64 + (m - swaps) / m) / 3.0
}

/// Jaro-Winkler: Jaro with a bonus for a shared start of up to four letters.
pub fn jaro_winkler(a: &str, b: &str) -> f64 {
    let j = jaro(a, b);
    let prefix = a
        .chars()
        .zip(b.chars())
        .take_while(|(x, y)| x == y)
        .count()
        .min(4);
    j + 0.1 * prefix as f64 * (1.0 - j)
}

fn jaccard(a: &BTreeSet<&str>, b: &BTreeSet<&str>) -> f64 {
    let union = a.union(b).count();
    if union == 0 {
        return 0.0;
    }
    a.intersection(b).count() as f64 / union as f64
}

// --- Records from every source of one workspace. ---

/// One source record: `map:<object>` with a store row id, or `list:<id>` with
/// the list's key value (or `#<n>` when the list has no key).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ref {
    pub source: String,
    pub id: String,
}

impl Ref {
    pub fn key(&self) -> String {
        format!("{}|{}", self.source, self.id)
    }
    fn json(&self) -> Value {
        json!({"source": self.source, "id": self.id})
    }
}

struct Rec {
    r: Ref,
    label: String,
    provider: Option<String>,
    data: Map<String, Value>,
}

#[derive(Default)]
struct Keys {
    name: Option<String>,
    display: Option<String>,
    domains: BTreeSet<String>,
    crm: BTreeSet<String>,
}

fn keys_of(data: &Map<String, Value>) -> Keys {
    let mut keys = Keys::default();
    for (field, value) in data {
        let Some(text) = text_of(value) else { continue };
        match role(field) {
            Some(Role::Name) if keys.name.is_none() => {
                let name = normalize_name(&text);
                if !name.is_empty() {
                    keys.name = Some(name);
                    keys.display = Some(text);
                }
            }
            Some(Role::Domain | Role::Email) => {
                if let Some(domain) = domain_of(&text) {
                    keys.domains.insert(domain);
                }
            }
            Some(Role::Crm) => {
                keys.crm.insert(text);
            }
            _ => {}
        }
    }
    keys
}

fn object_names(conn: &Connection, owner: i64) -> Outcome<Vec<String>> {
    let mut q = conn.prepare("SELECT name FROM map_objects WHERE owner=?1 ORDER BY created, name")?;
    let names = q
        .query_map([owner], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(names)
}

fn store_rows(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Row>> {
    let mut q = conn
        .prepare("SELECT id,seq,data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq ASC")?;
    let rows = q
        .query_map(params![key_of(owner), object], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(id, seq, data)| {
            let map = serde_json::from_str::<Value>(&data)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            (id, seq, map)
        })
        .collect())
}

/// The account lists of a workspace: (list id, name, provider, rows by record id).
type List = (String, String, Option<String>, Vec<(String, Map<String, Value>)>);

fn lists(conn: &Connection, owner: i64) -> Outcome<Vec<List>> {
    let mut out = Vec::new();
    for set in crate::context::read(conn, owner)?["datasets"]
        .as_array()
        .cloned()
        .unwrap_or_default()
    {
        let name = set["name"].as_str().unwrap_or_default().to_owned();
        if !account_like(&name) {
            continue;
        }
        let id = set["id"].as_str().unwrap_or_default().to_owned();
        let key = set["key"].as_str().unwrap_or_default().to_owned();
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        for (n, row) in set["rows"].as_array().cloned().unwrap_or_default().into_iter().enumerate() {
            let Some(row) = row.as_object().cloned() else { continue };
            let by_key = (!key.is_empty())
                .then(|| row.get(&key).and_then(text_of))
                .flatten()
                .filter(|k| seen.insert(k.clone()));
            rows.push((by_key.unwrap_or_else(|| format!("#{n}")), row));
        }
        out.push((id, name, set["provider"].as_str().map(str::to_owned), rows));
    }
    Ok(out)
}

/// Every record that can take part for `object`: its own store rows first,
/// then other account objects, then account lists. One workspace only.
fn load(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Rec>> {
    let mut out = Vec::new();
    let mut names = object_names(conn, owner)?;
    names.retain(|n| n == object || account_like(n));
    names.sort_by_key(|n| n != object);
    for name in names {
        for (id, _, data) in store_rows(conn, owner, &name)? {
            out.push(Rec {
                r: Ref {
                    source: format!("map:{name}"),
                    id,
                },
                label: name.clone(),
                provider: None,
                data,
            });
        }
    }
    for (id, name, provider, rows) in lists(conn, owner)? {
        for (rid, data) in rows {
            out.push(Rec {
                r: Ref {
                    source: format!("list:{id}"),
                    id: rid,
                },
                label: name.clone(),
                provider: provider.clone(),
                data,
            });
        }
    }
    Ok(out)
}

/// The object must be a map object of this workspace that holds accounts.
fn check_object(conn: &Connection, owner: i64, object: &str) -> Outcome<()> {
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM map_objects WHERE owner=?1 AND name=?2)",
        params![owner, object],
        |r| r.get(0),
    )?;
    if !known {
        return Err(Error::missing());
    }
    if !account_like(object) {
        return Err(Error::bad(
            "Matching works on account, customer and company objects for now.",
        ));
    }
    Ok(())
}

// --- Groups and rejections already decided. ---

struct Decided {
    /// Ref key to its canonical record.
    of: HashMap<String, String>,
    /// Canonical record to (object, ref keys).
    members: HashMap<String, (String, Vec<String>)>,
    rejects: HashSet<(String, String)>,
}

impl Decided {
    fn read(conn: &Connection, owner: i64) -> Outcome<Self> {
        let mut of = HashMap::new();
        let mut members: HashMap<String, (String, Vec<String>)> = HashMap::new();
        let mut q = conn.prepare(
            "SELECT l.record, l.source, l.rid, r.object FROM identity_links l
             JOIN identity_records r ON r.id=l.record WHERE l.owner=?1 AND r.owner=?1",
        )?;
        let rows = q.query_map([owner], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (record, source, rid, object) = row?;
            let key = format!("{source}|{rid}");
            of.insert(key.clone(), record.clone());
            members.entry(record).or_insert_with(|| (object, Vec::new())).1.push(key);
        }
        let mut rejects = HashSet::new();
        let mut q = conn.prepare("SELECT a,b FROM identity_rejects WHERE owner=?1")?;
        for row in q.query_map([owner], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            rejects.insert(row?);
        }
        Ok(Self {
            of,
            members,
            rejects,
        })
    }

    fn side(&self, key: &str) -> Vec<String> {
        match self.of.get(key).and_then(|r| self.members.get(r)) {
            Some((_, keys)) => keys.clone(),
            None => vec![key.to_owned()],
        }
    }

    /// True when joining these two would put a pair the owner rejected into
    /// one record.
    fn blocked(&self, a: &str, b: &str) -> bool {
        let left = self.side(a);
        let right = self.side(b);
        left.iter().any(|x| {
            right
                .iter()
                .any(|y| self.rejects.contains(&ordered(x, y)))
        })
    }
}

fn ordered(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_owned(), b.to_owned())
    } else {
        (b.to_owned(), a.to_owned())
    }
}

// --- Candidates. ---

#[derive(Clone)]
struct Pair {
    a: usize,
    b: usize,
    kind: &'static str,
    score: f64,
    reason: String,
}

fn rank(kind: &str) -> u8 {
    match kind {
        "crm" => 3,
        "domain" => 2,
        "name" => 1,
        _ => 0,
    }
}

fn better(new: &Pair, old: &Pair) -> bool {
    (rank(new.kind), new.score) > (rank(old.kind), old.score)
}

/// Pairs of records from different sources that look like one account.
fn pairs(recs: &[Rec], keys: &[Keys]) -> Vec<Pair> {
    let mut best: HashMap<(usize, usize), Pair> = HashMap::new();
    let mut offer = |p: Pair| {
        let at = (p.a.min(p.b), p.a.max(p.b));
        match best.get(&at) {
            Some(old) if !better(&p, old) => {}
            _ => {
                best.insert(at, p);
            }
        }
    };
    let mut exact: HashMap<(&'static str, String), Vec<usize>> = HashMap::new();
    for (i, k) in keys.iter().enumerate() {
        for c in &k.crm {
            exact.entry(("crm", c.clone())).or_default().push(i);
        }
        for d in &k.domains {
            exact.entry(("domain", d.clone())).or_default().push(i);
        }
        if let Some(n) = &k.name {
            exact.entry(("name", n.clone())).or_default().push(i);
        }
    }
    for ((kind, value), ids) in &exact {
        if ids.len() < 2 || ids.len() > COMMON {
            continue;
        }
        // A domain or CRM id that several records of one source share (people
        // at one company, a shared mail host) does not point at one account.
        if *kind != "name" {
            let mut per_source = HashSet::new();
            if !ids.iter().all(|&i| per_source.insert(recs[i].r.source.as_str())) {
                continue;
            }
        }
        for (x, &i) in ids.iter().enumerate() {
            for &j in &ids[x + 1..] {
                if recs[i].r.source == recs[j].r.source {
                    continue;
                }
                let reason = match *kind {
                    "crm" => format!("Same CRM id {value}"),
                    "domain" => format!("Same domain {value}"),
                    _ => format!(
                        "Same name: {}",
                        keys[i].display.clone().unwrap_or_else(|| value.clone())
                    ),
                };
                offer(Pair {
                    a: i,
                    b: j,
                    kind,
                    score: 1.0,
                    reason,
                });
            }
        }
    }
    // Similar names, compared only between records that share a word.
    let words: Vec<BTreeSet<&str>> = keys
        .iter()
        .map(|k| {
            k.name
                .as_deref()
                .map(|n| n.split(' ').collect())
                .unwrap_or_default()
        })
        .collect();
    let mut by_word: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, set) in words.iter().enumerate() {
        for w in set.iter().filter(|w| w.chars().count() >= 3) {
            by_word.entry(*w).or_default().push(i);
        }
    }
    let mut compared = HashSet::new();
    for ids in by_word.values() {
        if ids.len() < 2 || ids.len() > COMMON {
            continue;
        }
        for (x, &i) in ids.iter().enumerate() {
            for &j in &ids[x + 1..] {
                if recs[i].r.source == recs[j].r.source || !compared.insert((i, j)) {
                    continue;
                }
                let (Some(na), Some(nb)) = (&keys[i].name, &keys[j].name) else { continue };
                if na == nb {
                    continue;
                }
                let score = jaro_winkler(na, nb).max(jaccard(&words[i], &words[j]));
                if score >= SIMILAR {
                    offer(Pair {
                        a: i,
                        b: j,
                        kind: "similar",
                        score,
                        reason: format!("Similar names ({}%)", (score * 100.0).floor()),
                    });
                }
            }
        }
    }
    best.into_values().collect()
}

/// The open pairs for one object: not already one record, not rejected, one
/// pair per two groups, best first.
fn open_pairs(recs: &[Rec], keys: &[Keys], decided: &Decided, object: &str) -> Vec<Pair> {
    let mut by_groups: HashMap<(String, String), Pair> = HashMap::new();
    for p in pairs(recs, keys) {
        let (ka, kb) = (recs[p.a].r.key(), recs[p.b].r.key());
        let ga = decided.of.get(&ka).cloned();
        let gb = decided.of.get(&kb).cloned();
        if ga.is_some() && ga == gb {
            continue;
        }
        // A record already matched on another object stays there.
        let elsewhere = |g: &Option<String>| {
            g.as_ref()
                .and_then(|g| decided.members.get(g))
                .is_some_and(|(o, _)| o != object)
        };
        if elsewhere(&ga) || elsewhere(&gb) || decided.blocked(&ka, &kb) {
            continue;
        }
        let at = ordered(&ga.unwrap_or(ka), &gb.unwrap_or(kb));
        match by_groups.get(&at) {
            Some(old) if !better(&p, old) => {}
            _ => {
                by_groups.insert(at, p);
            }
        }
    }
    let mut out: Vec<Pair> = by_groups.into_values().collect();
    out.sort_by(|x, y| {
        (rank(y.kind), y.score)
            .partial_cmp(&(rank(x.kind), x.score))
            .unwrap_or(std::cmp::Ordering::Equal)
            // Records load map first, so pairs with a map record lead.
            .then_with(|| x.a.min(x.b).cmp(&y.a.min(y.b)))
            .then_with(|| x.a.max(x.b).cmp(&y.a.max(y.b)))
    });
    out.truncate(MAX_CANDIDATES);
    out
}

fn rec_json(rec: &Rec, keys: &Keys, decided: &Decided) -> Value {
    let mut fields: Vec<(&String, &Value)> = rec.data.iter().filter(|(_, v)| text_of(v).is_some()).collect();
    fields.sort_by_key(|(f, _)| role(f).is_none());
    let fields: Vec<Value> = fields
        .into_iter()
        .take(SHOWN_FIELDS)
        .map(|(f, v)| json!({"name": f, "value": text_of(v)}))
        .collect();
    json!({
        "source": rec.r.source, "id": rec.r.id, "label": rec.label, "provider": rec.provider,
        "name": keys.display.clone().unwrap_or_else(|| rec.r.id.clone()),
        "fields": fields, "record": decided.of.get(&rec.r.key()),
    })
}

/// The pairs the owner may review for one object.
pub fn candidates(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Value>> {
    check_object(conn, owner, object)?;
    let recs = load(conn, owner, object)?;
    let keys: Vec<Keys> = recs.iter().map(|r| keys_of(&r.data)).collect();
    let decided = Decided::read(conn, owner)?;
    Ok(open_pairs(&recs, &keys, &decided, object)
        .into_iter()
        .map(|p| {
            json!({
                "a": rec_json(&recs[p.a], &keys[p.a], &decided),
                "b": rec_json(&recs[p.b], &keys[p.b], &decided),
                "kind": p.kind, "score": p.score, "reason": p.reason,
            })
        })
        .collect())
}

// --- Decisions: accept, reject, split. ---

#[allow(clippy::too_many_arguments)]
fn event(
    conn: &Connection,
    owner: i64,
    object: &str,
    record: &str,
    kind: &str,
    actor: &str,
    detail: Value,
    refs: &[String],
    now: i64,
) -> Outcome<()> {
    let id = token();
    conn.execute(
        "INSERT INTO identity_events(id,owner,object,record,kind,actor,at,detail) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![id, owner, object, record, kind, actor, now, detail.to_string()],
    )?;
    for r in refs {
        conn.execute(
            "INSERT OR IGNORE INTO identity_event_refs(event,owner,ref) VALUES(?1,?2,?3)",
            params![id, owner, r],
        )?;
    }
    Ok(())
}

fn members_of(conn: &Connection, record: &str) -> Outcome<Vec<Ref>> {
    let mut q = conn.prepare("SELECT source,rid FROM identity_links WHERE record=?1 ORDER BY at, source, rid")?;
    let refs = q
        .query_map([record], |r| {
            Ok(Ref {
                source: r.get(0)?,
                id: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(refs)
}

fn empty(data: &Map<String, Value>) -> bool {
    data.values().all(|v| text_of(v).is_none() && !v.is_boolean())
}

/// A row this server made to carry a canonical record that had no store row.
/// When no longer needed it goes, unless an app wrote to it: then it stays as
/// a record of its own (or joins `keep_in`).
fn release_made(
    conn: &Connection,
    owner: i64,
    object: &str,
    row: &str,
    keep_in: Option<&str>,
    now: i64,
) -> Outcome<()> {
    let key = key_of(owner);
    let data: Option<String> = conn
        .query_row(
            "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
            params![key, object, row],
            |r| r.get(0),
        )
        .optional()?;
    let Some(data) = data else { return Ok(()) };
    let map = serde_json::from_str::<Value>(&data)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if empty(&map) {
        conn.execute(
            "DELETE FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
            params![key, object, row],
        )?;
        conn.execute(
            "UPDATE app_table_meta SET bytes=bytes-?1 WHERE app=?2",
            params![data.len() as i64, key],
        )?;
    } else if let Some(record) = keep_in {
        conn.execute(
            "INSERT OR IGNORE INTO identity_links(owner,record,source,rid,reason,at) VALUES(?1,?2,?3,?4,?5,?6)",
            params![owner, record, format!("map:{object}"), row, "Written by an app after the match", now],
        )?;
    }
    Ok(())
}

/// Pick the store row apps see for a canonical record: its earliest store row
/// in the object, or a row made for it when it has none.
fn settle(conn: &Connection, owner: i64, object: &str, record: &str, now: i64) -> Outcome<()> {
    let key = key_of(owner);
    let (anchor, made): (String, bool) = conn.query_row(
        "SELECT anchor, made FROM identity_records WHERE id=?1",
        [record],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let first: Option<String> = conn
        .query_row(
            "SELECT l.rid FROM identity_links l JOIN app_rows r ON r.app=?1 AND r.tbl=?2 AND r.id=l.rid
             WHERE l.record=?3 AND l.source=?4 ORDER BY r.seq LIMIT 1",
            params![key, object, record, format!("map:{object}")],
            |r| r.get(0),
        )
        .optional()?;
    match first {
        Some(row) => {
            if made && anchor != row {
                release_made(conn, owner, object, &anchor, Some(record), now)?;
            }
            conn.execute(
                "UPDATE identity_records SET anchor=?1, made=0, updated=?2 WHERE id=?3",
                params![row, now, record],
            )?;
        }
        None => {
            let present: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3)",
                params![key, object, anchor],
                |r| r.get(0),
            )?;
            if made && present {
                return Ok(());
            }
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM app_rows WHERE app=?1", [&key], |r| r.get(0))?;
            if count >= 2000 {
                return Err(Error::limit(
                    "Shared objects have reached their 2,000 row limit.",
                    "table_limit",
                ));
            }
            let seq: i64 = conn
                .query_row("SELECT seq FROM app_table_meta WHERE app=?1", [&key], |r| r.get(0))
                .optional()?
                .unwrap_or(0);
            let row = format!("r{}", seq + 1);
            conn.execute(
                "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,'{}',?5)",
                params![key, object, row, seq + 1, now],
            )?;
            conn.execute(
                "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,?2,2)
                 ON CONFLICT(app) DO UPDATE SET seq=?2, bytes=bytes+2",
                params![key, seq + 1],
            )?;
            conn.execute(
                "UPDATE identity_records SET anchor=?1, made=1, updated=?2 WHERE id=?3",
                params![row, now, record],
            )?;
        }
    }
    Ok(())
}

fn reason_for(recs: &[Rec], keys: &[Keys], a: usize, b: usize) -> (String, &'static str) {
    pairs(recs, keys)
        .into_iter()
        .find(|p| (p.a == a && p.b == b) || (p.a == b && p.b == a))
        .map(|p| (p.reason, p.kind))
        .unwrap_or_else(|| ("Matched by hand".into(), "hand"))
}

/// Accept a pair: both records become (or join) one canonical record. A pair
/// the owner rejected, or a record matched on another object, is refused.
pub fn accept(
    conn: &Connection,
    owner: i64,
    object: &str,
    a: &Ref,
    b: &Ref,
    actor: &str,
    now: i64,
) -> Outcome<Value> {
    check_object(conn, owner, object)?;
    let recs = load(conn, owner, object)?;
    let find = |r: &Ref| {
        recs.iter().position(|x| &x.r == r).ok_or_else(|| {
            Error::missing_text("One of these records is not in this workspace.".into())
        })
    };
    let (ia, ib) = (find(a)?, find(b)?);
    if a.source == b.source {
        return Err(Error::bad("Pick two records from different sources."));
    }
    let decided = Decided::read(conn, owner)?;
    let (ka, kb) = (a.key(), b.key());
    let ga = decided.of.get(&ka).cloned();
    let gb = decided.of.get(&kb).cloned();
    for g in [&ga, &gb].into_iter().flatten() {
        if decided.members.get(g).is_some_and(|(o, _)| o != object) {
            return Err(Error::conflict(
                "One of these records is already matched on another object.",
            ));
        }
    }
    if let (Some(x), Some(y)) = (&ga, &gb)
        && x == y
    {
        return record_json(conn, owner, object, x);
    }
    if decided.blocked(&ka, &kb) {
        return Err(Error::conflict(
            "You marked these records as different, so they stay apart.",
        ));
    }
    let keys: Vec<Keys> = recs.iter().map(|r| keys_of(&r.data)).collect();
    let (reason, _) = reason_for(&recs, &keys, ia, ib);
    let link = |record: &str, r: &Ref| {
        conn.execute(
            "INSERT INTO identity_links(owner,record,source,rid,reason,at) VALUES(?1,?2,?3,?4,?5,?6)",
            params![owner, record, r.source, r.id, reason, now],
        )
    };
    let record = match (ga, gb) {
        (Some(x), Some(y)) => {
            let (anchor, made): (String, bool) = conn.query_row(
                "SELECT anchor, made FROM identity_records WHERE id=?1",
                [&y],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            conn.execute(
                "UPDATE identity_links SET record=?1 WHERE record=?2 AND owner=?3",
                params![x, y, owner],
            )?;
            conn.execute("DELETE FROM identity_records WHERE id=?1", [&y])?;
            if made {
                release_made(conn, owner, object, &anchor, Some(x.as_str()), now)?;
            }
            x
        }
        (Some(x), None) => {
            link(&x, b)?;
            x
        }
        (None, Some(y)) => {
            link(&y, a)?;
            y
        }
        (None, None) => {
            let id = token();
            conn.execute(
                "INSERT INTO identity_records(id,owner,object,anchor,made,created,updated) VALUES(?1,?2,?3,'',0,?4,?4)",
                params![id, owner, object, now],
            )?;
            link(&id, a)?;
            link(&id, b)?;
            id
        }
    };
    settle(conn, owner, object, &record, now)?;
    let refs: Vec<String> = members_of(conn, &record)?.iter().map(Ref::key).collect();
    let anchor = anchor_ref(conn, object, &record)?;
    let mut all = refs.clone();
    all.push(anchor);
    event(
        conn,
        owner,
        object,
        &record,
        "merge",
        actor,
        json!({"reason": reason, "pair": [a.json(), b.json()], "members": refs}),
        &all,
        now,
    )?;
    record_json(conn, owner, object, &record)
}

fn anchor_ref(conn: &Connection, object: &str, record: &str) -> Outcome<String> {
    let anchor: String = conn.query_row(
        "SELECT anchor FROM identity_records WHERE id=?1",
        [record],
        |r| r.get(0),
    )?;
    Ok(format!("map:{object}|{anchor}"))
}

/// Reject a pair: it is never proposed again, also not through records
/// either side joins later.
pub fn reject(conn: &Connection, owner: i64, object: &str, a: &Ref, b: &Ref, now: i64) -> Outcome<()> {
    check_object(conn, owner, object)?;
    let recs = load(conn, owner, object)?;
    for r in [a, b] {
        if !recs.iter().any(|x| &x.r == r) {
            return Err(Error::missing_text(
                "One of these records is not in this workspace.".into(),
            ));
        }
    }
    let decided = Decided::read(conn, owner)?;
    let (ka, kb) = (a.key(), b.key());
    if decided.of.get(&ka).is_some_and(|g| decided.of.get(&kb) == Some(g)) {
        return Err(Error::conflict("These records are one record now. Split it first."));
    }
    let (x, y) = ordered(&ka, &kb);
    conn.execute(
        "INSERT OR IGNORE INTO identity_rejects(owner,a,b,at) VALUES(?1,?2,?3,?4)",
        params![owner, x, y, now],
    )?;
    event(
        conn,
        owner,
        object,
        "",
        "reject",
        "owner",
        json!({"pair": [a.json(), b.json()]}),
        &[ka, kb],
        now,
    )
}

/// The canonical record behind an id: the record id itself, the row apps see,
/// or one of its store rows.
fn find_record(conn: &Connection, owner: i64, object: &str, id: &str) -> Outcome<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM identity_records WHERE owner=?1 AND object=?2 AND (id=?3 OR anchor=?3)
             UNION SELECT l.record FROM identity_links l JOIN identity_records r ON r.id=l.record
             WHERE l.owner=?1 AND r.object=?2 AND l.source=?4 AND l.rid=?3 LIMIT 1",
            params![owner, object, id, format!("map:{object}")],
            |r| r.get(0),
        )
        .optional()?)
}

/// Undo a match: the canonical record goes and each source record reads as it
/// did before. With `reject`, its pairs are not proposed again.
pub fn split(
    conn: &Connection,
    owner: i64,
    object: &str,
    id: &str,
    reject: bool,
    now: i64,
) -> Outcome<Value> {
    let record = find_record(conn, owner, object, id)?.ok_or_else(Error::missing)?;
    let (anchor, made): (String, bool) = conn.query_row(
        "SELECT anchor, made FROM identity_records WHERE id=?1 AND owner=?2",
        params![record, owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let members = members_of(conn, &record)?;
    if reject {
        for (i, x) in members.iter().enumerate() {
            for y in &members[i + 1..] {
                if x.source != y.source {
                    let (p, q) = ordered(&x.key(), &y.key());
                    conn.execute(
                        "INSERT OR IGNORE INTO identity_rejects(owner,a,b,at) VALUES(?1,?2,?3,?4)",
                        params![owner, p, q, now],
                    )?;
                }
            }
        }
    }
    let mut refs: Vec<String> = members.iter().map(Ref::key).collect();
    refs.push(format!("map:{object}|{anchor}"));
    event(
        conn,
        owner,
        object,
        &record,
        "split",
        "owner",
        json!({"members": members.iter().map(Ref::key).collect::<Vec<_>>(), "rejected": reject}),
        &refs,
        now,
    )?;
    conn.execute("DELETE FROM identity_links WHERE record=?1 AND owner=?2", params![record, owner])?;
    conn.execute("DELETE FROM identity_records WHERE id=?1 AND owner=?2", params![record, owner])?;
    if made {
        release_made(conn, owner, object, &anchor, None, now)?;
    }
    Ok(json!({"split": record, "members": members.iter().map(Ref::json).collect::<Vec<_>>()}))
}

// --- Settings: per-field precedence and auto-accept. ---

pub struct Settings {
    pub auto: bool,
    /// Field to the source that wins it.
    pub precedence: BTreeMap<String, String>,
}

pub fn settings(conn: &Connection, owner: i64, object: &str) -> Outcome<Settings> {
    let row: Option<(bool, String)> = conn
        .query_row(
            "SELECT auto, precedence FROM identity_settings WHERE owner=?1 AND object=?2",
            params![owner, object],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (auto, text) = row.unwrap_or((false, "{}".into()));
    let precedence = serde_json::from_str::<BTreeMap<String, String>>(&text).unwrap_or_default();
    Ok(Settings { auto, precedence })
}

/// The fields of a map object on record.
fn fields_of(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<String>> {
    let text: Option<String> = conn
        .query_row(
            "SELECT columns FROM map_objects WHERE owner=?1 AND name=?2",
            params![owner, object],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .and_then(|t| serde_json::from_str::<Map<String, Value>>(&t).ok())
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default())
}

/// The sources that can take part for an object, as the review names them.
pub fn sources(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Value>> {
    let mut out = Vec::new();
    let mut names = object_names(conn, owner)?;
    names.retain(|n| n == object || account_like(n));
    names.sort_by_key(|n| n != object);
    for name in names {
        out.push(json!({"source": format!("map:{name}"), "label": name, "kind": "object"}));
    }
    for (id, name, provider, _) in lists(conn, owner)? {
        out.push(json!({"source": format!("list:{id}"), "label": name, "kind": "list", "provider": provider}));
    }
    Ok(out)
}

pub fn save_settings(
    conn: &Connection,
    owner: i64,
    object: &str,
    auto: Option<bool>,
    precedence: Option<&Map<String, Value>>,
    now: i64,
) -> Outcome<Settings> {
    check_object(conn, owner, object)?;
    let mut current = settings(conn, owner, object)?;
    if let Some(auto) = auto {
        current.auto = auto;
    }
    if let Some(changes) = precedence {
        let fields = fields_of(conn, owner, object)?;
        let known: Vec<String> = sources(conn, owner, object)?
            .iter()
            .filter_map(|s| s["source"].as_str().map(str::to_owned))
            .collect();
        for (field, source) in changes {
            if !fields.contains(field) {
                return Err(Error::bad_text(format!("\"{field}\" is not a field of {object}.")));
            }
            match source {
                Value::Null => {
                    current.precedence.remove(field);
                }
                Value::String(s) if known.contains(s) => {
                    current.precedence.insert(field.clone(), s.clone());
                }
                _ => return Err(Error::bad("Pick one of the sources shown for this object.")),
            }
        }
        if current.precedence.len() > MAX_PRECEDENCE {
            return Err(Error::bad("Set a winning source for 100 fields or fewer."));
        }
    }
    conn.execute(
        "INSERT INTO identity_settings(owner,object,auto,precedence,updated) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(owner,object) DO UPDATE SET auto=?3, precedence=?4, updated=?5",
        params![
            owner,
            object,
            current.auto,
            serde_json::to_string(&current.precedence)?,
            now
        ],
    )?;
    Ok(current)
}

/// Accept every open pair with the same CRM id or domain, when the owner has
/// turned auto-accept on. Names and similar names always wait for the owner.
pub fn auto_accept(conn: &Connection, owner: i64, object: &str, now: i64) -> Outcome<usize> {
    if !settings(conn, owner, object)?.auto {
        return Ok(0);
    }
    check_object(conn, owner, object)?;
    let recs = load(conn, owner, object)?;
    let keys: Vec<Keys> = recs.iter().map(|r| keys_of(&r.data)).collect();
    let decided = Decided::read(conn, owner)?;
    let mut done = 0;
    for p in open_pairs(&recs, &keys, &decided, object) {
        if !matches!(p.kind, "crm" | "domain") {
            continue;
        }
        if accept(conn, owner, object, &recs[p.a].r, &recs[p.b].r, "auto", now).is_ok() {
            done += 1;
        }
    }
    Ok(done)
}

// --- Reading through the canonical record. ---

struct Group {
    record: String,
    anchor: String,
    made: bool,
    members: Vec<Ref>,
}

fn groups(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Group>> {
    let mut q = conn.prepare(
        "SELECT id, anchor, made FROM identity_records WHERE owner=?1 AND object=?2 ORDER BY created, id",
    )?;
    let heads = q
        .query_map(params![owner, object], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(heads.len());
    for (record, anchor, made) in heads {
        let members = members_of(conn, &record)?;
        out.push(Group {
            record,
            anchor,
            made,
            members,
        });
    }
    Ok(out)
}

/// Source data for merging, read once per call.
struct Sources {
    owner: i64,
    object: String,
    fields: Vec<String>,
    precedence: BTreeMap<String, String>,
    lists: Option<Vec<List>>,
    other: HashMap<String, Vec<Row>>,
}

impl Sources {
    fn new(conn: &Connection, owner: i64, object: &str) -> Outcome<Self> {
        Ok(Self {
            owner,
            object: object.to_owned(),
            fields: fields_of(conn, owner, object)?,
            precedence: settings(conn, owner, object)?.precedence,
            lists: None,
            other: HashMap::new(),
        })
    }

    /// A member's values from another source, under this object's field names.
    fn outside(&mut self, conn: &Connection, r: &Ref) -> Outcome<Option<Map<String, Value>>> {
        let raw = if let Some(list) = r.source.strip_prefix("list:") {
            if self.lists.is_none() {
                self.lists = Some(lists(conn, self.owner)?);
            }
            self.lists
                .as_ref()
                .and_then(|ls| ls.iter().find(|l| l.0 == list))
                .and_then(|l| l.3.iter().find(|(id, _)| id == &r.id))
                .map(|(_, data)| data.clone())
        } else if let Some(object) = r.source.strip_prefix("map:") {
            if !self.other.contains_key(object) {
                let rows = store_rows(conn, self.owner, object)?;
                self.other.insert(object.to_owned(), rows);
            }
            self.other[object]
                .iter()
                .find(|(id, ..)| id == &r.id)
                .map(|(_, _, data)| data.clone())
        } else {
            None
        };
        Ok(raw.map(|data| self.aliased(&data)))
    }

    /// Values under this object's field names: the same name, or a field with
    /// the same role (a CRM's `company` fills the object's `name`).
    fn aliased(&self, data: &Map<String, Value>) -> Map<String, Value> {
        let mut out = Map::new();
        for f in &self.fields {
            let direct = data.get(f).filter(|v| text_of(v).is_some() || v.is_boolean());
            let by_role = || {
                let want = role(f)?;
                data.iter()
                    .find(|(g, v)| role(g) == Some(want) && text_of(v).is_some())
                    .map(|(_, v)| v)
            };
            if let Some(v) = direct.or_else(by_role) {
                out.insert(f.clone(), v.clone());
            }
        }
        out
    }

    /// The merged row of one group, the id apps see it under, and whether the
    /// viewer may see it. Row scoping holds for the merged row and for every
    /// record inside it: a store row of this object must pass on its own, and
    /// any other record that carries the scope field must pass too.
    fn merge(
        &mut self,
        conn: &Connection,
        group: &Group,
        rows: &HashMap<&str, &Row>,
        filter: &Filter,
    ) -> Outcome<Option<Merged>> {
        let here = format!("map:{}", self.object);
        // (source, values, must pass on its own)
        let mut parts: Vec<(String, Map<String, Value>, bool)> = Vec::new();
        let mut own: Vec<&Row> = group
            .members
            .iter()
            .filter(|m| m.source == here)
            .filter_map(|m| rows.get(m.id.as_str()).copied())
            .collect();
        own.sort_by_key(|r| r.1);
        let present = rows
            .get(group.anchor.as_str())
            .copied()
            .or_else(|| own.first().copied());
        let Some(present) = present else { return Ok(None) };
        if group.made && present.0 == group.anchor {
            parts.push((here.clone(), present.2.clone(), false));
        }
        for row in &own {
            parts.push((here.clone(), row.2.clone(), true));
        }
        let mut outside: Vec<&Ref> = group.members.iter().filter(|m| m.source != here).collect();
        if outside.iter().any(|m| m.source.starts_with("list:")) && self.lists.is_none() {
            self.lists = Some(lists(conn, self.owner)?);
        }
        // Other map objects first, then lists in the order they were connected.
        let order = |m: &Ref| {
            let list = m.source.strip_prefix("list:");
            let at = list.and_then(|l| self.lists.as_ref()?.iter().position(|x| x.0 == l));
            (list.is_some(), at.unwrap_or(usize::MAX), m.source.clone(), m.id.clone())
        };
        outside.sort_by_key(|m| order(m));
        for m in outside {
            if let Some(data) = self.outside(conn, m)? {
                parts.push((m.source.clone(), data, false));
            }
        }
        let mut merged = present.2.clone();
        // A restricted caller's record fills only from parts it may see: a
        // part without the rule field could be another company's record.
        let fill: Vec<&(String, Map<String, Value>, bool)> = if filter.restricted() {
            parts.iter().filter(|(_, d, _)| filter.allows(d)).collect()
        } else {
            parts.iter().collect()
        };
        for f in &self.fields {
            let has = |d: &Map<String, Value>| {
                d.get(f)
                    .filter(|v| text_of(v).is_some() || v.is_boolean())
                    .cloned()
            };
            let winner = self.precedence.get(f).and_then(|src| {
                fill.iter()
                    .filter(|(s, ..)| s == src)
                    .find_map(|(_, d, _)| has(d))
            });
            if let Some(v) = winner.or_else(|| fill.iter().find_map(|(_, d, _)| has(d))) {
                merged.insert(f.clone(), v);
            }
        }
        let visible = !filter.restricted()
            || (filter.allows(&merged)
                && parts.iter().all(|(_, d, strict)| {
                    let carries = match filter {
                        Filter::Match { column, .. } => d.get(column).and_then(text_of).is_some(),
                        _ => true,
                    };
                    if *strict || carries { filter.allows(d) } else { true }
                }));
        Ok(Some((present.0.clone(), present.1, merged, visible)))
    }
}

fn owner_of(place: &Place) -> Option<i64> {
    place.key.strip_prefix("map:")?.parse().ok()
}

fn any_group(conn: &Connection, owner: i64, object: &str) -> Outcome<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM identity_records WHERE owner=?1 AND object=?2)",
        params![owner, object],
        |r| r.get(0),
    )?)
}

/// The rows of a shared object as one viewer sees them, with each matched
/// account read as one merged row under the id apps know. `None` when the
/// object has no match, so the caller reads rows as before.
pub fn read_through(
    conn: &Connection,
    place: &Place,
    rows: &[Row],
    filter: &Filter,
) -> Outcome<Option<Vec<Row>>> {
    let Some(owner) = owner_of(place) else { return Ok(None) };
    if !place.shared() || !any_group(conn, owner, &place.tbl)? {
        return Ok(None);
    }
    let here = format!("map:{}", place.tbl);
    let by_id: HashMap<&str, &Row> = rows.iter().map(|r| (r.0.as_str(), r)).collect();
    let mut src = Sources::new(conn, owner, &place.tbl)?;
    let mut hidden: HashSet<String> = HashSet::new();
    let mut shown: HashMap<String, Option<Map<String, Value>>> = HashMap::new();
    for g in groups(conn, owner, &place.tbl)? {
        hidden.insert(g.anchor.clone());
        hidden.extend(g.members.iter().filter(|m| m.source == here).map(|m| m.id.clone()));
        if let Some((id, _, merged, visible)) = src.merge(conn, &g, &by_id, filter)? {
            shown.insert(id, visible.then_some(merged));
        }
    }
    Ok(Some(
        rows.iter()
            .filter_map(|(id, seq, data)| match shown.get(id) {
                Some(merged) => merged.clone().map(|m| (id.clone(), *seq, m)),
                None if hidden.contains(id) => None,
                None => filter.allows(data).then(|| (id.clone(), *seq, data.clone())),
            })
            .collect(),
    ))
}

/// One row by id, read through its canonical record. `None` when the id is
/// not part of a match; `Some(None)` when the viewer may not see it.
pub fn read_one(
    conn: &Connection,
    place: &Place,
    id: &str,
    filter: &Filter,
) -> Outcome<Option<Option<Map<String, Value>>>> {
    let Some(owner) = owner_of(place) else { return Ok(None) };
    if !place.shared() || !any_group(conn, owner, &place.tbl)? {
        return Ok(None);
    }
    let here = format!("map:{}", place.tbl);
    let Some(group) = groups(conn, owner, &place.tbl)?
        .into_iter()
        .find(|g| g.anchor == id || g.members.iter().any(|m| m.source == here && m.id == id))
    else {
        return Ok(None);
    };
    let rows = store_rows(conn, owner, &place.tbl)?;
    let by_id: HashMap<&str, &Row> = rows.iter().map(|r| (r.0.as_str(), r)).collect();
    let mut src = Sources::new(conn, owner, &place.tbl)?;
    Ok(Some(
        src.merge(conn, &group, &by_id, filter)?
            .and_then(|(_, _, merged, visible)| visible.then_some(merged)),
    ))
}

/// Match data the hosted runtime needs to read one object through its
/// canonical records: the object's fields, the owner's per-field precedence,
/// and every accepted group with its members and the values from other
/// sources (other map objects and connected lists) already mapped to the
/// object's field names. Empty groups when nothing is matched.
pub fn hosted_match(conn: &Connection, owner: i64, object: &str) -> Outcome<Value> {
    let here = format!("map:{object}");
    let mut src = Sources::new(conn, owner, object)?;
    let mut out = Vec::new();
    for g in groups(conn, owner, object)? {
        let mut outside: Vec<&Ref> = g.members.iter().filter(|m| m.source != here).collect();
        if outside.iter().any(|m| m.source.starts_with("list:")) && src.lists.is_none() {
            src.lists = Some(lists(conn, owner)?);
        }
        let order = |m: &Ref| {
            let list = m.source.strip_prefix("list:");
            let at = list.and_then(|l| src.lists.as_ref()?.iter().position(|x| x.0 == l));
            (list.is_some(), at.unwrap_or(usize::MAX), m.source.clone(), m.id.clone())
        };
        outside.sort_by_key(|m| order(m));
        let mut parts = Vec::new();
        for m in outside {
            if let Some(data) = src.outside(conn, m)? {
                parts.push(json!({"source": m.source, "data": data}));
            }
        }
        out.push(json!({
            "record": g.record, "anchor": g.anchor, "made": g.made,
            "members": g.members.iter().map(Ref::json).collect::<Vec<_>>(),
            "parts": parts,
        }));
    }
    Ok(json!({
        "fields": fields_of(conn, owner, object)?,
        "precedence": settings(conn, owner, object)?.precedence,
        "groups": out,
    }))
}

/// True when a store row is part of a canonical record. Deleting it from an
/// app is refused: a split comes first, and sources keep their records.
pub fn matched(conn: &Connection, place: &Place, id: &str) -> Outcome<bool> {
    let Some(owner) = owner_of(place) else { return Ok(false) };
    if !place.shared() {
        return Ok(false);
    }
    // Part of a match on any object: an anchor here, or a linked store row.
    Ok(find_record(conn, owner, &place.tbl, id)?.is_some()
        || conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM identity_links WHERE owner=?1 AND source=?2 AND rid=?3)",
            params![owner, format!("map:{}", place.tbl), id],
            |r| r.get::<_, bool>(0),
        )?)
}

pub const MATCHED_DELETE: &str =
    "This record is matched with records in other sources. Split it on the Business map before deleting it.";

/// One canonical record as the review shows it: the merged values (owner
/// view), the row apps see it under and each linked source record.
fn record_json(conn: &Connection, owner: i64, object: &str, record: &str) -> Outcome<Value> {
    let Some(group) = groups(conn, owner, object)?.into_iter().find(|g| g.record == record) else {
        return Err(Error::missing());
    };
    let rows = store_rows(conn, owner, object)?;
    let by_id: HashMap<&str, &Row> = rows.iter().map(|r| (r.0.as_str(), r)).collect();
    let mut src = Sources::new(conn, owner, object)?;
    let merged = src
        .merge(conn, &group, &by_id, &Filter::All)?
        .map(|(id, _, m, _)| (id, m));
    let labels: HashMap<String, String> = sources(conn, owner, object)?
        .into_iter()
        .filter_map(|s| Some((s["source"].as_str()?.to_owned(), s["label"].as_str()?.to_owned())))
        .collect();
    // Map records first, then lists.
    let mut q = conn.prepare(
        "SELECT source, rid, reason FROM identity_links WHERE record=?1
         ORDER BY source NOT LIKE 'map:%', at, source, rid",
    )?;
    let members: Vec<Value> = q
        .query_map([record], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(source, id, reason)| {
            json!({"source": source, "id": id, "reason": reason,
                   "label": labels.get(&source).cloned().unwrap_or_else(|| "Removed source".into())})
        })
        .collect();
    let (id, values) = merged.unwrap_or_else(|| (group.anchor.clone(), Map::new()));
    let name = keys_of(&values).display.unwrap_or_else(|| id.clone());
    Ok(json!({
        "record": record, "id": id, "name": name, "made": group.made,
        "values": values, "members": members,
    }))
}

/// The canonical records of an object, merged as the owner sees them.
pub fn records(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<Value>> {
    let mut out = Vec::new();
    for g in groups(conn, owner, object)? {
        out.push(record_json(conn, owner, object, &g.record)?);
    }
    Ok(out)
}

/// The match events on a record's history, oldest first: every merge and split
/// that touched the row apps see, the canonical record, or its source records.
pub fn timeline(conn: &Connection, owner: i64, object: &str, id: &str) -> Outcome<Vec<Value>> {
    let mut refs: BTreeSet<String> = BTreeSet::new();
    refs.insert(format!("map:{object}|{id}"));
    let mut record_ids: BTreeSet<String> = BTreeSet::new();
    record_ids.insert(id.to_owned());
    if let Some(record) = find_record(conn, owner, object, id)? {
        refs.extend(members_of(conn, &record)?.iter().map(Ref::key));
        record_ids.insert(record);
    }
    // Oldest first: by time, then by the order they were written.
    let mut found: BTreeMap<(i64, i64), Value> = BTreeMap::new();
    let mut by_ref = conn.prepare(
        "SELECT e.id, e.kind, e.actor, e.at, e.detail, e.record, e.rowid FROM identity_events e
         JOIN identity_event_refs r ON r.event=e.id WHERE e.owner=?1 AND r.owner=?1 AND e.object=?2 AND r.ref=?3",
    )?;
    let mut by_record = conn.prepare(
        "SELECT id, kind, actor, at, detail, record, rowid FROM identity_events WHERE owner=?1 AND object=?2 AND record=?3",
    )?;
    let mut collect = |rows: Vec<EventRow>| {
        for (eid, kind, actor, at, detail, record, n) in rows {
            let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
            found.insert(
                (at, n),
                json!({"id": eid, "kind": kind, "actor": actor, "at": at, "record": record,
                       "reason": detail["reason"], "members": detail["members"]}),
            );
        }
    };
    type EventRow = (String, String, String, i64, String, String, i64);
    let read = |r: &rusqlite::Row| -> rusqlite::Result<EventRow> {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, i64>(6)?,
        ))
    };
    for r in &refs {
        collect(by_ref.query_map(params![owner, object, r], read)?.collect::<rusqlite::Result<Vec<_>>>()?);
    }
    for r in &record_ids {
        collect(by_record.query_map(params![owner, object, r], read)?.collect::<rusqlite::Result<Vec<_>>>()?);
    }
    Ok(found.into_values().collect())
}

/// What the map shows per account object: open pairs, records matched, and
/// whether auto-accept is on. Counts only, never a row value.
pub fn summary(conn: &Connection, owner: i64) -> Outcome<Vec<Value>> {
    let mut out = Vec::new();
    let decided = Decided::read(conn, owner)?;
    for object in object_names(conn, owner)?.into_iter().filter(|n| account_like(n)) {
        let recs = load(conn, owner, &object)?;
        let keys: Vec<Keys> = recs.iter().map(|r| keys_of(&r.data)).collect();
        let open = open_pairs(&recs, &keys, &decided, &object).len();
        let merged = decided.members.values().filter(|(o, _)| o == &object).count();
        out.push(json!({
            "object": object, "possible": open, "merged": merged,
            "auto": settings(conn, owner, &object)?.auto,
        }));
    }
    Ok(out)
}

// --- Routes. Owner only for every change (members.rs leaves these unmapped). ---

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairBody {
    a: Ref,
    b: Ref,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SplitBody {
    record: String,
    #[serde(default)]
    reject: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsBody {
    #[serde(default)]
    auto: Option<bool>,
    #[serde(default)]
    precedence: Option<Map<String, Value>>,
}

fn review(conn: &Connection, owner: i64, object: &str) -> Outcome<Value> {
    let s = settings(conn, owner, object)?;
    Ok(json!({
        "object": object,
        "candidates": candidates(conn, owner, object)?,
        "records": records(conn, owner, object)?,
        "sources": sources(conn, owner, object)?,
        "fields": fields_of(conn, owner, object)?,
        "auto": s.auto,
        "precedence": s.precedence,
    }))
}

async fn list(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        Ok(Json(json!({"objects": summary(conn, user)?})))
    })
    .await
}

async fn open(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        Ok(Json(review(conn, user, &object)?))
    })
    .await
}

/// Opening the review runs auto-accept first when the owner turned it on.
async fn scan(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
) -> Outcome<Json<Value>> {
    let (user, out) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            check_object(conn, user, &object)?;
            let accepted = auto_accept(conn, user, &object, now)?;
            let mut out = review(conn, user, &object)?;
            out["autoAccepted"] = json!(accepted);
            Ok((user, Json(out)))
        })
        .await?;
    crate::store::push(&db, user, None).await?;
    Ok(out)
}

async fn accept_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
    Json(body): Json<PairBody>,
) -> Outcome<Json<Value>> {
    let (user, out) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let record = accept(conn, user, &object, &body.a, &body.b, "owner", now)?;
            let mut out = review(conn, user, &object)?;
            out["record"] = record;
            Ok((user, Json(out)))
        })
        .await?;
    crate::store::push(&db, user, None).await?;
    Ok(out)
}

async fn reject_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
    Json(body): Json<PairBody>,
) -> Outcome<Json<Value>> {
    let (user, out) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            reject(conn, user, &object, &body.a, &body.b, now)?;
            Ok((user, Json(review(conn, user, &object)?)))
        })
        .await?;
    crate::store::push(&db, user, None).await?;
    Ok(out)
}

async fn split_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
    Json(body): Json<SplitBody>,
) -> Outcome<Json<Value>> {
    let (user, out) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            check_object(conn, user, &object)?;
            split(conn, user, &object, &body.record, body.reject, now)?;
            Ok((user, Json(review(conn, user, &object)?)))
        })
        .await?;
    crate::store::push(&db, user, None).await?;
    Ok(out)
}

async fn settings_route(
    State(db): State<Database>,
    h: HeaderMap,
    Path(object): Path<String>,
    Json(body): Json<SettingsBody>,
) -> Outcome<Json<Value>> {
    let (user, out) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let turned_on = body.auto == Some(true);
            save_settings(conn, user, &object, body.auto, body.precedence.as_ref(), now)?;
            let accepted = if turned_on {
                auto_accept(conn, user, &object, now)?
            } else {
                0
            };
            let mut out = review(conn, user, &object)?;
            out["autoAccepted"] = json!(accepted);
            Ok((user, Json(out)))
        })
        .await?;
    crate::store::push(&db, user, None).await?;
    Ok(out)
}

async fn history(
    State(db): State<Database>,
    h: HeaderMap,
    Path((object, id)): Path<(String, String)>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        check_object(conn, user, &object)?;
        Ok(Json(json!({"events": timeline(conn, user, &object, &id)?})))
    })
    .await
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/matches", get(list))
        .route("/api/matches/{object}", get(open))
        .route("/api/matches/{object}/scan", post(scan))
        .route("/api/matches/{object}/accept", post(accept_route))
        .route("/api/matches/{object}/reject", post(reject_route))
        .route("/api/matches/{object}/split", post(split_route))
        .route("/api/matches/{object}/settings", post(settings_route))
        .route("/api/matches/{object}/history/{id}", get(history))
}
