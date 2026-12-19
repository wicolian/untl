//! A new demo workspace starts on a small sample company, so the business map
//! is not empty on the first visit: two draft apps, two connected lists
//! (Customers and Orders), and one Jira write on the support desk. Shared
//! objects are on for this workspace only: both apps' `customers` tables use
//! one `customer` map object, with the owner's write grant already recorded for
//! each, and each app keeps its own orders. The lists are not linked yet: the
//! guest links Orders.customer to Customers.email on the map. Fixed files and
//! rows only: no model call. Real accounts never get any of it.
use crate::{
    api::Outcome,
    appfile, context, projects,
    store::{self, Mode},
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

/// The author of the seeded app versions. The map reads it to label the
/// workspace as sample data.
pub const AUTHOR: &str = "Untl sample";
/// The origin of the seeded list.
const ORIGIN: &str = "Sample company";

/// A demo guest: the operator creates it on demo.untl.fyi with a reserved
/// `.invalid` address that no person can own.
pub fn wanted(host: &str, email: &str) -> bool {
    email.ends_with("@demo.invalid")
        && (host == "demo.untl.fyi"
            || std::env::var("UNTL_WORKSPACE_SCOPE").is_ok_and(|s| s.starts_with("demo:")))
}

/// True when this owner's workspace holds the seeded sample apps.
pub fn seeded(conn: &Connection, owner: i64) -> Outcome<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_versions v JOIN projects p ON p.id=v.project
          WHERE p.owner=?1 AND v.author=?2)",
        params![owner, AUTHOR],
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
        "description": "Sample customers of Juniper Supply, a made-up coffee gear shop.",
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
        "description": "Sample orders of Juniper Supply. Each customer is a Customers email.",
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
        "if (db.list('orders', {{limit: 1}}).length) throw new Error('Sample rows are already loaded.');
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
  db.insert('tickets', {{subject: 'Grinder arrived with a cracked hopper', customer: c[0], order: o[0], status: 'open', priority: 'high'}});
  db.insert('tickets', {{subject: 'Change delivery address for JS-1042', customer: c[1], order: o[1], status: 'open', priority: 'normal'}});
  db.insert('tickets', {{subject: 'How do I descale the kettle?', customer: c[2], status: 'closed', priority: 'low'}});
  return {{loaded: true}};
}}", load_people())},
    });
    let actions = json!([{
        "name": "escalate", "label": "Escalate to Jira", "tool": "jira.create", "mode": "ask",
        "with": {"project": "=SUP", "summary": "subject", "description": "subject", "issuetype": "=Task"},
    }]);
    file(
        "Support desk",
        "Customer tickets for Juniper Supply, linked to the customer and the order.",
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
  db.insert('refunds', {{order: o[0], customer: c[0], amount: 84, reason: 'Cracked hopper on arrival', status: 'requested'}});
  db.insert('refunds', {{order: o[2], customer: c[2], amount: 12, reason: 'Late delivery credit', status: 'approved'}});
  return {{loaded: true}};
}}", load_people())},
    });
    file(
        "Refunds",
        "Refund requests for Juniper Supply orders, approved by the owner.",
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
