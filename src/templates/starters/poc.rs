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

pub fn dashboard(title: &str, picked: Option<&Picked>, bind: Option<&str>, prospect: Option<&str>) -> String {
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
        format!("{label}: key numbers, one chart and the rows behind them.")
    } else {
        format!("{label} for {prospect}: key numbers, one chart and the rows behind them.")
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
        DASHBOARD_JS,
        Value::Object(tables),
        with_manager(functions),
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
  if (db.list('requests', {limit: 1}).length) return {loaded: false};
  [['Extra seats for the analytics team', 'Dana', 'Five more seats for the January pilot.', 1200, '2026-12-14T09:30'], ['SSO for the pilot', 'Ravi', 'Okta sign-in before the security review.', 0, '2026-12-15T11:00'], ['Raise API limit', 'Mei', 'Nightly export hits the limit at 02:00.', 300, '2026-12-16T08:15']]
    .forEach(([title, requester, detail, amount, created]) => db.insert('requests', {title, requester, detail, amount, status: 'pending', created}));
  return {loaded: true};
}"},
    });
    let intro = if prospect.is_empty() {
        "Ask for something, follow the status, and see each decision with its reason.".to_owned()
    } else {
        format!("Requests from {prospect}: ask, follow the status, and see each decision with its reason.")
    };
    file(title, &intro, json!({"prospect": prospect}), APPROVAL_JS, tables, with_manager(functions))
}

pub fn integration(title: &str, picked: Option<&Picked>, bind: Option<&str>, prospect: Option<&str>) -> String {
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
        format!("Run {prospect}'s {lower} through a preview of the integration step. Every record is logged, and nothing leaves Untl.")
    };
    file(
        title,
        &intro,
        json!({"cols": cols.config(), "label": label, "sample": cols.sample && object.is_none(), "prospect": prospect, "bound": object.is_some()}),
        INTEGRATION_JS,
        Value::Object(tables),
        with_manager(functions),
    )
}

const DASHBOARD_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let rows = [], total = 0, note = '';
  const cols = cfg.cols, key = cfg.key;
  const nums = cols.filter((c) => c.type === 'number');
  const group = cols.find((c) => c.type === 'text' && c.name !== key) || cols.find((c) => c.name === key) || cols[0];
  const words = (n) => { const s = n.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
  async function load() {
    try { manager = await probe; const out = await t.call('view', {}); rows = out.rows || []; total = out.total || 0; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  function tiles() {
    const items = [['Records', total.toLocaleString()]].concat(nums.slice(0, 2).map((c) => [words(c.name), rows.reduce((a, r) => a + (Number(r[c.name]) || 0), 0).toLocaleString()]));
    return '<div class="tiles">' + items.map(([l, v]) => '<div class="tile"><span class="muted">' + esc(l) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>';
  }
  function chart() {
    const num = nums[0], sums = {};
    rows.forEach((r) => { const g = String(r[group.name] ?? 'None'); sums[g] = (sums[g] || 0) + (num ? Number(r[num.name]) || 0 : 1); });
    const list = Object.entries(sums).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const max = Math.max(1, ...list.map((x) => x[1]));
    return '<h2 class="gap">' + esc((num ? words(num.name) : 'Records') + ' by ' + group.name.replace(/_/g, ' ')) + '</h2><div class="bars">' +
      list.map(([g, v]) => '<div class="bar"><span title="' + esc(g) + '">' + esc(g) + '</span><em class="track"><i style="width:' + (v / max * 100).toFixed(1) + '%"></i></em><b>' + v.toLocaleString() + '</b></div>').join('') + '</div>';
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    if (cfg.prospect) html += '<p class="row"><span class="badge">' + esc(cfg.prospect) + '</span><span class="muted">Only rows for this account show here.</span></p>';
    if (!rows.length) {
      const hidden = !manager && !!(window.untl && window.untl.rowsScoped === true);
      const signIn = window.untl && window.untl.signInAt;
      const hint = hidden
        ? (signIn ? '<a href="' + esc(signIn) + '">Sign in</a> to see your rows.' : 'Nothing here is shared with this link.')
        : (cfg.sample && manager ? 'Load sample usage to see the dashboard.' : 'Rows show here as soon as the connected data has them.');
      html += '<div class="empty"><p>No ' + esc(cfg.label) + ' rows' + (cfg.prospect ? ' for ' + esc(cfg.prospect) : '') + ' yet.</p><p class="muted">' + hint + '</p>' + (cfg.sample && manager ? '<button class="primary" id="sample">Load sample usage</button>' : '') + '</div>';
    } else {
      html += tiles() + chart() + '<h2 class="gap">' + esc(cfg.label) + '</h2><div class="wrap"><table><thead><tr>' + cols.map((c) => '<th' + (c.type === 'number' ? ' class="n"' : '') + '>' + esc(words(c.name)) + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map((r) => '<tr>' + cols.map((c) => '<td' + (c.type === 'number' ? ' class="n"' : '') + '>' + (typeof r[c.name] === 'number' ? r[c.name].toLocaleString() : esc(r[c.name])) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      if (total > rows.length) html += '<p class="muted">Showing ' + rows.length + ' of ' + total.toLocaleString() + ' rows.</p>';
    }
    root.innerHTML = '<style>.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:10px}.tile{display:grid;gap:2px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius-md);min-width:0}.tile span{color:var(--muted-foreground);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile b{font-size:clamp(18px,5vw,22px);font-weight:600;font-variant-numeric:tabular-nums}.track{display:block;height:8px;border-radius:999px;background:var(--muted);overflow:hidden}.track i{display:block;height:100%;border-radius:999px;background:var(--primary);min-width:4px}</style>' + html;
    const s = root.querySelector('#sample'); if (s) s.onclick = async () => { try { await t.call('load_sample', {}); note = 'Sample usage loaded.'; await load(); } catch (e) { draw(e.message); } };
  }
  load();"#;

const APPROVAL_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let data = {requests: [], decisions: []}, tab = 'list', note = '', deciding = null;
  const now = () => new Date().toISOString().slice(0, 16);
  async function load() {
    try { manager = await probe; const [r, d] = await Promise.all([t.read('requests'), t.read('decisions')]); data = {requests: r, decisions: d}; draw(''); }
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
      const hidden = !manager && !!(window.untl && window.untl.rowsScoped === true);
      const signIn = window.untl && window.untl.signInAt;
      const hint = hidden
        ? (signIn ? '<a href="' + esc(signIn) + '">Sign in</a> to see your rows.' : 'Nothing here is shared with this link.')
        : (manager ? 'Load three sample requests, or wait for the first one.' : 'Submit the first one under New request.');
      html += '<div class="empty"><p>No requests yet.</p><p class="muted">' + hint + '</p>' + (hidden ? '' : manager ? '<button class="primary" id="sample">Load sample requests</button>' : '<button class="primary" data-tab="new">New request</button>') + '</div>';
    } else {
      const sorted = data.requests.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
      const decideForm = (r) => '<form id="decide" class="decide"><label>Your name<input name="by" maxlength="80"></label><label class="full">Reason (needed to reject)<textarea name="reason" maxlength="500"></textarea></label><div class="row"><button class="primary" type="submit" name="go" value="approve">Approve</button><button type="submit" name="go" value="reject">Reject</button><button type="button" class="ghost" id="cancel">Cancel</button></div></form>';
      html += '<ul class="reqs">' + sorted.map((r) => {
        const d = data.decisions.find((x) => x.request === r.id);
        const meta = 'From ' + esc(r.requester) + (r.amount == null || r.amount === '' ? '' : ', amount ' + Number(r.amount).toLocaleString());
        return '<li class="req"><div class="req-main"><b>' + esc(r.title) + '</b>' + (r.detail ? '<span class="muted">' + esc(r.detail) + '</span>' : '') + '<span class="muted">' + meta + '</span>' + (d && d.reason ? '<span>Reason: ' + esc(d.reason) + '</span>' : '') + '</div><div class="req-side">' + badge(r.status) + (manager && r.status === 'pending' && deciding !== r.id ? '<button class="sm" data-decide="' + r.id + '">Decide</button>' : '') + '</div>' + (deciding === r.id ? decideForm(r) : '') + '</li>';
      }).join('') + '</ul>';
    }
    root.innerHTML = '<style>.st-approved{border-color:var(--primary)}.st-rejected{color:var(--destructive)}.reqs{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:var(--radius-md)}.req{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:flex-start;padding:12px 14px;border-bottom:1px solid var(--border)}.req:last-child{border-bottom:0}.req-main{display:grid;gap:2px;min-width:0;flex:1 1 200px}.req-main b{font-weight:500}.req-side{display:grid;gap:8px;justify-items:end;flex:none}.decide{flex-basis:100%;padding-top:12px;border-top:1px dashed var(--border)}button.ghost{border-color:transparent;background:transparent}</style>' + html + '</div>';
    root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; draw(''); }; });
    root.querySelectorAll('[data-decide]').forEach((b) => { b.onclick = () => { deciding = b.dataset.decide; draw(''); const f = root.querySelector('#decide input'); if (f) f.focus(); }; });
    const c = root.querySelector('#cancel'); if (c) c.onclick = () => { deciding = null; draw(''); };
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Three sample requests loaded.');
    const n = root.querySelector('#new'); if (n) n.onsubmit = (e) => { e.preventDefault(); tab = 'list'; call('submit_request', form(e.target), 'Request submitted. It waits for a decision.'); };
    const d = root.querySelector('#decide'); if (d) d.onsubmit = (e) => { e.preventDefault(); const go = e.submitter && e.submitter.value; const f = form(e.target); call(go === 'reject' ? 'reject_request' : 'approve_request', {request: deciding, by: f.by, reason: f.reason}, go === 'reject' ? 'Request rejected.' : 'Request approved.'); };
  }
  load();"#;

const INTEGRATION_JS: &str = r#"const probe = t.call('can_manage', {}).then(() => true, () => false); let manager = false;
  let data = {records: [], runs: []}, note = '';
  const cols = cfg.cols, key = cols[0].name;
  const words = (n) => { const s = n.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
  async function load() {
    try { manager = await probe; const [r, l] = await Promise.all([t.read('records'), t.read('runs')]); data = {records: r, runs: l}; draw(''); }
    catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  }
  async function call(fn, input, done) {
    try { const out = await t.call(fn, {...input, at: new Date().toISOString().slice(0, 16)}); note = typeof done === 'function' ? done(out) : done; await load(); } catch (e) { draw(e.message); }
  }
  function draw(error) {
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : note ? '<p class="ok" role="status">' + esc(note) + '</p>' : '';
    note = '';
    html += '<ol class="flow" aria-label="Integration steps"><li><span class="rank">1</span>Read</li><li><span class="rank">2</span>Map</li><li><span class="rank">3</span>Check and send (preview)</li></ol>';
    if (!data.records.length) {
      const hidden = !manager && !!(window.untl && window.untl.rowsScoped === true);
      const signIn = window.untl && window.untl.signInAt;
      const hint = hidden
        ? (signIn ? '<a href="' + esc(signIn) + '">Sign in</a> to see your rows.' : 'Nothing here is shared with this link.')
        : (cfg.sample && manager ? 'Load four sample records, one with a bad email, to see the log.' : cfg.bound ? 'Records show here once the connected data has them.' : 'Add a record below.');
      html += '<div class="empty gap"><p>No ' + esc(cfg.label) + ' yet.</p><p class="muted">' + hint + '</p>' + (cfg.sample && manager ? '<button class="primary" id="sample">Load sample records</button>' : '') + '</div>';
    } else {
      html += '<h2 class="gap">' + esc(cfg.label) + '</h2><div class="wrap"><table><thead><tr>' + cols.map((c) => '<th>' + esc(words(c.name)) + '</th>').join('') + '</tr></thead><tbody>' +
        data.records.slice(0, 50).map((r) => '<tr>' + cols.map((c) => '<td>' + esc(r[c.name]) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
        '<div class="row gap"><button class="primary" id="run">Run the preview</button>' + (manager && data.runs.length ? '<button id="clear">Clear the log</button>' : '') + '</div>';
    }
    if (data.runs.length) {
      const ok = data.runs.filter((r) => r.step === 'Send (preview)' && r.status === 'ok').length, bad = data.runs.filter((r) => r.status === 'failed').length;
      html += '<h2 class="gap">Log</h2><p class="muted">' + ok + ' would be sent, ' + bad + ' failed.</p><div class="wrap"><table><thead><tr><th>Record</th><th>Step</th><th>Status</th><th>Detail</th></tr></thead><tbody>' +
        data.runs.slice(-60).reverse().map((r) => '<tr><td>' + esc(r.record) + '</td><td>' + esc(r.step) + '</td><td><span class="badge' + (r.status === 'failed' ? ' bad' : '') + '">' + esc(r.status === 'ok' ? 'OK' : 'Failed') + '</span></td><td class="w"><code>' + esc(r.detail) + '</code></td></tr>').join('') + '</tbody></table></div>';
    }
    if (!cfg.bound) html += '<h2 class="gap">Add a record</h2><form id="add">' + cols.map((c) => '<label>' + esc(words(c.name)) + '<input name="' + c.name + '" type="' + (c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text') + '" step="any"' + (c.name === key ? ' required' : '') + '></label>').join('') + '<button type="submit">Add record</button></form>';
    root.innerHTML = '<style>.flow{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;list-style:none;margin:0;padding:0;font-size:13px}.flow li{display:flex;gap:8px;align-items:center}.badge.bad{color:var(--destructive)}code{font-size:12px;white-space:pre-wrap;word-break:break-word}</style>' + html;
    const s = root.querySelector('#sample'); if (s) s.onclick = () => call('load_sample', {}, 'Four sample records loaded.');
    const run = root.querySelector('#run'); if (run) run.onclick = () => call('run_preview', {}, (o) => 'Preview done: ' + o.sent + ' would be sent, ' + o.failed + ' failed.');
    const c = root.querySelector('#clear'); if (c) c.onclick = () => call('clear_log', {}, 'Log cleared.');
    const a = root.querySelector('#add'); if (a) a.onsubmit = (e) => { e.preventDefault(); call('add_record', form(e.target), 'Record added.'); };
  }
  load();"#;
