//! App tables and server functions. A table is typed rows stored per app;
//! functions are JavaScript that runs in the QuickJS sandbox with a small
//! synchronous db API over this app's own tables, one transaction per call.
//! A table that declares `object` keeps no rows of its own: it reads and writes
//! the workspace's map store (see `store.rs`) with the mode the owner allows.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    store::{Place, Scope},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::mpsc,
    time::Duration,
};

pub const MAX_TABLES: usize = 8;
pub const MAX_COLUMNS: usize = 24;
pub const MAX_INDEXES: usize = 4;
pub const MAX_FUNCTIONS: usize = 8;
pub const MAX_NAME: usize = 32;
pub const MAX_CODE_BYTES: usize = 8_000;
pub const MAX_ROWS: i64 = 2_000;
pub const MAX_APP_BYTES: i64 = 3_000_000;
pub const MAX_ROW_BYTES: usize = 8_192;
pub const MAX_TEXT_CHARS: usize = 2_000;
pub const MAX_INPUT_BYTES: usize = 32_000;
pub const MAX_OUTPUT_BYTES: usize = 64_000;
pub const FUNCTION_RATE: i64 = 120;
pub const TABLE_RATE: i64 = 300;
const FUNCTION_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq)]
pub enum ColType {
    Text,
    Number,
    Yesno,
    Date,
    Ref(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub name: String,
    pub kind: ColType,
    pub required: bool,
    pub unique: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub name: String,
    pub columns: Vec<Column>,
    pub indexes: Vec<String>,
    /// The map object this table reads and writes instead of its own rows.
    pub object: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Schema {
    pub tables: Vec<Table>,
}

impl Schema {
    pub fn table(&self, name: &str) -> Option<&Table> {
        self.tables.iter().find(|t| t.name == name)
    }
}

/// A server-side call to a connected HTTP API, made through a named action.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpAction {
    pub endpoint: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Function {
    pub name: String,
    pub code: String,
    /// When set, the action calls the connected HTTP API endpoint on the server
    /// instead of running QuickJS code.
    pub http: Option<HttpAction>,
    pub owner_only: bool,
    /// Named-action keys (see `actions.rs`): all optional, so a plain function
    /// keeps today's rule.
    pub label: Option<String>,
    pub writes: Option<Vec<String>>,
    pub who: Option<Vec<String>>,
    pub confirm: Option<String>,
    pub reason: bool,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Functions {
    pub items: Vec<Function>,
}

impl Functions {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
    pub fn get(&self, name: &str) -> Option<&Function> {
        self.items.iter().find(|f| f.name == name)
    }
}

fn bad(message: impl Into<String>) -> Error {
    Error::bad_text(message.into())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME
        && name.as_bytes()[0].is_ascii_lowercase()
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub(crate) fn name_ok(name: &str) -> bool {
    valid_name(name)
}

fn allowed_keys<'a>(value: &'a Value, key: &str, allowed: &str) -> Outcome<&'a Map<String, Value>> {
    let Some(map) = value.as_object() else {
        return Err(bad(format!(
            "{key} must be an object with these keys: {allowed}."
        )));
    };
    for name in map.keys() {
        if !allowed.split(", ").any(|item| item == name) {
            return Err(bad(format!(
                "Unknown key \"{key}.{name}\". Allowed keys: {allowed}."
            )));
        }
    }
    Ok(map)
}

/// Validate and canonicalise the app's table declarations. Null or missing
/// means the app has no tables.
pub fn parse_tables(value: Option<&Value>) -> Outcome<Value> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(Value::Null);
    };
    let map = value.as_object().ok_or_else(|| {
        bad("tables must be an object of table names with columns and indexes.")
    })?;
    if map.is_empty() {
        return Ok(Value::Null);
    }
    if map.len() > MAX_TABLES {
        return Err(bad(format!(
            "tables allows at most {MAX_TABLES} tables."
        )));
    }
    // First pass: names and column shapes. Ref targets are checked after all
    // table names are known.
    let mut names: Vec<String> = map.keys().cloned().collect();
    names.sort();
    let mut parsed: Vec<ParsedTable> = Vec::new();
    for name in &names {
        if !valid_name(name) {
            return Err(bad(format!(
                "Table name \"{name}\" must be lowercase letters, digits or _ and at most {MAX_NAME} characters."
            )));
        }
        let body = allowed_keys(&map[name], &format!("tables.{name}"), "columns, indexes, object, access")?;
        let object = match body.get("object") {
            None | Some(Value::Null) => None,
            Some(Value::String(object)) if valid_name(object) => Some(object.clone()),
            Some(_) => {
                return Err(bad(format!(
                    "tables.{name}.object must be a map object name: lowercase letters, digits or _ and at most {MAX_NAME} characters."
                )));
            }
        };
        let read_only = match body.get("access") {
            None | Some(Value::Null) => false,
            Some(Value::String(a)) if object.is_some() && a == "read" => true,
            Some(Value::String(a)) if object.is_some() && a == "write" => false,
            Some(_) if object.is_none() => {
                return Err(bad(format!("tables.{name}.access is only allowed with object.")));
            }
            Some(_) => return Err(bad(format!("tables.{name}.access must be read or write."))),
        };
        let Some(columns_value) = body.get("columns") else {
            return Err(bad(format!("tables.{name}.columns is required.")));
        };
        let Some(columns_map) = columns_value.as_object() else {
            return Err(bad(format!(
                "tables.{name}.columns must be an object of column names."
            )));
        };
        if columns_map.is_empty() || columns_map.len() > MAX_COLUMNS {
            return Err(bad(format!(
                "Table \"{name}\" must have 1 to {MAX_COLUMNS} columns."
            )));
        }
        let mut column_names: Vec<String> = columns_map.keys().cloned().collect();
        column_names.sort();
        let mut columns = Vec::new();
        let mut refs: Vec<(usize, String)> = Vec::new();
        for col in column_names {
            if col == "id" {
                return Err(bad(format!(
                    "Column \"id\" is reserved in table \"{name}\". Every row has an id."
                )));
            }
            if !valid_name(&col) {
                return Err(bad(format!(
                    "Column name \"{col}\" in table \"{name}\" must be lowercase letters, digits or _ and at most {MAX_NAME} characters."
                )));
            }
            let spec = allowed_keys(
                &columns_map[&col],
                &format!("tables.{name}.columns.{col}"),
                "type, required, unique, table",
            )?;
            let kind = match spec.get("type").and_then(Value::as_str) {
                Some("text") => ColType::Text,
                Some("number") => ColType::Number,
                Some("yesno") => ColType::Yesno,
                Some("date") => ColType::Date,
                Some("ref") => {
                    let Some(target) = spec.get("table").and_then(Value::as_str) else {
                        return Err(bad(format!(
                            "tables.{name}.columns.{col}.table is required for a ref column."
                        )));
                    };
                    refs.push((columns.len(), target.to_owned()));
                    ColType::Ref(target.to_owned())
                }
                _ => {
                    return Err(bad(format!(
                        "tables.{name}.columns.{col}.type must be one of: text, number, yesno, date, ref."
                    )));
                }
            };
            if !matches!(kind, ColType::Ref(_)) && spec.contains_key("table") {
                return Err(bad(format!(
                    "tables.{name}.columns.{col}.table is only allowed on a ref column."
                )));
            }
            let flag = |key: &str| -> Outcome<bool> {
                match spec.get(key) {
                    None => Ok(false),
                    Some(Value::Bool(b)) => Ok(*b),
                    Some(_) => Err(bad(format!(
                        "tables.{name}.columns.{col}.{key} must be true or false."
                    ))),
                }
            };
            let required = flag("required")?;
            let unique = flag("unique")?;
            columns.push(Column {
                name: col,
                kind,
                required,
                unique,
            });
        }
        let mut indexes = Vec::new();
        if let Some(value) = body.get("indexes") {
            let Some(list) = value.as_array() else {
                return Err(bad(format!(
                    "tables.{name}.indexes must be a list of column names."
                )));
            };
            if list.len() > MAX_INDEXES {
                return Err(bad(format!(
                    "Table \"{name}\" allows at most {MAX_INDEXES} indexes."
                )));
            }
            for item in list {
                let Some(col) = item.as_str() else {
                    return Err(bad(format!(
                        "tables.{name}.indexes must be a list of column names."
                    )));
                };
                if !columns.iter().any(|c| c.name == col) {
                    return Err(bad(format!(
                        "tables.{name}.indexes names \"{col}\", which is not a column of \"{name}\"."
                    )));
                }
                if !indexes.iter().any(|c| c == col) {
                    indexes.push(col.to_owned());
                }
            }
        }
        if object.is_some() && !refs.is_empty() {
            return Err(bad(format!(
                "Table \"{name}\" uses a map object, so it cannot have ref columns yet."
            )));
        }
        parsed.push((name.clone(), columns, indexes, refs, object, read_only));
    }
    // One table per map object in an app, as the runtime requires.
    for (i, (name, _, _, _, object, _)) in parsed.iter().enumerate() {
        let Some(object) = object else { continue };
        if let Some((first, ..)) = parsed[..i].iter().find(|p| p.4.as_ref() == Some(object)) {
            return Err(bad(format!(
                "Tables \"{first}\" and \"{name}\" both use the map object \"{object}\". Use one table for it."
            )));
        }
    }
    for (name, _, _, refs, _, _) in &parsed {
        for (_, target) in refs {
            if !names.iter().any(|n| n == target) {
                return Err(bad(format!(
                    "A ref column in table \"{name}\" points to \"{target}\", which is not a table in this app."
                )));
            }
        }
    }
    let mut out = Map::new();
    for (name, columns, indexes, _, object, read_only) in parsed {
        let mut cols = Map::new();
        for col in columns {
            let mut spec = Map::new();
            let kind = match &col.kind {
                ColType::Text => "text",
                ColType::Number => "number",
                ColType::Yesno => "yesno",
                ColType::Date => "date",
                ColType::Ref(target) => {
                    spec.insert("table".into(), json!(target));
                    "ref"
                }
            };
            spec.insert("type".into(), json!(kind));
            if col.required {
                spec.insert("required".into(), json!(true));
            }
            if col.unique {
                spec.insert("unique".into(), json!(true));
            }
            cols.insert(col.name, Value::Object(spec));
        }
        let mut table = Map::new();
        table.insert("columns".into(), Value::Object(cols));
        if !indexes.is_empty() {
            table.insert("indexes".into(), json!(indexes));
        }
        if let Some(object) = object {
            table.insert("object".into(), json!(object));
            if read_only {
                table.insert("access".into(), json!("read"));
            }
        }
        out.insert(name, Value::Object(table));
    }
    Ok(Value::Object(out))
}

pub fn schema_from(value: &Value) -> Outcome<Schema> {
    let canonical = parse_tables(Some(value))?;
    let mut schema = Schema::default();
    let Some(map) = canonical.as_object() else {
        return Ok(schema);
    };
    let mut names: Vec<String> = map.keys().cloned().collect();
    names.sort();
    for name in names {
        let body = &map[&name];
        let cols = body["columns"].as_object().cloned().unwrap_or_default();
        let mut col_names: Vec<String> = cols.keys().cloned().collect();
        col_names.sort();
        let mut columns = Vec::new();
        for col in col_names {
            let spec = &cols[&col];
            let kind = match spec["type"].as_str().unwrap_or_default() {
                "text" => ColType::Text,
                "number" => ColType::Number,
                "yesno" => ColType::Yesno,
                "date" => ColType::Date,
                _ => ColType::Ref(spec["table"].as_str().unwrap_or_default().to_owned()),
            };
            columns.push(Column {
                name: col,
                kind,
                required: spec["required"].as_bool().unwrap_or(false),
                unique: spec["unique"].as_bool().unwrap_or(false),
            });
        }
        let indexes = body["indexes"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let object = body["object"].as_str().map(str::to_owned);
        schema.tables.push(Table {
            name,
            columns,
            indexes,
            object,
        });
    }
    Ok(schema)
}

/// Validate and canonicalise the app's server functions. Null or missing means none.
pub fn parse_functions(value: Option<&Value>) -> Outcome<Value> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(Value::Null);
    };
    let map = value
        .as_object()
        .ok_or_else(|| bad("functions must be an object of function names."))?;
    if map.is_empty() {
        return Ok(Value::Null);
    }
    if map.len() > MAX_FUNCTIONS {
        return Err(bad(format!(
            "functions allows at most {MAX_FUNCTIONS} functions."
        )));
    }
    let mut names: Vec<String> = map.keys().cloned().collect();
    names.sort();
    let mut out = Map::new();
    for name in names {
        if !valid_name(&name) {
            return Err(bad(format!(
                "Function name \"{name}\" must be lowercase letters, digits or _ and at most {MAX_NAME} characters."
            )));
        }
        let body = allowed_keys(
            &map[&name],
            &format!("functions.{name}"),
            "code, http, ownerOnly, label, writes, who, confirm, reason",
        )?;
        let has_code = body.contains_key("code");
        let has_http = body.contains_key("http");
        if has_code && has_http {
            return Err(bad(format!("functions.{name} has both code and http; use one.")));
        }
        let mut spec = Map::new();
        if has_http {
            let http = body.get("http").and_then(Value::as_object).ok_or_else(|| {
                bad(format!("functions.{name}.http must be an object with endpoint."))
            })?;
            if http.keys().any(|k| k != "endpoint") {
                return Err(bad(format!("functions.{name}.http takes endpoint only.")));
            }
            let endpoint = http.get("endpoint").and_then(Value::as_str).unwrap_or("");
            if endpoint.is_empty()
                || endpoint.len() > 24
                || !endpoint.as_bytes()[0].is_ascii_lowercase()
                || !endpoint.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            {
                return Err(bad(format!(
                    "functions.{name}.http.endpoint must be lowercase letters, digits or _."
                )));
            }
            if body.get("label").and_then(Value::as_str).map(str::trim).unwrap_or("").is_empty() {
                return Err(bad(format!("functions.{name}.label is required for an HTTP action.")));
            }
            spec.insert("http".into(), json!({"endpoint": endpoint}));
        } else {
            let Some(code) = body.get("code").and_then(Value::as_str) else {
                return Err(bad(format!("functions.{name}.code is required.")));
            };
            if code.trim().is_empty() {
                return Err(bad(format!("functions.{name}.code cannot be empty.")));
            }
            if code.len() > MAX_CODE_BYTES {
                return Err(bad(format!(
                    "functions.{name}.code is over {} KB.",
                    MAX_CODE_BYTES / 1000
                )));
            }
            spec.insert("code".into(), json!(code));
        }
        match body.get("ownerOnly") {
            None => {}
            Some(Value::Bool(true)) => {
                spec.insert("ownerOnly".into(), json!(true));
            }
            Some(Value::Bool(false)) => {}
            Some(_) => {
                return Err(bad(format!(
                    "functions.{name}.ownerOnly must be true or false."
                )));
            }
        }
        crate::actions::parse_action_keys(&name, body, &mut spec)?;
        out.insert(name, Value::Object(spec));
    }
    Ok(Value::Object(out))
}

pub fn functions_from(value: &Value) -> Outcome<Functions> {
    let canonical = parse_functions(Some(value))?;
    let mut functions = Functions::default();
    let Some(map) = canonical.as_object() else {
        return Ok(functions);
    };
    let mut names: Vec<String> = map.keys().cloned().collect();
    names.sort();
    for name in names {
        let spec = &map[&name];
        let texts = |key: &str| -> Option<Vec<String>> {
            spec.get(key)?
                .as_array()
                .map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        };
        functions.items.push(Function {
            code: spec["code"].as_str().unwrap_or_default().to_owned(),
            http: spec.get("http").and_then(|h| h.get("endpoint")).and_then(Value::as_str).map(|endpoint| HttpAction { endpoint: endpoint.to_owned() }),
            owner_only: spec["ownerOnly"].as_bool().unwrap_or(false),
            label: spec.get("label").and_then(Value::as_str).map(str::to_owned),
            writes: texts("writes"),
            who: texts("who"),
            confirm: spec.get("confirm").and_then(Value::as_str).map(str::to_owned),
            reason: spec["reason"].as_bool().unwrap_or(false),
            name,
        });
    }
    Ok(functions)
}

pub fn init(conn: &Connection) -> Outcome<()> {
    crate::actions::init(conn)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_table_meta(
            app TEXT PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS app_rows(
            app TEXT NOT NULL, tbl TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL,
            data TEXT NOT NULL, updated INTEGER NOT NULL,
            PRIMARY KEY(app, tbl, id));
        CREATE INDEX IF NOT EXISTS app_rows_order ON app_rows(app, tbl, seq);",
    )?;
    Ok(())
}

fn meta(conn: &Connection, app: &str) -> Outcome<(i64, i64)> {
    let row = conn
        .query_row(
            "SELECT seq,bytes FROM app_table_meta WHERE app=?1",
            [app],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .optional()?;
    Ok(row.unwrap_or((0, 0)))
}

fn check_table<'a>(schema: &'a Schema, name: &str) -> Outcome<&'a Table> {
    schema
        .table(name)
        .ok_or_else(|| bad(format!("Unknown table \"{name}\".")))
}

/// The row a page sees: id plus the columns this schema version declares.
/// Hidden columns from an older version stay in storage and are never shown.
fn present(table: &Table, id: &str, stored: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    for col in &table.columns {
        out.insert(col.name.clone(), stored.get(&col.name).cloned().unwrap_or(Value::Null));
    }
    Value::Object(out)
}

/// One stored row: its id, insert order and column values.
type StoredRow = (String, i64, Map<String, Value>);

/// A table during schema parsing: name, columns, indexes and ref targets.
type ParsedTable = (String, Vec<Column>, Vec<String>, Vec<(usize, String)>, Option<String>, bool);

fn rows_of(conn: &Connection, place: &Place) -> Outcome<Vec<StoredRow>> {
    let mut stmt = conn.prepare(
        "SELECT id,seq,data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq ASC",
    )?;
    let rows = stmt
        .query_map(params![place.key, place.tbl], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(rows.len());
    for (id, seq, data) in rows {
        let map = serde_json::from_str::<Value>(&data)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        out.push((id, seq, map));
    }
    Ok(out)
}

fn stored_row(conn: &Connection, place: &Place, id: &str) -> Outcome<Option<Map<String, Value>>> {
    let data: Option<String> = conn
        .query_row(
            "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
            params![place.key, place.tbl, id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(data.and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|v| v.as_object().cloned()))
}

fn row_exists(conn: &Connection, place: &Place, id: &str) -> Outcome<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
            params![place.key, place.tbl, id],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

// --- Row scoping (docs/row-scoping.md): what this scope's viewer may touch. ---

/// The rows of a place that the viewer of `scope` may see.
fn visible_rows(conn: &Connection, scope: &Scope, table: &Table, place: &Place) -> Outcome<Vec<StoredRow>> {
    let filter = crate::rows::scope_filter(scope, table);
    let rows = rows_of(conn, place)?;
    if let Some(merged) = crate::identity::read_through(conn, place, &rows, &filter)? {
        return Ok(merged);
    }
    if !filter.restricted() {
        return Ok(rows);
    }
    Ok(rows.into_iter().filter(|r| filter.allows(&r.2)).collect())
}

/// One row the viewer may see. A row that is someone else's reads as missing.
fn visible_row(conn: &Connection, scope: &Scope, table: &Table, place: &Place, id: &str) -> Outcome<Option<Map<String, Value>>> {
    let filter = crate::rows::scope_filter(scope, table);
    if let Some(merged) = crate::identity::read_one(conn, place, id, &filter)? {
        return Ok(merged);
    }
    Ok(stored_row(conn, place, id)?.filter(|data| filter.allows(data)))
}

/// The answer for a row id that is missing or not the viewer's: the same text
/// either way, and 404 for a scoped viewer, so neither tells the other apart.
fn no_row(scope: &Scope, table: &Table, id: &str) -> Error {
    let text = format!("No row with id \"{id}\" in \"{}\".", table.name);
    if crate::rows::scope_filter(scope, table).restricted() {
        Error::missing_text(text)
    } else {
        bad(text)
    }
}

fn date_ok(text: &str) -> bool {
    chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok()
}

fn validate_value(col: &Column, value: &Value, table: &str) -> Outcome<()> {
    if value.is_null() {
        if col.required {
            return Err(bad(format!(
                "{table}.{} is required.",
                col.name
            )));
        }
        return Ok(());
    }
    let ok = match &col.kind {
        ColType::Text => value
            .as_str()
            .is_some_and(|s| s.chars().count() <= MAX_TEXT_CHARS && !s.contains('\0')),
        ColType::Number => value.as_f64().is_some_and(|n| n.is_finite()),
        ColType::Yesno => value.is_boolean(),
        ColType::Date => value.as_str().is_some_and(date_ok),
        ColType::Ref(_) => value.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 64),
    };
    if !ok {
        let kind = match &col.kind {
            ColType::Text => format!("text up to {MAX_TEXT_CHARS} characters"),
            ColType::Number => "a number".to_owned(),
            ColType::Yesno => "true or false".to_owned(),
            ColType::Date => "a date like 2026-12-18".to_owned(),
            ColType::Ref(_) => "a row id".to_owned(),
        };
        return Err(bad(format!(
            "{table}.{} must be {kind}.",
            col.name
        )));
    }
    Ok(())
}

/// Build the stored values for a new row. Missing optional columns become null.
fn clean_insert(table: &Table, values: &Value) -> Outcome<Map<String, Value>> {
    let Some(map) = values.as_object() else {
        return Err(bad(format!(
            "Insert into \"{}\" needs an object of column values.",
            table.name
        )));
    };
    for key in map.keys() {
        if !table.columns.iter().any(|c| &c.name == key) {
            return Err(bad(format!(
                "Unknown column \"{key}\" in table \"{}\".",
                table.name
            )));
        }
    }
    let mut out = Map::new();
    for col in &table.columns {
        let value = map.get(&col.name).cloned().unwrap_or(Value::Null);
        if value.is_null() && col.required {
            return Err(bad(format!("{}.{} is required.", table.name, col.name)));
        }
        validate_value(col, &value, &table.name)?;
        out.insert(col.name.clone(), value);
    }
    Ok(out)
}

/// Merge a partial update into the stored row. Hidden columns are kept.
fn clean_update(table: &Table, stored: &Map<String, Value>, patch: &Value) -> Outcome<Map<String, Value>> {
    let Some(map) = patch.as_object() else {
        return Err(bad(format!(
            "Update on \"{}\" needs an object of changed columns.",
            table.name
        )));
    };
    for key in map.keys() {
        if !table.columns.iter().any(|c| &c.name == key) {
            return Err(bad(format!(
                "Unknown column \"{key}\" in table \"{}\".",
                table.name
            )));
        }
    }
    let mut out = stored.clone();
    for col in &table.columns {
        let Some(value) = map.get(&col.name) else {
            continue;
        };
        validate_value(col, value, &table.name)?;
        out.insert(col.name.clone(), value.clone());
    }
    Ok(out)
}

fn unique_problem(
    conn: &Connection,
    scope: &Scope,
    place: &Place,
    table: &Table,
    row_id: Option<&str>,
    data: &Map<String, Value>,
) -> Outcome<()> {
    let shared = scope.unique_fields(place);
    // On a shared object an update checks only the fields it changes: records that
    // shared a value before the field became unique can still be edited.
    let before: Option<Map<String, Value>> = match row_id {
        Some(id) if place.shared() => conn
            .query_row(
                "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
                params![place.key, place.tbl, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|t| serde_json::from_str(&t).ok()),
        _ => None,
    };
    // A scoped viewer (a signed-in outside person) is checked only against
    // rows they can see: another person's rows are not theirs to collide with.
    let filter = crate::rows::scope_filter(scope, table);
    for col in table.columns.iter().filter(|c| c.unique || shared.contains(&c.name)) {
        let Some(value) = data.get(&col.name) else { continue };
        if value.is_null() {
            continue;
        }
        if before.as_ref().is_some_and(|b| b.get(&col.name) == Some(value)) {
            continue;
        }
        for (id, _, existing) in rows_of(conn, place)? {
            if row_id == Some(id.as_str()) {
                continue;
            }
            if filter.restricted() && !filter.allows(&existing) {
                continue;
            }
            if existing.get(&col.name) == Some(value) {
                return Err(bad(format!(
                    "{}.{} is already used. Choose another value.",
                    table.name, col.name
                )));
            }
        }
    }
    Ok(())
}

fn ref_problem(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    table: &Table,
    data: &Map<String, Value>,
) -> Outcome<()> {
    for col in &table.columns {
        let ColType::Ref(target) = &col.kind else { continue };
        let Some(value) = data.get(&col.name) else { continue };
        if value.is_null() {
            continue;
        }
        let id = value.as_str().unwrap_or_default();
        let place = match schema.table(target) {
            Some(target_table) => scope.place(target_table, false)?,
            None => Place { key: scope.app.clone(), tbl: target.clone() },
        };
        let seen = match schema.table(target) {
            Some(target_table) if crate::rows::scope_filter(scope, target_table).restricted() => {
                visible_row(conn, scope, target_table, &place, id)?.is_some()
            }
            _ => row_exists(conn, &place, id)?,
        };
        if !seen {
            return Err(bad(format!(
                "{}.{} points to a row that is not in \"{target}\".",
                table.name, col.name
            )));
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn store_row(
    conn: &Connection,
    scope: &Scope,
    place: &Place,
    schema: &Schema,
    table: &Table,
    id: &str,
    data: &Map<String, Value>,
    now: i64,
) -> Outcome<Value> {
    let text = serde_json::to_string(&Value::Object(data.clone()))?;
    if text.len() > MAX_ROW_BYTES {
        return Err(Error::limit(
            "A row can hold at most 8 KB. Split long text across rows or shorten it.",
            "table_limit",
        ));
    }
    unique_problem(conn, scope, place, table, Some(id), data)?;
    ref_problem(conn, scope, schema, table, data)?;
    let app = place.key.as_str();
    let old: Option<(i64, String)> = conn
        .query_row(
            "SELECT seq,data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
            params![app, place.tbl, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let delta = text.len() as i64 - old.as_ref().map_or(0, |(_, d)| d.len() as i64);
    let (_, bytes) = meta(conn, app)?;
    if bytes + delta > MAX_APP_BYTES {
        return Err(full(place, "This app has reached its 3 MB row limit.", "Shared objects have reached their 3 MB row limit."));
    }
    match old {
        Some((seq, _)) => {
            conn.execute(
                "UPDATE app_rows SET data=?1, updated=?2 WHERE app=?3 AND tbl=?4 AND id=?5",
                params![text, now, app, place.tbl, id],
            )?;
            conn.execute(
                "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,0,?2)
                 ON CONFLICT(app) DO UPDATE SET bytes=bytes+?3",
                params![app, delta, delta],
            )?;
            let _ = seq;
        }
        None => {
            let (seq, _) = meta(conn, app)?;
            let next = seq + 1;
            conn.execute(
                "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)",
                params![app, place.tbl, id, next, text, now],
            )?;
            conn.execute(
                "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,?2,?3)
                 ON CONFLICT(app) DO UPDATE SET seq=?2, bytes=bytes+?3",
                params![app, next, delta],
            )?;
        }
    }
    Ok(present(table, id, data))
}

/// A limit error that names the app or the shared store, whichever is full.
fn full(place: &Place, app: &'static str, store: &'static str) -> Error {
    Error::limit(if place.shared() { store } else { app }, "table_limit")
}

pub fn table_rows(conn: &Connection, scope: &Scope, schema: &Schema, table_name: &str) -> Outcome<Vec<Value>> {
    let table = check_table(schema, table_name)?;
    let place = scope.place(table, false)?;
    Ok(visible_rows(conn, scope, table, &place)?
        .into_iter()
        .map(|(id, _, data)| present(table, &id, &data))
        .collect())
}

pub fn db_get(conn: &Connection, scope: &Scope, schema: &Schema, table_name: &str, id: &str) -> Outcome<Value> {
    let table = check_table(schema, table_name)?;
    match visible_row(conn, scope, table, &scope.place(table, false)?, id)? {
        Some(data) => Ok(present(table, id, &data)),
        None => Ok(Value::Null),
    }
}

fn compare(a: &Value, b: &Value) -> std::cmp::Ordering {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&y.as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal),
        (Value::String(x), Value::String(y)) => x.cmp(y),
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        (Value::Null, Value::Null) => std::cmp::Ordering::Equal,
        (Value::Null, _) => std::cmp::Ordering::Less,
        (_, Value::Null) => std::cmp::Ordering::Greater,
        _ => std::cmp::Ordering::Equal,
    }
}

fn matches_filter(value: &Value, filter: &Value) -> Outcome<bool> {
    let Some(spec) = filter.as_object() else {
        return Ok(value == filter);
    };
    if spec.len() == 1
        && let Some((op, expected)) = spec.iter().next()
        && matches!(op.as_str(), "eq" | "ne" | "lt" | "lte" | "gt" | "gte")
    {
        return Ok(match op.as_str() {
            "eq" => value == expected,
            "ne" => value != expected,
            "lt" => compare(value, expected) == std::cmp::Ordering::Less,
            "lte" => compare(value, expected) != std::cmp::Ordering::Greater,
            "gt" => compare(value, expected) == std::cmp::Ordering::Greater,
            "gte" => compare(value, expected) != std::cmp::Ordering::Less,
            _ => false,
        });
    }
    Ok(value == filter)
}

pub fn db_list(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    table_name: &str,
    options: &Value,
) -> Outcome<Vec<Value>> {
    let table = check_table(schema, table_name)?;
    let place = scope.place(table, false)?;
    let opts = match options {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err(bad("list options must be an object.")),
    };
    for key in opts.keys() {
        if !matches!(key.as_str(), "where" | "sort" | "limit" | "offset") {
            return Err(bad(format!(
                "Unknown list option \"{key}\". Use where, sort, limit or offset."
            )));
        }
    }
    let mut rows = visible_rows(conn, scope, table, &place)?;
    if let Some(where_value) = opts.get("where").filter(|v| !v.is_null()) {
        let Some(filters) = where_value.as_object() else {
            return Err(bad("list where must be an object of column values."));
        };
        for col in filters.keys() {
            if !table.columns.iter().any(|c| &c.name == col) {
                return Err(bad(format!(
                    "Unknown column \"{col}\" in table \"{}\".",
                    table.name
                )));
            }
        }
        let mut kept = Vec::new();
        for row in rows {
            let mut ok = true;
            for (col, filter) in filters {
                let value = row.2.get(col).cloned().unwrap_or(Value::Null);
                if !matches_filter(&value, filter)? {
                    ok = false;
                    break;
                }
            }
            if ok {
                kept.push(row);
            }
        }
        rows = kept;
    }
    if let Some(sort) = opts.get("sort").filter(|v| !v.is_null()) {
        let Some(sort) = sort.as_str() else {
            return Err(bad("list sort must be a column name, with - in front for descending."));
        };
        let (desc, col) = match sort.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, sort),
        };
        if !table.columns.iter().any(|c| c.name == col) {
            return Err(bad(format!(
                "Unknown column \"{col}\" in table \"{}\".",
                table.name
            )));
        }
        rows.sort_by(|a, b| {
            let ord = compare(
                a.2.get(col).unwrap_or(&Value::Null),
                b.2.get(col).unwrap_or(&Value::Null),
            );
            if desc { ord.reverse() } else { ord }
        });
    }
    let limit = match opts.get("limit") {
        None | Some(Value::Null) => 100usize,
        Some(v) => match v.as_i64() {
            Some(n) if (0..=500).contains(&n) => n as usize,
            _ => return Err(bad("list limit must be a whole number from 0 to 500.")),
        },
    };
    let offset = match opts.get("offset") {
        None | Some(Value::Null) => 0usize,
        Some(v) => match v.as_i64() {
            Some(n) if (0..=MAX_ROWS).contains(&n) => n as usize,
            _ => return Err(bad("list offset must be a whole number from 0 to 2000.")),
        },
    };
    Ok(rows
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(id, _, data)| present(table, &id, &data))
        .collect())
}

pub fn db_insert(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    table_name: &str,
    values: &Value,
    now: i64,
) -> Outcome<Value> {
    let table = check_table(schema, table_name)?;
    let place = scope.place(table, true)?;
    let app = place.key.as_str();
    let mut data = clean_insert(table, values)?;
    crate::rows::check_write(&scope.view, table)?;
    let filter = crate::rows::scope_filter(scope, table);
    filter.fill(&mut data)?;
    crate::rows::check_stamp(&scope.view, &filter, &data)?;
    let (seq, bytes) = meta(conn, app)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM app_rows WHERE app=?1",
        [app],
        |r| r.get(0),
    )?;
    if count >= MAX_ROWS {
        return Err(full(&place, "This app has reached its 2,000 row limit.", "Shared objects have reached their 2,000 row limit."));
    }
    let text = serde_json::to_string(&Value::Object(data.clone()))?;
    if text.len() > MAX_ROW_BYTES {
        return Err(Error::limit(
            "A row can hold at most 8 KB. Split long text across rows or shorten it.",
            "table_limit",
        ));
    }
    if bytes + text.len() as i64 > MAX_APP_BYTES {
        return Err(full(&place, "This app has reached its 3 MB row limit.", "Shared objects have reached their 3 MB row limit."));
    }
    unique_problem(conn, scope, &place, table, None, &data)?;
    ref_problem(conn, scope, schema, table, &data)?;
    let id = format!("r{}", seq + 1);
    conn.execute(
        "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES(?1,?2,?3,?4,?5,?6)",
        params![app, place.tbl, id, seq + 1, text, now],
    )?;
    conn.execute(
        "INSERT INTO app_table_meta(app,seq,bytes) VALUES(?1,?2,?3)
         ON CONFLICT(app) DO UPDATE SET seq=?2, bytes=bytes+?3",
        params![app, seq + 1, text.len() as i64],
    )?;
    Ok(present(table, &id, &data))
}

pub fn db_update(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    table_name: &str,
    id: &str,
    patch: &Value,
    now: i64,
) -> Outcome<Value> {
    let table = check_table(schema, table_name)?;
    let place = scope.place(table, true)?;
    crate::rows::check_write(&scope.view, table)?;
    let Some(existing) = visible_row(conn, scope, table, &place, id)? else {
        return Err(no_row(scope, table, id));
    };
    let data = clean_update(table, &existing, patch)?;
    if !crate::rows::scope_filter(scope, table).allows(&data) {
        return Err(Error::forbidden(crate::rows::NOT_YOURS_CHANGE));
    }
    // A matched record: the check above ran on the merged row; the write goes to
    // this store row's own values, so a split gives each source back unchanged.
    if crate::identity::matched(conn, &place, id)? {
        let own = stored_row(conn, &place, id)?.unwrap_or_default();
        store_row(conn, scope, &place, schema, table, id, &clean_update(table, &own, patch)?, now)?;
        let merged = visible_row(conn, scope, table, &place, id)?.unwrap_or_default();
        return Ok(present(table, id, &merged));
    }
    store_row(conn, scope, &place, schema, table, id, &data, now)
}

pub fn db_delete(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    table_name: &str,
    id: &str,
) -> Outcome<bool> {
    let table = check_table(schema, table_name)?;
    let place = scope.place(table, true)?;
    let app = place.key.as_str();
    crate::rows::check_write(&scope.view, table)?;
    let Some(data) = visible_row(conn, scope, table, &place, id)? else {
        return Err(no_row(scope, table, id));
    };
    if crate::identity::matched(conn, &place, id)? {
        return Err(bad(crate::identity::MATCHED_DELETE));
    }
    for other in &schema.tables {
        for col in &other.columns {
            if let ColType::Ref(target) = &col.kind
                && target == &table.name
            {
                for (_, _, row) in rows_of(conn, &scope.place(other, false)?)? {
                    if row.get(&col.name).and_then(Value::as_str) == Some(id) {
                        return Err(bad(format!(
                            "This row is still used by {}.{}.",
                            other.name, col.name
                        )));
                    }
                }
            }
        }
    }
    let text = serde_json::to_string(&Value::Object(data))?;
    conn.execute(
        "DELETE FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
        params![app, place.tbl, id],
    )?;
    conn.execute(
        "UPDATE app_table_meta SET bytes=bytes-?1 WHERE app=?2",
        params![text.len() as i64, app],
    )?;
    Ok(true)
}

/// One write an action asks for: refused unless the action declared the
/// table, and recorded for the audit log with the row before and after.
#[allow(clippy::too_many_arguments)]
fn action_write(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    function: &Function,
    changes: &mut Vec<crate::actions::Change>,
    op: &'static str,
    args: &[Value],
    now: i64,
) -> Outcome<Value> {
    let name = args.first().and_then(Value::as_str).ok_or_else(|| bad("Invalid database request."))?;
    let table = check_table(schema, name)?;
    crate::actions::check_write(function, name)?;
    let place = scope.place(table, true)?;
    let id_arg = || args.get(1).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| bad("Invalid database request."));
    let (id, before, after) = match op {
        "insert" => {
            let after = db_insert(conn, scope, schema, name, &args.get(1).cloned().unwrap_or(Value::Null), now)?;
            (after["id"].as_str().unwrap_or_default().to_owned(), Value::Null, after)
        }
        "update" => {
            let id = id_arg()?;
            let before = db_get(conn, scope, schema, name, &id)?;
            let after = db_update(conn, scope, schema, name, &id, &args.get(2).cloned().unwrap_or(Value::Null), now)?;
            (id, before, after)
        }
        _ => {
            let id = id_arg()?;
            let before = db_get(conn, scope, schema, name, &id)?;
            db_delete(conn, scope, schema, name, &id)?;
            (id, before, Value::Null)
        }
    };
    changes.push(crate::actions::Change::new(op, table, &place.key, &id, &before, &after));
    Ok(if op == "delete" { Value::Bool(true) } else { after })
}

#[allow(clippy::too_many_arguments)]
fn apply_op(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    function: &Function,
    changes: &mut Vec<crate::actions::Change>,
    op: &str,
    args: &Value,
    now: i64,
) -> Outcome<Value> {
    let args = args.as_array().cloned().unwrap_or_default();
    if let Some(write) = ["insert", "update", "delete"].into_iter().find(|w| *w == op) {
        return action_write(conn, scope, schema, function, changes, write, &args, now);
    }
    let text_arg = |index: usize| -> Outcome<String> {
        args.get(index)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| bad("Invalid database request."))
    };
    match op {
        "get" => db_get(conn, scope, schema, &text_arg(0)?, &text_arg(1)?),
        "list" => {
            let table = text_arg(0)?;
            let options = args.get(1).cloned().unwrap_or_else(|| json!({}));
            Ok(Value::Array(db_list(conn, scope, schema, &table, &options)?))
        }
        _ => Err(bad("Invalid database request.")),
    }
}

fn runtime_cli() -> std::path::PathBuf {
    std::env::var_os("UNTL_RUNTIME_CLI")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "runtime/fnrun.mjs".into())
}

/// Validate input before it reaches a function.
fn check_input(input: &Value) -> Outcome<()> {
    if !input.is_object() {
        return Err(bad("Function input must be a JSON object."));
    }
    if input.to_string().len() > MAX_INPUT_BYTES {
        return Err(bad("Keep function input under 32 KB."));
    }
    fn walk(value: &Value, depth: usize) -> Outcome<()> {
        if depth > 100 {
            return Err(bad("Function input is nested too deeply."));
        }
        if let Value::Number(n) = value
            && !n.as_f64().is_some_and(f64::is_finite)
        {
            return Err(bad("Numbers must be finite."));
        }
        match value {
            Value::Array(items) => {
                for item in items {
                    walk(item, depth + 1)?;
                }
            }
            Value::Object(map) => {
                for (key, item) in map {
                    if key.contains('\0') {
                        return Err(bad("Function input has an invalid key."));
                    }
                    walk(item, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    walk(input, 0)
}

fn spawn_node(request: &Value) -> Outcome<(std::process::Child, mpsc::Receiver<String>, std::process::ChildStdin)> {
    let cli = runtime_cli();
    if !cli.is_file() {
        return Err(bad(
            "Server functions need the QuickJS runtime. Install its dependencies with npm ci in runtime.",
        ));
    }
    let mut child = Command::new("node")
        .arg(&cli)
        .env_clear()
        .envs(["PATH", "HOME", "TMPDIR"].iter().filter_map(|k| Some((k, std::env::var_os(k)?))))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| bad("Could not start the QuickJS runtime for server functions."))?;
    let stdout = child.stdout.take().ok_or_else(|| bad("Could not start the QuickJS runtime."))?;
    let mut stdin = child.stdin.take().ok_or_else(|| bad("Could not start the QuickJS runtime."))?;
    let mut line = request.to_string();
    line.push('\n');
    if stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()).is_err() {
        let _ = child.kill();
        return Err(bad("The QuickJS runtime did not accept the function."));
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
    Ok((child, rx, stdin))
}

/// Check that every function in the app parses as JavaScript. Called at launch
/// and release so a broken function is caught before people open the app.
pub fn preflight(functions: &Functions) -> Outcome<()> {
    if functions.is_empty() {
        return Ok(());
    }
    // Hosted: the runtime Lambda owns QuickJS and checks every function on
    // deploy and release (runtime/index.js), so the studio does not run it.
    if std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some() {
        return Ok(());
    }
    let codes: Vec<&str> = functions.items.iter().filter(|f| f.http.is_none()).map(|f| f.code.as_str()).collect();
    if codes.is_empty() {
        return Ok(());
    }
    let (mut child, rx, _stdin) = spawn_node(&json!({"preflight": codes}))?;
    let reply = match rx.recv_timeout(FUNCTION_WAIT) {
        Ok(line) => line,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(bad("The QuickJS runtime did not respond."));
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    let parsed: Value = serde_json::from_str(&reply).map_err(|_| bad("The QuickJS runtime sent an unreadable reply."))?;
    if parsed["ok"] == json!(true) {
        return Ok(());
    }
    let message = parsed["error"].as_str().unwrap_or("A server function is not valid JavaScript.");
    Err(bad(format!("A server function is not valid JavaScript: {message}")))
}

pub(crate) fn rate(conn: &Connection, app: &str, bucket: &str, limit: i64, now: i64, message: &'static str) -> Outcome<()> {
    let window = now / 10_000;
    conn.execute(
        "DELETE FROM live_rates WHERE app=?1 AND bucket=?2 AND window<?3",
        params![app, bucket, window - 1],
    )?;
    let count: i64 = conn
        .query_row(
            "SELECT count FROM live_rates WHERE app=?1 AND bucket=?2 AND window=?3",
            params![app, bucket, window],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if count >= limit {
        return Err(Error::limit(message, "table_rate"));
    }
    conn.execute(
        "INSERT INTO live_rates(app,bucket,window,count) VALUES(?1,?2,?3,1)
         ON CONFLICT(app,bucket,window) DO UPDATE SET count=count+1",
        params![app, bucket, window],
    )?;
    Ok(())
}

/// Run one server function inside the caller's SQLite transaction. Every db
/// call it makes runs on this app's rows only; an error rolls back all writes.
/// Bound tables go to the workspace's map store; with `Scope::own` they are refused.
/// The old entry point, kept for its tests: `owner` is the Studio session,
/// anything else a link guest. Routes call `call_action` with the resolved caller.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub fn call_function(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    functions: &Functions,
    name: &str,
    input: &Value,
    owner: bool,
    now: i64,
) -> Outcome<Value> {
    let caller = crate::actions::Caller::legacy(owner);
    if functions.get(name).is_some() {
        rate_calls(conn, &scope.app, now)?;
    }
    call_action(conn, scope, schema, functions, name, input, &caller, &Default::default(), now).map(|run| run.0)
}

/// Run one action as `caller`: the role check, the reason and confirm checks,
/// then the function with a read-only `ctx`. Returns its value and the rows it changed.
#[allow(clippy::too_many_arguments)]
pub fn call_action(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    functions: &Functions,
    name: &str,
    input: &Value,
    caller: &crate::actions::Caller,
    extras: &crate::actions::Extras,
    now: i64,
) -> Outcome<(Value, Vec<crate::actions::Change>)> {
    let app = scope.app.as_str();
    let Some(function) = functions.get(name) else {
        return Err(bad(format!("This app has no server function \"{name}\".")));
    };
    if function.http.is_some() {
        return Err(bad(format!(
            "The action \"{name}\" calls an outside API and runs on the Untl server, not in the function sandbox."
        )));
    }
    crate::actions::check_caller(function, caller)?;
    let reason = crate::actions::check_extras(function, extras)?;
    check_input(input)?;
    let ctx = caller.ctx(app, name, reason.as_deref());
    let (mut child, rx, stdin) = spawn_node(&json!({"code": function.code, "input": input, "ctx": ctx}))?;
    let mut changes = Vec::new();
    // A write the action may not make keeps its 403 when it ends the call.
    let mut refused: Option<String> = None;
    let deadline = std::time::Instant::now() + FUNCTION_WAIT;
    let mut stdin = Some(stdin);
    // A scoped viewer asking for a row that is not theirs gets 404 when the
    // function lets that error end the call.
    let mut missing: Option<String> = None;
    let finish = |child: &mut std::process::Child, stdin: &mut Option<std::process::ChildStdin>| {
        stdin.take();
        let _ = child.kill();
        let _ = child.wait();
    };
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        let line = match rx.recv_timeout(left) {
            Ok(line) => line,
            Err(_) => {
                finish(&mut child, &mut stdin);
                return Err(bad("The server function ran too long."));
            }
        };
        let message: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => {
                finish(&mut child, &mut stdin);
                return Err(bad("The server function failed."));
            }
        };
        if message["done"] == json!(true) {
            finish(&mut child, &mut stdin);
            if message["ok"] == json!(true) {
                let value = message.get("value").cloned().unwrap_or(Value::Null);
                if value.to_string().len() > MAX_OUTPUT_BYTES {
                    return Err(bad("The server function returned too much data."));
                }
                return Ok((value, changes));
            }
            let text = message["error"].as_str().unwrap_or("The function failed.");
            let text: String = text.chars().take(300).collect();
            if missing.as_deref() == Some(text.as_str()) {
                return Err(Error::missing_text(text));
            }
            if refused.as_deref() == Some(text.as_str())
                || (crate::rows::refusal(&text) && scope.view.viewer != crate::rows::Viewer::Owner)
            {
                return Err(Error::forbidden_text(text));
            }
            return Err(bad(text));
        }
        let op = message["op"].as_str().unwrap_or_default().to_owned();
        let args = message.get("args").cloned().unwrap_or(Value::Null);
        let reply = match apply_op(conn, scope, schema, function, &mut changes, &op, &args, now) {
            Ok(value) => json!({"ok": true, "value": value}),
            Err(error) => {
                if error.is_missing() && missing.is_none() {
                    missing = Some(error.message().chars().take(300).collect());
                }
                if error.status() == axum::http::StatusCode::FORBIDDEN && refused.is_none() {
                    refused = Some(error.message().chars().take(300).collect());
                }
                json!({"ok": false, "error": error.message()})
            }
        };
        let mut out = reply.to_string();
        out.push('\n');
        let written = stdin
            .as_mut()
            .map(|s| s.write_all(out.as_bytes()).and_then(|_| s.flush()).is_ok())
            .unwrap_or(false);
        if !written {
            finish(&mut child, &mut stdin);
            return Err(bad("The server function stopped early."));
        }
    }
}

struct AppData {
    id: String,
    owner: i64,
    schema: Schema,
    functions: Functions,
}

fn load_app(snapshot: &str) -> Outcome<(Schema, Functions)> {
    let snapshot: Value = serde_json::from_str(snapshot).unwrap_or(Value::Null);
    let schema = schema_from(&snapshot["tables"]).map_err(|_| Error::internal())?;
    let functions = functions_from(&snapshot["functions"]).map_err(|_| Error::internal())?;
    Ok((schema, functions))
}

fn app_data(conn: &Connection, key: &str, now: i64) -> Outcome<AppData> {
    let row = conn
        .query_row(
            "SELECT id,snapshot,owner FROM custom_apps WHERE access=?1 AND closed IS NULL AND deadline>?2",
            params![key, now],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
        )
        .optional()?
        .ok_or_else(Error::gone)?;
    if crate::apps::sign_in_required(&row.1) {
        return Err(Error::gone());
    }
    let (schema, functions) = load_app(&row.1)?;
    Ok(AppData {
        id: row.0,
        owner: row.2,
        schema,
        functions,
    })
}

fn owned_app(conn: &Connection, id: &str, user: i64, now: i64) -> Outcome<Option<(String, String)>> {
    Ok(conn
        .query_row(
            "SELECT id,snapshot FROM custom_apps WHERE id=?1 AND owner=?2 AND closed IS NULL AND deadline>?3",
            params![id, user, now],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?)
}

fn hosted_app(conn: &Connection, id: &str, user: i64) -> Outcome<bool> {
    let row = conn
        .query_row(
            "SELECT a.owner, d.id FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id WHERE a.id=?1",
            [id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()?;
    let Some((app_owner, deployed)) = row else {
        return Err(Error::missing());
    };
    if app_owner != user {
        return Err(Error::missing());
    }
    Ok(deployed.is_some())
}

async fn guest_table(
    State(db): State<Database>,
    axum::Extension(workspace): axum::Extension<crate::api::WorkspaceScope>,
    h: HeaderMap,
    Path((token, table)): Path<(String, String)>,
) -> Outcome<Json<Value>> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let access = crate::apps::share_open(&db, &h, &token).await?;
    let bearer = access.guest_bearer(&db, &h, &workspace).await?;
    if let Some(reply) =
        crate::cloud::proxy_as(&db, &token, &format!("/tables/{table}"), None, bearer.as_deref())
            .await?
    {
        return Ok(Json(reply));
    }
    let member = access.viewer.clone();
    db.transact(move |conn, now| {
        let data = app_data(conn, &token, now)?;
        rate(conn, &data.id, "table", TABLE_RATE, now, "Too many table reads. Wait a few seconds and try again.")?;
        let viewer = match &member {
            Some(viewer) => crate::rows::Viewer::Person(viewer.email.clone()),
            None => crate::embed_token::session_viewer(conn, &data.id, &h, now, workspace.0.as_deref())?
                .unwrap_or(crate::rows::Viewer::Link),
        };
        let scope = crate::rows::scope_as(conn, &data.id, viewer)?;
        let rows = table_rows(conn, &scope, &data.schema, &table)?;
        Ok(Json(json!({"rows": rows})))
    })
    .await
}

async fn guest_fn(
    State(db): State<Database>,
    axum::Extension(workspace): axum::Extension<crate::api::WorkspaceScope>,
    h: HeaderMap,
    Path((token, name)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let (input, extras) = crate::actions::action_body(&body)?;
    let mut forward = json!({"input": input});
    if let Some(reason) = &extras.reason {
        forward["reason"] = json!(reason);
    }
    if extras.confirmed {
        forward["confirmed"] = json!(true);
    }
    let access = crate::apps::share_open(&db, &h, &token).await?;
    let bearer = access.guest_bearer(&db, &h, &workspace).await?;
    if let Some(reply) = crate::cloud::proxy_as(
        &db,
        &token,
        &format!("/fn/{name}"),
        Some(forward),
        bearer.as_deref(),
    )
    .await?
    {
        crate::usage::by_key(&db, &token, crate::usage::Kind::Action, &name).await;
        return Ok(Json(reply));
    }
    let member = access.viewer.clone();
    #[allow(clippy::large_enum_variant)]
    enum Ran {
        Done(Value),
        Http(HttpPlan, String),
        Refused(Error),
    }
    let ran = db
        .transact(move |conn, now| {
            let data = app_data(conn, &token, now)?;
            let viewer = match &member {
                Some(viewer) => Some(crate::rows::Viewer::Person(viewer.email.clone())),
                None => crate::embed_token::session_viewer(conn, &data.id, &h, now, workspace.0.as_deref())?,
            };
            let (caller, who) = match (&member, &viewer) {
                (Some(member), _) => (
                    crate::actions::Caller::member(member.role, &member.email),
                    member.email.clone(),
                ),
                (None, Some(crate::rows::Viewer::Embed { email, .. })) => {
                    (crate::actions::Caller::user(email), email.clone())
                }
                (None, Some(crate::rows::Viewer::Demo(email))) => {
                    (crate::actions::Caller::demo(email), format!("Demo: {email}"))
                }
                _ => (crate::actions::Caller::guest(), crate::usage::LINK_VISITOR.to_owned()),
            };
            let scope = crate::rows::scope_as(conn, &data.id, viewer.unwrap_or(crate::rows::Viewer::Link))?;
            if data.functions.get(&name).is_some_and(|f| f.http.is_some()) {
                return Ok(match prepare_http(conn, &scope, &data.functions, &name, &input, &caller, &extras, data.owner, now) {
                    Ok(plan) => Ran::Http(plan, who),
                    Err(e) => Ran::Refused(e),
                });
            }
            let result = audited_call(conn, &scope, &data.schema, &data.functions, &name, &input, &caller, &extras, now);
            if result.is_ok() {
                crate::usage::record(conn, &data.id, &who, crate::usage::Kind::Action, &name, now)?;
            }
            Ok(match result {
                Ok(v) => Ran::Done(v),
                Err(e) => Ran::Refused(e),
            })
        })
        .await?;
    match ran {
        Ran::Done(output) => Ok(Json(json!({"output": output}))),
        Ran::Refused(e) => Err(e),
        Ran::Http(plan, who) => {
            let result = perform_http(&plan).await;
            let app = plan.app.clone();
            let logged = result.clone();
            db.transact(move |conn, now| {
                finish_http(conn, &plan, &logged, now)?;
                if logged.is_ok() {
                    crate::usage::record(conn, &app, &who, crate::usage::Kind::Action, &plan.function.name, now)?;
                }
                Ok(())
            })
            .await?;
            result.map(|output| Json(json!({"output": output}))).map_err(Error::bad_text)
        }
    }
}

fn rate_calls(conn: &Connection, app: &str, now: i64) -> Outcome<()> {
    rate(conn, app, "fn", FUNCTION_RATE, now, "Too many function calls. Wait a few seconds and try again.")
}

/// Run an action in its own savepoint and append its audit entry either way:
/// a refused or failed call undoes its writes but keeps its log line.
#[allow(clippy::too_many_arguments)]
fn audited_call(
    conn: &Connection,
    scope: &Scope,
    schema: &Schema,
    functions: &Functions,
    name: &str,
    input: &Value,
    caller: &crate::actions::Caller,
    extras: &crate::actions::Extras,
    now: i64,
) -> Outcome<Value> {
    // Counted outside the savepoint: a refused call still uses up the rate,
    // so refusals cannot flood the audit log.
    if functions.get(name).is_some() {
        rate_calls(conn, &scope.app, now)?;
    }
    conn.execute_batch("SAVEPOINT untl_action")?;
    let result = call_action(conn, scope, schema, functions, name, input, caller, extras, now);
    if result.is_ok() {
        conn.execute_batch("RELEASE untl_action")?;
    } else {
        conn.execute_batch("ROLLBACK TO untl_action; RELEASE untl_action")?;
    }
    let Some(function) = functions.get(name) else {
        return result.map(|run| run.0);
    };
    let reason = extras.reason.as_deref().map(str::trim).filter(|r| !r.is_empty());
    let (changes, error) = match &result {
        Ok((_, changes)) => (changes.as_slice(), None),
        Err(error) => (&[][..], Some(error.message())),
    };
    let entry = crate::actions::Entry {
        app: scope.app.as_str(), action: name, function, caller, reason, changes, error,
    };
    crate::actions::append(conn, &entry, now)?;
    result.map(|run| run.0)
}

// ---------------------------------------------------------------- HTTP actions

/// Named HTTP actions run on this server. Published apps on the hosted guest
/// runtime (`UNTL_GUEST_ORIGIN`) cannot reach it for them yet, so they are off
/// there: the builder does not offer them and a deploy that has one is refused.
pub fn http_actions_available() -> bool {
    !crate::connectors::hosted_server()
}

/// The refusal for an app with a named HTTP action on a server that cannot run them.
pub const HTTP_ACTIONS_OFF: &str = "This app calls an outside API through a named action, and published apps on hosted Untl cannot do that yet. Remove the action, or run Untl on your own server.";

/// True when any of the app's functions (the `functions` object) is an HTTP action.
pub fn has_http_action(functions: &Value) -> bool {
    functions.as_object().is_some_and(|f| f.values().any(|spec| spec.get("http").is_some()))
}

/// What an HTTP action needs after its checks pass: the endpoint, the resolved
/// parameters and the decrypted connection (which stays on the server).
pub struct HttpPlan {
    app: String,
    function: Function,
    caller: crate::actions::Caller,
    reason: Option<String>,
    endpoint: String,
    method: String,
    args: Vec<Value>,
    cfg: crate::connectors::HttpConfig,
}

fn audit_http(
    conn: &Connection,
    app: &str,
    function: &Function,
    caller: &crate::actions::Caller,
    reason: Option<&str>,
    result: &Result<Value, String>,
    now: i64,
) -> Outcome<()> {
    let error = result.as_ref().err().map(|e| e.chars().take(300).collect::<String>());
    let entry = crate::actions::Entry {
        app,
        action: &function.name,
        function,
        caller,
        reason,
        changes: &[],
        error: error.as_deref(),
    };
    crate::actions::append(conn, &entry, now)?;
    Ok(())
}

/// Check an HTTP action (caller, reason, confirm, input, rate, connection)
/// inside the transaction. A refusal is audited here; the route returns the
/// transaction as Ok so that the audit entry is kept.
#[allow(clippy::too_many_arguments)]
pub fn prepare_http(
    conn: &Connection,
    scope: &Scope,
    functions: &Functions,
    name: &str,
    input: &Value,
    caller: &crate::actions::Caller,
    extras: &crate::actions::Extras,
    owner: i64,
    now: i64,
) -> Outcome<HttpPlan> {
    let app = scope.app.as_str();
    let Some(function) = functions.get(name) else {
        return Err(bad(format!("This app has no server function \"{name}\".")));
    };
    let Some(http) = function.http.clone() else {
        return Err(bad(format!("The action \"{name}\" does not call an outside API.")));
    };
    rate_calls(conn, app, now)?;
    let refused = |why: Error, conn: &Connection| -> Outcome<HttpPlan> {
        let _ = audit_http(conn, app, function, caller, extras.reason.as_deref(), &Err(why.message().to_owned()), now);
        Err(why)
    };
    if let Err(e) = crate::actions::check_caller(function, caller) {
        return refused(e, conn);
    }
    let reason = match crate::actions::check_extras(function, extras) {
        Ok(r) => r,
        Err(e) => return refused(e, conn),
    };
    if let Err(e) = check_input(input) {
        return refused(e, conn);
    }
    let conns = crate::connectors::Conns::load(conn, owner)?;
    let Some(cfg) = conns.http else {
        return refused(bad("Connect the HTTP API in Connections first."), conn);
    };
    let Some(endpoint) = cfg.endpoint(&http.endpoint).cloned() else {
        return refused(
            bad(format!("The HTTP API connection has no endpoint named \"{}\".", http.endpoint)),
            conn,
        );
    };
    // The owner's sealed secret signs every call. A call that changes something
    // outside (any method but GET) is never open to anonymous link visitors by
    // default: the app must name "guest" (or "anyone") in who for that.
    if endpoint.method != "GET" && caller.role == "guest" && function.who.is_none() {
        return refused(
            Error::forbidden("This action changes data in an outside API, so only signed-in people can run it."),
            conn,
        );
    }
    let mut args = Vec::new();
    for param in &endpoint.params {
        let value = input.get(param).cloned().unwrap_or(Value::Null);
        if value.is_object() || value.is_array() {
            return refused(bad("Endpoint parameters must be plain values."), conn);
        }
        args.push(value);
    }
    Ok(HttpPlan {
        app: app.to_owned(),
        function: function.clone(),
        caller: caller.clone(),
        reason,
        endpoint: endpoint.name.clone(),
        method: endpoint.method.clone(),
        args,
        cfg,
    })
}

/// Make the outside API call. No database lock is held while it runs.
pub async fn perform_http(plan: &HttpPlan) -> Result<Value, String> {
    if plan.method == "GET" {
        let text = crate::connectors::http_read(&plan.cfg, &plan.endpoint, &plan.args)
            .await
            .map_err(|e| e.message())?;
        Ok(serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({"text": text})))
    } else {
        let summary = crate::connectors::http_send(&plan.cfg, &plan.endpoint, &plan.args)
            .await
            .map_err(|e| e.message())?;
        Ok(json!({"ok": true, "result": summary}))
    }
}

/// Record the outcome of an HTTP action in the app's audit log.
pub fn finish_http(conn: &Connection, plan: &HttpPlan, result: &Result<Value, String>, now: i64) -> Outcome<()> {
    audit_http(conn, &plan.app, &plan.function, &plan.caller, plan.reason.as_deref(), result, now)
}

async fn owner_table(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, table)): Path<(String, String)>,
) -> Outcome<Json<Value>> {
    let user = db
        .transact({
            let h = h.clone();
            move |conn, _| owner(conn, &h)
        })
        .await?;
    let ident = id.clone();
    let hosted = db.transact(move |conn, _| hosted_app(conn, &ident, user)).await?;
    if hosted {
        let reply = crate::cloud::owner_call(json!({"op": "table", "id": id, "table": table})).await?;
        return Ok(Json(reply));
    }
    db.transact(move |conn, now| {
        let row = owned_app(conn, &id, user, now)?.ok_or_else(Error::gone)?;
        let (schema, _) = load_app(&row.1)?;
        rate(conn, &row.0, "table", TABLE_RATE, now, "Too many table reads. Wait a few seconds and try again.")?;
        let scope = crate::store::scope(conn, &row.0)?;
        let rows = table_rows(conn, &scope, &schema, &table)?;
        Ok(Json(json!({"rows": rows})))
    })
    .await
}

async fn owner_fn(
    State(db): State<Database>,
    h: HeaderMap,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let (input, extras) = crate::actions::action_body(&body)?;
    let (user, caller) = db
        .transact({
            let h = h.clone();
            move |conn, _| Ok((owner(conn, &h)?, crate::actions::Caller::studio(conn, &h)?))
        })
        .await?;
    let ident = id.clone();
    let hosted = db.transact(move |conn, _| hosted_app(conn, &ident, user)).await?;
    if hosted {
        let mut call = json!({
            "op": "fn", "id": id, "name": name, "input": input,
            "caller": {"role": caller.role, "email": caller.email},
        });
        if let Some(reason) = &extras.reason {
            call["reason"] = json!(reason);
        }
        if extras.confirmed {
            call["confirmed"] = json!(true);
        }
        let reply = crate::cloud::owner_call(call).await?;
        return Ok(Json(reply));
    }
    #[allow(clippy::large_enum_variant)]
    enum Ran {
        Done(Outcome<Value>),
        Http(HttpPlan),
        Refused(Error),
    }
    let ran = db
        .transact(move |conn, now| {
            let row = owned_app(conn, &id, user, now)?.ok_or_else(Error::gone)?;
            let (schema, functions) = load_app(&row.1)?;
            let scope = crate::store::scope(conn, &row.0)?;
            if functions.get(&name).is_some_and(|f| f.http.is_some()) {
                return Ok(match prepare_http(conn, &scope, &functions, &name, &input, &caller, &extras, user, now) {
                    Ok(plan) => Ran::Http(plan),
                    Err(e) => Ran::Refused(e),
                });
            }
            Ok(Ran::Done(audited_call(conn, &scope, &schema, &functions, &name, &input, &caller, &extras, now)))
        })
        .await?;
    match ran {
        Ran::Done(result) => result.map(|output| Json(json!({"output": output}))),
        Ran::Refused(e) => Err(e),
        Ran::Http(plan) => {
            let result = perform_http(&plan).await;
            let logged = result.clone();
            db.transact(move |conn, now| finish_http(conn, &plan, &logged, now)).await?;
            result.map(|output| Json(json!({"output": output}))).map_err(Error::bad_text)
        }
    }
}

/// Run one function of a running app from server code (the hosted demo seed),
/// audited like a Studio call by `caller`.
pub(crate) fn seed_call(conn: &Connection, app: &str, name: &str, input: &Value, caller: &crate::actions::Caller, now: i64) -> Outcome<Value> {
    let (schema, functions) = live_app(conn, app, now)?;
    let scope = crate::store::scope(conn, app)?;
    audited_call(conn, &scope, &schema, &functions, name, input, caller, &Default::default(), now)
}

fn live_app(conn: &Connection, id: &str, now: i64) -> Outcome<(Schema, Functions)> {
    let snapshot: String = conn
        .query_row(
            "SELECT snapshot FROM custom_apps WHERE id=?1 AND closed IS NULL AND deadline>?2",
            params![id, now],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(Error::gone)?;
    load_app(&snapshot)
}

/// The rows of one table that a signed-in person on the app's own domain may
/// see. The email comes from the site session, never from the request.
pub fn person_rows(conn: &Connection, app: &str, email: &str, table: &str, now: i64) -> Outcome<Value> {
    let (schema, _) = live_app(conn, app, now)?;
    rate(conn, app, "table", TABLE_RATE, now, "Too many table reads. Wait a few seconds and try again.")?;
    let scope = crate::rows::scope_as(conn, app, crate::rows::Viewer::Person(email.to_owned()))?;
    Ok(json!({"rows": table_rows(conn, &scope, &schema, table)?}))
}

/// Run a function for a signed-in person on the app's own domain: every db
/// call it makes sees and changes only that person's rows.
/// The caller is that person (`user` with their email), checked against the
/// action's `who`, and logged.
pub fn person_call(conn: &Connection, app: &str, email: &str, name: &str, body: &Value, now: i64) -> Outcome<Value> {
    let (input, extras) = crate::actions::action_body(body)?;
    let (schema, functions) = live_app(conn, app, now)?;
    let scope = crate::rows::scope_as(conn, app, crate::rows::Viewer::Person(email.to_owned()))?;
    let caller = crate::actions::Caller::user(email);
    let output = audited_call(conn, &scope, &schema, &functions, name, &input, &caller, &extras, now)?;
    Ok(json!({"output": output}))
}

/// When `name` is an HTTP action, check it for this signed-in person and
/// return the plan to run outside the transaction; None for a QuickJS action.
pub fn person_http(
    conn: &Connection,
    app: &str,
    email: &str,
    name: &str,
    body: &Value,
    now: i64,
) -> Outcome<Option<Result<HttpPlan, Error>>> {
    let (input, extras) = crate::actions::action_body(body)?;
    let (_, functions) = live_app(conn, app, now)?;
    if !functions.get(name).is_some_and(|f| f.http.is_some()) {
        return Ok(None);
    }
    let owner: i64 = conn
        .query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| r.get(0))
        .optional()?
        .ok_or_else(Error::gone)?;
    let scope = crate::rows::scope_as(conn, app, crate::rows::Viewer::Person(email.to_owned()))?;
    let caller = crate::actions::Caller::user(email);
    Ok(Some(match prepare_http(conn, &scope, &functions, name, &input, &caller, &extras, owner, now) {
        Ok(plan) => Ok(plan),
        Err(e) => Err(e),
    }))
}

/// Replace the rows a signed-in outside person brought from one source: the
/// old row ids are removed, then each new row is added under their row rule.
/// Only the app's own table (never a shared map object) can take these rows.
#[allow(clippy::too_many_arguments)]
pub fn replace_person_rows(
    conn: &Connection,
    app: &str,
    email: &str,
    table_name: &str,
    field: &str,
    old_ids: &[String],
    rows: &[Map<String, Value>],
    now: i64,
) -> Outcome<Vec<String>> {
    let (schema, _) = live_app(conn, app, now)?;
    let table = check_table(&schema, table_name)?;
    if table.object.is_some() {
        return Err(Error::bad(
            "Prospect data goes into a table that keeps its own rows, not a shared map object.",
        ));
    }
    if !table
        .columns
        .iter()
        .any(|c| c.name == field && c.kind == ColType::Text)
    {
        return Err(Error::bad_text(format!(
            "Table \"{table_name}\" has no text column \"{field}\" for the row rule."
        )));
    }
    let scope = crate::rows::scope_as(conn, app, crate::rows::Viewer::Person(email.to_owned()))?;
    let place = scope.place(table, true)?;
    let key = place.key.as_str();
    for id in old_ids {
        let old: Option<String> = conn
            .query_row(
                "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
                params![key, place.tbl, id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(text) = old {
            conn.execute(
                "DELETE FROM app_rows WHERE app=?1 AND tbl=?2 AND id=?3",
                params![key, place.tbl, id],
            )?;
            conn.execute(
                "UPDATE app_table_meta SET bytes=bytes-?1 WHERE app=?2",
                params![text.len() as i64, key],
            )?;
        }
    }
    let mut ids = Vec::with_capacity(rows.len());
    for values in rows {
        let saved = db_insert(
            conn,
            &scope,
            &schema,
            table_name,
            &Value::Object(values.clone()),
            now,
        )?;
        if let Some(id) = saved["id"].as_str()
            && !id.is_empty()
        {
            ids.push(id.to_owned());
        }
    }
    Ok(ids)
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/share/{token}/tables/{table}", get(guest_table))
        .route("/api/share/{token}/fn/{name}", post(guest_fn))
        .route("/api/apps/{id}/tables/{table}", get(owner_table))
        .route("/api/apps/{id}/fn/{name}", post(owner_fn))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS live_rates(
                app TEXT NOT NULL, bucket TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
                PRIMARY KEY(app,bucket,window));",
        )
        .unwrap();
        conn
    }

    fn schema(value: Value) -> Schema {
        schema_from(&parse_tables(Some(&value)).unwrap()).unwrap()
    }

    fn functions(value: Value) -> Functions {
        functions_from(&parse_functions(Some(&value)).unwrap()).unwrap()
    }

    fn stock_schema() -> Schema {
        schema(json!({
            "products": {
                "columns": {
                    "name": {"type": "text", "required": true},
                    "sku": {"type": "text", "unique": true},
                    "stock": {"type": "number", "required": true}
                },
                "indexes": ["sku"]
            },
            "orders": {
                "columns": {
                    "product": {"type": "ref", "table": "products", "required": true},
                    "qty": {"type": "number", "required": true}
                }
            }
        }))
    }

    fn order_functions() -> Functions {
        functions(json!({
            "place_order": {
                "code": "function (input, db) { const p = db.get('products', input.product); if (!p) throw new Error('Product not found'); if (p.stock < input.qty) throw new Error('Not enough stock'); db.update('products', p.id, {stock: p.stock - input.qty}); return db.insert('orders', {product: p.id, qty: input.qty}); }"
            }
        }))
    }

    #[test]
    fn schema_rules_refuse_bad_tables_columns_refs_and_indexes() {
        assert!(parse_tables(Some(&json!({"Bad": {"columns": {"a": {"type": "text"}}}}))).is_err());
        assert!(parse_tables(Some(&json!({"t": {"columns": {"id": {"type": "text"}}}}))).is_err());
        assert!(parse_tables(Some(&json!({"t": {"columns": {"a": {"type": "blob"}}}}))).is_err());
        assert!(parse_tables(Some(&json!({"t": {"columns": {"a": {"type": "ref", "table": "missing"}}}}))).is_err());
        assert!(parse_tables(Some(&json!({"t": {"columns": {"a": {"type": "text"}}, "indexes": ["nope"]}}))).is_err());
        let canonical = parse_tables(Some(&json!({
            "t": {"columns": {"b": {"type": "text", "required": true}, "a": {"type": "number", "unique": true}}}
        })))
        .unwrap();
        assert_eq!(canonical["t"]["columns"]["b"]["required"], json!(true));
        assert_eq!(parse_tables(Some(&canonical)).unwrap(), canonical);
    }

    #[test]
    fn a_function_refuses_and_rolls_back_every_write_in_the_call() {
        let conn = setup();
        let schema = stock_schema();
        let functions = order_functions();
        let now = 1_000;
        let widget = db_insert(
            &conn,
            &Scope::own("app-a"),
            &schema,
            "products",
            &json!({"name": "Widget", "sku": "W1", "stock": 5}),
            now,
        )
        .unwrap();
        let id = widget["id"].as_str().unwrap().to_owned();
        let order = call_function(
            &conn,
            &Scope::own("app-a"),
            &schema,
            &functions,
            "place_order",
            &json!({"product": id, "qty": 3}),
            false,
            now,
        )
        .unwrap();
        assert_eq!(order["qty"], 3);
        assert_eq!(db_get(&conn, &Scope::own("app-a"), &schema, "products", &id).unwrap()["stock"], 2);
        let err = call_function(
            &conn,
            &Scope::own("app-a"),
            &schema,
            &functions,
            "place_order",
            &json!({"product": id, "qty": 5}),
            false,
            now,
        )
        .unwrap_err();
        assert!(err.message().contains("Not enough stock"), "{}", err.message());
        assert_eq!(db_get(&conn, &Scope::own("app-a"), &schema, "products", &id).unwrap()["stock"], 2);
        assert_eq!(table_rows(&conn, &Scope::own("app-a"), &schema, "orders").unwrap().len(), 1);
        assert!(call_function(&conn, &Scope::own("app-a"), &schema, &functions, "missing", &json!({}), false, now).is_err());
        assert!(call_function(&conn, &Scope::own("app-a"), &schema, &functions, "place_order", &json!([1]), false, now).is_err());
    }

    #[test]
    fn owner_only_functions_refuse_guests_and_allow_the_owner() {
        let conn = setup();
        let schema = stock_schema();
        let functions = functions(json!({
            "restock": {
                "ownerOnly": true,
                "code": "function (input, db) { return db.update('products', input.id, {stock: input.stock}); }"
            }
        }));
        let widget = db_insert(
            &conn,
            &Scope::own("app-a"),
            &schema,
            "products",
            &json!({"name": "Widget", "stock": 1}),
            1_000,
        )
        .unwrap();
        let id = widget["id"].as_str().unwrap().to_owned();
        let refused = call_function(
            &conn,
            &Scope::own("app-a"),
            &schema,
            &functions,
            "restock",
            &json!({"id": id, "stock": 9}),
            false,
            1_000,
        )
        .unwrap_err();
        assert!(refused.message().contains("owner"), "{}", refused.message());
        assert_eq!(db_get(&conn, &Scope::own("app-a"), &schema, "products", &id).unwrap()["stock"], 1);
        let done = call_function(
            &conn,
            &Scope::own("app-a"),
            &schema,
            &functions,
            "restock",
            &json!({"id": id, "stock": 9}),
            true,
            1_000,
        )
        .unwrap();
        assert_eq!(done["stock"], 9);
    }

    #[tokio::test]
    async fn under_the_company_rule_a_person_cannot_join_a_company_or_stamp_its_rows() {
        let path = std::path::PathBuf::from("target").join(format!("company-{}", crate::model::token()));
        std::fs::create_dir_all(&path).unwrap();
        let db = crate::db::Database::open(path.join("state.sqlite3")).unwrap();
        let schema = schema(json!({
            "people": {"object": "contact", "columns": {"email": {"type": "text"}, "company": {"type": "text"}}},
            "deals": {"columns": {"name": {"type": "text"}, "account": {"type": "text"}}}
        }));
        db.transact(move |conn, now| {
            conn.execute("INSERT INTO owners(email,name,hash) VALUES('owner@example.test','Owner','x')", [])?;
            conn.execute(
                "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline) VALUES('app-c',1,'Deals','<p></p>','{}',?1,?2)",
                params![now, now + 86_400_000],
            )?;
            conn.execute("INSERT INTO map_store(owner,enabled,store_id,updated) VALUES(1,1,'s1',?1)", [now])?;
            conn.execute(
                "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(1,'contact','{}',?1,?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO map_bindings(app,tbl,owner,object,asked,cap,updated) VALUES('app-c','people',1,'contact','write','write',?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO row_rules(app,owner,rule,updated) VALUES('app-c',1,?1,?2)",
                params![json!({"kind": "match", "field": "account", "by": "company",
                    "contacts": {"object": "contact", "email": "email", "company": "company"}}).to_string(), now],
            )?;
            let person = crate::rows::Viewer::Person("eve@evil.test".into());
            let scope = crate::rows::scope_as(conn, "app-c", person.clone())?;
            // Adding herself as a contact of Acme would show her Acme's rows.
            let err = db_insert(conn, &scope, &schema, "people", &json!({"email": "eve@evil.test", "company": "Acme"}), now)
                .unwrap_err();
            assert_eq!(err.message(), crate::rows::CONTACTS_LOCKED);
            // With no company she sees no deals, and may not stamp one as Acme's.
            let err = db_insert(conn, &scope, &schema, "deals", &json!({"name": "x", "account": "Acme"}), now).unwrap_err();
            assert_eq!(err.message(), crate::rows::NOT_YOURS_ADD);
            assert!(db_insert(conn, &scope, &schema, "deals", &json!({"name": "x"}), now).is_ok());
            // The contact list stays as the workspace wrote it.
            let after = crate::rows::scope_as(conn, "app-c", person)?;
            assert!(after.view.companies.is_empty());
            // The workspace itself still adds contacts.
            let owner = crate::store::scope(conn, "app-c")?;
            assert!(db_insert(conn, &owner, &schema, "people", &json!({"email": "eve@evil.test", "company": "Acme"}), now).is_ok());
            Ok(())
        })
        .await
        .unwrap();
        std::fs::remove_dir_all(path).ok();
    }

    #[tokio::test]
    async fn a_contact_object_read_by_any_company_rule_is_locked_through_every_app() {
        let path = std::path::PathBuf::from("target").join(format!("company-lock-{}", crate::model::token()));
        std::fs::create_dir_all(&path).unwrap();
        let db = crate::db::Database::open(path.join("state.sqlite3")).unwrap();
        let people = schema(json!({
            "people": {"object": "contact", "columns": {"email": {"type": "text"}, "company": {"type": "text"}}}
        }));
        let deals = schema(json!({
            "people": {"object": "contact", "columns": {"email": {"type": "text"}, "company": {"type": "text"}}},
            "deals": {"columns": {"name": {"type": "text"}, "account": {"type": "text"}}}
        }));
        db.transact(move |conn, now| {
            conn.execute("INSERT INTO owners(email,name,hash) VALUES('owner@example.test','Owner','x')", [])?;
            for app in ["app-c", "app-b"] {
                conn.execute(
                    "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline) VALUES(?1,1,'App','<p></p>','{}',?2,?3)",
                    params![app, now, now + 86_400_000],
                )?;
                conn.execute(
                    "INSERT INTO map_bindings(app,tbl,owner,object,asked,cap,updated) VALUES(?1,'people',1,'contact','write','write',?2)",
                    params![app, now],
                )?;
            }
            conn.execute("INSERT INTO map_store(owner,enabled,store_id,updated) VALUES(1,1,'s1',?1)", [now])?;
            conn.execute(
                "INSERT INTO map_objects(owner,name,columns,created,updated) VALUES(1,'contact','{}',?1,?1)",
                [now],
            )?;
            // App C reads `contact` under the company rule; app B matches people by email.
            conn.execute(
                "INSERT INTO row_rules(app,owner,rule,updated) VALUES('app-c',1,?1,?2)",
                params![json!({"kind": "match", "field": "account", "by": "company",
                    "contacts": {"object": "contact", "email": "email", "company": "company"}}).to_string(), now],
            )?;
            conn.execute(
                "INSERT INTO row_rules(app,owner,rule,updated) VALUES('app-b',1,?1,?2)",
                params![json!({"kind": "match", "field": "email", "by": "email"}).to_string(), now],
            )?;
            let eve = crate::rows::Viewer::Person("eve@evil.test".into());
            // Through app B, Eve may not add herself as an Acme contact, nor a link guest.
            for viewer in [eve.clone(), crate::rows::Viewer::Link] {
                let scope = crate::rows::scope_as(conn, "app-b", viewer)?;
                let err = db_insert(conn, &scope, &people, "people", &json!({"email": "eve@evil.test", "company": "Acme"}), now)
                    .unwrap_err();
                assert_eq!(err.message(), crate::rows::CONTACTS_LOCKED);
            }
            // So app C still finds no company for her.
            let in_c = crate::rows::scope_as(conn, "app-c", eve.clone())?;
            assert!(in_c.view.companies.is_empty());
            assert_eq!(crate::rows::scope_filter(&in_c, deals.tables.iter().find(|t| t.name == "deals").unwrap()), crate::rows::Filter::Nothing);
            // The workspace itself still adds contacts through app B.
            let owner = crate::store::scope(conn, "app-b")?;
            let row = db_insert(conn, &owner, &people, "people", &json!({"email": "eve@evil.test", "company": "Acme"}), now)?;
            let id = row["id"].as_str().unwrap();
            let outside = crate::rows::scope_as(conn, "app-b", eve)?;
            assert_eq!(db_delete(conn, &outside, &people, "people", id).unwrap_err().message(), crate::rows::CONTACTS_LOCKED);
            assert!(db_delete(conn, &owner, &people, "people", id)?);
            assert!(db_insert(conn, &owner, &people, "people", &json!({"email": "ann@acme.test", "company": "Acme"}), now).is_ok());
            Ok(())
        })
        .await
        .unwrap();
        std::fs::remove_dir_all(path).ok();
    }

    #[test]
    fn row_caps_and_byte_caps_are_enforced_per_app() {
        let conn = setup();
        let schema = schema(json!({
            "notes": {"columns": {"text": {"type": "text"}}}
        }));
        let functions = functions(json!({
            "add": {"code": "function (input, db) { return db.insert('notes', {text: input.text}); }"}
        }));
        // Fill the app to its row cap directly, then a function insert is refused.
        for seq in 1..=MAX_ROWS {
            conn.execute(
                "INSERT INTO app_rows(app,tbl,id,seq,data,updated) VALUES('app-a','notes',?1,?2,'{\"text\":\"x\"}',1)",
                params![format!("r{seq}"), seq],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO app_table_meta(app,seq,bytes) VALUES('app-a',?1,?2)",
            params![MAX_ROWS, MAX_ROWS * 12],
        )
        .unwrap();
        let err = call_function(&conn, &Scope::own("app-a"), &schema, &functions, "add", &json!({"text": "y"}), false, 1_000)
            .unwrap_err();
        assert!(err.message().contains("2,000 row limit"), "{}", err.message());
        // Another app is unaffected.
        assert!(db_insert(&conn, &Scope::own("app-b"), &schema, "notes", &json!({"text": "y"}), 1_000).is_ok());
        // Byte cap: a small app near 3 MB refuses one more row.
        conn.execute(
            "UPDATE app_table_meta SET bytes=?1 WHERE app='app-b'",
            [MAX_APP_BYTES - 1],
        )
        .unwrap();
        let err = db_insert(&conn, &Scope::own("app-b"), &schema, "notes", &json!({"text": "more"}), 1_000).unwrap_err();
        assert!(err.message().contains("3 MB row limit"), "{}", err.message());
    }

    #[test]
    fn apps_are_isolated_and_unique_ref_rules_hold() {
        let conn = setup();
        let schema = stock_schema();
        let functions = functions(json!({
            "list_products": {"code": "function (input, db) { return db.list('products', {sort: 'name'}); }"}
        }));
        let a = db_insert(
            &conn,
            &Scope::own("app-a"),
            &schema,
            "products",
            &json!({"name": "Alpha", "sku": "A1", "stock": 1}),
            1_000,
        )
        .unwrap();
        db_insert(
            &conn,
            &Scope::own("app-b"),
            &schema,
            "products",
            &json!({"name": "Beta", "sku": "B1", "stock": 2}),
            1_000,
        )
        .unwrap();
        let listed = call_function(&conn, &Scope::own("app-a"), &schema, &functions, "list_products", &json!({}), false, 1_000)
            .unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["name"], "Alpha");
        // Unique column, ref to a row in another app, and delete while referenced are refused.
        assert!(db_insert(&conn, &Scope::own("app-a"), &schema, "products", &json!({"name": "Dup", "sku": "A1", "stock": 1}), 1_000).is_err());
        assert!(db_insert(&conn, &Scope::own("app-a"), &schema, "orders", &json!({"product": "r999", "qty": 1}), 1_000).is_err());
        let id = a["id"].as_str().unwrap();
        let order = db_insert(&conn, &Scope::own("app-a"), &schema, "orders", &json!({"product": id, "qty": 1}), 1_000).unwrap();
        assert_eq!(order["product"], id);
        let err = db_delete(&conn, &Scope::own("app-a"), &schema, "products", id).unwrap_err();
        assert!(err.message().contains("still used"), "{}", err.message());
    }

    #[test]
    fn schema_changes_keep_rows_and_hide_dropped_columns() {
        let conn = setup();
        let first = schema(json!({
            "items": {"columns": {
                "name": {"type": "text", "required": true},
                "note": {"type": "text"},
                "stock": {"type": "number"}
            }}
        }));
        let row = db_insert(&conn, &Scope::own("app-a"), &first, "items", &json!({"name": "Bolt", "note": "aisle 3", "stock": 4}), 1_000)
            .unwrap();
        let id = row["id"].as_str().unwrap().to_owned();
        // Drop note, add active and a required field; old rows stay and read as null.
        let second = schema(json!({
            "items": {"columns": {
                "name": {"type": "text", "required": true},
                "stock": {"type": "number"},
                "active": {"type": "yesno"}
            }}
        }));
        let rows = table_rows(&conn, &Scope::own("app-a"), &second, "items").unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].get("note").is_none());
        assert_eq!(rows[0]["active"], Value::Null);
        assert_eq!(rows[0]["stock"], 4);
        // An update under the new schema keeps the hidden note value.
        db_update(&conn, &Scope::own("app-a"), &second, "items", &id, &json!({"active": true}), 2_000).unwrap();
        // Bringing note back shows the old value, never lost.
        let third = schema(json!({
            "items": {"columns": {
                "name": {"type": "text", "required": true},
                "note": {"type": "text"},
                "stock": {"type": "number"},
                "active": {"type": "yesno"}
            }}
        }));
        let back = db_get(&conn, &Scope::own("app-a"), &third, "items", &id).unwrap();
        assert_eq!(back["note"], "aisle 3");
        assert_eq!(back["active"], true);
    }

    #[test]
    fn preflight_refuses_a_function_that_is_not_javascript() {
        let good = functions(json!({"ok": {"code": "function (input, db) { return 1; }"}}));
        assert!(preflight(&good).is_ok());
        let bad = functions(json!({"bad": {"code": "function (input, db) { return ; "}}));
        let err = preflight(&bad).unwrap_err();
        assert!(err.message().contains("not valid JavaScript"), "{}", err.message());
    }
}
