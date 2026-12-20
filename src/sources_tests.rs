// Boundary tests for the connect flow: OpenAPI and MCP egress rules, secrets
// that never reach a page, the sample dataset, and the workspace role guard.
use super::*;
use crate::{api::router, db::Database, model::token};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target")
            .join(format!("test-{}", token()))
            .join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self {
            path: path.clone(),
            db: db.clone(),
            app: router(db, path.with_extension("dist")),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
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
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn signup(app: &Router, name: &str) -> String {
    let req = Request::post("/api/signup")
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"name":name,"email":format!("{name}@example.test"),"password":"test-password"}).to_string(),
        ))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
    cookie.split(';').next().unwrap().into()
}

async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out) = call(app, owner, "/api/members/invite",
        json!({"email":format!("{name}@example.test"),"role":role})).await;
    assert_eq!(code, 200, "{out}");
    let link = out["token"].as_str().unwrap().to_owned();
    let member = signup(app, name).await;
    let (code, out) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    member
}

fn refused(code: u16, out: &Value) -> bool {
    code == 403 && out["code"] == "ROLE_FORBIDDEN"
}

async fn serve(api: Router) -> std::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    addr
}

#[tokio::test]
async fn openapi_and_mcp_refuse_private_metadata_and_plain_http_hosts() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    for bad in [
        "http://api.example.com/openapi.json",
        "https://127.0.0.1/openapi.json",
        "https://10.0.0.5/openapi.json",
        "https://169.254.169.254/latest/meta-data",
        "https://localhost:8443/openapi.json",
        "https://[::1]/openapi.json",
        "https://user:pass@api.example.com/openapi.json",
        "https://api.example.com/openapi.json?key=1",
    ] {
        for path in ["/api/sources/openapi", "/api/sources/mcp"] {
            let (code, out) = call(&fx.app, &owner, path, json!({"url": bad})).await;
            assert_eq!(code, 400, "{path} accepted {bad}: {out}");
        }
    }
    let (_, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    let status = |kind: &str| health["sources"].as_array().unwrap().iter().find(|s| s["id"] == kind).unwrap()["status"].clone();
    assert_eq!(status("openapi"), json!("missing"));
    assert_eq!(status("mcp"), json!("missing"));
}

#[tokio::test]
async fn openapi_and_mcp_refuse_redirects() {
    let api = Router::new().fallback(|| async {
        (
            StatusCode::FOUND,
            [(header::LOCATION, "https://elsewhere.example/steal")],
        )
            .into_response()
    });
    let addr = serve(api).await;
    set_test_host("redirect.example.test", addr);
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    for path in ["/api/sources/openapi", "/api/sources/mcp"] {
        let (code, out) = call(&fx.app, &owner, path, json!({"url": "https://redirect.example.test/spec.json"})).await;
        assert_eq!(code, 400, "{path}: {out}");
        assert!(out["error"].as_str().unwrap_or("").contains("Redirect"), "{out}");
    }
    clear_test_host("redirect.example.test");
}

fn openapi_doc() -> Value {
    json!({
        "openapi": "3.0.3",
        "info": {"title": "Sample CRM", "version": "1"},
        "paths": {
            "/deals": {
                "get": {
                    "summary": "List deals",
                    "parameters": [{"name": "stage", "in": "query", "required": false, "schema": {"type": "string"}}],
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "array", "items": {"$ref": "#/components/schemas/Deal"}}}}}}
                }
            },
            "/deals/wrapped": {
                "get": {
                    "summary": "Wrapped deals",
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {"items": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string"}, "name": {"type": "string"}}}}}}}}}}
                }
            },
            "/deals/{id}": {
                "get": {
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "array", "items": {"type": "object"}}}}}}
                }
            },
            "/deals/new": {"post": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "array", "items": {"type": "object"}}}}}}}},
            "/search": {
                "get": {
                    "parameters": [{"name": "q", "in": "query", "required": true, "schema": {"type": "string"}}],
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "array", "items": {"type": "object"}}}}}}
                }
            },
            "/summary": {
                "get": {
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {"total": {"type": "number"}}}}}}}
                }
            },
            "/accounts": {
                "get": {
                    "summary": "List accounts",
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "array", "items": {"$ref": "#/components/schemas/Account"}}}}}}
                }
            }
        },
        "components": {"schemas": {
            "Deal": {"type": "object", "properties": {
                "id": {"type": "string"}, "name": {"type": "string"}, "stage": {"type": "string"}, "amount": {"type": "number"}
            }},
            "Account": {"type": "object", "properties": {
                "id": {"type": "string"}, "name": {"type": "string"}
            }}
        }}
    })
}

const OPENAPI_TOKEN: &str = "SECRET-OPENAPI-TOKEN";
const MCP_TOKEN: &str = "SECRET-MCP-TOKEN";

async fn openapi_server() -> std::net::SocketAddr {
    let doc = Arc::new(openapi_doc());
    let api = Router::new()
        .route("/openapi.json", get(move || {
            let doc = doc.clone();
            async move { Json((*doc).clone()) }
        }))
        .route("/deals", get(|| async {
            Json(json!([
                {"id": "D1", "name": "Bluepeak fleet", "stage": "Negotiation", "amount": 86000, "secret_note": "never stored"},
                {"id": "D2", "name": "Cedartail expansion", "stage": "Proposal", "amount": 120000}
            ]))
        }))
        .route("/deals/wrapped", get(|| async {
            Json(json!({"items": [{"id": "D3", "name": "Wrapped deal"}]}))
        }))
        .route("/accounts", get(|headers: header::HeaderMap| async move {
            let ok = headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v == format!("Bearer {OPENAPI_TOKEN}"));
            if !ok {
                return (StatusCode::UNAUTHORIZED, Json(json!({"error": "no"}))).into_response();
            }
            Json(json!([{"id": "A1", "name": "Arbor Coffee"}])).into_response()
        }));
    serve(api).await
}

#[tokio::test]
async fn openapi_source_lists_array_endpoints_and_turns_one_into_a_list() {
    let addr = openapi_server().await;
    set_test_host("spec.example.test", addr);
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;

    // A wrong token connects (the document is public) but the token-protected
    // endpoint refuses it with a plain error, not a leak.
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi", json!({"url": "https://spec.example.test/openapi.json", "token": "WRONG"})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/accounts"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap_or("").contains("refused the token"), "{out}");

    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi", json!({"url": "https://spec.example.test/openapi.json", "token": OPENAPI_TOKEN})).await;
    assert_eq!(code, 200, "{out}");
    assert!(!out.to_string().contains(OPENAPI_TOKEN), "token leaked: {out}");
    let paths: Vec<&str> = out["endpoints"].as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["/accounts", "/deals", "/deals/wrapped"]);
    let deals = &out["endpoints"][1];
    assert_eq!(deals["fields"], json!([
        {"name": "amount", "type": "number"}, {"name": "id", "type": "text"},
        {"name": "name", "type": "text"}, {"name": "stage", "type": "text"}
    ]));
    assert_eq!(deals["query"], json!(["stage"]));

    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/deals", "query": {"stage": "Proposal"}})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["fields"], json!(["amount", "id", "name", "stage"]));
    assert_eq!(out["rows"].as_array().unwrap().len(), 2);
    assert!(out["rows"][0].get("secret_note").is_none());

    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/deals/wrapped"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"], json!([{"id": "D3", "name": "Wrapped deal"}]));

    // An endpoint behind the token reads with the stored token, never the page.
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/accounts"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"], json!([{"id": "A1", "name": "Arbor Coffee"}]));

    // Saving it as a list uses the ordinary datasets route.
    let (code, saved) = call(&fx.app, &owner, "/api/datasets", json!({
        "name": "Deal", "provider": "openapi", "description": "List deals",
        "fields": ["id", "name", "stage", "amount"],
        "rows": [{"id": "D1", "name": "Bluepeak fleet", "stage": "Negotiation", "amount": 86000}],
        "key": "id", "origin": "spec.example.test /deals"
    })).await;
    assert_eq!(code, 200, "{saved}");
    assert_eq!(saved["provider"], json!("openapi"));

    // Health checks the document live and reports ok.
    let (code, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    assert_eq!(code, 200, "{health}");
    let entry = health["sources"].as_array().unwrap().iter().find(|s| s["id"] == "openapi").unwrap().clone();
    assert_eq!(entry["status"], json!("ok"), "{entry}");

    // Credentials never reach any page.
    for path in ["/api/sources/health", "/api/state", "/api/context", "/api/map", "/api/connections"] {
        let (_, page) = call(&fx.app, &owner, path, Value::Null).await;
        assert!(!page.to_string().contains(OPENAPI_TOKEN), "token leaked on {path}");
    }

    let (code, _) = call(&fx.app, &owner, "/api/sources/openapi/remove", json!({})).await;
    assert_eq!(code, 200);
    clear_test_host("spec.example.test");
}

fn mcp_server() -> Router {
    let calls = Arc::new(Mutex::new(0usize));
    Router::new().route("/mcp", post(move |headers: HeaderMap, Json(body): Json<Value>| {
        let calls = calls.clone();
        async move {
            let ok = headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v == format!("Bearer {MCP_TOKEN}"));
            if !ok {
                return (StatusCode::UNAUTHORIZED, Json(json!({"error": "no"}))).into_response();
            }
            let method = body["method"].as_str().unwrap_or("");
            let id = body["id"].clone();
            let session_header: header::HeaderName = "mcp-session-id".parse().unwrap();
            match method {
                "initialize" => (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/json"), (session_header, "sess-123")],
                    Json(json!({"jsonrpc": "2.0", "id": id, "result": {
                        "protocolVersion": "2025-06-18", "capabilities": {"tools": {}, "resources": {}},
                        "serverInfo": {"name": "fake", "version": "1"}
                    }})).to_string(),
                ).into_response(),
                "notifications/initialized" => StatusCode::ACCEPTED.into_response(),
                "tools/list" => {
                    let mut n = calls.lock().unwrap();
                    *n += 1;
                    // Answer this one as an SSE stream, as streamable HTTP servers may.
                    let payload = json!({"jsonrpc": "2.0", "id": id, "result": {"tools": [
                        {"name": "list_deals", "description": "List deals", "inputSchema": {"type": "object", "properties": {"stage": {"type": "string"}}, "required": []}},
                        {"name": "deals_for_account", "description": "Deals for one account", "inputSchema": {"type": "object", "properties": {"account_id": {"type": "string"}}, "required": ["account_id"]}},
                        {"name": "create_deal", "description": "Create a deal", "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}}},
                        {"name": "bulk_import", "description": "Import", "annotations": {"readOnlyHint": true}, "inputSchema": {"type": "object", "properties": {"dry": {"type": "boolean"}}}},
                        {"name": "weird_tool", "inputSchema": {"type": "object", "properties": {"cfg": {"type": "object"}}, "required": ["cfg"]}}
                    ]}});
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        format!("event: message\ndata: {payload}\n\n"),
                    ).into_response()
                }
                "resources/list" => (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/json")],
                    Json(json!({"jsonrpc": "2.0", "id": id, "result": {"resources": [
                        {"uri": "untl://deals", "name": "Deals", "description": "All deals"}
                    ]}})).to_string(),
                ).into_response(),
                "tools/call" => {
                    let name = body["params"]["name"].as_str().unwrap_or("");
                    let result = match name {
                        "list_deals" => json!({
                            "content": [{"type": "text", "text": json!([
                                {"id": "D1", "name": "Bluepeak fleet", "stage": "Negotiation"},
                                {"id": "D2", "name": "Cedartail expansion", "stage": "Proposal"}
                            ]).to_string()}]
                        }),
                        "deals_for_account" => {
                            if body["params"]["arguments"]["account_id"] != "ACC-1" {
                                return (
                                    StatusCode::OK,
                                    [(header::CONTENT_TYPE, "application/json")],
                                    Json(json!({"jsonrpc": "2.0", "id": id, "result": {"isError": true, "content": [{"type": "text", "text": "unknown account"}]}})).to_string(),
                                ).into_response();
                            }
                            json!({"structuredContent": {"deals": [{"id": "D9", "name": "Only deal"}]}})
                        }
                        "bulk_import" => json!({"structuredContent": {"rows": [{"id": "D10", "name": "Imported"}]}}),
                        _ => return (StatusCode::OK, [(header::CONTENT_TYPE, "application/json")], Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "no such tool"}})).to_string()).into_response(),
                    };
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "application/json")],
                        Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).to_string(),
                    ).into_response()
                }
                _ => (StatusCode::OK, [(header::CONTENT_TYPE, "application/json")], Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "unknown"}})).to_string()).into_response(),
            }
        }
    }))
}

#[tokio::test]
async fn mcp_source_lists_read_tools_and_turns_one_into_a_list() {
    let addr = serve(mcp_server()).await;
    set_test_host("mcp.example.test", addr);
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp", json!({"url": "https://mcp.example.test/mcp"})).await;
    assert_eq!(code, 400, "missing token must fail: {out}");
    assert!(out["error"].as_str().unwrap_or("").contains("needs a token"), "{out}");

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp", json!({"url": "https://mcp.example.test/mcp", "token": MCP_TOKEN})).await;
    assert_eq!(code, 200, "{out}");
    assert!(!out.to_string().contains(MCP_TOKEN), "token leaked: {out}");
    let names: Vec<&str> = out["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["list_deals", "deals_for_account", "bulk_import"]);
    assert_eq!(out["resources"][0]["uri"], json!("untl://deals"));

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "list_deals"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["fields"], json!(["id", "name", "stage"]));
    assert_eq!(out["rows"].as_array().unwrap().len(), 2);

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "deals_for_account", "args": {"account_id": "ACC-1"}})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"], json!([{"id": "D9", "name": "Only deal"}]));

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "deals_for_account", "args": {}})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap_or("").contains("required arguments"), "{out}");

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "create_deal"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap_or("").contains("Only read tools"), "{out}");

    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "bulk_import", "args": {"dry": true}})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"], json!([{"id": "D10", "name": "Imported"}]));

    let (code, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    assert_eq!(code, 200, "{health}");
    let entry = health["sources"].as_array().unwrap().iter().find(|s| s["id"] == "mcp").unwrap().clone();
    assert_eq!(entry["status"], json!("ok"), "{entry}");
    for path in ["/api/sources/health", "/api/state", "/api/context", "/api/map", "/api/connections"] {
        let (_, page) = call(&fx.app, &owner, path, Value::Null).await;
        assert!(!page.to_string().contains(MCP_TOKEN), "token leaked on {path}");
    }
    let (code, _) = call(&fx.app, &owner, "/api/sources/mcp/remove", json!({})).await;
    assert_eq!(code, 200);
    clear_test_host("mcp.example.test");
}

#[tokio::test]
async fn sample_saas_dataset_loads_five_linked_lists_once() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let (code, out) = call(&fx.app, &owner, "/api/sources/sample", json!({})).await;
    assert_eq!(code, 200, "{out}");
    let names: Vec<&str> = out["datasets"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Account", "Contact", "Deal", "Ticket", "Product usage"]);
    assert_eq!(out["edges"].as_array().unwrap().len(), 4);
    let deals = &out["datasets"][2];
    let stages: Vec<&str> = deals["rows"].as_array().unwrap().iter().filter_map(|r| r["stage"].as_str()).collect();
    assert!(stages.contains(&"Negotiation") && stages.contains(&"Closed won"));
    let (code, map) = call(&fx.app, &owner, "/api/map", Value::Null).await;
    assert_eq!(code, 200);
    let objects = map["objects"].as_array().unwrap();
    assert_eq!(objects.len(), 5);
    assert_eq!(map["links"].as_array().unwrap().len(), 4);
    let (code, again) = call(&fx.app, &owner, "/api/sources/sample", json!({})).await;
    assert_eq!(code, 409, "{again}");
}

#[tokio::test]
async fn job_sample_and_requests_follow_workspace_roles() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let viewer = join(&fx.app, &owner, "viewer", "viewer").await;
    let builder = join(&fx.app, &owner, "builder", "builder").await;

    let (code, out) = call(&fx.app, &owner, "/api/workspace/job", json!({"job": "sales-poc"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["job"], json!("sales-poc"));
    let (_, out) = call(&fx.app, &builder, "/api/workspace/job", Value::Null).await;
    assert_eq!(out["job"], json!("sales-poc"));
    let (code, _) = call(&fx.app, &owner, "/api/workspace/job", json!({"job": "not-a-job"})).await;
    assert_eq!(code, 400);

    // A viewer cannot pick a job, request a source or load data; a builder can.
    for (path, body) in [
        ("/api/workspace/job", json!({"job": "other"})),
        ("/api/sources/request", json!({"name": "HubSpot"})),
        ("/api/sources/sample", json!({})),
        ("/api/sources/openapi", json!({"url": "https://api.example.com/openapi.json"})),
    ] {
        let (code, out) = call(&fx.app, &viewer, path, body.clone()).await;
        assert!(refused(code, &out), "viewer {path}: {code} {out}");
        let (code, out) = call(&fx.app, &builder, path, body).await;
        assert!(!refused(code, &out), "builder {path}: {code} {out}");
    }

    // Another workspace has its own job and sample state.
    let other = signup(&fx.app, "other").await;
    let (_, out) = call(&fx.app, &other, "/api/workspace/job", Value::Null).await;
    assert_eq!(out["job"], Value::Null);
}

#[test]
fn openapi_lists_only_callable_array_endpoints_and_tracks_changes() {
    let doc = openapi_doc();
    let endpoints = list_endpoints(&doc).unwrap();
    let paths: Vec<&str> = endpoints.iter().map(|e| e["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["/accounts", "/deals", "/deals/wrapped"]);
    assert_eq!(endpoints[2]["arrayField"], json!("items"));
    let signature = endpoints_signature(&endpoints);
    let mut changed = doc.clone();
    changed["components"]["schemas"]["Deal"]["properties"]["owner"] = json!({"type": "string"});
    assert_ne!(endpoints_signature(&list_endpoints(&changed).unwrap()), signature);
    assert!(list_endpoints(&json!({"swagger": "2.0"})).is_err());
}

#[test]
fn rows_are_flat_capped_and_never_empty() {
    let (fields, rows) = rows_from(
        &json!([{"id": 1, "meta": {"a": 1}, "blank": ""}, {"id": 2}, {"blank": "  "}]),
        None,
        &[],
    )
    .unwrap();
    assert_eq!(fields, vec!["blank", "id", "meta"]);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["meta"], json!("{\"a\":1}"));
    assert_eq!(rows[1]["blank"], Value::Null);
    let (_, rows) = rows_from(&json!({"records": [{"id": "a"}, {"id": "b"}]}), None, &[]).unwrap();
    assert_eq!(rows.len(), 2);
    let (_, rows) = rows_from(&json!({"id": "one"}), None, &[]).unwrap();
    assert_eq!(rows.len(), 1);
    let many: Vec<Value> = (0..600).map(|i| json!({"id": i})).collect();
    let (_, rows) = rows_from(&json!(many), None, &[]).unwrap();
    assert_eq!(rows.len(), 500);
    assert!(rows_from(&json!([]), None, &[]).is_err());
    assert!(rows_from(&json!("text"), None, &[]).is_err());
}

#[test]
fn mcp_read_tools_skip_writes_unless_marked_read_only() {
    assert!(read_tool("list_deals", &json!({})));
    assert!(read_tool("get_account", &json!({})));
    assert!(read_tool("search_contacts", &json!({})));
    assert!(!read_tool("create_deal", &json!({})));
    assert!(!read_tool("delete_ticket", &json!({})));
    assert!(!read_tool("update_record", &json!({})));
    assert!(read_tool("bulk_import", &json!({"readOnlyHint": true})));
    assert!(!read_tool("list_deals", &json!({"readOnlyHint": false})));
    // A tool whose required argument is not a plain value cannot be called with fixed args.
    let info = tool_info(&json!({"name": "filter", "inputSchema": {"type": "object", "properties": {"where": {"type": "object"}}, "required": ["where"]}})).unwrap();
    assert!(!info.usable);
    let info = tool_info(&json!({"name": "list", "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer"}}, "required": []}})).unwrap();
    assert!(info.usable);
    assert_eq!(info.args[0]["type"], json!("number"));
}

#[test]
fn sample_data_keys_are_unique_and_every_link_resolves() {
    let lists = sample_lists();
    assert_eq!(lists.len(), 5);
    for list in &lists {
        let fields: Vec<&str> = list["fields"].as_array().unwrap().iter().map(|f| f.as_str().unwrap()).collect();
        let key = list["key"].as_str().unwrap();
        let rows = list["rows"].as_array().unwrap();
        assert!(rows.len() >= 8, "{} has {} rows", list["name"], rows.len());
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            for field in &fields {
                assert!(row.get(*field).is_some(), "{} row misses {field}", list["name"]);
            }
            assert!(seen.insert(row[key].as_str().unwrap().to_string()), "duplicate key in {}", list["name"]);
        }
    }
    let accounts: std::collections::HashSet<String> = lists[0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect();
    for list in &lists[1..] {
        for row in list["rows"].as_array().unwrap() {
            assert!(accounts.contains(row["account_id"].as_str().unwrap()), "dangling account_id in {}", list["name"]);
        }
    }
}


#[tokio::test]
async fn mysql_tables_and_health_report_the_saved_connection() {
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let (code, out) = call(&fx.app, &owner, "/api/connected/mysql/tables", Value::Null).await;
    assert_eq!(code, 400, "{out}");
    let (_, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    let status = |health: &Value, kind: &str| {
        health["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == kind)
            .map(|s| s["status"].clone())
            .unwrap_or(Value::Null)
    };
    assert_eq!(status(&health, "mysql"), json!("missing"));
    // Save a MySQL connection the way the connected-list route does, then read
    // its tables and health without ever exposing the connection string.
    let owner_id: i64 = fx
        .db
        .transact(|conn, _| Ok(conn.query_row("SELECT id FROM owners LIMIT 1", [], |r| r.get(0))?))
        .await
        .unwrap();
    fx.db
        .transact(move |conn, now| {
            crate::connectors::save(
                conn,
                owner_id,
                "mysql",
                &json!({"url": "mysql://untl_reader:SECRET-MYSQL-PASS@db.example.com:3306/app"}),
                &json!({"label": "db.example.com:3306/app", "tables": ["accounts", "deals"]}),
                now,
            )
        })
        .await
        .unwrap();
    let (code, out) = call(&fx.app, &owner, "/api/connected/mysql/tables", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["tables"], json!(["accounts", "deals"]));
    assert!(!out.to_string().contains("SECRET-MYSQL-PASS"));
    let (_, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    assert_eq!(status(&health, "mysql"), json!("ok"));
    assert!(!health.to_string().contains("SECRET-MYSQL-PASS"));
    let entry = health["sources"].as_array().unwrap().iter().find(|s| s["id"] == "mysql").unwrap().clone();
    assert_eq!(entry["label"], json!("db.example.com:3306/app"));
    // A viewer may read the table list and health, not connect.
    let viewer = join(&fx.app, &owner, "viewer", "viewer").await;
    let (code, _) = call(&fx.app, &viewer, "/api/connected/mysql/tables", Value::Null).await;
    assert_eq!(code, 200);
    let (code, out) = call(&fx.app, &viewer, "/api/connected/hubspot", json!({"token": "pat-x"})).await;
    assert!(refused(code, &out), "{code} {out}");
}

#[test]
fn openapi_detects_lists_inside_common_envelopes_and_asks_when_ambiguous() {
    let doc = json!({"openapi": "3.0.3", "paths": {
        "/data": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "data": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string"}}}},
            "pagination": {"type": "object", "properties": {"next": {"type": "string"}}}
        }}}}}}}},
        "/nested": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "data": {"type": "object", "properties": {"items": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string"}}}}}}
        }}}}}}}},
        "/records": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "records": {"type": "array", "items": {"type": "object"}}
        }}}}}}}},
        "/results": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "results": {"type": "array", "items": {"type": "object"}}
        }}}}}}}},
        "/paged": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"type": "object"}},
            "meta": {"type": "object", "properties": {"total": {"type": "number"}}}
        }}}}}}}},
        "/plain": {"get": {"responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {
            "total": {"type": "number"}
        }}}}}}}},
        "/noschema": {"get": {"summary": "List things", "responses": {"200": {"description": "ok"}}}}
    }});
    let endpoints = list_endpoints(&doc).unwrap();
    let paths: Vec<&str> = endpoints.iter().map(|e| e["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["/data", "/nested", "/noschema", "/paged", "/records", "/results"]);
    let one = |p: &str| endpoints.iter().find(|e| e["path"] == p).unwrap().clone();
    assert_eq!(one("/data")["arrayField"], json!("data"));
    assert_eq!(one("/nested")["arrayField"], json!("data.items"));
    assert_eq!(one("/records")["arrayField"], json!("records"));
    assert_eq!(one("/results")["arrayField"], json!("results"));
    assert_eq!(one("/noschema")["arrayField"], Value::Null);
    assert_eq!(one("/noschema")["fields"], json!([]));
    // Answers in common envelopes are read without a schema.
    let (fields, rows) = rows_from(&json!({"data": [{"id": "a"}, {"id": "b"}], "pagination": {"next": "x"}}), None, &[]).unwrap();
    assert_eq!(fields, vec!["id"]);
    assert_eq!(rows.len(), 2);
    let (_, rows) = rows_from(&json!({"data": {"items": [{"id": "c"}]}}), None, &[]).unwrap();
    assert_eq!(Value::Array(rows), json!([{"id": "c"}]));
    let (_, rows) = rows_from(&json!({"items": [{"id": "d"}], "meta": {"total": 1}}), None, &[]).unwrap();
    assert_eq!(Value::Array(rows), json!([{"id": "d"}]));
    // Ambiguous answers ask which list to use; an explicit path wins.
    let amb = json!({"users": [{"id": "u1"}], "orders": [{"id": "o1"}]});
    assert!(rows_from(&amb, None, &[]).is_err());
    let (_, rows) = rows_from(&amb, Some("orders"), &[]).unwrap();
    assert_eq!(Value::Array(rows), json!([{"id": "o1"}]));
}

#[tokio::test]
async fn openapi_preview_reads_enveloped_lists_and_asks_which_path_when_ambiguous() {
    let api = Router::new()
        .route("/spec.json", get(|| async {
            Json(json!({"openapi": "3.0.3", "paths": {
                "/companies": {"get": {"summary": "List companies", "responses": {"200": {"description": "ok"}}}},
                "/mixed": {"get": {"summary": "Two lists", "responses": {"200": {"description": "ok"}}}}
            }}))
        }))
        .route("/companies", get(|| async {
            Json(json!({"data": [{"id": "c1", "name": "Acme"}, {"id": "c2", "name": "Globex"}], "pagination": {"has_more": false}}))
        }))
        .route("/mixed", get(|| async {
            Json(json!({"users": [{"id": "u1"}], "orders": [{"id": "o1"}]}))
        }));
    let addr = serve(api).await;
    set_test_host("envelope.example.test", addr);
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi", json!({"url": "https://envelope.example.test/spec.json"})).await;
    assert_eq!(code, 200, "{out}");
    let paths: Vec<&str> = out["endpoints"].as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["/companies", "/mixed"]);
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/companies"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["fields"], json!(["id", "name"]));
    assert_eq!(out["rows"].as_array().unwrap().len(), 2);
    // Two lists and no common envelope key: the person picks the path.
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/mixed"})).await;
    assert_eq!(code, 200, "{out}");
    let choice = out["choice"].as_array().unwrap();
    let offered: Vec<&str> = choice.iter().map(|c| c["path"].as_str().unwrap()).collect();
    assert_eq!(offered, vec!["orders", "users"]);
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/mixed", "array_path": "orders"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"], json!([{"id": "o1"}]));
    let (code, out) = call(&fx.app, &owner, "/api/sources/openapi/preview", json!({"path": "/mixed", "array_path": "nope"})).await;
    assert_eq!(code, 400, "{out}");
    clear_test_host("envelope.example.test");
}

async fn call_text(app: &Router, cookie: &str, path: &str) -> (u16, String) {
    let req = Request::get(path)
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::COOKIE, cookie);
    let response = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, String::from_utf8_lossy(&bytes).to_string())
}

fn oauth_mcp_server(seen: Arc<Mutex<Vec<String>>>) -> Router {
    let seen_register = seen.clone();
    let seen_token = seen.clone();
    Router::new()
        .route("/.well-known/oauth-protected-resource", get(|h: HeaderMap| async move {
            let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            if host.starts_with("mcp-bad") {
                return Json(json!({"resource": format!("https://{host}/mcp"), "authorization_servers": ["https://127.0.0.1:9"]}));
            }
            Json(json!({
                "resource": "https://mcp-oauth.example.test/mcp",
                "authorization_servers": ["https://auth.example.test"],
                "scopes_supported": ["mcp:read"]
            }))
        }))
        .route("/.well-known/oauth-authorization-server", get(|| async {
            Json(json!({
                "issuer": "https://auth.example.test",
                "authorization_endpoint": "https://auth.example.test/authorize",
                "token_endpoint": "https://auth.example.test/token",
                "registration_endpoint": "https://auth.example.test/register",
                "code_challenge_methods_supported": ["S256"]
            }))
        }))
        .route("/register", post(move |Json(body): Json<Value>| {
            let seen = seen_register.clone();
            async move {
                seen.lock().unwrap().push(format!("register {}", body));
                Json(json!({"client_id": "untl-client-1", "token_endpoint_auth_method": "none"}))
            }
        }))
        .route("/token", post(move |body: String| {
            let seen = seen_token.clone();
            async move {
                seen.lock().unwrap().push(format!("token {body}"));
                let form = crate::oauth::test_form_pairs(&body);
                let get = |k: &str| form.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).unwrap_or_default();
                if get("grant_type") == "authorization_code"
                    && get("code") == "good-code"
                    && get("client_id") == "untl-client-1"
                    && get("resource") == "https://mcp-oauth.example.test/mcp"
                    && !get("code_verifier").is_empty()
                    && get("redirect_uri") == "https://test.ts.net/api/sources/mcp/oauth/callback"
                {
                    Json(json!({"access_token": "oauth-access-1", "refresh_token": "oauth-refresh-1", "expires_in": 3600, "token_type": "Bearer"})).into_response()
                } else {
                    (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_grant"}))).into_response()
                }
            }
        }))
        .route("/mcp", post(move |headers: HeaderMap, Json(body): Json<Value>| {
            async move {
                let ok = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v == "Bearer oauth-access-1");
                if !ok {
                    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("mcp-oauth.example.test").to_string();
                    let challenge = format!("Bearer resource_metadata=\"https://{host}/.well-known/oauth-protected-resource\"");
                    return (
                        StatusCode::UNAUTHORIZED,
                        [(header::WWW_AUTHENTICATE, challenge.as_str())],
                        Json(json!({"error": "no"})),
                    )
                        .into_response();
                }
                // The rest behaves like the bearer-token fake MCP server.
                let method = body["method"].as_str().unwrap_or("");
                let id = body["id"].clone();
                match method {
                    "initialize" => Json(json!({"jsonrpc": "2.0", "id": id, "result": {
                        "protocolVersion": "2025-06-18", "capabilities": {"tools": {}, "resources": {}},
                        "serverInfo": {"name": "fake-oauth", "version": "1"}
                    }})).into_response(),
                    "notifications/initialized" => StatusCode::ACCEPTED.into_response(),
                    "tools/list" => Json(json!({"jsonrpc": "2.0", "id": id, "result": {"tools": [
                        {"name": "list_deals", "description": "List deals", "inputSchema": {"type": "object", "properties": {}}}
                    ]}})).into_response(),
                    "resources/list" => Json(json!({"jsonrpc": "2.0", "id": id, "result": {"resources": []}})).into_response(),
                    "tools/call" => Json(json!({"jsonrpc": "2.0", "id": id, "result": {
                        "content": [{"type": "text", "text": json!([{"id": "D1", "name": "Bluepeak fleet"}]).to_string()}]
                    }})).into_response(),
                    _ => Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "unknown"}})).into_response(),
                }
            }
        }))
}

#[tokio::test]
async fn mcp_oauth_discovers_the_server_registers_with_pkce_and_keeps_tokens_sealed() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let addr = serve(oauth_mcp_server(seen.clone())).await;
    set_test_host("mcp-oauth.example.test", addr);
    set_test_host("auth.example.test", addr);
    set_test_host("mcp-bad.example.test", addr);
    let fx = Fixture::new();
    let owner = signup(&fx.app, "owner").await;
    let other = signup(&fx.app, "other").await;

    // The server wants OAuth: a bare connect says a token is needed.
    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp", json!({"url": "https://mcp-oauth.example.test/mcp"})).await;
    assert_eq!(code, 400, "{out}");
    assert!(out["error"].as_str().unwrap_or("").contains("needs a token"), "{out}");

    // Start: discovery, dynamic client registration and PKCE S256.
    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/oauth/start", json!({"url": "https://mcp-oauth.example.test/mcp"})).await;
    assert_eq!(code, 200, "{out}");
    let authorize = reqwest::Url::parse(out["url"].as_str().unwrap()).unwrap();
    let q: std::collections::HashMap<String, String> = authorize.query_pairs().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    assert_eq!(authorize.host_str(), Some("auth.example.test"));
    assert_eq!(q.get("response_type").map(String::as_str), Some("code"));
    assert_eq!(q.get("client_id").map(String::as_str), Some("untl-client-1"));
    assert_eq!(q.get("code_challenge_method").map(String::as_str), Some("S256"));
    assert_eq!(q.get("resource").map(String::as_str), Some("https://mcp-oauth.example.test/mcp"));
    assert_eq!(q.get("scope").map(String::as_str), Some("mcp:read"));
    assert_eq!(q.get("redirect_uri").map(String::as_str), Some("https://test.ts.net/api/sources/mcp/oauth/callback"));
    let state = q.get("state").cloned().unwrap();
    assert!(q.get("code_challenge").is_some_and(|c| !c.is_empty()));
    assert!(seen.lock().unwrap().iter().any(|l| l.starts_with("register ")));

    // The owner's callback exchanges the code with the PKCE verifier, connects and lists tools.
    let (_, page) = call_text(&fx.app, &owner, &format!("/api/sources/mcp/oauth/callback?code=good-code&state={state}")).await;
    assert!(page.contains("oauth=mcp") && page.contains("result=connected"), "{page}");
    assert!(!page.contains("oauth-access-1") && !page.contains("oauth-refresh-1"));
    let (code, status) = call(&fx.app, &owner, "/api/sources/mcp/status", Value::Null).await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(status["connected"], json!(true));
    assert_eq!(status["tools"][0]["name"], json!("list_deals"));
    assert_eq!(status["label"], json!("mcp-oauth.example.test"));
    let (code, preview) = call(&fx.app, &owner, "/api/sources/mcp/preview", json!({"tool": "list_deals"})).await;
    assert_eq!(code, 200, "{preview}");
    assert_eq!(preview["rows"], json!([{"id": "D1", "name": "Bluepeak fleet"}]));
    let (code, health) = call(&fx.app, &owner, "/api/sources/health", Value::Null).await;
    assert_eq!(code, 200);
    let entry = health["sources"].as_array().unwrap().iter().find(|s| s["id"] == "mcp").unwrap().clone();
    assert_eq!(entry["status"], json!("ok"), "{entry}");
    for path in ["/api/sources/health", "/api/sources/mcp/status", "/api/state", "/api/context", "/api/map", "/api/connections"] {
        let (_, page) = call(&fx.app, &owner, path, Value::Null).await;
        assert!(!page.to_string().contains("oauth-access-1") && !page.to_string().contains("oauth-refresh-1"), "token leaked on {path}");
    }
    // At rest the access and refresh tokens are sealed.
    let stored: Vec<String> = fx
        .db
        .transact(|conn, _| {
            let mut q = conn.prepare("SELECT body FROM hand_connectors WHERE kind='mcp'")?;
            let bodies = q.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(bodies)
        })
        .await
        .unwrap();
    assert_eq!(stored.len(), 1);
    assert!(stored[0].starts_with("v1:") && !stored[0].contains("oauth-access-1") && !stored[0].contains("oauth-refresh-1"));

    // A used state cannot be replayed.
    let (_, page) = call_text(&fx.app, &owner, &format!("/api/sources/mcp/oauth/callback?code=good-code&state={state}")).await;
    assert!(page.contains("result=refused"), "{page}");
    // Another workspace cannot complete a state that belongs to this one.
    let (code, out) = call(&fx.app, &other, "/api/sources/mcp/oauth/start", json!({"url": "https://mcp-oauth.example.test/mcp"})).await;
    assert_eq!(code, 200, "{out}");
    let other_url = reqwest::Url::parse(out["url"].as_str().unwrap()).unwrap();
    let other_state = other_url.query_pairs().find(|(k, _)| k == "state").map(|(_, v)| v.to_string()).unwrap();
    let (_, page) = call_text(&fx.app, &owner, &format!("/api/sources/mcp/oauth/callback?code=good-code&state={other_state}")).await;
    assert!(page.contains("result=refused"), "{page}");

    // Sign-in metadata that points at a private address is refused (SSRF).
    let (code, out) = call(&fx.app, &owner, "/api/sources/mcp/oauth/start", json!({"url": "https://mcp-bad.example.test/mcp"})).await;
    assert_eq!(code, 400, "{out}");
    // And the discovery addresses themselves must be https and public.
    for bad in ["https://127.0.0.1/mcp", "https://169.254.169.254/mcp", "http://mcp-oauth.example.test/mcp"] {
        let (code, _) = call(&fx.app, &owner, "/api/sources/mcp/oauth/start", json!({"url": bad})).await;
        assert_eq!(code, 400, "{bad}");
    }
    for host in ["mcp-oauth.example.test", "auth.example.test", "mcp-bad.example.test"] {
        clear_test_host(host);
    }
}
