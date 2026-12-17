//! GitHub for app tools: list open pull requests and issues, read one pull
//! request with its diff, post a review or a comment. Only api.github.com is
//! reached, with no redirects, time and size limits. Tokens live in memory.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

const API: &str = "https://api.github.com";
const TIMEOUT_SECS: u64 = 15;
const MAX_REPLY_BYTES: usize = 6_000_000;
pub const MAX_DIFF_BYTES: usize = 120_000;
pub const MAX_PULLS: usize = 30;
const ISSUE_BODY_MAX: usize = 1200;

#[derive(Debug)]
pub enum GhError {
    /// GitHub answered no; nothing was changed there. Plain words for the person.
    Refused(String),
    /// GitHub could not be reached or answered strangely. A write may or may not have happened.
    Unreachable,
}

impl GhError {
    pub fn message(&self) -> String {
        match self {
            GhError::Refused(m) => m.clone(),
            GhError::Unreachable => "GitHub did not answer. Try again in a moment.".into(),
        }
    }
}

/// How a call authenticates.
#[derive(Clone)]
pub enum Access {
    /// A token: an installation token, or UNTL_GITHUB_TOKEN in local development.
    Token(String),
    /// Public repositories only, with the app's client id and secret when set up.
    Public,
}

#[cfg(test)]
static TEST_API: Mutex<Option<String>> = Mutex::new(None);
#[cfg(test)]
pub(crate) fn set_test_api(url: Option<&str>) {
    *TEST_API.lock().unwrap() = url.map(str::to_string);
}

fn api() -> String {
    #[cfg(test)]
    if let Some(url) = TEST_API.lock().unwrap().clone() {
        return url;
    }
    API.to_string()
}

/// A repository name: owner/name with GitHub's characters only.
pub fn valid_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    let ok = |s: &str, max: usize| {
        !s.is_empty()
            && s.len() <= max
            && !s.starts_with('.')
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    ok(owner, 39) && ok(name, 100) && name != ".."
}

fn client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("untl-apps")
        .build()
        .ok()
}

/// The GitHub App settings: from UNTL_GITHUB_APP (JSON, hosted) or the file in UNTL_GITHUB_APP_FILE (local).
#[derive(Clone)]
pub struct AppConfig {
    pub id: String,
    pub slug: String,
    pub client_id: String,
    pub client_secret: String,
    pub webhook_secret: String,
    pub pem: String,
}

#[cfg(test)]
static TEST_APP: Mutex<Option<String>> = Mutex::new(None);
#[cfg(test)]
static TEST_TOKEN: Mutex<Option<String>> = Mutex::new(None);
#[cfg(test)]
pub(crate) fn set_test_app(json: Option<&str>, token: Option<&str>) {
    *TEST_APP.lock().unwrap() = json.map(str::to_string);
    *TEST_TOKEN.lock().unwrap() = token.map(str::to_string);
}

pub fn app_config() -> Option<AppConfig> {
    #[cfg(test)]
    let test_app = TEST_APP.lock().unwrap().clone();
    #[cfg(not(test))]
    let test_app: Option<String> = None;
    let text = test_app
        .or_else(|| std::env::var("UNTL_GITHUB_APP").ok())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            let path = std::env::var("UNTL_GITHUB_APP_FILE").ok()?;
            std::fs::read_to_string(path.trim()).ok()
        })?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let s = |k: &str| {
        v.get(k)
            .map(|x| match x {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default()
    };
    let config = AppConfig {
        id: s("id"),
        slug: s("slug"),
        client_id: s("client_id"),
        client_secret: s("client_secret"),
        webhook_secret: s("webhook_secret"),
        pem: s("pem"),
    };
    (!config.id.is_empty() && !config.slug.is_empty() && !config.pem.is_empty()).then_some(config)
}

/// The local development token. Hosted never sets it.
pub fn dev_token() -> Option<String> {
    #[cfg(test)]
    return TEST_TOKEN.lock().unwrap().clone();
    #[cfg(not(test))]
    std::env::var("UNTL_GITHUB_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn read_body(response: reqwest::Response) -> Result<Vec<u8>, GhError> {
    let mut response = response;
    let mut out = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| GhError::Unreachable)? {
        out.extend_from_slice(&chunk);
        if out.len() > MAX_REPLY_BYTES {
            return Err(GhError::Refused("GitHub sent more than this tool reads.".into()));
        }
    }
    Ok(out)
}

fn refusal(status: u16, body: &[u8]) -> GhError {
    let message = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| {
            let base = v["message"].as_str()?.to_string();
            let detail = v["errors"]
                .as_array()
                .and_then(|e| e.first())
                .and_then(|e| e.as_str().map(str::to_string).or_else(|| e["message"].as_str().map(str::to_string)));
            Some(match detail {
                Some(d) => format!("{base}: {d}"),
                None => base,
            })
        })
        .unwrap_or_default();
    let plain: String = message.chars().filter(|c| !c.is_control()).take(200).collect();
    match status {
        401 => GhError::Refused("GitHub did not accept the connection. Connect GitHub again.".into()),
        403 if plain.to_ascii_lowercase().contains("rate limit") => {
            GhError::Refused("GitHub's rate limit was reached. Try again in a few minutes.".into())
        }
        403 | 404 => GhError::Refused(format!(
            "GitHub refused: {}. Check that Untl can see this repository.",
            if plain.is_empty() { "not allowed" } else { &plain }
        )),
        _ if (400..500).contains(&status) => GhError::Refused(format!(
            "GitHub refused: {}.",
            if plain.is_empty() { "the request" } else { &plain }
        )),
        _ => GhError::Unreachable,
    }
}

async fn call(access: &Access, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value, GhError> {
    let client = client().ok_or(GhError::Unreachable)?;
    let mut request = client
        .request(method, format!("{}{path}", api()))
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28");
    match access {
        Access::Token(token) => request = request.bearer_auth(token),
        Access::Public => {
            if let Some(app) = app_config()
                && !app.client_id.is_empty()
            {
                request = request.basic_auth(app.client_id, Some(app.client_secret));
            }
        }
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let response = request.send().await.map_err(|_| GhError::Unreachable)?;
    let status = response.status().as_u16();
    let bytes = read_body(response).await?;
    if !(200..300).contains(&status) {
        return Err(refusal(status, &bytes));
    }
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| GhError::Unreachable)
}

pub async fn get(access: &Access, path: &str) -> Result<Value, GhError> {
    call(access, reqwest::Method::GET, path, None).await
}

async fn post(access: &Access, path: &str, body: &Value) -> Result<Value, GhError> {
    call(access, reqwest::Method::POST, path, Some(body)).await
}

/// True when the repository is public. Public mode reads nothing else.
pub async fn is_public(repo: &str) -> Result<bool, GhError> {
    match get(&Access::Public, &format!("/repos/{repo}")).await {
        Ok(v) => Ok(v["private"] == json!(false)),
        Err(GhError::Refused(_)) => Ok(false),
        Err(e) => Err(e),
    }
}

fn text(v: &Value, max: usize) -> Value {
    json!(v.as_str().unwrap_or("").chars().filter(|c| *c == '\n' || !c.is_control()).take(max).collect::<String>())
}

fn labels(v: &Value) -> Value {
    json!(
        v.as_array()
            .map(|a| a.iter().filter_map(|l| l["name"].as_str()).take(10).map(|s| s.chars().take(50).collect::<String>()).collect::<Vec<_>>())
            .unwrap_or_default()
    )
}

/// Open pull requests as record fields. `known` maps number to (updated_at, fields)
/// so a pull request that did not change costs no second call.
pub async fn pulls(access: &Access, repo: &str, known: &HashMap<i64, (String, Value)>) -> Result<Vec<Value>, GhError> {
    let list = get(access, &format!("/repos/{repo}/pulls?state=open&per_page={MAX_PULLS}&sort=updated&direction=desc")).await?;
    let mut out = Vec::new();
    for pr in list.as_array().cloned().unwrap_or_default().iter().take(MAX_PULLS) {
        let Some(number) = pr["number"].as_i64() else { continue };
        let updated = pr["updated_at"].as_str().unwrap_or("").to_string();
        let head = pr["head"]["sha"].as_str().unwrap_or("").to_string();
        if let Some((was, fields)) = known.get(&number)
            && *was == updated
            && fields["head_sha"].as_str() == Some(head.as_str())
            && fields.get("additions").is_some()
        {
            out.push(fields.clone());
            continue;
        }
        // The list has no sizes; one call per changed pull request adds them.
        let detail = get(access, &format!("/repos/{repo}/pulls/{number}")).await.unwrap_or(Value::Null);
        out.push(json!({
            "number": number,
            "title": text(&pr["title"], 200),
            "author": text(&pr["user"]["login"], 60),
            "url": text(&pr["html_url"], 300),
            "branch": text(&pr["head"]["ref"], 120),
            "draft": pr["draft"].as_bool().unwrap_or(false),
            "updated_at": updated,
            "head_sha": head,
            "additions": detail["additions"].as_i64().unwrap_or(0),
            "deletions": detail["deletions"].as_i64().unwrap_or(0),
            "changed_files": detail["changed_files"].as_i64().unwrap_or(0),
            "labels": labels(&pr["labels"]),
        }));
    }
    Ok(out)
}

pub async fn issues(access: &Access, repo: &str) -> Result<Vec<Value>, GhError> {
    let list = get(access, &format!("/repos/{repo}/issues?state=open&per_page={MAX_PULLS}&sort=updated&direction=desc")).await?;
    Ok(list
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter(|i| i.get("pull_request").is_none())
        .filter_map(|i| {
            Some(json!({
                "number": i["number"].as_i64()?,
                "title": text(&i["title"], 200),
                "author": text(&i["user"]["login"], 60),
                "url": text(&i["html_url"], 300),
                "body": text(&i["body"], ISSUE_BODY_MAX),
                "labels": labels(&i["labels"]),
                "updated_at": text(&i["updated_at"], 40),
            }))
        })
        .collect())
}

fn skipped(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        name,
        "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml" | "cargo.lock" | "poetry.lock" | "composer.lock" | "gemfile.lock" | "go.sum"
    ) || name.ends_with(".lock")
        || name.ends_with(".min.js")
        || name.ends_with(".map")
        || lower.contains("/dist/")
        || lower.starts_with("dist/")
        || lower.contains("generated")
        || lower.contains("node_modules/")
}

/// One pull request for the model: title, description, files with patches
/// (lock and generated files skipped, cut at 120 KB and said so) and checks.
pub struct PullContext {
    pub text: String,
    pub head_sha: String,
}

pub async fn pull(access: &Access, repo: &str, number: i64) -> Result<PullContext, GhError> {
    let pr = get(access, &format!("/repos/{repo}/pulls/{number}")).await?;
    let head_sha = pr["head"]["sha"].as_str().unwrap_or("").to_string();
    let files = get(access, &format!("/repos/{repo}/pulls/{number}/files?per_page=100")).await?;
    let checks = if head_sha.is_empty() {
        Value::Null
    } else {
        get(access, &format!("/repos/{repo}/commits/{head_sha}/check-runs?per_page=30")).await.unwrap_or(Value::Null)
    };
    let mut out = String::new();
    out.push_str(&format!(
        "Pull request #{number}: {}\nAuthor: {}\nBranch: {} into {}\nState: {}{}\n\nDescription:\n{}\n\n",
        pr["title"].as_str().unwrap_or(""),
        pr["user"]["login"].as_str().unwrap_or(""),
        pr["head"]["ref"].as_str().unwrap_or(""),
        pr["base"]["ref"].as_str().unwrap_or(""),
        pr["state"].as_str().unwrap_or(""),
        if pr["draft"] == json!(true) { " (draft)" } else { "" },
        pr["body"].as_str().unwrap_or("(none)").chars().take(4000).collect::<String>(),
    ));
    let mut used = out.len();
    let mut cut = false;
    let mut skipped_files = Vec::new();
    for f in files.as_array().cloned().unwrap_or_default() {
        let path = f["filename"].as_str().unwrap_or("");
        if skipped(path) {
            skipped_files.push(path.to_string());
            continue;
        }
        let part = format!(
            "--- {path} ({}, +{} -{})\n{}\n\n",
            f["status"].as_str().unwrap_or(""),
            f["additions"].as_i64().unwrap_or(0),
            f["deletions"].as_i64().unwrap_or(0),
            f["patch"].as_str().unwrap_or("(no text diff)")
        );
        if used + part.len() > MAX_DIFF_BYTES {
            cut = true;
            break;
        }
        used += part.len();
        out.push_str(&part);
    }
    if !skipped_files.is_empty() {
        out.push_str(&format!("Skipped lock or generated files: {}\n", skipped_files.join(", ")));
    }
    if cut {
        out.push_str("The diff was cut at 120 KB. Say that the review covers only the part shown.\n");
    }
    if let Some(runs) = checks["check_runs"].as_array() {
        let lines: Vec<String> = runs
            .iter()
            .map(|r| {
                format!(
                    "{}: {}",
                    r["name"].as_str().unwrap_or(""),
                    r["conclusion"].as_str().or(r["status"].as_str()).unwrap_or("")
                )
            })
            .collect();
        if !lines.is_empty() {
            out.push_str(&format!("Checks: {}\n", lines.join("; ")));
        }
    }
    Ok(PullContext { text: out, head_sha })
}

/// The head commit of an open pull request now.
pub async fn head_of(access: &Access, repo: &str, number: i64) -> Result<(String, bool), GhError> {
    let pr = get(access, &format!("/repos/{repo}/pulls/{number}")).await?;
    Ok((pr["head"]["sha"].as_str().unwrap_or("").to_string(), pr["state"] == json!("open")))
}

/// Post a review pinned to `commit_id`. Returns its link.
pub async fn review(access: &Access, repo: &str, number: i64, event: &str, body: &str, commit_id: &str) -> Result<String, GhError> {
    let reply = post(
        access,
        &format!("/repos/{repo}/pulls/{number}/reviews"),
        &json!({"commit_id": commit_id, "body": body, "event": event}),
    )
    .await?;
    Ok(reply["html_url"].as_str().unwrap_or("").to_string())
}

pub async fn comment(access: &Access, repo: &str, number: i64, body: &str) -> Result<String, GhError> {
    let reply = post(access, &format!("/repos/{repo}/issues/{number}/comments"), &json!({"body": body})).await?;
    Ok(reply["html_url"].as_str().unwrap_or("").to_string())
}

// ---- GitHub App: JWT, installation tokens, user check ----

fn b64_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf = 0u32;
    let mut bits = 0;
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub fn b64url(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn app_jwt(app: &AppConfig) -> Option<String> {
    use aws_lc_rs::{rand::SystemRandom, signature};
    let body: String = app.pem.lines().filter(|l| !l.starts_with("-----")).collect();
    let der = b64_decode(&body)?;
    let key = signature::RsaKeyPair::from_der(&der)
        .or_else(|_| signature::RsaKeyPair::from_pkcs8(&der))
        .ok()?;
    let now = crate::model::now() / 1000;
    let header = b64url(br#"{"alg":"RS256","typ":"JWT"}"#);
    let claims = b64url(json!({"iat": now - 60, "exp": now + 540, "iss": app.id}).to_string().as_bytes());
    let message = format!("{header}.{claims}");
    let mut sig = vec![0u8; key.public_modulus_len()];
    key.sign(&signature::RSA_PKCS1_SHA256, &SystemRandom::new(), message.as_bytes(), &mut sig).ok()?;
    Some(format!("{message}.{}", b64url(&sig)))
}

static TOKENS: Mutex<Option<HashMap<i64, (String, i64)>>> = Mutex::new(None);

/// A short-lived installation token, kept in memory only.
pub async fn installation_token(installation: i64) -> Result<String, GhError> {
    let now = crate::model::now();
    if let Some((token, until)) = TOKENS.lock().unwrap().as_ref().and_then(|m| m.get(&installation).cloned())
        && until > now + 120_000
    {
        return Ok(token);
    }
    let app = app_config().ok_or_else(|| GhError::Refused("The GitHub app is not set up on this server.".into()))?;
    let jwt = app_jwt(&app).ok_or_else(|| GhError::Refused("The GitHub app key could not be read.".into()))?;
    let reply = post(&Access::Token(jwt), &format!("/app/installations/{installation}/access_tokens"), &json!({})).await?;
    let token = reply["token"].as_str().ok_or(GhError::Unreachable)?.to_string();
    TOKENS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(installation, (token.clone(), now + 50 * 60_000));
    Ok(token)
}

/// Exchange the callback code for a user token. The token is used at once and dropped.
pub async fn user_token(code: &str) -> Result<String, GhError> {
    let app = app_config().ok_or_else(|| GhError::Refused("The GitHub app is not set up on this server.".into()))?;
    let client = client().ok_or(GhError::Unreachable)?;
    let response = client
        .post("https://github.com/login/oauth/access_token")
        .header("accept", "application/json")
        .json(&json!({"client_id": app.client_id, "client_secret": app.client_secret, "code": code}))
        .send()
        .await
        .map_err(|_| GhError::Unreachable)?;
    let bytes = read_body(response).await?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| GhError::Unreachable)?;
    v["access_token"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| GhError::Refused("GitHub did not confirm who you are. Try connecting again.".into()))
}

/// The installations of this app the user can see, and the user's login.
pub async fn user_installations(user_token: &str) -> Result<(String, Vec<(i64, String)>), GhError> {
    let access = Access::Token(user_token.to_string());
    let user = get(&access, "/user").await?;
    let list = get(&access, "/user/installations?per_page=100").await?;
    let ids = list["installations"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|i| Some((i["id"].as_i64()?, i["account"]["login"].as_str().unwrap_or("").to_string())))
        .collect();
    Ok((user["login"].as_str().unwrap_or("").to_string(), ids))
}

/// The app's installation on one account, found with the app's own key.
pub async fn installation_for_account(account: &str) -> Result<i64, GhError> {
    let app = app_config().ok_or_else(|| GhError::Refused("The GitHub app is not set up on this server.".into()))?;
    let jwt = app_jwt(&app).ok_or_else(|| GhError::Refused("The GitHub app key could not be read.".into()))?;
    let v = get(&Access::Token(jwt), &format!("/users/{account}/installation")).await?;
    v["id"].as_i64().ok_or(GhError::Unreachable)
}

/// Repositories an installation can reach, owner/name.
pub async fn installation_repos(installation: i64) -> Result<Vec<(String, bool)>, GhError> {
    let token = installation_token(installation).await?;
    let list = get(&Access::Token(token), "/installation/repositories?per_page=100").await?;
    Ok(list["repositories"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|r| Some((r["full_name"].as_str()?.to_string(), r["private"].as_bool().unwrap_or(true))))
        .collect())
}

/// Webhook signature check: X-Hub-Signature-256 is sha256=<hex HMAC of the body>.
pub fn signature_ok(secret: &str, body: &[u8], header: &str) -> bool {
    use aws_lc_rs::hmac;
    let Some(hex) = header.strip_prefix("sha256=") else {
        return false;
    };
    if secret.is_empty() || hex.len() != 64 {
        return false;
    }
    let Some(given) = (0..32)
        .map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok())
        .collect::<Option<Vec<u8>>>()
    else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    hmac::verify(&key, body, &given).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_names_and_signatures() {
        assert!(valid_repo("wicolian/untl-playground"));
        assert!(!valid_repo("wicolian/../x"));
        assert!(!valid_repo("evil.com/x/y"));
        assert!(!valid_repo("a"));
        use aws_lc_rs::hmac;
        let key = hmac::Key::new(hmac::HMAC_SHA256, b"secret");
        let tag = hmac::sign(&key, b"{\"a\":1}");
        let hex: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        assert!(signature_ok("secret", b"{\"a\":1}", &format!("sha256={hex}")));
        assert!(!signature_ok("secret", b"{\"a\":2}", &format!("sha256={hex}")));
        assert!(!signature_ok("other", b"{\"a\":1}", &format!("sha256={hex}")));
        assert!(!signature_ok("secret", b"{\"a\":1}", "sha256=00"));
        assert_eq!(b64url(b"hi?"), "aGk_");
        assert_eq!(b64_decode("aGk/").unwrap(), b"hi?");
    }
}
