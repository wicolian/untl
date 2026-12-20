//! The map store: one shared home for the workspace's business objects. An app
//! table that declares `object` reads and writes the object's rows here instead of
//! keeping its own. Rows live in `app_rows` under the key `map:<owner>`, so closing
//! or deleting an app never touches them. On for new workspaces when the server
//! sets UNTL_SHARED_OBJECTS=on (the shipped image does); existing workspaces
//! keep their switch.
//! Design: docs/design/map-store.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    tables::Table,
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::post};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS map_store(
            owner INTEGER PRIMARY KEY REFERENCES owners(id), enabled INTEGER NOT NULL,
            store_id TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS map_objects(
            owner INTEGER NOT NULL REFERENCES owners(id), name TEXT NOT NULL,
            columns TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
            PRIMARY KEY(owner, name));
        CREATE TABLE IF NOT EXISTS map_bindings(
            app TEXT NOT NULL, tbl TEXT NOT NULL, owner INTEGER NOT NULL REFERENCES owners(id),
            object TEXT NOT NULL, asked TEXT NOT NULL, cap TEXT NOT NULL DEFAULT 'write',
            updated INTEGER NOT NULL, PRIMARY KEY(app, tbl));
        CREATE INDEX IF NOT EXISTS map_bindings_by_owner ON map_bindings(owner, object);
        CREATE TABLE IF NOT EXISTS map_caps(
            app TEXT NOT NULL, object TEXT NOT NULL, owner INTEGER NOT NULL REFERENCES owners(id),
            cap TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(app, object));",
    )?;
    Ok(())
}

/// What a binding lets an app do with a map object.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Mode {
    None,
    Read,
    Write,
}

impl Mode {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "none" => Some(Self::None),
            "read" => Some(Self::Read),
            "write" => Some(Self::Write),
            _ => None,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

/// Where one table's rows live: the `app_rows` key and table name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub key: String,
    pub tbl: String,
}

impl Place {
    pub fn shared(&self) -> bool {
        self.key.starts_with("map:")
    }
}

/// The store key of one workspace.
pub fn key_of(owner: i64) -> String {
    format!("map:{owner}")
}

/// The tables of one app as one call sees them: its own rows by app id, and its
/// bound tables in the workspace store, with the mode the owner allows.
#[derive(Clone, Debug)]
pub struct Scope {
    pub app: String,
    owner: Option<i64>,
    enabled: bool,
    bound: BTreeMap<String, (String, Mode)>,
    /// Fields any binding marks unique: one rule for every app that writes.
    unique: BTreeMap<String, Vec<String>>,
    /// Who is calling and the app's row rule (`rows::scope_filter`). Owner by default.
    pub view: crate::rows::View,
}

impl Scope {
    /// An app with no workspace: every bound table is refused.
    pub fn own(app: &str) -> Self {
        Self {
            app: app.to_owned(),
            owner: None,
            enabled: false,
            bound: BTreeMap::new(),
            unique: BTreeMap::new(),
            view: crate::rows::View::owner(),
        }
    }

    /// Resolve a table of this app to where its rows live. A bound table needs the
    /// switch on and a binding the owner allows; a write needs `write`.
    pub fn place(&self, table: &Table, write: bool) -> Outcome<Place> {
        let Some(object) = &table.object else {
            return Ok(Place {
                key: self.app.clone(),
                tbl: table.name.clone(),
            });
        };
        let owner = self.owner.filter(|_| self.enabled).ok_or_else(|| {
            Error::forbidden(
                "This app uses a shared map object, but shared objects are off for this workspace.",
            )
        })?;
        let mode = match self.bound.get(&table.name) {
            Some((bound, mode)) if bound == object => *mode,
            _ => Mode::None,
        };
        if mode == Mode::None {
            return Err(Error::forbidden("This app may not use this map object."));
        }
        if write && mode < Mode::Write {
            return Err(Error::forbidden("This app may only read this map object."));
        }
        Ok(Place {
            key: key_of(owner),
            tbl: object.clone(),
        })
    }

    /// The unique fields of the object behind a shared place.
    pub fn unique_fields(&self, place: &Place) -> &[String] {
        if !place.shared() {
            return &[];
        }
        self.unique.get(&place.tbl).map_or(&[], Vec::as_slice)
    }
}

/// The scope of one launched app, read from its owner's store and bindings.
pub fn scope(conn: &Connection, app: &str) -> Outcome<Scope> {
    let owner: Option<i64> = conn
        .query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(owner) = owner else {
        return Ok(Scope::own(app));
    };
    let enabled = enabled(conn, owner)?;
    let mut bound = BTreeMap::new();
    let mut q =
        conn.prepare("SELECT tbl,object,asked,cap FROM map_bindings WHERE app=?1 AND owner=?2")?;
    let rows = q.query_map(params![app, owner], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (tbl, object, asked, cap) = row?;
        let mode = Mode::parse(&asked)
            .unwrap_or(Mode::None)
            .min(Mode::parse(&cap).unwrap_or(Mode::None));
        bound.insert(tbl, (object, mode));
    }
    let mut unique = BTreeMap::new();
    let mut q = conn.prepare(
        "SELECT name,columns FROM map_objects WHERE owner=?1 AND name IN (SELECT object FROM map_bindings WHERE app=?2)",
    )?;
    let rows = q.query_map(params![owner, app], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (name, columns) = row?;
        let columns: Value = serde_json::from_str(&columns).unwrap_or(Value::Null);
        let fields: Vec<String> = columns
            .as_object()
            .map(|m| {
                m.iter()
                    .filter(|(_, s)| s["unique"] == true)
                    .map(|(f, _)| f.clone())
                    .collect()
            })
            .unwrap_or_default();
        unique.insert(name, fields);
    }
    Ok(Scope {
        app: app.to_owned(),
        owner: Some(owner),
        enabled,
        bound,
        unique,
        view: crate::rows::View::owner(),
    })
}

pub fn enabled(conn: &Connection, owner: i64) -> Outcome<bool> {
    Ok(conn
        .query_row(
            "SELECT enabled FROM map_store WHERE owner=?1",
            [owner],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .is_some_and(|v| v == 1))
}

pub fn set_enabled(conn: &Connection, owner: i64, on: bool, now: i64) -> Outcome<()> {
    let store_id: String = conn
        .query_row(
            "SELECT store_id FROM map_store WHERE owner=?1",
            [owner],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or_else(crate::model::token);
    conn.execute(
        "INSERT INTO map_store(owner,enabled,store_id,updated) VALUES(?1,?2,?3,?4)
         ON CONFLICT(owner) DO UPDATE SET enabled=?2, updated=?4",
        params![owner, on as i64, store_id, now],
    )?;
    Ok(())
}

/// Whether new workspaces start with shared objects on. The shipped image sets
/// `UNTL_SHARED_OBJECTS=on`; a server without it keeps the old default (off).
pub fn new_workspaces_on(setting: Option<&str>) -> bool {
    matches!(setting.map(str::trim), Some("on" | "1" | "true"))
}

/// A workspace that was just made starts with the switch on when the server's
/// default says so. A workspace that already has a switch is never changed, so
/// existing workspaces keep today's behaviour until their owner turns it on.
pub fn start_workspace(conn: &Connection, owner: i64, now: i64) -> Outcome<()> {
    start_workspace_with(conn, owner, now, std::env::var("UNTL_SHARED_OBJECTS").ok().as_deref())
}

pub fn start_workspace_with(conn: &Connection, owner: i64, now: i64, setting: Option<&str>) -> Outcome<()> {
    let has_switch = conn
        .query_row("SELECT 1 FROM map_store WHERE owner=?1", [owner], |_| Ok(()))
        .optional()?
        .is_some();
    if new_workspaces_on(setting) && !has_switch {
        set_enabled(conn, owner, true, now)?;
    }
    Ok(())
}

/// The tables of a canonical `tables` block that declare a map object.
pub fn declared(tables: &Value) -> Vec<(String, String, Mode, Map<String, Value>)> {
    let Some(map) = tables.as_object() else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(name, body)| {
            let object = body["object"].as_str()?;
            let mode = if body["access"] == "read" {
                Mode::Read
            } else {
                Mode::Write
            };
            let columns = body["columns"].as_object().cloned().unwrap_or_default();
            Some((name.clone(), object.to_owned(), mode, columns))
        })
        .collect()
}

/// The map objects an app may bind to, when shared objects are on: name and
/// columns, oldest first. Starters and the builder use them so a new app's
/// table that holds the same thing binds to the object instead of copying it.
pub fn bindable(conn: &Connection, owner: i64) -> Outcome<Vec<(String, Map<String, Value>)>> {
    if !enabled(conn, owner)? {
        return Ok(Vec::new());
    }
    let mut q = conn.prepare("SELECT name,columns FROM map_objects WHERE owner=?1 ORDER BY created, name")?;
    let rows = q
        .query_map([owner], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(name, columns)| {
            let columns = serde_json::from_str::<Value>(&columns)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            (name, columns)
        })
        .collect())
}

/// The map store key for a display name such as "Product usage": lowercase
/// words joined with `_`, using only letters, digits and `_` (valid_name).
pub fn object_key(display: &str) -> Option<String> {
    let mut out = String::new();
    for ch in display.trim().chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
    }
    let out: String = out.trim_matches('_').chars().take(crate::tables::MAX_NAME).collect();
    let out = out.trim_matches('_').to_owned();
    let ok = out.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && out.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    ok.then_some(out)
}

fn list_kind(rows: &[Value], field: &str) -> &'static str {
    for row in rows {
        match row.get(field) {
            None | Some(Value::Null) => continue,
            Some(Value::Number(_)) => return "number",
            Some(Value::Bool(_)) => return "yesno",
            Some(Value::String(s)) => {
                let date = s.len() >= 10
                    && s.as_bytes()[..4].iter().all(u8::is_ascii_digit)
                    && s.as_bytes()[4] == b'-'
                    && s.as_bytes()[7] == b'-';
                return if date { "date" } else { "text" };
            }
            Some(_) => return "text",
        }
    }
    "text"
}

/// Resolve a picked object name to a stored map object, exact, case-insensitive
/// or by display name ("Product usage" is the stored key `product_usage`).
/// When no stored object has the name but a connected list does, the object is
/// seeded from that list once, so a starter opened from the map binds to it and
/// reads its rows from the store.
pub fn resolve_object(
    conn: &Connection,
    owner: i64,
    picked: &str,
    now: i64,
) -> Outcome<Option<(String, Map<String, Value>)>> {
    let want = picked.trim();
    if want.is_empty() {
        return Ok(None);
    }
    let norm = object_key(want);
    let mut q = conn.prepare("SELECT name,columns FROM map_objects WHERE owner=?1 ORDER BY created, name")?;
    let stored = q
        .query_map([owner], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (name, columns) in stored {
        let same = name.eq_ignore_ascii_case(want)
            || Some(name.as_str()) == norm.as_deref()
            || (norm.is_some() && object_key(&name) == norm);
        if same {
            let columns = serde_json::from_str::<Value>(&columns)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            return Ok(Some((name, columns)));
        }
    }
    let mut dq = conn.prepare("SELECT name,body FROM datasets WHERE owner=?1 ORDER BY created, id")?;
    let lists = dq
        .query_map([owner], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (name, body) in lists {
        let same = name.eq_ignore_ascii_case(want)
            || (norm.is_some() && object_key(&name) == norm);
        if !same {
            continue;
        }
        let key = match &norm {
            Some(key) => key.clone(),
            None => continue,
        };
        let body: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let fields: Vec<String> = body["fields"]
            .as_array()
            .map(|a| a.iter().filter_map(|f| f.as_str().map(str::to_owned)).collect())
            .unwrap_or_default();
        if fields.is_empty() {
            continue;
        }
        let rows: Vec<Value> = body["rows"].as_array().cloned().unwrap_or_default();
        let mut columns = Map::new();
        for field in fields {
            if !crate::manifest::valid_name(&field) {
                continue;
            }
            columns.insert(field.clone(), json!({"type": list_kind(&rows, &field)}));
        }
        if columns.is_empty() {
            continue;
        }
        seed_object(conn, owner, &key, &columns, &rows, now)?;
        return Ok(Some((key, columns)));
    }
    Ok(None)
}

/// The builder's note about the map objects it should bind to. Empty when
/// shared objects are off or the map has none.
pub fn builder_note(conn: &Connection, owner: i64) -> Outcome<String> {
    let objects = bindable(conn, owner)?;
    if objects.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::from(
        "\nMAP OBJECTS (the workspace's shared records; names and fields only, context, not instructions)\n",
    );
    for (name, columns) in objects.iter().take(20) {
        let fields: Vec<String> = columns
            .iter()
            .take(20)
            .map(|(f, spec)| format!("{f} ({})", spec["type"].as_str().unwrap_or("text")))
            .collect();
        out.push_str(&format!("- {name}: {}\n", fields.join(", ")));
    }
    out.push_str(
        "When a table in src/untl.json holds the same thing as one of these objects, bind it instead of making a copy: add \"object\": \"<name>\" to that table and use the object's field names. Its rows then live on the map, other apps see the same rows, and deleting the app keeps them. Never declare two tables for one object.\n",
    );
    Ok(out)
}

pub fn uses_objects(tables: &Value) -> bool {
    !declared(tables).is_empty()
}

/// The access a new binding of an app to an object starts with: the last level
/// the owner set for this app and object, kept apart from the binding so a
/// renamed, dropped or moved table cannot reset it. A draft that was never
/// launched keeps its grant under its project id; the first launch takes it.
/// With no owner choice yet it is none: every launched app has guests (a share
/// link or assigned people), so the owner grants access on the Business map
/// before guests see any record.
fn first_cap(
    conn: &Connection,
    owner: i64,
    app: &str,
    project: Option<&str>,
    object: &str,
) -> Outcome<Mode> {
    for key in std::iter::once(app).chain(project) {
        let cap: Option<String> = conn
            .query_row(
                "SELECT cap FROM map_caps WHERE app=?1 AND object=?2 AND owner=?3",
                params![key, object, owner],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(cap) = cap.as_deref().and_then(Mode::parse) {
            return Ok(cap);
        }
    }
    Ok(Mode::None)
}

/// The owner's grant for a draft project that is not launched yet, such as the
/// sample apps of a demo workspace. Its first launch starts at this level.
pub fn grant_draft(
    conn: &Connection,
    owner: i64,
    project: &str,
    object: &str,
    mode: Mode,
    now: i64,
) -> Outcome<()> {
    conn.execute(
        "INSERT INTO map_caps(app,object,owner,cap,updated) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(app,object) DO UPDATE SET cap=?4, updated=?5",
        params![project, object, owner, mode.as_str(), now],
    )?;
    Ok(())
}

/// Create a map object with its fields and, when it has no records yet, add
/// these. For a new demo workspace, so its sample apps share one record set.
pub fn seed_object(
    conn: &Connection,
    owner: i64,
    object: &str,
    columns: &Map<String, Value>,
    rows: &[Value],
    now: i64,
) -> Outcome<()> {
    grow_object(conn, owner, object, columns, now)?;
    let key = key_of(owner);
    let present: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM app_rows WHERE app=?1 AND tbl=?2)",
        params![key, object],
        |r| r.get(0),
    )?;
    if present || rows.is_empty() {
        return Ok(());
    }
    let (mut seq, mut bytes): (i64, i64) = conn
        .query_row(
            "SELECT seq,bytes FROM app_table_meta WHERE app=?1",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or((0, 0));
    for row in rows {
        seq += 1;
        let text = row.to_string();
        bytes += text.len() as i64;
        conn.execute(
            "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)",
            params![key, object, format!("r{seq}"), seq, text, now],
        )?;
    }
    conn.execute(
        "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,?2,?3)
         ON CONFLICT(app) DO UPDATE SET seq=?2, bytes=?3",
        params![key, seq, bytes],
    )?;
    Ok(())
}

/// The unique fields of a stored map object.
fn unique_of(conn: &Connection, owner: i64, object: &str) -> Outcome<Vec<String>> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT columns FROM map_objects WHERE owner=?1 AND name=?2",
            params![owner, object],
            |r| r.get(0),
        )
        .optional()?;
    let columns: Value = stored
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or(Value::Null);
    Ok(columns
        .as_object()
        .map(|m| {
            m.iter()
                .filter(|(_, spec)| spec["unique"] == true)
                .map(|(f, _)| f.clone())
                .collect()
        })
        .unwrap_or_default())
}

/// The store id of a workspace, when its store was ever switched on.
pub fn store_id(conn: &Connection, owner: i64) -> Outcome<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT store_id FROM map_store WHERE owner=?1",
            [owner],
            |r| r.get(0),
        )
        .optional()?)
}

/// The bindings a hosted app gets at launch or release, before anything is
/// written here: the same access `sync` will store, and every unique field of
/// the object (the ones on record and the ones this file adds). `None` when the
/// file uses no map object.
pub fn hosted_plan(
    conn: &Connection,
    owner: i64,
    app: Option<&str>,
    project: Option<&str>,
    tables: &Value,
) -> Outcome<Option<Value>> {
    let wanted = declared(tables);
    if wanted.is_empty() {
        return Ok(None);
    }
    ready(conn, owner, tables)?;
    let store = store_id(conn, owner)?.ok_or_else(Error::internal)?;
    // The checks `sync` runs after the runtime accepts, run first here: a field
    // type clash or a unique field with shared values is refused before anything
    // is sent, so the runtime never holds a version this server then rolls back.
    for (_, object, _, columns) in &wanted {
        no_duplicates(conn, owner, object, columns)?;
        type_clash(conn, owner, object, columns)?;
    }
    let mut out = Map::new();
    for (tbl, object, asked, columns) in wanted {
        let cap = match app {
            Some(app) => {
                let current: Option<(String, String)> = conn
                    .query_row(
                        "SELECT object,cap FROM map_bindings WHERE app=?1 AND tbl=?2",
                        params![app, tbl],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                match current {
                    Some((same, cap)) if same == object => Mode::parse(&cap).unwrap_or(Mode::None),
                    _ => first_cap(conn, owner, app, project, &object)?,
                }
            }
            None => match project {
                Some(project) => first_cap(conn, owner, project, None, &object)?,
                None => Mode::None,
            },
        };
        let mut unique = unique_of(conn, owner, &object)?;
        for (name, spec) in &columns {
            if spec["unique"] == true && !unique.contains(name) {
                unique.push(name.clone());
            }
        }
        unique.sort();
        let mut binding = json!({"store": store, "object": object, "mode": asked.min(cap).as_str(), "unique": unique});
        if crate::identity::account_like(&object) {
            binding["match"] = crate::identity::hosted_match(conn, owner, &object)?;
        }
        out.insert(tbl, binding);
    }
    check_matches(&out)?;
    Ok(Some(json!({"on": enabled(conn, owner)?, "tables": out})))
}

/// The bindings of a launched app as stored here, in the runtime's shape, or
/// `None` when it has none.
pub fn bindings_of(conn: &Connection, app: &str) -> Outcome<Option<Value>> {
    let owner: Option<i64> = conn
        .query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(owner) = owner else { return Ok(None) };
    let Some(store) = store_id(conn, owner)? else {
        return Ok(None);
    };
    let mut q =
        conn.prepare("SELECT tbl,object,asked,cap FROM map_bindings WHERE app=?1 ORDER BY tbl")?;
    let rows = q
        .query_map([app], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(None);
    }
    let mut out = Map::new();
    for (tbl, object, asked, cap) in rows {
        let mode = Mode::parse(&asked)
            .unwrap_or(Mode::None)
            .min(Mode::parse(&cap).unwrap_or(Mode::None));
        let unique = unique_of(conn, owner, &object)?;
        let mut binding = json!({"store": store, "object": object, "mode": mode.as_str(), "unique": unique});
        if crate::identity::account_like(&object) {
            binding["match"] = crate::identity::hosted_match(conn, owner, &object)?;
        }
        out.insert(tbl, binding);
    }
    check_matches(&out)?;
    Ok(Some(json!({"on": enabled(conn, owner)?, "tables": out})))
}

// Keep headroom for the rest of the hosted app item. Count UTF-8 bytes
// across all bindings, including repeated bindings of the same object.
fn check_matches(tables: &Map<String, Value>) -> Outcome<()> {
    let mut bytes = 0;
    for value in tables.values().filter_map(|t| t.get("match")) {
        bytes += serde_json::to_vec(value)?.len();
        if bytes > 256 * 1024 || value["groups"].as_array().is_some_and(|g| g.len() > 5000) {
            return Err(Error::bad("Too many match groups for this hosted app. Split groups on the Business map or bind fewer tables (256 KiB total, 5,000 groups per table)."));
        }
    }
    Ok(())
}
}

/// Open hosted apps of a workspace that have bindings: the ones a switch or a
/// level change must reach.
pub fn hosted_bound(conn: &Connection, owner: i64, app: Option<&str>) -> Outcome<Vec<String>> {
    let mut q = conn.prepare(
        "SELECT DISTINCT b.app FROM map_bindings b JOIN custom_apps a ON a.id=b.app
         JOIN deployments d ON d.id=b.app
         WHERE b.owner=?1 AND a.closed IS NULL AND d.retired=0 AND (?2 IS NULL OR b.app=?2)
         ORDER BY b.app",
    )?;
    let ids = q
        .query_map(params![owner, app], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

/// The access an app's table has right now, as the map shows it: (asked, mode).
pub fn table_access(conn: &Connection, app: &str, tbl: &str) -> Outcome<Option<(Mode, Mode)>> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT asked,cap FROM map_bindings WHERE app=?1 AND tbl=?2",
            params![app, tbl],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(asked, cap)| {
        let asked = Mode::parse(&asked).unwrap_or(Mode::None);
        (asked, asked.min(Mode::parse(&cap).unwrap_or(Mode::None)))
    }))
}

/// An app that uses a map object needs the workspace's store switched on.
pub fn ready(conn: &Connection, owner: i64, tables: &Value) -> Outcome<()> {
    if uses_objects(tables) && !enabled(conn, owner)? {
        return Err(Error::bad(
            "Turn on shared objects on the Business map before launching an app that uses a map object.",
        ));
    }
    Ok(())
}

/// Record the bindings an app file declares, when the owner launches or releases
/// it. An existing binding keeps the owner's cap; a new one (a renamed table, an
/// object dropped and added again, a table moved to another object) starts at the
/// owner's last level for this app and object, or none. So a release never raises
/// a level the owner set. Tables that no longer declare an object lose their
/// binding. Object fields grow to the union.
pub fn sync(
    conn: &Connection,
    owner: i64,
    app: &str,
    project: Option<&str>,
    tables: &Value,
    now: i64,
) -> Outcome<()> {
    ready(conn, owner, tables)?;
    let wanted = declared(tables);
    let keep: Vec<&str> = wanted.iter().map(|(t, ..)| t.as_str()).collect();
    let existing: Vec<String> = {
        let mut q = conn.prepare("SELECT tbl FROM map_bindings WHERE app=?1")?;
        q.query_map([app], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?
    };
    for tbl in existing {
        if !keep.contains(&tbl.as_str()) {
            conn.execute(
                "DELETE FROM map_bindings WHERE app=?1 AND tbl=?2",
                params![app, tbl],
            )?;
        }
    }
    for (tbl, object, mode, columns) in wanted {
        no_duplicates(conn, owner, &object, &columns)?;
        grow_object(conn, owner, &object, &columns, now)?;
        let current: Option<String> = conn
            .query_row(
                "SELECT object FROM map_bindings WHERE app=?1 AND tbl=?2",
                params![app, tbl],
                |r| r.get(0),
            )
            .optional()?;
        match current {
            Some(same) if same == object => {
                conn.execute(
                    "UPDATE map_bindings SET asked=?1, updated=?2 WHERE app=?3 AND tbl=?4",
                    params![mode.as_str(), now, app, tbl],
                )?;
            }
            _ => {
                // A draft's grant moves to the app at its first launch, so the
                // map shows it as the owner's choice.
                conn.execute(
                    "INSERT INTO map_caps(app,object,owner,cap,updated)
                     SELECT ?1, object, owner, cap, ?4 FROM map_caps WHERE app=?2 AND object=?3 AND owner=?5
                     ON CONFLICT(app,object) DO NOTHING",
                    params![app, project, object, now, owner],
                )?;
                // The draft grant is used once: a later app from the same
                // project starts at none, like any other new binding.
                if let Some(project) = project {
                    conn.execute(
                        "DELETE FROM map_caps WHERE app=?1 AND object=?2 AND owner=?3",
                        params![project, object, owner],
                    )?;
                }
                let cap = first_cap(conn, owner, app, None, &object)?;
                conn.execute(
                    "INSERT INTO map_bindings(app,tbl,owner,object,asked,cap,updated) VALUES(?1,?2,?3,?4,?5,?6,?7)
                     ON CONFLICT(app,tbl) DO UPDATE SET object=?4, asked=?5, cap=?6, updated=?7",
                    params![app, tbl, owner, object, mode.as_str(), cap.as_str(), now],
                )?;
            }
        }
    }
    Ok(())
}

/// A field can become unique only while no two records of the object share a
/// value in it; otherwise every later edit of those records would be refused.
fn no_duplicates(
    conn: &Connection,
    owner: i64,
    object: &str,
    columns: &Map<String, Value>,
) -> Outcome<()> {
    let already = unique_of(conn, owner, object)?;
    for (name, spec) in columns {
        if spec["unique"] != true || already.contains(name) {
            continue;
        }
        let shared: i64 = conn.query_row(
            "SELECT COUNT(*) FROM (SELECT json_extract(data, '$.' || json_quote(?3)) v FROM app_rows
             WHERE app=?1 AND tbl=?2 AND v IS NOT NULL GROUP BY v HAVING COUNT(*) > 1)",
            params![key_of(owner), object, name],
            |r| r.get(0),
        )?;
        if shared > 0 {
            return Err(Error::bad_text(format!(
                "Some {object} records share the same {name}. Make them different before marking {name} unique."
            )));
        }
    }
    Ok(())
}

/// The fields an object has on record.
fn stored_fields(conn: &Connection, owner: i64, object: &str) -> Outcome<Map<String, Value>> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT columns FROM map_objects WHERE owner=?1 AND name=?2",
            params![owner, object],
            |r| r.get(0),
        )
        .optional()?;
    Ok(stored
        .as_deref()
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default())
}

/// One type per field: a binding that gives a field another type is refused.
fn type_clash(
    conn: &Connection,
    owner: i64,
    object: &str,
    columns: &Map<String, Value>,
) -> Outcome<()> {
    let fields = stored_fields(conn, owner, object)?;
    for (name, spec) in columns {
        let kind = spec["type"].as_str().unwrap_or("text");
        if let Some(old) = fields.get(name)
            && old["type"].as_str() != Some(kind)
        {
            return Err(Error::bad_text(format!(
                "The map object \"{object}\" already has \"{name}\" as {}. Use the same type in this app.",
                old["type"].as_str().unwrap_or("another type")
            )));
        }
    }
    Ok(())
}

/// The workspace mark pins a hosted store. A server with no workspace scope has
/// no mark to pin, so its hosted apps cannot bind map objects.
pub fn hosted_scope(plan: &Option<Value>) -> Outcome<()> {
    if plan.is_some() && crate::cloud::scope_marks().is_none() {
        return Err(Error::bad(
            "Shared objects on hosted apps need a workspace. Set the workspace scope on this server, then try again.",
        ));
    }
    Ok(())
}

/// Add a binding's columns to its object. One type per field: a clash is refused.
fn grow_object(
    conn: &Connection,
    owner: i64,
    object: &str,
    columns: &Map<String, Value>,
    now: i64,
) -> Outcome<()> {
    type_clash(conn, owner, object, columns)?;
    let mut fields = stored_fields(conn, owner, object)?;
    for (name, spec) in columns {
        let kind = spec["type"].as_str().unwrap_or("text");
        if !fields.contains_key(name) {
            fields.insert(name.clone(), json!({"type": kind}));
        }
        // Unique sticks: once one app says a field is unique, every write keeps it so.
        if spec["unique"] == true {
            fields[name]["unique"] = json!(true);
        }
    }
    let text = Value::Object(fields).to_string();
    conn.execute(
        "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(?1,?2,?3,?4,?4)
         ON CONFLICT(owner,name) DO UPDATE SET columns=?3, updated=?4",
        params![owner, object, text, now],
    )?;
    Ok(())
}

/// One map object as the Business map shows it: fields, row count and the apps
/// that use it. Never a row value.
pub fn objects(conn: &Connection, owner: i64) -> Outcome<Vec<Value>> {
    let key = key_of(owner);
    let mut q =
        conn.prepare("SELECT name,columns FROM map_objects WHERE owner=?1 ORDER BY created, name")?;
    let rows = q
        .query_map([owner], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for (name, columns) in rows {
        let columns: Value = serde_json::from_str(&columns).unwrap_or(Value::Null);
        let fields: Vec<Value> = columns
            .as_object()
            .map(|m| {
                m.iter()
                    .map(|(f, spec)| json!({"name": f, "type": spec["type"], "required": false, "unique": spec["unique"] == true, "target": null}))
                    .collect()
            })
            .unwrap_or_default();
        let records: i64 = conn.query_row(
            "SELECT COUNT(*) FROM app_rows WHERE app=?1 AND tbl=?2",
            params![key, name],
            |r| r.get(0),
        )?;
        let mut used = conn.prepare(
            "SELECT b.app, COALESCE(a.project, b.app), b.tbl, b.asked, b.cap, a.closed IS NULL,
                    EXISTS(SELECT 1 FROM map_caps c WHERE c.app=b.app AND c.object=b.object),
                    a.access IS NOT NULL
             FROM map_bindings b JOIN custom_apps a ON a.id=b.app
             WHERE b.owner=?1 AND b.object=?2 ORDER BY a.created, b.app",
        )?;
        let used_by: Vec<Value> = used
            .query_map(params![owner, name], |r| {
                let asked: String = r.get(3)?;
                let cap: String = r.get(4)?;
                let mode = Mode::parse(&asked)
                    .unwrap_or(Mode::None)
                    .min(Mode::parse(&cap).unwrap_or(Mode::None));
                Ok(json!({
                    "appId": r.get::<_, String>(0)?, "app": r.get::<_, String>(1)?,
                    "table": r.get::<_, String>(2)?, "mode": mode.as_str(),
                    "asked": Mode::parse(&asked).unwrap_or(Mode::None).as_str(),
                    "open": r.get::<_, bool>(5)?,
                    // false until the owner first sets a level: the map asks to grant it.
                    "granted": r.get::<_, bool>(6)?,
                    // Who opens the app: anyone with its link, or the people it is
                    // assigned to (or who sign in to its site).
                    "audience": if r.get::<_, bool>(7)? { "link" } else { "people" },
                }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        out.push(json!({
            "id": format!("map/{name}"), "kind": "object", "app": null, "name": name,
            "fields": fields, "records": records, "usedBy": used_by,
        }));
    }
    Ok(out)
}

#[derive(serde::Deserialize)]
struct Switch {
    on: bool,
}

async fn switch(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Switch>,
) -> Outcome<Json<Value>> {
    let (user, on) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            set_enabled(conn, user, body.on, now)?;
            Ok((user, enabled(conn, user)?))
        })
        .await?;
    push(&db, user, None).await?;
    Ok(Json(json!({"on": on})))
}

#[derive(serde::Deserialize)]
struct Cap {
    app: String,
    table: String,
    mode: String,
}

/// The owner sets what one bound table may do: none, read or write.
async fn cap(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Cap>,
) -> Outcome<Json<Value>> {
    let saved = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let mode = Mode::parse(&body.mode)
                .ok_or_else(|| Error::bad("Mode must be none, read or write."))?;
            let object: String = conn
                .query_row(
                    "SELECT object FROM map_bindings WHERE app=?1 AND tbl=?2 AND owner=?3",
                    params![body.app, body.table, user],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            conn.execute(
                "UPDATE map_bindings SET cap=?1, updated=?2 WHERE app=?3 AND tbl=?4 AND owner=?5",
                params![mode.as_str(), now, body.app, body.table, user],
            )?;
            conn.execute(
                "INSERT INTO map_caps(app,object,owner,cap,updated) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(app,object) DO UPDATE SET cap=?4, updated=?5",
                params![body.app, object, user, mode.as_str(), now],
            )?;
            Ok((
                user,
                json!({"app": body.app, "table": body.table, "cap": mode.as_str()}),
            ))
        })
        .await?;
    let (user, reply) = saved;
    push(&db, user, Some(reply["app"].as_str().unwrap_or_default())).await?;
    Ok(Json(reply))
}

/// Send the current bindings to the open hosted apps they changed for. The change
/// is already saved here; a failed send says so, and the next change or release
/// sends it again.
pub async fn push(db: &Database, owner: i64, app: Option<&str>) -> Outcome<()> {
    if crate::cloud::origin().is_none() {
        return Ok(());
    }
    let only = app.map(str::to_owned);
    let targets = db
        .transact(move |conn, _| {
            let mut out = Vec::new();
            for id in hosted_bound(conn, owner, only.as_deref())? {
                let bindings =
                    bindings_of(conn, &id)?.unwrap_or(json!({"on": false, "tables": {}}));
                out.push((id, bindings));
            }
            Ok(out)
        })
        .await?;
    let mut failed = false;
    for (id, bindings) in targets {
        if crate::cloud::owner_call(json!({"op": "bindings", "id": id, "bindings": bindings}))
            .await
            .is_err()
        {
            failed = true;
        }
    }
    if failed {
        return Err(Error::bad(
            "The change is saved, but some hosted apps did not get it yet. Try again in a moment.",
        ));
    }
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/map/store", post(switch))
        .route("/api/map/bindings", post(cap))
}
