//! Starter apps: app files an owner opens as a draft with one
//! click, from Studio or from a suggestion on the business map. Each is a
//! fixed page, typed tables and server functions. No model call makes them.
//! A Sales POC or an Admin console can take the columns of a map object, so
//! the draft starts shaped like the data the owner picked.
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    db::Database,
    projects,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub(crate) use poc::configure_rebuild as configure_poc;

pub(crate) struct StarterDraft {
    pub title: String,
    pub file: String,
    source: Option<String>,
}

impl StarterDraft {
    /// Apply the final settings after the demo has named its apps and supplied
    /// their loaders. Rebuilding in Code must keep those same server functions.
    pub fn source(&self) -> Outcome<Option<String>> {
        let Some(source) = &self.source else { return Ok(None) };
        let parts = appfile::parse(&self.file)?;
        crate::builder::with_new_settings(source, &parts).map(Some).ok_or_else(Error::internal)
    }
}

/// The author of a starter draft's first version.
const AUTHOR: &str = "Untl starter";
/// Most columns a starter takes from a map object.
const MAX_COLUMNS: usize = 8;

pub struct Starter {
    pub id: &'static str,
    pub title: &'static str,
    pub job: &'static str,
}

mod buildathon;
mod poc;
pub use poc::label as action_label;

pub const STARTERS: [Starter; 8] = [
    Starter {
        id: "buildathon",
        title: "Buildathon portal",
        job: "Register builders, review applications and proof, run community demos and challenges, judge on a weighted rubric and publish results.",
    },
    Starter {
        id: "hackathon",
        title: "Hackathon portal",
        job: "Teams submit projects, organizers score them, and a leaderboard ranks them. Embed it in your event site.",
    },
    Starter {
        id: "sales-poc",
        title: "Sales POC",
        job: "A records table, a chart and call notes on the prospect's data, ready for the call.",
    },
    Starter {
        id: "admin-console",
        title: "Admin console",
        job: "Change records with a confirm step that shows before and after. Every change goes in an audit log.",
    },
    Starter {
        id: "poc-dashboard",
        title: "POC: custom dashboard",
        job: "Key numbers, a chart and a table on your product data, filtered to one prospect.",
    },
    Starter {
        id: "poc-approval",
        title: "POC: approval flow",
        job: "The prospect asks, your team approves or rejects with a reason, and everyone sees the status.",
    },
    Starter {
        id: "poc-integration",
        title: "POC: integration preview",
        job: "The prospect's records flow through a preview of the integration step, with a log of every record.",
    },
    Starter {
        id: "auroral-basin",
        title: "Auroral Basin: voxel world",
        job: "Explore a valley, mine blocks and light the way with lamps. The world remembers your edits.",
    },
];

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/templates/starters", get(list))
        .route("/api/templates/starter", post(open))
}

async fn list() -> Json<Value> {
    let items: Vec<Value> = STARTERS
        .iter()
        .map(|s| json!({"id": s.id, "title": s.title, "job": s.job}))
        .collect();
    Json(json!({"starters": items}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    id: String,
    /// The map object to shape the records table on: its name and fields.
    #[serde(default)]
    object: Option<Picked>,
    /// The prospect a POC starter is for: its name filters the data and titles the app.
    #[serde(default)]
    prospect: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Picked {
    name: String,
    fields: Vec<PickedField>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PickedField {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

async fn open(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Open>,
) -> Outcome<Json<Value>> {
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        // A picked object that lives on the map: the records table binds to it,
        // so the draft reads and writes the map's rows instead of a copy. A
        // display name such as "Deal" or "Product usage" resolves to the stored
        // key, and a connected list of that name is seeded into the store once.
        let stored = match &input.object {
            Some(p) => crate::store::resolve_object(c, user, &p.name, now)?,
            None => None,
        };
        let (starter, bound) = if input.id == "buildathon" {
            // The portal's participants and submissions tables bind to map
            // objects of the same name when the workspace already has them.
            let objects = crate::store::bindable(c, user)?;
            let mut parts: Option<String> = None;
            let mut subs: Option<String> = None;
            for (name, fields) in &objects {
                if name == "participants" && buildathon::compatible("participants", fields) {
                    parts = Some(name.clone());
                }
                if name == "submissions" && buildathon::compatible("submissions", fields) {
                    subs = Some(name.clone());
                }
            }
            if let Some((name, fields)) = &stored {
                if name == "participants" && parts.is_none() && buildathon::compatible("participants", fields) {
                    parts = Some(name.clone());
                }
                if name == "submissions" && subs.is_none() && buildathon::compatible("submissions", fields) {
                    subs = Some(name.clone());
                }
            }
            let file = buildathon::buildathon(parts.as_deref(), subs.as_deref());
            appfile::parse(&file)?;
            let bound = parts.clone().or(subs.clone());
            (StarterDraft { title: "Buildathon portal".to_owned(), file, source: None }, bound)
        } else {
            let label = input
                .object
                .as_ref()
                .map(|p| p.name.trim().to_owned())
                .filter(|n| !n.is_empty());
            let starter = match &stored {
                Some((name, columns)) => build_bound(
                    &input.id,
                    name,
                    label.as_deref().unwrap_or(name),
                    columns,
                    input.prospect.as_deref(),
                )?,
                None => build_for(&input.id, input.object.as_ref(), input.prospect.as_deref())?,
            };
            let bound = stored.map(|(name, _)| name);
            (starter, bound)
        };
        let (project, _) = projects::new_built(
            c, user, &starter.title, &starter.file, starter.source()?.as_deref(), "Opened from a starter", AUTHOR, now,
        )?;
        Ok(Json(json!({"project": project, "title": starter.title, "object": bound})))
    })
    .await
}

/// Creates a draft project from a starter for a Slack `/untl` request. The
/// same starter files Studio opens, saved as a project the member edits there.
pub(crate) fn draft_project(
    conn: &rusqlite::Connection,
    user: i64,
    id: &str,
    now: i64,
) -> Outcome<(String, String)> {
    let starter = build_for(id, None, None)?;
    let (project, _) = projects::new_built(
        conn,
        user,
        &starter.title,
        &starter.file,
        starter.source()?.as_deref(),
        "Drafted from Slack",
        AUTHOR,
        now,
    )?;
    Ok((project, starter.title))
}

/// A POC starter's title and app file for the hosted demo seed: the same file
/// Studio opens, with the records table bound to a map object when one is given.
pub(crate) fn poc_file(id: &str, object: Option<(&str, &[(&str, &str)])>, prospect: Option<&str>) -> Outcome<StarterDraft> {
    match object {
        Some((name, fields)) => {
            let columns: Map<String, Value> = fields.iter().map(|(f, t)| ((*f).to_owned(), json!({"type": t}))).collect();
            build_bound(id, name, name, &columns, prospect)
        }
        None => build_for(id, None, prospect),
    }
}

/// The title and app file for a starter, checked by the app file parser.
#[cfg(test)]
fn build(id: &str, object: Option<&Picked>) -> Outcome<(String, String)> {
    let starter = build_with(id, object, None, None)?;
    Ok((starter.title, starter.file))
}

/// `build`, plus the prospect a POC starter is for.
fn build_for(id: &str, object: Option<&Picked>, prospect: Option<&str>) -> Outcome<StarterDraft> {
    build_with(id, object, None, prospect)
}

/// A starter whose records table binds to a stored map object: the object's
/// own field names, so the app adds no copy and no renamed field.
fn build_bound(id: &str, name: &str, label: &str, columns: &Map<String, Value>, prospect: Option<&str>) -> Outcome<StarterDraft> {
    let picked = Picked {
        name: label.to_owned(),
        fields: columns
            .iter()
            // A ref or other kind has no starter form field; leave it on the object.
            .filter(|(_, spec)| matches!(spec["type"].as_str(), Some("text" | "number" | "date" | "yesno") | None))
            .map(|(f, spec)| PickedField { name: f.clone(), kind: spec["type"].as_str().unwrap_or("text").to_owned() })
            .collect(),
    };
    build_with(id, Some(&picked), Some(name), prospect)
}

fn build_with(id: &str, object: Option<&Picked>, bind: Option<&str>, prospect: Option<&str>) -> Outcome<StarterDraft> {
    let named = |base: &str| match prospect.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => format!("{base}: {}", p.chars().take(60).collect::<String>()),
        None => base.to_owned(),
    };
    let starter = match id {
        "auroral-basin" => auroral_basin()?,
        "poc-dashboard" => poc::dashboard(&named("POC: custom dashboard"), object, bind, prospect),
        "poc-approval" => poc::approval(&named("POC: approval flow"), prospect),
        "poc-integration" => poc::integration(&named("POC: integration preview"), object, bind, prospect),
        _ => {
            let (title, file) = match id {
                "buildathon" => ("Buildathon portal".to_owned(), buildathon::buildathon(None, None)),
                "hackathon" => ("Hackathon portal".to_owned(), hackathon()),
                "sales-poc" => {
                    let (label, cols) = columns(object, SALES_DEFAULT);
                    (format!("Sales POC: {label}"), sales_poc(&label, &cols, bind))
                }
                "admin-console" => {
                    let (label, cols) = columns(object, ADMIN_DEFAULT);
                    (format!("Admin console: {label}"), admin_console(&label, &cols, bind))
                }
                _ => return Err(Error::bad("Choose a starter: buildathon, hackathon, sales-poc, admin-console, poc-dashboard, poc-approval, poc-integration or auroral-basin.")),
            };
            StarterDraft { title, file, source: None }
        }
    };
    appfile::parse(&starter.file)?;
    Ok(starter)
}

/// Nexus Auto's saved v4, including the packed page and its pinned Three.js
/// reference. Keep the game files intact. Studio syncs the new title into
/// untl.json just as it does for the POC starters.
pub(crate) fn auroral_basin() -> Outcome<StarterDraft> {
    let mut parts = appfile::parse(include_str!("starters/auroral/auroral.untl.html"))?;
    let title = "Auroral Basin: voxel world";
    parts.html = parts.html.replacen("<title>Auroral Basin</title>", &format!("<title>{title}</title>"), 1);
    parts.title = title.into();
    let files = json!({
        "src/App.tsx": include_str!("starters/auroral/src/App.tsx"),
        "src/actions.ts": include_str!("starters/auroral/src/actions.ts"),
        "src/data/bindings.ts": include_str!("starters/auroral/src/data/bindings.ts"),
        "src/game/TouchControls.tsx": include_str!("starters/auroral/src/game/TouchControls.tsx"),
        "src/game/engine.ts": include_str!("starters/auroral/src/game/engine.ts"),
        "src/game/terrain.ts": include_str!("starters/auroral/src/game/terrain.ts"),
        "src/untl.json": include_str!("starters/auroral/src/untl.json"),
    });
    Ok(StarterDraft {
        title: title.into(),
        file: appfile::write(&parts),
        source: Some(json!({"files": files}).to_string()),
    })
}

/// Every starter page asks once whether its viewer is the workspace side, so
/// only the owner sees controls that would refuse a guest.
fn with_manager(mut functions: Value) -> Value {
    functions["can_manage"] = json!({"ownerOnly": true, "code": "function (input, db) { return {owner: true}; }"});
    functions
}

const SALES_DEFAULT: (&str, &[(&str, &str)]) = (
    "Accounts",
    &[("account", "text"), ("stage", "text"), ("amount", "number"), ("close_date", "date")],
);
const ADMIN_DEFAULT: (&str, &[(&str, &str)]) = (
    "Customers",
    &[("name", "text"), ("email", "text"), ("plan", "text"), ("status", "text")],
);

/// A column name the tables check accepts: lowercase letters, digits and _,
/// starting with a letter, at most 32 characters. None when nothing is left.
fn column_name(raw: &str) -> Option<String> {
    let mut out = String::new();
    for ch in raw.trim().chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
    }
    let out = out.trim_end_matches('_').to_owned();
    let out: String = out.chars().take(32).collect();
    let out = out.trim_end_matches('_').to_owned();
    (out.as_bytes().first().is_some_and(u8::is_ascii_lowercase) && out != "id").then_some(out)
}

/// The records table's label and columns: the picked object's when it has any
/// usable field, else the starter's own sample shape. The bool says sample.
fn columns(object: Option<&Picked>, fallback: (&str, &[(&str, &str)])) -> (String, Cols) {
    if let Some(o) = object {
        let mut cols: Vec<(String, String)> = Vec::new();
        for f in &o.fields {
            let Some(name) = column_name(&f.name) else { continue };
            if cols.iter().any(|(n, _)| *n == name) {
                continue;
            }
            let kind = match f.kind.as_str() {
                "number" | "date" | "yesno" => f.kind.clone(),
                _ => "text".to_owned(),
            };
            cols.push((name, kind));
            if cols.len() == MAX_COLUMNS {
                break;
            }
        }
        let label: String = o.name.trim().chars().take(60).collect();
        if !cols.is_empty() && !label.is_empty() {
            return (label, Cols { list: cols, sample: false });
        }
    }
    let list = fallback.1.iter().map(|(n, k)| ((*n).to_owned(), (*k).to_owned())).collect();
    (fallback.0.to_owned(), Cols { list, sample: true })
}

struct Cols {
    list: Vec<(String, String)>,
    /// True when these are the starter's own sample columns, so sample rows fit.
    sample: bool,
}

impl Cols {
    fn table(&self) -> Map<String, Value> {
        let mut m = Map::new();
        for (i, (name, kind)) in self.list.iter().enumerate() {
            // The first column names the record, so it is required.
            m.insert(name.clone(), json!({"type": kind, "required": i == 0}));
        }
        m
    }
    fn config(&self) -> Value {
        Value::Array(self.list.iter().map(|(n, k)| json!({"name": n, "type": k})).collect())
    }
}

/// Server code shared by the record functions: turns form text into the
/// column's type and keeps only declared columns.
fn coerce(cols: &Cols) -> String {
    format!(
        "const cols = {};
  const clean = (input) => {{
    const row = {{}};
    for (const c of cols) {{
      const v = input[c.name];
      if (v === undefined || v === null || v === '') continue;
      if (c.type === 'number') {{ const n = Number(v); if (!Number.isFinite(n)) throw new Error(c.name + ' must be a number.'); row[c.name] = n; }}
      else if (c.type === 'yesno') row[c.name] = v === true || v === 'true' || v === 'yes';
      else row[c.name] = String(v).trim().slice(0, 500);
    }}
    return row;
  }};
  // The sandbox has no clock, so the page sends the time of the change.
  const when = (v) => {{ const t = String(v || ''); if (!/^\\d{{4}}-\\d{{2}}-\\d{{2}}T\\d{{2}}:\\d{{2}}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 30); }};",
        cols.config()
    )
}

fn hackathon() -> String {
    let tables = json!({
        "submissions": {"columns": {
            "title": {"type": "text", "required": true},
            "team": {"type": "text", "required": true},
            "link": {"type": "text"},
            "summary": {"type": "text"},
        }},
        "scores": {"columns": {
            "submission": {"type": "ref", "table": "submissions", "required": true},
            "judge": {"type": "text", "required": true},
            "score": {"type": "number", "required": true},
            "note": {"type": "text"},
        }},
    });
    let functions = json!({
        "submit": {"label": "Submit project", "writes": ["submissions"], "code": "function (input, db) {
  const title = String(input.title || '').trim().slice(0, 120);
  const team = String(input.team || '').trim().slice(0, 120);
  if (!title || !team) throw new Error('Write a project title and a team name.');
  const link = String(input.link || '').trim().slice(0, 300);
  if (link && !/^https:\\/\\//.test(link)) throw new Error('The link must start with https://');
  return db.insert('submissions', {title, team, link, summary: String(input.summary || '').trim().slice(0, 1000)});
}"},
        "score": {"label": "Score project", "writes": ["scores"], "ownerOnly": true, "code": "function (input, db) {
  const s = db.get('submissions', input.submission);
  if (!s) throw new Error('Choose a project.');
  const judge = String(input.judge || '').trim().slice(0, 80);
  if (!judge) throw new Error('Write your judge name.');
  const score = Number(input.score);
  if (!Number.isInteger(score) || score < 1 || score > 10) throw new Error('The score must be a whole number from 1 to 10.');
  const note = String(input.note || '').trim().slice(0, 500);
  const old = db.list('scores', {limit: 500}).find((r) => r.submission === s.id && r.judge.toLowerCase() === judge.toLowerCase());
  return old ? db.update('scores', old.id, {score, note}) : db.insert('scores', {submission: s.id, judge, score, note});
}"},
        "load_sample": {"label": "Load sample data", "writes": ["scores", "submissions"], "ownerOnly": true, "code": "function (input, db) {
  if (db.list('submissions', {limit: 1}).length) return {loaded: false};
  const a = db.insert('submissions', {title: 'Shelf scanner', team: 'Team Lumen', link: 'https://example.com/lumen', summary: 'Counts stock from one phone photo.'}).id;
  const b = db.insert('submissions', {title: 'Invoice inbox', team: 'Paperless', link: 'https://example.com/paperless', summary: 'Reads supplier invoices and files them.'}).id;
  const c = db.insert('submissions', {title: 'Clinic queue', team: 'Waitless', summary: 'Tells patients when to leave home.'}).id;
  [[a, 'Priya', 8], [a, 'Omar', 9], [b, 'Priya', 7], [b, 'Omar', 6], [c, 'Priya', 9]]
    .forEach(([submission, judge, score]) => db.insert('scores', {submission, judge, score, note: ''}));
  return {loaded: true};
}"},
    });
    file(
        "Hackathon portal",
        "Submit a project, score it as a judge, and see the live ranking.",
        json!({}),
        HACKATHON_JS,
        tables,
        with_manager(functions),
    )
}

fn sales_poc(label: &str, cols: &Cols, bind: Option<&str>) -> String {
    let mut tables = Map::new();
    tables.insert("records".into(), records_table(cols, bind));
    tables.insert(
        "notes".into(),
        json!({"columns": {
            "record": {"type": "ref", "table": "records", "required": true},
            "body": {"type": "text", "required": true},
        }}),
    );
    let coerce = coerce(cols);
    let first = &cols.list[0].0;
    let mut functions = json!({
        "add_record": {"label": "Add record", "writes": ["records"], "code": format!("function (input, db) {{
  {coerce}
  const row = clean(input);
  if (!row['{first}']) throw new Error('Write the {first}.');
  return db.insert('records', row);
}}")},
        "add_note": {"label": "Add note", "writes": ["notes"], "code": "function (input, db) {
  if (!db.get('records', input.record)) throw new Error('Choose a record.');
  const body = String(input.body || '').trim().slice(0, 1000);
  if (!body) throw new Error('Write the note.');
  return db.insert('notes', {record: input.record, body});
}"},
    });
    if cols.sample {
        functions["load_sample"] = json!({"label": "Load sample data", "writes": ["records"], "ownerOnly": true, "code": "function (input, db) {
  if (db.list('records', {limit: 1}).length) return {loaded: false};
  [['Northwind', 'Proposal', 42000, '2027-01-20'], ['Brightline', 'Discovery', 18000, '2027-02-10'], ['Kestrel Labs', 'Proposal', 27500, '2027-01-31'], ['Harbor & Co', 'Won', 61000, '2026-12-12'], ['Quill', 'Discovery', 9000, '2027-03-02']]
    .forEach(([account, stage, amount, close_date]) => db.insert('records', {account, stage, amount, close_date}));
  return {loaded: true};
}"});
    }
    file(
        &format!("Sales POC: {label}"),
        &format!("{label} for the call: the records, one chart, and notes per record."),
        json!({"cols": cols.config(), "label": label, "sample": cols.sample}),
        SALES_JS,
        Value::Object(tables),
        with_manager(functions),
    )
}

fn admin_console(label: &str, cols: &Cols, bind: Option<&str>) -> String {
    let mut tables = Map::new();
    tables.insert("records".into(), records_table(cols, bind));
    tables.insert(
        "audit".into(),
        json!({"columns": {
            "action": {"type": "text", "required": true},
            "record": {"type": "text", "required": true},
            "field": {"type": "text"},
            "before": {"type": "text"},
            "after": {"type": "text"},
            "reason": {"type": "text", "required": true},
            "at": {"type": "text", "required": true},
        }}),
    );
    let coerce = coerce(cols);
    let first = &cols.list[0].0;
    let mut functions = json!({
        "edit_record": {"label": "Change a field", "writes": ["audit", "records"], "ownerOnly": true, "code": format!("function (input, db) {{
  {coerce}
  const r = db.get('records', input.id);
  if (!r) throw new Error('Record not found.');
  const field = String(input.field || '');
  if (!cols.some((c) => c.name === field)) throw new Error('Choose a field to change.');
  const reason = String(input.reason || '').trim().slice(0, 300);
  if (!reason) throw new Error('Write why you are making this change.');
  const next = clean({{[field]: input.value}});
  if (field === '{first}' && !next[field]) throw new Error('The {first} cannot be empty.');
  const after = field in next ? next[field] : null;
  if (String(r[field] ?? '') === String(after ?? '')) throw new Error('The new value is the same as the old one.');
  db.update('records', r.id, {{[field]: after}});
  db.insert('audit', {{action: 'edit', record: String(r['{first}'] ?? r.id), field, before: String(r[field] ?? ''), after: String(after ?? ''), reason, at: when(input.at)}});
  return {{changed: true}};
}}")},
        "add_record": {"label": "Add record", "writes": ["audit", "records"], "ownerOnly": true, "code": format!("function (input, db) {{
  {coerce}
  const row = clean(input);
  if (!row['{first}']) throw new Error('Write the {first}.');
  const reason = String(input.reason || '').trim().slice(0, 300) || 'New record';
  const made = db.insert('records', row);
  db.insert('audit', {{action: 'add', record: String(row['{first}']), field: '', before: '', after: '', reason, at: when(input.at)}});
  return made;
}}")},
    });
    if cols.sample {
        functions["load_sample"] = json!({"label": "Load sample data", "writes": ["records"], "ownerOnly": true, "code": "function (input, db) {
  if (db.list('records', {limit: 1}).length) return {loaded: false};
  [['Asha Raman', 'asha@example.com', 'Pro', 'active'], ['Leo Brandt', 'leo@example.com', 'Team', 'active'], ['Maya Ortiz', 'maya@example.com', 'Pro', 'past due'], ['Kenji Sato', 'kenji@example.com', 'Starter', 'cancelled']]
    .forEach(([name, email, plan, status]) => db.insert('records', {name, email, plan, status}));
  return {loaded: true};
}"});
    }
    file(
        &format!("Admin console: {label}"),
        &format!("Change {label} records safely. Each change shows before and after, needs a reason, and goes in the audit log."),
        json!({"cols": cols.config(), "label": label, "sample": cols.sample}),
        ADMIN_JS,
        Value::Object(tables),
        with_manager(functions),
    )
}

/// The records table, bound to a map object when one was picked from the map.
fn records_table(cols: &Cols, bind: Option<&str>) -> Value {
    let mut table = json!({"columns": cols.table()});
    if let (Some(object), false) = (bind, cols.sample) {
        table["object"] = json!(object);
    }
    table
}

fn file(title: &str, intro: &str, config: Value, script: &str, tables: Value, functions: Value) -> String {
    let html = PAGE
        .replace("{{title}}", &escape(title))
        .replace("{{intro}}", &escape(intro))
        .replace("{{script}}", script)
        .replace("{{config}}", &config.to_string().replace("</", "<\\/"));
    appfile::write(&appfile::Parts {
        title: title.into(),
        html,
        steps: json!([]),
        ai_limit: 200,
        tables,
        functions,
        ..Default::default()
    })
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// One shell for every starter: shadcn-style tokens that follow the host's
/// `--untl-*` theme, light and dark, and a body each starter's script fills.
const PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
:root{--background:var(--untl-background,#ffffff);--foreground:var(--untl-text,#1b1a17);--card:var(--untl-surface,#ffffff);--primary:var(--untl-accent,#1c5a43);--primary-foreground:#ffffff;--ground:color-mix(in oklab,var(--foreground) 2.5%,var(--background));--muted:color-mix(in oklab,var(--foreground) 5%,var(--background));--muted-foreground:color-mix(in oklab,var(--foreground) 62%,var(--background));--border:color-mix(in oklab,var(--foreground) 12%,var(--background));--input:color-mix(in oklab,var(--foreground) 18%,var(--background));--ring:color-mix(in oklab,var(--primary) 55%,var(--background));--destructive:#c0392b;--radius:var(--untl-radius,12px);--radius-md:calc(var(--radius) * .7);--font:var(--untl-font,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--background:oklch(.16 .004 286);--foreground:oklch(.96 .003 286);--card:oklch(.2 .005 286);--input:color-mix(in oklab,var(--foreground) 16%,var(--background));--destructive:oklch(.65 .19 25);color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--foreground);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
main{max-width:960px;margin:0 auto;padding:32px 20px 48px;display:grid;grid-template-columns:minmax(0,1fr);gap:20px}
header h1{font-size:24px;line-height:1.2;font-weight:600;letter-spacing:-.02em;margin:0}
header p{margin:6px 0 0;color:var(--muted-foreground)}
h2{font-size:15px;line-height:1.3;font-weight:600;margin:0 0 12px}
.gap{margin-top:28px}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:20px;box-shadow:0 1px 2px rgb(0 0 0 / .04)}
.tabs{display:flex;gap:4px;padding:4px;background:var(--muted);border-radius:var(--radius-md);width:max-content;max-width:100%;overflow-x:auto}
.tabs button{border:0;background:transparent;height:32px}
.tabs button[aria-selected=true]{background:var(--card);box-shadow:0 0 0 1px var(--border),0 1px 2px rgb(0 0 0 / .08)}
.wrap{overflow-x:auto;border:1px solid var(--border);border-radius:var(--radius-md)}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:0 12px;border-bottom:1px solid var(--border);vertical-align:middle;white-space:nowrap}
th{height:40px;font-size:12px;font-weight:500;color:var(--muted-foreground);background:var(--muted)}
td{height:44px}td.w{white-space:normal;min-width:180px}
tbody tr:last-child td{border-bottom:0}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}td.a{text-align:right;width:1%}
.rank{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:999px;background:var(--muted);font-size:12px;font-weight:600}
.rank.top{background:var(--primary);color:var(--primary-foreground)}
.muted{color:var(--muted-foreground)}
a{color:var(--foreground);text-decoration:underline;text-decoration-color:var(--input);text-underline-offset:3px}a:hover{text-decoration-color:var(--foreground)}
.badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border:1px solid var(--border);border-radius:calc(var(--radius) * .5);font-size:12px;font-weight:500}
.empty{padding:24px;border:1px dashed var(--input);border-radius:var(--radius-md);text-align:center}
.empty p{margin:0}.empty .muted{margin:4px 0 16px}
.err{margin:0 0 16px;padding:10px 12px;border-radius:var(--radius-md);color:var(--destructive);background:color-mix(in oklab,var(--destructive) 8%,var(--card))}
.ok{margin:0 0 16px;padding:10px 12px;border-radius:var(--radius-md);background:color-mix(in oklab,var(--primary) 10%,var(--card))}
.diff{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:12px 0;padding:12px;border:1px solid var(--border);border-radius:var(--radius-md);background:var(--muted)}
.diff del{color:var(--destructive)}.diff ins{text-decoration:none;font-weight:600}
button{font:inherit;font-size:14px;font-weight:500;height:36px;padding:0 16px;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--card);color:var(--foreground);cursor:pointer;transition:background-color 150ms ease,transform 100ms ease}
button:hover{background:var(--muted)}button:active{transform:scale(.97)}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
button.primary:hover{background:color-mix(in oklab,var(--primary) 88%,var(--foreground))}
button.sm{height:30px;padding:0 10px;font-size:13px}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:none;border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklab,var(--ring) 45%,transparent)}
form{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));align-items:end}
label{display:grid;gap:6px;font-size:13px;font-weight:500}
label.full{grid-column:1/-1}
input,select,textarea{font:inherit;font-size:14px;height:36px;width:100%;min-width:0;padding:0 12px;border:1px solid var(--input);border-radius:var(--radius-md);background:var(--card);color:var(--foreground)}
textarea{height:72px;padding:8px 12px;resize:vertical}
.bars{display:grid;gap:8px}
.bar{display:grid;grid-template-columns:minmax(90px,160px) 1fr auto;gap:12px;align-items:center;font-size:13px}
.bar span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar i{display:block;height:10px;border-radius:999px;background:var(--primary);min-width:2px}
.bar b{font-weight:500;font-variant-numeric:tabular-nums}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
@media (max-width:480px){main{padding:20px 12px 32px}.card{padding:16px}}
@media (prefers-reduced-motion:reduce){button{transition:none}button:active{transform:none}}
</style>
</head>
<body>
<main>
<header><h1>{{title}}</h1><p>{{intro}}</p></header>
<section class="card" id="body" aria-live="polite"><p class="muted">Loading…</p></section>
</main>
<script>
(function () {
  const cfg = {{config}};
  const root = document.getElementById('body');
  const t = window.untl && window.untl.tables;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const form = (el) => Object.fromEntries(new FormData(el));
  // Rows of the connected list this app is shaped on, when the owner attached it in Studio.
  const listRows = () => { const d = window.untl && window.untl.data; const rows = d && cfg.label && d[cfg.label]; return Array.isArray(rows) ? rows.slice(0, 200) : []; };
  async function copyList(fn, extra) {
    let n = 0;
    for (const row of listRows()) { const input = {...extra}; for (const c of cfg.cols) if (row[c.name] != null) input[c.name] = row[c.name]; await t.call(fn, input); n++; }
    return n;
  }
  if (!t) {
    root.innerHTML = '<p>This app keeps its rows in tables, which open when it is published.</p><p class="muted">Publish it from Studio to try it. The tables and server functions are already declared.</p>';
    return;
  }
  {{script}}
})();
</script>
</body>
</html>
"#;

const HACKATHON_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let data = {submissions: [], scores: []}, tab = 'board', note = '', judgeName = '';
  async function load() {
    try { manager = await probe; const [s, r] = await Promise.all([t.read('submissions'), t.read('scores')]); data = {submissions: s, scores: r}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { await t.call(fn, input); note = done; await load(); } catch (e) { draw(e.message); }
  }
  function ranked() {
    return data.submissions.map((s) => {
      const mine = data.scores.filter((r) => r.submission === s.id);
      const avg = mine.length ? mine.reduce((a, r) => a + r.score, 0) / mine.length : null;
      return {s, n: mine.length, avg};
    }).sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || b.n - a.n);
  }
  function draw(error) {
    const tabs = [['board', 'Leaderboard'], ['submit', 'Submit a project']].concat(manager ? [['judge', 'Judge']] : []);
    let html = '<div class="tabs" role="tablist">' + tabs.map(([k, l]) => '<button role="tab" aria-selected="' + (tab === k) + '" data-tab="' + k + '">' + l + '</button>').join('') + '</div><div class="gap">';
    if (error) html += '<p class="err" role="alert">' + esc(error) + '</p>';
    else if (note) html += '<p class="ok" role="status">' + esc(note) + '</p>';
    note = '';
    if (tab === 'board') {
      const rows = ranked();
      html += rows.length
        ? '<div class="wrap"><table><thead><tr><th>#</th><th>Project</th><th>Team</th><th class="n">Judges</th><th class="n">Average</th></tr></thead><tbody>' +
          rows.map((x, i) => '<tr><td><span class="rank' + (i === 0 && x.avg != null ? ' top' : '') + '">' + (i + 1) + '</span></td><td class="w">' +
            (x.s.link ? '<a href="' + esc(x.s.link) + '" target="_blank" rel="noopener">' + esc(x.s.title) + '</a>' : esc(x.s.title)) +
            '<div class="muted">' + esc(x.s.summary) + '</div></td><td>' + esc(x.s.team) + '</td><td class="n">' + x.n + '</td><td class="n">' + (x.avg == null ? '<span class="muted">Not scored</span>' : x.avg.toFixed(1)) + '</td></tr>').join('') +
          '</tbody></table></div>'
        : '<div class="empty"><p>No projects yet.</p><p class="muted">Share the link so teams can submit' + (manager ? ', or load three sample projects to see the ranking.' : '.') + '</p>' + (manager ? '<button class="primary" id="sample">Load sample projects</button>' : '') + '</div>';
    } else if (tab === 'submit') {
      html += '<form id="submit"><label>Project title<input name="title" required maxlength="120"></label><label>Team<input name="team" required maxlength="120"></label><label class="full">Link to a demo or repo<input name="link" type="url" placeholder="https://"></label><label class="full">What it does<textarea name="summary" maxlength="1000"></textarea></label><button class="primary" type="submit">Submit project</button></form>';
    } else {
      const opts = data.submissions.map((s) => '<option value="' + s.id + '">' + esc(s.title) + ', ' + esc(s.team) + '</option>').join('');
      html += data.submissions.length
        ? '<form id="judge"><label>Your judge name<input name="judge" required maxlength="80" value="' + esc(judgeName) + '"></label><label>Project<select name="submission">' + opts + '</select></label><label>Score, 1 to 10<input name="score" type="number" min="1" max="10" step="1" required></label><label class="full">Note for the team<textarea name="note" maxlength="500"></textarea></label><button class="primary" type="submit">Save score</button></form><p class="muted">Only the organizer can save scores, so nobody can score under a judge\'s name. Scoring a project again replaces that judge\'s earlier score.</p>'
        : '<p class="muted">Nothing to judge yet. Projects show here once teams submit.</p>';
    }
    root.innerHTML = html + '</div>';
    root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; draw(''); }; });
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Three sample projects and five scores loaded.');
    const sub = root.querySelector('#submit'); if (sub) sub.onsubmit = (e) => { e.preventDefault(); tab = 'board'; call('submit', form(e.target), 'Project submitted. It is on the leaderboard.'); };
    const j = root.querySelector('#judge'); if (j) j.onsubmit = (e) => { e.preventDefault(); const f = form(e.target); judgeName = f.judge; call('score', f, 'Score saved.'); };
  }
  load();"#;

const SALES_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let data = {records: [], notes: []}, open = null, note = '';
  const cols = cfg.cols, key = cols[0].name;
  const num = cols.find((c) => c.type === 'number'), group = cols.find((c, i) => i > 0 && c.type === 'text') || cols[0];
  async function load() {
    try { manager = await probe; const [r, n] = await Promise.all([t.read('records'), t.read('notes')]); data = {records: r, notes: n}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { await t.call(fn, input); note = done; await load(); } catch (e) { draw(e.message); }
  }
  const fmt = (v) => typeof v === 'number' ? v.toLocaleString() : esc(v);
  function chart() {
    const sums = {};
    data.records.forEach((r) => { const g = String(r[group.name] ?? 'None'); sums[g] = (sums[g] || 0) + (num ? Number(r[num.name]) || 0 : 1); });
    const rows = Object.entries(sums).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const max = Math.max(1, ...rows.map((x) => x[1]));
    return '<h2>' + esc((num ? num.name.charAt(0).toUpperCase() + num.name.slice(1) : 'Records').replace(/_/g, ' ') + ' by ' + group.name.replace(/_/g, ' ')) + '</h2><div class="bars">' +
      rows.map(([g, v]) => '<div class="bar"><span title="' + esc(g) + '">' + esc(g) + '</span><i style="width:' + (v / max * 100).toFixed(1) + '%"></i><b>' + v.toLocaleString() + '</b></div>').join('') + '</div>';
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    const inputs = cols.map((c) => '<label>' + esc(c.name.replace(/_/g, ' ')) + '<input name="' + c.name + '" type="' + (c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text') + '" step="any"' + (c.name === key ? ' required' : '') + '></label>').join('');
    if (!data.records.length) {
      html += '<div class="empty"><p>No ' + esc(cfg.label) + ' yet.</p><p class="muted">' + (cfg.sample && manager ? 'Load five sample accounts, or add the first record below.' : listRows().length ? 'Copy the rows of the connected list, or add a record below.' : 'Add a record below, or attach the ' + esc(cfg.label) + ' list in Studio to copy its rows. The columns come from your map.') + '</p>' + (cfg.sample && manager ? '<button class="primary" id="sample">Load sample accounts</button>' : (listRows().length ? '<button class="primary" id="copy">Copy ' + listRows().length + ' rows from the ' + esc(cfg.label) + ' list</button>' : '')) + '</div>';
    } else {
      html += chart() + '<h2 class="gap">' + esc(cfg.label) + '</h2><div class="wrap"><table><thead><tr>' + cols.map((c) => '<th' + (c.type === 'number' ? ' class="n"' : '') + '>' + esc(c.name.replace(/_/g, ' ')) + '</th>').join('') + '<th class="n">Notes</th><th></th></tr></thead><tbody>' +
        data.records.map((r) => '<tr>' + cols.map((c) => '<td' + (c.type === 'number' ? ' class="n"' : '') + '>' + fmt(r[c.name]) + '</td>').join('') + '<td class="n">' + data.notes.filter((n) => n.record === r.id).length + '</td><td class="a"><button class="sm" data-open="' + r.id + '">Notes</button></td></tr>').join('') + '</tbody></table></div>';
      const r = data.records.find((x) => x.id === open);
      if (r) html += '<h2 class="gap">Notes on ' + esc(r[key]) + '</h2>' + (data.notes.filter((n) => n.record === r.id).map((n) => '<p>' + esc(n.body) + '</p>').join('') || '<p class="muted">No notes yet.</p>') +
        '<form id="note"><label class="full">Note<textarea name="body" required maxlength="1000" placeholder="What the prospect said, next step, owner"></textarea></label><button class="primary" type="submit">Add note</button></form>';
    }
    html += '<h2 class="gap">Add a record</h2><form id="add">' + inputs + '<button type="submit">Add record</button></form>';
    root.innerHTML = html;
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Five sample accounts loaded.');
    const cp = root.querySelector('#copy'); if (cp) cp.onclick = async () => { cp.disabled = true; cp.textContent = 'Copying…'; try { const n = await copyList('add_record', {}); note = n + ' rows copied.'; await load(); } catch (e) { draw(e.message); } };
    root.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => { open = b.dataset.open; draw(''); }; });
    const n = root.querySelector('#note'); if (n) n.onsubmit = (e) => { e.preventDefault(); call('add_note', {record: open, ...form(e.target)}, 'Note added.'); };
    root.querySelector('#add').onsubmit = (e) => { e.preventDefault(); call('add_record', form(e.target), 'Record added.'); };
  }
  load();"#;

const ADMIN_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let data = {records: [], audit: []}, editing = null, review = null, note = '';
  const cols = cfg.cols, key = cols[0].name;
  const label = (n) => n.replace(/_/g, ' ');
  async function load() {
    try { manager = await probe; const [r, a] = await Promise.all([t.read('records'), t.read('audit')]); data = {records: r, audit: a}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { await t.call(fn, input); note = done; editing = null; review = null; await load(); } catch (e) { draw(e.message); }
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    if (!data.records.length) {
      html += '<div class="empty"><p>No ' + esc(cfg.label) + ' records yet.</p><p class="muted">' + (cfg.sample && manager ? 'Load four sample customers to try a confirmed change.' : listRows().length ? 'Copy the rows of the connected list, or add a record below.' : 'Add a record below, or attach the ' + esc(cfg.label) + ' list in Studio to copy its rows. The columns come from your map.') + '</p>' + (cfg.sample && manager ? '<button class="primary" id="sample">Load sample customers</button>' : (listRows().length ? '<button class="primary" id="copy">Copy ' + listRows().length + ' rows from the ' + esc(cfg.label) + ' list</button>' : '')) + '</div>';
    } else {
      html += '<div class="wrap"><table><thead><tr>' + cols.map((c) => '<th>' + esc(label(c.name)) + '</th>').join('') + '<th></th></tr></thead><tbody>' +
        data.records.map((r) => '<tr>' + cols.map((c) => '<td>' + esc(r[c.name]) + '</td>').join('') + (manager ? '<td class="a"><button class="sm" data-edit="' + r.id + '">Change</button></td>' : '') + '</tr>').join('') + '</tbody></table></div>';
    }
    const r = manager ? data.records.find((x) => x.id === editing) : null;
    if (r && !review) {
      html += '<h2 class="gap">Change ' + esc(r[key]) + '</h2><form id="edit"><label>Field<select name="field">' + cols.map((c) => '<option value="' + c.name + '">' + esc(label(c.name)) + '</option>').join('') + '</select></label><label>New value<input name="value"></label><label class="full">Why<input name="reason" required maxlength="300" placeholder="Customer asked by email, ticket 4182"></label><div class="row"><button class="primary" type="submit">Review change</button><button type="button" id="cancel">Cancel</button></div></form>';
    }
    if (r && review) {
      html += '<h2 class="gap">Confirm this change</h2><div class="diff"><span class="muted">Record</span><span>' + esc(r[key]) + '</span><span class="muted">' + esc(label(review.field)) + '</span><span><del>' + esc(r[review.field] ?? 'empty') + '</del> to <ins>' + esc(review.value || 'empty') + '</ins></span><span class="muted">Why</span><span>' + esc(review.reason) + '</span></div><div class="row"><button class="primary" id="confirm">Confirm change</button><button id="back">Back</button></div>';
    }
    if (manager) html += '<h2 class="gap">Add a record</h2><form id="add">' + cols.map((c) => '<label>' + esc(label(c.name)) + '<input name="' + c.name + '"' + (c.name === key ? ' required' : '') + '></label>').join('') + '<button type="submit">Add record</button></form>';
    const log = data.audit.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    html += '<h2 class="gap">Audit log</h2>' + (log.length
      ? '<div class="wrap"><table><thead><tr><th>When</th><th>Change</th><th>Record</th><th>Before</th><th>After</th><th>Why</th></tr></thead><tbody>' +
        log.map((a) => '<tr><td>' + esc(new Date(a.at).toLocaleString()) + '</td><td>' + (a.action === 'add' ? 'Added' : 'Changed ' + esc(label(a.field))) + '</td><td>' + esc(a.record) + '</td><td>' + esc(a.before) + '</td><td>' + esc(a.after) + '</td><td class="w">' + esc(a.reason) + '</td></tr>').join('') + '</tbody></table></div>'
      : '<p class="muted">No changes yet. Each change made here is listed with its reason.</p>');
    root.innerHTML = html;
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Four sample customers loaded.');
    const cp = root.querySelector('#copy'); if (cp) cp.onclick = async () => { cp.disabled = true; cp.textContent = 'Copying…'; try { const n = await copyList('add_record', {reason: 'Copied from the ' + cfg.label + ' list', at: new Date().toISOString()}); note = n + ' rows copied.'; await load(); } catch (e) { draw(e.message); } };
    root.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => { editing = b.dataset.edit; review = null; draw(''); }; });
    const ed = root.querySelector('#edit'); if (ed) ed.onsubmit = (e) => { e.preventDefault(); review = form(e.target); draw(''); };
    const c = root.querySelector('#cancel'); if (c) c.onclick = () => { editing = null; draw(''); };
    const bk = root.querySelector('#back'); if (bk) bk.onclick = () => { review = null; draw(''); };
    const ok = root.querySelector('#confirm'); if (ok) ok.onclick = () => call('edit_record', {id: editing, ...review, at: new Date().toISOString()}, 'Change saved and added to the audit log.');
    const add = root.querySelector('#add'); if (add) add.onsubmit = (e) => { e.preventDefault(); call('add_record', {...form(e.target), at: new Date().toISOString()}, 'Record added and logged.'); };
  }
  load();"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_starter_is_a_valid_app_file() {
        for s in &STARTERS {
            let (title, file) = build(s.id, None).unwrap();
            assert!(title.starts_with(s.title), "{title}");
            appfile::parse(&file).unwrap();
        }
        assert!(build("nope", None).is_err());
    }

    #[test]
    fn a_picked_object_shapes_the_records_table() {
        let picked = Picked {
            name: "Deals".into(),
            fields: vec![
                PickedField { name: "Account Name".into(), kind: "text".into() },
                PickedField { name: "amount".into(), kind: "number".into() },
                PickedField { name: "id".into(), kind: "text".into() },
                PickedField { name: "owner".into(), kind: "ref".into() },
            ],
        };
        let (title, file) = build("admin-console", Some(&picked)).unwrap();
        assert_eq!(title, "Admin console: Deals");
        let parsed = appfile::parse(&file).unwrap();
        let cols = &parsed.tables["records"]["columns"];
        assert_eq!(cols["account_name"]["type"], "text");
        assert_eq!(cols["amount"]["type"], "number");
        assert_eq!(cols["owner"]["type"], "text");
        assert!(cols.get("id").is_none());
        // Sample rows only fit the starter's own columns.
        assert!(parsed.functions.get("load_sample").is_none());
    }
}
