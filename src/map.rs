//! The business map: one view of what the owner's apps declare, plus the map
//! objects of the workspace's map store (`store.rs`), which own their rows.
//! Objects are app tables and workspace lists, links are ref columns and list
//! relationships, actions are server functions, feeds and connector actions,
//! and sources are connections by status. Definitions only: never a row value,
//! never a secret. Rows of a hosted app live in the guest runtime, but their
//! definitions are in the app file and the launch snapshot, both stored here.
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    db::Database,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

const MAX_LAYOUT_NODES: usize = 500;
const MAX_POSITION: f64 = 10_000.0;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS map_layout(
            owner INTEGER PRIMARY KEY REFERENCES owners(id),
            body TEXT NOT NULL, updated INTEGER NOT NULL);",
    )?;
    Ok(())
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/map", get(map))
        .route("/api/map/layout", post(save_layout))
        .route("/api/map/rename", post(rename))
        .route("/api/map/link/preview", post(preview_link))
}

async fn map(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    let (mut reply, store) = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            Ok((build(conn, user, now)?, crate::store::store_id(conn, user)?))
        })
        .await?;
    // Hosted apps keep shared rows in the runtime: add its counts (never values).
    if let Some(store) = store
        && crate::cloud::origin().is_some()
    {
        let names: Vec<Value> = reply["objects"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter(|o| o["kind"] == "object")
                    .map(|o| o["name"].clone())
                    .collect()
            })
            .unwrap_or_default();
        if !names.is_empty()
            && let Ok(counts) = crate::cloud::owner_call(
                json!({"op": "store-count", "store": store, "objects": names}),
            )
            .await
            && let Some(list) = reply["objects"].as_array_mut()
        {
            for object in list.iter_mut().filter(|o| o["kind"] == "object") {
                let name = object["name"].as_str().unwrap_or_default().to_owned();
                let hosted = counts["counts"][name.as_str()].as_i64().unwrap_or(0);
                object["records"] = json!(object["records"].as_i64().unwrap_or(0) + hosted);
            }
        }
    }
    Ok(Json(reply))
}

/// What one app declares, read from its app file or its launch snapshot.
struct Declared {
    tables: Value,
    functions: Value,
    feeds: Value,
    actions: Value,
}

/// A launched app's state and the list fields it was given.
struct Launched {
    live: bool,
    until: i64,
    selection: Value,
    snapshot: Value,
}

fn launched(conn: &Connection, user: i64, id: &str, now: i64) -> Outcome<Option<Launched>> {
    let row = conn
        .query_row(
            "SELECT closed,deadline,access,snapshot FROM custom_apps WHERE id=?1 AND owner=?2",
            params![id, user],
            |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    Ok(row.map(|(closed, deadline, access, snapshot)| {
        let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
        Launched {
            live: closed.is_none() && deadline > now && access.is_some(),
            until: closed.unwrap_or(deadline),
            selection: snapshot["reuse"]["selection"].clone(),
            snapshot,
        }
    }))
}

fn hand_tools(conn: &Connection, app: &str) -> Outcome<Value> {
    let text: Option<String> = conn
        .query_row("SELECT tools FROM hand_tools WHERE app=?1", [app], |r| r.get(0))
        .optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null))
}

/// The tables a function's code reads and writes through `db.op('table', ...)`.
fn touches(code: &str) -> (Vec<String>, Vec<String>) {
    let (mut reads, mut writes) = (Vec::new(), Vec::new());
    let mut rest = code;
    while let Some(at) = rest.find("db.") {
        rest = &rest[at + 3..];
        let op: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
        let after = rest[op.len()..].trim_start();
        let Some(after) = after.strip_prefix('(') else { continue };
        let after = after.trim_start();
        let Some(quote) = after.chars().next().filter(|c| matches!(c, '\'' | '"' | '`')) else {
            continue;
        };
        let name: String = after[1..].chars().take_while(|c| *c != quote).collect();
        let list = match op.as_str() {
            "insert" | "update" | "delete" => &mut writes,
            "get" | "list" => &mut reads,
            _ => continue,
        };
        if !name.is_empty() && !list.contains(&name) {
            list.push(name);
        }
    }
    (reads, writes)
}

/// Lowercase and singular, so `customers` and `customer` read as the same thing.
fn base_name(name: &str) -> String {
    let lower: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect();
    let lower = lower.trim_matches('_').to_string();
    if lower.len() > 4 && lower.ends_with("ies") {
        format!("{}y", &lower[..lower.len() - 3])
    } else if lower.len() > 3 && lower.ends_with('s') && !lower.ends_with("ss") {
        lower[..lower.len() - 1].to_string()
    } else {
        lower
    }
}

fn source_of(tool: &str) -> &str {
    tool.split('.').next().unwrap_or("")
}

fn tools_of(feeds: &Value, actions: &Value) -> (Vec<Value>, Vec<Value>) {
    let feeds = feeds
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|f| {
                    let tool = f["tool"].as_str().unwrap_or("");
                    json!({"name": f["name"], "label": f["label"], "tool": tool, "source": source_of(tool)})
                })
                .collect()
        })
        .unwrap_or_default();
    let actions = actions
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|a| {
                    let tool = a["tool"].as_str().unwrap_or("");
                    // Connector writes always wait for the owner's confirm.
                    let confirm = a["mode"].as_str() != Some("auto") || crate::tools::connector_write(tool);
                    json!({"name": a["name"], "label": a["label"], "tool": tool, "source": source_of(tool), "confirm": confirm})
                })
                .collect()
        })
        .unwrap_or_default();
    (feeds, actions)
}

fn fields_of(table: &Value, app: &str) -> Vec<Value> {
    let columns = table["columns"].as_object().cloned().unwrap_or_default();
    columns
        .iter()
        .map(|(name, spec)| {
            let target = spec["table"].as_str().map(|t| format!("{app}/{t}"));
            json!({
                "name": name,
                "type": spec["type"],
                "required": spec["required"].as_bool().unwrap_or(false),
                "unique": spec["unique"].as_bool().unwrap_or(false),
                "target": target,
            })
        })
        .collect()
}

pub fn build(conn: &Connection, user: i64, now: i64) -> Outcome<Value> {
    // Each app the owner works on: a project, or a launched app with no project.
    let mut entries: Vec<(String, String, Option<String>, Option<Declared>)> = Vec::new();
    {
        let mut q = conn.prepare(
            "SELECT p.id,p.title,p.app,
                (SELECT file FROM project_versions v WHERE v.project=p.id ORDER BY n DESC LIMIT 1)
             FROM projects p WHERE p.owner=?1 ORDER BY p.created, p.id",
        )?;
        let rows = q.query_map([user], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })?;
        for row in rows {
            let (id, title, app, file) = row?;
            // A file that no longer parses still shows as an app, with nothing declared.
            let declared = file.and_then(|f| appfile::parse(&f).ok()).map(|p| Declared {
                tables: p.tables,
                functions: p.functions,
                feeds: p.feeds,
                actions: p.actions,
            });
            entries.push((id, title, app, declared));
        }
    }
    {
        let mut q = conn.prepare(
            "SELECT id,title FROM custom_apps WHERE owner=?1 AND
                (project IS NULL OR project NOT IN (SELECT id FROM projects WHERE owner=?1))
             ORDER BY created, id",
        )?;
        let rows = q.query_map([user], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (id, title) = row?;
            entries.push((id.clone(), title, Some(id), None));
        }
    }

    let lists: Vec<Value> = crate::context::read(conn, user)?["datasets"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let list_name = |id: &str| {
        lists
            .iter()
            .find(|d| d["id"] == id)
            .and_then(|d| d["name"].as_str())
            .map(str::to_owned)
    };

    let mut apps = Vec::new();
    let mut objects = Vec::new();
    let mut links = Vec::new();
    let mut read_by: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut quiet = 0;
    for (id, title, app, declared) in entries {
        let launch = match &app {
            Some(app) => launched(conn, user, app, now)?,
            None => None,
        };
        let declared = match declared {
            Some(d) => d,
            None => {
                let snapshot = launch.as_ref().map(|l| l.snapshot.clone()).unwrap_or(Value::Null);
                let tools = match &app {
                    Some(app) => hand_tools(conn, app)?,
                    None => Value::Null,
                };
                Declared {
                    tables: snapshot["tables"].clone(),
                    functions: snapshot["functions"].clone(),
                    feeds: tools["feeds"].clone(),
                    actions: tools["actions"].clone(),
                }
            }
        };
        let status = match &launch {
            Some(l) if l.live => "live",
            Some(_) => "closed",
            None => "draft",
        };
        let mut reads = Vec::new();
        for pick in launch
            .as_ref()
            .and_then(|l| l.selection.as_array().cloned())
            .unwrap_or_default()
        {
            let list = pick["id"].as_str().unwrap_or("");
            let Some(name) = list_name(list) else { continue };
            let read = json!({"list": format!("list/{list}"), "name": name, "fields": pick["fields"]});
            read_by
                .entry(format!("list/{list}"))
                .or_default()
                .push(json!({"app": id, "fields": pick["fields"]}));
            reads.push(read);
        }
        let mut names = Vec::new();
        let mut uses = Vec::new();
        if let Some(tables) = declared.tables.as_object() {
            // A table bound to a map object is not the app's own: it uses the object.
            let bound: BTreeMap<&str, &str> = tables
                .iter()
                .filter_map(|(name, t)| Some((name.as_str(), t["object"].as_str()?)))
                .collect();
            for (name, table) in tables {
                if let Some(object) = bound.get(name.as_str()) {
                    // The access the app really has: the file's ask, lowered by the
                    // owner's level once launched. A draft shows the file's ask.
                    let asked = table["access"].as_str().unwrap_or("write");
                    let stored = match &launch {
                        Some(_) => match &app {
                            Some(app) => crate::store::table_access(conn, app, name)?,
                            None => None,
                        },
                        None => None,
                    };
                    let (mode, granted) = match stored {
                        Some((_, mode)) => (mode.as_str(), true),
                        None => (asked, false),
                    };
                    uses.push(json!({"object": format!("map/{object}"), "table": name, "access": mode,
                        "asked": asked, "launched": granted}));
                    continue;
                }
                let object = format!("{id}/{name}");
                let mut fields = fields_of(table, &id);
                for field in &mut fields {
                    let to_bound = field["target"]
                        .as_str()
                        .and_then(|t| t.strip_prefix(&format!("{id}/")))
                        .and_then(|t| bound.get(t));
                    if let Some(target) = to_bound {
                        field["target"] = json!(format!("map/{target}"));
                    }
                    if let Some(target) = field["target"].as_str() {
                        links.push(json!({"from": object, "field": field["name"], "to": target, "kind": "ref"}));
                    }
                }
                objects.push(json!({"id": object, "app": id, "name": name, "kind": "table", "fields": fields}));
                names.push(name.clone());
            }
        }
        let functions: Vec<Value> = declared
            .functions
            .as_object()
            .map(|map| {
                map.iter()
                    .map(|(name, spec)| {
                        let (reads, writes) = touches(spec["code"].as_str().unwrap_or(""));
                        // A named action's declared tables win over what its code mentions.
                        let writes = spec.get("writes").filter(|w| w.is_array()).cloned().unwrap_or_else(|| json!(writes));
                        json!({
                            "name": name,
                            "ownerOnly": spec["ownerOnly"].as_bool().unwrap_or(false),
                            "reads": reads, "writes": writes,
                            "label": spec.get("label").cloned().unwrap_or(Value::Null),
                            "who": spec.get("who").cloned().unwrap_or(Value::Null),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let (feeds, actions) = tools_of(&declared.feeds, &declared.actions);
        if names.is_empty() && uses.is_empty() && functions.is_empty() && feeds.is_empty() && actions.is_empty() && reads.is_empty() {
            quiet += 1;
            continue;
        }
        apps.push(json!({
            "id": id, "title": title, "status": status,
            "until": launch.as_ref().map(|l| l.until),
            "appId": launch.as_ref().and(app.clone()),
            "objects": names, "uses": uses, "functions": functions, "feeds": feeds, "actions": actions, "reads": reads,
        }));
        // Who sees which rows of a launched app, as one sentence.
        if let (Some(entry), Some(launched)) = (apps.last_mut(), app.as_deref().filter(|_| launch.is_some())) {
            entry["rows"] = crate::rows::summary(conn, launched)?;
        }
    }

    objects.extend(crate::store::objects(conn, user)?);
    for list in &lists {
        let id = format!("list/{}", list["id"].as_str().unwrap_or(""));
        let fields: Vec<Value> = list["fields"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|f| json!({"name": f, "type": "field", "required": false, "unique": list["key"] == *f, "target": null}))
            .collect();
        let mut object = json!({
            "id": id, "app": null, "name": list["name"], "kind": "list",
            "provider": list["provider"], "records": list["rows"].as_array().map_or(0, Vec::len),
            "fields": fields, "readBy": read_by.remove(&id).unwrap_or_default(),
        });
        // What one record of a connected source is, so the map can name it.
        match list["provider"].as_str() {
            Some("fireflies") => object["entity"] = json!("Call"),
            Some("slack") => object["entity"] = json!("Slack message"),
            Some("hubspot") => object["entity"] = json!("HubSpot record"),
            Some("salesforce") => object["entity"] = json!("Salesforce record"),
            Some("zendesk") => object["entity"] = json!("Ticket"),
            Some("intercom") => object["entity"] = json!("Conversation"),
            Some("stripe") => object["entity"] = json!("Stripe record"),
            Some("linear") => object["entity"] = json!("Issue"),
            Some("notion") => object["entity"] = json!("Notion page"),
            Some("airtable") => object["entity"] = json!("Airtable record"),
            Some("mysql" | "sqlserver" | "redshift" | "motherduck") => object["entity"] = json!("Database row"),
            Some("snowflake_sql" | "databricks_sql" | "clickhouse" | "trino") => object["entity"] = json!("Warehouse row"),
            Some("bigquery") => object["entity"] = json!("Query row"),
            Some("posthog") => object["entity"] = json!("Event summary"),
            Some("gong") => object["entity"] = json!("Call"),
            _ => {}
        }
        objects.push(object);
    }
    for edge in crate::context::read(conn, user)?["edges"].as_array().cloned().unwrap_or_default() {
        // The edge id lets the owner remove this link from the map through
        // the same owner-only edges API the Connections page uses.
        links.push(json!({
            "id": edge["id"],
            "from": format!("list/{}", edge["fromId"].as_str().unwrap_or("")),
            "field": edge["fromField"],
            "to": format!("list/{}", edge["toId"].as_str().unwrap_or("")),
            "toField": edge["toField"], "label": edge["label"], "kind": "list",
        }));
    }

    // The same name in more than one place: a hint, never a merge. App tables
    // belong to their app, so two apps with a `customers` table keep two
    // separate copies; only connected lists are shared. The field keeps its
    // old name, `shared`, so existing clients still read it.
    let mut by_name: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    for object in &objects {
        let place = if object["kind"] == "object" { "map" } else { "lists" };
        let owner_key = object["app"].as_str().unwrap_or(place).to_owned();
        by_name
            .entry(base_name(object["name"].as_str().unwrap_or("")))
            .or_default()
            .push((owner_key, object["id"].as_str().unwrap_or("").to_owned()));
    }
    let shared: Vec<Value> = by_name
        .into_iter()
        .filter(|(_, items)| {
            let mut owners: Vec<&String> = items.iter().map(|(o, _)| o).collect();
            owners.dedup();
            owners.len() > 1
        })
        .map(|(name, items)| json!({"name": name, "objects": items.into_iter().map(|(_, id)| id).collect::<Vec<_>>()}))
        .collect();

    let status = crate::connectors::status(conn, user)?;
    let github: Option<String> = conn
        .query_row("SELECT login FROM hand_links WHERE owner=?1", [user], |r| r.get(0))
        .optional()?;
    let used = |source: &str| -> Vec<Value> {
        apps.iter()
            .filter(|a| {
                ["feeds", "actions"].iter().any(|k| {
                    a[*k].as_array().is_some_and(|items| items.iter().any(|t| t["source"] == source))
                })
            })
            .map(|a| a["id"].clone())
            .collect()
    };
    let sources = json!([
        {"kind": "postgres", "name": "Postgres", "status": status["postgres"]["status"], "label": status["postgres"]["label"], "usedBy": used("postgres")},
        {"kind": "http", "name": "HTTP API", "status": status["http"]["status"], "label": status["http"]["label"], "usedBy": used("http")},
        {"kind": "jira", "name": "Jira", "status": status["jira"]["status"], "label": status["jira"]["label"], "usedBy": used("jira")},
        {"kind": "github", "name": "GitHub", "status": if github.is_some() { "connected" } else { "missing" },
         "label": github.map(|l| format!("@{l}")).unwrap_or_default(), "usedBy": used("github")},
    ]);

    Ok(json!({
        "apps": apps, "objects": objects, "links": links, "shared": shared,
        "sources": sources, "otherApps": quiet,
        "layout": layout(conn, user)?,
        "store": {"on": crate::store::enabled(conn, user)?},
        "sample": crate::demo::seeded(conn, user)?,
    }))
}

/// Saved node positions for the graph view of one workspace: node id to x, y.
pub fn layout(conn: &Connection, owner: i64) -> Outcome<Value> {
    let body: Option<String> = conn
        .query_row("SELECT body FROM map_layout WHERE owner=?1", [owner], |r| r.get(0))
        .optional()?;
    let parsed: Value = body
        .and_then(|b| serde_json::from_str(&b).ok())
        .unwrap_or(Value::Null);
    Ok(if parsed.is_object() { parsed } else { json!({}) })
}

/// Save where the owner dragged the graph nodes. Positions belong to the
/// workspace, so every member opens the map the same way.
async fn save_layout(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let raw = input.get("positions").unwrap_or(&Value::Null);
        let map = raw
            .as_object()
            .ok_or_else(|| Error::bad("Send positions for the map nodes."))?;
        if map.len() > MAX_LAYOUT_NODES {
            return Err(Error::bad("Too many saved positions."));
        }
        let mut clean = serde_json::Map::new();
        for (id, pos) in map {
            if id.is_empty() || id.len() > 200 {
                return Err(Error::bad("A node id is not valid."));
            }
            let x = pos.get("x").and_then(Value::as_f64);
            let y = pos.get("y").and_then(Value::as_f64);
            let (Some(x), Some(y)) = (x, y) else {
                return Err(Error::bad("Each saved position needs x and y numbers."));
            };
            if !x.is_finite() || !y.is_finite() || x.abs() > MAX_POSITION || y.abs() > MAX_POSITION
            {
                return Err(Error::bad("A saved position is out of range."));
            }
            clean.insert(id.clone(), json!({"x": x.round(), "y": y.round()}));
        }
        let body = Value::Object(clean);
        conn.execute(
            "INSERT INTO map_layout(owner, body, updated) VALUES(?1, ?2, ?3)
             ON CONFLICT(owner) DO UPDATE SET body=excluded.body, updated=excluded.updated",
            params![user, body.to_string(), now],
        )?;
        Ok(Json(body))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    id: String,
    name: String,
}

/// Rename a connected list. App tables and shared map objects take their name
/// from the app file that declares them, so only lists are renamed here.
async fn rename(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Rename>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let Some(dataset_id) = input.id.strip_prefix("list/") else {
            return Err(Error::bad(
                "Only connected lists can be renamed here. App tables and shared objects take their name from the app file.",
            ));
        };
        let name = input.name.trim().to_string();
        if name.is_empty() || name.chars().count() > 80 {
            return Err(Error::bad("Name the list with 1 to 80 characters."));
        }
        crate::context::safe_name(&name)?;
        let body: Option<String> = conn
            .query_row(
                "SELECT body FROM datasets WHERE owner=?1 AND id=?2",
                params![user, dataset_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(body) = body else {
            return Err(Error::missing());
        };
        let mut set: Value = serde_json::from_str(&body).map_err(|_| Error::internal())?;
        let taken: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM datasets WHERE owner=?1 AND name=?2 AND id<>?3)",
            params![user, name, dataset_id],
            |r| r.get(0),
        )?;
        if taken {
            return Err(Error::conflict("Another list already has this name."));
        }
        set["name"] = json!(&name);
        conn.execute(
            "UPDATE datasets SET name=?3, body=?4 WHERE owner=?1 AND id=?2",
            params![user, dataset_id, name, set.to_string()],
        )?;
        Ok(Json(json!({"id": input.id, "name": name, "updated": now})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PreviewLink {
    from_id: String,
    from_field: String,
    to_id: String,
    to_field: String,
}

fn text_of(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(f) = n.as_f64() {
                if f.fract() == 0.0 {
                    format!("{f:.0}")
                } else {
                    f.to_string()
                }
            } else {
                n.to_string()
            }
        }
        other => other.to_string(),
    }
}

fn blank(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.trim().is_empty(),
        _ => false,
    }
}

/// How many records of `from` find a record in `to` through these fields.
/// The same rule the map's one-click link shows on the client (links.ts).
pub fn match_line(from: &Value, from_field: &str, to: &Value, to_field: &str) -> (usize, usize) {
    let targets: HashSet<String> = to["rows"]
        .as_array()
        .map(|rows| rows.iter().map(|r| text_of(&r[to_field])).collect())
        .unwrap_or_default();
    let rows = from["rows"].as_array().cloned().unwrap_or_default();
    let filled: Vec<&Value> = rows
        .iter()
        .filter(|r| !blank(r.get(from_field).unwrap_or(&Value::Null)))
        .collect();
    let hit = filled
        .iter()
        .filter(|r| targets.contains(&text_of(r.get(from_field).unwrap_or(&Value::Null))))
        .count();
    (hit, rows.len())
}

/// The live preview while the owner draws a link or picks a field mapping:
/// the same count the one-click link shows before it saves through /api/edges.
async fn preview_link(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<PreviewLink>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let user = owner(conn, &h)?;
        let from = crate::context::owned(conn, user, &input.from_id)?.ok_or_else(Error::missing)?;
        let to = crate::context::owned(conn, user, &input.to_id)?.ok_or_else(Error::missing)?;
        let has = |set: &Value, f: &str| {
            set["fields"]
                .as_array()
                .is_some_and(|a| a.iter().any(|x| x == f))
        };
        if !has(&from, &input.from_field) {
            return Err(Error::bad("Pick a field from the first dataset."));
        }
        if !has(&to, &input.to_field) || to["key"].as_str() != Some(input.to_field.as_str()) {
            return Err(Error::bad("Link to the unique key of the second dataset."));
        }
        let (hits, total) = match_line(&from, &input.from_field, &to, &input.to_field);
        Ok(Json(
            json!({"match": hits, "total": total, "line": format!("{hits} of {total} match")}),
        ))
    })
    .await
}

