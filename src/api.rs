use crate::{
    db::{self, Database},
    model::{self, Item, Manifest, Run, Source, token},
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rand_core::OsRng;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Component, PathBuf};

pub type Outcome<T> = Result<T, Error>;
type Reply = Outcome<Json<Value>>;
#[derive(Debug)]
pub struct Error(StatusCode, std::borrow::Cow<'static, str>, Option<&'static str>);
impl Error {
    pub(crate) fn new(status: StatusCode, message: &'static str, code: Option<&'static str>) -> Self {
        Self(status, std::borrow::Cow::Borrowed(message), code)
    }
    pub fn bad_text(message: String) -> Self {
        Self(StatusCode::BAD_REQUEST, std::borrow::Cow::Owned(message), None)
    }
    /// The request check refused this request before any build started.
    pub fn refused(message: String) -> Self {
        Self(StatusCode::BAD_REQUEST, std::borrow::Cow::Owned(message), Some("request_refused"))
    }
    pub(crate) fn code(&self) -> Option<&'static str> {
        self.2
    }
    pub fn unassigned() -> Self {
        Self::new(StatusCode::FORBIDDEN,
            "This account does not have access to this assignment.",
            None,
        )
    }
    pub fn throttled() -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS,
            "Please wait a moment before trying again.",
            None,
        )
    }
    pub fn bad(message: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message, None)
    }
    pub fn limit(message: &'static str, code: &'static str) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, message, Some(code))
    }
    pub fn site_unavailable() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE,
            "Untl could not verify this address. Try again in a moment.",
            None,
        )
    }
    pub fn invalid_action() -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY,
            "The action failed or returned an invalid result. Check the input or repair the action.",
            None,
        )
    }
    pub fn conflict(message: &'static str) -> Self {
        Self::new(StatusCode::CONFLICT, message, None)
    }
    pub fn gone() -> Self {
        Self::new(StatusCode::GONE, "This link or run has closed.", None)
    }
    pub fn missing() -> Self {
        Self::new(StatusCode::NOT_FOUND, "Not found.", None)
    }
    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "Record not found.", None)
    }
    /// The HTTP status, for a reply that leaves this process as JSON.
    pub fn status_code(&self) -> u16 {
        self.0.as_u16()
    }
    pub fn message(&self) -> &str {
        &self.1
    }
    pub fn status(&self) -> StatusCode {
        self.0
    }
    pub(crate) fn forbidden(message: &'static str) -> Self {
        Self::new(StatusCode::FORBIDDEN, message, None)
    }
    pub(crate) fn forbidden_text(message: String) -> Self {
        Self(StatusCode::FORBIDDEN, std::borrow::Cow::Owned(message), None)
    }
    pub(crate) fn missing_text(message: String) -> Self {
        Self(StatusCode::NOT_FOUND, std::borrow::Cow::Owned(message), None)
    }
    pub(crate) fn is_missing(&self) -> bool {
        self.0 == StatusCode::NOT_FOUND
    }
    pub(crate) fn conflict_text(message: String) -> Self {
        Self(StatusCode::CONFLICT, std::borrow::Cow::Owned(message), None)
    }
    pub fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR,
            "Could not complete this request.",
            None,
        )
    }
    pub(crate) fn signed_out() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Sign in to continue.", None)
    }
    fn credentials() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Check your email and password.", None)
    }
}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::internal()
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::internal()
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let mut body = json!({"error": self.1});
        if let Some(code) = self.2 {
            body["code"] = json!(code);
        }
        (self.0, Json(body)).into_response()
    }
}

/// Set once per router by the operator. A request cannot supply its own scope.
#[derive(Clone)]
pub(crate) struct WorkspaceScope(pub Option<std::sync::Arc<str>>);

impl WorkspaceScope {
    pub fn is_demo(&self) -> bool {
        self.0.as_deref().is_some_and(|s| s.starts_with("demo:"))
    }
}

pub fn router(database: Database, dist: PathBuf) -> Router {
    let scope = std::env::var("UNTL_WORKSPACE_SCOPE").ok();
    router_in(database, dist, scope.as_deref())
}

pub(crate) fn router_in(database: Database, dist: PathBuf, scope: Option<&str>) -> Router {
    Router::new()
        .merge(crate::agent::routes())
        .merge(crate::agent_apps::routes())
        .merge(crate::writeback::routes())
        .merge(crate::standins::routes())
        .merge(crate::apps::routes())
        .merge(crate::rows::routes())
        .merge(crate::guest_data::routes())
        .merge(crate::embed_token::routes())
        .merge(crate::products::routes())
        .merge(crate::slack::routes())
        .route("/api/guide", post(crate::guide::plan))
        .merge(crate::summary::routes())
        .merge(crate::live::routes())
        .merge(crate::projects::routes())
        .merge(crate::github_push::routes())
        .merge(crate::builder::routes())
        .merge(crate::agui::routes())
        .merge(crate::assist::routes())
        .merge(crate::voice::routes())
        .merge(crate::recall::routes())
        .merge(crate::hands::routes())
        .merge(crate::templates::routes())
        .merge(crate::checks::routes())
        .merge(crate::limited::routes())
        .merge(crate::reminders::routes())
        .merge(crate::forward::routes())
        .merge(crate::records::routes())
        .merge(crate::tables::routes())
        .merge(crate::actions::routes())
        .merge(crate::map::routes())
        .merge(crate::market::routes())
        .merge(crate::inbound::routes())
        .merge(crate::store::routes())
        .merge(crate::identity::routes())
        .merge(crate::referral::routes())
        .merge(crate::site::routes())
        .merge(crate::members::routes())
        .merge(crate::oauth::routes())
        .merge(crate::sources::routes())
        .merge(crate::sso::routes())
        .merge(crate::brand::routes())
        .merge(crate::brand_import::routes())
        .merge(crate::manifest::routes())
        .merge(crate::import::routes())
        .merge(crate::crm::routes())
        .merge(crate::demo::routes())
        .merge(crate::usage::routes())
        .merge(crate::spec::routes())
        .route("/api/signup", post(signup))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/state", get(state))
        .route("/api/health", get(health))
        .route("/api/plan", get(planner_info).post(plan))
        .route("/api/sources", post(create_source))
        .route("/api/runs", post(create_run))
        .route("/api/runs/{id}/close", post(close))
        .route("/api/runs/{id}/extend", post(extend))
        .route("/api/runs/{id}/replace", post(replace))
        .route("/api/guest/{token}", get(guest).post(submit))
        .route("/vendor/{file}", get(crate::vendor::serve))
        .fallback(get(move |uri: Uri| spa(uri, dist)))
        .with_state(database.clone())
        .layer(axum::Extension(WorkspaceScope(scope.map(Into::into))))
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(database, guard))
}
fn header<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    headers.get(key)?.to_str().ok()
}
fn same_origin(h: &HeaderMap) -> bool {
    if h.contains_key(header::ORIGIN) {
        let Some(origin) = header(h, "origin") else {
            return false;
        };
        // WebKit (every iPhone browser) sends `Origin: null` on same-origin
        // calls under our no-referrer policy. Sec-Fetch-Site is set by the
        // browser and cannot be forged by a page.
        if origin == "null" && header(h, "sec-fetch-site") == Some("same-origin") {
            return true;
        }
        let Some(host) = header(h, "host") else {
            return false;
        };
        return origin == format!("https://{host}")
            || (!secure(h) && origin == format!("http://{host}"));
    }
    // Without an Origin header, Sec-Fetch-Site is the only signal. Some phone
    // browsers send a wrong value on same-origin calls, so an exact Origin
    // match above wins whenever it is present.
    if let Some(site) = header(h, "sec-fetch-site")
        && !matches!(site, "same-origin" | "none")
    {
        return false;
    }
    true
}
pub(crate) fn secure(h: &HeaderMap) -> bool {
    header(h, "x-forwarded-proto") == Some("https")
        || header(h, "origin").is_some_and(|s| s.starts_with("https://"))
        || header(h, "host").is_some_and(|s| {
            s.split(':')
                .next()
                .is_some_and(|host| host.ends_with(".ts.net"))
        })
}
async fn guard(State(db): State<Database>, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_owned();
    let api = path.starts_with("/api/");
    let denied = std::env::var("UNTL_TAILNET_LOGIN").is_ok_and(|login| {
        login.is_empty() || header(req.headers(), "tailscale-user-login") != Some(login.as_str())
    });
    let bridge = path == "/api/slack";
    // A host the owner connected to an app serves that app's page and
    // sign-in only. No other host has a site surface.
    let site = crate::site::mapped(&db, req.headers()).await;
    let site_page = site.is_some() && (path == "/" || path == "/index.html");
    // The workspace brand for a page an end user sees: a connected site's
    // page, a shared app link (also what an embed frames) or a guest link.
    let brand_page =
        site_page || (site.is_none() && (path.starts_with("/a/") || path.starts_with("/g/")));
    let brand = if brand_page {
        let (site_app, page) = (site.as_ref().map(|s| s.app().to_owned()), path.clone());
        db.transact(move |conn, _| crate::brand::for_page(conn, &page, site_app.as_deref()))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let made_with = brand_page && crate::brand::made_with();
    let mut response = if (site.is_some() && !crate::site::allowed_path(&path))
        || (site.is_none() && path.starts_with("/api/site/"))
    {
        Error::missing().into_response()
    } else if bridge && !crate::slack::authorized(req.headers()) {
        Error::new(StatusCode::FORBIDDEN,
            "Slack bridge authorization required.",
            None,
        )
        .into_response()
    } else if denied && !bridge {
        Error::new(StatusCode::FORBIDDEN,
            "Private preview. Use the owner's tailnet.",
            None,
        )
        .into_response()
    } else if api
        // GitHub sends the person back here by a top-level link; the route checks its own state.
        && !(path == "/api/connections/github/callback" && req.method() == axum::http::Method::GET)
        && !(path.starts_with("/api/oauth/") && path.ends_with("/callback") && req.method() == axum::http::Method::GET)
        // An MCP authorization server sends the person back by a top-level link; the route checks its one-time state.
        && !(path == "/api/sources/mcp/oauth/callback" && req.method() == axum::http::Method::GET)
        // The identity provider sends the person back by a top-level link; the route checks its one-time state.
        && !(path == "/api/sso/callback" && req.method() == axum::http::Method::GET)
        && !same_origin(req.headers())
    {
        Error::new(StatusCode::FORBIDDEN, "Use this site's own address.", None).into_response()
    } else if api
        && let Some(refused) =
            crate::members::check(&db, req.headers(), req.method(), &path).await
    {
        // One role check for every Studio route; members::permitted maps them.
        refused.into_response()
    } else if api
        && let Some(refused) =
            crate::demo::anonymous_gate(&db, req.headers(), req.method().as_str(), &path).await
    {
        // The anonymous sandbox builds drafts only: no publishing, no sources.
        refused.into_response()
    } else {
        next.run(req).await
    };
    if api
        && !response.status().is_success()
        && !response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|h| h == "application/json")
    {
        response = Error::new(
            response.status(),
            "Invalid request. Check the fields and try again.",
            None,
        )
        .into_response();
    }
    let html_page = response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v.as_bytes().starts_with(b"text/html"));
    if (site_page || ((brand.is_some() || made_with) && html_page)) && response.status().is_success() {
        let (parts, body) = response.into_parts();
        response = match axum::body::to_bytes(body, 4 * 1024 * 1024).await {
            Ok(bytes) => {
                let mut parts = parts;
                parts.headers.remove(header::CONTENT_LENGTH);
                let mut page = if site_page {
                    crate::site::mark_page(&bytes)
                } else {
                    bytes.to_vec()
                };
                if let Some(brand) = &brand {
                    page = crate::brand::inject(&page, brand);
                }
                if made_with {
                    page = crate::brand::inject_made_with(&page, true);
                }
                Response::from_parts(parts, axum::body::Body::from(page))
            }
            Err(_) => Error::internal().into_response(),
        };
    }
    let cache = if !api && response.status().is_success() && (path.starts_with("/assets/") || path.starts_with("/vendor/")) {
        "public, max-age=31536000, immutable"
    } else if !api && response.status().is_success() && path.starts_with("/fonts/") {
        "public, max-age=86400"
    } else {
        "no-store"
    };
    let mut frame = "frame-ancestors 'none'".to_string();
    let mut framed = false;
    if let Some(token) = path.strip_prefix("/a/") {
        let token = token.trim_end_matches('/').to_owned();
        if token.len() == 64
            && token.bytes().all(|b| b.is_ascii_hexdigit())
            && let Ok(origins) = crate::assist::frame_origins(&db, token).await
            && !origins.is_empty()
        {
            frame = format!("frame-ancestors {}", origins.join(" "));
            framed = true;
        }
    }
    let headers = response.headers_mut();
    if framed {
        headers.remove(header::X_FRAME_OPTIONS);
    }
    headers.insert(header::CACHE_CONTROL, cache.parse().unwrap());
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        format!("frame-src about:; object-src 'none'; base-uri 'none'; {frame}")
            .parse()
            .unwrap(),
    );
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    if !framed {
        headers.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
    }
    response
}

async fn spa(uri: Uri, dist: PathBuf) -> Outcome<Response> {
    let path = uri.path().trim_start_matches('/');
    if path == "api"
        || path.starts_with("api/")
        || path.contains('%')
        || path.contains('\\')
        || path.split('/').any(|part| part.starts_with('.'))
    {
        return Err(Error::missing());
    }
    let relative =
        if path.starts_with("assets/") || path.starts_with("fonts/") || path.contains('.') {
            path
        } else {
            "index.html"
        };
    if !std::path::Path::new(relative)
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(Error::missing());
    }
    let mime = match relative.rsplit_once('.').map(|(_, ext)| ext) {
        Some("html") if relative == "index.html" => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("webp") => "image/webp",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webmanifest") => "application/manifest+json",
        _ => return Err(Error::missing()),
    };
    let root = tokio::fs::canonicalize(dist)
        .await
        .map_err(|_| Error::missing())?;
    let file = tokio::fs::canonicalize(root.join(relative))
        .await
        .map_err(|_| Error::missing())?;
    if !file.starts_with(root) {
        return Err(Error::missing());
    }
    let bytes = tokio::fs::read(file).await.map_err(|_| Error::missing())?;
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

const SESSION_SECONDS: i64 = 7 * 24 * 3600;
/// Session lifetime in the milliseconds the sessions table stores.
pub(crate) const SESSION_MS: i64 = SESSION_SECONDS * 1000;
/// A sign-in response that sets the session cookie, for other sign-in routes (SSO).
pub(crate) fn sign_in_cookie(h: &HeaderMap, key: &str, body: Value) -> Response {
    cookie(h, key, body)
}
fn digest(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}
pub(crate) fn session_digest(h: &HeaderMap) -> Option<Vec<u8>> {
    session(h)
}
fn session(h: &HeaderMap) -> Option<Vec<u8>> {
    header(h, "cookie")?
        .split(';')
        .find_map(|s| s.trim().strip_prefix("untl_session="))
        .map(digest)
}
fn cookie(h: &HeaderMap, key: &str, body: Value) -> Response {
    let age = if key.is_empty() { 0 } else { SESSION_SECONDS };
    let secure = if secure(h) { "; Secure" } else { "" };
    let value =
        format!("untl_session={key}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}");
    ([(header::SET_COOKIE, value)], Json(body)).into_response()
}
/// The workspace this session acts on. For a member it is the shared
/// workspace; for everyone else it is their own account. The route policy in
/// `members::permitted` has already checked the role in `guard`.
pub(crate) fn owner(db: &Connection, h: &HeaderMap) -> Outcome<i64> {
    crate::members::access(db, h).map(|a| a.workspace)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signup {
    name: String,
    email: String,
    password: String,
    /// An open invite link token. On a server with closed sign-up it lets the
    /// invited email, and only that email, create its account.
    #[serde(default)]
    invite: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    email: String,
    password: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
/// Who may create a new account. UNTL_SIGNUP: "open" (default, hosted and
/// local) or "first" (only the first account; the self-host image sets this).
/// UNTL_SIGNUP_DOMAINS: comma list of email domains that may always sign up.
pub(crate) fn signup_allowed(owners: i64, email: &str) -> bool {
    signup_policy(
        owners,
        email,
        std::env::var("UNTL_SIGNUP").ok().as_deref(),
        std::env::var("UNTL_SIGNUP_DOMAINS").ok().as_deref(),
    )
}
fn signup_policy(owners: i64, email: &str, mode: Option<&str>, domains: Option<&str>) -> bool {
    let domain = email.rsplit_once('@').map(|(_, d)| d.trim().to_ascii_lowercase()).unwrap_or_default();
    let listed = domains.is_some_and(|list| {
        list.split(',')
            .map(|d| d.trim().trim_start_matches('@').to_ascii_lowercase())
            .any(|d| !d.is_empty() && d == domain)
    });
    if listed {
        return true;
    }
    match mode.map(str::trim) {
        Some("first") => owners == 0,
        Some("closed") => false,
        _ => true,
    }
}
#[cfg(test)]
#[test]
fn signup_policy_closes_after_the_owner_unless_the_domain_is_listed() {
    // Hosted and local runs leave UNTL_SIGNUP unset: sign-up stays open.
    assert!(signup_policy(5, "a@x.com", None, None));
    // The self-host image: only the first account, then listed domains only.
    assert!(signup_policy(0, "owner@corp.com", Some("first"), None));
    assert!(!signup_policy(1, "stranger@gmail.com", Some("first"), None));
    assert!(signup_policy(1, "dev@corp.com", Some("first"), Some(" @Corp.com, other.org")));
    assert!(!signup_policy(1, "dev@corp.com.evil.io", Some("first"), Some("corp.com")));
    assert!(!signup_policy(0, "a@x.com", Some("closed"), None));
}
async fn signup(
    State(db): State<Database>,
    h: HeaderMap,
    Json(s): Json<Signup>,
) -> Outcome<Response> {
    model::label(&s.name)?;
    authenticate(db, h, Some(s.name.trim().into()), s.email, s.password, s.invite).await
}
async fn login(
    State(db): State<Database>,
    h: HeaderMap,
    Json(s): Json<Login>,
) -> Outcome<Response> {
    authenticate(db, h, None, s.email, s.password, None).await
}
async fn authenticate(
    db: Database,
    h: HeaderMap,
    name: Option<String>,
    email: String,
    password: String,
    invite: Option<String>,
) -> Outcome<Response> {
    let email = email.trim().to_lowercase();
    if email.len() > 254
        || email.chars().any(|c| c.is_control() || c.is_whitespace())
        || !email.split_once('@').is_some_and(|(user, domain)| {
            !user.is_empty() && !domain.is_empty() && !domain.contains('@')
        })
    {
        return Err(Error::bad("Enter a valid email address."));
    }
    if password.len() > 1024 || (name.is_some() && password.chars().count() < 8) {
        return Err(Error::bad(
            "Use at least eight characters and at most 1,024 bytes.",
        ));
    }
    let existing = if name.is_none() {
        let lookup = email.clone();
        Some(
            db.transact(move |db, _| {
                db.query_row("SELECT id,hash FROM owners WHERE email=?1", [lookup], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .optional()?
                .ok_or_else(Error::credentials)
            })
            .await?,
        )
    } else {
        None
    };
    // Bound memory use without holding SQLite while Argon2 works.
    static HASHES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = HASHES.acquire().await.map_err(|_| Error::internal())?;
    let (id, hash) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let argon = Argon2::default();
        if let Some((id, hash)) = existing {
            // SSO-only and hosted guest accounts store no password hash.
            let parsed = PasswordHash::new(&hash).map_err(|_| Error::credentials())?;
            argon
                .verify_password(password.as_bytes(), &parsed)
                .map_err(|_| Error::credentials())?;
            Ok::<_, Error>((Some(id), hash))
        } else {
            let hash = argon
                .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
                .map_err(|_| Error::internal())?
                .to_string();
            Ok((None, hash))
        }
    })
    .await
    .map_err(|_| Error::internal())??;
    let key = token();
    let session_id = digest(&key);
    let previous = session(&h);
    // A new demo guest opens on the sample company; real accounts never do.
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let sample = name.is_some() && crate::demo::wanted(host, &email);
    let previous_owner: Option<i64> = if let Some(prev) = previous.as_ref() {
        db.transact({
            let prev = prev.clone();
            move |db, _| {
                Ok(db
                    .query_row("SELECT owner FROM sessions WHERE digest=?1", [prev], |r| r.get(0))
                    .optional()?)
            }
        })
        .await
        .ok()
        .flatten()
    } else {
        None
    };
    let body = db
        .transact(move |db, time| {
            let owner = if let Some(id) = id {
                id
            } else {
                let owners: i64 = db.query_row("SELECT COUNT(*) FROM owners", [], |r| r.get(0))?;
                if !signup_allowed(owners, &email) && !crate::members::invited(db, invite.as_deref(), &email, time)? {
                    return Err(Error::new(
                        StatusCode::FORBIDDEN,
                        "Sign-up is closed on this server. Ask the server owner to set UNTL_SIGNUP_DOMAINS or UNTL_SIGNUP=open.",
                        Some("SIGNUP_CLOSED"),
                    ));
                }
                let inserted = db.execute(
                    "INSERT INTO owners(name,email,hash) VALUES(?1,?2,?3)
                 ON CONFLICT(email) DO NOTHING",
                    params![name, email, hash],
                )?;
                if inserted == 0 {
                    return Err(Error::conflict("This email is already registered."));
                }
                let owner = db.last_insert_rowid();
                crate::store::start_workspace(db, owner, time)?;
                // The anonymous sandbox is marked by the operator (or the local
                // /api/try route) before this request; its sample stays empty.
                if crate::demo::anonymous_env() {
                    crate::demo::mark_anonymous(db, owner, time)?;
                }
                if sample && !crate::demo::anonymous_env() {
                    crate::demo::seed(db, owner, time)?;
                }
                // A visitor who signs up in the same browser keeps the draft
                // they built in the anonymous sandbox. A different browser
                // has no such session, so nothing moves.
                if let Some(from) = previous_owner
                    && from != owner
                    && crate::demo::is_anonymous(db, from)?
                {
                    crate::projects::adopt(db, from, owner)?;
                }
                owner
            };
            db.execute("DELETE FROM sessions WHERE digest=?1", [previous])?;
            // A member signs in to the workspace they joined last; everyone
            // else to their own, as before.
            let joined: Option<i64> = db
                .query_row(
                    "SELECT workspace FROM members WHERE user=?1 ORDER BY added DESC LIMIT 1",
                    [owner],
                    |r| r.get(0),
                )
                .optional()?;
            db.execute(
                "INSERT INTO sessions(digest,owner,expires,workspace) VALUES(?1,?2,?3,?4)",
                params![session_id, owner, time + SESSION_SECONDS * 1000, joined],
            )?;
            crate::members::record_signin(db, owner, joined.unwrap_or(owner), time, "Password")?;
            db::state(db, joined.unwrap_or(owner))
                .and_then(|out| crate::members::personal(db, owner, joined.unwrap_or(owner), out))
        })
        .await?;
    Ok(cookie(&h, &key, body))
}
async fn logout(
    State(db): State<Database>,
    h: HeaderMap,
    Json(_): Json<Empty>,
) -> Outcome<Response> {
    let previous = session(&h);
    db.transact(move |db, _| {
        db.execute("DELETE FROM sessions WHERE digest=?1", [previous])?;
        Ok(())
    })
    .await?;
    Ok(cookie(&h, "", json!({})))
}
async fn state(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |db, _| {
        let a = crate::members::access(db, &h)?;
        let mut state =
            crate::members::personal(db, a.user, a.workspace, db::state(db, a.workspace)?)?;
        if crate::demo::is_anonymous(db, a.workspace)? {
            state["sandbox"] = json!(true);
        }
        Ok(Json(state))
    })
        .await
}
// Plain health check for local supervisors and the recovery script. It needs
// no session and returns no workspace data.
async fn health() -> Json<Value> {
    Json(json!({"ok": true, "nexus": crate::chain::status()}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    name: String,
    items: Vec<Item>,
}
async fn create_source(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<Import>,
) -> Reply {
    db.transact(move |db, time| {
        let id = owner(db, &h)?;
        let source = Source::new(input.name, input.items, time)?;
        db::insert_source(db, id, &source, false)?;
        Ok(Json(json!(source)))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    manifest: Manifest,
}
async fn create_run(State(db): State<Database>, h: HeaderMap, Json(input): Json<Create>) -> Reply {
    db.transact(move |db, time| {
        let id = owner(db, &h)?;
        let (source, derived) = db::source(db, id, &input.manifest.source_id)?;
        let run = Run::new(input.manifest, source, derived, time)?;
        db::save(db, id, &run)?;
        db::sync_grants(db, id, &run)?;
        Ok(Json(run.owner()))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Extend {
    deadline: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replace {
    name: String,
    replacement: String,
}
enum Action {
    Close,
    Extend(Extend),
    Replace(Replace),
}
async fn modify(db: Database, h: HeaderMap, id: String, action: Action) -> Reply {
    db.transact(move |db, time| {
        let owner = owner(db, &h)?;
        let mut run = db::run(db, owner, &id)?;
        match action {
            Action::Close => {
                if let Some(s) = run.finish(time, "manual")? {
                    db::insert_source(db, owner, &s, true)?;
                }
            }
            Action::Extend(input) => run.extend(input.deadline, time)?,
            Action::Replace(input) => {
                run.replace(&input.name, &input.replacement)?;
                db::sync_grants(db, owner, &run)?;
            }
        }
        db::save(db, owner, &run)?;
        Ok(Json(run.owner()))
    })
    .await
}
async fn close(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Empty>,
) -> Reply {
    modify(db, h, id, Action::Close).await
}
async fn extend(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Extend>,
) -> Reply {
    modify(db, h, id, Action::Extend(input)).await
}
async fn replace(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Replace>,
) -> Reply {
    modify(db, h, id, Action::Replace(input)).await
}

pub(crate) fn own_server() -> bool {
    !(std::env::args().nth(1).as_deref() == Some("--invoke") || crate::cloud::origin().is_some())
}

// The awards guest view keeps its original shape; the other guest views tell
// the page whether this server runs the own-server features.
pub(crate) fn mark_own_server(view: &mut Value) {
    if own_server() && view["kind"] != "awards" {
        view["ownServer"] = json!(true);
    }
}

async fn guest(State(db): State<Database>, Path(token): Path<String>) -> Reply {
    db.transact(move |db, time| {
        let (owner, run, i) = db::granted(db, &token)?;
        let mut view = run.guest(i);
        crate::reminders::attach(db, owner, &run, i, time, &mut view)?;
        mark_own_server(&mut view);
        Ok(Json(view))
    })
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Submission {
    item_id: String,
    scores: Vec<u8>,
}
async fn submit(
    State(db): State<Database>,
    Path(token): Path<String>,
    Json(input): Json<Submission>,
) -> Reply {
    db.transact(move |db, time| {
        let (owner, mut run, i) = db::granted(db, &token)?;
        run.submit(i, &input.item_id, input.scores)?;
        if run.complete()
            && let Some(s) = run.finish(time, "completed")?
        {
            db::insert_source(db, owner, &s, true)?;
        }
        db::save(db, owner, &run)?;
        let mut view = run.guest(i);
        crate::reminders::attach(db, owner, &run, i, time, &mut view)?;
        mark_own_server(&mut view);
        if run.closed_at.is_some() && own_server() {
            view["recordOffer"] = json!(crate::records::issue_offer(db, owner, &run.id, i, time)?);
            view["referralToken"] =
                json!(crate::referral::issue(db, owner, &run.id, i, time)?);
        }
        Ok(Json(view))
    })
    .await
}

async fn planner_info(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |conn, _| owner(conn, &h)).await?;
    Ok(Json(json!({"enabled":crate::engine::enabled()})))
}
async fn plan(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<crate::engine::PlanRequest>,
) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let result = crate::engine::generate(input).await?;
    crate::receipts::record_json(&db, user, result.0.get("receipt")).await?;
    Ok(result)
}
