//! Boundary tests for the new list sources, against one fake provider server
//! on this machine: keys never reach a page and are encrypted at rest, calls
//! go only to each provider's fixed paths, SQL/SOQL never comes from the
//! request body, a redirect is refused, provider errors read plain, and
//! another workspace cannot read or refresh the list.
use super::*;
use crate::{api::router, model::token};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::State as Fake,
    http::{HeaderMap as Headers, Method, Request, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tower::ServiceExt;

const HUBSPOT_KEY: &str = "pat-na1-SECRET-HUBSPOT";
const SF_TOKEN: &str = "00D000000000000-SECRET-SF";
const SF_INSTANCE: &str = "https://acme.my.salesforce.com";
const ZENDESK_TOKEN: &str = "zd-SECRET-TOKEN";
const ZENDESK_EMAIL: &str = "ana@acme.test";
const INTERCOM_KEY: &str = "ic-SECRET-INTERCOM";
const STRIPE_KEY: &str = "rk_live_SECRET-STRIPE";
const LINEAR_KEY: &str = "lin_api_SECRET-LINEAR";
const NOTION_KEY: &str = "ntn_SECRET-NOTION";
const AIRTABLE_KEY: &str = "patSECRET-AIRTABLE";
const POSTHOG_KEY: &str = "phx_SECRET-POSTHOG";
const GONG_KEY: &str = "gong-access-SECRET";
const GONG_SECRET: &str = "gong-secret-SECRET";
const BQ_SA: &str = r#"{"type": "service_account", "project_id": "demo-project", "private_key_id": "abc", "private_key": "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCqK4jWrcDLMP47\nphgcP6AgFZMwAOiEavQpnQwTOklvACYsbPP//Yxn/LA9BJd/XZK+ORFtaIRGgqYK\nZPAESvwzvZq4Y/vVYR4EM//PCoN2OuToB9SPgwYqAmG6C7/jyT8tUcx5OSJJCFwm\nuO5GNP6Iecnerv9bDQ8LvDLNwcaiq7b6bnNixQ4nthWQxORmhbG6pHqZBDfcR9ZL\n/lt0K0Kml97Bo6It3+VwQmxRRVJZnLD3YzQLo5TqdCyq9r0S52mk/n947FBLoEQv\nwaGt4pF3a/BuzkxjrQ5lYd6kg8GM+wQEQemWu2DtisiqpLG2lZcfFxyZLc/VTEJB\nSUh90fHdAgMBAAECggEAGwCN9dy72TI0wUPNkxvwfW7W/HjEbJCpHjpOmnV3Bg9M\nv2Npg18ZCr4gvAnwvTPcr2UQVB9Pz/12ufMC1/eLFe258ZTh9t2yfOHAb3rAWgAl\n5wCpFL2qenuGxNYM9KjwJrGSY9DyVQrnzngtTQQnOII0y2pS2ECV+Nt750Tej1y0\nTny1EBQHKYrlaNbTPrLOxXIEkL82EIH/Glw1pABlfQrmLsu+JZoE6dokR2d3qKqZ\nUltM6ya7XpeJW4tc0v13KHTOSCRsTieE6w3K4eTb5tiZ3pXM3BMHn57qs9bTcUqD\nasYTedwTig7lARkH61NjrPUoqIDcSQYB6bwLKK/16QKBgQDSCNe7ghKwdF6sCACW\nBjw4EmkHGjPYACbz55JHIreiqX+xIp/7DNEJsuqM7I7rIK6DFmzvtuc8Koy//Rtm\nLK1AfhbY4hw2YR9wPtwd9r22GmP8MJuraGDq/ZKPRYwZJgenzBXgQLfmbtFiD0A5\nMp3a5aGJaYw/CIzxPtU6hj1+6QKBgQDPaUoSTtgPr+GdOXgbmkcQQKeRx79vs6gG\nD1ZsInswVsoyo2RNHTnaEzG5oSqLoLwPGJmTl+Go3UZLTWt4UhxlG+bjTW4lCoQZ\nphq7c0GXE5Xwx5giBY8wyZHYaIyHgSzWD6b/ytIa6NBBnR72uzBPxWsGDUiXlBop\nVtePSzhK1QKBgBODoM+aGTRty3H+WFeYArZO95UiWRjDgtr8c/nJ/vfM+cEyb1y6\n5x0Yk3Q+clTkN3KUfdCT1M4hQeyAjrAijIJGdMb30xk2Ut5x6K+cAipOL2X5+iyl\nyQNsRdar5oVbpDBx5MJuIOf2+ds7gYMO8d2poiWLOe2NVNMBPHxwhnwpAoGAbeQo\nNakGetFCJU5En8NO8YKABhIiEKnMVWGc9XATetoRCWFejCj29N8EkoichRwlZ44u\nGG/5RMHwM4eScE548u0kmLv2prN6qChEs5puXwAmiksGBMiTRFMX7eP+yPCc89GZ\nNp+cUFuXs5vuwuUMxMchXDR/iKgUcGCtlyNQcP0CgYEAurJkItTqUg7/tr6zg2iG\n4FoNyxHYfkahkgzYX+Z3tN99TgcpHDucUlvPpFrbIe6nECtWaEu5Ip4Dho5U8N1v\n4U+wxVrl8eAysC9ja83tuctE2Ja6RKIqebArjgBg9YwcSMV93bI9ATbHqoEG6ZvQ\nwYxvMsh/ijLqfpVFQYEHcAI=\n-----END PRIVATE KEY-----\n", "client_email": "reader@demo-project.iam.gserviceaccount.com", "client_id": "123", "token_uri": "https://oauth2.googleapis.com/token"}"#;
const UPSTREAM: &str = "SECRET_UPSTREAM_DETAIL";

use super::TEST_SERIAL as SERIAL;

#[derive(Clone, Default)]
struct Provider {
    mode: Arc<Mutex<&'static str>>,
    seen: Arc<Mutex<Vec<String>>>,
    base: Arc<Mutex<String>>,
}

impl Provider {
    fn note(&self, line: String) {
        self.seen.lock().unwrap().push(line);
    }
    fn mode(&self) -> &'static str {
        *self.mode.lock().unwrap()
    }
}

fn special(p: &Provider) -> Option<Response> {
    match p.mode() {
        "boom" => Some((StatusCode::INTERNAL_SERVER_ERROR, UPSTREAM).into_response()),
        "redirect" => {
            let to = format!("{}/elsewhere", p.base.lock().unwrap());
            Some((StatusCode::FOUND, [(header::LOCATION, to)], "").into_response())
        }
        "refuse" => Some((StatusCode::UNAUTHORIZED, UPSTREAM).into_response()),
        _ => None,
    }
}

fn json(v: Value) -> Response {
    Json(v).into_response()
}

async fn fake(
    Fake(p): Fake<Provider>,
    method: Method,
    uri: Uri,
    h: Headers,
    body: axum::body::Bytes,
) -> Response {
    let path = uri.path().to_string();
    let auth = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let version = h
        .get("stripe-version")
        .or_else(|| h.get("notion-version"))
        .or_else(|| h.get("intercom-version"))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let query = uri.query().unwrap_or("");
    let with_query = if query.is_empty() { path.clone() } else { format!("{path}?{query}") };
    p.note(format!("{} {} {} {}", method.as_str(), with_query, auth, version));
    if path == "/elsewhere" {
        return "followed".into_response();
    }
    if let Some(r) = special(&p) {
        return r;
    }
    let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    match (method.as_str(), path.as_str()) {
        ("GET", "/crm/v3/objects/contacts") => json(json!({"results": [{
            "id": "c1", "properties": {"firstname": "Ana", "lastname": "Rep", "email": "ana@acme.test", "phone": "555",
                "jobtitle": "SE", "company": "Acme", "lifecyclestage": "lead", "hs_lead_status": "OPEN",
                "createdate": "2026-12-01T00:00:00Z", "lastmodifieddate": "2026-12-02T00:00:00Z"}
        }]})),
        ("GET", "/crm/v3/objects/companies") => json(json!({"results": [{
            "id": "co1", "properties": {"name": "Acme", "domain": "acme.test", "industry": "Software", "city": "Pune",
                "country": "IN", "phone": "555", "numberofemployees": "120", "annualrevenue": "5000000",
                "lifecyclestage": "customer", "createdate": "2026-12-01T00:00:00Z", "hs_lastmodifieddate": "2026-12-02T00:00:00Z"}
        }]})),
        ("GET", "/crm/v3/objects/deals") => json(json!({"results": [{
            "id": "d1", "properties": {"dealname": "Acme renewal", "dealstage": "closedwon", "pipeline": "default",
                "amount": "12000", "closedate": "2026-12-31", "dealtype": "existingbusiness", "hubspot_owner_id": "o1",
                "createdate": "2026-12-01T00:00:00Z", "hs_lastmodifieddate": "2026-12-02T00:00:00Z",
                "hs_deal_stage_probability": "1.0"}
        }]})),
        ("GET", "/crm/v3/pipelines/deals") => json(json!({"results": [{
            "id": "default", "label": "Sales", "stages": [{"id": "closedwon", "label": "Closed Won"}]
        }]})),
        ("GET", "/services/data/v68.0/query") => {
            let q = query.replace("%20", " ").replace('+', " ");
            if q.contains("FROM Account") {
                json(json!({"totalSize": 1, "done": true, "records": [{
                    "attributes": {"type": "Account"},
                    "Id": "001A", "Name": "Acme", "Type": "Customer", "Industry": "Software",
                    "Website": "acme.test", "Phone": "555", "BillingCity": "Pune", "BillingCountry": "IN",
                    "AnnualRevenue": 5000000, "NumberOfEmployees": 120, "OwnerId": "005O",
                    "CreatedDate": "2026-12-01T00:00:00.000+0000", "LastModifiedDate": "2026-12-02T00:00:00.000+0000"
                }]}))
            } else if q.contains("FROM Opportunity") {
                json(json!({"totalSize": 1, "done": true, "records": [{
                    "attributes": {"type": "Opportunity"},
                    "Id": "006O", "Name": "Acme renewal", "AccountId": "001A", "StageName": "Closed Won",
                    "Amount": 12000, "CloseDate": "2026-12-31", "Probability": 100, "Type": "Existing",
                    "LeadSource": "Web", "OwnerId": "005O", "CreatedDate": "2026-12-01T00:00:00.000+0000",
                    "LastModifiedDate": "2026-12-02T00:00:00.000+0000"
                }]}))
            } else if q.contains("FROM Contact") {
                json(json!({"totalSize": 1, "done": true, "records": [{
                    "attributes": {"type": "Contact"},
                    "Id": "003C", "FirstName": "Ana", "LastName": "Rep", "Email": "ana@acme.test",
                    "Phone": "555", "Title": "SE", "AccountId": "001A", "OwnerId": "005O",
                    "CreatedDate": "2026-12-01T00:00:00.000+0000", "LastModifiedDate": "2026-12-02T00:00:00.000+0000"
                }]}))
            } else {
                json(json!({"totalSize": 0, "done": true, "records": []}))
            }
        }
        ("GET", "/api/v2/users/me.json") => json(json!({"user": {"name": "Ana Agent"}})),
        ("GET", "/api/v2/tickets.json") => json(json!({"tickets": [{
            "id": 101, "subject": "Printer on fire", "status": "open", "priority": "normal", "type": "question",
            "requester_id": 1, "assignee_id": 2, "group_id": 3, "organization_id": 4,
            "created_at": "2026-12-01T00:00:00Z", "updated_at": "2026-12-02T00:00:00Z",
            "tags": ["vip", "urgent"], "url": "https://acme.zendesk.com/api/v2/tickets/101",
            "via": {"channel": "email"}
        }]})),
        ("GET", "/conversations") => json(json!({"conversations": [{
            "id": "conv1", "title": "Pricing", "state": "open", "created_at": 1766102400, "updated_at": 1766102500,
            "source": {"type": "email", "subject": "Question", "body": "Hi there",
                "author": {"type": "user", "name": "Bo", "email": "bo@acme.test"},
                "url": "https://app.intercom.com/a/inbox/conv1"},
            "admin_assignee_id": 12, "team_assignee_id": 3, "tags": [{"name": "vip"}]
        }]})),
        ("GET", "/v1/customers") => json(json!({"data": [{
            "id": "cus_1", "name": "Bo", "email": "bo@acme.test", "phone": "", "description": "Customer",
            "currency": "usd", "created": 1766102400, "delinquent": false, "livemode": true
        }]})),
        ("GET", "/v1/subscriptions") => json(json!({"data": [{
            "id": "sub_1", "customer": "cus_1", "status": "active", "currency": "usd", "created": 1766102400,
            "current_period_start": 1766102400, "current_period_end": 1768700000, "cancel_at_period_end": false,
            "items": {"data": [{"quantity": 1, "current_period_start": 1766102400, "current_period_end": 1768700000,
                "price": {"unit_amount": 4900, "interval": "month"}}]}
        }]})),
        ("POST", "/graphql") => {
            let q = parsed["query"].as_str().unwrap_or("");
            if q.contains("viewer") {
                json(json!({"data": {"viewer": {"id": "u1", "name": "Ana", "email": "ana@acme.test"}}}))
            } else if q.contains("teams(") {
                json(json!({"data": {"teams": {"nodes": [
                    {"id": "team-1", "name": "Engineering", "key": "ENG"},
                    {"id": "team-2", "name": "Go to market", "key": "GTM"}
                ]}}}))
            } else if parsed["variables"]["team"].is_string() {
                json(json!({"data": {"issues": {"nodes": [{
                    "id": "iss2", "identifier": "ENG-2", "title": "Filtered issue", "priority": 1,
                    "priorityLabel": "Urgent", "description": "Only ENG issues", "estimate": 2,
                    "url": "https://linear.app/acme/issue/ENG-2", "createdAt": "2026-12-01T00:00:00Z",
                    "updatedAt": "2026-12-02T00:00:00Z", "completedAt": null,
                    "state": {"name": "Todo"}, "team": {"name": "Engineering"}, "assignee": {"name": "Ana"},
                    "project": {"name": "Launch"}, "labels": {"nodes": [{"name": "bug"}, {"name": "customer"}]}
                }], "pageInfo": {"hasNextPage": false, "endCursor": null}}}}))
            } else {
                json(json!({"data": {"issues": {
                    "nodes": [{
                        "id": "iss1", "identifier": "ENG-1", "title": "Fix login", "priority": 2, "estimate": 3,
                        "url": "https://linear.app/acme/issue/ENG-1", "createdAt": "2026-12-01T00:00:00Z",
                        "updatedAt": "2026-12-02T00:00:00Z", "completedAt": null,
                        "state": {"name": "In Progress"}, "team": {"name": "Eng"}, "assignee": {"name": "Ana"}
                    }],
                    "pageInfo": {"hasNextPage": false, "endCursor": null}
                }}}))
            }
        }
        ("GET", "/v1/users/me") => json(json!({"name": "Ana Bot", "bot": {"owner": {"user": {"name": "Ana"}}}})),
        ("GET", p) if p.starts_with("/v1/databases/") => {
            json(json!({"data_sources": [{"id": "11111111-1111-1111-1111-111111111111", "name": "CRM"}]}))
        }
        ("POST", p) if p.starts_with("/v1/data_sources/") && p.ends_with("/query") => json(json!({
            "has_more": false, "next_cursor": null, "results": [{
                "id": "page1", "created_time": "2026-12-01T00:00:00Z", "last_edited_time": "2026-12-02T00:00:00Z",
                "url": "https://notion.so/page1",
                "properties": {
                    "Name": {"type": "title", "title": [{"plain_text": "Acme"}]},
                    "Stage": {"type": "select", "select": {"name": "Won"}},
                    "Amount": {"type": "number", "number": 1200}
                }
            }]
        })),
        ("GET", "/v0/meta/whoami") => json(json!({"id": "usr1", "email": "ana@acme.test"})),
        ("GET", p) if p.starts_with("/v0/") => json(json!({"records": [{
            "id": "rec1", "createdTime": "2026-12-01T00:00:00Z",
            "fields": {"Company": "Acme", "Seats": 12, "Tags": ["a", "b"]}
        }]})),
        ("POST", "/token") => json(json!({"access_token": "ya29.SECRET_TEMP_TOKEN", "expires_in": 3600})),
        ("POST", p) if p.starts_with("/bigquery/v2/projects/") => json(json!({
            "jobComplete": true,
            "schema": {"fields": [{"name": "id"}, {"name": "name"}, {"name": "amount"}]},
            "rows": [{"f": [{"v": "1"}, {"v": "Acme"}, {"v": "1200"}]}]
        })),
        ("GET", "/api/users/@me/") => json(json!({"email": "ana@acme.test", "first_name": "Ana"})),
        ("GET", "/api/projects/") => json(json!({"results": [
            {"id": 42, "name": "Databrain Prod"},
            {"id": 7, "name": "Staging"}
        ]})),
        ("POST", p) if p.starts_with("/api/projects/") && p.ends_with("/query/") && parsed["query"]["query"].as_str().unwrap_or("").contains("$group_0") => json(json!({
            "columns": ["company", "events", "people", "first_seen", "last_seen"],
            "results": [["acme", 30, 4, "2026-12-01T00:00:00Z", "2026-12-10T00:00:00Z"]]
        })),
        ("POST", p) if p.starts_with("/api/projects/") && p.ends_with("/query/") => json(json!({
            "columns": ["event", "events", "people", "first_seen", "last_seen"],
            "results": [["signup", 12, 5, "2026-12-01T00:00:00Z", "2026-12-10T00:00:00Z"]]
        })),
        ("GET", "/v2/calls") => json(json!({"calls": [{
            "id": "g1", "title": "Acme call", "started": "2026-12-01T10:00:00Z", "duration": 1800,
            "direction": "Outbound", "primaryUserId": "u1", "language": "eng",
            "url": "https://app.gong.io/call?id=g1"
        }]})),
        _ => (StatusCode::NOT_FOUND, format!("unexpected {path}")).into_response(),
    }
}

async fn fake_provider() -> Provider {
    let p = Provider::default();
    *p.mode.lock().unwrap() = "ok";
    let app = Router::new().fallback(fake).with_state(p.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    *p.base.lock().unwrap() = base.clone();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    set_test_base(Some(&base));
    p
}

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}

impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("extra-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        set_test_base(None);
    }
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
    let response = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let code = response.status().as_u16();
    let cookie = response.headers().get(header::SET_COOKIE).map(|h| h.to_str().unwrap().to_owned()).unwrap_or_default();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let mut out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !cookie.is_empty() {
        out["_cookie"] = json!(cookie.split(';').next().unwrap());
    }
    (code, out)
}

async fn signup(app: &Router, name: &str) -> String {
    let (code, out) = call(app, "", "/api/signup", json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"})).await;
    assert_eq!(code, 200, "{out}");
    out["_cookie"].as_str().unwrap().to_string()
}

struct SourceCase {
    name: &'static str,
    connect: Value,
    pull: Value,
    field: &'static str,
    value: &'static str,
}

fn cases() -> Vec<SourceCase> {
    vec![
        SourceCase { name: "hubspot", connect: json!({"token": HUBSPOT_KEY}), pull: json!({"object": "deals"}), field: "stage", value: "Closed Won" },
        SourceCase { name: "salesforce", connect: json!({"token": SF_TOKEN, "instance_url": SF_INSTANCE}), pull: json!({"object": "Account"}), field: "name", value: "Acme" },
        SourceCase { name: "zendesk", connect: json!({"token": ZENDESK_TOKEN, "email": ZENDESK_EMAIL, "subdomain": "acme"}), pull: json!({}), field: "subject", value: "Printer on fire" },
        SourceCase { name: "intercom", connect: json!({"token": INTERCOM_KEY}), pull: json!({}), field: "title", value: "Pricing" },
        SourceCase { name: "stripe", connect: json!({"token": STRIPE_KEY}), pull: json!({"object": "subscriptions"}), field: "amount", value: "49" },
        SourceCase { name: "linear", connect: json!({"token": LINEAR_KEY}), pull: json!({}), field: "identifier", value: "ENG-1" },
        SourceCase { name: "notion", connect: json!({"token": NOTION_KEY}), pull: json!({"database_id": "11111111-1111-1111-1111-111111111111"}), field: "name", value: "Acme" },
        SourceCase { name: "airtable", connect: json!({"token": AIRTABLE_KEY}), pull: json!({"base_id": "appABCDEFGHIJKLMN", "table": "Deals"}), field: "company", value: "Acme" },
        SourceCase { name: "bigquery", connect: json!({"token": BQ_SA}), pull: json!({"dataset": "sales", "table": "deals"}), field: "name", value: "Acme" },
        SourceCase { name: "posthog", connect: json!({"token": POSTHOG_KEY, "region": "us"}), pull: json!({"project_id": 42}), field: "event", value: "signup" },
        SourceCase { name: "gong", connect: json!({"access_key": GONG_KEY, "access_key_secret": GONG_SECRET}), pull: json!({}), field: "title", value: "Acme call" },
    ]
}

async fn connect_pull_save(app: &Router, cookie: &str, c: &SourceCase) -> (Value, Value) {
    let (code, out) = call(app, cookie, &format!("/api/connected/{}", c.name), c.connect.clone()).await;
    assert_eq!(code, 200, "{} connect: {out}", c.name);
    let (code, pulled) = call(app, cookie, &format!("/api/connected/{}/pull", c.name), c.pull.clone()).await;
    assert_eq!(code, 200, "{} pull: {pulled}", c.name);
    let (code, saved) = call(app, cookie, "/api/datasets", json!({
        "name": format!("{}_list", c.name), "provider": c.name, "fields": pulled["fields"], "rows": pulled["rows"],
        "key": pulled["key"], "origin": pulled["origin"], "description": pulled["description"],
    }))
    .await;
    assert_eq!(code, 200, "{} save: {saved}", c.name);
    (pulled, saved)
}

#[tokio::test]
async fn keys_are_sealed_never_reach_a_page_and_lists_stay_with_their_owner() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let other = signup(&f.app, "other").await;

    let mut ids = Vec::new();
    let mut pages = Vec::new();
    for c in cases() {
        let (pulled, saved) = connect_pull_save(&f.app, &owner, &c).await;
        assert!(pulled["fields"].as_array().unwrap().iter().any(|f| f == c.field), "{} fields: {}", c.name, pulled["fields"]);
        assert!(pulled["key"].as_str().is_some_and(|k| !k.is_empty()), "{} has no key", c.name);
        let row = &pulled["rows"][0];
        let got = row[c.field].to_string();
        assert!(got.contains(c.value), "{} {} = {got}", c.name, c.field);
        assert!(pulled["labels"].is_object(), "{} has no labels", c.name);
        ids.push(saved["id"].as_str().unwrap().to_string());
        pages.push(pulled);
    }
    // Status labels for every source, and no key anywhere on a page.
    let (code, status) = call(&f.app, &owner, "/api/connected", Value::Null).await;
    assert_eq!(code, 200, "{status}");
    for c in cases() {
        assert_eq!(status[c.name]["status"], "connected", "{}: {status}", c.name);
    }
    pages.push(status);
    for path in ["/api/context", "/api/connections", "/api/map"] {
        let (code, out) = call(&f.app, &owner, path, Value::Null).await;
        assert_eq!(code, 200, "{path}: {out}");
        pages.push(out);
    }
    for id in &ids {
        let (code, refreshed) = call(&f.app, &owner, &format!("/api/datasets/{id}/refresh"), json!({})).await;
        assert_eq!(code, 200, "refresh {id}: {refreshed}");
        pages.push(refreshed);
    }
    let mut forbidden: Vec<&str> = vec![
        HUBSPOT_KEY, SF_TOKEN, ZENDESK_TOKEN, INTERCOM_KEY, STRIPE_KEY, LINEAR_KEY, NOTION_KEY,
        AIRTABLE_KEY, POSTHOG_KEY, GONG_KEY, GONG_SECRET, "BEGIN PRIVATE KEY", "ya29.", UPSTREAM,
    ];
    forbidden.push("MIIEvQIBADANBgkqhkiG9w0BAQEF");
    for page in &pages {
        let text = page.to_string();
        for secret in &forbidden {
            assert!(!text.contains(secret), "a secret reached a page: {secret}");
        }
    }
    // At rest every credential is sealed, not plain text.
    let kinds: Vec<String> = cases().iter().map(|c| c.name.to_string()).collect();
    let stored: Vec<(String, String)> = f
        .db
        .transact(move |conn, _| {
            let mut q = conn.prepare("SELECT kind, body FROM hand_connectors")?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await
        .unwrap();
    let mut seen_kinds = Vec::new();
    for (kind, body) in &stored {
        if kinds.contains(kind) {
            seen_kinds.push(kind.clone());
            assert!(body.starts_with("v1:"), "{kind} body not sealed");
            for secret in &forbidden {
                assert!(!body.contains(secret), "{kind} stored a secret in plain text");
            }
        }
    }
    seen_kinds.sort();
    let mut expected = kinds.clone();
    expected.sort();
    assert_eq!(seen_kinds, expected);
    // The provider got each key as its own auth header, and nothing else did.
    let seen = provider.seen.lock().unwrap().clone();
    assert!(seen.iter().any(|l| l.starts_with("GET /crm/v3/objects/contacts?") && l.contains(&format!("Bearer {HUBSPOT_KEY} "))));
    assert!(seen.iter().any(|l| l.starts_with("GET /services/data/v68.0/query?") && l.contains(&format!("Bearer {SF_TOKEN} "))));
    assert!(seen.iter().any(|l| l.starts_with("GET /api/v2/users/me.json ") && l.contains("Basic ")));
    assert!(seen.iter().any(|l| l.starts_with("POST /graphql ") && l.ends_with(&format!("{LINEAR_KEY} "))));
    assert!(seen.iter().any(|l| l.starts_with("GET /v1/customers?") && l.contains("2026-12-16.endive")));
    assert!(seen.iter().any(|l| l.starts_with("GET /v1/users/me ") && l.contains("2026-12-01")));
    assert!(seen.iter().any(|l| l.starts_with("GET /conversations?") && l.contains("2.19")));
    assert!(seen.iter().any(|l| l.starts_with("GET /v2/calls?") && l.contains("Basic ")));

    // Another workspace sees nothing and cannot refresh or pull with the key.
    let (_, theirs) = call(&f.app, &other, "/api/context", Value::Null).await;
    assert_eq!(theirs["datasets"], json!([]));
    let (_, status) = call(&f.app, &other, "/api/connected", Value::Null).await;
    for (id, _) in SOURCES {
        assert_eq!(status[id]["status"], "missing", "{id}");
    }
    for id in &ids {
        let (code, _) = call(&f.app, &other, &format!("/api/datasets/{id}/refresh"), json!({})).await;
        assert_eq!(code, 404);
    }
    let before = provider.seen.lock().unwrap().len();
    for c in cases() {
        let (code, out) = call(&f.app, &other, &format!("/api/connected/{}/pull", c.name), c.pull.clone()).await;
        assert_eq!(code, 400, "{}: {out}", c.name);
        assert!(out.to_string().contains("not connected"), "{}: {out}", c.name);
    }
    assert_eq!(provider.seen.lock().unwrap().len(), before, "another workspace's request used a stored key");
}

#[tokio::test]
async fn calls_go_only_to_fixed_hosts_and_sql_never_comes_from_the_body() {
    let _one = SERIAL.lock().await;
    set_test_base(None);
    // Fixed hosts only; account hosts are validated to the provider's domain.
    let (u, private) = endpoint("https://api.hubapi.com/crm/v3/objects/contacts");
    assert_eq!((u.as_str(), private), ("https://api.hubapi.com/crm/v3/objects/contacts", false));
    assert_eq!(salesforce_base(SF_INSTANCE).unwrap(), SF_INSTANCE);
    for bad in [
        "http://acme.my.salesforce.com",
        "https://evil.example",
        "https://login.salesforce.com",
        "https://acme.my.salesforce.com/services/data",
        "https://user@acme.my.salesforce.com",
    ] {
        assert!(salesforce_base(bad).is_err(), "{bad}");
    }
    assert!(zendesk_subdomain("evil.example").is_err());
    assert!(zendesk_subdomain("acme").is_ok());
    assert!(airtable_base_id("appABCDEFGHIJKLMN").is_ok());
    assert!(airtable_base_id("../secret").is_err());
    assert!(notion_id("11111111-1111-1111-1111-111111111111").is_some());
    assert!(notion_id("../databases").is_none());
    assert!(bq_ident("deals").is_ok());
    assert!(bq_ident("deals; DROP TABLE x").is_err());
    assert!(posthog_host("evil").is_err());
    assert!(connectors::parse_my(&json!({"url": "mysql://u:p@db.example:3306/app?ssl-mode=DISABLED"})).is_err());

    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    // Connect body cannot name a host or a URL.
    for (source, body) in [
        ("hubspot", json!({"token": HUBSPOT_KEY, "host": "evil.example"})),
        ("hubspot", json!({"token": HUBSPOT_KEY, "url": "https://evil.example"})),
        ("salesforce", json!({"token": SF_TOKEN, "instance_url": "https://evil.example"})),
        ("zendesk", json!({"token": ZENDESK_TOKEN, "email": ZENDESK_EMAIL, "subdomain": "evil.example"})),
        ("stripe", json!({"token": "sk_live_not-restricted"})),
        ("stripe", json!({"token": STRIPE_KEY, "host": "evil.example"})),
        ("linear", json!({"token": "has space"})),
        ("notion", json!({"token": NOTION_KEY, "url": "https://evil.example"})),
        ("airtable", json!({"token": "not-a-pat"})),
        ("bigquery", json!({"token": "{}"})),
        ("posthog", json!({"token": POSTHOG_KEY, "region": "evil"})),
        ("gong", json!({"access_key": GONG_KEY, "access_key_secret": GONG_SECRET, "host": "evil.example"})),
        ("mysql", json!({"url": "postgres://u:p@db.example/app"})),
    ] {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{source}"), body).await;
        assert_eq!(code, 400, "{source}: {out}");
    }
    for c in cases() {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{}", c.name), c.connect.clone()).await;
        assert_eq!(code, 200, "{} connect: {out}", c.name);
    }
    // Pull bodies cannot carry SQL, SOQL or unknown fields, and object names
    // are an allowlist.
    let before = provider.seen.lock().unwrap().len();
    for (source, body) in [
        ("hubspot", json!({"object": "contacts", "soql": "SELECT * FROM Contact"})),
        ("hubspot", json!({"object": "Account"})),
        ("salesforce", json!({})),
        ("salesforce", json!({"object": "Account", "soql": "SELECT Id FROM Account"})),
        ("salesforce", json!({"object": "Account; DROP TABLE x"})),
        ("stripe", json!({"object": "customers", "sql": "SELECT * FROM charges"})),
        ("notion", json!({"database_id": "11111111-1111-1111-1111-111111111111", "sql": "SELECT 1"})),
        ("airtable", json!({"base_id": "appABCDEFGHIJKLMN", "table": "../meta/whoami"})),
        ("bigquery", json!({"dataset": "sales", "table": "deals", "query": "DROP TABLE x"})),
        ("bigquery", json!({"dataset": "sales; DROP", "table": "deals"})),
        ("posthog", json!({"project_id": "1", "query": "SELECT * FROM events"})),
        ("posthog", json!({"project_id": "1; DROP"})),
        ("mysql", json!({"table": "deals", "query": "DROP TABLE deals"})),
    ] {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{source}/pull"), body).await;
        assert_eq!(code, 400, "{source}: {out}");
    }
    assert_eq!(provider.seen.lock().unwrap().len(), before, "a refused pull still called the provider");

    // Salesforce pulls send the fixed query, never caller text.
    let (code, out) = call(&f.app, &owner, "/api/connected/salesforce/pull", json!({"object": "Opportunity"})).await;
    assert_eq!(code, 200, "{out}");
    let seen = provider.seen.lock().unwrap().clone();
    let sf_line = seen.iter().find(|l| l.contains("FROM%20Opportunity")).expect("fixed SOQL was not sent");
    assert!(sf_line.contains("SELECT%20Id%2C%20Name%2C%20AccountId") || sf_line.contains("SELECT%20Id,%20Name"), "{sf_line}");
    assert!(!sf_line.contains("DROP") && !sf_line.contains("SELECT%20Id%20FROM%20Account%20LIMIT%201"), "{sf_line}");

    // A provider that redirects is refused and its redirect target is never called.
    *provider.mode.lock().unwrap() = "redirect";
    let (code, out) = call(&f.app, &owner, "/api/connected/hubspot", json!({"token": HUBSPOT_KEY})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out.to_string().contains("redirect"), "{out}");
    *provider.mode.lock().unwrap() = "ok";
    let seen = provider.seen.lock().unwrap().clone();
    assert!(!seen.iter().any(|l| l.contains("/elsewhere")), "{seen:?}");
    let allowed = [
        "GET /crm/v3/objects/", "GET /crm/v3/pipelines/deals", "GET /services/data/v68.0/query",
        "GET /api/v2/users/me.json", "GET /api/v2/tickets.json", "GET /conversations",
        "GET /v1/customers", "GET /v1/subscriptions", "POST /graphql", "GET /v1/users/me",
        "GET /v1/databases/", "POST /v1/data_sources/", "GET /v0/meta/whoami", "GET /v0/",
        "POST /token", "POST /bigquery/v2/projects/", "GET /api/users/@me/", "POST /api/projects/",
        "GET /v2/calls",
    ];
    assert!(
        seen.iter().all(|l| allowed.iter().any(|a| l.starts_with(a))),
        "{seen:?}"
    );
}

#[tokio::test]
async fn provider_errors_read_plain_and_a_refused_key_is_not_saved() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    for c in cases() {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{}", c.name), c.connect.clone()).await;
        assert_eq!(code, 200, "{}: {out}", c.name);
    }
    *provider.mode.lock().unwrap() = "refuse";
    for c in cases() {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{}/pull", c.name), c.pull.clone()).await;
        assert_eq!(code, 400, "{}: {out}", c.name);
        let text = out.to_string();
        assert!(text.contains("did not accept"), "{}: {text}", c.name);
        assert!(!text.contains(UPSTREAM) && !text.contains("127.0.0.1"), "{text}");
    }
    *provider.mode.lock().unwrap() = "boom";
    for c in cases() {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{}/pull", c.name), c.pull.clone()).await;
        assert_eq!(code, 400, "{}: {out}", c.name);
        let text = out.to_string();
        assert!(text.contains("could not answer (status 500)"), "{}: {text}", c.name);
        assert!(!text.contains(UPSTREAM) && !text.contains("127.0.0.1"), "{text}");
    }
    // A key the provider refuses is never saved.
    let other = signup(&f.app, "other").await;
    *provider.mode.lock().unwrap() = "refuse";
    for c in cases() {
        let (code, out) = call(&f.app, &other, &format!("/api/connected/{}", c.name), c.connect.clone()).await;
        assert_eq!(code, 400, "{}: {out}", c.name);
        let text = out.to_string();
        assert!(text.contains("did not accept"), "{}: {text}", c.name);
        assert!(!text.contains(UPSTREAM) && !text.contains("127.0.0.1"), "{text}");
    }
    let (_, status) = call(&f.app, &other, "/api/connected", Value::Null).await;
    for (id, _) in SOURCES {
        assert_eq!(status[id]["status"], "missing", "{id}");
    }
}

#[tokio::test]
async fn mysql_refuses_private_addresses_and_never_saves_a_failed_key() {
    let _one = SERIAL.lock().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    for body in [
        json!({"url": "mysql://reader:SECRET_PW@10.0.0.5:3306/app"}),
        json!({"url": "mysql://reader:SECRET_PW@169.254.169.254:3306/app"}),
        json!({"url": "mysql://reader:SECRET_PW@db.example:3306/app", "query": "DROP TABLE x"}),
        json!({"url": "mysql://reader:SECRET_PW@db.example/app?ssl-mode=DISABLED"}),
        json!({"url": "mysql://db.example/app"}),
    ] {
        let (code, out) = call(&f.app, &owner, "/api/connected/mysql", body.clone()).await;
        assert_eq!(code, 400, "{body}: {out}");
        let text = out.to_string();
        assert!(!text.contains("SECRET_PW") && !text.contains("127.0.0.1"), "{text}");
    }
    let (code, out) = call(&f.app, &owner, "/api/connected/mysql", json!({"url": "mysql://reader:SECRET_PW@10.0.0.5:3306/app"})).await;
    assert_eq!(code, 400);
    assert!(out.to_string().contains("private"), "{out}");
    let (_, status) = call(&f.app, &owner, "/api/connected", Value::Null).await;
    assert_eq!(status["mysql"]["status"], "missing");
}


fn le_int(n: usize) -> Vec<u8> {
    if n < 251 {
        vec![n as u8]
    } else if n < 65536 {
        vec![0xfc, (n & 0xff) as u8, (n >> 8) as u8]
    } else {
        vec![0xfd, (n & 0xff) as u8, ((n >> 8) & 0xff) as u8, ((n >> 16) & 0xff) as u8]
    }
}

fn le_str(s: &str) -> Vec<u8> {
    let mut v = le_int(s.len());
    v.extend_from_slice(s.as_bytes());
    v
}

async fn write_pkt(s: &mut TcpStream, seq: u8, payload: &[u8]) -> std::io::Result<()> {
    let len = payload.len();
    let mut out = vec![(len & 0xff) as u8, ((len >> 8) & 0xff) as u8, ((len >> 16) & 0xff) as u8, seq];
    out.extend_from_slice(payload);
    s.write_all(&out).await
}

async fn read_pkt(s: &mut TcpStream) -> Option<(u8, Vec<u8>)> {
    let mut head = [0u8; 4];
    s.read_exact(&mut head).await.ok()?;
    let len = (head[0] as usize) | ((head[1] as usize) << 8) | ((head[2] as usize) << 16);
    let mut body = vec![0u8; len];
    s.read_exact(&mut body).await.ok()?;
    Some((head[3], body))
}

async fn write_result(s: &mut TcpStream, cols: &[&str], rows: &[Vec<&str>]) -> std::io::Result<()> {
    let mut seq = 1u8;
    write_pkt(s, seq, &le_int(cols.len())).await?;
    seq = seq.wrapping_add(1);
    for c in cols {
        let mut col = Vec::new();
        col.extend(le_str("def"));
        col.extend(le_str(""));
        col.extend(le_str(""));
        col.extend(le_str(""));
        col.extend(le_str(c));
        col.extend(le_str(""));
        col.push(0x0c);
        col.extend_from_slice(&0x21u16.to_le_bytes());
        col.extend_from_slice(&1024u32.to_le_bytes());
        col.push(0xfd);
        col.extend_from_slice(&0u16.to_le_bytes());
        col.push(0);
        col.extend_from_slice(&[0, 0]);
        write_pkt(s, seq, &col).await?;
        seq = seq.wrapping_add(1);
    }
    write_pkt(s, seq, &[0xfe, 0, 0, 2, 0, 0]).await?;
    seq = seq.wrapping_add(1);
    for r in rows {
        let mut row = Vec::new();
        for v in r {
            row.extend(le_str(v));
        }
        write_pkt(s, seq, &row).await?;
        seq = seq.wrapping_add(1);
    }
    write_pkt(s, seq, &[0xfe, 0, 0, 2, 0, 0]).await
}

async fn mysql_conn(mut s: TcpStream, seen: Arc<Mutex<Vec<String>>>) -> std::io::Result<()> {
    let caps: u32 = 0x0008_A20D;
    let mut hs = Vec::new();
    hs.push(0x0a);
    hs.extend_from_slice(b"8.0.36\0");
    hs.extend_from_slice(&1u32.to_le_bytes());
    hs.extend_from_slice(b"abcdefgh");
    hs.push(0);
    hs.extend_from_slice(&(caps as u16).to_le_bytes());
    hs.push(0x21);
    hs.extend_from_slice(&2u16.to_le_bytes());
    hs.extend_from_slice(&((caps >> 16) as u16).to_le_bytes());
    hs.push(21);
    hs.extend_from_slice(&[0u8; 10]);
    hs.extend_from_slice(b"ijklmnopqrst\0");
    hs.extend_from_slice(b"mysql_native_password\0");
    write_pkt(&mut s, 0, &hs).await?;
    if read_pkt(&mut s).await.is_none() {
        return Ok(());
    }
    write_pkt(&mut s, 2, &[0, 0, 0, 2, 0, 0, 0]).await?;
    loop {
        let Some((_, p)) = read_pkt(&mut s).await else { break };
        if p.is_empty() {
            continue;
        }
        match p[0] {
            0x01 => break,
            0x03 => {
                let sql = String::from_utf8_lossy(&p[1..]).to_string();
                seen.lock().unwrap().push(sql.clone());
                let up = sql.trim().to_ascii_uppercase();
                if up.starts_with("SELECT TABLE_NAME") {
                    write_result(&mut s, &["TABLE_NAME"], &[vec!["deals"]]).await?;
                } else if up.starts_with("SELECT * FROM") {
                    write_result(&mut s, &["id", "name"], &[vec!["1", "Acme"], vec!["2", "Bo"]]).await?;
                } else {
                    write_pkt(&mut s, 1, &[0, 0, 0, 2, 0, 0, 0]).await?;
                }
            }
            _ => write_pkt(&mut s, 1, &[0, 0, 0, 2, 0, 0, 0]).await?,
        }
    }
    Ok(())
}

async fn fake_mysql() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen2 = seen.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let seen = seen2.clone();
            tokio::spawn(async move {
                let _ = mysql_conn(stream, seen).await;
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn mysql_reads_one_table_read_only_and_keeps_its_password_sealed() {
    let _one = SERIAL.lock().await;
    set_test_base(None);
    let (port, seen) = fake_mysql().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let other = signup(&f.app, "other").await;
    let url = format!("mysql://reader:SECRET_MYSQL_PW@127.0.0.1:{port}/app");
    let (code, out) = call(&f.app, &owner, "/api/connected/mysql", json!({"url": url})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["tables"], json!(1));
    let (code, pulled) = call(&f.app, &owner, "/api/connected/mysql/pull", json!({"table": "deals"})).await;
    assert_eq!(code, 200, "{pulled}");
    assert_eq!(pulled["rows"][0]["name"], "Acme");
    assert_eq!(pulled["key"], "id");
    let (code, saved) = call(&f.app, &owner, "/api/datasets", json!({
        "name": "mysql_deals", "provider": "mysql", "fields": pulled["fields"], "rows": pulled["rows"],
        "key": pulled["key"], "origin": pulled["origin"], "description": pulled["description"],
    }))
    .await;
    assert_eq!(code, 200, "{saved}");
    let (code, refreshed) = call(&f.app, &owner, &format!("/api/datasets/{}/refresh", saved["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(code, 200, "{refreshed}");
    assert_eq!(refreshed["rows"].as_array().unwrap().len(), 2);
    for path in ["/api/connected", "/api/context", "/api/map", "/api/connections"] {
        let (code, page) = call(&f.app, &owner, path, Value::Null).await;
        assert_eq!(code, 200, "{path}: {page}");
        assert!(!page.to_string().contains("SECRET_MYSQL_PW"), "{path} leaked the password");
    }
    let stored: String = f
        .db
        .transact(|conn, _| {
            let body: String = conn.query_row("SELECT body FROM hand_connectors WHERE kind='mysql'", [], |r| r.get(0))?;
            Ok(body)
        })
        .await
        .unwrap();
    assert!(stored.starts_with("v1:") && !stored.contains("SECRET_MYSQL_PW"));
    let (code, _) = call(&f.app, &other, &format!("/api/datasets/{}/refresh", saved["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(code, 404);
    let before = seen.lock().unwrap().len();
    let (code, out) = call(&f.app, &other, "/api/connected/mysql/pull", json!({"table": "deals"})).await;
    assert_eq!(code, 400, "{out}");
    assert_eq!(seen.lock().unwrap().len(), before);
    let queries = seen.lock().unwrap().clone();
    assert!(queries.iter().any(|q| q.contains("START TRANSACTION READ ONLY")), "{queries:?}");
    assert!(queries.iter().any(|q| q.starts_with("SELECT * FROM `deals` LIMIT 200")), "{queries:?}");
    assert!(!queries.iter().any(|q| q.contains("DROP") || q.contains("SECRET")), "{queries:?}");
}

#[tokio::test]
async fn linear_lists_teams_filters_by_team_and_reads_labels_priority_and_description() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, out) = call(&f.app, &owner, "/api/connected/linear", json!({"token": LINEAR_KEY})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&f.app, &owner, "/api/connected/linear/teams", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["teams"][0], json!({"id": "team-1", "name": "Engineering", "key": "ENG"}));
    assert_eq!(out["teams"].as_array().unwrap().len(), 2);

    // Every team: priority is a word, and the issue carries labels, project and description.
    let (code, out) = call(&f.app, &owner, "/api/connected/linear/pull", json!({})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"][0]["priority"], json!("High"), "priority 2 is High");
    assert!(out["fields"].as_array().unwrap().iter().any(|f| f == "labels"));
    assert!(out["fields"].as_array().unwrap().iter().any(|f| f == "project"));
    assert!(out["fields"].as_array().unwrap().iter().any(|f| f == "description"));
    assert_eq!(out["origin"], json!("linear"));

    // One team: only its issues, and the saved origin keeps the filter.
    let (code, out) = call(&f.app, &owner, "/api/connected/linear/pull", json!({"team": "team-1"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["origin"], json!("linear:team-1"));
    let row = &out["rows"][0];
    assert_eq!(row["identifier"], json!("ENG-2"));
    assert_eq!(row["priority"], json!("Urgent"));
    assert_eq!(row["labels"], json!("bug, customer"));
    assert_eq!(row["project"], json!("Launch"));
    assert_eq!(row["description"], json!("Only ENG issues"));

    let (code, out) = call(&f.app, &owner, "/api/connected/linear/pull", json!({"team": "../evil"})).await;
    assert_eq!(code, 400, "{out}");
    let (code, out) = call(&f.app, &owner, "/api/connected/linear/pull", json!({"team": "team-1", "sql": "x"})).await;
    assert_eq!(code, 400, "{out}");
    *provider.mode.lock().unwrap() = "ok";
}

#[tokio::test]
async fn posthog_lists_projects_from_the_key_and_summarizes_per_company_or_group() {
    let _one = SERIAL.lock().await;
    let provider = fake_provider().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, out) = call(&f.app, &owner, "/api/connected/posthog", json!({"token": POSTHOG_KEY, "region": "us"})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&f.app, &owner, "/api/connected/posthog/projects", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["projects"], json!([{"id": "42", "name": "Databrain Prod"}, {"id": "7", "name": "Staging"}]));
    assert!(!out.to_string().contains(POSTHOG_KEY));

    // Per event still works and keeps its origin.
    let (code, out) = call(&f.app, &owner, "/api/connected/posthog/pull", json!({"project_id": "42"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["origin"], json!("posthog:42"));
    assert_eq!(out["rows"][0]["event"], json!("signup"));

    // Per company or group (group analytics), with a saved origin that refreshes the same way.
    let (code, out) = call(&f.app, &owner, "/api/connected/posthog/pull", json!({"project_id": "42", "breakdown": "group", "group_index": "0"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["origin"], json!("posthog:42:group:0"));
    assert_eq!(out["rows"][0]["company"], json!("acme"));
    assert_eq!(out["rows"][0]["events"], json!(30));
    assert!(out["fields"].as_array().unwrap().iter().any(|f| f == "company"));
    let (code, saved) = call(&f.app, &owner, "/api/datasets", json!({
        "name": "posthog_companies", "provider": "posthog", "fields": out["fields"], "rows": out["rows"],
        "key": out["key"], "origin": out["origin"], "description": out["description"],
    }))
    .await;
    assert_eq!(code, 200, "{saved}");
    let (code, again) = call(&f.app, &owner, &format!("/api/datasets/{}/refresh", saved["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(code, 200, "{again}");
    assert_eq!(again["rows"][0]["company"], json!("acme"));

    // Bad breakdown inputs are refused without calling the provider.
    for body in [
        json!({"project_id": "42", "breakdown": "user"}),
        json!({"project_id": "42", "breakdown": "group", "group_index": "9"}),
        json!({"project_id": "42", "breakdown": "group", "group_index": "0; DROP"}),
        json!({"project_id": "42", "breakdown": "group", "group_index": "0", "query": "SELECT 1"}),
    ] {
        let (code, out) = call(&f.app, &owner, "/api/connected/posthog/pull", body.clone()).await;
        assert_eq!(code, 400, "{body}: {out}");
    }
    *provider.mode.lock().unwrap() = "ok";
}
