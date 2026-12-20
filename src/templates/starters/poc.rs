//! Proof of concept starters for a sales engineer: a custom dashboard, an
//! approval flow and an integration preview. Each opens with no model call,
//! runs on the vendor's product data (a picked map object when there is one)
//! and declares its actions with plain labels, so usage, the spec export and
//! the actions policy name them the same way.
use super::{Cols, Picked, StarterDraft, coerce, columns, escape};
use crate::{appfile, builder};
use serde_json::{Map, Value, json};

/// Every action a POC starter declares, by function name, with its label and
/// who may run it. `owner` means the workspace side only, never the prospect.
pub const ACTIONS: &[(&str, &str, &str)] = &[
    ("view", "Open the dashboard", "anyone"),
    ("submit_request", "Submit a request", "anyone"),
    ("approve_request", "Approve a request", "owner"),
    ("reject_request", "Reject a request with a reason", "owner"),
    ("run_preview", "Run the integration preview", "anyone"),
    ("clear_log", "Clear the integration log", "owner"),
    ("load_sample", "Load sample rows", "owner"),
    ("can_manage", "Check owner controls", "owner"),
    ("add_record", "Add a record", "anyone"),
];

/// The label for a function name: a POC action's own label, else the name in words.
pub fn label(name: &str) -> String {
    ACTIONS
        .iter()
        .find(|(n, _, _)| *n == name)
        .map(|(_, l, _)| (*l).to_owned())
        .unwrap_or_else(|| {
            let words = name.replace('_', " ");
            let mut chars = words.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
}

const DASHBOARD_DEFAULT: (&str, &[(&str, &str)]) = (
    "Product usage",
    &[
        ("account", "text"),
        ("account_domain", "text"),
        ("feature", "text"),
        ("events", "number"),
        ("active_users", "number"),
        ("day", "date"),
    ],
);
const INTEGRATION_DEFAULT: (&str, &[(&str, &str)]) = (
    "Prospect records",
    &[("name", "text"), ("email", "text"), ("plan", "text"), ("external_id", "text")],
);

/// The email domain a sample row carries: the prospect's own domain when one
/// was typed (an email or a domain), else the prospect's name plus .example.
fn sample_domain(prospect: &str) -> String {
    let lower = prospect.trim().to_ascii_lowercase();
    if let Some((_, domain)) = lower.split_once('@')
        && domain.contains('.')
    {
        return domain.to_owned();
    }
    let words: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.')
        .collect();
    if words.contains('.') && !words.starts_with('.') && !words.ends_with('.') {
        return words;
    }
    let slug: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if slug.is_empty() {
        "northwind.example".to_owned()
    } else {
        format!("{slug}.example")
    }
}

/// The prospect's name as the page and the server function see it.
fn prospect_name(prospect: Option<&str>) -> String {
    prospect
        .map(|p| p.chars().filter(|c| !c.is_control()).collect::<String>())
        .map(|p| p.trim().chars().take(80).collect())
        .unwrap_or_default()
}

/// A JavaScript string literal for `text` (JSON strings are valid JavaScript).
fn js(text: &str) -> String {
    Value::String(text.to_owned()).to_string().replace("</", "<\\/")
}

/// The column that names the prospect on each row: a column called account,
/// prospect, company or customer, else the first column.
fn prospect_column(cols: &Cols) -> String {
    for want in ["account", "prospect", "company", "customer", "account_name", "company_name"] {
        if cols.list.iter().any(|(n, _)| n == want) {
            return want.to_owned();
        }
    }
    cols.list[0].0.clone()
}

/// Every POC page asks once whether its viewer is the workspace side: only
/// the owner can run this, so a prospect on the share link never sees owner
/// controls that would refuse them.
fn with_manager(mut functions: Value) -> Value {
    functions["can_manage"] = json!({"ownerOnly": true, "code": "function (input, db) { return {owner: true}; }"});
    functions
}

fn records_table(cols: &Cols, object: Option<&str>) -> Value {
    let mut table = Map::new();
    table.insert("columns".into(), Value::Object(cols.table()));
    if let Some(object) = object {
        table.insert("object".into(), json!(object));
        table.insert("access".into(), json!("read"));
    }
    Value::Object(table)
}

/// The dashboard's default row rule. The sample columns carry account_domain;
/// a picked object uses its own domain field, else its email field, so a bound
/// dashboard scopes rows to each person from launch.
fn default_rule(cols: &Cols) -> Value {
    let text = |n: &&(String, String)| n.1 == "text";
    let named = |want: &str| cols.list.iter().filter(text).find(|(n, _)| n == want).map(|(n, _)| n.clone());
    let containing = |part: &str| cols.list.iter().filter(text).find(|(n, _)| n.contains(part)).map(|(n, _)| n.clone());
    if let Some(field) = named("account_domain").or_else(|| containing("domain")) {
        return json!({"kind": "match", "field": field, "by": "domain"});
    }
    if let Some(field) = containing("email") {
        return json!({"kind": "match", "field": field, "by": "email"});
    }
    json!({"kind": "match", "field": "account_domain", "by": "domain"})
}

pub fn dashboard(title: &str, picked: Option<&Picked>, bind: Option<&str>, prospect: Option<&str>) -> StarterDraft {
    let (label, cols) = columns(picked, DASHBOARD_DEFAULT);
    let object = bind.map(str::to_owned);
    let prospect = prospect_name(prospect);
    let key = prospect_column(&cols);
    let mut tables = Map::new();
    tables.insert("records".into(), records_table(&cols, object.as_deref()));
    let mut functions = json!({
        // The server filters to the prospect, so the page never needs the full table.
        "view": {"code": format!("function (input, db) {{
  const want = {p}.toLowerCase();
  const key = {k};
  const rows = db.list('records', {{limit: 500}}).filter((r) => !want || String(r[key] ?? '').toLowerCase() === want);
  return {{rows: rows.slice(0, 200), total: rows.length}};
}}", p = js(&prospect), k = js(&key))},
    });
    if cols.sample && object.is_none() {
        // The sample rows belong to the prospect, so the filtered page shows them.
        let main = if prospect.is_empty() { "Northwind".to_owned() } else { prospect.clone() };
        let main_domain = sample_domain(&main);
        functions["load_sample"] = json!({"ownerOnly": true, "code": format!("function (input, db) {{
  if (db.list('records', {{limit: 1}}).length) return {{loaded: false}};
  const main = {m};
  const rows = [[main, {d}, 'Reports', 420, 38, '2027-01-04'], [main, {d}, 'Alerts', 160, 21, '2027-01-04'], [main, {d}, 'Exports', 95, 12, '2027-01-05'], [main, {d}, 'Reports', 510, 41, '2027-01-06'], ['Brightline', 'brightline.example', 'Reports', 300, 25, '2027-01-04'], ['Brightline', 'brightline.example', 'Alerts', 80, 9, '2027-01-05']];
  rows.forEach(([account, account_domain, feature, events, active_users, day]) => db.insert('records', {{account, account_domain, feature, events, active_users, day}}));
  return {{loaded: true}};
}}", m = js(&main), d = js(&main_domain))});
    }
    let intro = if prospect.is_empty() {
        "Compare totals and see the records behind each number.".to_owned()
    } else {
        format!("Compare totals and review the records for {prospect}.")
    };
    file(
        title,
        &intro,
        json!({
            "cols": cols.config(),
            "label": label,
            "sample": cols.sample && object.is_none(),
            "prospect": prospect,
            "key": key,
            // The starter's default row rule: each person sees rows for their
            // email domain, and the sample rows carry account_domain to match.
            // Launch applies it when the records table is bound to a map object.
            "defaultRule": default_rule(&cols),
        }),
        App::Dashboard,
        Value::Object(tables),
        with_manager(functions),
    )
}

pub fn approval(title: &str, prospect: Option<&str>) -> StarterDraft {
    let prospect = prospect_name(prospect);
    let tables = json!({
        "requests": {"columns": {
            "title": {"type": "text", "required": true},
            "requester": {"type": "text", "required": true},
            "detail": {"type": "text"},
            "amount": {"type": "number"},
            "status": {"type": "text", "required": true},
            "created": {"type": "text", "required": true},
        }},
        "decisions": {"columns": {
            "request": {"type": "ref", "table": "requests", "required": true},
            "decision": {"type": "text", "required": true},
            "reason": {"type": "text"},
            "by": {"type": "text", "required": true},
            "at": {"type": "text", "required": true},
        }},
    });
    let when = "const when = (v) => { const t = String(v || ''); if (!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 30); };";
    let decide = |decision: &str, needs_reason: bool| {
        format!(
            "function (input, db) {{
  {when}
  const r = db.get('requests', input.request);
  if (!r) throw new Error('Choose a request.');
  if (r.status !== 'pending') throw new Error('This request was already decided.');
  const reason = String(input.reason || '').trim().slice(0, 500);
  {check}
  const by = String(input.by || '').trim().slice(0, 80) || 'Reviewer';
  db.update('requests', r.id, {{status: '{decision}'}});
  return db.insert('decisions', {{request: r.id, decision: '{decision}', reason, by, at: when(input.at)}});
}}",
            check = if needs_reason { "if (!reason) throw new Error('Write why you reject this request.');" } else { "" },
        )
    };
    let functions = json!({
        "submit_request": {"code": format!("function (input, db) {{
  {when}
  const title = String(input.title || '').trim().slice(0, 120);
  const requester = String(input.requester || '').trim().slice(0, 80);
  if (!title || !requester) throw new Error('Write what you need and your name.');
  const row = {{title, requester, detail: String(input.detail || '').trim().slice(0, 1000), status: 'pending', created: when(input.at)}};
  if (input.amount !== undefined && input.amount !== '') {{ const n = Number(input.amount); if (!Number.isFinite(n) || n < 0) throw new Error('The amount must be a number.'); row.amount = n; }}
  return db.insert('requests', row);
}}")},
        "approve_request": {"ownerOnly": true, "code": decide("approved", false)},
        "reject_request": {"ownerOnly": true, "code": decide("rejected", true)},
        "load_sample": {"ownerOnly": true, "code": "function (input, db) {
  if (db.list('requests', {limit: 1}).length) return {loaded: false};
  [['Extra seats for the analytics team', 'Dana', 'Five more seats for the January pilot.', 1200, '2026-12-14T09:30'], ['SSO for the pilot', 'Ravi', 'Okta sign-in before the security review.', 0, '2026-12-15T11:00'], ['Raise API limit', 'Mei', 'Nightly export hits the limit at 02:00.', 300, '2026-12-16T08:15']]
    .forEach(([title, requester, detail, amount, created]) => db.insert('requests', {title, requester, detail, amount, status: 'pending', created}));
  return {loaded: true};
}"},
    });
    let intro = if prospect.is_empty() {
        "Ask for something, follow the status, and see each decision with its reason.".to_owned()
    } else {
        format!("Track requests from {prospect} and see why each decision was made.")
    };
    file(title, &intro, json!({"prospect": prospect}), App::Approval, tables, with_manager(functions))
}

pub fn integration(title: &str, picked: Option<&Picked>, bind: Option<&str>, prospect: Option<&str>) -> StarterDraft {
    let (label, cols) = columns(picked, INTEGRATION_DEFAULT);
    let object = bind.map(str::to_owned);
    let prospect = prospect_name(prospect);
    let mut tables = Map::new();
    tables.insert("records".into(), records_table(&cols, object.as_deref()));
    tables.insert(
        "runs".into(),
        json!({"columns": {
            "record": {"type": "text", "required": true},
            "step": {"type": "text", "required": true},
            "status": {"type": "text", "required": true},
            "detail": {"type": "text"},
            "at": {"type": "text", "required": true},
        }}),
    );
    let coerce = coerce(&cols);
    let first = &cols.list[0].0;
    let mut functions = json!({
        // A mocked integration step: read, map, check and a pretend send.
        // Nothing leaves Untl; the log shows what the real step would do.
        "run_preview": {"code": format!("function (input, db) {{
  {coerce}
  const at = when(input.at);
  const rows = db.list('records', {{limit: 50}});
  if (!rows.length) throw new Error('Add or load records first.');
  let sent = 0, failed = 0;
  for (const r of rows) {{
    const name = String(r['{first}'] ?? r.id).slice(0, 120);
    db.insert('runs', {{record: name, step: 'Read', status: 'ok', detail: 'Read from the source', at}});
    const payload = {{}};
    for (const c of cols) if (r[c.name] !== undefined && r[c.name] !== null) payload[c.name] = r[c.name];
    db.insert('runs', {{record: name, step: 'Map', status: 'ok', detail: JSON.stringify(payload).slice(0, 400), at}});
    const missing = cols.filter((c, i) => i === 0 && (payload[c.name] === undefined || payload[c.name] === '')).map((c) => c.name);
    const email = cols.find((c) => c.name.includes('email'));
    const badEmail = email && payload[email.name] && !/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(String(payload[email.name]));
    if (missing.length || badEmail) {{
      failed++;
      db.insert('runs', {{record: name, step: 'Send (preview)', status: 'failed', detail: missing.length ? 'Missing ' + missing.join(', ') : 'The email is not valid', at}});
    }} else {{
      sent++;
      db.insert('runs', {{record: name, step: 'Send (preview)', status: 'ok', detail: 'Would be sent to the target system', at}});
    }}
  }}
  return {{sent, failed}};
}}")},
        "clear_log": {"ownerOnly": true, "code": "function (input, db) {
  const rows = db.list('runs', {limit: 500});
  rows.forEach((r) => db.delete('runs', r.id));
  return {cleared: rows.length};
}"},
    });
    if object.is_none() {
        functions["add_record"] = json!({"code": format!("function (input, db) {{
  {coerce}
  const row = clean(input);
  if (!row['{first}']) throw new Error('Write the {first}.');
  return db.insert('records', row);
}}")});
    }
    if cols.sample && object.is_none() {
        functions["load_sample"] = json!({"ownerOnly": true, "code": "function (input, db) {
  if (db.list('records', {limit: 1}).length) return {loaded: false};
  [['Asha Raman', 'asha@northwind.example', 'Enterprise', 'NW-1001'], ['Leo Brandt', 'leo@northwind.example', 'Team', 'NW-1002'], ['Maya Ortiz', 'maya.northwind.example', 'Team', 'NW-1003'], ['', 'ops@northwind.example', 'Starter', 'NW-1004']]
    .forEach(([name, email, plan, external_id]) => db.insert('records', name ? {name, email, plan, external_id} : {name: 'Unnamed', email, plan, external_id}));
  return {loaded: true};
}"});
    }
    let lower = label.to_lowercase();
    let intro = if prospect.is_empty() {
        format!("Run {lower} through a preview of the integration step. Every record is logged, and nothing leaves Untl.")
    } else {
        format!("Check {prospect}'s {lower} before syncing. No data leaves Untl.")
    };
    file(
        title,
        &intro,
        json!({"cols": cols.config(), "label": label, "sample": cols.sample && object.is_none(), "prospect": prospect, "bound": object.is_some()}),
        App::Integration,
        Value::Object(tables),
        with_manager(functions),
    )
}


enum App {
    Dashboard,
    Approval,
    Integration,
}

impl App {
    fn assets(self) -> (&'static str, &'static str) {
        match self {
            Self::Dashboard => (include_str!("poc/dashboard.tsx"), include_str!("poc/dashboard.html")),
            Self::Approval => (include_str!("poc/approval.tsx"), include_str!("poc/approval.html")),
            Self::Integration => (include_str!("poc/integration.tsx"), include_str!("poc/integration.html")),
        }
    }
}

/// Keep the public settings readable outside the packed script. Both Studio
/// and publish read defaultRule here, including after a Code or chat rebuild.
fn configure(html: &str, config: &Value) -> String {
    let safe = config.to_string().replace('<', r"\u003c");
    html.replacen("</head>", &format!(r#"<script type="application/json" id="untl-poc">{safe}</script></head>"#), 1)
}

fn file(title: &str, intro: &str, mut config: Value, app: App, tables: Value, functions: Value) -> StarterDraft {
    let (source, page) = app.assets();
    config["intro"] = json!(intro);
    let page = page.replacen("<title>POC</title>", &format!("<title>{}</title>{}", escape(title), builder::MARK), 1);
    let parts = appfile::Parts {
        title: title.into(),
        html: configure(&page, &config),
        steps: json!([]),
        ai_limit: 200,
        tables,
        functions,
        ..Default::default()
    };
    let files = json!({
        "src/App.tsx": source,
        "src/Workspace.tsx": include_str!("poc/Workspace.tsx"),
        "src/untl-poc.json": serde_json::to_string_pretty(&config).unwrap(),
    });
    StarterDraft {
        title: title.into(),
        file: appfile::write(&parts),
        source: Some(json!({"files": files}).to_string()),
    }
}

/// Vite inlines the project settings in the compressed bundle on rebuild.
/// Keep only the rule in the public block, never arbitrary project files.
pub(crate) fn configure_rebuild(html: &str, config: &str) -> String {
    let Ok(config) = serde_json::from_str::<Value>(config) else { return html.to_owned() };
    let rule = &config["defaultRule"];
    let public = if rule["kind"] == "match" {
        json!({"defaultRule": {"kind": "match", "field": rule["field"], "by": rule["by"]}})
    } else {
        json!({})
    };
    configure(html, &public)
}
