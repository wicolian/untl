//! Single sign-on with OpenID Connect, for Enterprise and self-hosted
//! workspaces. The owner sets the issuer URL, client id and secret (sealed
//! like connection secrets) and one allowed email domain. People of that
//! domain then sign in with the authorization code flow and PKCE.
//!
//! ID tokens are checked with the `openidconnect` crate
//! (github.com/ramosbugs/openidconnect-rs): signature against the issuer's
//! JWKS (cached for an hour, fetched again once for an unknown key), `iss`,
//! `aud`, `exp` and the one-time `nonce`. Only asymmetric algorithms are
//! accepted. The email maps to a member of the workspace; with "join as
//! viewer" on, a new person of the domain joins as a viewer the first time.
//!
//! Contract and setup: docs/sso.md.
use crate::{
    api::{Error, Outcome},
    db::Database,
    members::{Role, record},
    model::token,
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use openidconnect::{
    ClientId, IssuerUrl, Nonce, PkceCodeChallenge,
    core::{CoreIdToken, CoreIdTokenVerifier, CoreJsonWebKeySet, CoreJwsSigningAlgorithm},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::str::FromStr;

type Reply = Outcome<Json<Value>>;

/// How long a started sign-in may take at the identity provider.
const STATE_MS: i64 = 10 * 60 * 1000;
/// How long a fetched JWKS is trusted before it is fetched again.
const JWKS_MS: i64 = 60 * 60 * 1000;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sso_config(
            workspace INTEGER PRIMARY KEY REFERENCES owners(id),
            issuer TEXT NOT NULL, client_id TEXT NOT NULL, secret TEXT NOT NULL,
            domain TEXT NOT NULL UNIQUE, join_viewer INTEGER NOT NULL,
            authorize TEXT NOT NULL, token TEXT NOT NULL, jwks_uri TEXT NOT NULL,
            updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sso_states(
            digest BLOB PRIMARY KEY, workspace INTEGER NOT NULL, browser BLOB NOT NULL,
            nonce TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sso_jwks(
            issuer TEXT PRIMARY KEY, body TEXT NOT NULL, fetched INTEGER NOT NULL);",
    )?;
    // The workspace an SSO session is pinned to (see members::access).
    let has_sso = conn
        .prepare("PRAGMA table_info(sessions)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "sso");
    if !has_sso {
        conn.execute("ALTER TABLE sessions ADD COLUMN sso INTEGER", [])?;
    }
    Ok(())
}

/// The cookie that ties a started sign-in to the browser that started it, so
/// a callback URL from someone else's sign-in cannot sign this browser in.
const BROWSER_COOKIE: &str = "untl_sso";

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/sso", get(show).post(save))
        .route("/api/sso/remove", post(remove))
        .route("/api/sso/start", post(start))
        .route("/api/sso/callback", get(callback))
}

fn digest(raw: &str) -> Vec<u8> {
    Sha256::digest(raw.as_bytes()).to_vec()
}

fn owner_only(db: &Connection, h: &HeaderMap) -> Outcome<crate::members::Access> {
    // A hosted account is its own database and the sign-in route cannot
    // know which one a domain belongs to, so SSO is a self-host feature for
    // now (docs/sso.md).
    if std::env::var("UNTL_WORKSPACE_SCOPE").is_ok() {
        return Err(Error::new(
            StatusCode::NOT_FOUND,
            "Single sign-on is available on self-hosted Untl. For a hosted workspace, contact us.",
            Some("SSO_UNAVAILABLE"),
        ));
    }
    let a = crate::members::access(db, h)?;
    if a.role != Role::Owner {
        return Err(Error::new(
            StatusCode::FORBIDDEN,
            "Your role in this workspace cannot do this. Ask a workspace owner.",
            Some("ROLE_FORBIDDEN"),
        ));
    }
    Ok(a)
}

/// An issuer and its endpoints must be HTTPS. The tests run a provider on
/// the loopback address over plain HTTP; a real server never accepts that.
fn issuer_url(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    let loopback = cfg!(test) && matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    let ok = (url.scheme() == "https" || (url.scheme() == "http" && loopback))
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    ok.then(|| raw.trim().trim_end_matches('/').to_owned())
}

/// A client for one identity provider URL. The host is resolved and checked
/// against the shared address block list (cloud metadata is never reached;
/// private addresses only on self-host, where an in-house provider is
/// normal), and the connection is pinned to the checked address so a second
/// DNS answer cannot point it elsewhere.
async fn http(url: &str) -> Outcome<reqwest::Client> {
    let parsed = reqwest::Url::parse(url).map_err(|_| Error::bad("The identity provider address is not valid."))?;
    let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_owned();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let internal = crate::connectors::internal_allowed(true);
    let addr = crate::connectors::checked_addr("identity provider", &host, port, internal)
        .await
        .map_err(|e| match e {
            crate::connectors::CError::Refused(message) => Error::bad_text(message),
            _ => Error::bad("This server could not reach that identity provider."),
        })?;
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .no_proxy()
        .resolve(&host, addr)
        .build()
        .map_err(|_| Error::internal())
}


/// Discovery documents and key sets are small; a larger reply is refused.
const MAX_DOC_BYTES: usize = 64 * 1024;
#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
}

/// OpenID Connect Discovery 1.0, section 4: the document must name the same
/// issuer it was fetched for.
async fn discover(issuer: &str) -> Outcome<Discovery> {
    let fail = || Error::bad("Could not read the identity provider's OpenID configuration. Check the issuer URL.");
    let reply = http(issuer)
        .await?
        .get(format!("{issuer}/.well-known/openid-configuration"))
        .send()
        .await
        .map_err(|_| fail())?;
    let bytes = crate::connectors::read_capped(reply, MAX_DOC_BYTES).await.ok_or_else(fail)?;
    let doc: Discovery = serde_json::from_slice(&bytes).map_err(|_| fail())?;
    if doc.issuer.trim_end_matches('/') != issuer {
        return Err(Error::bad("The identity provider names a different issuer. Use the exact issuer URL."));
    }
    for url in [&doc.authorization_endpoint, &doc.token_endpoint, &doc.jwks_uri] {
        if issuer_url(url).is_none() {
            return Err(Error::bad("The identity provider's endpoints must use HTTPS."));
        }
    }
    Ok(doc)
}

fn view(db: &Connection, workspace: i64) -> Outcome<Value> {
    let row: Option<(String, String, String, bool, i64)> = db
        .query_row(
            "SELECT issuer,client_id,domain,join_viewer,updated FROM sso_config WHERE workspace=?1",
            [workspace],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    Ok(match row {
        Some((issuer, client_id, domain, join_viewer, updated)) => json!({"sso":{
            "issuer":issuer,"clientId":client_id,"domain":domain,"joinAsViewer":join_viewer,
            "updated":updated,"secret":"saved"}}),
        None => json!({"sso":null}),
    })
}

async fn show(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |db, _| view(db, owner_only(db, &h)?.workspace).map(Json)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Config {
    issuer: String,
    client_id: String,
    /// Empty keeps the saved secret.
    #[serde(default)]
    client_secret: String,
    domain: String,
    #[serde(default)]
    join_as_viewer: bool,
}

fn domain_name(raw: &str) -> Option<String> {
    let d = raw.trim().trim_start_matches('@').to_ascii_lowercase();
    (d.contains('.')
        && d.len() <= 253
        && d.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !d.starts_with(['.', '-'])
        && !d.ends_with(['.', '-']))
    .then_some(d)
}

async fn save(State(db): State<Database>, h: HeaderMap, Json(input): Json<Config>) -> Reply {
    let issuer = issuer_url(&input.issuer)
        .ok_or_else(|| Error::bad("Enter the issuer URL. It must start with https://."))?;
    let client_id = input.client_id.trim().to_owned();
    if client_id.is_empty() || client_id.len() > 512 {
        return Err(Error::bad("Enter the client ID from your identity provider."));
    }
    let domain = domain_name(&input.domain)
        .ok_or_else(|| Error::bad("Enter one email domain, like example.com."))?;
    let secret = input.client_secret.trim().to_owned();
    if secret.len() > 4096 {
        return Err(Error::bad("The client secret is too long."));
    }
    // Check the role before reaching out to the network.
    let headers = h.clone();
    db.transact(move |db, _| owner_only(db, &headers).map(|_| ())).await?;
    let found = discover(&issuer).await?;
    let sealed = if secret.is_empty() { None } else { Some(crate::connectors::seal(&secret)?) };
    db.transact(move |db, time| {
        let a = owner_only(db, &h)?;
        // The identity provider decides who signs in, so only the person who
        // made the workspace may point it somewhere, not an invited owner.
        if a.user != a.workspace {
            return Err(Error::new(
                StatusCode::FORBIDDEN,
                "Only the person who made this workspace can set up single sign-on.",
                Some("ROLE_FORBIDDEN"),
            ));
        }
        let taken: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sso_config WHERE domain=?1 AND workspace<>?2)",
            params![domain, a.workspace],
            |r| r.get(0),
        )?;
        if taken {
            return Err(Error::conflict("Another workspace on this server already uses this domain for SSO."));
        }
        // A domain whose people already work together in another workspace
        // belongs to that team: this workspace may not claim it.
        let pattern = format!("%@{domain}");
        // A person of the domain who works alone, in their own workspace with
        // no members rows, counts too when the workspace creator is not of the
        // domain: nobody outside a domain may claim it over its own people.
        let used: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM members m JOIN owners o ON o.id IN (m.user, m.workspace)
              WHERE m.workspace<>?1 AND o.id<>?1 AND lower(o.email) LIKE ?2)
             OR (NOT EXISTS(SELECT 1 FROM owners WHERE id=?1 AND lower(email) LIKE ?2)
              AND EXISTS(SELECT 1 FROM owners o WHERE o.id<>?1 AND lower(o.email) LIKE ?2
              AND o.id NOT IN (SELECT user FROM members WHERE workspace=?1)))",
            // domain_name allows only letters, digits, dots and dashes: no LIKE wildcards.
            params![a.workspace, pattern],
            |r| r.get(0),
        )?;
        if used {
            return Err(Error::conflict("People of this domain already work in another workspace on this server."));
        }
        let saved: Option<String> = db
            .query_row("SELECT secret FROM sso_config WHERE workspace=?1", [a.workspace], |r| r.get(0))
            .optional()?;
        let secret = sealed.or(saved).ok_or_else(|| Error::bad("Enter the client secret."))?;
        db.execute(
            "INSERT INTO sso_config(workspace,issuer,client_id,secret,domain,join_viewer,authorize,token,jwks_uri,updated)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(workspace) DO UPDATE SET issuer=excluded.issuer, client_id=excluded.client_id,
               secret=excluded.secret, domain=excluded.domain, join_viewer=excluded.join_viewer,
               authorize=excluded.authorize, token=excluded.token, jwks_uri=excluded.jwks_uri,
               updated=excluded.updated",
            params![a.workspace, issuer, client_id, secret, domain, input.join_as_viewer,
                found.authorization_endpoint, found.token_endpoint, found.jwks_uri, time],
        )?;
        db.execute("DELETE FROM sso_jwks WHERE issuer=?1", [&issuer])?;
        let who = crate::members::actor(db, a.user)?;
        record(db, a.workspace, time, &who, "sso.configured",
            &format!("{issuer} for {domain}, join as viewer {}", if input.join_as_viewer { "on" } else { "off" }))?;
        view(db, a.workspace).map(Json)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
async fn remove(State(db): State<Database>, h: HeaderMap, Json(_): Json<Empty>) -> Reply {
    db.transact(move |db, time| {
        let a = owner_only(db, &h)?;
        if db.execute("DELETE FROM sso_config WHERE workspace=?1", [a.workspace])? > 0 {
            let who = crate::members::actor(db, a.user)?;
            record(db, a.workspace, time, &who, "sso.removed", "Single sign-on turned off")?;
        }
        view(db, a.workspace).map(Json)
    })
    .await
}

fn origin(h: &HeaderMap) -> Outcome<String> {
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).ok_or_else(|| Error::bad("Missing host."))?;
    let proto = h.get("x-forwarded-proto").and_then(|v| v.to_str().ok());
    let local = host.starts_with("127.0.0.1") || host.starts_with("localhost");
    let scheme = if proto == Some("https") || !local { "https" } else { "http" };
    Ok(format!("{scheme}://{host}"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    email: String,
}
async fn start(State(db): State<Database>, h: HeaderMap, Json(input): Json<Start>) -> Outcome<Response> {
    let domain = input
        .email
        .trim()
        .rsplit_once('@')
        .and_then(|(_, d)| domain_name(d))
        .ok_or_else(|| Error::bad("Enter your work email."))?;
    let redirect = format!("{}/api/sso/callback", origin(&h)?);
    let state = token();
    let browser = token();
    let browser_digest = digest(&browser);
    let nonce = Nonce::new_random();
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let (state_digest, nonce_text, verifier_text) =
        (digest(&state), nonce.secret().clone(), verifier.secret().clone());
    let (authorize, client_id) = db
        .transact(move |db, time| {
            let found: Option<(i64, String, String)> = db
                .query_row(
                    "SELECT workspace,authorize,client_id FROM sso_config WHERE domain=?1",
                    [&domain],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let (workspace, authorize, client_id) = found.ok_or_else(|| {
                Error::new(StatusCode::NOT_FOUND, "Single sign-on is not set up for this email domain. Sign in with your password.", Some("SSO_NOT_SET_UP"))
            })?;
            db.execute("DELETE FROM sso_states WHERE expires<=?1", [time])?;
            db.execute(
                "INSERT INTO sso_states(digest,workspace,browser,nonce,verifier,expires) VALUES(?1,?2,?3,?4,?5,?6)",
                params![state_digest, workspace, browser_digest, nonce_text, verifier_text, time + STATE_MS],
            )?;
            Ok((authorize, client_id))
        })
        .await?;
    let mut url = reqwest::Url::parse(&authorize).map_err(|_| Error::internal())?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state)
        .append_pair("nonce", nonce.secret())
        .append_pair("code_challenge", challenge.as_str())
        .append_pair("code_challenge_method", "S256")
        .append_pair("login_hint", input.email.trim());
    // Lax, so the identity provider's top-level redirect back still carries it.
    let secure = if origin(&h)?.starts_with("https://") { "; Secure" } else { "" };
    let cookie = format!("{BROWSER_COOKIE}={browser}; Path=/api/sso; Max-Age=600; HttpOnly; SameSite=Lax{secure}");
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({"url": url.to_string()}))).into_response())
}

/// The claims Untl uses from a verified ID token.
#[derive(Debug, PartialEq, Eq)]
pub struct Verified {
    pub email: String,
    pub name: Option<String>,
}

/// Check one ID token: signature against `jwks`, `iss`, `aud` (only the
/// client id), `exp`, and the `nonce` this sign-in sent. Asymmetric
/// signatures only, so a token cannot be forged from the client secret.
pub fn verify(id_token: &str, jwks: &str, issuer: &str, client_id: &str, nonce: &str) -> Result<Verified, String> {
    let keys: CoreJsonWebKeySet = serde_json::from_str(jwks).map_err(|_| "The provider's keys could not be read.")?;
    let token = CoreIdToken::from_str(id_token).map_err(|_| "The ID token could not be read.")?;
    let verifier = CoreIdTokenVerifier::new_public_client(
        ClientId::new(client_id.to_owned()),
        IssuerUrl::new(issuer.to_owned()).map_err(|_| "The issuer URL is not valid.")?,
        keys,
    )
    .set_allowed_algs([
        CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256,
        CoreJwsSigningAlgorithm::RsaSsaPssSha256,
        CoreJwsSigningAlgorithm::EcdsaP256Sha256,
    ]);
    let expected = Nonce::new(nonce.to_owned());
    let claims = token.claims(&verifier, &expected).map_err(|e| format!("The ID token was refused: {e}"))?;
    if claims.email_verified() != Some(true) {
        return Err("The identity provider has not verified this email.".into());
    }
    let email = claims
        .email()
        .map(|e| e.as_str().trim().to_lowercase())
        .filter(|e| e.contains('@'))
        .ok_or("The ID token has no email. Add the email scope at your identity provider.")?;
    let name = claims
        .name()
        .and_then(|n| n.get(None))
        .map(|n| n.as_str().chars().filter(|c| !c.is_control()).take(80).collect());
    Ok(Verified { email, name })
}

/// The JWKS for an issuer, from the cache unless it is older than an hour or
/// `fresh` asks for a new copy (an unknown key id after a key rotation).
async fn jwks(db: &Database, issuer: &str, uri: &str, fresh: bool) -> Outcome<String> {
    let issuer_key = issuer.to_owned();
    let cached: Option<(String, i64)> = db
        .transact(move |db, time| {
            Ok(db
                .query_row("SELECT body,fetched FROM sso_jwks WHERE issuer=?1", [&issuer_key], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .optional()?
                .filter(|(_, fetched): &(String, i64)| time - fetched < JWKS_MS))
        })
        .await?;
    if let Some((body, _)) = cached.filter(|_| !fresh) {
        return Ok(body);
    }
    let reply = http(uri)
        .await?
        .get(uri)
        .send()
        .await
        .map_err(|_| Error::bad("Could not read the identity provider's signing keys."))?;
    let bytes = crate::connectors::read_capped(reply, MAX_DOC_BYTES)
        .await
        .ok_or_else(|| Error::bad("Could not read the identity provider's signing keys, or the key set is too large."))?;
    let body = String::from_utf8(bytes).map_err(|_| Error::bad("Could not read the identity provider's signing keys."))?;
    let (issuer_key, stored) = (issuer.to_owned(), body.clone());
    db.transact(move |db, time| {
        db.execute(
            "INSERT INTO sso_jwks(issuer,body,fetched) VALUES(?1,?2,?3)
             ON CONFLICT(issuer) DO UPDATE SET body=excluded.body, fetched=excluded.fetched",
            params![issuer_key, stored, time],
        )?;
        Ok(())
    })
    .await?;
    Ok(body)
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// `application/x-www-form-urlencoded` body for the token request.
fn form(pairs: &[(&str, &str)]) -> String {
    let mut url = reqwest::Url::parse("http://form.invalid/").expect("static URL");
    url.query_pairs_mut().extend_pairs(pairs);
    url.query().unwrap_or_default().to_owned()
}

#[derive(Deserialize)]
struct Tokens {
    id_token: String,
}

/// A plain page that sends the person back to sign-in with a message.
fn back(message: &str) -> Response {
    let text: String = message.chars().filter(|c| c.is_ascii_alphanumeric() || " .,'-".contains(*c)).collect();
    let target = format!("/?sso={}", text.replace(' ', "+"));
    // A JSON body, so api::guard keeps this redirect as it is (it rewrites
    // any other non-2xx /api/ answer into a JSON error).
    (
        StatusCode::SEE_OTHER,
        [(header::LOCATION, target), (header::CACHE_CONTROL, "no-store".into()), (header::SET_COOKIE, CLEAR_BROWSER.into())],
        Json(json!({"error": message})),
    )
        .into_response()
}

const CLEAR_BROWSER: &str = "untl_sso=; Path=/api/sso; Max-Age=0; HttpOnly; SameSite=Lax";

async fn callback(State(db): State<Database>, h: HeaderMap, Query(q): Query<Callback>) -> Response {
    match finish(&db, &h, q).await {
        Ok(response) => response,
        Err(message) => back(&message),
    }
}

async fn finish(db: &Database, h: &HeaderMap, q: Callback) -> Result<Response, String> {
    if q.error.is_some() {
        return Err("Sign-in was cancelled at your identity provider.".into());
    }
    let (Some(code), Some(state)) = (q.code, q.state) else {
        return Err("Sign-in did not finish. Try again.".into());
    };
    let redirect = format!("{}/api/sso/callback", origin(h).map_err(|_| "Sign-in did not finish.")?);
    let browser = h
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(&format!("{BROWSER_COOKIE}=")).map(str::to_owned))
        .map(|b| digest(&b));
    // The state works once and for ten minutes, whatever happens next.
    let state_digest = digest(&state);
    let started = db
        .transact(move |db, time| {
            let row: Option<(i64, Vec<u8>, String, String, i64)> = db
                .query_row(
                    "SELECT workspace,browser,nonce,verifier,expires FROM sso_states WHERE digest=?1",
                    [&state_digest],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            db.execute("DELETE FROM sso_states WHERE digest=?1", [&state_digest])?;
            // The callback must come back to the browser that started it.
            let same_browser = |stored: &[u8]| {
                browser.as_deref().is_some_and(|b| bool::from(subtle::ConstantTimeEq::ct_eq(b, stored)))
            };
            let Some((workspace, _, nonce, verifier, _)) = row.filter(|r| r.4 > time && same_browser(&r.1)) else {
                return Ok(None);
            };
            let config: (String, String, String, String, String, bool) = db.query_row(
                "SELECT issuer,client_id,secret,token,jwks_uri,join_viewer FROM sso_config WHERE workspace=?1",
                [workspace],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )?;
            Ok(Some((workspace, nonce, verifier, config)))
        })
        .await
        .map_err(|_| "Sign-in did not finish. Try again.")?;
    let Some((workspace, nonce, verifier, (issuer, client_id, sealed, token_url, jwks_uri, join_viewer))) = started else {
        return Err("This sign-in link has expired. Try again.".into());
    };
    let secret = crate::connectors::open(&sealed).map_err(|_| "Single sign-on is not set up correctly. Ask a workspace owner.")?;
    let tokens: Tokens = http(&token_url)
        .await
        .map_err(|_| "Sign-in did not finish.")?
        .post(&token_url)
        .basic_auth(&client_id, Some(&secret))
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form(&[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", redirect.as_str()),
            ("code_verifier", verifier.as_str()),
        ]))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "Your identity provider refused the sign-in. Try again.")?
        .json()
        .await
        .map_err(|_| "Your identity provider sent an answer Untl could not read.")?;
    let keys = jwks(db, &issuer, &jwks_uri, false).await.map_err(|_| "Could not read your identity provider's keys.")?;
    let verified = match verify(&tokens.id_token, &keys, &issuer, &client_id, &nonce) {
        Ok(v) => v,
        // One fresh fetch for a key rotation; never more.
        Err(_) => {
            let keys = jwks(db, &issuer, &jwks_uri, true).await.map_err(|_| "Could not read your identity provider's keys.")?;
            verify(&tokens.id_token, &keys, &issuer, &client_id, &nonce)?
        }
    };
    let key = token();
    let session = digest(&key);
    let body = db
        .transact(move |db, time| {
            let domain: String = db.query_row("SELECT domain FROM sso_config WHERE workspace=?1", [workspace], |r| r.get(0))?;
            if verified.email.rsplit_once('@').map(|(_, d)| d) != Some(domain.as_str()) {
                return Ok(Err("This email is not in the domain set up for single sign-on."));
            }
            let found: Option<i64> = db
                .query_row("SELECT id FROM owners WHERE email=?1", [&verified.email], |r| r.get(0))
                .optional()?;
            let member = |user: i64| -> Outcome<bool> {
                Ok(user == workspace
                    || db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM members WHERE workspace=?1 AND user=?2)",
                        params![workspace, user],
                        |r| r.get(0),
                    )?)
            };
            // An account that exists outside this workspace is never joined or
            // signed in by this workspace's provider: it must accept an invite
            // with its own sign-in first. Only new people join by SSO.
            let user = match found {
                Some(user) if member(user)? => user,
                Some(_) => return Ok(Err("You are not a member of this workspace. Ask an owner to invite you.")),
                None if !join_viewer => {
                    return Ok(Err("You are not a member of this workspace. Ask an owner to invite you."));
                }
                None => {
                    let name = verified.name.clone().unwrap_or_else(|| verified.email.split('@').next().unwrap_or("Member").to_owned());
                    // No password: this account signs in by SSO only.
                    db.execute("INSERT INTO owners(name,email,hash) VALUES(?1,?2,'!sso')", params![name, verified.email])?;
                    let user = db.last_insert_rowid();
                    db.execute(
                        "INSERT INTO members(workspace,user,role,added) VALUES(?1,?2,'viewer',?3)",
                        params![workspace, user, time],
                    )?;
                    record(db, workspace, time, &verified.email, "member.joined", &format!("{} as viewer by SSO", verified.email))?;
                    user
                }
            };
            let chosen = (user != workspace).then_some(workspace);
            // Pinned: this session reaches this workspace only.
            db.execute(
                "INSERT INTO sessions(digest,owner,expires,workspace,sso) VALUES(?1,?2,?3,?4,?5)",
                params![session, user, time + crate::api::SESSION_MS, chosen, workspace],
            )?;
            crate::members::record_signin(db, user, workspace, time, "SSO")?;
            Ok(Ok(()))
        })
        .await
        .map_err(|_| "Sign-in did not finish. Try again.")?;
    body?;
    let mut response = crate::api::sign_in_cookie(h, &key, json!({})).into_response();
    *response.status_mut() = StatusCode::SEE_OTHER;
    response.headers_mut().insert(header::LOCATION, header::HeaderValue::from_static("/"));
    response.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response.headers_mut().append(header::SET_COOKIE, header::HeaderValue::from_static(CLEAR_BROWSER));
    Ok(response)
}
