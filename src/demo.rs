//! A new demo workspace starts on a small sample company, so the business map
//! is not empty on the first visit: two draft apps, two connected lists
//! (Customers and Orders), and one Jira write on the support desk. Shared
//! objects are on for this workspace only: both apps' `customers` tables use
//! one `customer` map object, with the owner's write grant already recorded for
//! each, and each app keeps its own orders. The lists are not linked yet: the
//! guest links Orders.customer to Customers.email on the map. Fixed files and
//! rows only: no model call. Real accounts never get any of it.
use crate::{
    api::{Error, Outcome, owner},
    appfile, context,
    db::Database,
    projects,
    store::{self, Mode},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, header},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// The author of the seeded app versions. The map reads it to label the
/// workspace as sample data.
pub const AUTHOR: &str = "Untl sample";
/// The origin of the seeded list.
const ORIGIN: &str = "Sample company";

pub fn expiry_ms() -> Option<i64> {
    std::env::var("UNTL_DEMO_EXPIRY_MS").ok()?.parse().ok()
}

/// A demo guest: the operator creates it on demo.untl.fyi with a reserved
/// `.invalid` address that no person can own.
pub fn wanted(host: &str, email: &str) -> bool {
    let scope = std::env::var("UNTL_WORKSPACE_SCOPE").ok();
    let hosted = std::env::var("UNTL_NEXUS_HOSTED").as_deref() == Ok("1");
    wanted_in(scope.as_deref(), hosted, host, email)
}

/// The server decides, not the request: the operator gives each hosted
/// workspace its scope (`demo:` only for demo.untl.fyi), so a request to an
/// account sending `Host: demo.untl.fyi` gets nothing. Only a server the
/// operator does not run (a self-host or a local Studio, no scope) still goes
/// by the demo host name.
fn wanted_in(scope: Option<&str>, hosted: bool, host: &str, email: &str) -> bool {
    if !email.ends_with("@demo.invalid") {
        return false;
    }
    match scope.filter(|s| !s.is_empty()) {
        Some(scope) => scope.starts_with("demo:"),
        None => !hosted && host == "demo.untl.fyi",
    }
}

/// True when this owner's workspace holds the seeded sample apps.
pub fn seeded(conn: &Connection, owner: i64) -> Outcome<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_versions v JOIN projects p ON p.id=v.project
          WHERE p.owner=?1 AND v.author IN (?2, ?3))",
        params![owner, AUTHOR, STORY],
        |r| r.get(0),
    )?)
}

/// Seed an empty workspace once. A workspace with any app or list is left alone.
pub fn seed(conn: &Connection, owner: i64, now: i64) -> Outcome<()> {
    let used: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE owner=?1)
             OR EXISTS(SELECT 1 FROM datasets WHERE owner=?1)",
        [owner],
        |r| r.get(0),
    )?;
    if used {
        return Ok(());
    }
    context::save_dataset(conn, owner, customers_list(), now, None)?;
    context::save_dataset(conn, owner, orders_list(), now, None)?;
    store::set_enabled(conn, owner, true, now)?;
    let (desk, _) = projects::new_project(conn, owner, "Support desk", &support_desk(), "Sample company", AUTHOR, now)?;
    let (refunds, _) = projects::new_project(conn, owner, "Refunds", &refunds(), "Sample company", AUTHOR, now + 1)?;
    // The owner's grants, recorded up front so both sample apps work once
    // published: each may read and add customers. The owner can change either
    // on the map.
    for project in [&desk, &refunds] {
        store::grant_draft(conn, owner, project, OBJECT, Mode::Write, now)?;
    }
    // The sample customers go into the object once, for both apps. On a hosted
    // server the records live in the runtime, so the first Load sample rows adds
    // them there instead (and the second app finds them by email).
    let columns = people_tables()["customers"]["columns"].as_object().cloned().unwrap_or_default();
    let rows: Vec<Value> = if crate::cloud::origin().is_none() {
        CUSTOMERS.iter().map(|(name, email, ..)| json!({"name": name, "email": email})).collect()
    } else {
        Vec::new()
    };
    store::seed_object(conn, owner, OBJECT, &columns, &rows, now)?;
    Ok(())
}

/// The map object both sample apps' customers tables use.
const OBJECT: &str = "customer";

const CUSTOMERS: [(&str, &str, &str, &str); 6] = [
    ("Asha Raman", "asha@example.com", "Pro", "Pune"),
    ("Leo Brandt", "leo@example.com", "Team", "Berlin"),
    ("Maya Ortiz", "maya@example.com", "Pro", "Austin"),
    ("Kenji Sato", "kenji@example.com", "Starter", "Osaka"),
    ("Nora Haddad", "nora@example.com", "Team", "Dubai"),
    ("Sam Okafor", "sam@example.com", "Starter", "Lagos"),
];

fn customers_list() -> Value {
    let rows: Vec<Value> = CUSTOMERS
        .iter()
        .map(|(name, email, plan, city)| json!({"name": name, "email": email, "plan": plan, "city": city}))
        .collect();
    json!({
        "name": "Customers", "provider": "csv", "key": "email",
        "description": "Sample customers of Juniper Data, a made-up data pipeline tool.",
        "origin": ORIGIN, "fields": ["name", "email", "plan", "city"], "rows": rows,
    })
}

/// Every order's customer is one of the sample customers' emails, so the
/// guest's first link on the map matches every record.
const ORDERS: [(&str, &str, f64, &str); 6] = [
    ("J-1001", "asha@example.com", 48.0, "2026-12-01"),
    ("J-1002", "leo@example.com", 129.5, "2026-12-03"),
    ("J-1003", "maya@example.com", 22.0, "2026-12-04"),
    ("J-1004", "asha@example.com", 64.0, "2026-12-08"),
    ("J-1005", "nora@example.com", 310.0, "2026-12-11"),
    ("J-1006", "sam@example.com", 18.5, "2026-12-15"),
];

fn orders_list() -> Value {
    let rows: Vec<Value> = ORDERS
        .iter()
        .map(|(number, customer, total, placed)| {
            json!({"number": number, "customer": customer, "total": total, "placed": placed})
        })
        .collect();
    json!({
        "name": "Orders", "provider": "csv", "key": "number",
        "description": "Sample orders of Juniper Data plans. Each customer is a Customers email.",
        "origin": ORIGIN, "fields": ["number", "customer", "total", "placed"], "rows": rows,
    })
}

fn people_tables() -> Value {
    json!({
        "customers": {"object": OBJECT, "columns": {
            "name": {"type": "text", "required": true},
            "email": {"type": "text", "required": true, "unique": true},
        }},
        "orders": {"columns": {
            "number": {"type": "text", "required": true, "unique": true},
            "customer": {"type": "ref", "table": "customers", "required": true},
            "total": {"type": "number", "required": true},
            "placed": {"type": "date"},
        }},
    })
}

/// Server code that fills this app's empty orders table with sample orders.
/// Customers are the shared map object: the ones already there (from the seed
/// or the other app) are reused by email, and only missing ones are added.
fn load_people() -> String {
    let people: Vec<String> = CUSTOMERS.iter().map(|(name, email, ..)| format!("['{name}','{email}']")).collect();
    format!(
        "if (db.list('orders', {{limit: 1}}).length) return {{loaded: false}};
  const known = db.list('customers', {{limit: 500}});
  const people = [{}];
  const c = people.map(([name, email]) => (known.find((k) => k.email === email) || db.insert('customers', {{name, email}})).id);
  const o = [['JS-1041',0,84,'2026-12-02'],['JS-1042',1,212,'2026-12-05'],['JS-1043',2,39,'2026-12-09'],['JS-1044',0,145,'2026-12-12'],['JS-1045',3,64,'2026-12-15']]
    .map(([number, who, total, placed]) => db.insert('orders', {{number, customer: c[who], total, placed}}).id);",
        people.join(",")
    )
}

/// Anyone using a sample app may add a customer to the shared records.
const ADD_CUSTOMER: &str = "function (input, db) {
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim().toLowerCase();
  if (!name || !email) throw new Error('Write a name and an email.');
  return db.insert('customers', {name, email});
}";

fn support_desk() -> String {
    let mut tables = people_tables();
    tables["tickets"] = json!({"columns": {
        "subject": {"type": "text", "required": true},
        "customer": {"type": "ref", "table": "customers", "required": true},
        "order": {"type": "ref", "table": "orders"},
        "status": {"type": "text", "required": true},
        "priority": {"type": "text"},
    }});
    let functions = json!({
        "open_ticket": {"code": "function (input, db) {
  const subject = String(input.subject || '').trim();
  if (!subject) throw new Error('Write what went wrong.');
  if (!db.get('customers', input.customer)) throw new Error('Choose a customer.');
  return db.insert('tickets', {subject, customer: input.customer, order: input.order || null, status: 'open', priority: input.priority || 'normal'});
}"},
        "close_ticket": {"ownerOnly": true, "code": "function (input, db) {
  const t = db.get('tickets', input.id);
  if (!t) throw new Error('Ticket not found.');
  return db.update('tickets', t.id, {status: 'closed'});
}"},
        "add_customer": {"code": ADD_CUSTOMER},
        "load_sample": {"ownerOnly": true, "code": format!("function (input, db) {{
  {}
  db.insert('tickets', {{subject: 'Nightly sync failed after a schema change', customer: c[0], order: o[0], status: 'open', priority: 'high'}});
  db.insert('tickets', {{subject: 'Change the billing address for JS-1042', customer: c[1], order: o[1], status: 'open', priority: 'normal'}});
  db.insert('tickets', {{subject: 'How do I rotate an API key?', customer: c[2], status: 'closed', priority: 'low'}});
  return {{loaded: true}};
}}", load_people())},
    });
    let actions = json!([{
        "name": "escalate", "label": "Escalate to Jira", "tool": "jira.create", "mode": "ask",
        "with": {"project": "=SUP", "summary": "subject", "description": "subject", "issuetype": "=Task"},
    }]);
    file(
        "Support desk",
        "Customer tickets for Juniper Data, linked to the customer and the order.",
        "tickets",
        tables,
        functions,
        actions,
    )
}

fn refunds() -> String {
    let mut tables = people_tables();
    tables["refunds"] = json!({"columns": {
        "order": {"type": "ref", "table": "orders", "required": true},
        "customer": {"type": "ref", "table": "customers", "required": true},
        "amount": {"type": "number", "required": true},
        "reason": {"type": "text"},
        "status": {"type": "text", "required": true},
    }});
    let functions = json!({
        "request_refund": {"code": "function (input, db) {
  const order = db.get('orders', input.order);
  if (!order) throw new Error('Choose an order.');
  const amount = Number(input.amount);
  if (!(amount > 0) || amount > order.total) throw new Error('The refund must be more than 0 and at most the order total.');
  return db.insert('refunds', {order: order.id, customer: order.customer, amount, reason: String(input.reason || ''), status: 'requested'});
}"},
        "approve_refund": {"ownerOnly": true, "code": "function (input, db) {
  const r = db.get('refunds', input.id);
  if (!r) throw new Error('Refund not found.');
  return db.update('refunds', r.id, {status: 'approved'});
}"},
        "add_customer": {"code": ADD_CUSTOMER},
        "load_sample": {"ownerOnly": true, "code": format!("function (input, db) {{
  {}
  db.insert('refunds', {{order: o[0], customer: c[0], amount: 84, reason: 'Charged twice at renewal', status: 'requested'}});
  db.insert('refunds', {{order: o[2], customer: c[2], amount: 12, reason: 'Credit for a sync outage', status: 'approved'}});
  return {{loaded: true}};
}}", load_people())},
    });
    file(
        "Refunds",
        "Refund requests for Juniper Data orders, approved by the owner.",
        "refunds",
        tables,
        functions,
        Value::Null,
    )
}

fn file(title: &str, intro: &str, main: &str, tables: Value, functions: Value, actions: Value) -> String {
    let other = if title == "Refunds" { "Support desk" } else { "Refunds" };
    let config = json!({"main": main, "other": other}).to_string();
    let html = PAGE
        .replace("{{title}}", title)
        .replace("{{intro}}", intro)
        .replace("{{config}}", &config);
    let parts = appfile::Parts {
        title: title.into(),
        html,
        steps: json!([]),
        ai_limit: 200,
        actions,
        tables,
        functions,
        ..Default::default()
    };
    appfile::write(&parts)
}

/// One plain page for both sample apps. In the editor preview it says the
/// tables open when it is published; once published it lists the shared
/// customers and the main table, lets anyone with the link add a customer or a
/// row through a server function, and lets the owner load the sample orders.
const PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
:root{--background:var(--untl-background,#ffffff);--foreground:var(--untl-text,#1b1a17);--card:var(--untl-surface,#ffffff);--primary:var(--untl-accent,#1c5a43);--primary-foreground:#ffffff;--ground:color-mix(in oklab,var(--foreground) 2.5%,var(--background));--muted:color-mix(in oklab,var(--foreground) 5%,var(--background));--muted-foreground:color-mix(in oklab,var(--foreground) 62%,var(--background));--border:color-mix(in oklab,var(--foreground) 12%,var(--background));--input:color-mix(in oklab,var(--foreground) 18%,var(--background));--ring:color-mix(in oklab,var(--primary) 55%,var(--background));--destructive:#c0392b;--radius:var(--untl-radius,12px);--radius-md:calc(var(--radius) * .7);--font:var(--untl-font,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif);--ease-out:cubic-bezier(.23,1,.32,1);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--background:oklch(.16 .004 286);--foreground:oklch(.96 .003 286);--card:oklch(.2 .005 286);--input:color-mix(in oklab,var(--foreground) 16%,var(--background));--destructive:oklch(.65 .19 25);color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--foreground);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
main{max-width:880px;margin:0 auto;padding:32px 20px 48px;display:grid;grid-template-columns:minmax(0,1fr);gap:20px}
header h1{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:24px;line-height:1.2;font-weight:600;letter-spacing:-.02em;margin:0}
header p{margin:6px 0 0;color:var(--muted-foreground)}
h2{display:flex;align-items:center;gap:8px;font-size:15px;line-height:1.3;font-weight:600;letter-spacing:-.01em;margin:0 0 12px}
h2+.wrap,h2+p{margin-top:0}
.gap{margin-top:28px}
.badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border:1px solid var(--border);border-radius:calc(var(--radius) * .5);font-size:12px;font-weight:500;letter-spacing:0;color:var(--muted-foreground);background:var(--card);white-space:nowrap}
.badge.live{border-color:transparent;background:color-mix(in oklab,var(--primary) 12%,var(--card));color:color-mix(in oklab,var(--primary) 80%,var(--foreground))}
.badge.done{border-color:transparent;background:var(--muted)}
@media (prefers-color-scheme:dark){.badge.live{background:color-mix(in oklab,var(--primary) 32%,var(--card));color:color-mix(in oklab,var(--primary) 30%,var(--foreground))}}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:20px;box-shadow:0 1px 2px rgb(0 0 0 / .04)}
.wrap{overflow-x:auto;border:1px solid var(--border);border-radius:var(--radius-md)}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:0 12px;border-bottom:1px solid var(--border);vertical-align:middle;white-space:nowrap}
th{height:40px;font-size:12px;font-weight:500;color:var(--muted-foreground);background:var(--muted)}
td{height:44px}td:first-child{white-space:normal;min-width:160px}
tbody tr:last-child td{border-bottom:0}
@media (hover:hover){tbody tr{transition:background-color 150ms ease}tbody tr:hover{background:color-mix(in oklab,var(--muted) 60%,var(--card))}}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}td.a{text-align:right;width:1%}
.muted{color:var(--muted-foreground)}
.empty{margin-top:28px;padding:24px;border:1px dashed var(--input);border-radius:var(--radius-md);text-align:center}
.empty p{margin:0}.empty .muted{margin:4px 0 16px}
.err{margin:0 0 16px;padding:10px 12px;border-radius:var(--radius-md);color:var(--destructive);background:color-mix(in oklab,var(--destructive) 8%,var(--card))}
button{font:inherit;font-size:14px;font-weight:500;height:36px;padding:0 16px;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--card);color:var(--foreground);box-shadow:0 1px 2px rgb(0 0 0 / .05);cursor:pointer;white-space:nowrap;transition:background-color 150ms ease,transform 160ms var(--ease-out)}
button:hover{background:var(--muted)}
button:active{transform:scale(.97)}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-foreground)}
button.primary:hover{background:color-mix(in oklab,var(--primary) 88%,var(--foreground))}
button.sm{height:30px;padding:0 10px;font-size:13px}
button:focus-visible,input:focus-visible,select:focus-visible{outline:none;border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklab,var(--ring) 45%,transparent)}
form{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));align-items:end;padding-top:16px}
label{display:grid;gap:6px;font-size:13px;font-weight:500;color:var(--foreground)}
input,select{font:inherit;font-size:14px;font-weight:400;height:36px;width:100%;min-width:0;padding:0 12px;border:1px solid var(--input);border-radius:var(--radius-md);background:var(--card);color:var(--foreground);box-shadow:0 1px 2px rgb(0 0 0 / .05);transition:border-color 150ms ease,box-shadow 150ms ease}
select{appearance:none;padding-right:32px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center}
@media (max-width:480px){main{padding:20px 12px 32px}.card{padding:16px}}
@media (prefers-reduced-motion:reduce){button,tbody tr{transition:none}button:active{transform:none}}
</style>
</head>
<body>
<main>
<header><h1>{{title}}<span class="badge">Sample company</span></h1><p>{{intro}}</p></header>
<section class="card" id="body"><p class="muted">Loading…</p></section>
</main>
<script>
(function () {
  const cfg = {{config}};
  const root = document.getElementById('body');
  const t = window.untl && window.untl.tables;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  if (!t) {
    root.innerHTML = '<p>This app keeps its rows in tables, which open when it is published.</p><p class="muted">Publish it from Studio. Its customers are shared with ' + esc(cfg.other) + '; choose Load sample rows to add sample orders.</p>';
    return;
  }
  let data = {};
  async function load() {
    try {
      const names = ['customers', 'orders', cfg.main];
      const rows = await Promise.all(names.map((n) => t.read(n)));
      names.forEach((n, i) => { data[n] = rows[i]; });
      draw('');
    } catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p><button id="again">Try again</button>'; root.querySelector('#again').onclick = load; }
  }
  const status = (v) => '<span class="badge ' + (v === 'open' || v === 'requested' ? 'live' : 'done') + '">' + esc(v) + '</span>';
  const name = (table, id, key) => { const r = (data[table] || []).find((x) => x.id === id); return r ? r[key] : ''; };
  async function call(fn, input) {
    try { await t.call(fn, input); await load(); } catch (e) { draw(e.message); }
  }
  function draw(error) {
    const main = data[cfg.main] || [];
    let html = error ? '<p class="err" role="alert">' + esc(error) + '</p>' : '';
    html += '<h2>Customers<span class="badge">Shared with ' + esc(cfg.other) + '</span></h2>' +
      (data.customers.length ? '<div class="wrap"><table><thead><tr><th>Name</th><th>Email</th></tr></thead><tbody>' +
        data.customers.map((c) => '<tr><td>' + esc(c.name) + '</td><td>' + esc(c.email) + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="muted">No customers yet.</p>');
    if (cfg.main === 'tickets') {
      html += '<form id="customer"><label>Name<input name="name" required maxlength="80"></label><label>Email<input name="email" type="email" required maxlength="120"></label><button>Add customer</button></form>';
    }
    if (!data.orders.length) {
      html += '<div class="empty"><p>No orders yet.</p><p class="muted">Load sample orders and ' + cfg.main + ' to try the app. Only the owner can do this.</p><button class="primary" id="sample">Load sample rows</button></div>';
      root.innerHTML = html;
      root.querySelector('#sample').onclick = () => call('load_sample', {});
      bindCustomer();
      return;
    }
    const customers = data.customers.map((c) => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join('');
    const orders = data.orders.map((o) => '<option value="' + o.id + '">' + esc(o.number) + ', ' + esc(name('customers', o.customer, 'name')) + '</option>').join('');
    if (cfg.main === 'tickets') {
      html += '<h2 class="gap">Tickets</h2><div class="wrap"><table><thead><tr><th>Ticket</th><th>Customer</th><th>Order</th><th>Priority</th><th>Status</th><th></th></tr></thead><tbody>' +
        main.map((r) => '<tr><td>' + esc(r.subject) + '</td><td>' + esc(name('customers', r.customer, 'name')) + '</td><td>' + esc(name('orders', r.order, 'number')) + '</td><td>' + esc(r.priority) + '</td><td>' + status(r.status) + '</td><td class="a">' +
          (r.status === 'open' ? '<button class="sm" data-close="' + r.id + '">Close</button>' : '') + '</td></tr>').join('') +
        '</tbody></table></div><h2 class="gap">Open a ticket</h2><form id="add"><label>Customer<select name="customer">' + customers + '</select></label><label>Order<select name="order"><option value="">None</option>' + orders + '</select></label><label>What went wrong<input name="subject" required maxlength="200"></label><button class="primary">Open ticket</button></form>';
    } else {
      html += '<h2 class="gap">Refunds</h2><div class="wrap"><table><thead><tr><th>Order</th><th>Customer</th><th>Reason</th><th class="n">Amount</th><th>Status</th><th></th></tr></thead><tbody>' +
        main.map((r) => '<tr><td>' + esc(name('orders', r.order, 'number')) + '</td><td>' + esc(name('customers', r.customer, 'name')) + '</td><td>' + esc(r.reason) + '</td><td class="n">$' + esc(r.amount) + '</td><td>' + status(r.status) + '</td><td class="a">' +
          (r.status === 'requested' ? '<button class="sm" data-approve="' + r.id + '">Approve</button>' : '') + '</td></tr>').join('') +
        '</tbody></table></div><h2 class="gap">Request a refund</h2><form id="add"><label>Order<select name="order">' + orders + '</select></label><label>Amount<input name="amount" type="number" min="1" step="1" required></label><label>Reason<input name="reason" maxlength="200"></label><button class="primary">Request refund</button></form>';
    }
    root.innerHTML = html;
    root.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => call('close_ticket', {id: b.dataset.close}); });
    root.querySelectorAll('[data-approve]').forEach((b) => { b.onclick = () => call('approve_refund', {id: b.dataset.approve}); });
    root.querySelector('#add').onsubmit = (ev) => {
      ev.preventDefault();
      const f = Object.fromEntries(new FormData(ev.target));
      call(cfg.main === 'tickets' ? 'open_ticket' : 'request_refund', f);
    };
    bindCustomer();
  }
  function bindCustomer() {
    const form = root.querySelector('#customer');
    if (!form) return;
    form.onsubmit = (ev) => {
      ev.preventDefault();
      call('add_customer', Object.fromEntries(new FormData(ev.target)));
    };
  }
  load();
})();
</script>
</body>
</html>
"#;

// ---------------------------------------------------------------- the POC story
//
// `POST /api/demo/story` turns a new demo workspace into the sales engineer's
// week, with no model call: the sample SaaS map (accounts, contacts, deals,
// tickets, product usage) with two prospects added, two live POCs from the POC
// starters with row rules, a closed POC whose result went to the CRM, usage
// and audit rows, and one identity match waiting for review. The web client
// calls it once, right after `/api/demo` starts the workspace. It runs only in
// a demo workspace, and only once.
//
// It goes through the same publish path as Studio (`apps::publish`), so on the
// hosted service each app deploys to the runtime, its rule is pushed there,
// and its rows are added by the app's own owner functions.

/// The author of the story's drafts. A second call finds them and stops.
pub const STORY: &str = "Untl sample story";
pub const ANA: &str = "ana@northwind.example";
pub const BEN: &str = "ben@globex.example";
const KAI: &str = "kai@brightline.example";
const DAY: i64 = 86_400_000;
const HOUR: i64 = 3_600_000;
/// The map object of the vendor's product usage, read by the Northwind POC.
pub const USAGE: &str = "usage";
const USAGE_FIELDS: &[(&str, &str)] = &[
    ("account", "text"),
    ("domain", "text"),
    ("feature", "text"),
    ("events", "number"),
    ("active_users", "number"),
    ("week", "date"),
];
/// The deal the Northwind POC runs until. It is a seeded record: the demo
/// has no CRM, so Untl never calls one for it.
const NORTHWIND_DEAL: (&str, &str, &str) = ("hubspot:4021", "Northwind usage pilot", "Proposal");
const BRIGHTLINE_DEAL: (&str, &str, &str) = ("hubspot:4007", "Brightline sync pilot", "Closed won");

/// The live story apps whose public link offers the sample people.
pub const IDENTITY_TITLES: [&str; 2] = ["Northwind: usage dashboard", "Globex: approval flow"];
/// The only people a demo link can sign in as: the story's two prospects.
pub const IDENTITY_PEOPLE: [&str; 2] = [ANA, BEN];

/// The sample people this app's public link may sign in as, or None when the
/// app is not a live seeded story app of a demo workspace. Decided from the
/// server's own records: the demo scope, the demo guest owner, the story seed
/// and the story title. Real workspaces, ended apps and every other app never
/// qualify.
pub fn identity_people_in(
    scope: Option<&str>,
    conn: &Connection,
    app: &str,
    now: i64,
) -> Outcome<Option<Vec<&'static str>>> {
    if !scope.is_some_and(|s| s.starts_with("demo:")) {
        return Ok(None);
    }
    let row = conn
        .query_row(
            "SELECT a.title, a.closed, a.deadline, a.snapshot, o.email
               FROM custom_apps a JOIN owners o ON o.id=a.owner WHERE a.id=?1",
            [app],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((title, closed, deadline, snapshot, email)) = row else {
        return Ok(None);
    };
    if closed.is_some() || deadline <= now || !email.ends_with("@demo.invalid") {
        return Ok(None);
    }
    if !IDENTITY_TITLES.contains(&title.as_str()) {
        return Ok(None);
    }
    if crate::apps::share_with(&snapshot).is_some() || crate::apps::sign_in_required(&snapshot) {
        return Ok(None);
    }
    let seeded: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM custom_apps a
           JOIN project_versions v ON v.project=a.project
          WHERE a.id=?1 AND v.author=?2)",
        params![app, STORY],
        |r| r.get(0),
    )?;
    if !seeded {
        return Ok(None);
    }
    Ok(Some(IDENTITY_PEOPLE.to_vec()))
}

/// The email of a live demo session for this app, if the bearer is one. The
/// session is short-lived, belongs to this one app and is marked as demo.
pub fn session_email(
    scope: Option<&str>,
    conn: &Connection,
    app: &str,
    raw: &str,
    now: i64,
) -> Outcome<Option<String>> {
    let digest = Sha256::digest(raw.as_bytes()).to_vec();
    let row: Option<(String, i64)> = conn
        .query_row(
            "SELECT email, expires FROM demo_sessions WHERE digest=?1 AND app=?2 AND demo=1",
            params![digest, app],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((email, expires)) = row else {
        return Ok(None);
    };
    if expires <= now {
        return Ok(None);
    }
    let Some(people) = identity_people_in(scope, conn, app, now)? else {
        return Ok(None);
    };
    if !people.contains(&email.as_str()) {
        return Ok(None);
    }
    Ok(Some(email))
}

const SESSION_MS: i64 = 3_600_000;

/// Check and record in the same write transaction, even for simultaneous opens.
fn record_identity_open(conn: &Connection, app: &str, email: &str, now: i64) -> Outcome<()> {
    let who = format!("Demo: {email}");
    let recent: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM app_activity WHERE app=?1 AND at>?2
         AND json_extract(entry, '$.action')='demo_identity' AND json_extract(entry, '$.caller')=?3)",
        params![app, now - SESSION_MS, who],
        |r| r.get(0),
    )?;
    if recent {
        return Ok(());
    }
    crate::usage::record(conn, app, &who, crate::usage::Kind::Open, "", now)?;
    let entry = json!({
        "at": now, "app": app, "action": "demo_identity", "kind": "open",
        "caller": who, "role": "demo", "text": "Opened the app", "changes": [], "ok": true,
    });
    conn.execute(
        "INSERT INTO app_activity(app,at,entry) VALUES(?1,?2,?3)",
        params![app, now, entry.to_string()],
    )?;
    Ok(())
}

/// Sign in as one fixed sample person on the public link of a live story app
/// in a demo workspace. The server picks the identity from its own records;
/// the request names only one of the two story emails.
async fn demo_identity(
    State(db): State<Database>,
    axum::Extension(scope): axum::Extension<crate::api::WorkspaceScope>,
    Path(token): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::gone());
    }
    let email = body
        .as_object()
        .filter(|m| m.len() == 1)
        .and_then(|m| m.get("email"))
        .and_then(Value::as_str)
        .filter(|e| IDENTITY_PEOPLE.contains(e))
        .ok_or_else(|| Error::bad("Choose one of the sample people."))?
        .to_owned();
    let (app_id, deadline) = db
        .transact(move |conn, now| {
            let row = conn
                .query_row(
                    "SELECT id,deadline,snapshot FROM custom_apps WHERE access=?1 AND closed IS NULL AND deadline>?2",
                    params![token, now],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
                )
                .optional()?
                .ok_or_else(Error::gone)?;
            if crate::apps::share_with(&row.2).is_some() || crate::apps::sign_in_required(&row.2) {
                return Err(Error::gone());
            }
            if identity_people_in(scope.0.as_deref(), conn, &row.0, now)?.is_none() {
                return Err(Error::missing());
            }
            crate::tables::rate(conn, &row.0, "demo_identity", 10, now,
                "Please wait a moment before trying again.")?;
            Ok((row.0, row.1))
        })
        .await?;
    // Keep only the digest, including when the runtime issued the token.
    // The proxy can then authenticate the bearer before sending it upstream.
    let (session, expires) = if crate::cloud::origin().is_some() {
        let issued = crate::cloud::demo_session(&app_id, &email).await?;
        if issued["demo"] != true || issued["email"] != email {
            return Err(Error::internal());
        }
        let token = issued["token"].as_str().ok_or_else(Error::internal)?;
        let expires = issued["expires"].as_i64().ok_or_else(Error::internal)?;
        (token.to_owned(), expires.min(deadline))
    } else {
        (crate::model::token(), deadline)
    };
    let issued = db
        .transact(move |conn, now| {
            let expires = expires.min(now + SESSION_MS);
            if expires <= now {
                return Err(Error::gone());
            }
            conn.execute("DELETE FROM demo_sessions WHERE expires<=?1", [now])?;
            conn.execute(
                "INSERT INTO demo_sessions(digest,app,email,demo,expires) VALUES(?1,?2,?3,1,?4)",
                params![Sha256::digest(session.as_bytes()).to_vec(), app_id, email, expires],
            )?;
            record_identity_open(conn, &app_id, &email, now)?;
            Ok(json!({"session": session, "email": email, "demo": true, "expires": expires}))
        })
        .await?;
    Ok(Json(issued))
}

/// The usage rows of the two prospects: (account, domain, feature, events, active users, week).
const USAGE_ROWS: &[(&str, &str, &str, i64, i64, &str)] = &[
    ("Northwind", "northwind.example", "Pipelines", 420, 38, "2026-12-07"),
    ("Northwind", "northwind.example", "Alerts", 160, 21, "2026-12-07"),
    ("Northwind", "northwind.example", "Exports", 95, 12, "2026-12-07"),
    ("Northwind", "northwind.example", "Pipelines", 510, 41, "2026-12-14"),
    ("Northwind", "northwind.example", "Alerts", 188, 24, "2026-12-14"),
    ("Northwind", "northwind.example", "Exports", 131, 15, "2026-12-14"),
    ("Globex", "globex.example", "Pipelines", 300, 25, "2026-12-07"),
    ("Globex", "globex.example", "Alerts", 80, 9, "2026-12-07"),
    ("Globex", "globex.example", "Pipelines", 344, 27, "2026-12-14"),
    ("Globex", "globex.example", "Approvals", 62, 7, "2026-12-14"),
];

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/demo/story", post(story))
        .route("/api/try", post(try_start))
        .route("/api/share/{token}/demo-identity", post(demo_identity))
}

/// Tables for the anonymous sandbox a visitor builds in before signing up.
pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS anonymous_workspaces(
            owner INTEGER PRIMARY KEY REFERENCES owners(id), created INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS try_rate(
            bucket TEXT NOT NULL, window INTEGER NOT NULL, n INTEGER NOT NULL,
            PRIMARY KEY(bucket, window));
         CREATE TABLE IF NOT EXISTS demo_sessions(
            digest BLOB PRIMARY KEY, app TEXT NOT NULL, email TEXT NOT NULL,
            demo INTEGER NOT NULL DEFAULT 1, expires INTEGER NOT NULL);",
    )?;
    Ok(())
}

/// Mark a workspace as the short-lived anonymous sandbox. It can build drafts
/// and plans, never publish, and never connect an outside source.
pub fn mark_anonymous(conn: &Connection, owner: i64, now: i64) -> Outcome<()> {
    conn.execute(
        "INSERT OR IGNORE INTO anonymous_workspaces(owner,created) VALUES(?1,?2)",
        params![owner, now],
    )?;
    Ok(())
}

pub fn is_anonymous(conn: &Connection, owner: i64) -> Outcome<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM anonymous_workspaces WHERE owner=?1)",
        [owner],
        |r| r.get(0),
    )?)
}

/// True when the operator marked this invocation as an anonymous sandbox
/// (used only while creating the sandbox workspace).
pub fn anonymous_env() -> bool {
    std::env::var("UNTL_SANDBOX").as_deref() == Ok("1")
}

/// Rate limits for the anonymous builder, per IP and for the whole server.
pub const TRY_IP_LIMIT: i64 = 3;
pub const TRY_IP_WINDOW_SECS: i64 = 3600;
pub const TRY_GLOBAL_LIMIT: i64 = 60;
pub const TRY_GLOBAL_WINDOW_SECS: i64 = 86400;
pub const TRY_TTL_SECONDS: i64 = 86400;

/// What an anonymous sandbox may not do: publish an app or connect an outside
/// source. Returns the plain refusal, or None when the route is allowed.
pub fn anonymous_blocked(method: &str, path: &str) -> Option<Error> {
    let route = path.split('?').next().unwrap_or(path);
    if (route == "/api/apps" || route.starts_with("/api/apps/")) && method != "GET" {
        return Some(Error::new(
            axum::http::StatusCode::FORBIDDEN,
            "Create a free account to publish this app.",
            Some("ACCOUNT_REQUIRED"),
        ));
    }
    const CONNECT: [&str; 22] = [
        "/api/connections",
        "/api/oauth",
        "/api/slack",
        "/api/github",
        "/api/crm",
        "/api/connect",
        "/api/connected",
        "/api/warehouses",
        "/api/hands/",
        "/api/inbound",
        "/api/products",
        "/api/agent",
        "/api/members",
        "/api/invites",
        "/api/workspaces",
        "/api/billing",
        "/api/sso",
        "/api/brand",
        "/api/site",
        "/api/referral",
        "/api/market",
        "/api/standins",
    ];
    if CONNECT.iter().any(|prefix| {
        route == *prefix
            || (prefix.ends_with('/') && route.starts_with(prefix))
            || route.starts_with(&format!("{prefix}/"))
    }) || (method != "GET" && !build_write(route))
    {
        return Some(Error::new(
            axum::http::StatusCode::FORBIDDEN,
            "Create a free account to connect sources.",
            Some("ACCOUNT_REQUIRED"),
        ));
    }
    None
}

/// The only writes an anonymous sandbox may make: build and edit drafts, the
/// AI helpers the builder calls, and signing in or out. Any other write
/// (shared links, reminders, outside sources, agent jobs, GitHub) needs an
/// account, so a new route stays closed until it is listed here. Keep in step
/// with BUILD_WRITES in operator/sandbox.js.
fn build_write(route: &str) -> bool {
    let parts: Vec<&str> = route.trim_start_matches('/').split('/').collect();
    matches!(
        parts.as_slice(),
        ["api", "try" | "signup" | "login" | "logout"]
            | ["api", "projects"]
            | ["api", "projects", _, "versions" | "restore" | "files"]
            | ["api", "builds"]
            | ["api", "builds", "ask" | "sample"]
            | ["api", "builds", _, "cancel"]
            // Studio builds through AG-UI: start a run and stop it. Following
            // its events is a GET, which is always allowed.
            | ["api", "agui", "run"]
            | ["api", "agui", "runs", _, "cancel"]
            | ["api", "builder", "intent" | "plan"]
            | ["api", "templates", "starter" | "import"]
            | ["api", "plan" | "guide" | "generate" | "datasets" | "skills"]
            | ["api", "datasets" | "skills", _, "remove"]
            | ["api", "steps" | "assist", "preview"]
            | ["api", "map", "layout" | "rename"]
            | ["api", "workspace", "job"]
    ) && parts.iter().all(|p| !p.is_empty())
}

/// The guard check for an anonymous sandbox request: refused routes never
/// reach a handler, even if a client calls them directly.
pub async fn anonymous_gate(
    db: &Database,
    h: &HeaderMap,
    method: &str,
    path: &str,
) -> Option<Error> {
    if !path.starts_with("/api/") {
        return None;
    }
    let headers = h.clone();
    let (method, path) = (method.to_owned(), path.to_owned());
    db.transact(move |conn, _| {
        let Ok(a) = crate::members::access(conn, &headers) else {
            return Ok(None);
        };
        if !is_anonymous(conn, a.workspace)? {
            return Ok(None);
        }
        Ok(anonymous_blocked(&method, &path))
    })
    .await
    .ok()
    .flatten()
}

fn try_take(conn: &Connection, bucket: &str, limit: i64, window_secs: i64, now: i64) -> Outcome<bool> {
    let window = now / 1000 / window_secs;
    let current: Option<i64> = conn
        .query_row(
            "SELECT n FROM try_rate WHERE bucket=?1 AND window=?2",
            params![bucket, window],
            |r| r.get(0),
        )
        .optional()?;
    if current.unwrap_or(0) >= limit {
        return Ok(false);
    }
    conn.execute(
        "INSERT INTO try_rate(bucket,window,n) VALUES(?1,?2,1)
         ON CONFLICT(bucket,window) DO UPDATE SET n=n+1",
        params![bucket, window],
    )?;
    Ok(true)
}

/// One CIDR entry of `UNTL_TRUSTED_PROXIES`.
#[derive(Clone, Copy)]
struct Cidr {
    addr: std::net::IpAddr,
    bits: u8,
}

impl Cidr {
    fn parse(raw: &str) -> Option<Cidr> {
        let raw = raw.trim();
        if raw.is_empty() {
            return None;
        }
        let (addr, bits) = match raw.split_once('/') {
            Some((addr, bits)) => (addr.parse::<std::net::IpAddr>().ok()?, bits.parse::<u8>().ok()?),
            None => {
                let addr = raw.parse::<std::net::IpAddr>().ok()?;
                let bits = if addr.is_ipv4() { 32 } else { 128 };
                (addr, bits)
            }
        };
        let max = if addr.is_ipv4() { 32 } else { 128 };
        (bits <= max).then_some(Cidr { addr, bits })
    }

    fn contains(&self, ip: std::net::IpAddr) -> bool {
        use std::net::IpAddr;
        match (self.addr, ip) {
            (IpAddr::V4(net), IpAddr::V4(ip)) => {
                let mask = if self.bits == 0 { 0 } else { u32::MAX << (32 - u32::from(self.bits)) };
                (u32::from(net) & mask) == (u32::from(ip) & mask)
            }
            (IpAddr::V6(net), IpAddr::V6(ip)) => {
                let mask = if self.bits == 0 { 0 } else { u128::MAX << (128 - u32::from(self.bits)) };
                (u128::from(net) & mask) == (u128::from(ip) & mask)
            }
            (IpAddr::V4(_), IpAddr::V6(v6)) => {
                v6.to_ipv4_mapped().is_some_and(|v4| self.contains(IpAddr::V4(v4)))
            }
            (IpAddr::V6(_), IpAddr::V4(_)) => false,
        }
    }
}

fn trusted_proxies_from(raw: Option<&str>) -> Vec<Cidr> {
    raw.unwrap_or("")
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter_map(Cidr::parse)
        .collect()
}

fn trusted_proxies() -> Vec<Cidr> {
    trusted_proxies_from(std::env::var("UNTL_TRUSTED_PROXIES").ok().as_deref())
}

/// The address `/api/try` rate-limits by. The socket peer is used unless
/// `UNTL_TRUSTED_PROXIES` names it, in which case `x-forwarded-for` is read
/// from the right: the first hop that is not itself a trusted proxy. A client
/// can add hops on the left, never on the right of the proxy's entry.
fn client_ip(peer: Option<std::net::IpAddr>, headers: &HeaderMap, trusted: &[Cidr]) -> String {
    let Some(peer) = peer else {
        return "local".to_owned();
    };
    if !trusted.iter().any(|cidr| cidr.contains(peer)) {
        return peer.to_string();
    }
    if let Some(value) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        let hops: Vec<std::net::IpAddr> = value
            .split(',')
            .filter_map(|hop| hop.trim().parse::<std::net::IpAddr>().ok())
            .collect();
        if let Some(ip) = hops
            .iter()
            .rev()
            .find(|ip| !trusted.iter().any(|cidr| cidr.contains(**ip)))
        {
            return ip.to_string();
        }
        if let Some(ip) = hops.first() {
            return ip.to_string();
        }
    }
    peer.to_string()
}

/// Start an anonymous, 24-hour sandbox workspace on a local or self-hosted
/// server. The hosted operator starts the same kind of workspace through
/// `/api/try` and reuses the demo scope machinery.
async fn try_start(
    State(db): State<Database>,
    req: axum::extract::Request,
) -> Outcome<axum::response::Response> {
    if std::env::var("UNTL_NEXUS_HOSTED").as_deref() == Ok("1") {
        return Err(Error::missing());
    }
    let peer = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|info| info.0.ip());
    let h = req.headers().clone();
    let ip = client_ip(peer, &h, &trusted_proxies());
    let key = crate::model::token();
    let digest = {
        use sha2::{Digest, Sha256};
        Sha256::digest(key.as_bytes()).to_vec()
    };
    let email = format!("try-{}@demo.invalid", crate::model::token());
    let body = db
        .transact(move |conn, now| {
            let owners: i64 = conn.query_row("SELECT COUNT(*) FROM owners", [], |r| r.get(0))?;
            // A preview never takes the first-account place: with sign-up set
            // to "first", the server owner must still be able to sign up.
            if !crate::api::signup_allowed(owners.max(1), &email) {
                return Err(Error::new(
                    axum::http::StatusCode::FORBIDDEN,
                    "Sign-up is closed on this server. Ask the server owner to set UNTL_SIGNUP_DOMAINS or UNTL_SIGNUP=open.",
                    Some("SIGNUP_CLOSED"),
                ));
            }
            if !try_take(conn, &format!("ip:{ip}"), TRY_IP_LIMIT, TRY_IP_WINDOW_SECS, now)? {
                return Err(Error::new(
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    "You have reached the limit of free previews for now. Create an account to keep building.",
                    Some("sandbox_rate_ip"),
                ));
            }
            if !try_take(conn, "global", TRY_GLOBAL_LIMIT, TRY_GLOBAL_WINDOW_SECS, now)? {
                return Err(Error::new(
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    "Free previews are at capacity today. Create an account to keep building.",
                    Some("sandbox_rate_global"),
                ));
            }
            conn.execute(
                "INSERT INTO owners(name,email,hash) VALUES('Guest',?1,'!guest')",
                [&email],
            )?;
            let owner = conn.last_insert_rowid();
            crate::store::start_workspace(conn, owner, now)?;
            mark_anonymous(conn, owner, now)?;
            conn.execute(
                "INSERT INTO sessions(digest,owner,expires) VALUES(?1,?2,?3)",
                params![digest, owner, now + TRY_TTL_SECONDS * 1000],
            )?;
            let mut state = crate::db::state(conn, owner)?;
            state["sandbox"] = json!(true);
            crate::members::personal(conn, owner, owner, state)
        })
        .await?;
    Ok(crate::api::sign_in_cookie(&h, &key, body))
}

/// One app of the story, planned in the first transaction and launched after.
struct Planned {
    project: String,
    title: String,
    file: String,
    deadline: i64,
}

struct Plan {
    user: i64,
    dashboard: Planned,
    approval: Planned,
    closed: Planned,
    game: Planned,
}

/// True when the story was already added to this workspace.
fn storied(conn: &Connection, owner: i64) -> Outcome<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_versions v JOIN projects p ON p.id=v.project
          WHERE p.owner=?1 AND v.author=?2)",
        params![owner, STORY],
        |r| r.get(0),
    )?)
}

/// The three sales POCs. The sample game appears with them in /api/context.
fn story_apps(conn: &Connection, owner: i64) -> Outcome<Value> {
    let mut q = conn.prepare(
        "SELECT DISTINCT a.id, a.title, a.closed IS NOT NULL FROM custom_apps a
          JOIN project_versions v ON v.project=a.project
         WHERE a.owner=?1 AND v.author=?2 ORDER BY a.created",
    )?;
    let apps = q
        .query_map(params![owner, STORY], |r| {
            Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "closed": r.get::<_, bool>(2)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"ready": true, "apps": apps}))
}

async fn story(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Outcome<Json<Value>> {
    let host = h
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    // The viewer's clock decides what "today" means for the app that ends today.
    let tz_offset = body.get("tzOffset").and_then(Value::as_i64).unwrap_or(0);
    let planned = db
        .transact(move |conn, now| {
            let user = owner(conn, &h)?;
            let email: String = conn.query_row("SELECT email FROM owners WHERE id=?1", [user], |r| r.get(0))?;
            // Real accounts never get the story, and never learn the route exists.
            if !wanted(&host, &email) {
                return Err(Error::missing());
            }
            if storied(conn, user)? {
                return Ok(Err(story_apps(conn, user)?));
            }
            Ok(Ok(plan(conn, user, now, tz_offset)?))
        })
        .await?;
    let plan = match planned {
        Ok(plan) => plan,
        Err(ready) => return Ok(Json(ready)),
    };
    let user = plan.user;

    // The apps are independent: launch and set up each one at once, so
    // the hosted runtime deploys and actions overlap instead of adding up.
    let (dashboard, approval, closed, (game, _)) = tokio::try_join!(
        setup_dashboard(&db, user, &plan.dashboard),
        setup_approval(&db, user, &plan.approval),
        setup_closed(&db, user, &plan.closed),
        launch(&db, user, &plan.game, None),
    )?;

    let ids = (dashboard, approval, closed.clone());
    db.transact(move |conn, now| {
        // Home sorts by project update, falling back to app creation. Keep
        // the three sales POCs first on both reads, until someone edits the game.
        conn.execute("UPDATE projects SET updated=created WHERE owner=?1 AND app=?2", params![user, game])?;
        conn.execute("UPDATE custom_apps SET created=?1 WHERE owner=?2 AND id=?3", params![now - 10 * DAY, user, game])?;
        backfill(conn, user, &ids, now)
    }).await?;
    crate::apps::status(&db, user, closed.clone(), true).await?;
    let key = closed.clone();
    db.transact(move |conn, now| {
        // The close is a day ago in the story, after eight days of use.
        conn.execute(
            "UPDATE custom_apps SET closed=?1 WHERE id=?2 AND owner=?3",
            params![now - DAY, key, user],
        )?;
        let usage = crate::usage::summary(conn, &key)?;
        let title: String = conn.query_row("SELECT title FROM custom_apps WHERE id=?1", [&key], |r| r.get(0))?;
        let (deal, name, stage) = BRIGHTLINE_DEAL;
        conn.execute(
            "INSERT INTO crm_app_deals(app,owner,deal,name,stage,checked,outcome,ended) VALUES(?1,?2,?3,?4,?5,?6,'won',?7)
             ON CONFLICT(app) DO NOTHING",
            params![key, user, deal, name, stage, now - DAY, now - DAY],
        )?;
        let note = crate::crm::note_text(&title, false, &usage, Some("Brightline signed for the sync add-on."));
        conn.execute(
            "INSERT INTO crm_results(owner,app,title,deal,name,stage,outcome,usage,pushed,at) VALUES(?1,?2,?3,?4,?5,?6,'won',?7,?8,?9)",
            params![user, key, title, deal, name, stage, usage.to_string(), note, now - DAY + HOUR],
        )?;
        story_apps(conn, user)
    })
    .await
    .map(Json)
}

/// The first transaction: lists, the usage object, the identity review and
/// the drafts. Nothing here calls out.
fn plan(conn: &Connection, user: i64, now: i64, tz_offset: i64) -> Outcome<Plan> {
    let remote = crate::cloud::origin().is_some();
    // The story replaces the sample company's two drafts so Your apps lists
    // the tour apps and the sample game.
    let seeded: Vec<String> = conn
        .prepare(
            "SELECT DISTINCT p.id FROM projects p JOIN project_versions v ON v.project=p.id
             WHERE p.owner=?1 AND p.app IS NULL AND v.author=?2",
        )?
        .query_map(params![user, AUTHOR], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for project in seeded {
        conn.execute("DELETE FROM project_versions WHERE project=?1", [&project])?;
        conn.execute("DELETE FROM project_messages WHERE project=?1", [&project])?;
        conn.execute("DELETE FROM map_caps WHERE app=?1 AND owner=?2", params![project, user])?;
        conn.execute("DELETE FROM projects WHERE id=?1 AND owner=?2", params![project, user])?;
    }
    saas_map(conn, user, now)?;
    store::set_enabled(conn, user, true, now)?;
    let columns: serde_json::Map<String, Value> = USAGE_FIELDS
        .iter()
        .map(|(f, t)| ((*f).to_owned(), json!({"type": t})))
        .collect();
    let rows: Vec<Value> = if remote {
        Vec::new()
    } else {
        USAGE_ROWS.iter().map(usage_row).collect()
    };
    store::seed_object(conn, user, USAGE, &columns, &rows, now)?;
    match_review(conn, user, now)?;

    let mut starter = crate::templates::poc_file("poc-dashboard", Some((USAGE, USAGE_FIELDS)), None)?;
    retitle(&mut starter, "Northwind: usage dashboard", |parts| {
        if remote {
            // On the hosted service the object's records start in the runtime,
            // added once by this owner function.
            parts.tables["records"]["access"] = json!("write");
            parts.functions["load_sample"] = json!({"ownerOnly": true, "code": usage_loader()});
        }
    })?;
    let dashboard = draft(conn, user, starter, now, now + 23 * HOUR)?;
    store::grant_draft(conn, user, &dashboard.project, USAGE, if remote { Mode::Write } else { Mode::Read }, now)?;

    let mut starter = crate::templates::poc_file("poc-approval", None, Some("Globex"))?;
    retitle(&mut starter, "Globex: approval flow", |parts| {
        parts.functions["load_sample"] = json!({"ownerOnly": true, "code": GLOBEX_REQUESTS});
    })?;
    let approval = draft(conn, user, starter, now + 1, end_of_local_day(now, tz_offset))?;

    let mut starter = crate::templates::poc_file("poc-integration", None, Some("Brightline"))?;
    retitle(&mut starter, "Brightline: sync preview", |_| {})?;
    let closed = draft(conn, user, starter, now + 2, now + 23 * HOUR)?;
    // A sample outside the sales story, with its own empty block_edits table.
    let starter = crate::templates::auroral_basin()?;
    let (project, _) = projects::new_built(
        conn, user, &starter.title, &starter.file, starter.source()?.as_deref(),
        "Opened from the Auroral Basin starter", AUTHOR, now - 10 * DAY,
    )?;
    let game = Planned { project, title: starter.title, file: starter.file, deadline: expiry_ms().unwrap_or(now + DAY) };
    Ok(Plan { user, dashboard, approval, closed, game })
}

/// A time later today in the viewer's day, a few minutes before local midnight.
/// Near midnight it falls back to a moment just before the day turns.
fn end_of_local_day(now: i64, offset_minutes: i64) -> i64 {
    let offset = offset_minutes.clamp(-14 * 60, 14 * 60) * 60_000;
    let local = now - offset;
    let midnight = (local.div_euclid(DAY) + 1) * DAY + offset;
    let room = midnight - now;
    if room > 60_000 {
        (midnight - 5 * 60_000).max(now + 60_000)
    } else {
        now + (room / 2).max(1_000)
    }
}

fn draft(conn: &Connection, user: i64, starter: crate::templates::StarterDraft, at: i64, deadline: i64) -> Outcome<Planned> {
    let (project, _) = projects::new_built(
        conn, user, &starter.title, &starter.file, starter.source()?.as_deref(), "Opened from a POC starter", STORY, at,
    )?;
    Ok(Planned { project, title: starter.title, file: starter.file, deadline })
}

/// A starter file with its own title, and any change the story needs.
fn retitle(starter: &mut crate::templates::StarterDraft, to: &str, change: impl FnOnce(&mut appfile::Parts)) -> Outcome<()> {
    let mut parts = appfile::parse(&starter.file)?;
    parts.title = to.into();
    parts.html = parts.html.replacen(&starter.title, to, 1);
    change(&mut parts);
    starter.title = to.into();
    starter.file = appfile::write(&parts);
    Ok(())
}

fn usage_row(r: &(&str, &str, &str, i64, i64, &str)) -> Value {
    let (account, domain, feature, events, active_users, week) = *r;
    json!({"account": account, "domain": domain, "feature": feature, "events": events, "active_users": active_users, "week": week})
}

/// Server code that adds the usage rows to the bound object once.
fn usage_loader() -> String {
    let rows: Vec<String> = USAGE_ROWS.iter().map(|r| usage_row(r).to_string()).collect();
    format!(
        "function (input, db) {{
  if (db.list('records', {{limit: 1}}).length) return {{loaded: false}};
  [{}].forEach((r) => db.insert('records', r));
  return {{loaded: true}};
}}",
        rows.join(",")
    )
}

/// Requests from Globex people (and one from Northwind, which Globex never sees).
const GLOBEX_REQUESTS: &str = "function (input, db) {
  if (db.list('requests', {limit: 1}).length) return {loaded: false};
  [['Single sign-on for 40 analysts', 'ben@globex.example', 'Okta sign-in before the January rollout.', 0, '2026-12-17T09:30'],
   ['Raise the export limit to 5 GB', 'ben@globex.example', 'The finance export stops at 2 GB.', 300, '2026-12-17T14:10'],
   ['Sandbox workspace for QA', 'mia@globex.example', 'A copy of the pilot data for testing.', 0, '2026-12-18T11:00'],
   ['Weekly digest for the ops team', 'ana@northwind.example', 'A Monday email with last week\\'s runs.', 0, '2026-12-18T16:45']]
    .forEach(([title, requester, detail, amount, created]) => db.insert('requests', {title, requester, detail, amount, status: 'pending', created}));
  return {loaded: true};
}";

/// The sample SaaS map with the story's prospects added, linked by account.
fn saas_map(conn: &Connection, user: i64, now: i64) -> Outcome<()> {
    let mut lists = crate::sources::sample_lists();
    let add = |list: &mut Value, rows: Vec<Value>| {
        if let Some(all) = list["rows"].as_array_mut() {
            all.extend(rows);
        }
    };
    for list in lists.iter_mut() {
        match list["name"].as_str() {
            Some("Account") => add(list, vec![
                json!({"id": "ACC-1009", "name": "Northwind", "industry": "Wholesale", "region": "East", "employees": 420, "owner": "Dana Reyes", "arr_usd": 0, "health": "Prospect"}),
                json!({"id": "ACC-1010", "name": "Globex", "industry": "Energy", "region": "South", "employees": 1600, "owner": "Dana Reyes", "arr_usd": 0, "health": "Prospect"}),
                json!({"id": "ACC-1011", "name": "Brightline", "industry": "Software", "region": "West", "employees": 140, "owner": "Dana Reyes", "arr_usd": 36000, "health": "Good"}),
            ]),
            Some("Contact") => add(list, vec![
                json!({"id": "CON-2017", "account_id": "ACC-1009", "name": "Ana Silva", "title": "Head of Data", "email": ANA, "phone": "+1-555-0410", "last_touch": "2026-12-18"}),
                json!({"id": "CON-2018", "account_id": "ACC-1010", "name": "Ben Okoro", "title": "IT Manager", "email": BEN, "phone": "+1-555-0420", "last_touch": "2026-12-17"}),
                json!({"id": "CON-2019", "account_id": "ACC-1011", "name": "Kai Lindqvist", "title": "CTO", "email": KAI, "phone": "+1-555-0430", "last_touch": "2026-12-12"}),
            ]),
            Some("Deal") => add(list, vec![
                json!({"id": "DEAL-3013", "account_id": "ACC-1009", "name": NORTHWIND_DEAL.1, "stage": NORTHWIND_DEAL.2, "amount_usd": 54000, "close_date": "2027-01-20", "owner": "Dana Reyes", "created_at": "2026-12-01"}),
                json!({"id": "DEAL-3014", "account_id": "ACC-1010", "name": "Globex approvals pilot", "stage": "Discovery", "amount_usd": 88000, "close_date": "2027-02-12", "owner": "Dana Reyes", "created_at": "2026-12-09"}),
                json!({"id": "DEAL-3015", "account_id": "ACC-1011", "name": BRIGHTLINE_DEAL.1, "stage": BRIGHTLINE_DEAL.2, "amount_usd": 36000, "close_date": "2026-12-19", "owner": "Dana Reyes", "created_at": "2026-11-28"}),
            ]),
            Some("Product usage") => add(list, vec![
                json!({"id": "USG-5025", "account_id": "ACC-1009", "week": "2026-12-14", "active_users": 41, "sessions": 260, "events": 829, "storage_gb": 3.2}),
                json!({"id": "USG-5026", "account_id": "ACC-1010", "week": "2026-12-14", "active_users": 27, "sessions": 150, "events": 406, "storage_gb": 1.4}),
            ]),
            _ => {}
        }
    }
    let mut ids: Vec<(String, String)> = Vec::new();
    for list in lists {
        let name = list["name"].as_str().unwrap_or_default().to_owned();
        let saved = context::save_dataset(conn, user, list, now, None)?;
        ids.push((name, saved["id"].as_str().unwrap_or_default().to_owned()));
    }
    let id = |name: &str| ids.iter().find(|(n, _)| n == name).map(|(_, i)| i.clone()).unwrap_or_default();
    let accounts = id("Account");
    for from in ["Contact", "Deal", "Ticket", "Product usage"] {
        context::link(
            conn,
            user,
            json!({"fromId": id(from), "fromField": "account_id", "toId": accounts, "toField": "id", "label": "belongs to"}),
        )?;
    }
    // A second list of companies, from a trade show, so the map has one match
    // to review: "NORTHWIND Inc" there is "Northwind" in Account.
    context::save_dataset(
        conn,
        user,
        json!({
            "name": "Trade show companies", "provider": "csv", "key": "badge",
            "description": "Sample data. Companies that visited the booth at a trade show.",
            "origin": ORIGIN, "fields": ["badge", "name", "city", "visited"],
            "rows": [
                {"badge": "TS-01", "name": "NORTHWIND Inc", "city": "Boston", "visited": "2026-11-12"},
                {"badge": "TS-02", "name": "Pinecrest Labs", "city": "Denver", "visited": "2026-11-12"},
                {"badge": "TS-03", "name": "Halvard Robotics", "city": "Austin", "visited": "2026-11-13"},
            ],
        }),
        now,
        None,
    )?;
    Ok(())
}

/// Accept the matches the sample company already holds (the same customer in
/// its Customers list and its customer object), so the review opens on the
/// one pair a person must decide: Northwind and NORTHWIND Inc.
fn match_review(conn: &Connection, user: i64, now: i64) -> Outcome<()> {
    let object = "customer";
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM map_objects WHERE owner=?1 AND name=?2)",
        params![user, object],
        |r| r.get(0),
    )?;
    if !known {
        return Ok(());
    }
    for pair in crate::identity::candidates(conn, user, object)? {
        let (a, b) = (&pair["a"], &pair["b"]);
        let same = a["name"].is_string() && a["name"] == b["name"];
        let sample = [a, b].iter().all(|r| matches!(r["label"].as_str(), Some("customer" | "Customers")));
        if !(same && sample) {
            continue;
        }
        let r = |v: &Value| crate::identity::Ref {
            source: v["source"].as_str().unwrap_or_default().to_owned(),
            id: v["id"].as_str().unwrap_or_default().to_owned(),
        };
        // A pair joined by an earlier accept in this loop is already one record.
        let _ = crate::identity::accept(conn, user, object, &r(a), &r(b), "Untl sample", now);
    }
    Ok(())
}

/// Northwind: the usage dashboard on the product usage object.
async fn setup_dashboard(db: &Database, user: i64, p: &Planned) -> Outcome<String> {
    let rule = json!({"kind": "match", "field": "domain", "by": "domain"});
    let (app, seeded) = launch(db, user, p, Some(&rule)).await?;
    if crate::cloud::origin().is_some() && !seeded {
        // Hosted map records live in the runtime: the app's own owner function
        // adds them. A local workspace seeded them with the map object.
        run(db, user, &app, "load_sample", json!({}), None).await?;
    }
    // Ana opens it twice and runs one action.
    run(db, user, &app, "view", json!({}), Some(ANA)).await?;
    Ok(app)
}

/// Globex: the approval flow, with requests from Globex people.
async fn setup_approval(db: &Database, user: i64, p: &Planned) -> Outcome<String> {
    let rule = json!({"kind": "match", "field": "requester", "by": "domain"});
    let (app, seeded) = launch(db, user, p, Some(&rule)).await?;
    if !seeded {
        run(db, user, &app, "load_sample", json!({}), None).await?;
    }
    run(
        db,
        user,
        &app,
        "submit_request",
        json!({"title": "Audit log export for security review", "requester": BEN, "detail": "Our security team needs a CSV of every approval.", "amount": 0, "at": "2026-12-19T10:20"}),
        Some(BEN),
    )
    .await?;
    if let Some(id) = first_row(db, user, &app, "requests", "title", "Sandbox workspace for QA").await? {
        run(
            db,
            user,
            &app,
            "approve_request",
            json!({"request": id, "by": "Dana Reyes", "at": "2026-12-19T11:05"}),
            None,
        )
        .await?;
    }
    Ok(app)
}

/// Brightline: a POC that ran its course and closed when the deal was won.
async fn setup_closed(db: &Database, user: i64, p: &Planned) -> Outcome<String> {
    let (app, seeded) = launch(db, user, p, None).await?;
    if !seeded {
        run(db, user, &app, "load_sample", json!({}), None).await?;
    }
    run(db, user, &app, "run_preview", json!({"at": "2026-12-11T15:40"}), None).await?;
    Ok(app)
}

/// Launch one story app with its row rule, when it has one, stored and sent
/// with the deploy instead of a second hosted call. Returns the app id and
/// whether publish already ran its own load_sample.
async fn launch(db: &Database, user: i64, p: &Planned, rule: Option<&Value>) -> Outcome<(String, bool)> {
    let parts = crate::appfile::parse(&p.file)?;
    let seeded = crate::apps::own_sample_only(&parts);
    let rule = match rule {
        Some(value) => {
            let schema = crate::tables::schema_from(&parts.tables)?;
            crate::rows::parse_rule(value, &schema)?
        }
        None => None,
    };
    let input: crate::apps::Launch = serde_json::from_value(json!({
        "title": p.title, "html": p.file, "file": p.file, "selection": [],
        "deadline": p.deadline, "project": p.project,
    }))
    .map_err(|_| Error::internal())?;
    let out = crate::apps::publish_with(db, user, input, rule).await?;
    let id = out["id"].as_str().map(str::to_owned).ok_or_else(Error::internal)?;
    Ok((id, seeded))
}

/// Run one function of a story app: as the owner, or as a signed-in outside
/// person. On the hosted service the runtime runs it; the runtime takes only
/// workspace callers from the server, so there a person's call runs as the
/// owner, and the audit log still names the person.
async fn run(db: &Database, user: i64, app: &str, name: &str, input: Value, person: Option<&str>) -> Outcome<()> {
    if crate::cloud::origin().is_some() {
        crate::cloud::owner_call(json!({
            "op": "fn", "id": app, "name": name, "input": input,
            "caller": {"role": "owner", "email": person},
        }))
        .await?;
        return Ok(());
    }
    let (app, name, person) = (app.to_owned(), name.to_owned(), person.map(str::to_owned));
    db.transact(move |conn, now| {
        match person {
            Some(email) => {
                crate::tables::person_call(conn, &app, &email, &name, &json!({"input": input}), now)?;
            }
            None => {
                crate::tables::seed_call(conn, &app, &name, &input, &crate::actions::Caller::legacy(true), now)?;
            }
        }
        let _ = user;
        Ok(())
    })
    .await
}

/// The id of the first row of `table` whose `field` is `value`.
async fn first_row(db: &Database, user: i64, app: &str, table: &str, field: &str, value: &str) -> Outcome<Option<String>> {
    let rows: Value = if crate::cloud::origin().is_some() {
        crate::cloud::owner_call(json!({"op": "table", "id": app, "table": table})).await?["rows"].take()
    } else {
        let (app, table) = (app.to_owned(), table.to_owned());
        db.transact(move |conn, _| {
            let snapshot: String = conn.query_row(
                "SELECT snapshot FROM custom_apps WHERE id=?1 AND owner=?2",
                params![app, user],
                |r| r.get(0),
            )?;
            let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
            let schema = crate::tables::schema_from(&snapshot["tables"])?;
            let scope = store::scope(conn, &app)?;
            Ok(json!(crate::tables::table_rows(conn, &scope, &schema, &table)?))
        })
        .await?
    };
    Ok(rows
        .as_array()
        .and_then(|list| list.iter().find(|r| r[field] == value))
        .and_then(|r| r["id"].as_str())
        .map(str::to_owned))
}

/// Give the story its days: when each app started, who opened it, what they
/// did, and the deal the Northwind POC runs until.
fn backfill(conn: &Connection, user: i64, ids: &(String, String, String), now: i64) -> Outcome<()> {
    use crate::usage::{Kind, record};
    let (dashboard, approval, closed) = ids;
    let started = [(dashboard, now - 2 * DAY), (approval, now - 2 * DAY + HOUR), (closed, now - 9 * DAY)];
    for (app, at) in started {
        conn.execute("UPDATE custom_apps SET created=?1 WHERE id=?2 AND owner=?3", params![at, app, user])?;
    }
    // Every audit line of the seed moves to the story's time, oldest first.
    let mut q = conn.prepare("SELECT id, app FROM app_activity WHERE app IN (?1,?2,?3) ORDER BY id")?;
    let lines = q
        .query_map(params![dashboard, approval, closed], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (n, (id, app)) in lines.iter().enumerate() {
        let base = if app == closed { now - 8 * DAY } else { now - DAY };
        let at = base + n as i64 * 7 * 60_000;
        conn.execute(
            "UPDATE app_activity SET at=?1, entry=json_set(entry, '$.at', ?1) WHERE id=?2",
            params![at, id],
        )?;
    }
    let events: [(&str, &str, Kind, &str, i64); 11] = [
        (dashboard, ANA, Kind::Open, "", now - DAY - 2 * HOUR),
        (dashboard, ANA, Kind::Action, "view", now - DAY - 2 * HOUR + 4 * 60_000),
        (dashboard, ANA, Kind::Open, "", now - 3 * HOUR),
        (approval, BEN, Kind::Open, "", now - DAY + HOUR),
        (approval, BEN, Kind::Action, "submit_request", now - DAY + HOUR + 6 * 60_000),
        (closed, KAI, Kind::Open, "", now - 8 * DAY),
        (closed, KAI, Kind::Action, "run_preview", now - 8 * DAY + 10 * 60_000),
        (closed, KAI, Kind::Open, "", now - 6 * DAY),
        (closed, crate::usage::LINK_VISITOR, Kind::Open, "", now - 5 * DAY),
        (closed, KAI, Kind::Open, "", now - 3 * DAY),
        (closed, KAI, Kind::Action, "add_record", now - 3 * DAY + 5 * 60_000),
    ];
    for (app, who, kind, label, at) in events {
        record(conn, app, who, kind, label, at)?;
    }
    let (deal, name, stage) = NORTHWIND_DEAL;
    // Checked "now" for the whole demo day: the seeded deal is never sent to a CRM.
    conn.execute(
        "INSERT INTO crm_app_deals(app,owner,deal,name,stage,checked) VALUES(?1,?2,?3,?4,?5,?6)
         ON CONFLICT(app) DO NOTHING",
        params![dashboard, user, deal, name, stage, now + DAY],
    )?;
    Ok(())
}

#[cfg(test)]
mod story_tests {
    use crate::{api::router, db::Database, model::token};
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, header},
    };
    use serde_json::{Value, json};
    use std::path::PathBuf;
    use tower::ServiceExt;

    struct Fixture {
        path: PathBuf,
        app: Router,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        }
    }

    async fn call(app: &Router, host: &str, cookie: &str, path: &str, body: Value) -> (u16, Value, Option<String>) {
        let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
            .header("host", host)
            .header("origin", format!("https://{host}"))
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, cookie);
        let res = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let code = res.status().as_u16();
        let set = res.headers().get(header::SET_COOKIE).map(|v| v.to_str().unwrap().split(';').next().unwrap().to_owned());
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null), set)
    }

    /// The server's scope decides, never the Host header: an account server
    /// that is sent `Host: demo.untl.fyi` gives no demo seed or story.
    #[test]
    fn an_account_server_ignores_a_demo_host_header() {
        let guest = "a1b2c3@demo.invalid";
        assert!(!super::wanted_in(Some("account:abc"), true, "demo.untl.fyi", guest));
        assert!(!super::wanted_in(None, true, "demo.untl.fyi", guest));
        assert!(super::wanted_in(Some("demo:abc"), true, "app.untl.fyi", guest));
        assert!(!super::wanted_in(Some("demo:abc"), true, "demo.untl.fyi", "owner@example.test"));
    }

    async fn signup(app: &Router, host: &str, email: &str) -> String {
        let (code, out, cookie) =
            call(app, host, "", "/api/signup", json!({"name": "Guest", "email": email, "password": "test-password"})).await;
        assert_eq!(code, 200, "{out}");
        cookie.unwrap()
    }

    fn rows<'a>(out: &'a Value, table: &str) -> &'a Vec<Value> {
        out["tables"][table]["rows"].as_array().unwrap()
    }

    #[tokio::test]
    async fn a_new_demo_workspace_tells_the_poc_story_and_each_prospect_sees_only_their_rows() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db, path.with_extension("dist")), path };
        let demo = "demo.untl.fyi";
        let guest = signup(&f.app, demo, "s7t8u9@demo.invalid").await;
        let (code, out, _) = call(&f.app, demo, &guest, "/api/demo/story", json!({})).await;
        assert_eq!(code, 200, "{out}");
        let apps = out["apps"].as_array().unwrap();
        let id = |title: &str| {
            apps.iter().find(|a| a["title"] == title).unwrap_or_else(|| panic!("{title} in {out}"))["id"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let (dashboard, approval, closed) =
            (id("Northwind: usage dashboard"), id("Globex: approval flow"), id("Brightline: sync preview"));
        assert!(apps.iter().any(|a| a["title"] == "Brightline: sync preview" && a["closed"] == true));

        // Both POCs run, with their rules.
        let (_, rule, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}/rows"), Value::Null).await;
        assert_eq!((rule["rule"]["field"].as_str(), rule["rule"]["by"].as_str()), (Some("domain"), Some("domain")), "{rule}");
        let (_, rule, _) = call(&f.app, demo, &guest, &format!("/api/apps/{approval}/rows"), Value::Null).await;
        assert_eq!((rule["rule"]["field"].as_str(), rule["rule"]["by"].as_str()), (Some("requester"), Some("domain")), "{rule}");

        // View as: Ana sees only Northwind usage, Ben only Globex usage.
        let view = |app: String, email: &'static str| {
            let app_router = f.app.clone();
            let guest = guest.clone();
            async move { call(&app_router, demo, &guest, &format!("/api/apps/{app}/view-as"), json!({"email": email})).await }
        };
        let (code, ana, _) = view(dashboard.clone(), super::ANA).await;
        assert_eq!(code, 200, "{ana}");
        let ana_rows = rows(&ana, "records");
        assert_eq!(ana_rows.len(), 6, "{ana}");
        assert!(ana_rows.iter().all(|r| r["account"] == "Northwind"), "{ana}");
        let (_, ben, _) = view(dashboard.clone(), super::BEN).await;
        let ben_rows = rows(&ben, "records");
        assert_eq!(ben_rows.len(), 4, "{ben}");
        assert!(ben_rows.iter().all(|r| r["account"] == "Globex"), "{ben}");
        // In the approval flow Ben sees Globex requests, never Ana's.
        let (_, ben, _) = view(approval.clone(), super::BEN).await;
        let requests = rows(&ben, "requests");
        assert!(!requests.is_empty() && requests.iter().all(|r| r["requester"].as_str().unwrap().ends_with("@globex.example")), "{ben}");
        let (_, ana, _) = view(approval.clone(), super::ANA).await;
        assert!(rows(&ana, "requests").iter().all(|r| r["requester"] == super::ANA), "{ana}");

        // The feed and the audit are not empty, the closed POC kept its result.
        let (_, usage, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}/usage"), Value::Null).await;
        assert!(usage.to_string().contains(super::ANA), "{usage}");
        let (_, activity, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}/activity"), Value::Null).await;
        assert!(!activity["entries"].as_array().unwrap().is_empty(), "{activity}");
        assert!(activity["entries"].as_array().unwrap().iter()
            .any(|e| e["caller"] == "View as ana@northwind.example"), "{activity}");
        let (_, results, _) = call(&f.app, demo, &guest, "/api/crm/results", Value::Null).await;
        let result = &results["results"][0];
        assert_eq!((result["app"].as_str(), result["outcome"].as_str(), result["pushed"].as_bool()), (Some(closed.as_str()), Some("won"), Some(true)), "{results}");

        // One identity match waits: Northwind and NORTHWIND Inc.
        let (_, matches, _) = call(&f.app, demo, &guest, "/api/matches/customer", Value::Null).await;
        let pending: Vec<(String, String)> = matches["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| (c["a"]["name"].as_str().unwrap_or("").to_owned(), c["b"]["name"].as_str().unwrap_or("").to_owned()))
            .collect();
        assert!(
            pending.iter().any(|(a, b)| [a.as_str(), b.as_str()].contains(&"Northwind") && [a.as_str(), b.as_str()].contains(&"NORTHWIND Inc")),
            "{pending:?}"
        );

        // A second call adds nothing.
        let (code, again, _) = call(&f.app, demo, &guest, "/api/demo/story", json!({})).await;
        assert_eq!(code, 200, "{again}");
        assert_eq!(again["apps"].as_array().unwrap().len(), 3, "{again}");

        // A real account never gets the story.
        let real = signup(&f.app, "test.ts.net", "owner@example.test").await;
        let (code, _, _) = call(&f.app, "test.ts.net", &real, "/api/demo/story", json!({})).await;
        assert_eq!(code, 404);
    }

    async fn call_auth(
        app: &Router,
        host: &str,
        cookie: &str,
        path: &str,
        auth: &str,
        body: Value,
    ) -> (u16, Value) {
        let mut req = if body.is_null() { Request::get(path) } else { Request::post(path) }
            .header("host", host)
            .header("origin", format!("https://{host}"))
            .header(header::CONTENT_TYPE, "application/json");
        if !cookie.is_empty() {
            req = req.header(header::COOKIE, cookie);
        }
        if !auth.is_empty() {
            req = req.header(header::AUTHORIZATION, auth);
        }
        let res = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let code = res.status().as_u16();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// A demo story app's public link offers the two sample people; each
    /// session sees exactly what the row rule gives them, and Activity records
    /// the open as a demo person.
    #[tokio::test]
    async fn a_demo_story_link_signs_in_as_a_sample_person_and_ana_sees_only_northwind_rows() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let app = crate::api::router_in(db, path.with_extension("dist"), Some("demo:test"));
        let f = Fixture { app, path };
        let demo = "demo.untl.fyi";
        let guest = signup(&f.app, demo, "d3m0i9@demo.invalid").await;
        let (code, out, _) = call(&f.app, demo, &guest, "/api/demo/story", json!({})).await;
        assert_eq!(code, 200, "{out}");
        let apps = out["apps"].as_array().unwrap();
        let id = |title: &str| {
            apps.iter().find(|a| a["title"] == title).unwrap_or_else(|| panic!("{title} in {out}"))["id"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let dashboard = id("Northwind: usage dashboard");
        let (code, info, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}"), Value::Null).await;
        assert_eq!(code, 200, "{info}");
        let share = info["token"].as_str().expect("share token").to_owned();

        // The public link names the sample people.
        let (code, page, _) = call(&f.app, demo, "", &format!("/api/share/{share}"), Value::Null).await;
        assert_eq!(code, 200, "{page}");
        let people: Vec<&str> = page["demoIdentity"]["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(people, vec![super::ANA, super::BEN], "{page}");

        // Ana gets a demo session and sees only the 6 Northwind rows.
        let mint = format!("/api/share/{share}/demo-identity");
        let (code, ana, _) = call(&f.app, demo, "", &mint, json!({"email": super::ANA})).await;
        assert_eq!(code, 200, "{ana}");
        assert_eq!(ana["demo"], true, "{ana}");
        let ana_session = ana["session"].as_str().expect("session").to_owned();
        let auth = format!("Bearer {ana_session}");
        let (code, rows) = call_auth(
            &f.app,
            demo,
            "",
            &format!("/api/share/{share}/tables/records"),
            &auth,
            Value::Null,
        )
        .await;
        assert_eq!(code, 200, "{rows}");
        let list = rows["rows"].as_array().unwrap();
        assert_eq!(list.len(), 6, "{rows}");
        assert!(list.iter().all(|r| r["account"] == "Northwind"), "{rows}");

        // Ben gets his own session and sees only the 4 Globex rows.
        let (code, ben, _) = call(&f.app, demo, "", &mint, json!({"email": super::BEN})).await;
        assert_eq!(code, 200, "{ben}");
        let ben_auth = format!("Bearer {}", ben["session"].as_str().expect("session"));
        let (code, rows) = call_auth(
            &f.app,
            demo,
            "",
            &format!("/api/share/{share}/tables/records"),
            &ben_auth,
            Value::Null,
        )
        .await;
        assert_eq!(code, 200, "{rows}");
        let list = rows["rows"].as_array().unwrap();
        assert_eq!(list.len(), 4, "{rows}");
        assert!(list.iter().all(|r| r["account"] == "Globex"), "{rows}");

        // A burst is throttled even if it straddles a ten-second window.
        let mut limited = false;
        for _ in 0..21 {
            let (code, out, _) = call(&f.app, demo, "", &mint, json!({"email": super::ANA})).await;
            if code == 429 {
                limited = true;
                break;
            }
            assert_eq!(code, 200, "{out}");
        }
        assert!(limited, "the demo mint must rate limit a burst");

        // Activity records the demo open.
        let (_, activity, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}/activity"), Value::Null).await;
        assert!(
            activity["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["caller"] == "Demo: ana@northwind.example" && e["kind"] == "open"),
            "{activity}"
        );
        for person in super::IDENTITY_PEOPLE {
            let caller = format!("Demo: {person}");
            let opens = activity["entries"].as_array().unwrap().iter()
                .filter(|e| e["caller"] == caller && e["action"] == "demo_identity")
                .count();
            assert_eq!(opens, 1, "{activity}");
        }
        let (_, usage, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}/usage"), Value::Null).await;
        assert!(
            usage["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["who"] == "Demo: ana@northwind.example"),
            "{usage}"
        );
    }

    /// The scope check itself: only a `demo:` workspace scope can qualify.
    #[tokio::test]
    async fn only_a_demo_workspace_scope_can_offer_the_sample_people() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db.clone(), path.with_extension("dist")), path };
        let demo = "demo.untl.fyi";
        let guest = signup(&f.app, demo, "s9c0p3@demo.invalid").await;
        let (code, out, _) = call(&f.app, demo, &guest, "/api/demo/story", json!({})).await;
        assert_eq!(code, 200, "{out}");
        let dashboard = out["apps"].as_array().unwrap().iter()
            .find(|a| a["title"] == "Northwind: usage dashboard").unwrap()["id"]
            .as_str().unwrap().to_owned();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
        let conn_db = db.clone();
        let app = dashboard.clone();
        let (demo_scope, account_scope, none) = conn_db
            .transact(move |conn, _| {
                Ok((
                    super::identity_people_in(Some("demo:local"), conn, &app, now)?.is_some(),
                    super::identity_people_in(Some("account:abc"), conn, &app, now)?.is_some(),
                    super::identity_people_in(None, conn, &app, now)?.is_some(),
                ))
            })
            .await
            .unwrap();
        assert!(demo_scope, "a demo scope qualifies");
        assert!(!account_scope, "a real workspace scope never qualifies");
        assert!(!none, "an unscoped server never qualifies");
    }

    /// A demo-identity request for a real workspace, a non-story app (even
    /// with a story title) or a non-story email is refused.
    #[tokio::test]
    async fn a_demo_identity_request_is_refused_outside_a_story_app() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let account = crate::api::router_in(db.clone(), path.with_extension("dist"), Some("account:test"));
        let app = crate::api::router_in(db, path.with_extension("dist"), Some("demo:test"));
        let f = Fixture { app, path };
        let demo = "demo.untl.fyi";
        let guest = signup(&f.app, demo, "r3f0s3@demo.invalid").await;
        let (code, out, _) = call(&f.app, demo, &guest, "/api/demo/story", json!({})).await;
        assert_eq!(code, 200, "{out}");
        let apps = out["apps"].as_array().unwrap();
        let dashboard = apps
            .iter()
            .find(|a| a["title"] == "Northwind: usage dashboard")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let (_, info, _) = call(&f.app, demo, &guest, &format!("/api/apps/{dashboard}"), Value::Null).await;
        let share = info["token"].as_str().unwrap().to_owned();
        let mint = format!("/api/share/{share}/demo-identity");

        // Prove this router actually offers identities on the seeded app
        // before checking the same title on an unseeded app below.
        let (code, seeded, _) = call(&f.app, demo, "", &mint, json!({"email": super::ANA})).await;
        assert_eq!(code, 200, "{seeded}");

        // The same link and bearer on another router cannot inherit demo scope.
        let auth = format!("Bearer {}", seeded["session"].as_str().unwrap());
        let link = format!("/api/share/{share}");
        let ((code, page), (other_code, other)) = tokio::join!(
            call_auth(&f.app, demo, "", &link, &auth, Value::Null),
            call_auth(&account, demo, "", &link, &auth, Value::Null),
        );
        assert_eq!(code, 200, "{page}");
        assert_eq!(page["demoSignedIn"], super::ANA);
        assert_eq!(other_code, 200, "{other}");
        assert!(other.get("demoIdentity").is_none() && other.get("demoSignedIn").is_none());

        // A non-story email, a Brightline person and free text are refused.
        for bad in [
            json!({"email": "eve@example.com"}),
            json!({"email": "kai@brightline.example"}),
            json!({"email": "ana@northwind.example", "extra": true}),
            json!({"email": "ana@northwind.example "}),
        ] {
            let (code, out, _) = call(&f.app, demo, "", &mint, bad.clone()).await;
            assert_eq!(code, 400, "{bad}: {out}");
        }

        // A non-story app in the demo workspace, even with a story title.
        let deadline = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
            + 86_400_000;
        let (code, plain, _) = call(
            &f.app,
            demo,
            &guest,
            "/api/apps",
            json!({"title": "Northwind: usage dashboard", "html": "<!doctype html><html><body><p>hi</p></body></html>", "selection": [], "deadline": deadline}),
        )
        .await;
        assert_eq!(code, 200, "{plain}");
        let plain_id = plain["id"].as_str().unwrap().to_owned();
        let (_, plain_info, _) = call(&f.app, demo, &guest, &format!("/api/apps/{plain_id}"), Value::Null).await;
        let plain_share = plain_info["token"].as_str().expect("share token").to_owned();
        let (code, page, _) = call(&f.app, demo, "", &format!("/api/share/{plain_share}"), Value::Null).await;
        assert_eq!(code, 200, "{page}");
        assert!(page.get("demoIdentity").is_none(), "{page}");
        let (code, out, _) = call(
            &f.app,
            demo,
            "",
            &format!("/api/share/{plain_share}/demo-identity"),
            json!({"email": super::ANA}),
        )
        .await;
        assert_eq!(code, 404, "{out}");

        // A real account's app: no option, and the request is refused.
        let real = signup(&f.app, "test.ts.net", "owner@example.test").await;
        let (code, app, _) = call(
            &f.app,
            "test.ts.net",
            &real,
            "/api/apps",
            json!({"title": "Northwind: usage dashboard", "html": "<!doctype html><html><body><p>hi</p></body></html>", "selection": [], "deadline": deadline}),
        )
        .await;
        assert_eq!(code, 200, "{app}");
        let real_id = app["id"].as_str().unwrap().to_owned();
        let (_, real_info, _) = call(&f.app, "test.ts.net", &real, &format!("/api/apps/{real_id}"), Value::Null).await;
        let real_share = real_info["token"].as_str().expect("share token").to_owned();
        let (code, page, _) = call(&f.app, "test.ts.net", "", &format!("/api/share/{real_share}"), Value::Null).await;
        assert_eq!(code, 200, "{page}");
        assert!(page.get("demoIdentity").is_none(), "{page}");
        let (code, out, _) = call(
            &f.app,
            "test.ts.net",
            "",
            &format!("/api/share/{real_share}/demo-identity"),
            json!({"email": super::ANA}),
        )
        .await;
        assert_eq!(code, 404, "{out}");
    }

    #[tokio::test]
    async fn an_anonymous_builder_cannot_publish_or_connect_and_its_draft_moves_on_signup() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db, path.with_extension("dist")), path };
        let host = "test.ts.net";
        // A visitor starts a preview without an account.
        let (code, out, cookie) = call(&f.app, host, "", "/api/try", json!({})).await;
        assert_eq!(code, 200, "{out}");
        assert_eq!(out["sandbox"], true, "{out}");
        let cookie = cookie.expect("sandbox session cookie");
        let (_, me, _) = call(&f.app, host, &cookie, "/api/state", Value::Null).await;
        assert_eq!(me["sandbox"], true, "{me}");

        // It cannot publish an app or connect an outside source.
        let (code, refused, _) = call(
            &f.app,
            host,
            &cookie,
            "/api/apps",
            json!({"title":"Try","html":"<p>hi</p>","selection":[],"deadline": 4102444800000i64}),
        )
        .await;
        assert_eq!(code, 403, "{refused}");
        assert_eq!(refused["code"], "ACCOUNT_REQUIRED", "{refused}");
        assert!(refused["error"].as_str().unwrap().contains("publish"), "{refused}");
        for path in [
            "/api/connections",
            "/api/oauth/google/start",
            "/api/slack/pair",
            "/api/crm",
            // Writes outside the builder: outside sources, shared links and
            // their reminder emails, agent jobs.
            "/api/sources/openapi",
            "/api/sources/mcp/preview",
            "/api/runs",
            "/api/agent-jobs",
        ] {
            let (code, refused, _) = call(&f.app, host, &cookie, path, json!({})).await;
            assert_eq!(code, 403, "{path}: {refused}");
            assert_eq!(refused["code"], "ACCOUNT_REQUIRED", "{path}: {refused}");
        }

        // It can build a draft.
        let (code, project, _) = call(
            &f.app,
            host,
            &cookie,
            "/api/projects",
            json!({"title": "Try draft"}),
        )
        .await;
        assert_eq!(code, 200, "{project}");
        let project_id = project["project"]["id"].as_str().unwrap().to_owned();

        // Another browser signing up gets no draft.
        let other = signup(&f.app, host, "stranger@example.test").await;
        let (_, projects, _) = call(&f.app, host, &other, "/api/projects", Value::Null).await;
        assert_eq!(projects["projects"].as_array().unwrap().len(), 0, "{projects}");

        // The same browser signing up keeps the draft in the new account.
        let (code, out, new_cookie) = call(
            &f.app,
            host,
            &cookie,
            "/api/signup",
            json!({"name": "Visitor", "email": "visitor@example.test", "password": "test-password"}),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        assert!(out.get("sandbox").is_none(), "{out}");
        let new_cookie = new_cookie.expect("account session cookie");
        let (_, projects, _) = call(&f.app, host, &new_cookie, "/api/projects", Value::Null).await;
        let list = projects["projects"].as_array().unwrap();
        assert!(
            list.iter().any(|p| p["id"] == project_id && p["title"] == "Try draft"),
            "{projects}"
        );
    }

    /// Studio builds only through AG-UI, so an anonymous preview must reach
    /// the run and cancel handlers (here they answer 400 and 404 for an empty
    /// request and an unknown run) while publishing stays closed.
    #[tokio::test]
    async fn an_anonymous_builder_can_start_and_stop_an_agui_run() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db, path.with_extension("dist")), path };
        let host = "test.ts.net";
        let (code, out, cookie) = call(&f.app, host, "", "/api/try", json!({})).await;
        assert_eq!(code, 200, "{out}");
        let cookie = cookie.expect("sandbox session cookie");

        let (code, out, _) = call(&f.app, host, &cookie, "/api/agui/run", json!({})).await;
        assert_eq!(code, 400, "{out}");
        assert_ne!(out["code"], "ACCOUNT_REQUIRED", "{out}");
        let cancel = format!("/api/agui/runs/{}/cancel", "a".repeat(64));
        let (code, out, _) = call(&f.app, host, &cookie, &cancel, json!({})).await;
        assert_eq!(code, 404, "{out}");
        assert_ne!(out["code"], "ACCOUNT_REQUIRED", "{out}");

        let (code, out, _) = call(&f.app, host, &cookie, "/api/apps", json!({"title": "Try"})).await;
        assert_eq!(code, 403, "{out}");
        assert_eq!(out["code"], "ACCOUNT_REQUIRED", "{out}");
        assert!(super::anonymous_blocked("POST", "/api/agui/runs/x/events").is_some());
    }

    #[tokio::test]
    async fn anonymous_previews_are_rate_limited_per_address() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db, path.with_extension("dist")), path };
        let host = "test.ts.net";
        for n in 0..super::TRY_IP_LIMIT {
            let (code, out, _) = call(&f.app, host, "", "/api/try", json!({})).await;
            assert_eq!(code, 200, "try {n}: {out}");
        }
        let (code, out, _) = call(&f.app, host, "", "/api/try", json!({})).await;
        assert_eq!(code, 429, "{out}");
        assert_eq!(out["code"], "sandbox_rate_ip", "{out}");
    }

    #[test]
    fn forwarded_for_is_read_only_behind_a_trusted_proxy_and_from_the_right() {
        use std::net::{IpAddr, Ipv4Addr};
        let ip = |a: u8, b: u8, c: u8, d: u8| IpAddr::V4(Ipv4Addr::new(a, b, c, d));
        let trusted = super::trusted_proxies_from(Some("10.0.0.0/8, 2001:db8::/32"));
        assert_eq!(trusted.len(), 2);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-forwarded-for", "198.51.100.7, 10.0.0.1".parse().unwrap());
        // An untrusted peer's header is ignored.
        assert_eq!(super::client_ip(Some(ip(203, 0, 113, 5)), &headers, &trusted), "203.0.113.5");
        // Behind a trusted proxy the right-most untrusted hop wins; a left
        // hop added by the client cannot choose the key.
        assert_eq!(super::client_ip(Some(ip(10, 0, 0, 2)), &headers, &trusted), "198.51.100.7");
        let mut forged = axum::http::HeaderMap::new();
        forged.insert("x-forwarded-for", "6.6.6.6, 198.51.100.7, 10.0.0.1".parse().unwrap());
        assert_eq!(super::client_ip(Some(ip(10, 0, 0, 2)), &forged, &trusted), "198.51.100.7");
        // No header falls back to the socket peer.
        assert_eq!(super::client_ip(Some(ip(10, 0, 0, 2)), &axum::http::HeaderMap::new(), &trusted), "10.0.0.2");
    }

    #[tokio::test]
    async fn a_faked_forwarded_header_from_an_untrusted_peer_does_not_change_the_limit_key() {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        let f = Fixture { app: router(db, path.with_extension("dist")), path };
        let host = "test.ts.net";
        let peer: std::net::SocketAddr = "203.0.113.5:40000".parse().unwrap();
        let try_once = |forwarded: String| {
            let app = f.app.clone();
            let host = host.to_owned();
            async move {
                let req = Request::post("/api/try")
                    .header("host", &host)
                    .header("origin", format!("https://{host}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-forwarded-for", forwarded)
                    .extension(axum::extract::ConnectInfo(peer))
                    .body(Body::from("{}"))
                    .unwrap();
                let res = app.oneshot(req).await.unwrap();
                let code = res.status().as_u16();
                let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (code, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };
        for n in 0..super::TRY_IP_LIMIT {
            let (code, out) = try_once(format!("198.51.100.{n}")).await;
            assert_eq!(code, 200, "try {n}: {out}");
        }
        // A fresh forged address still counts against the same socket peer.
        let (code, out) = try_once("198.51.100.99".to_owned()).await;
        assert_eq!(code, 429, "{out}");
        assert_eq!(out["code"], "sandbox_rate_ip", "{out}");
    }

}
