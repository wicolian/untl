//! Proof of concept starters for a sales engineer: a custom dashboard, an
//! approval flow and an integration preview. Each opens with no model call,
//! runs on the vendor's product data (a picked map object when there is one)
//! and declares its actions with plain labels, so usage, the spec export and
//! the actions policy name them the same way.
use super::{Cols, Picked, coerce, columns, file};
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
    &[("account", "text"), ("feature", "text"), ("events", "number"), ("active_users", "number"), ("day", "date")],
);
const INTEGRATION_DEFAULT: (&str, &[(&str, &str)]) = (
    "Prospect records",
    &[("name", "text"), ("email", "text"), ("plan", "text"), ("external_id", "text")],
);

/// A map object name the tables check accepts, so the data table can read the
/// object's rows from the map store instead of keeping a copy.
fn object_name(picked: Option<&Picked>) -> Option<String> {
    let name = picked?.name.trim();
    let ok = name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name.len() <= crate::tables::MAX_NAME
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    ok.then(|| name.to_owned())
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

fn records_table(cols: &Cols, object: Option<&str>) -> Value {
    let mut table = Map::new();
    table.insert("columns".into(), Value::Object(cols.table()));
    if let Some(object) = object {
        table.insert("object".into(), json!(object));
        table.insert("access".into(), json!("read"));
    }
    Value::Object(table)
}

pub fn dashboard(title: &str, picked: Option<&Picked>, prospect: Option<&str>) -> String {
    let (label, cols) = columns(picked, DASHBOARD_DEFAULT);
    let object = object_name(picked);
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
        functions["load_sample"] = json!({"ownerOnly": true, "code": "function (input, db) {
  if (db.list('records', {limit: 1}).length) throw new Error('Sample rows are already loaded.');
  const rows = [['Northwind', 'Reports', 420, 38, '2027-01-04'], ['Northwind', 'Alerts', 160, 21, '2027-01-04'], ['Northwind', 'Exports', 95, 12, '2027-01-05'], ['Northwind', 'Reports', 510, 41, '2027-01-06'], ['Brightline', 'Reports', 300, 25, '2027-01-04'], ['Brightline', 'Alerts', 80, 9, '2027-01-05']];
  rows.forEach(([account, feature, events, active_users, day]) => db.insert('records', {account, feature, events, active_users, day}));
  return {loaded: true};
}"});
    }
    let intro = if prospect.is_empty() {
        format!("{label}: key numbers, one chart and the rows behind them.")
    } else {
        format!("{label} for {prospect}: key numbers, one chart and the rows behind them.")
    };
    file(
        title,
        &intro,
        json!({"cols": cols.config(), "label": label, "sample": cols.sample && object.is_none(), "prospect": prospect, "key": key}),
        DASHBOARD_JS,
        Value::Object(tables),
        functions,
    )
}

pub fn approval(title: &str, prospect: Option<&str>) -> String {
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
  if (db.list('requests', {limit: 1}).length) throw new Error('Sample requests are already loaded.');
  [['Extra seats for the analytics team', 'Dana', 'Five more seats for the January pilot.', 1200, '2027-01-04T09:30'], ['SSO for the pilot', 'Ravi', 'Okta sign-in before the security review.', 0, '2027-01-05T11:00'], ['Raise API limit', 'Mei', 'Nightly export hits the limit at 02:00.', 300, '2027-01-06T08:15']]
    .forEach(([title, requester, detail, amount, created]) => db.insert('requests', {title, requester, detail, amount, status: 'pending', created}));
  return {loaded: true};
}"},
    });
    let intro = if prospect.is_empty() {
        "Ask for something, see its status, and decide with a reason. Every decision is kept.".to_owned()
    } else {
        format!("Requests from {prospect}: ask, see the status, and decide with a reason. Every decision is kept.")
    };
    file(title, &intro, json!({"prospect": prospect}), APPROVAL_JS, tables, functions)
}

pub fn integration(title: &str, picked: Option<&Picked>, prospect: Option<&str>) -> String {
    let (label, cols) = columns(picked, INTEGRATION_DEFAULT);
    let object = object_name(picked);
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
  if (db.list('records', {limit: 1}).length) throw new Error('Sample rows are already loaded.');
  [['Asha Raman', 'asha@northwind.example', 'Enterprise', 'NW-1001'], ['Leo Brandt', 'leo@northwind.example', 'Team', 'NW-1002'], ['Maya Ortiz', 'maya.northwind.example', 'Team', 'NW-1003'], ['', 'ops@northwind.example', 'Starter', 'NW-1004']]
    .forEach(([name, email, plan, external_id]) => db.insert('records', name ? {name, email, plan, external_id} : {name: 'Unnamed', email, plan, external_id}));
  return {loaded: true};
}"});
    }
    let intro = if prospect.is_empty() {
        format!("{label} flowing through a preview of the integration step, with a log of every record.")
    } else {
        format!("{prospect}'s {label} flowing through a preview of the integration step, with a log of every record.")
    };
    file(
        title,
        &intro,
        json!({"cols": cols.config(), "label": label, "sample": cols.sample && object.is_none(), "prospect": prospect, "bound": object.is_some()}),
        INTEGRATION_JS,
        Value::Object(tables),
        functions,
    )
}

const DASHBOARD_JS: &str = r#"let rows = [], total = 0, note = '';
  const cols = cfg.cols, key = cfg.key;
  const nums = cols.filter((c) => c.type === 'number');
  const group = cols.find((c) => c.type === 'text' && c.name !== key) || cols.find((c) => c.name === key) || cols[0];
  const words = (n) => { const s = n.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
  async function load() {
    try { const out = await t.call('view', {}); rows = out.rows || []; total = out.total || 0; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  function tiles() {
    const items = [['Rows', total.toLocaleString()]].concat(nums.slice(0, 3).map((c) => [words(c.name), rows.reduce((a, r) => a + (Number(r[c.name]) || 0), 0).toLocaleString()]));
    return '<div class="tiles">' + items.map(([l, v]) => '<div class="tile"><span class="muted">' + esc(l) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>';
  }
  function chart() {
    const num = nums[0], sums = {};
    rows.forEach((r) => { const g = String(r[group.name] ?? 'None'); sums[g] = (sums[g] || 0) + (num ? Number(r[num.name]) || 0 : 1); });
    const list = Object.entries(sums).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const max = Math.max(1, ...list.map((x) => x[1]));
    return '<h2 class="gap">' + esc((num ? words(num.name) : 'Rows') + ' by ' + group.name.replace(/_/g, ' ')) + '</h2><div class="bars">' +
      list.map(([g, v]) => '<div class="bar"><span title="' + esc(g) + '">' + esc(g) + '</span><i style="width:' + (v / max * 100).toFixed(1) + '%"></i><b>' + v.toLocaleString() + '</b></div>').join('') + '</div>';
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    if (cfg.prospect) html += '<p class="row"><span class="badge">' + esc(cfg.prospect) + '</span><span class="muted">Only rows for this account show here.</span></p>';
    if (!rows.length) {
      html += '<div class="empty"><p>No ' + esc(cfg.label) + ' rows' + (cfg.prospect ? ' for ' + esc(cfg.prospect) : '') + ' yet.</p><p class="muted">' + (cfg.sample ? 'Load sample usage to see the dashboard.' : 'Rows show here as soon as the connected data has them.') + '</p>' + (cfg.sample ? '<button class="primary" id="sample">Load sample usage</button>' : '') + '</div>';
    } else {
      html += tiles() + chart() + '<h2 class="gap">' + esc(cfg.label) + '</h2><div class="wrap"><table><thead><tr>' + cols.map((c) => '<th' + (c.type === 'number' ? ' class="n"' : '') + '>' + esc(words(c.name)) + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map((r) => '<tr>' + cols.map((c) => '<td' + (c.type === 'number' ? ' class="n"' : '') + '>' + (typeof r[c.name] === 'number' ? r[c.name].toLocaleString() : esc(r[c.name])) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      if (total > rows.length) html += '<p class="muted">Showing ' + rows.length + ' of ' + total.toLocaleString() + ' rows.</p>';
    }
    root.innerHTML = '<style>.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}.tile{display:grid;gap:4px;padding:14px;border:1px solid var(--border);border-radius:var(--radius-md)}.tile b{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}</style>' + html;
    const s = root.querySelector('#sample'); if (s) s.onclick = async () => { try { await t.call('load_sample', {}); note = 'Sample usage loaded.'; await load(); } catch (e) { draw(e.message); } };
  }
  load();"#;

const APPROVAL_JS: &str = r#"let data = {requests: [], decisions: []}, tab = 'list', note = '', deciding = null;
  const now = () => new Date().toISOString().slice(0, 16);
  async function load() {
    try { const [r, d] = await Promise.all([t.read('requests'), t.read('decisions')]); data = {requests: r, decisions: d}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { await t.call(fn, {...input, at: now()}); note = done; deciding = null; await load(); } catch (e) { draw(e.message); }
  }
  const badge = (s) => '<span class="badge st-' + esc(s) + '">' + esc(s === 'pending' ? 'Waiting' : s === 'approved' ? 'Approved' : 'Rejected') + '</span>';
  function draw(error) {
    const tabs = [['list', 'Requests'], ['new', 'New request']];
    let html = '<div class="tabs" role="tablist">' + tabs.map(([k, l]) => '<button role="tab" aria-selected="' + (tab === k) + '" data-tab="' + k + '">' + l + '</button>').join('') + '</div><div class="gap">';
    if (error) html += '<p class="err" role="alert">' + esc(error) + '</p>';
    else if (note) html += '<p class="ok" role="status">' + esc(note) + '</p>';
    note = '';
    if (tab === 'new') {
      html += '<form id="new"><label>What do you need<input name="title" required maxlength="120"></label><label>Your name<input name="requester" required maxlength="80"></label><label>Amount, if any<input name="amount" type="number" min="0" step="any"></label><label class="full">Details<textarea name="detail" maxlength="1000"></textarea></label><button class="primary" type="submit">Submit request</button></form>';
    } else if (!data.requests.length) {
      html += '<div class="empty"><p>No requests yet.</p><p class="muted">Submit the first one, or load three sample requests.</p><button class="primary" id="sample">Load sample requests</button></div>';
    } else {
      const sorted = data.requests.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
      html += '<div class="wrap"><table><thead><tr><th>Request</th><th>From</th><th class="n">Amount</th><th>Status</th><th></th></tr></thead><tbody>' +
        sorted.map((r) => { const d = data.decisions.find((x) => x.request === r.id); return '<tr><td class="w">' + esc(r.title) + (r.detail ? '<div class="muted">' + esc(r.detail) + '</div>' : '') + (d && d.reason ? '<div class="muted">Reason: ' + esc(d.reason) + '</div>' : '') + '</td><td>' + esc(r.requester) + '</td><td class="n">' + (r.amount == null ? '' : Number(r.amount).toLocaleString()) + '</td><td>' + badge(r.status) + '</td><td class="a">' + (r.status === 'pending' ? '<button class="sm" data-decide="' + r.id + '">Decide</button>' : '') + '</td></tr>'; }).join('') + '</tbody></table></div>';
      const r = data.requests.find((x) => x.id === deciding);
      if (r) html += '<h2 class="gap">Decide: ' + esc(r.title) + '</h2><form id="decide"><label>Your name<input name="by" maxlength="80"></label><label class="full">Reason (needed to reject)<textarea name="reason" maxlength="500"></textarea></label><div class="row"><button class="primary" type="submit" name="go" value="approve">Approve</button><button type="submit" name="go" value="reject">Reject</button></div></form>';
    }
    root.innerHTML = '<style>.st-approved{border-color:var(--primary)}.st-rejected{color:var(--destructive)}</style>' + html + '</div>';
    root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; draw(''); }; });
    root.querySelectorAll('[data-decide]').forEach((b) => { b.onclick = () => { deciding = b.dataset.decide; draw(''); }; });
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Three sample requests loaded.');
    const n = root.querySelector('#new'); if (n) n.onsubmit = (e) => { e.preventDefault(); tab = 'list'; call('submit_request', form(e.target), 'Request submitted. It waits for a decision.'); };
    const d = root.querySelector('#decide'); if (d) d.onsubmit = (e) => { e.preventDefault(); const go = e.submitter && e.submitter.value; const f = form(e.target); call(go === 'reject' ? 'reject_request' : 'approve_request', {request: deciding, by: f.by, reason: f.reason}, go === 'reject' ? 'Request rejected.' : 'Request approved.'); };
  }
  load();"#;

const INTEGRATION_JS: &str = r#"let data = {records: [], runs: []}, note = '';
  const cols = cfg.cols, key = cols[0].name;
  const words = (n) => { const s = n.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
  async function load() {
    try { const [r, l] = await Promise.all([t.read('records'), t.read('runs')]); data = {records: r, runs: l}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { const out = await t.call(fn, {...input, at: new Date().toISOString().slice(0, 16)}); note = typeof done === 'function' ? done(out) : done; await load(); } catch (e) { draw(e.message); }
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    html += '<div class="flow" aria-label="Integration steps"><span class="badge">Source</span><span class="muted">to</span><span class="badge">Map fields</span><span class="muted">to</span><span class="badge">Check</span><span class="muted">to</span><span class="badge">Target (preview)</span></div>';
    if (!data.records.length) {
      html += '<div class="empty gap"><p>No ' + esc(cfg.label) + ' yet.</p><p class="muted">' + (cfg.sample ? 'Load four sample records, one with a bad email, to see the log.' : cfg.bound ? 'Records show here once the connected data has them.' : 'Add a record below.') + '</p>' + (cfg.sample ? '<button class="primary" id="sample">Load sample records</button>' : '') + '</div>';
    } else {
      html += '<h2 class="gap">' + esc(cfg.label) + '</h2><div class="wrap"><table><thead><tr>' + cols.map((c) => '<th>' + esc(words(c.name)) + '</th>').join('') + '</tr></thead><tbody>' +
        data.records.slice(0, 50).map((r) => '<tr>' + cols.map((c) => '<td>' + esc(r[c.name]) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
        '<div class="row gap"><button class="primary" id="run">Run the preview</button>' + (data.runs.length ? '<button id="clear">Clear the log</button>' : '') + '</div>';
    }
    if (data.runs.length) {
      const ok = data.runs.filter((r) => r.step === 'Send (preview)' && r.status === 'ok').length, bad = data.runs.filter((r) => r.status === 'failed').length;
      html += '<h2 class="gap">Log</h2><p class="muted">' + ok + ' would be sent, ' + bad + ' failed.</p><div class="wrap"><table><thead><tr><th>Record</th><th>Step</th><th>Status</th><th>Detail</th></tr></thead><tbody>' +
        data.runs.slice(-60).reverse().map((r) => '<tr><td>' + esc(r.record) + '</td><td>' + esc(r.step) + '</td><td><span class="badge' + (r.status === 'failed' ? ' bad' : '') + '">' + esc(r.status === 'ok' ? 'OK' : 'Failed') + '</span></td><td class="w"><code>' + esc(r.detail) + '</code></td></tr>').join('') + '</tbody></table></div>';
    }
    if (!cfg.bound) html += '<h2 class="gap">Add a record</h2><form id="add">' + cols.map((c) => '<label>' + esc(words(c.name)) + '<input name="' + c.name + '" type="' + (c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text') + '" step="any"' + (c.name === key ? ' required' : '') + '></label>').join('') + '<button type="submit">Add record</button></form>';
    root.innerHTML = '<style>.flow{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.badge.bad{color:var(--destructive)}code{font-size:12px;white-space:pre-wrap;word-break:break-word}</style>' + html;
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Four sample records loaded.');
    const run = root.querySelector('#run'); if (run) run.onclick = () => call('run_preview', {}, (o) => 'Preview done: ' + o.sent + ' would be sent, ' + o.failed + ' failed.');
    const c = root.querySelector('#clear'); if (c) c.onclick = () => call('clear_log', {}, 'Log cleared.');
    const a = root.querySelector('#add'); if (a) a.onsubmit = (e) => { e.preventDefault(); call('add_record', form(e.target), 'Record added.'); };
  }
  load();"#;
