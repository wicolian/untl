// Boundary tests for hosted team workspaces, single sign-on and the audit
// export. Every case goes through the HTTP router and a real SQLite file.
// A hosted request carries the member email the operator verified as a
// request extension, exactly as `hosted::invoke` sets it.
use crate::{api::router, db::Database, members::HostedMember, model::token};
use aws_lc_rs::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::State,
    http::{Request, header},
    routing::{get, post},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tower::ServiceExt;

struct Fixture {
    path: PathBuf,
    db: Database,
    app: Router,
}
impl Fixture {
    fn new() -> Self {
        let path = PathBuf::from("target").join(format!("test-{}", token())).join("state.sqlite3");
        let db = Database::open(path.clone()).unwrap();
        Self { app: router(db.clone(), path.with_extension("dist")), path, db }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(self.path.parent().unwrap()).unwrap();
    }
}

async fn send(app: &Router, cookie: &str, path: &str, body: Value, member: Option<&str>) -> (u16, Value) {
    let req = if body.is_null() { Request::get(path) } else { Request::post(path) }
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie);
    let mut req = req.body(Body::from(body.to_string())).unwrap();
    if let Some(email) = member {
        req.extensions_mut().insert(HostedMember(email.to_owned()));
    }
    let response = app.clone().oneshot(req).await.unwrap();
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn call(app: &Router, cookie: &str, path: &str, body: Value) -> (u16, Value) {
    send(app, cookie, path, body, None).await
}

async fn signup_as(app: &Router, name: &str, email: &str) -> String {
    let req = Request::post("/api/signup")
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"name":name,"email":email,"password":"test-password"}).to_string()))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let cookie = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_owned();
    cookie.split(';').next().unwrap().into()
}

/// A session the operator would map to this shared database: a fresh token
/// that has no row here yet.
fn hosted_session() -> String {
    format!("untl_session={}", token())
}

async fn invite(app: &Router, owner: &str, email: &str, role: &str) -> String {
    let (code, out) = call(app, owner, "/api/members/invite", json!({"email":email,"role":role})).await;
    assert_eq!(code, 200, "{out}");
    out["token"].as_str().unwrap().to_owned()
}

fn refused(code: u16, out: &Value) -> bool {
    code == 403 && out["code"] == "ROLE_FORBIDDEN"
}

#[tokio::test]
async fn hosted_invite_is_accepted_only_for_the_invited_email_once_and_before_it_expires() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@example.test").await;
    let link = invite(&fx.app, &owner, "ana@example.test", "viewer").await;
    let accept = format!("/api/invites/{link}/accept");
    // The operator verified another email: refused, nothing created.
    let (code, _) = send(&fx.app, &hosted_session(), &accept, json!({}), Some("eve@example.test")).await;
    assert_eq!(code, 403);
    // No verified email and no session row here: signed out.
    let (code, _) = send(&fx.app, &hosted_session(), &accept, json!({}), None).await;
    assert_eq!(code, 401);
    let ana = hosted_session();
    let (code, out) = send(&fx.app, &ana, &accept, json!({"name":"Ana"}), Some("ana@example.test")).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["role"], "viewer");
    // The same link again, even for the same verified email: closed.
    let (code, _) = send(&fx.app, &hosted_session(), &accept, json!({}), Some("ana@example.test")).await;
    assert_eq!(code, 410);

    let late = invite(&fx.app, &owner, "late@example.test", "builder").await;
    fx.db
        .transact(|db, _| {
            db.execute("UPDATE invites SET expires=1 WHERE email='late@example.test'", [])?;
            Ok(())
        })
        .await
        .unwrap();
    let (code, _) = send(&fx.app, &hosted_session(), &format!("/api/invites/{late}/accept"), json!({}),
        Some("late@example.test")).await;
    assert_eq!(code, 410);
}

#[tokio::test]
async fn hosted_member_session_reaches_only_the_shared_workspace_and_its_role_holds() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@example.test").await;
    let (_, mine) = call(&fx.app, &owner, "/api/members", Value::Null).await;
    let shared = mine["workspace"]["id"].as_i64().unwrap();
    let link = invite(&fx.app, &owner, "vic@example.test", "viewer").await;
    let vic = hosted_session();
    let (code, _) = send(&fx.app, &vic, &format!("/api/invites/{link}/accept"), json!({}), Some("vic@example.test")).await;
    assert_eq!(code, 200);
    // Reads the shared workspace, and lists no workspace of its own here.
    let (code, out) = call(&fx.app, &vic, "/api/members", Value::Null).await;
    assert_eq!(code, 200);
    assert_eq!(out["workspace"]["id"], shared);
    assert_eq!(out["role"], "viewer");
    let (_, out) = call(&fx.app, &vic, "/api/workspaces", Value::Null).await;
    let ids: Vec<i64> = out["workspaces"].as_array().unwrap().iter().map(|w| w["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, vec![shared]);
    // The viewer role is enforced for the hosted member.
    for path in ["/api/apps", "/api/sources", "/api/members/invite"] {
        let (code, out) = call(&fx.app, &vic, path, json!({})).await;
        assert!(refused(code, &out), "{path}: {code} {out}");
    }
    // Switching to its own (empty) account in this database is not possible.
    let (_, me) = call(&fx.app, &vic, "/api/members", Value::Null).await;
    let guest = me["you"].as_i64().unwrap();
    let (code, _) = call(&fx.app, &vic, "/api/workspaces/switch", json!({"workspace":guest})).await;
    assert_ne!(code, 200);
    // The guest account can never sign in with a password.
    let (code, _) = call(&fx.app, "", "/api/login", json!({"email":"vic@example.test","password":"x"})).await;
    assert_eq!(code, 401);
}

#[tokio::test]
async fn removed_hosted_member_loses_access_on_the_next_request() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@example.test").await;
    let link = invite(&fx.app, &owner, "bo@example.test", "builder").await;
    let bo = hosted_session();
    send(&fx.app, &bo, &format!("/api/invites/{link}/accept"), json!({}), Some("bo@example.test")).await;
    let (code, out) = call(&fx.app, &bo, "/api/members", Value::Null).await;
    assert_eq!(code, 200);
    let user = out["you"].as_i64().unwrap();
    let (code, _) = call(&fx.app, &owner, "/api/members/remove", json!({"user":user})).await;
    assert_eq!(code, 200);
    // Same session, next request: signed out, never an owner of anything.
    for path in ["/api/members", "/api/state"] {
        let (code, _) = call(&fx.app, &bo, path, Value::Null).await;
        assert_eq!(code, 401, "{path}");
    }
    // Re-attaching by the operator is refused once the membership is gone.
    let (code, _) = send(&fx.app, &hosted_session(), "/api/workspaces/attach", json!({}), Some("bo@example.test")).await;
    assert_eq!(code, 404);
    // The roster tells the operator to drop the member's session mappings.
    let roster = fx.db.transact(|db, _| crate::members::hosted_roster(db)).await.unwrap();
    assert_eq!(roster["revoked"], json!(["bo@example.test"]));
}

#[tokio::test]
async fn attach_needs_the_operator_verified_email_and_a_membership() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@example.test").await;
    let link = invite(&fx.app, &owner, "cy@example.test", "builder").await;
    send(&fx.app, &hosted_session(), &format!("/api/invites/{link}/accept"), json!({}), Some("cy@example.test")).await;
    // A plain HTTP client (no verified email) cannot attach a session.
    let (code, _) = call(&fx.app, &hosted_session(), "/api/workspaces/attach", json!({})).await;
    assert_eq!(code, 404);
    // Another verified email that is not a member: refused.
    let (code, _) = send(&fx.app, &hosted_session(), "/api/workspaces/attach", json!({}), Some("eve@example.test")).await;
    assert_eq!(code, 404);
    let cy = hosted_session();
    let (code, out) = send(&fx.app, &cy, "/api/workspaces/attach", json!({}), Some("cy@example.test")).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["role"], "builder");
}

#[tokio::test]
async fn audit_export_is_owner_only_and_lists_member_changes_and_sign_ins() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@example.test").await;
    let link = invite(&fx.app, &owner, "viewer@example.test", "viewer").await;
    let viewer = signup_as(&fx.app, "Viewer", "viewer@example.test").await;
    let (code, _) = call(&fx.app, &viewer, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200);
    let now = chrono::Utc::now().timestamp_millis();
    let range = json!({"from":now - 86_400_000,"to":now + 86_400_000});
    let (code, out) = call(&fx.app, &viewer, "/api/members/audit", range.clone()).await;
    assert!(refused(code, &out), "{code} {out}");
    let (code, out) = call(&fx.app, &owner, "/api/members/audit", json!({"from":0,"to":1})).await;
    assert_eq!(code, 200);
    assert_eq!(out["events"], json!([]));
    let (code, out) = call(&fx.app, &owner, "/api/members/audit", range).await;
    assert_eq!(code, 200, "{out}");
    let kinds: Vec<&str> = out["events"].as_array().unwrap().iter().map(|e| e["event"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"member.invited") && kinds.contains(&"member.joined"), "{kinds:?}");
    assert!(out["csv"].as_str().unwrap().starts_with("time,actor,event,detail\n"));
}

// ---------------------------------------------------------------- SSO

fn b64(bytes: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

struct Signer {
    key: EcdsaKeyPair,
    kid: String,
}
impl Signer {
    fn new(kid: &str) -> Self {
        Self { key: EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap(), kid: kid.into() }
    }
    fn jwk(&self) -> Value {
        let point = self.key.public_key().as_ref();
        json!({"kty":"EC","crv":"P-256","use":"sig","alg":"ES256","kid":self.kid,
            "x":b64(&point[1..33]),"y":b64(&point[33..65])})
    }
    fn sign(&self, claims: &Value) -> String {
        let head = b64(json!({"alg":"ES256","typ":"JWT","kid":self.kid}).to_string().as_bytes());
        let body = b64(claims.to_string().as_bytes());
        let input = format!("{head}.{body}");
        let sig = self.key.sign(&SystemRandom::new(), input.as_bytes()).unwrap();
        format!("{input}.{}", b64(sig.as_ref()))
    }
}

#[derive(Default)]
struct Provider {
    issuer: String,
    jwks: Value,
    /// The ID token the token endpoint answers with next.
    next: Option<String>,
    challenge: String,
}

/// A local OpenID provider: discovery, token endpoint (checks PKCE) and JWKS.
async fn provider(state: Arc<Mutex<Provider>>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let issuer = format!("http://{}", listener.local_addr().unwrap());
    state.lock().unwrap().issuer = issuer.clone();
    type S = State<Arc<Mutex<Provider>>>;
    let app = Router::new()
        .route("/.well-known/openid-configuration", get(|State(s): S| async move {
            let i = s.lock().unwrap().issuer.clone();
            Json(json!({"issuer":i,"authorization_endpoint":format!("{i}/authorize"),
                "token_endpoint":format!("{i}/token"),"jwks_uri":format!("{i}/jwks")}))
        }))
        .route("/jwks", get(|State(s): S| async move { Json(s.lock().unwrap().jwks.clone()) }))
        .route("/token", post(|State(s): S, body: String| async move {
            let mut p = s.lock().unwrap();
            let verifier = body.split('&').find_map(|kv| kv.strip_prefix("code_verifier=")).unwrap_or("");
            if b64(&Sha256::digest(verifier.as_bytes())) != p.challenge {
                return (axum::http::StatusCode::BAD_REQUEST, Json(json!({"error":"invalid_grant"})));
            }
            (axum::http::StatusCode::OK, Json(json!({"id_token":p.next.take(),"token_type":"Bearer"})))
        }))
        .with_state(state);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    issuer
}

fn query(url: &str, name: &str) -> String {
    let url = reqwest::Url::parse(url).unwrap();
    url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()).unwrap()
}

/// Start an SSO sign-in as a browser: the provider's authorize URL and the
/// cookie that ties the sign-in to this browser.
async fn sso_start(fx: &Fixture, email: &str) -> (String, String) {
    let req = Request::post("/api/sso/start")
        .header("host", "test.ts.net")
        .header("origin", "https://test.ts.net")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"email":email}).to_string()))
        .unwrap();
    let response = fx.app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let browser = response.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap();
    let browser = browser.split(';').next().unwrap().to_owned();
    assert!(browser.starts_with("untl_sso="), "{browser}");
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let out: Value = serde_json::from_slice(&bytes).unwrap();
    (out["url"].as_str().unwrap().to_owned(), browser)
}

/// Come back from the provider the way a browser does (top-level,
/// cross-site), with or without the browser cookie: the status, the session
/// cookie when one was set, and where it sends the browser.
async fn sso_callback(fx: &Fixture, state: &str, browser: Option<&str>) -> (u16, Option<String>, String) {
    let mut req = Request::get(format!("/api/sso/callback?code=c1&state={state}"))
        .header("host", "test.ts.net")
        .header("sec-fetch-site", "cross-site");
    if let Some(browser) = browser {
        req = req.header(header::COOKIE, browser);
    }
    let response = fx.app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let cookie = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|c| c.to_str().unwrap().split(';').next().unwrap().to_owned())
        .find(|c| c.starts_with("untl_session=") && c != "untl_session=");
    let location = response.headers().get(header::LOCATION).map(|l| l.to_str().unwrap().to_owned()).unwrap_or_default();
    (response.status().as_u16(), cookie, location)
}

/// Get the provider ready to answer this sign-in with `make(nonce)`.
fn sso_prime(idp: &Arc<Mutex<Provider>>, url: &str, make: &dyn Fn(&str) -> String) {
    let mut p = idp.lock().unwrap();
    p.challenge = query(url, "code_challenge");
    p.next = Some(make(&query(url, "nonce")));
}

/// One whole SSO sign-in in one browser.
async fn sso_sign_in(
    fx: &Fixture,
    idp: &Arc<Mutex<Provider>>,
    email: &str,
    make: impl Fn(&str) -> String,
) -> (u16, Option<String>, String) {
    let (url, browser) = sso_start(fx, email).await;
    sso_prime(idp, &url, &make);
    sso_callback(fx, &query(&url, "state"), Some(&browser)).await
}

/// Builds the ID token the fake provider returns, from the sign-in nonce.
type MakeToken<'a> = Box<dyn Fn(&str) -> String + 'a>;

#[tokio::test]
async fn sso_refuses_id_tokens_with_wrong_audience_issuer_expiry_signature_or_nonce() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@corp.test").await;
    let signer = Signer::new("k1");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    let (code, out) = call(&fx.app, &owner, "/api/sso", json!({"issuer":issuer,"clientId":"untl-client",
        "clientSecret":"s3cret","domain":"corp.test","joinAsViewer":false})).await;
    assert_eq!(code, 200, "{out}");
    assert!(!out.to_string().contains("s3cret"), "the secret never comes back");
    let now = chrono::Utc::now().timestamp();
    let claims = |nonce: &str| json!({"iss":issuer,"aud":"untl-client","sub":"u1","email":"owner@corp.test",
        "email_verified":true,"iat":now,"exp":now + 300,"nonce":nonce});
    let with = |nonce: &str, key: &str, value: Value| {
        let mut c = claims(nonce);
        c[key] = value;
        c
    };
    let other = Signer::new("k1");
    let cases: Vec<(&str, MakeToken)> = vec![
        ("wrong aud", Box::new(|n| signer.sign(&with(n, "aud", json!("someone-else"))))),
        ("wrong iss", Box::new(|n| signer.sign(&with(n, "iss", json!("https://evil.test"))))),
        ("expired", Box::new(|n| signer.sign(&with(n, "exp", json!(now - 600))))),
        ("bad signature", Box::new(|n| other.sign(&claims(n)))),
        ("wrong nonce", Box::new(|_| signer.sign(&claims("not-the-nonce")))),
    ];
    for (name, make) in &cases {
        let (code, cookie, location) = sso_sign_in(&fx, &idp, "owner@corp.test", make).await;
        assert_eq!(code, 303, "{name}");
        assert!(cookie.is_none(), "{name}: signed in");
        assert!(location.starts_with("/?sso="), "{name}: {location}");
    }
    // A good token signs the owner in, and the session works.
    let (code, cookie, location) = sso_sign_in(&fx, &idp, "owner@corp.test", |n| signer.sign(&claims(n))).await;
    assert_eq!((code, location.as_str()), (303, "/"));
    let session = cookie.expect("signed in");
    let (code, out) = call(&fx.app, &session, "/api/members", Value::Null).await;
    assert_eq!((code, out["role"].as_str()), (200, Some("owner")));
}

#[tokio::test]
async fn sso_state_works_once_and_new_people_join_only_when_the_owner_allows_it() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@corp.test").await;
    let signer = Signer::new("k2");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    let config = |join: bool| json!({"issuer":issuer,"clientId":"c","clientSecret":"s","domain":"corp.test","joinAsViewer":join});
    call(&fx.app, &owner, "/api/sso", config(false)).await;
    let now = chrono::Utc::now().timestamp();
    let token_for = |email: &'static str| {
        let (signer, issuer) = (&signer, issuer.clone());
        move |n: &str| signer.sign(&json!({"iss":issuer,"aud":"c","sub":email,"email":email,"email_verified":true,"iat":now,"exp":now + 300,"nonce":n}))
    };
    // Not a member and joining is off: refused.
    let (_, cookie, _) = sso_sign_in(&fx, &idp, "new@corp.test", token_for("new@corp.test")).await;
    assert!(cookie.is_none());
    // Joining on: the new person joins as a viewer only.
    call(&fx.app, &owner, "/api/sso", config(true)).await;
    let (_, cookie, _) = sso_sign_in(&fx, &idp, "new@corp.test", token_for("new@corp.test")).await;
    let new = cookie.expect("joined");
    let (_, out) = call(&fx.app, &new, "/api/members", Value::Null).await;
    assert_eq!(out["role"], "viewer");
    let (code, out) = call(&fx.app, &new, "/api/apps", json!({})).await;
    assert!(refused(code, &out));
    // A state works once: the same callback again, with a good token ready, is refused.
    let (url, browser) = sso_start(&fx, "new@corp.test").await;
    let make = token_for("new@corp.test");
    for signs_in in [true, false] {
        sso_prime(&idp, &url, &make);
        let (_, cookie, _) = sso_callback(&fx, &query(&url, "state"), Some(&browser)).await;
        assert_eq!(cookie.is_some(), signs_in);
    }
    // Members other than the owner cannot read or change the SSO setup.
    let (code, out) = call(&fx.app, &new, "/api/sso", Value::Null).await;
    assert!(refused(code, &out), "{code} {out}");
}

#[tokio::test]
async fn sso_callback_signs_in_only_the_browser_that_started_it() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@corp.test").await;
    let signer = Signer::new("k3");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    call(&fx.app, &owner, "/api/sso", json!({"issuer":issuer,"clientId":"c","clientSecret":"s","domain":"corp.test"})).await;
    let now = chrono::Utc::now().timestamp();
    let make = |n: &str| signer.sign(&json!({"iss":issuer,"aud":"c","sub":"o","email":"owner@corp.test",
        "iat":now,"exp":now + 300,"nonce":n}));
    // A callback link from someone else's sign-in, opened with no cookie or
    // with another browser's cookie, signs nobody in.
    let (url, _) = sso_start(&fx, "owner@corp.test").await;
    sso_prime(&idp, &url, &make);
    let (code, cookie, location) = sso_callback(&fx, &query(&url, "state"), None).await;
    assert_eq!((code, cookie.is_none()), (303, true), "{location}");
    let (url, _) = sso_start(&fx, "owner@corp.test").await;
    let (_, other) = sso_start(&fx, "owner@corp.test").await;
    sso_prime(&idp, &url, &make);
    let (_, cookie, _) = sso_callback(&fx, &query(&url, "state"), Some(&other)).await;
    assert!(cookie.is_none(), "another browser's cookie");
}

#[tokio::test]
async fn sso_never_takes_over_an_account_from_outside_the_workspace() {
    let fx = Fixture::new();
    let owner = signup_as(&fx.app, "Owner", "owner@corp.test").await;
    // Two people with their own workspaces on the same server, both in the domain.
    let _outsider = signup_as(&fx.app, "Outsider", "outsider@corp.test").await;
    let member = signup_as(&fx.app, "Member", "member@corp.test").await;
    let link = invite(&fx.app, &owner, "member@corp.test", "builder").await;
    let (code, out) = call(&fx.app, &member, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    let signer = Signer::new("k4");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    let (code, out) = call(&fx.app, &owner, "/api/sso", json!({"issuer":issuer,"clientId":"c","clientSecret":"s",
        "domain":"corp.test","joinAsViewer":true})).await;
    assert_eq!(code, 200, "{out}");
    let now = chrono::Utc::now().timestamp();
    let token_for = |email: &'static str| {
        let (signer, issuer) = (&signer, issuer.clone());
        move |n: &str| signer.sign(&json!({"iss":issuer,"aud":"c","sub":email,"email":email,"email_verified":true,"iat":now,"exp":now + 300,"nonce":n}))
    };
    // The workspace's provider names an account that is not a member: refused,
    // even with joining on, and it does not become a member.
    let (_, cookie, _) = sso_sign_in(&fx, &idp, "outsider@corp.test", token_for("outsider@corp.test")).await;
    assert!(cookie.is_none(), "an outside account was signed in by another workspace's provider");
    let (_, out) = call(&fx.app, &owner, "/api/members", Value::Null).await;
    assert!(!out.to_string().contains("outsider@corp.test"), "{out}");
    // A member signed in by SSO reaches the shared workspace only, never
    // their own account's workspace.
    let (_, cookie, _) = sso_sign_in(&fx, &idp, "member@corp.test", token_for("member@corp.test")).await;
    let sso = cookie.expect("a member signs in");
    let (code, out) = call(&fx.app, &sso, "/api/workspaces", Value::Null).await;
    assert_eq!(code, 200, "{out}");
    let spaces = out["workspaces"].as_array().unwrap();
    assert_eq!(spaces.len(), 1, "{out}");
    let (_, mine) = call(&fx.app, &member, "/api/workspaces", Value::Null).await;
    let own = mine["workspaces"].as_array().unwrap().iter().find(|w| w["role"] == "owner").unwrap()["id"].clone();
    let (code, out) = call(&fx.app, &sso, "/api/workspaces/switch", json!({"workspace":own})).await;
    assert_eq!(code, 404, "{out}");
    let (_, out) = call(&fx.app, &sso, "/api/members", Value::Null).await;
    assert_eq!(out["role"], "builder", "{out}");
}

#[tokio::test]
async fn sso_is_set_up_only_by_the_workspace_creator_and_never_for_another_teams_domain() {
    let fx = Fixture::new();
    let signer = Signer::new("k5");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    let config = |domain: &str| json!({"issuer":issuer,"clientId":"c","clientSecret":"s","domain":domain});
    // An invited owner may not point the workspace at an identity provider.
    let creator = signup_as(&fx.app, "Creator", "creator@corp.test").await;
    let second = signup_as(&fx.app, "Second", "second@corp.test").await;
    let link = invite(&fx.app, &creator, "second@corp.test", "owner").await;
    let (code, out) = call(&fx.app, &second, &format!("/api/invites/{link}/accept"), json!({})).await;
    assert_eq!(code, 200, "{out}");
    let (code, out) = call(&fx.app, &second, "/api/sso", config("corp.test")).await;
    assert!(refused(code, &out), "{code} {out}");
    // A stranger's workspace may not claim the domain corp.test already works in.
    let stranger = signup_as(&fx.app, "Stranger", "stranger@elsewhere.test").await;
    let (code, out) = call(&fx.app, &stranger, "/api/sso", config("corp.test")).await;
    assert_eq!(code, 409, "{out}");
    // The creator can.
    let (code, out) = call(&fx.app, &creator, "/api/sso", config("corp.test")).await;
    assert_eq!(code, 200, "{out}");
}

#[tokio::test]
async fn sso_refuses_a_domain_whose_person_works_alone_in_another_workspace() {
    let fx = Fixture::new();
    // Ann of corp.test made her own workspace and invited nobody.
    signup_as(&fx.app, "Ann", "ann@corp.test").await;
    let eve = signup_as(&fx.app, "Eve", "eve@other.test").await;
    let signer = Signer::new("k9");
    let idp = Arc::new(Mutex::new(Provider { jwks: json!({"keys":[signer.jwk()]}), ..Default::default() }));
    let issuer = provider(idp.clone()).await;
    let (code, out) = call(&fx.app, &eve, "/api/sso", json!({"issuer":issuer,"clientId":"c","clientSecret":"s","domain":"corp.test"})).await;
    assert_eq!(code, 409, "{out}");
    // A domain nobody else uses is still free.
    let (code, out) = call(&fx.app, &eve, "/api/sso", json!({"issuer":issuer,"clientId":"c","clientSecret":"s","domain":"other.test"})).await;
    assert_eq!(code, 200, "{out}");
}
