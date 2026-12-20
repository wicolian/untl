//! Identity matching boundary: one workspace only, a rejected pair stays
//! apart, a split gives back the records as they were, and a merged record
//! never shows a signed-in person a row they could not see before.
use crate::{
    api::router,
    appfile,
    db::Database,
    model::{now, token},
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, header},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::PathBuf;
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("identity-test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self {
            app: router(db, path.with_extension("dist")),
            path,
        }
    }
    fn conn(&self) -> Connection {
        Connection::open(&self.path).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value, String) {
    let req = if body.is_null() {
        Request::get(path)
    } else {
        Request::post(path)
    }
    .header("host", "test.ts.net")
    .header("origin", "https://test.ts.net")
    .header(header::CONTENT_TYPE, "application/json")
    .header(header::COOKIE, cookie);
    let response = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let code = response.status().as_u16();
    let cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .map(|h| h.to_str().unwrap().to_owned())
        .unwrap_or_default();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null), cookie)
}

async fn ok(app: &Router, cookie: &str, path: &str, body: Value) -> Value {
    let (code, out, _) = call(app, cookie, path, body).await;
    assert_eq!(code, 200, "{path} returned {out}");
    out
}

/// A new workspace with shared objects on; returns (cookie, owner id).
async fn workspace(f: &Fixture, name: &str) -> (String, i64) {
    let email = format!("{name}@example.test");
    let (code, out, cookie) = call(
        &f.app,
        "",
        "/api/signup",
        json!({"name": name, "email": email, "password": "test-password"}),
    )
    .await;
    assert_eq!(code, 200, "{out}");
    let cookie: String = cookie.split(';').next().unwrap().into();
    ok(&f.app, &cookie, "/api/map/store", json!({"on": true})).await;
    let id = f
        .conn()
        .query_row("SELECT id FROM owners WHERE email=?1", [&email], |r| r.get(0))
        .unwrap();
    (cookie, id)
}

/// Store rows of the workspace's `account` object, as a source system left them.
fn seed_accounts(f: &Fixture, owner: i64, rows: Value) {
    let columns = json!({"name": {"type": "text"}, "domain": {"type": "text"}, "plan": {"type": "text"}});
    crate::store::seed_object(
        &f.conn(),
        owner,
        "account",
        columns.as_object().unwrap(),
        rows.as_array().unwrap(),
        now(),
    )
    .unwrap();
}

/// A connected list; returns its id.
async fn list(f: &Fixture, owner: &str, name: &str, fields: Value, rows: Value) -> String {
    let out = ok(
        &f.app,
        owner,
        "/api/datasets",
        json!({"name": name, "provider": "csv", "fields": fields, "rows": rows, "key": "id"}),
    )
    .await;
    out["id"].as_str().unwrap().to_owned()
}

/// An app whose `accounts` table reads the `account` map object, launched and
/// granted read access. Returns the app id.
async fn account_app(f: &Fixture, owner: &str) -> String {
    let file = appfile::write(&appfile::Parts {
        title: "Accounts".into(),
        html: "<!doctype html><html><head><title>Accounts</title></head><body><h1>Accounts</h1></body></html>".into(),
        steps: json!([]),
        ai_limit: 200,
        tables: crate::tables::parse_tables(Some(&json!({"accounts": {
            "object": "account", "access": "read",
            "columns": {"name": {"type": "text"}, "domain": {"type": "text"}, "plan": {"type": "text"}}
        }})))
        .unwrap(),
        ..Default::default()
    });
    let out = ok(
        &f.app,
        owner,
        "/api/apps",
        json!({"title": "Accounts", "html": file, "file": file, "selection": [], "deadline": now() + 600_000}),
    )
    .await;
    let id = out["id"].as_str().unwrap().to_owned();
    ok(
        &f.app,
        owner,
        "/api/map/bindings",
        json!({"app": id, "table": "accounts", "mode": "read"}),
    )
    .await;
    id
}

fn r(source: &str, id: &str) -> Value {
    json!({"source": source, "id": id})
}

fn pairs(review: &Value) -> Vec<(String, String)> {
    review["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            let a = format!("{}|{}", c["a"]["source"].as_str().unwrap(), c["a"]["id"].as_str().unwrap());
            let b = format!("{}|{}", c["b"]["source"].as_str().unwrap(), c["b"]["id"].as_str().unwrap());
            if a <= b { (a, b) } else { (b, a) }
        })
        .collect()
}

fn has_pair(review: &Value, x: &str, y: &str) -> bool {
    let want = if x <= y { (x.to_owned(), y.to_owned()) } else { (y.to_owned(), x.to_owned()) };
    pairs(review).contains(&want)
}

async fn names_seen_by(f: &Fixture, owner: &str, app: &str, email: &str) -> Vec<String> {
    let out = ok(&f.app, owner, &format!("/api/apps/{app}/view-as"), json!({"email": email})).await;
    let mut names: Vec<String> = out["tables"]["accounts"]["rows"]
        .as_array()
        .unwrap_or_else(|| panic!("{out}"))
        .iter()
        .map(|row| row["name"].as_str().unwrap_or_default().to_owned())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn matching_never_crosses_workspaces() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    let (b, b_id) = workspace(&f, "beta").await;
    seed_accounts(&f, a_id, json!([{"name": "Acme", "domain": "acme.com"}]));
    seed_accounts(&f, b_id, json!([{"name": "Acme", "domain": "acme.com"}]));
    let a_list = list(&f, &a, "HubSpot companies", json!(["id", "company", "website"]),
        json!([{"id": "h1", "company": "Acme Inc", "website": "https://www.acme.com/"}])).await;
    let b_list = list(&f, &b, "HubSpot companies", json!(["id", "company", "website"]),
        json!([{"id": "h1", "company": "Acme Inc", "website": "acme.com"}])).await;

    // Each workspace sees only its own pair.
    let seen = ok(&f.app, &a, "/api/matches/account", Value::Null).await;
    assert_eq!(pairs(&seen), vec![(format!("list:{a_list}|h1"), "map:account|r1".into())], "{seen}");
    let seen = ok(&f.app, &b, "/api/matches/account", Value::Null).await;
    assert_eq!(pairs(&seen), vec![(format!("list:{b_list}|h1"), "map:account|r1".into())], "{seen}");

    // A record of another workspace cannot be named, so it cannot be merged.
    let (code, out, _) = call(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{b_list}"), "h1")})).await;
    assert_eq!(code, 404, "{out}");
    let (code, out, _) = call(&f.app, &a, "/api/matches/account/reject",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{b_list}"), "h1")})).await;
    assert_eq!(code, 404, "{out}");

    // A merge in one workspace changes nothing in the other.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{a_list}"), "h1")})).await;
    let seen = ok(&f.app, &b, "/api/matches/account", Value::Null).await;
    assert_eq!(seen["records"].as_array().unwrap().len(), 0, "{seen}");
    assert_eq!(pairs(&seen).len(), 1, "{seen}");
}

#[tokio::test]
async fn a_rejected_pair_is_never_proposed_again() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    seed_accounts(&f, a_id, json!([{"name": "Acme", "domain": "acme.com"}]));
    let crm = list(&f, &a, "HubSpot companies", json!(["id", "company", "website"]),
        json!([{"id": "h1", "company": "Acme Inc", "website": "acme.com"}])).await;
    let desk = list(&f, &a, "Zendesk organizations", json!(["id", "name", "domain"]),
        json!([{"id": "z1", "name": "ACME", "domain": "acme.com"}])).await;
    let (map, hub, zen) = ("map:account|r1".to_owned(), format!("list:{crm}|h1"), format!("list:{desk}|z1"));

    let seen = ok(&f.app, &a, "/api/matches/account", Value::Null).await;
    assert_eq!(pairs(&seen).len(), 3, "{seen}");
    assert_eq!(seen["candidates"][0]["reason"], "Same domain acme.com");

    ok(&f.app, &a, "/api/matches/account/reject",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{crm}"), "h1")})).await;
    let seen = ok(&f.app, &a, "/api/matches/account", Value::Null).await;
    assert!(!has_pair(&seen, &map, &hub), "{seen}");
    assert_eq!(pairs(&seen).len(), 2, "{seen}");

    // Not through a record it would join, and not by hand or by auto-accept.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{desk}"), "z1")})).await;
    let seen = ok(&f.app, &a, "/api/matches/account", Value::Null).await;
    assert_eq!(pairs(&seen).len(), 0, "{seen}");
    let (code, out, _) = call(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r(&format!("list:{crm}"), "h1"), "b": r(&format!("list:{desk}"), "z1")})).await;
    assert_eq!(code, 409, "{out}");
    let on = ok(&f.app, &a, "/api/matches/account/settings", json!({"auto": true})).await;
    assert_eq!(on["autoAccepted"], 0, "{on}");
    let seen = ok(&f.app, &a, "/api/matches/account/scan", json!({})).await;
    assert_eq!(seen["records"][0]["members"].as_array().unwrap().len(), 2, "{seen}");

    // After a split the other pairs come back; the rejected one does not.
    let record = seen["records"][0]["record"].as_str().unwrap().to_owned();
    ok(&f.app, &a, "/api/matches/account/settings", json!({"auto": false})).await;
    let seen = ok(&f.app, &a, "/api/matches/account/split", json!({"record": record})).await;
    assert!(has_pair(&seen, &map, &zen), "{seen}");
    assert!(has_pair(&seen, &hub, &zen), "{seen}");
    assert!(!has_pair(&seen, &map, &hub), "{seen}");
}

/// Every store row of the workspace, and every list, exactly as stored.
fn snapshot(f: &Fixture, owner: i64) -> (Vec<(String, String, String)>, Vec<String>) {
    let conn = f.conn();
    let mut q = conn
        .prepare("SELECT tbl,id,data FROM app_rows WHERE app=?1 ORDER BY tbl,id")
        .unwrap();
    let rows = q
        .query_map([crate::store::key_of(owner)], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    let mut q = conn.prepare("SELECT body FROM datasets WHERE owner=?1 ORDER BY id").unwrap();
    let lists = q
        .query_map([owner], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    (rows, lists)
}

#[tokio::test]
async fn merge_then_split_restores_the_original_records() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    let app = account_app(&f, &a).await;
    seed_accounts(&f, a_id, json!([
        {"name": "Acme", "domain": "acme.com", "plan": null},
        {"name": "Globex", "domain": "globex.com", "plan": "starter"}
    ]));
    let crm = list(&f, &a, "HubSpot companies", json!(["id", "company", "website", "plan"]),
        json!([{"id": "h1", "company": "Acme Incorporated", "website": "acme.com", "plan": "enterprise"}])).await;
    let product = list(&f, &a, "Product accounts", json!(["id", "name", "domain", "plan"]),
        json!([{"id": "p9", "name": "Initech", "domain": "initech.com", "plan": "pro"}])).await;
    let support = list(&f, &a, "Support organizations", json!(["id", "name", "domain"]),
        json!([{"id": "s1", "name": "Initech LLC", "domain": "initech.com"}])).await;
    let tables = format!("/api/apps/{app}/tables/accounts");
    let before_rows = ok(&f.app, &a, &tables, Value::Null).await;
    let before = snapshot(&f, a_id);

    // Acme: the app reads one record, gaps filled from the CRM.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{crm}"), "h1")})).await;
    // Initech is in two lists only: the match makes one record on the map.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r(&format!("list:{product}"), "p9"), "b": r(&format!("list:{support}"), "s1")})).await;
    // The owner says the CRM wins the name.
    ok(&f.app, &a, "/api/matches/account/settings",
        json!({"precedence": {"name": format!("list:{crm}")}})).await;
    let merged = ok(&f.app, &a, &tables, Value::Null).await;
    let rows = merged["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3, "{merged}");
    assert_eq!(rows[0]["id"], "r1");
    assert_eq!(rows[0]["name"], "Acme Incorporated");
    assert_eq!(rows[0]["plan"], "enterprise");
    assert_eq!(rows[1]["name"], "Globex");
    assert_eq!(rows[2]["name"], "Initech");
    assert_eq!(rows[2]["plan"], "pro");
    // Sources keep every record.
    assert_eq!(snapshot(&f, a_id).1, before.1);

    // The merge is on the record's history.
    let history = ok(&f.app, &a, "/api/matches/account/history/r1", Value::Null).await;
    assert_eq!(history["events"][0]["kind"], "merge", "{history}");
    assert_eq!(history["events"][0]["reason"], "Same domain acme.com");

    // Split both: the app reads exactly what it read before, and the row made
    // for Initech is gone.
    for record in ok(&f.app, &a, "/api/matches/account", Value::Null).await["records"]
        .as_array()
        .unwrap()
        .clone()
    {
        ok(&f.app, &a, "/api/matches/account/split", json!({"record": record["record"]})).await;
    }
    assert_eq!(ok(&f.app, &a, &tables, Value::Null).await, before_rows);
    assert_eq!(snapshot(&f, a_id), before);
    let history = ok(&f.app, &a, "/api/matches/account/history/r1", Value::Null).await;
    let kinds: Vec<&str> = history["events"].as_array().unwrap().iter().map(|e| e["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["merge", "split"], "{history}");
}

#[tokio::test]
async fn a_scoped_person_sees_only_their_rows_after_a_merge() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    let app = account_app(&f, &a).await;
    ok(&f.app, &a, &format!("/api/apps/{app}/rows"),
        json!({"rule": {"kind": "match", "field": "domain", "by": "domain"}})).await;
    seed_accounts(&f, a_id, json!([
        {"name": "Acme", "domain": "acme.com"},
        {"name": "Globex", "domain": "globex.com"},
        {"name": "Initech", "domain": "initech.com"}
    ]));
    // The CRM has Initech with the wrong website: Globex's.
    let crm = list(&f, &a, "HubSpot companies", json!(["id", "company", "website", "plan"]), json!([
        {"id": "h1", "company": "Acme Inc", "website": "acme.com", "plan": "enterprise"},
        {"id": "h3", "company": "Initech", "website": "globex.com", "plan": "secret plan"}
    ])).await;
    let ann = "ann@acme.com";
    let bob = "bob@globex.com";
    let cy = "cy@initech.com";
    assert_eq!(names_seen_by(&f, &a, &app, ann).await, ["Acme"]);
    assert_eq!(names_seen_by(&f, &a, &app, bob).await, ["Globex"]);

    // A good merge: Ann sees one Acme with the CRM's plan; Bob still only Globex.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{crm}"), "h1")})).await;
    let out = ok(&f.app, &a, &format!("/api/apps/{app}/view-as"), json!({"email": ann})).await;
    assert_eq!(out["tables"]["accounts"]["rows"].as_array().unwrap().len(), 1, "{out}");
    assert_eq!(out["tables"]["accounts"]["rows"][0]["plan"], "enterprise");
    assert_eq!(names_seen_by(&f, &a, &app, bob).await, ["Globex"]);

    // A wrong merge by name: Initech with a CRM record that carries Globex's
    // domain. Nobody outside sees the mixed record, whichever source wins.
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r3"), "b": r(&format!("list:{crm}"), "h3")})).await;
    assert_eq!(names_seen_by(&f, &a, &app, bob).await, ["Globex"]);
    assert_eq!(names_seen_by(&f, &a, &app, cy).await, Vec::<String>::new());
    ok(&f.app, &a, "/api/matches/account/settings",
        json!({"precedence": {"domain": format!("list:{crm}")}})).await;
    assert_eq!(names_seen_by(&f, &a, &app, bob).await, ["Globex"]);
    assert_eq!(names_seen_by(&f, &a, &app, cy).await, Vec::<String>::new());
    assert_eq!(names_seen_by(&f, &a, &app, ann).await, ["Acme"]);

    // The owner still sees every record.
    let all = ok(&f.app, &a, &format!("/api/apps/{app}/tables/accounts"), Value::Null).await;
    assert_eq!(all["rows"].as_array().unwrap().len(), 3, "{all}");
}

#[test]
fn names_domains_and_similarity() {
    use crate::identity::{account_like, domain_of, jaro_winkler, normalize_name};
    assert_eq!(normalize_name("The Acme Corp., Inc."), "acme");
    assert_eq!(normalize_name("ACME corp"), "acme");
    assert_eq!(normalize_name("Société Générale SA"), "societe generale");
    assert_eq!(normalize_name("Johnson & Johnson"), "johnson and johnson");
    assert_eq!(domain_of("https://www.Acme.com/pricing?x=1"), Some("acme.com".into()));
    assert_eq!(domain_of("ann@acme.com"), Some("acme.com".into()));
    assert_eq!(domain_of("ann@gmail.com"), None);
    assert_eq!(domain_of("not a site"), None);
    assert!(jaro_winkler("acme analytics", "acme analytic") > 0.9);
    assert!(jaro_winkler("acme", "globex") < 0.6);
    assert!(account_like("HubSpot companies") && account_like("crm_accounts") && account_like("Customers"));
    assert!(!account_like("tickets"));
}

#[tokio::test]
async fn a_merged_part_without_the_rule_field_never_fills_a_scoped_persons_record() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    let app = account_app(&f, &a).await;
    ok(&f.app, &a, &format!("/api/apps/{app}/rows"),
        json!({"rule": {"kind": "match", "field": "domain", "by": "domain"}})).await;
    seed_accounts(&f, a_id, json!([{"name": "Acme", "domain": "acme.com", "plan": null}]));
    // A list with no domain at all: nothing proves the record is Acme's.
    let notes = list(&f, &a, "Billing accounts", json!(["id", "name", "plan"]),
        json!([{"id": "n1", "name": "Acme", "plan": "other company plan"}])).await;
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{notes}"), "n1")})).await;
    let out = ok(&f.app, &a, &format!("/api/apps/{app}/view-as"), json!({"email": "ann@acme.com"})).await;
    let rows = out["tables"]["accounts"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{out}");
    assert!(rows[0]["plan"].is_null(), "{out}");
    // The owner sees the filled record.
    let all = ok(&f.app, &a, &format!("/api/apps/{app}/tables/accounts"), Value::Null).await;
    assert_eq!(all["rows"][0]["plan"], "other company plan", "{all}");
}

#[tokio::test]
async fn hosted_bindings_carry_match_groups_and_precedence() {
    let f = Fixture::new();
    let (a, a_id) = workspace(&f, "alpha").await;
    let app = account_app(&f, &a).await;
    seed_accounts(&f, a_id, json!([{"name": "Acme", "domain": "acme.com", "plan": null}]));
    let crm = list(&f, &a, "HubSpot companies", json!(["id", "company", "website", "plan"]),
        json!([{"id": "h1", "company": "Acme Inc", "website": "acme.com", "plan": "enterprise"}])).await;
    let groups = |f: &Fixture| -> Vec<Value> {
        let bindings = crate::store::bindings_of(&f.conn(), &app).unwrap().unwrap();
        bindings["tables"]["accounts"]["match"]["groups"].as_array().unwrap().clone()
    };
    assert!(groups(&f).is_empty());
    ok(&f.app, &a, "/api/matches/account/accept",
        json!({"a": r("map:account", "r1"), "b": r(&format!("list:{crm}"), "h1")})).await;
    ok(&f.app, &a, "/api/matches/account/settings",
        json!({"precedence": {"name": format!("list:{crm}")}})).await;
    let bindings = crate::store::bindings_of(&f.conn(), &app).unwrap().unwrap();
    let m = &bindings["tables"]["accounts"]["match"];
    assert_eq!(m["precedence"]["name"], format!("list:{crm}"));
    let found = groups(&f);
    assert_eq!(found.len(), 1, "{m}");
    assert_eq!(found[0]["anchor"], "r1");
    assert!(found[0]["members"].as_array().unwrap().iter()
        .any(|m| m["source"] == format!("list:{crm}")));
    assert_eq!(found[0]["parts"][0]["source"], format!("list:{crm}"));
    assert_eq!(found[0]["parts"][0]["data"]["name"], "Acme Inc");
    assert_eq!(found[0]["parts"][0]["data"]["plan"], "enterprise");
    // Split removes the group from the pushed bindings.
    let record = ok(&f.app, &a, "/api/matches/account", Value::Null).await["records"][0]["record"]
        .as_str().unwrap().to_owned();
    ok(&f.app, &a, "/api/matches/account/split", json!({"record": record})).await;
    assert!(groups(&f).is_empty());
}
