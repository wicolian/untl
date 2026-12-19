//! Boundary tests for the database and warehouse sources. Each driver is
//! checked for the same four things: the credential never reaches a page and
//! is sealed at rest, a private or metadata address is refused before any
//! connection, SQL never comes from a request body (a pull names one scanned
//! table, and the query is fixed), and only the owner or a builder connects.
//!
//! Snowflake and Databricks run against a fake HTTPS API on this machine.
//! SQL Server, Redshift and MotherDuck (Postgres wire), ClickHouse, Trino and
//! MySQL run against real databases in Docker when `UNTL_DB_TESTS=1` is set
//! (see docs/sources.md for the containers); without it those tests return
//! early and say so.
use super::*;
use crate::db::Database;
use crate::inbound_extra::{TEST_SERIAL, set_test_base};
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
use tokio::net::TcpListener;
use tower::ServiceExt;

/// A throwaway RSA key made for these tests only. Its public key fingerprint,
/// from `openssl pkey -pubout -outform DER | openssl dgst -sha256 -binary |
/// base64`, is FINGERPRINT.
const TEST_KEY: &str = r#"-----BEGIN PRIVATE KEY-----
MIIEuwIBADANBgkqhkiG9w0BAQEFAASCBKUwggShAgEAAoIBAQDYfWUEJMWn6PuI
b9U8pAo4sEPtwhd+Y87g4PkpyLCJ/Fmbc4k06wlOTjrFmAor+9QcRJnZwiTHYVt7
lDTet9BP0g4HrH00Sz9mofSDL8FEhMXtGmI/TD53ee7Qkd7uvyU10MqUhROQQcju
ljgPiWjZGWeSbD30b12wyFQOB0sNfT41o/ukSkfigtDEMPsAiSNgGxcUGYSmK6zq
S+EwYdGvBS1FKY7EM3AUH1RXMVw7YO+8r3dQ1StoJ/VXZwYRCbt4oY3c5vNtnaRx
cDsPIkh1mx1R526WlAzFY0eV1gF2ExNc+sr9qs7J2oxwS146RtvMHZPGDp2doKL2
lP1k14p/AgMBAAECgf8mAd3IeOUeMfO+KwCL7AffXb1y1cstrHSXW8t/JudlxBKh
8O3eo53T9ugFOoFyN2CFztrCGSjqEQLwaCLgE4HGD/ARTGHLTIccGhn+Co7x+JZV
UT5Dwi01Ws9LeW0NtivgcYB0ryFAJBOisxIki7QjvpkpRmXTBCwLJHXWOY4B3ihS
ROiu9w8Q3oLF2MyLkMMisNGExJSBFqLibnn297Pw6ITmteC4+OZ2zDMFE09cQyun
t2/weV5ad2pBDTOzsS6pPfCM6rVPjLIQoh5Urd556I24nU3FUo/RHfeTlww7j2zK
vldrD2N5xSozG2v5on6jNsYqiZamwCvshWjeg7ECgYEA+MzLNI5FFTA9AGGZk35x
g6xw7mcZmzB+96v8l/PLBQo77HXjXeC0ASGADojEMAM75T3IZFzkRmyE16PMgXBN
vyPaOnQonY6VB3twb7ZTWHt40Tzc5iD3cBTF4GqAffXcee3W44bZnRgtW7JJ1ApD
OUWhi9E9mqN+vyOtNPbTzE8CgYEA3sE8GAxLplZIOZVmQ2p/kFE0Epk0gvcWjEKr
h4iJgObr+MwRVpw0DdjQBfnLzusnZXeig1m06mVRhxXj3a+T0xSoDqiIVTU4Cw/5
DbAIVzNpU5JX6zWat74nBOtnecB31mZFAM63FLG4uzLON8LWPUu0OlH5VM8QOnu8
betw4tECgYEAnyNnCqvBdkcPjbHf6J6k/uMKrQLXNxNy8vpYK91tS0D7iUjycHas
zFhgL2u9iTRYWE4HYmKkRINfCQslYNmzcQH+sQrhe73ahxmmll3Zu6vmYHd8l9oY
SuGOm/ejTm43YuoFXC1B/iCbyp4kaPNTgkuOg/8HV2UiSiIIxOroGDMCgYB8a7aj
QArpR/xjnZ1XPp8t/w107fo0xMrlYT/qHkufolxfxaxRkkJJEbdv/wzl8Nc6h85Q
S8UPv7QAHiv+4VlSZ5FPTreH0IgTNcLI8HBYNLE6Kt3M1U4sH5wv1UUg7m6BZPJZ
9xywBGzIsyIYZ02/Qw/SG4OG6XmJESA4zW9qYQKBgAo4IlpDAiTK94o10sTMasOV
50r593wjWs7JttDt4IeNVyxOwEITxmWg99jj7Bi7F7524G/Kx6wm2ilHDLA3PD70
WZXVhzkNJHRkY8HCEKGqZKcRwDa0ys8g9NCQb+cvaRxwX7h+dKgx4Do/cWxQfply
j2pD0JmbtsL6mJdMznI3
-----END PRIVATE KEY-----"#;
const FINGERPRINT: &str = "boEfxZokPjiL6IfK1mOAuEYngiJTvrFRKxbyIjtJJ+4=";
const DBX_TOKEN: &str = "dapiSECRET-DATABRICKS";
const UPSTREAM: &str = "SECRET_UPSTREAM_DETAIL";

// ---------- shared fixture ----------

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}

impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("wh-test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        set_test_base(None);
        set_test_pg(None);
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

/// The owner invites `name` with `role`; `name` signs up and accepts.
async fn join(app: &Router, owner: &str, name: &str, role: &str) -> String {
    let (code, out) = call(app, owner, "/api/members/invite", json!({"email": format!("{name}@example.test"), "role": role})).await;
    assert_eq!(code, 200, "{out}");
    let link = out["token"].as_str().unwrap().to_owned();
    let member = signup(app, name).await;
    let (code, out) = call(app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    member
}

/// Connect, pull one table, save it as a list and refresh it; then check the
/// secret is on no page and is sealed at rest, and that another workspace
/// can neither refresh the list nor pull with this credential.
async fn round_trip(f: &Fixture, kind: &str, connect: Value, table: &str, secret: &str, expect: (&str, &str)) -> Value {
    let owner = signup(&f.app, "owner").await;
    let other = signup(&f.app, "other").await;
    let (code, out) = call(&f.app, &owner, &format!("/api/connected/{kind}"), connect).await;
    assert_eq!(code, 200, "{kind} connect: {out}");
    assert!(out["schema"].as_array().unwrap().iter().any(|t| t["table"] == table), "{kind}: {out}");
    let (code, schema) = call(&f.app, &owner, &format!("/api/connected/{kind}/schema"), json!({})).await;
    assert_eq!(code, 200, "{schema}");
    assert!(schema["tables"].as_array().unwrap().iter().any(|t| t["table"] == table), "{schema}");
    let (code, pulled) = call(&f.app, &owner, &format!("/api/connected/{kind}/pull"), json!({"table": table})).await;
    assert_eq!(code, 200, "{kind} pull: {pulled}");
    let rows = pulled["rows"].as_array().unwrap();
    assert!(rows.iter().any(|r| r[expect.0].as_str() == Some(expect.1) || r[expect.0] == json!(expect.1)), "{kind}: {pulled}");
    assert!(rows.len() <= MAX_ROWS);
    let (code, saved) = call(&f.app, &owner, "/api/datasets", json!({
        "name": format!("{kind}_list"), "provider": kind, "fields": pulled["fields"], "rows": pulled["rows"],
        "key": pulled["key"], "origin": pulled["origin"], "description": pulled["description"],
    }))
    .await;
    assert_eq!(code, 200, "{kind} save: {saved}");
    let id = saved["id"].as_str().unwrap().to_string();
    let (code, refreshed) = call(&f.app, &owner, &format!("/api/datasets/{id}/refresh"), json!({})).await;
    assert_eq!(code, 200, "{kind} refresh: {refreshed}");
    for path in ["/api/connected", "/api/context", "/api/map", "/api/connections"] {
        let (code, page) = call(&f.app, &owner, path, Value::Null).await;
        assert_eq!(code, 200, "{path}: {page}");
        assert!(!page.to_string().contains(secret), "{kind}: {path} leaked the credential");
    }
    for page in [&out, &schema, &pulled, &saved, &refreshed] {
        assert!(!page.to_string().contains(secret), "{kind}: a reply leaked the credential");
    }
    let (_, status) = call(&f.app, &owner, "/api/connected", Value::Null).await;
    assert_eq!(status[kind]["status"], "connected", "{status}");
    let kind_owned = kind.to_string();
    let stored: String = f
        .db
        .transact(move |conn, _| {
            Ok(conn.query_row("SELECT body FROM hand_connectors WHERE kind=?1", [kind_owned], |r| r.get(0))?)
        })
        .await
        .unwrap();
    assert!(stored.starts_with("v1:") && !stored.contains(secret), "{kind}: not sealed at rest");
    let (code, _) = call(&f.app, &other, &format!("/api/datasets/{id}/refresh"), json!({})).await;
    assert_eq!(code, 404, "{kind}: another workspace refreshed the list");
    let (code, out) = call(&f.app, &other, &format!("/api/connected/{kind}/pull"), json!({"table": table})).await;
    assert_eq!(code, 400, "{kind}: another workspace pulled: {out}");
    let (code, _) = call(&f.app, &other, &format!("/api/connected/{kind}/schema"), json!({})).await;
    assert_eq!(code, 400, "{kind}: another workspace read the schema");
    pulled
}

// ---------- no network ----------

#[test]
fn the_read_query_is_fixed_and_names_only_a_scanned_table() {
    let t = Table { schema: "sales".into(), name: "big deals".into(), columns: vec![] };
    assert_eq!(read_sql("sqlserver", &t), "SELECT TOP (200) * FROM [sales].[big deals]");
    assert_eq!(read_sql("redshift", &t), "SELECT * FROM \"sales\".\"big deals\" LIMIT 200");
    assert_eq!(read_sql("motherduck", &t), "SELECT * FROM \"sales\".\"big deals\" LIMIT 200");
    assert_eq!(read_sql("snowflake_sql", &t), "SELECT * FROM \"sales\".\"big deals\" LIMIT 200");
    assert_eq!(read_sql("trino", &t), "SELECT * FROM \"sales\".\"big deals\" LIMIT 200");
    assert_eq!(read_sql("databricks_sql", &t), "SELECT * FROM `sales`.`big deals` LIMIT 200");
    // A scanned name with a quote, bracket, backtick, backslash, dot,
    // semicolon or control character is never offered.
    let scanned = tables_from([
        ("sales".to_string(), "deals".to_string(), "id".to_string()),
        ("sales".into(), "deals".into(), "name".into()),
        ("sales".into(), "x\"; DROP TABLE y; --".into(), "a".into()),
        ("sales".into(), "a]b".into(), "a".into()),
        ("sales".into(), "a`b".into(), "a".into()),
        ("sales".into(), "a.b".into(), "a".into()),
        ("sales".into(), "a\\b".into(), "a".into()),
        ("sa'les".into(), "t".into(), "a".into()),
        ("sales".into(), "line\nbreak".into(), "a".into()),
    ]);
    assert_eq!(scanned.len(), 1, "{scanned:?}");
    assert_eq!(scanned[0].columns, vec!["id", "name"]);
    let schema = schema_json(&scanned);
    assert!(table_in(&schema, "sales.deals").is_some());
    for label in ["sales.deals; DROP TABLE x", "SALES.DEALS", "sales.other", "deals", ""] {
        assert!(table_in(&schema, label).is_none(), "{label}");
    }
    // A stored schema entry that was tampered with still cannot reach SQL.
    let tampered = json!([{"table": "s.t", "schema": "s", "name": "t\"; DROP TABLE x; --", "columns": []}]);
    assert!(table_in(&tampered, "s.t").is_none());
    // A pull body takes one table label: SQL fields are refused.
    for kind in ["sqlserver", "snowflake_sql", "databricks_sql", "clickhouse", "redshift", "motherduck", "trino"] {
        assert!(origin(kind, &json!({"table": "sales.deals"})).is_ok());
        for body in [
            json!({"table": "sales.deals", "sql": "DROP TABLE x"}),
            json!({"table": "sales.deals", "query": "SELECT 1"}),
            json!({"sql": "SELECT * FROM sales.deals"}),
            json!({"table": ""}),
        ] {
            assert!(origin(kind, &body).is_err(), "{kind}: {body}");
        }
    }
}

#[test]
fn connect_bodies_cannot_name_sql_or_another_host() {
    let ok = [
        ("sqlserver", json!({"host": "db.example.com", "database": "app", "user": "reader", "password": "pw"})),
        ("redshift", json!({"host": "c.abc.us-east-1.redshift.amazonaws.com", "database": "dev", "user": "reader", "password": "pw"})),
        ("snowflake_sql", json!({"account": "org-acct.snowflakecomputing.com", "user": "reader", "private_key": TEST_KEY, "warehouse": "wh", "database": "db"})),
        ("databricks_sql", json!({"host": "acme.cloud.databricks.com", "token": DBX_TOKEN, "warehouse_id": "abc123", "catalog": "main"})),
        ("clickhouse", json!({"url": "https://ch.example.com:8443", "user": "reader", "password": "pw", "database": "default"})),
        ("motherduck", json!({"token": "md-token", "region": "us-east-1-aws", "database": "my_db"})),
        ("trino", json!({"url": "https://trino.example.com", "user": "reader", "catalog": "hive"})),
    ];
    for (kind, body) in &ok {
        let conn = Conn::parse(kind, body).unwrap_or_else(|e| panic!("{kind}: {}", e.message()));
        // The label never carries a password, key or token.
        let label = conn.label();
        for secret in ["pw", "md-token", DBX_TOKEN, "PRIVATE KEY"] {
            assert!(!label.contains(secret), "{kind}: {label}");
        }
        // Any extra field, such as SQL or a URL, is refused.
        for extra_field in ["sql", "query", "url_override", "statement"] {
            let mut b = body.clone();
            b[extra_field] = json!("SELECT 1");
            assert!(Conn::parse(kind, &b).is_err(), "{kind} took {extra_field}");
        }
    }
    for (kind, body) in [
        ("snowflake_sql", json!({"account": "evil.example", "user": "r", "private_key": TEST_KEY, "warehouse": "w", "database": "d"})),
        ("snowflake_sql", json!({"account": "org-acct.privatelink.snowflakecomputing.com", "user": "r", "private_key": TEST_KEY, "warehouse": "w", "database": "d"})),
        ("snowflake_sql", json!({"account": "org-acct.snowflakecomputing.com", "user": "r", "private_key": "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----", "warehouse": "w", "database": "d"})),
        ("databricks_sql", json!({"host": "evil.example", "token": DBX_TOKEN, "warehouse_id": "abc", "catalog": "main"})),
        ("databricks_sql", json!({"host": "acme.cloud.databricks.com", "token": DBX_TOKEN, "warehouse_id": "../x", "catalog": "main"})),
        ("motherduck", json!({"token": "t", "region": "evil.example/x", "database": "d"})),
        ("clickhouse", json!({"url": "http://ch.example.com:8123", "user": "r", "password": "p", "database": "d"})),
        ("clickhouse", json!({"url": "https://ch.example.com:8443/?query=DROP", "user": "r", "password": "p", "database": "d"})),
        ("clickhouse", json!({"url": "https://u:p@ch.example.com", "user": "r", "password": "p", "database": "d"})),
        ("trino", json!({"url": "http://trino.example.com", "user": "r", "catalog": "c"})),
        ("sqlserver", json!({"host": "db.example.com:1433", "database": "app", "user": "r", "password": "p"})),
        ("sqlserver", json!({"host": "tcp://db.example.com", "database": "app", "user": "r", "password": "p"})),
        ("redshift", json!({"host": "db.example.com", "database": "dev\"; DROP", "user": "r", "password": "p"})),
    ] {
        assert!(Conn::parse(kind, &body).is_err(), "{kind}: {body}");
    }
}

#[test]
fn tls_is_required_for_every_host_that_is_not_this_machine() {
    use tokio_postgres::config::SslMode;
    let remote = Conn::parse("redshift", &json!({"host": "c.abc.us-east-1.redshift.amazonaws.com", "database": "dev", "user": "r", "password": "p"})).unwrap();
    assert_eq!(pg_settings(&remote).unwrap().1.get_ssl_mode(), SslMode::Require);
    let md = Conn::parse("motherduck", &json!({"token": "t", "region": "us-east-1-aws", "database": "d"})).unwrap();
    let (_, config, local) = pg_settings(&md).unwrap();
    assert_eq!(config.get_ssl_mode(), SslMode::Require);
    assert!(!local);
    assert!(matches!(config.get_hosts(), [tokio_postgres::config::Host::Tcp(h)] if h == "pg.us-east-1-aws.motherduck.com"));
    let here = Conn::parse("redshift", &json!({"host": "localhost", "database": "dev", "user": "r", "password": "p"})).unwrap();
    assert_eq!(pg_settings(&here).unwrap().1.get_ssl_mode(), SslMode::Prefer);
    // HTTP databases: https for every host but this machine.
    assert!(base_url("http://ch.example.com:8123", "ClickHouse").is_err());
    assert_eq!(base_url("https://ch.example.com", "ClickHouse").unwrap(), "https://ch.example.com:443");
    assert_eq!(base_url("http://127.0.0.1:8123", "ClickHouse").unwrap(), "http://127.0.0.1:8123");
}

#[test]
fn the_snowflake_jwt_names_the_registered_key_fingerprint_and_verifies() {
    let now = 1_800_000_000;
    let jwt = snowflake_jwt("org-acct.snowflakecomputing.com", "reader", TEST_KEY, now).unwrap();
    let parts: Vec<&str> = jwt.split('.').collect();
    assert_eq!(parts.len(), 3);
    let decode = |s: &str| crate::inbound_extra::b64_decode(s).unwrap();
    let claims: Value = serde_json::from_slice(&decode(parts[1])).unwrap();
    assert_eq!(claims["iss"], format!("ORG-ACCT.READER.SHA256:{FINGERPRINT}"));
    assert_eq!(claims["sub"], "ORG-ACCT.READER");
    assert_eq!(claims["iat"], now);
    assert!(claims["exp"].as_i64().unwrap() - now <= 3600);
    // The signature verifies with the key's own public half.
    let der = crate::inbound_extra::pem_der(TEST_KEY).unwrap();
    let pair = aws_lc_rs::signature::RsaKeyPair::from_pkcs8(&der).unwrap();
    use aws_lc_rs::signature::KeyPair;
    let public = aws_lc_rs::signature::UnparsedPublicKey::new(&aws_lc_rs::signature::RSA_PKCS1_2048_8192_SHA256, pair.public_key().as_ref());
    public.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &decode(parts[2])).unwrap();
    // A locator host with a region uses the locator only.
    let jwt = snowflake_jwt("xy12345.eu-west-1.aws.snowflakecomputing.com", "r", TEST_KEY, now).unwrap();
    let claims: Value = serde_json::from_slice(&decode(jwt.split('.').nth(1).unwrap())).unwrap();
    assert_eq!(claims["sub"], "XY12345.R");
}

// ---------- private addresses (no connection is made) ----------

#[tokio::test]
async fn private_and_metadata_addresses_are_refused_and_nothing_is_saved() {
    let _one = TEST_SERIAL.lock().await;
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    for ip in ["10.0.0.5", "192.168.1.10", "172.16.0.9", "169.254.169.254", "100.64.0.1"] {
        for (kind, body) in [
            ("sqlserver", json!({"host": ip, "database": "app", "user": "reader", "password": "SECRET_PW"})),
            ("redshift", json!({"host": ip, "database": "dev", "user": "reader", "password": "SECRET_PW"})),
            ("clickhouse", json!({"url": format!("https://{ip}:8443"), "user": "reader", "password": "SECRET_PW", "database": "default"})),
            ("trino", json!({"url": format!("https://{ip}"), "user": "reader", "password": "SECRET_PW", "catalog": "hive"})),
        ] {
            let (code, out) = call(&f.app, &owner, &format!("/api/connected/{kind}"), body).await;
            assert_eq!(code, 400, "{kind} {ip}: {out}");
            let text = out.to_string();
            assert!(text.contains("only public addresses") || text.contains("cloud metadata"), "{kind} {ip}: {text}");
            assert!(!text.contains("SECRET_PW"), "{text}");
        }
    }
    let (_, status) = call(&f.app, &owner, "/api/connected", Value::Null).await;
    for (kind, _) in SOURCES {
        assert_eq!(status[kind]["status"], "missing", "{kind}: {status}");
    }
}

// ---------- Snowflake and Databricks against a fake API ----------

/// One call the fake API saw: method and path, authorization, token type, body.
type Seen = (String, String, String, Value);

#[derive(Clone, Default)]
struct Api {
    mode: Arc<Mutex<&'static str>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Api {
    fn mode(&self) -> &'static str {
        *self.mode.lock().unwrap()
    }
    fn statements(&self) -> Vec<String> {
        self.seen.lock().unwrap().iter().filter_map(|(_, _, _, b)| b["statement"].as_str().map(str::to_string)).collect()
    }
}

fn reply(v: Value) -> Response {
    axum::Json(v).into_response()
}

async fn fake_api(Fake(api): Fake<Api>, method: Method, uri: Uri, h: Headers, body: axum::body::Bytes) -> Response {
    let path = uri.path().to_string();
    let auth = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let kind = h.get("x-snowflake-authorization-token-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    api.seen.lock().unwrap().push((format!("{} {path}", method.as_str()), auth.clone(), kind.clone(), parsed.clone()));
    if api.mode() == "refuse" {
        return (StatusCode::UNAUTHORIZED, UPSTREAM).into_response();
    }
    let statement = parsed["statement"].as_str().unwrap_or("");
    let scan = statement.starts_with("SELECT table_schema, table_name, column_name FROM information_schema.columns");
    match (method.as_str(), path.as_str()) {
        ("POST", "/api/v2/statements") => {
            assert_eq!(kind, "KEYPAIR_JWT");
            assert!(auth.starts_with("Bearer ey"), "{auth}");
            if api.mode() == "slow" && !scan {
                return (StatusCode::ACCEPTED, axum::Json(json!({"statementHandle": "01b2-slow", "message": "running"}))).into_response();
            }
            snowflake_answer(statement, scan)
        }
        ("GET", "/api/v2/statements/01b2-slow") => snowflake_answer("SELECT * FROM \"SALES\".\"DEALS\" LIMIT 200", false),
        ("POST", "/api/2.0/sql/statements") => {
            assert_eq!(auth, format!("Bearer {DBX_TOKEN}"));
            assert_eq!(parsed["on_wait_timeout"], "CANCEL");
            assert_eq!(parsed["disposition"], "INLINE");
            let (cols, rows) = if scan {
                (vec!["table_schema", "table_name", "column_name"], json!([["sales", "deals", "id"], ["sales", "deals", "name"], ["sales", "bad`name", "x"]]))
            } else if statement == "SELECT * FROM `sales`.`deals` LIMIT 200" {
                (vec!["id", "name"], json!([["1", "Acme"], ["2", "Globex"]]))
            } else {
                return (StatusCode::BAD_REQUEST, UPSTREAM).into_response();
            };
            reply(json!({
                "statement_id": "s1", "status": {"state": "SUCCEEDED"},
                "manifest": {"schema": {"columns": cols.iter().map(|c| json!({"name": c})).collect::<Vec<_>>()}},
                "result": {"data_array": rows},
            }))
        }
        _ => (StatusCode::NOT_FOUND, UPSTREAM).into_response(),
    }
}

fn snowflake_answer(statement: &str, scan: bool) -> Response {
    let (cols, rows) = if scan {
        (vec!["TABLE_SCHEMA", "TABLE_NAME", "COLUMN_NAME"], json!([["SALES", "DEALS", "ID"], ["SALES", "DEALS", "NAME"], ["SALES", "BAD\"NAME", "X"]]))
    } else if statement == "SELECT * FROM \"SALES\".\"DEALS\" LIMIT 200" {
        (vec!["ID", "NAME"], json!([["1", "Acme"], ["2", "Globex"]]))
    } else {
        return (StatusCode::UNPROCESSABLE_ENTITY, UPSTREAM).into_response();
    };
    reply(json!({
        "resultSetMetaData": {"numRows": 2, "rowType": cols.iter().map(|c| json!({"name": c})).collect::<Vec<_>>()},
        "data": rows,
        "statementHandle": "01b2",
    }))
}

async fn start_api() -> Api {
    let api = Api::default();
    *api.mode.lock().unwrap() = "ok";
    let app = Router::new().fallback(fake_api).with_state(api.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    set_test_base(Some(&base));
    api
}

fn snowflake_body() -> Value {
    json!({"account": "org-acct.snowflakecomputing.com", "user": "reader", "private_key": TEST_KEY, "warehouse": "REPORTING", "database": "ANALYTICS", "role": "UNTL_READER"})
}

fn databricks_body() -> Value {
    json!({"host": "acme.cloud.databricks.com", "token": DBX_TOKEN, "warehouse_id": "abc123", "catalog": "main"})
}

#[tokio::test]
async fn snowflake_reads_one_scanned_table_with_a_key_pair_jwt_and_keeps_the_key_sealed() {
    let _one = TEST_SERIAL.lock().await;
    let f = Fixture::new();
    let api = start_api().await;
    let pulled = round_trip(&f, "snowflake_sql", snowflake_body(), "SALES.DEALS", "BEGIN PRIVATE KEY", ("name", "Acme")).await;
    assert_eq!(pulled["key"], "id");
    let key_body = TEST_KEY.lines().nth(1).unwrap();
    assert!(!pulled.to_string().contains(key_body));
    let statements = api.statements();
    assert!(statements.iter().all(|s| s.starts_with("SELECT table_schema") || s == "SELECT * FROM \"SALES\".\"DEALS\" LIMIT 200"), "{statements:?}");
    // The scan gets the longer budget, a table read the 10 second one.
    let seen = api.seen.lock().unwrap().clone();
    let scan = seen.iter().find(|(_, _, _, b)| b["statement"].as_str().is_some_and(|s| s.starts_with("SELECT table_schema"))).unwrap().3.clone();
    let read = seen.iter().find(|(_, _, _, b)| b["statement"].as_str().is_some_and(|s| s.contains("\"DEALS\""))).unwrap().3.clone();
    assert_eq!(scan["timeout"], json!(SCAN_SECS));
    assert_eq!(read["timeout"], json!(STATEMENT_SECS));
    assert_eq!((read["warehouse"].as_str(), read["role"].as_str()), (Some("REPORTING"), Some("UNTL_READER")));
}

#[tokio::test]
async fn databricks_reads_one_scanned_table_with_the_statement_api_and_keeps_the_token_sealed() {
    let _one = TEST_SERIAL.lock().await;
    let f = Fixture::new();
    let api = start_api().await;
    round_trip(&f, "databricks_sql", databricks_body(), "sales.deals", DBX_TOKEN, ("name", "Acme")).await;
    let statements = api.statements();
    assert!(statements.iter().all(|s| s.starts_with("SELECT table_schema") || s == "SELECT * FROM `sales`.`deals` LIMIT 200"), "{statements:?}");
    let read = api.seen.lock().unwrap().iter().rev().find(|(_, _, _, b)| b["statement"].as_str().is_some_and(|s| s.contains("`deals`"))).unwrap().3.clone();
    assert_eq!(read["row_limit"], json!(MAX_ROWS));
    assert_eq!(read["byte_limit"], json!(MAX_BYTES));
    assert_eq!(read["wait_timeout"], "10s");
}

#[tokio::test]
async fn http_warehouses_refuse_body_sql_unscanned_tables_and_viewers_without_calling_out() {
    let _one = TEST_SERIAL.lock().await;
    let f = Fixture::new();
    let api = start_api().await;
    let owner = signup(&f.app, "owner").await;
    let viewer = join(&f.app, &owner, "viewer", "viewer").await;
    let builder = join(&f.app, &owner, "builder", "builder").await;
    // A viewer cannot connect, read the schema or pull.
    for (path, body) in [
        ("/api/connected/snowflake_sql", snowflake_body()),
        ("/api/connected/snowflake_sql/schema", json!({})),
        ("/api/connected/snowflake_sql/pull", json!({"table": "SALES.DEALS"})),
    ] {
        let (code, out) = call(&f.app, &viewer, path, body).await;
        assert_eq!(code, 403, "{path}: {out}");
    }
    assert!(api.seen.lock().unwrap().is_empty(), "a viewer reached the provider");
    // A builder can.
    for (kind, body) in [("snowflake_sql", snowflake_body()), ("databricks_sql", databricks_body())] {
        let (code, out) = call(&f.app, &builder, &format!("/api/connected/{kind}"), body).await;
        assert_eq!(code, 200, "{kind}: {out}");
        // The table with a quote in its name was scanned but never offered.
        assert!(!out.to_string().contains("BAD") && !out.to_string().contains("bad`"), "{out}");
    }
    let before = api.seen.lock().unwrap().len();
    for (kind, body) in [
        ("snowflake_sql", json!({"table": "SALES.DEALS", "sql": "DROP TABLE SALES.DEALS"})),
        ("snowflake_sql", json!({"query": "SELECT * FROM SALES.DEALS"})),
        ("snowflake_sql", json!({"table": "SALES.DEALS; DROP TABLE X"})),
        ("snowflake_sql", json!({"table": "SALES.BAD\"NAME"})),
        ("snowflake_sql", json!({"table": "INFORMATION_SCHEMA.TABLES"})),
        ("databricks_sql", json!({"table": "sales.deals", "statement": "DROP TABLE sales.deals"})),
        ("databricks_sql", json!({"table": "sales.bad`name"})),
        ("databricks_sql", json!({"table": "system.access.audit"})),
    ] {
        let (code, out) = call(&f.app, &owner, &format!("/api/connected/{kind}/pull"), body.clone()).await;
        assert_eq!(code, 400, "{kind} {body}: {out}");
    }
    assert_eq!(api.seen.lock().unwrap().len(), before, "a refused pull still called the provider");
    // A slow statement is polled on its own handle and still read.
    *api.mode.lock().unwrap() = "slow";
    let (code, out) = call(&f.app, &owner, "/api/connected/snowflake_sql/pull", json!({"table": "SALES.DEALS"})).await;
    assert_eq!(code, 200, "{out}");
    assert!(api.seen.lock().unwrap().iter().any(|(l, _, _, _)| l == "GET /api/v2/statements/01b2-slow"));
    // A refused credential reads plain, is not saved, and shows no provider text.
    *api.mode.lock().unwrap() = "refuse";
    let other = signup(&f.app, "other").await;
    for (kind, body) in [("snowflake_sql", snowflake_body()), ("databricks_sql", databricks_body())] {
        let (code, out) = call(&f.app, &other, &format!("/api/connected/{kind}"), body).await;
        assert_eq!(code, 400, "{kind}: {out}");
        let text = out.to_string();
        assert!(text.contains("did not accept"), "{text}");
        assert!(!text.contains(UPSTREAM) && !text.contains("127.0.0.1"), "{text}");
    }
    let (_, status) = call(&f.app, &other, "/api/connected", Value::Null).await;
    assert_eq!(status["snowflake_sql"]["status"], "missing");
    assert_eq!(status["databricks_sql"]["status"], "missing");
}

// ---------- real databases in Docker ----------

fn docker_tests() -> bool {
    let on = std::env::var("UNTL_DB_TESTS").is_ok_and(|v| v == "1");
    if !on {
        eprintln!("skipped: set UNTL_DB_TESTS=1 with the test containers running (docs/sources.md)");
    }
    on
}

fn sh(container: &str, args: &[&str], input: &str) {
    use std::io::Write;
    let mut child = std::process::Command::new("docker")
        .arg("exec")
        .arg("-i")
        .arg(container)
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("docker");
    child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "{container}: {}", String::from_utf8_lossy(&out.stderr));
}

const PG_SETUP: &str = r#"
DROP SCHEMA IF EXISTS sales CASCADE;
DROP OWNED BY reader; DROP ROLE IF EXISTS reader;
CREATE ROLE reader LOGIN PASSWORD 'SECRET_PG_READER';
CREATE SCHEMA sales;
CREATE TABLE sales.deals (id int PRIMARY KEY, name text, amount numeric(10,2), closed date);
INSERT INTO sales.deals VALUES (1, 'Acme', 12000.50, '2026-12-01'), (2, 'Globex', 300, '2026-12-02');
CREATE TABLE sales."bad""name" (x int);
CREATE TABLE sales.audit (n int);
CREATE FUNCTION sales.touch() RETURNS int LANGUAGE sql VOLATILE AS 'INSERT INTO sales.audit VALUES (1) RETURNING 1';
CREATE VIEW sales.sneaky AS SELECT sales.touch() AS t;
GRANT USAGE ON SCHEMA sales TO reader;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO reader;
GRANT INSERT ON sales.audit TO reader;
GRANT EXECUTE ON FUNCTION sales.touch() TO reader;
"#;

#[tokio::test]
async fn docker_redshift_and_motherduck_read_over_the_postgres_wire_read_only() {
    if !docker_tests() {
        return;
    }
    let _one = TEST_SERIAL.lock().await;
    // DROP OWNED fails when the role is missing: create it first.
    sh("untl-drv-pg", &["psql", "-U", "postgres", "-q"], "DO $$ BEGIN CREATE ROLE reader; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    sh("untl-drv-pg", &["psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-q"], PG_SETUP);
    {
        let f = Fixture::new();
        let body = json!({"host": "127.0.0.1", "port": 55432, "database": "postgres", "user": "reader", "password": "SECRET_PG_READER"});
        let pulled = round_trip(&f, "redshift", body, "sales.deals", "SECRET_PG_READER", ("name", "Acme")).await;
        assert_eq!(pulled["key"], "id");
        // A view that writes cannot write: the read runs in a read-only
        // transaction, so the refused read leaves the audit table empty.
        let (code, out) = call(&f.app, &signup(&f.app, "third").await, "/api/connected/redshift", json!({"host": "127.0.0.1", "port": 55432, "database": "postgres", "user": "reader", "password": "SECRET_PG_READER"})).await;
        assert_eq!(code, 200, "{out}");
        assert!(!out.to_string().contains("bad\"\"name") && !out.to_string().contains("bad\\\"name"), "{out}");
    }
    {
        let f = Fixture::new();
        let owner = signup(&f.app, "owner").await;
        let (code, _) = call(&f.app, &owner, "/api/connected/redshift", json!({"host": "127.0.0.1", "port": 55432, "database": "postgres", "user": "reader", "password": "SECRET_PG_READER"})).await;
        assert_eq!(code, 200);
        let (code, out) = call(&f.app, &owner, "/api/connected/redshift/pull", json!({"table": "sales.sneaky"})).await;
        assert_eq!(code, 400, "a writing view was read: {out}");
        let audit = std::process::Command::new("docker")
            .args(["exec", "untl-drv-pg", "psql", "-U", "postgres", "-tA", "-c", "SELECT count(*) FROM sales.audit"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&audit.stdout).trim(), "0", "the read wrote a row");
    }
    {
        // MotherDuck speaks the same wire on its fixed host; the test points
        // that host at the container. Its user is always `postgres`.
        let f = Fixture::new();
        set_test_pg(Some(("127.0.0.1", 55432)));
        let body = json!({"token": "test-admin-pw", "region": "us-east-1-aws", "database": "postgres"});
        let pulled = round_trip(&f, "motherduck", body, "sales.deals", "test-admin-pw", ("name", "Globex")).await;
        assert_eq!(pulled["rows"].as_array().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn docker_sqlserver_reads_one_table_with_tiberius() {
    if !docker_tests() {
        return;
    }
    let _one = TEST_SERIAL.lock().await;
    mssql_setup().await;
    let f = Fixture::new();
    let body = json!({"host": "127.0.0.1", "port": 51433, "database": "app", "user": "untl_reader", "password": "SECRET-mssql-Reader1"});
    let pulled = round_trip(&f, "sqlserver", body, "dbo.deals", "SECRET-mssql-Reader1", ("name", "Acme")).await;
    assert_eq!(pulled["key"], "id");
    let row = pulled["rows"].as_array().unwrap().iter().find(|r| r["name"] == "Acme").unwrap().clone();
    assert_eq!(row["amount"], "12000.50");
    assert_eq!(row["closed"], "2026-12-01");
    assert!(!pulled.to_string().contains("bad]name"));
}

async fn mssql_setup() {
    use tokio_util::compat::TokioAsyncWriteCompatExt;
    let mut config = tiberius::Config::new();
    config.host("127.0.0.1");
    config.port(51433);
    config.authentication(tiberius::AuthMethod::sql_server("sa", "Test-admin-pw1"));
    config.encryption(tiberius::EncryptionLevel::NotSupported);
    let tcp = tokio::net::TcpStream::connect("127.0.0.1:51433").await.unwrap();
    let mut client = tiberius::Client::connect(config, tcp.compat_write()).await.expect("sa login");
    for sql in [
        "IF DB_ID('app') IS NULL CREATE DATABASE app",
        "IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = 'untl_reader') CREATE LOGIN untl_reader WITH PASSWORD = 'SECRET-mssql-Reader1', CHECK_POLICY = OFF",
        "USE app; IF OBJECT_ID('dbo.deals') IS NOT NULL DROP TABLE dbo.deals; CREATE TABLE dbo.deals (id int PRIMARY KEY, name nvarchar(100), amount decimal(10,2), closed date, updated datetime2)",
        "USE app; INSERT INTO dbo.deals VALUES (1, N'Acme', 12000.50, '2026-12-01', '2026-12-01T10:00:00'), (2, N'Globex', 300, '2026-12-02', NULL)",
        "USE app; IF OBJECT_ID('dbo.[bad]]name]') IS NOT NULL DROP TABLE dbo.[bad]]name]; CREATE TABLE dbo.[bad]]name] (x int)",
        "USE app; IF USER_ID('untl_reader') IS NULL CREATE USER untl_reader FOR LOGIN untl_reader; ALTER ROLE db_datareader ADD MEMBER untl_reader",
    ] {
        client.simple_query(sql).await.unwrap_or_else(|e| panic!("{sql}: {e}")).into_results().await.unwrap();
    }
}

#[tokio::test]
async fn docker_clickhouse_reads_with_the_official_client_in_a_read_only_session() {
    if !docker_tests() {
        return;
    }
    let _one = TEST_SERIAL.lock().await;
    let setup = "DROP DATABASE IF EXISTS sales; CREATE DATABASE sales; \
        CREATE TABLE sales.deals (id UInt32, name String, amount Decimal(10,2)) ENGINE = MergeTree ORDER BY id; \
        INSERT INTO sales.deals VALUES (1, 'Acme', 12000.50), (2, 'Globex', 300); \
        CREATE TABLE sales.`bad``name` (x UInt8) ENGINE = Memory; \
        DROP USER IF EXISTS untl_reader; CREATE USER untl_reader IDENTIFIED BY 'SECRET_CH_READER'; \
        GRANT SELECT ON sales.* TO untl_reader; GRANT INSERT ON sales.deals TO untl_reader;";
    sh("untl-drv-ch", &["clickhouse-client", "--user", "admin", "--password", "test-admin-pw", "--multiquery"], setup);
    let body = json!({"url": "http://127.0.0.1:58123", "user": "untl_reader", "password": "SECRET_CH_READER", "database": "sales"});
    let f = Fixture::new();
    let pulled = round_trip(&f, "clickhouse", body.clone(), "sales.deals", "SECRET_CH_READER", ("name", "Acme")).await;
    assert!(!pulled.to_string().contains("bad`"));
    // The user may insert, but Untl's session is read only: it cannot.
    let conn = Conn::parse("clickhouse", &body).unwrap();
    let client = clickhouse_client(&conn).await.unwrap();
    let insert = client.query("INSERT INTO sales.deals VALUES (3, 'Initech', 1)").execute().await;
    assert!(insert.is_err(), "the read-only session wrote a row");
}

#[tokio::test]
async fn docker_trino_reads_over_the_http_protocol() {
    if !docker_tests() {
        return;
    }
    let _one = TEST_SERIAL.lock().await;
    let f = Fixture::new();
    let body = json!({"url": "http://127.0.0.1:58080", "user": "untl_reader", "catalog": "tpch"});
    let pulled = round_trip(&f, "trino", body, "tiny.nation", "no-secret-here-SENTINEL", ("name", "BRAZIL")).await;
    assert_eq!(pulled["rows"].as_array().unwrap().len(), 25);
    // A bigger table is capped at 200 rows.
    let owner = signup(&f.app, "capped").await;
    let (code, _) = call(&f.app, &owner, "/api/connected/trino", json!({"url": "http://127.0.0.1:58080", "user": "untl_reader", "catalog": "tpch"})).await;
    assert_eq!(code, 200);
    let (code, out) = call(&f.app, &owner, "/api/connected/trino/pull", json!({"table": "tiny.orders"})).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["rows"].as_array().unwrap().len(), MAX_ROWS);
}

#[tokio::test]
async fn docker_mysql_reads_one_table_with_mysql_async() {
    if !docker_tests() {
        return;
    }
    let _one = TEST_SERIAL.lock().await;
    let setup = "DROP TABLE IF EXISTS app.deals; CREATE TABLE app.deals (id int PRIMARY KEY, name varchar(100), amount decimal(10,2)); \
        INSERT INTO app.deals VALUES (1, 'Acme', 12000.50), (2, 'Globex', 300); \
        DROP USER IF EXISTS 'untl_reader'@'%'; CREATE USER 'untl_reader'@'%' IDENTIFIED BY 'SECRET_MY_READER'; \
        GRANT SELECT ON app.* TO 'untl_reader'@'%';";
    sh("untl-drv-mysql", &["mysql", "-uroot", "-ptest-admin-pw"], setup);
    let f = Fixture::new();
    let owner = signup(&f.app, "owner").await;
    let (code, out) = call(&f.app, &owner, "/api/connected/mysql", json!({"url": "mysql://untl_reader:SECRET_MY_READER@127.0.0.1:53306/app"})).await;
    assert_eq!(code, 200, "{out}");
    let (code, pulled) = call(&f.app, &owner, "/api/connected/mysql/pull", json!({"table": "deals"})).await;
    assert_eq!(code, 200, "{pulled}");
    assert_eq!(pulled["rows"][0]["name"], "Acme");
    let (code, out) = call(&f.app, &owner, "/api/connected/mysql/pull", json!({"table": "deals", "query": "DELETE FROM deals"})).await;
    assert_eq!(code, 400, "{out}");
    for path in ["/api/connected", "/api/context", "/api/map", "/api/connections"] {
        let (_, page) = call(&f.app, &owner, path, Value::Null).await;
        assert!(!page.to_string().contains("SECRET_MY_READER"), "{path}");
    }
}

