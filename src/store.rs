//! The map store: one shared home for the workspace's business objects. An app
//! table that declares `object` reads and writes the object's rows here instead of
//! keeping its own. Rows live in `app_rows` under the key `map:<owner>`, so closing
//! or deleting an app never touches them. Off by default for every workspace.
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
        CREATE INDEX IF NOT EXISTS map_bindings_by_owner ON map_bindings(owner, object);",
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
                "This app uses a shared map object, but the map store is off for this workspace.",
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

pub fn uses_objects(tables: &Value) -> bool {
    !declared(tables).is_empty()
}

/// Refuse shared map objects on hosted apps until the runtime stores them.
pub fn refuse_hosted(tables: &Value) -> Outcome<()> {
    if uses_objects(tables) {
        return Err(Error::bad(
            "Shared map objects work on self-hosted apps for now. Remove \"object\" from the table to launch this app on the hosted runtime.",
        ));
    }
    Ok(())
}

/// An app that uses a map object needs the workspace's store switched on.
pub fn ready(conn: &Connection, owner: i64, tables: &Value) -> Outcome<()> {
    if uses_objects(tables) && !enabled(conn, owner)? {
        return Err(Error::bad(
            "Turn on the shared map store on the Business map before launching an app that uses a map object.",
        ));
    }
    Ok(())
}

/// Record the bindings an app file declares, when the owner launches or releases
/// it. A new binding gets the declared access; an existing one keeps the owner's
/// cap, so a release never raises a mode the owner lowered. Tables that no longer
/// declare an object lose their binding. Object fields grow to the union.
pub fn sync(conn: &Connection, owner: i64, app: &str, tables: &Value, now: i64) -> Outcome<()> {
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
                conn.execute(
                    "INSERT INTO map_bindings(app,tbl,owner,object,asked,cap,updated) VALUES(?1,?2,?3,?4,?5,'write',?6)
                     ON CONFLICT(app,tbl) DO UPDATE SET object=?4, asked=?5, cap='write', updated=?6",
                    params![app, tbl, owner, object, mode.as_str(), now],
                )?;
            }
        }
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
    let stored: Option<String> = conn
        .query_row(
            "SELECT columns FROM map_objects WHERE owner=?1 AND name=?2",
            params![owner, object],
            |r| r.get(0),
        )
        .optional()?;
    let mut fields: Map<String, Value> = stored
        .as_deref()
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    for (name, spec) in columns {
        let kind = spec["type"].as_str().unwrap_or("text");
        match fields.get(name) {
            Some(old) if old["type"].as_str() != Some(kind) => {
                return Err(Error::bad_text(format!(
                    "The map object \"{object}\" already has \"{name}\" as {}. Use the same type in this app.",
                    old["type"].as_str().unwrap_or("another type")
                )));
            }
            Some(_) => {}
            None => {
                fields.insert(name.clone(), json!({"type": kind}));
            }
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
            "SELECT b.app, COALESCE(a.project, b.app), b.tbl, b.asked, b.cap, a.closed IS NULL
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
                    "open": r.get::<_, bool>(5)?,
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
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        set_enabled(conn, user, body.on, now)?;
        Ok(Json(json!({"on": enabled(conn, user)?})))
    })
    .await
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
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let mode = Mode::parse(&body.mode)
            .ok_or_else(|| Error::bad("Mode must be none, read or write."))?;
        let changed = conn.execute(
            "UPDATE map_bindings SET cap=?1, updated=?2 WHERE app=?3 AND tbl=?4 AND owner=?5",
            params![mode.as_str(), now, body.app, body.table, user],
        )?;
        if changed == 0 {
            return Err(Error::missing());
        }
        Ok(Json(
            json!({"app": body.app, "table": body.table, "cap": mode.as_str()}),
        ))
    })
    .await
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/map/store", post(switch))
        .route("/api/map/bindings", post(cap))
}
