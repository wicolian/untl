//! Business context: owner-scoped dataset snapshots and the edges between them.
//! Apps only ever see `project` output (selected sets and fields); the planner only sees `describe`.
use crate::api::{Error, Outcome};
use crate::model::{label, token};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const MAX_ROWS: usize = 500;
const MAX_FIELDS: usize = 40;
const MAX_SELECTED: usize = 8;
const MAX_DATASETS: i64 = 200;
const MAX_EDGES: i64 = 400;
const MAX_TEXT: usize = 10_000;
const MAX_DESCRIPTION: usize = 2_000;
const MAX_ORIGIN: usize = 512;
const PROVIDERS: [&str; 29] = [
    "genie", "sheets", "snowflake", "csv", "json", "result", "fireflies", "slack",
    "hubspot", "salesforce", "zendesk", "intercom", "stripe", "linear", "notion", "airtable",
    "mysql", "bigquery", "posthog", "gong", "openapi", "mcp", "sqlserver", "snowflake_sql", "databricks_sql",
    "clickhouse", "redshift", "motherduck", "trino",
];
/// Providers whose lists the owner can refresh from a stored, encrypted credential.
pub const LIVE_PROVIDERS: [&str; 21] = [
    "fireflies", "slack", "hubspot", "salesforce", "zendesk", "intercom", "stripe", "linear",
    "notion", "airtable", "mysql", "bigquery", "posthog", "gong", "sqlserver", "snowflake_sql",
    "databricks_sql", "clickhouse", "redshift", "motherduck", "trino",
];
// Names that would shadow or poison Object.prototype / thenables once used as JS keys in the app.
const RESERVED: [&str; 13] = [
    "prototype",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "then",
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub id: String,
    pub fields: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewDataset {
    name: String,
    provider: String,
    #[serde(default)]
    description: String,
    fields: Vec<String>,
    rows: Vec<Map<String, Value>>,
    #[serde(default)]
    key: String,
    #[serde(default)]
    origin: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NewEdge {
    from_id: String,
    from_field: String,
    to_id: String,
    to_field: String,
    #[serde(default)]
    label: String,
}

pub fn init(db: &Connection) -> Outcome<()> {
    db.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS datasets(
            owner INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL,
            body TEXT NOT NULL, PRIMARY KEY(owner,id), UNIQUE(owner,name));
        CREATE TABLE IF NOT EXISTS edges(
            owner INTEGER NOT NULL, id TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
            body TEXT NOT NULL, PRIMARY KEY(owner,id));
        CREATE INDEX IF NOT EXISTS edges_from ON edges(owner,from_id);
        CREATE INDEX IF NOT EXISTS edges_to ON edges(owner,to_id);
    ",
    )?;
    crate::products::init(db)
}

pub fn read(db: &Connection, owner: i64) -> Outcome<Value> {
    Ok(json!({"datasets": datasets(db, owner)?, "edges": edges(db, owner)?}))
}

pub fn add(db: &Connection, owner: i64, body: Value, now: i64) -> Outcome<Value> {
    save_dataset(db, owner, body, now, None)
}

pub(crate) fn save_dataset(
    db: &Connection,
    owner: i64,
    body: Value,
    now: i64,
    product: Option<&str>,
) -> Outcome<Value> {
    let input: NewDataset = serde_json::from_value(body).map_err(|_| {
        Error::bad("Send name, provider, fields and rows; rows must be flat records.")
    })?;
    let name = input.name.trim().to_string();
    safe_name(&name)?;
    if product.is_none() && !PROVIDERS.contains(&input.provider.as_str()) {
        return Err(Error::bad("Unknown data provider."));
    }
    let description = input.description.trim().to_string();
    text(
        &description,
        MAX_DESCRIPTION,
        true,
        "Keep the description under 2000 characters.",
    )?;
    let origin = input.origin.trim().to_string();
    text(
        &origin,
        MAX_ORIGIN,
        false,
        "Keep the origin short and on one line.",
    )?;

    let fields = field_list(input.fields)?;
    if input.rows.is_empty() && product.is_none() {
        return Err(Error::bad("Add at least one record."));
    }
    if input.rows.len() > MAX_ROWS {
        return Err(Error::bad("Keep a dataset to 500 records or fewer."));
    }
    let rows = clean_rows(&fields, input.rows, product.is_some())?;
    let key = input.key.trim().to_string();
    check_key(&fields, &rows, &key)?;

    let count: i64 = db.query_row(
        "SELECT count(*) FROM datasets WHERE owner=?1",
        [owner],
        |r| r.get(0),
    )?;
    let existing = product.is_some_and(|id| !id.is_empty())
        && db.query_row(
            "SELECT EXISTS(SELECT 1 FROM datasets WHERE owner=? AND id=?)",
            params![owner, product],
            |r| r.get::<_, bool>(0),
        )?;
    if count >= MAX_DATASETS && !existing {
        return Err(Error::bad("Remove a dataset before adding another."));
    }
    let taken = db
        .query_row(
            "SELECT 1 FROM datasets WHERE owner=?1 AND name=?2",
            params![owner, name],
            |_| Ok(()),
        )
        .optional()?;
    let reserved = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM products WHERE owner=? AND name=?)",
        params![owner, name],
        |r| r.get::<_, bool>(0),
    )?;
    if (taken.is_some() && !existing) || (reserved && product.is_none()) {
        return Err(Error::conflict("A dataset with this name already exists."));
    }
    let id = product.map(str::to_owned).unwrap_or_else(token);
    let dataset = json!({
        "id": id, "name": name, "provider": input.provider, "description": description,
        "fields": fields, "rows": rows, "key": key, "createdAt": now, "origin": origin,
    });
    db.execute(
        "INSERT INTO datasets(owner,id,name,created,body) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(owner,id) DO UPDATE SET created=excluded.created,body=excluded.body",
        params![owner, id, name, now, dataset.to_string()],
    )?;
    crate::recall::reindex(db, owner)?;
    Ok(dataset)
}

/// Records reduced to `fields`, each value flat and within limits.
fn clean_rows(fields: &[String], raw_rows: Vec<Map<String, Value>>, strict: bool) -> Outcome<Vec<Value>> {
    let mut rows = Vec::with_capacity(raw_rows.len());
    for raw in raw_rows {
        if strict && fields.iter().any(|f| !raw.contains_key(f)) {
            return Err(Error::bad(
                "Missing a configured product field. Check the view schema.",
            ));
        }
        let mut row = Map::new();
        for f in fields {
            let v = raw.get(f).cloned().unwrap_or(Value::Null);
            match &v {
                Value::Null | Value::Bool(_) | Value::Number(_) => {}
                Value::String(s) if s.chars().count() <= MAX_TEXT => {}
                Value::String(_) => {
                    return Err(Error::bad("A value is longer than 10000 characters."));
                }
                _ => {
                    return Err(Error::bad(
                        "Values must be text, numbers, true/false or empty.",
                    ));
                }
            }
            row.insert(f.clone(), v);
        }
        if row.values().all(blank) {
            return Err(Error::bad("Remove empty records before saving."));
        }
        rows.push(Value::Object(row));
    }

    Ok(rows)
}

fn check_key(fields: &[String], rows: &[Value], key: &str) -> Outcome<()> {
    if key.is_empty() {
        return Ok(());
    }
    if !fields.iter().any(|f| f == key) {
        return Err(Error::bad("The key must be one of the chosen fields."));
    }
    let mut seen = HashSet::new();
    for r in rows {
        let v = &r[key];
        if blank(v) || !seen.insert(join_value(v)) {
            return Err(Error::bad(
                "Key values must be present and unique in every record.",
            ));
        }
    }
    Ok(())
}

/// One of the owner's lists, by id.
pub(crate) fn owned(db: &Connection, owner: i64, id: &str) -> Outcome<Option<Value>> {
    dataset(db, owner, id)
}

/// Replace the records of a connected list with a fresh pull. The fields and
/// key the owner approved stay as they were: a field the pull lacks is empty,
/// a field the owner did not approve is never stored.
pub(crate) fn refresh_rows(
    db: &Connection,
    owner: i64,
    id: &str,
    pulled: Vec<Map<String, Value>>,
    now: i64,
) -> Outcome<Value> {
    let mut set = dataset(db, owner, id)?.ok_or_else(Error::missing)?;
    let fields: Vec<String> = set["fields"]
        .as_array()
        .map(|a| a.iter().filter_map(|f| f.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    if pulled.len() > MAX_ROWS {
        return Err(Error::bad("Keep a dataset to 500 records or fewer."));
    }
    let rows = clean_rows(&fields, pulled, false)?;
    if rows.is_empty() {
        return Err(Error::bad("The source returned no records this time. The list was kept as it was."));
    }
    check_key(&fields, &rows, str_of(&set, "key"))?;
    set["rows"] = Value::Array(rows);
    set["refreshedAt"] = json!(now);
    db.execute(
        "UPDATE datasets SET body=?3 WHERE owner=?1 AND id=?2",
        params![owner, id, set.to_string()],
    )?;
    crate::recall::reindex(db, owner)?;
    Ok(set)
}

pub fn link(db: &Connection, owner: i64, body: Value) -> Outcome<Value> {
    let input: NewEdge = serde_json::from_value(body)
        .map_err(|_| Error::bad("Send fromId, fromField, toId and toField."))?;
    let label = input.label.trim().to_string();
    text(
        &label,
        256,
        false,
        "Keep the relationship label short and on one line.",
    )?;
    let from = dataset(db, owner, &input.from_id)?.ok_or_else(Error::missing)?;
    let to = dataset(db, owner, &input.to_id)?.ok_or_else(Error::missing)?;
    if !has_field(&from, &input.from_field) {
        return Err(Error::bad("Pick a field from the first dataset."));
    }
    if !has_field(&to, &input.to_field) || to["key"].as_str() != Some(input.to_field.as_str()) {
        return Err(Error::bad("Link to the unique key of the second dataset."));
    }
    if edges(db, owner)?.iter().any(|e| {
        e["fromId"] == input.from_id.as_str()
            && e["fromField"] == input.from_field.as_str()
            && e["toId"] == input.to_id.as_str()
            && e["toField"] == input.to_field.as_str()
    }) {
        return Err(Error::conflict(
            "These datasets are already linked this way.",
        ));
    }
    let count: i64 = db.query_row("SELECT count(*) FROM edges WHERE owner=?1", [owner], |r| {
        r.get(0)
    })?;
    if count >= MAX_EDGES {
        return Err(Error::bad("Remove a relationship before adding another."));
    }
    let id = token();
    let edge = json!({
        "id": id, "fromId": input.from_id, "fromField": input.from_field,
        "toId": input.to_id, "toField": input.to_field, "label": label,
    });
    db.execute(
        "INSERT INTO edges(owner,id,from_id,to_id,body) VALUES(?1,?2,?3,?4,?5)",
        params![owner, id, input.from_id, input.to_id, edge.to_string()],
    )?;
    Ok(edge)
}

pub fn remove(db: &Connection, owner: i64, id: &str, is_edge: bool) -> Outcome<Value> {
    let gone = if is_edge {
        db.execute(
            "DELETE FROM edges WHERE owner=?1 AND id=?2",
            params![owner, id],
        )?
    } else {
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM products WHERE owner=? AND id=?)",
            params![owner, id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::conflict(
                "Disconnect this product view before removing its snapshot.",
            ));
        }
        let n = db.execute(
            "DELETE FROM datasets WHERE owner=?1 AND id=?2",
            params![owner, id],
        )?;
        if n > 0 {
            db.execute(
                "DELETE FROM edges WHERE owner=?1 AND (from_id=?2 OR to_id=?2)",
                params![owner, id],
            )?;
            crate::recall::reindex(db, owner)?;
        }
        n
    };
    if gone == 0 {
        return Err(Error::missing());
    }
    Ok(json!({}))
}

/// Snapshot for an app: only the owner's selected datasets, only the selected fields.
pub fn project(db: &Connection, owner: i64, selection: &[Selection]) -> Outcome<Value> {
    let picked = pick(db, owner, selection)?;
    let mut data = Map::new();
    for (set, fields) in &picked {
        let rows: Vec<Value> = set["rows"]
            .as_array()
            .map(|rows| {
                rows.iter()
                    .map(|r| {
                        Value::Object(fields.iter().map(|f| (f.clone(), r[f].clone())).collect())
                    })
                    .collect()
            })
            .unwrap_or_default();
        data.insert(str_of(set, "name").into(), Value::Array(rows));
    }
    Ok(json!({"data": data, "links": links(db, owner, &picked)?}))
}

/// Planner metadata: names, chosen fields, counts. No row values, no origin.
pub fn describe(db: &Connection, owner: i64, selection: &[Selection]) -> Outcome<Value> {
    let picked = pick(db, owner, selection)?;
    let sets: Vec<Value> = picked
        .iter()
        .map(|(set, fields)| {
            let mut d = json!({
                "name": str_of(set, "name"), "fields": fields,
                "description": str_of(set, "description"),
                "count": set["rows"].as_array().map_or(0, Vec::len),
            });
            let key = str_of(set, "key");
            if !key.is_empty() && fields.iter().any(|f| f == key) {
                d["key"] = key.into();
            }
            d
        })
        .collect();
    Ok(json!({"datasets": sets, "links": links(db, owner, &picked)?}))
}

fn pick(
    db: &Connection,
    owner: i64,
    selection: &[Selection],
) -> Outcome<Vec<(Value, Vec<String>)>> {
    if selection.len() > MAX_SELECTED {
        return Err(Error::bad("Choose 8 datasets or fewer."));
    }
    let mut ids = HashSet::new();
    let mut out = Vec::with_capacity(selection.len());
    for s in selection {
        if !ids.insert(s.id.as_str()) {
            return Err(Error::bad("Choose each dataset once."));
        }
        let set = dataset(db, owner, &s.id)?.ok_or_else(Error::missing)?;
        if s.fields.is_empty() {
            return Err(Error::bad("Choose at least one field from each dataset."));
        }
        let mut seen = HashSet::new();
        for f in &s.fields {
            if !has_field(&set, f) || !seen.insert(f.as_str()) {
                return Err(Error::bad("Choose fields from the dataset, each once."));
            }
        }
        out.push((set, s.fields.clone()));
    }
    Ok(out)
}

fn links(db: &Connection, owner: i64, picked: &[(Value, Vec<String>)]) -> Outcome<Vec<Value>> {
    let find = |id: &str| picked.iter().find(|(s, _)| s["id"] == id);
    let mut out = Vec::new();
    for e in edges(db, owner)? {
        let (Some((from, ff)), Some((to, tf))) =
            (find(str_of(&e, "fromId")), find(str_of(&e, "toId")))
        else {
            continue;
        };
        let (from_field, to_field) = (str_of(&e, "fromField"), str_of(&e, "toField"));
        if !ff.iter().any(|f| f == from_field) || !tf.iter().any(|f| f == to_field) {
            continue;
        }
        out.push(json!({
            "from": str_of(from, "name"), "fromField": from_field,
            "to": str_of(to, "name"), "toField": to_field, "label": str_of(&e, "label"),
        }));
    }
    Ok(out)
}

fn datasets(db: &Connection, owner: i64) -> Outcome<Vec<Value>> {
    let mut stmt =
        db.prepare("SELECT body FROM datasets WHERE owner=?1 ORDER BY created, rowid")?;
    let bodies = stmt.query_map([owner], |r| r.get::<_, String>(0))?;
    bodies.map(|b| Ok(serde_json::from_str(&b?)?)).collect()
}

fn edges(db: &Connection, owner: i64) -> Outcome<Vec<Value>> {
    let mut stmt = db.prepare("SELECT body FROM edges WHERE owner=?1 ORDER BY rowid")?;
    let bodies = stmt.query_map([owner], |r| r.get::<_, String>(0))?;
    bodies.map(|b| Ok(serde_json::from_str(&b?)?)).collect()
}

fn dataset(db: &Connection, owner: i64, id: &str) -> Outcome<Option<Value>> {
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM datasets WHERE owner=?1 AND id=?2",
            params![owner, id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match body {
        Some(b) => Some(serde_json::from_str(&b)?),
        None => None,
    })
}

pub(crate) fn field_list(raw: Vec<String>) -> Outcome<Vec<String>> {
    if raw.is_empty() || raw.len() > MAX_FIELDS {
        return Err(Error::bad("Choose between 1 and 40 fields."));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(raw.len());
    for f in raw {
        let f = f.trim().to_string();
        safe_name(&f)?;
        if !seen.insert(f.clone()) {
            return Err(Error::bad("Field names must be unique."));
        }
        out.push(f);
    }
    Ok(out)
}

pub(crate) fn safe_name(s: &str) -> Outcome<()> {
    label(s)?;
    if s.starts_with("__") || RESERVED.contains(&s) {
        return Err(Error::bad("Rename this: the name is reserved in app code."));
    }
    Ok(())
}

pub(crate) fn text(s: &str, max: usize, multiline: bool, message: &'static str) -> Outcome<()> {
    let bad_char = |c: char| c.is_control() && !(multiline && (c == '\n' || c == '\t'));
    if s.chars().count() > max || s.chars().any(bad_char) {
        return Err(Error::bad(message));
    }
    Ok(())
}

fn has_field(set: &Value, f: &str) -> bool {
    set["fields"]
        .as_array()
        .is_some_and(|a| a.iter().any(|x| x == f))
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

fn blank(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.trim().is_empty(),
        _ => false,
    }
}

fn join_value(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        c
    }
    fn sel(id: &Value, fields: &[&str]) -> Selection {
        Selection {
            id: id["id"].as_str().unwrap().into(),
            fields: fields.iter().map(|f| f.to_string()).collect(),
        }
    }
    fn seed(c: &Connection, owner: i64) -> (Value, Value) {
        let teams = add(
            c,
            owner,
            json!({
                "name": "teams", "provider": "csv", "fields": ["teamId", "budget"], "key": "teamId",
                "rows": [{"teamId": "t1", "budget": 10}, {"teamId": "t2", "budget": 20}],
            }),
            1,
        )
        .unwrap();
        let people = add(c, owner, json!({
            "name": "people", "provider": "json", "fields": ["name", "teamId", "salary"], "origin": "secret-origin",
            "rows": [{"name": "Ana", "teamId": "t1", "salary": 99, "ssn": "x"}],
        }), 2).unwrap();
        link(c, owner, json!({"fromId": people["id"], "fromField": "teamId", "toId": teams["id"], "toField": "teamId", "label": "works in"})).unwrap();
        (teams, people)
    }

    #[test]
    fn project_exposes_only_owner_selected_fields_and_joinable_links() {
        let c = db();
        let (teams, people) = seed(&c, 1);
        // Unchosen source columns never stored.
        assert!(
            read(&c, 1).unwrap()["datasets"][1]["rows"][0]
                .get("ssn")
                .is_none()
        );

        let snap = project(
            &c,
            1,
            &[sel(&people, &["name", "teamId"]), sel(&teams, &["teamId"])],
        )
        .unwrap();
        assert_eq!(
            snap["data"]["people"],
            json!([{"name": "Ana", "teamId": "t1"}])
        );
        assert_eq!(
            snap["data"]["teams"],
            json!([{"teamId": "t1"}, {"teamId": "t2"}])
        );
        assert_eq!(
            snap["links"],
            json!([{"from": "people", "fromField": "teamId", "to": "teams", "toField": "teamId", "label": "works in"}])
        );

        // Join field left out on one side: no link.
        let snap = project(
            &c,
            1,
            &[sel(&people, &["name"]), sel(&teams, &["teamId", "budget"])],
        )
        .unwrap();
        assert_eq!(snap["links"], json!([]));
        // Another owner cannot select these datasets.
        assert!(project(&c, 2, &[sel(&people, &["name"])]).is_err());
        // Data-free apps are allowed.
        assert_eq!(
            project(&c, 1, &[]).unwrap(),
            json!({"data": {}, "links": []})
        );
    }

    #[test]
    fn describe_has_no_values_or_origin_and_key_only_when_selected() {
        let c = db();
        let (teams, people) = seed(&c, 1);
        let d = describe(
            &c,
            1,
            &[sel(&teams, &["budget"]), sel(&people, &["name", "teamId"])],
        )
        .unwrap();
        let text = d.to_string();
        assert!(!text.contains("Ana") && !text.contains("secret-origin") && !text.contains("t1"));
        assert!(d["datasets"][0].get("key").is_none());
        assert_eq!(d["datasets"][1]["count"], 1);
        let d = describe(&c, 1, &[sel(&teams, &["teamId"])]).unwrap();
        assert_eq!(d["datasets"][0]["key"], "teamId");
    }

    #[test]
    fn rejects_unsafe_datasets_selections_and_edges() {
        let c = db();
        let (teams, people) = seed(&c, 1);
        let base = |patch: Value| {
            let mut b =
                json!({"name": "x", "provider": "csv", "fields": ["a"], "rows": [{"a": 1}]});
            b.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            add(&c, 1, b, 3)
        };
        for bad in [
            json!({"name": "teams"}),
            json!({"name": "__proto__"}),
            json!({"fields": ["constructor"]}),
            json!({"fields": ["a", "a"]}),
            json!({"rows": []}),
            json!({"rows": [{"a": null}]}),
            json!({"rows": [{"a": {"nested": 1}}]}),
            json!({"rows": [{"a": 1}, {"a": 1}], "key": "a"}),
            json!({"provider": "http"}),
            json!({"extra": true}),
        ] {
            assert!(base(bad.clone()).is_err(), "accepted {bad}");
        }
        // Edge must target the other set's unique key.
        assert!(link(&c, 1, json!({"fromId": teams["id"], "fromField": "teamId", "toId": people["id"], "toField": "teamId"})).is_err());
        let too_many: Vec<Selection> = (0..9).map(|_| sel(&teams, &["teamId"])).collect();
        assert!(project(&c, 1, &too_many).is_err());
        assert!(project(&c, 1, &[sel(&teams, &["teamId"]), sel(&teams, &["budget"])]).is_err());
        assert!(project(&c, 1, &[sel(&teams, &["nope"])]).is_err());
    }

    #[test]
    fn removing_a_dataset_unlinks_its_edges() {
        let c = db();
        let (teams, _) = seed(&c, 1);
        assert!(remove(&c, 2, teams["id"].as_str().unwrap(), false).is_err());
        remove(&c, 1, teams["id"].as_str().unwrap(), false).unwrap();
        let ctx = read(&c, 1).unwrap();
        assert_eq!(ctx["datasets"].as_array().unwrap().len(), 1);
        assert_eq!(ctx["edges"], json!([]));
    }
}
