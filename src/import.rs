//! Import an app built elsewhere (a Claude artifact or single HTML page, a
//! Lovable or v0 zip, or a public GitHub repo) and bind it to the workspace's
//! map objects through the app manifest (`untl.json`, see manifest.rs).
//!
//! Import only carries a static front end: HTML, CSS, JS and small images,
//! inlined into one page for Untl's sandboxed runtime. No server code is
//! imported. Direct calls to outside hosts are listed as warnings, and simple
//! browser storage calls are mapped to Untl's shared state.
use crate::{
    api::{Error, Outcome, owner},
    appfile,
    apps::{self, Launch},
    db::Database,
    manifest::{self, Binding, Manifest},
};
use axum::{Json, Router, body::Bytes, extract::State, http::HeaderMap, routing::post};
use base64::Engine as _;
use flate2::read::GzDecoder;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
    time::Duration,
};

pub const MAX_ZIP_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_ARCHIVE_FILES: usize = 2_000;
pub const MAX_ARCHIVE_TOTAL: usize = 20 * 1024 * 1024;
pub const MAX_ARCHIVE_FILE: usize = 5 * 1024 * 1024;
pub const MAX_GITHUB_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_ASSET_BYTES: usize = 2 * 1024 * 1024;
const GITHUB_TIMEOUT_SECS: u64 = 20;
const TARBALL_HOST: &str = "codeload.github.com";
const DEFAULT_DAYS: i64 = 30;
const DAY_MS: i64 = 86_400_000;

pub fn routes() -> Router<Database> {
    Router::new().route("/api/import", post(import))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportRequest {
    #[serde(default)]
    html: Option<String>,
    #[serde(default)]
    github: Option<String>,
    #[serde(default)]
    manifest: Option<Value>,
    #[serde(default)]
    confirm: bool,
}

async fn import(
    State(db): State<Database>,
    h: HeaderMap,
    body: Bytes,
) -> Outcome<Json<Value>> {
    let content_type = h
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.starts_with("application/zip") {
        let files = read_zip(&body)?;
        return propose_files(&db, &h, files).await;
    }
    if content_type.starts_with("text/html") {
        let raw = String::from_utf8(body.to_vec())
            .map_err(|_| Error::bad("The HTML file is not UTF-8 text."))?;
        return propose_html(&db, &h, raw).await;
    }
    let req: ImportRequest = serde_json::from_slice(&body)
        .map_err(|_| Error::bad("Send JSON with html, github or manifest."))?;
    if req.html.is_some() && req.github.is_some() {
        return Err(Error::bad("Send one source: html, github or manifest."));
    }
    if let Some(value) = req.manifest {
        if req.html.is_some() || req.github.is_some() {
            return Err(Error::bad("Send either manifest, html or github."));
        }
        if req.confirm {
            return create_from_manifest(&db, &h, value).await;
        }
        return review_manifest(&db, &h, value).await;
    }
    if req.confirm {
        return Err(Error::bad("Send a manifest with confirm."));
    }
    if let Some(raw) = req.html {
        return propose_html(&db, &h, raw).await;
    }
    if let Some(url) = req.github {
        let url = tarball_url(&url)?;
        let bytes = fetch_tarball(&url).await?;
        let files = read_tarball(&bytes)?;
        return propose_files(&db, &h, files).await;
    }
    Err(Error::bad("Send html, github or manifest."))
}

fn workspace(conn: &Connection, h: &HeaderMap) -> Outcome<(i64, Vec<Value>)> {
    let user = owner(conn, h)?;
    Ok((user, crate::store::objects(conn, user)?))
}

async fn propose_html(db: &Database, h: &HeaderMap, raw: String) -> Outcome<Json<Value>> {
    let headers = h.clone();
    let (objects, now) = db
        .transact(move |conn, now| {
            let (_, objects) = workspace(conn, &headers)?;
            Ok((objects, now))
        })
        .await?;
    let mut warnings = Vec::new();
    let mut rewrites = Vec::new();
    let html = single_html(&raw, &mut warnings, &mut rewrites)?;
    Ok(Json(proposal(&html, &objects, now, &warnings, &rewrites)))
}

async fn propose_files(
    db: &Database,
    h: &HeaderMap,
    files: BTreeMap<String, Vec<u8>>,
) -> Outcome<Json<Value>> {
    let headers = h.clone();
    let (objects, now) = db
        .transact(move |conn, now| {
            let (_, objects) = workspace(conn, &headers)?;
            Ok((objects, now))
        })
        .await?;
    let mut warnings = Vec::new();
    let mut rewrites = Vec::new();
    let html = bundle_files(&files, &mut warnings, &mut rewrites)?;
    Ok(Json(proposal(&html, &objects, now, &warnings, &rewrites)))
}

fn proposal(
    html: &str,
    objects: &[Value],
    now: i64,
    warnings: &[Value],
    rewrites: &[String],
) -> Value {
    let (data, reasons) = propose_bindings(html, objects);
    let manifest = Manifest {
        name: title_of(html),
        html: Some(html.to_owned()),
        files: None,
        data,
        actions: Vec::new(),
        sign_in: json!({"mode": "open"}),
        row_rule: json!({"mode": "all"}),
        until: crate::demo::expiry_ms().unwrap_or(now + DEFAULT_DAYS * DAY_MS),
    };
    let bindings: Vec<Value> = manifest
        .data
        .iter()
        .map(|b| {
            json!({
                "object": b.object, "fields": b.fields, "access": b.access,
                "reason": reasons.get(&b.object).cloned().unwrap_or_default(),
            })
        })
        .collect();
    json!({
        "manifest": manifest::value(&manifest),
        "bindings": bindings,
        "warnings": warnings,
        "rewrites": rewrites,
    })
}

/// Validate a manifest sent for review and return it canonical, with warnings.
async fn review_manifest(db: &Database, h: &HeaderMap, value: Value) -> Outcome<Json<Value>> {
    let mut manifest = manifest::parse(&value)?;
    if let Some(end) = crate::demo::expiry_ms() {
        manifest.until = manifest.until.min(end);
    }
    let headers = h.clone();
    db.transact(move |conn, _| workspace(conn, &headers)).await?;
    let mut warnings = Vec::new();
    let mut rewrites = Vec::new();
    let html = manifest_html(&manifest, &mut warnings, &mut rewrites)?;
    let mut out = manifest::value(&manifest);
    out["html"] = json!(html);
    if out.get("files").is_some()
        && let Some(map) = out.as_object_mut()
    {
        map.remove("files");
        map.remove("entry");
    }
    Ok(Json(json!({
        "manifest": out,
        "bindings": manifest.data.iter().map(|b| json!({
            "object": b.object, "fields": b.fields, "access": b.access,
        })).collect::<Vec<_>>(),
        "warnings": warnings,
        "rewrites": rewrites,
    })))
}

fn manifest_html(
    manifest: &Manifest,
    warnings: &mut Vec<Value>,
    rewrites: &mut Vec<String>,
) -> Outcome<String> {
    match (&manifest.html, &manifest.files) {
        (Some(html), _) => single_html(html, warnings, rewrites),
        (_, Some((entry, files))) => {
            let bytes: BTreeMap<String, Vec<u8>> = files
                .iter()
                .map(|(k, v)| (k.clone(), v.as_bytes().to_vec()))
                .collect();
            bundle_from(&bytes, Some(entry.as_str()), warnings, rewrites)
        }
        _ => Err(Error::bad("A manifest needs exactly one of html or files.")),
    }
}

async fn create_from_manifest(db: &Database, h: &HeaderMap, value: Value) -> Outcome<Json<Value>> {
    let mut manifest = manifest::parse(&value)?;
    if let Some(end) = crate::demo::expiry_ms() {
        manifest.until = manifest.until.min(end);
    }
    let headers = h.clone();
    let (user, objects, now) = db
        .transact(move |conn, now| {
            let (user, objects) = workspace(conn, &headers)?;
            Ok((user, objects, now))
        })
        .await?;
    if manifest.until <= now {
        return Err(Error::bad("Set an end time in the future."));
    }
    if manifest.until > now + 365 * DAY_MS {
        return Err(Error::bad("Set an end time within the next year."));
    }
    if manifest.row_rule["mode"] == "match"
        && let Some(field) = manifest.row_rule["field"].as_str()
        && !manifest
            .data
            .iter()
            .any(|b| b.fields.iter().any(|f| f == field))
    {
        return Err(Error::bad_text(format!(
            "rowRule.field \"{field}\" must be one of the bound object's fields."
        )));
    }
    let mut warnings = Vec::new();
    let mut rewrites = Vec::new();
    let html = manifest_html(&manifest, &mut warnings, &mut rewrites)?;
    if html.len() > crate::generator::MAX_PAGE_BYTES {
        return Err(Error::bad_text(format!(
            "The imported page is {} KB. Untl launches pages up to {} KB.",
            html.len().div_ceil(1000),
            crate::generator::MAX_PAGE_BYTES / 1000
        )));
    }
    for action in &manifest.actions {
        if action.code.is_none() {
            warn(
                &mut warnings,
                "action-without-code",
                &action.name,
                format!(
                    "Action \"{}\" has no Untl action code, so it is recorded in the manifest but cannot run yet.",
                    action.label
                ),
            );
        }
    }
    let tables = build_tables(&manifest, &objects)?;
    let functions = build_functions(&manifest)?;
    let parts = appfile::Parts {
        title: manifest.name.clone(),
        html: html.clone(),
        steps: json!([]),
        ai_limit: crate::steps::DEFAULT_AI_LIMIT,
        tables,
        functions,
        ..Default::default()
    };
    let canonical = appfile::write(&parts);
    if canonical.len() > appfile::MAX_FILE_BYTES {
        return Err(Error::bad_text(format!(
            "The app file is {} KB. Keep it under {} KB.",
            canonical.len() / 1024,
            appfile::MAX_FILE_BYTES / 1000
        )));
    }
    let launch = Launch {
        checks: None,
        retention_days: None,
        access_plan: None,
        embed_origin: None,
        custom_domain: false,
        product_versions: None,
        title: manifest.name.clone(),
        html,
        selection: Vec::new(),
        deadline: manifest.until,
        server: String::new(),
        draft_id: None,
        steps: None,
        ai_limit: None,
        file: Some(canonical),
        assistant: None,
        embed: None,
        project: None,
        require_sign_in: true,
        share_with: None,
    };
    // The review's rule goes in with the launch: stored here and sent with a
    // hosted deploy, so it holds from the first call on either runtime.
    let rule = row_rule_of(&manifest.row_rule);
    let mut app = apps::publish_with(db, user, launch, rule).await?;
    let app_id = app["id"]
        .as_str()
        .ok_or_else(Error::internal)?
        .to_owned();
    let saved = manifest.clone();
    let id = app_id.clone();
    db.transact(move |conn, now| manifest::save(conn, user, &id, &saved, now))
        .await?;
    app["manifest"] = manifest::value(&manifest);
    app["warnings"] = json!(warnings);
    app["rewrites"] = json!(rewrites);
    Ok(Json(app))
}

/// An imported app's review chose who may sign in. Its own domain may narrow
/// that, never widen it: a domain plan keeps the domain or lists emails at it,
/// an email plan lists only chosen emails. An app with no import is unchanged.
pub fn sign_in_within(conn: &Connection, owner: i64, app: &str, plan: &Value) -> Outcome<()> {
    let Some(saved) = manifest::stored(conn, owner, app)? else {
        return Ok(());
    };
    let chosen = match saved.get("roles") {
        Some(roles) => manifest::parse_sign_in(&roles["signIn"])?,
        None => return Ok(()),
    };
    let lower = |v: &Value| v.as_str().map(str::to_ascii_lowercase);
    let emails = |v: &Value| -> Vec<String> {
        v["emails"].as_array().into_iter().flatten().filter_map(lower).collect()
    };
    let within = match (chosen["mode"].as_str(), plan["mode"].as_str()) {
        (Some("open"), _) => true,
        (Some("domain"), Some("domain")) => lower(&plan["domain"]) == lower(&chosen["domain"]),
        (Some("domain"), Some("emails")) => {
            let at = format!("@{}", lower(&chosen["domain"]).unwrap_or_default());
            emails(plan).iter().all(|e| e.ends_with(&at))
        }
        (Some("emails"), Some("emails")) => {
            let allowed = emails(&chosen);
            emails(plan).iter().all(|e| allowed.contains(e))
        }
        _ => false,
    };
    if within {
        return Ok(());
    }
    let who = match chosen["mode"].as_str() {
        Some("domain") => format!("people at {}", chosen["domain"].as_str().unwrap_or_default()),
        _ => "the emails chosen at import".to_owned(),
    };
    Err(Error::bad_text(format!(
        "This app was imported for {who} only. Choose the same people or fewer."
    )))
}

/// The review's row rule as the app's own rule. `match` ties each row to the
/// signed-in person's email. `assigned` needs a cloud access plan, which import
/// does not make on a local server, so the manifest keeps it only.
fn row_rule_of(value: &Value) -> Option<crate::rows::Rule> {
    use crate::rows::{By, Contacts, Rule};
    match value["mode"].as_str()? {
        "all" => Some(Rule::Everyone),
        "match" => Some(Rule::Match {
            field: value["field"].as_str()?.to_owned(),
            by: By::Email,
            contacts: Contacts::default(),
            assign: std::collections::BTreeMap::new(),
        }),
        _ => None,
    }
}

fn build_tables(manifest: &Manifest, objects: &[Value]) -> Outcome<Value> {
    if manifest.data.is_empty() {
        return Ok(Value::Null);
    }
    let mut types: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for object in objects {
        let Some(name) = object["name"].as_str() else {
            continue;
        };
        let mut fields = BTreeMap::new();
        for field in object["fields"].as_array().into_iter().flatten() {
            if let (Some(field_name), Some(kind)) =
                (field["name"].as_str(), field["type"].as_str())
            {
                fields.insert(field_name.to_owned(), kind.to_owned());
            }
        }
        types.insert(name.to_owned(), fields);
    }
    let mut tables = Map::new();
    for binding in &manifest.data {
        let mut columns = Map::new();
        for field in &binding.fields {
            let kind = types
                .get(&binding.object)
                .and_then(|fields| fields.get(field))
                .cloned()
                .unwrap_or_else(|| "text".into());
            let kind = if matches!(kind.as_str(), "text" | "number" | "yesno" | "date") {
                kind
            } else {
                "text".into()
            };
            columns.insert(field.clone(), json!({"type": kind}));
        }
        tables.insert(
            binding.object.clone(),
            json!({
                "object": binding.object,
                "access": binding.access,
                "columns": columns,
            }),
        );
    }
    crate::tables::parse_tables(Some(&Value::Object(tables)))
}

fn build_functions(manifest: &Manifest) -> Outcome<Value> {
    let mut map = Map::new();
    for action in &manifest.actions {
        if let Some(code) = &action.code {
            let mut spec = Map::new();
            spec.insert("code".into(), json!(code));
            if action.owner_only {
                spec.insert("ownerOnly".into(), json!(true));
            }
            map.insert(action.name.clone(), Value::Object(spec));
        }
    }
    if map.is_empty() {
        return Ok(Value::Null);
    }
    crate::tables::parse_functions(Some(&Value::Object(map)))
}

// ---------------------------------------------------------------- proposal

fn tokens(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut word = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            word.push(ch.to_ascii_lowercase());
        } else if !word.is_empty() {
            out.insert(std::mem::take(&mut word));
        }
    }
    if !word.is_empty() {
        out.insert(word);
    }
    out
}

fn hit(words: &BTreeSet<String>, name: &str) -> bool {
    if words.contains(name) {
        return true;
    }
    if let Some(stem) = name.strip_suffix('s') {
        return words.contains(stem);
    }
    words.contains(&format!("{name}s"))
}

/// Explicit table names the page already calls through the Untl bridge.
fn table_refs(html: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for marker in ["tables.read(", "tables.call(", "db.list(", "db.get("] {
        let mut at = 0;
        while let Some(pos) = html[at..].find(marker) {
            let start = at + pos + marker.len();
            let rest = html[start..].trim_start();
            if let Some(quote @ ('\'' | '"' | '`')) = rest.chars().next() {
                let inner = &rest[1..];
                if let Some(end) = inner.find(quote) {
                    let name = &inner[..end];
                    if manifest::valid_name(name) {
                        out.insert(name.to_owned());
                    }
                }
            }
            at = start;
        }
    }
    out
}

fn propose_bindings(html: &str, objects: &[Value]) -> (Vec<Binding>, BTreeMap<String, String>) {
    let words = tokens(html);
    let refs = table_refs(html);
    let mut bindings = Vec::new();
    let mut reasons = BTreeMap::new();
    for object in objects {
        let Some(name) = object["name"].as_str() else {
            continue;
        };
        if !manifest::valid_name(name) {
            continue;
        }
        let all_fields: Vec<String> = object["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|f| f["name"].as_str().map(str::to_owned))
            .filter(|f| manifest::valid_name(f) && f != "id")
            .collect();
        if all_fields.is_empty() {
            continue;
        }
        let explicit = refs.contains(name);
        let named = explicit || hit(&words, name);
        let matched: Vec<String> = all_fields
            .iter()
            .filter(|f| hit(&words, f))
            .cloned()
            .collect();
        let (fields, reason) = if named && matched.is_empty() {
            (all_fields, format!("matched the object name \"{name}\""))
        } else if named {
            let list = matched.join(", ");
            (matched, format!("matched the object name and fields: {list}"))
        } else if matched.len() >= 2 {
            let list = matched.join(", ");
            (matched, format!("matched fields: {list}"))
        } else {
            continue;
        };
        let mut fields = fields;
        fields.sort();
        fields.dedup();
        if fields.is_empty() || fields.len() > manifest::MAX_FIELDS {
            continue;
        }
        reasons.insert(name.to_owned(), reason);
        bindings.push(Binding {
            object: name.to_owned(),
            fields,
            access: "read".into(),
        });
    }
    bindings.sort_by(|a, b| a.object.cmp(&b.object));
    (bindings, reasons)
}

fn title_of(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let title = lower.find("<title").and_then(|start| {
        let gt = lower[start..].find('>')? + start;
        let end = lower[gt + 1..].find("</title>")? + gt + 1;
        Some(&html[gt + 1..end])
    });
    let raw = title.unwrap_or("Imported app");
    let text: String = raw
        .chars()
        .map(|c| if c == '<' || c == '>' { ' ' } else { c })
        .collect();
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean: String = clean.chars().take(manifest::MAX_NAME).collect();
    if clean.is_empty() {
        "Imported app".into()
    } else {
        clean
    }
}

// ---------------------------------------------------------------- warnings

fn warn(warnings: &mut Vec<Value>, kind: &str, detail: &str, message: String) {
    if warnings.iter().any(|w| w["message"].as_str() == Some(message.as_str())) {
        return;
    }
    warnings.push(json!({"kind": kind, "detail": detail, "message": message}));
}

fn external_host(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .or_else(|| trimmed.strip_prefix("wss://"))
        .or_else(|| trimmed.strip_prefix("ws://"))
        .or_else(|| trimmed.strip_prefix("//"))?;
    let host = rest
        .split(['/', ':', '?', '#'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    (!host.is_empty()).then_some(host)
}

fn scan_warnings(js: &str, warnings: &mut Vec<Value>) {
    let mut at = 0;
    while let Some(pos) = js[at..].find("fetch(") {
        let start = at + pos + "fetch(".len();
        let rest = js[start..].trim_start();
        if let Some(quote @ ('\'' | '"' | '`')) = rest.chars().next() {
            let inner = &rest[1..];
            if let Some(end) = inner.find(quote)
                && let Some(host) = external_host(&inner[..end])
            {
                warn(
                    warnings,
                    "external-fetch",
                    &host,
                    format!(
                        "Direct fetch to {host}. Untl blocks requests to outside hosts. Use an Untl action instead."
                    ),
                );
            }
        }
        at = start;
    }
    for marker in ["new WebSocket(", "new EventSource("] {
        let mut at = 0;
        while let Some(pos) = js[at..].find(marker) {
            let start = at + pos + marker.len();
            let rest = js[start..].trim_start();
            if let Some(quote @ ('\'' | '"' | '`')) = rest.chars().next() {
                let inner = &rest[1..];
                if let Some(end) = inner.find(quote)
                    && let Some(host) = external_host(&inner[..end])
                {
                    warn(
                        warnings,
                        "external-connection",
                        &host,
                        format!(
                            "Direct connection to {host}. Untl blocks requests to outside hosts. Use an Untl action instead."
                        ),
                    );
                }
            }
            at = start;
        }
    }
    if js.contains("supabase.from(") || js.contains("@supabase/supabase-js") {
        warn(
            warnings,
            "external-storage",
            "supabase",
            "Direct Supabase calls will not work in Untl. Use the app's map objects and Untl actions instead.".into(),
        );
    }
    if js.contains("indexedDB") {
        warn(
            warnings,
            "browser-storage",
            "indexedDB",
            "Browser IndexedDB is not available in Untl. Use Untl shared state or map objects instead.".into(),
        );
    }
}

// ---------------------------------------------------------------- storage map

fn parse_key(js: &str, pos: usize) -> Option<(String, usize)> {
    let rest = js[pos..].trim_start();
    let offset = js.len() - rest.len() - pos;
    let quote = rest.chars().next()?;
    if !matches!(quote, '\'' | '"' | '`') {
        return None;
    }
    let inner = &rest[1..];
    let end = inner.find(quote)?;
    let key = &inner[..end];
    if key.contains('\\') || key.contains("${") || key.is_empty() || key.len() > 80 {
        return None;
    }
    if !key
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
    {
        return None;
    }
    Some((key.to_owned(), pos + offset + 1 + end + 1))
}

/// Read one expression up to the call's closing parenthesis, refusing a
/// top-level comma so only the simple `setItem(key, value)` shape is mapped.
fn parse_value(js: &str, pos: usize) -> Option<(String, usize)> {
    let bytes = js.as_bytes();
    let mut i = pos;
    let mut depth = 0i32;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                quote = None;
            }
        } else {
            match b {
                b'\'' | b'"' | b'`' => quote = Some(b),
                b'(' | b'[' | b'{' => depth += 1,
                b')' if depth == 0 => {
                    let expr = js[pos..i].trim();
                    if expr.is_empty() || expr.len() > 300 {
                        return None;
                    }
                    return Some((expr.to_owned(), i + 1));
                }
                b')' | b']' | b'}' => depth -= 1,
                b',' if depth == 0 => return None,
                _ => {}
            }
        }
        i += 1;
    }
    None
}

fn map_storage_call(
    js: &str,
    pos: usize,
    method: &str,
) -> Option<(usize, String, String)> {
    let rest = js[pos..].trim_start();
    if !rest.starts_with('(') {
        return None;
    }
    let open = js.len() - rest.len();
    let (key, after_key) = parse_key(js, open + 1)?;
    let key_json = serde_json::to_string(&key).ok()?;
    match method {
        "getItem" => {
            let rest = js[after_key..].trim_start();
            if !rest.starts_with(')') {
                return None;
            }
            let end = js.len() - rest.len() + 1;
            let replacement = format!(
                "((function(){{var s=window.untl&&window.untl.state;var v=s?s[{key_json}]:undefined;return v===undefined||v===null?null:String(v)}})())"
            );
            Some((end, replacement, format!("getItem({key})")))
        }
        "setItem" => {
            let rest = js[after_key..].trim_start();
            if !rest.starts_with(',') {
                return None;
            }
            let comma = js.len() - rest.len();
            let (value, end) = parse_value(js, comma + 1)?;
            let replacement = format!(
                "(window.untl&&window.untl.save?window.untl.save(Object.assign({{}},window.untl.state||{{}},{{{key_json}:String({value})}})):null)"
            );
            Some((end, replacement, format!("setItem({key})")))
        }
        "removeItem" => {
            let rest = js[after_key..].trim_start();
            if !rest.starts_with(')') {
                return None;
            }
            let end = js.len() - rest.len() + 1;
            let replacement = format!(
                "(window.untl&&window.untl.save?window.untl.save(Object.assign({{}},window.untl.state||{{}},{{{key_json}:null}})):null)"
            );
            Some((end, replacement, format!("removeItem({key})")))
        }
        _ => None,
    }
}

fn rewrite_script(js: &str, rewrites: &mut Vec<String>, warnings: &mut Vec<Value>) -> String {
    scan_warnings(js, warnings);
    let mut out = String::with_capacity(js.len());
    let mut at = 0usize;
    let mut unmapped = false;
    while at < js.len() {
        let next = ["localStorage.", "sessionStorage."]
            .iter()
            .filter_map(|needle| js[at..].find(needle).map(|p| (at + p, *needle)))
            .min_by_key(|(p, _)| *p);
        let Some((pos, needle)) = next else {
            out.push_str(&js[at..]);
            break;
        };
        out.push_str(&js[at..pos]);
        let after = pos + needle.len();
        let rest = &js[after..];
        let method = ["getItem", "setItem", "removeItem"]
            .into_iter()
            .find(|m| rest.starts_with(m));
        if let Some(method) = method
            && let Some((end, replacement, note)) =
                map_storage_call(js, after + method.len(), method)
        {
            if !rewrites.contains(&note) {
                rewrites.push(note);
            }
            out.push_str(&replacement);
            at = end;
            continue;
        }
        unmapped = true;
        out.push_str(needle);
        at = after;
    }
    if unmapped {
        warn(
            warnings,
            "browser-storage",
            "storage",
            "Some browser storage calls could not be mapped to Untl shared state. Use window.untl.state and window.untl.save.".into(),
        );
    }
    out
}

// ---------------------------------------------------------------- HTML bundling

fn finish_html(raw: &str) -> Outcome<String> {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("id=\"untl-server\"") || lower.contains("id='untl-server'") {
        return Err(Error::bad(
            "Imported apps are a static front end with Untl actions only. Remove the server action block.",
        ));
    }
    let stripped = appfile::strip_blocks(raw);
    let trimmed = stripped.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("<!doctype html") || lower.starts_with("<html"))
        || !lower.ends_with("</html>")
    {
        return Err(Error::bad(
            "Import a complete HTML page that starts with <!doctype html> and ends with </html>.",
        ));
    }
    Ok(trimmed.to_owned())
}

fn single_html(
    raw: &str,
    warnings: &mut Vec<Value>,
    rewrites: &mut Vec<String>,
) -> Outcome<String> {
    let html = finish_html(raw)?;
    let empty = BTreeMap::new();
    inline_html(&html, &empty, "", warnings, rewrites)
}

fn mime_of(path: &str) -> Option<&'static str> {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase())?;
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    })
}

fn resolve_asset(
    base_dir: &str,
    url: &str,
    assets: &BTreeMap<String, Vec<u8>>,
) -> Option<(String, Vec<u8>)> {
    let clean = url.split(['?', '#']).next().unwrap_or(url).trim();
    if clean.is_empty() || clean.starts_with("data:") || clean.starts_with("blob:") {
        return None;
    }
    if external_host(clean).is_some() || clean.starts_with("//") {
        return None;
    }
    let joined = if clean.starts_with('/') {
        clean.trim_start_matches('/').to_owned()
    } else if base_dir.is_empty() {
        clean.to_owned()
    } else {
        format!("{base_dir}/{clean}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for segment in joined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    let path = parts.join("/");
    assets.get(&path).map(|bytes| (path.clone(), bytes.clone()))
}

fn data_uri(path: &str, bytes: &[u8]) -> Option<String> {
    let mime = mime_of(path)?;
    Some(format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn inline_css(
    css: &str,
    dir: &str,
    assets: &BTreeMap<String, Vec<u8>>,
    budget: &mut usize,
    warnings: &mut Vec<Value>,
) -> String {
    let lower = css.to_ascii_lowercase();
    let mut out = String::with_capacity(css.len());
    let mut at = 0usize;
    while let Some(pos) = lower[at..].find("url(") {
        let start = at + pos + 4;
        out.push_str(&css[at..start]);
        let Some(close_rel) = css[start..].find(')') else {
            out.push_str(&css[start..]);
            return out;
        };
        let close = start + close_rel;
        let raw = css[start..close].trim();
        let url = raw.trim_matches(['\'', '"']).trim();
        let end = close + 1;
        if external_host(url).is_some() {
            warn(
                warnings,
                "external-asset",
                url,
                format!("The page loads {url} from outside. Untl blocks outside requests."),
            );
            out.push_str(&css[start..end]);
            at = end;
            continue;
        }
        if let Some((path, bytes)) = resolve_asset(dir, url, assets)
            && let Some(uri) = data_uri(&path, &bytes)
            && bytes.len() <= *budget
        {
            *budget -= bytes.len();
            out.push_str(&format!("url(\"{uri}\")"));
            at = end;
            continue;
        }
        out.push_str(&css[start..end]);
        at = end;
    }
    out.push_str(&css[at..]);
    out
}

fn attr_span(tag: &str, name: &str) -> Option<(usize, usize, String)> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0usize;
    while let Some(pos) = lower[i..].find(name) {
        let at = i + pos;
        let before_ok = at == 0
            || bytes[at - 1].is_ascii_whitespace()
            || bytes[at - 1] == b'<'
            || bytes[at - 1] == b'*';
        let after = at + name.len();
        let after_ok = after >= bytes.len()
            || bytes[after] == b'='
            || bytes[after].is_ascii_whitespace()
            || bytes[after] == b'>'
            || bytes[after] == b'/';
        if before_ok && after_ok {
            let mut j = after;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() || bytes[j] != b'=' {
                i = after;
                continue;
            }
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() {
                return None;
            }
            let quote = bytes[j];
            if quote == b'"' || quote == b'\'' {
                let start = j + 1;
                let end = start + lower[start..].find(quote as char)?;
                return Some((start, end, tag[start..end].to_owned()));
            }
            let start = j;
            let end = lower[start..]
                .find(|c: char| c.is_ascii_whitespace() || c == '>')
                .map(|x| start + x)
                .unwrap_or(tag.len());
            return Some((start, end, tag[start..end].to_owned()));
        }
        i = after;
    }
    None
}

fn attr(tag: &str, name: &str) -> Option<String> {
    attr_span(tag, name).map(|(_, _, value)| value)
}

fn escape_inline_js(js: &str) -> String {
    let lower = js.to_ascii_lowercase();
    let mut out = String::with_capacity(js.len());
    let mut at = 0usize;
    while let Some(pos) = lower[at..].find("</script") {
        let cut = at + pos;
        out.push_str(&js[at..cut]);
        out.push_str("<\\/script");
        at = cut + "</script".len();
    }
    out.push_str(&js[at..]);
    out
}

fn inline_html(
    html: &str,
    assets: &BTreeMap<String, Vec<u8>>,
    base_dir: &str,
    warnings: &mut Vec<Value>,
    rewrites: &mut Vec<String>,
) -> Outcome<String> {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut budget = MAX_ASSET_BYTES;
    let mut i = 0usize;
    while i < html.len() {
        let Some(rel) = html[i..].find('<') else {
            out.push_str(&html[i..]);
            break;
        };
        let pos = i + rel;
        out.push_str(&html[i..pos]);
        let tag_start = &lower[pos..];
        if tag_start.starts_with("<script") {
            let Some(gt_rel) = lower[pos..].find('>') else {
                out.push_str(&html[pos..]);
                break;
            };
            let gt = pos + gt_rel;
            let tag = &html[pos..=gt];
            let Some(close_rel) = lower[gt + 1..].find("</script>") else {
                out.push_str(&html[pos..]);
                break;
            };
            let content_start = gt + 1;
            let content_end = content_start + close_rel;
            let end = content_end + "</script>".len();
            let kind = attr(tag, "type").unwrap_or_default().to_ascii_lowercase();
            let is_js = kind.is_empty()
                || kind == "module"
                || kind == "text/javascript"
                || kind == "application/javascript";
            if !is_js {
                out.push_str(&html[pos..end]);
                i = end;
                continue;
            }
            let src = attr(tag, "src");
            let type_attr = if kind == "module" {
                " type=\"module\""
            } else {
                ""
            };
            if let Some(src) = src {
                if external_host(&src).is_some() || src.starts_with("//") {
                    warn(
                        warnings,
                        "external-asset",
                        &src,
                        format!("The page loads a script from {src}. Untl blocks outside requests."),
                    );
                    out.push_str(&html[pos..end]);
                } else if let Some((_, bytes)) = resolve_asset(base_dir, &src, assets) {
                    let js = String::from_utf8_lossy(&bytes);
                    let rewritten = rewrite_script(&js, rewrites, warnings);
                    out.push_str(&format!(
                        "<script{type_attr}>{}</script>",
                        escape_inline_js(&rewritten)
                    ));
                } else {
                    return Err(Error::bad_text(format!(
                        "The page loads {src}, but the upload does not include it."
                    )));
                }
            } else {
                let rewritten = rewrite_script(&html[content_start..content_end], rewrites, warnings);
                out.push_str(tag);
                out.push_str(&rewritten);
                out.push_str("</script>");
            }
            i = end;
            continue;
        }
        if tag_start.starts_with("<link") {
            let Some(gt_rel) = lower[pos..].find('>') else {
                out.push_str(&html[pos..]);
                break;
            };
            let gt = pos + gt_rel;
            let tag = &html[pos..=gt];
            let rel_attr = attr(tag, "rel").unwrap_or_default().to_ascii_lowercase();
            let href = attr(tag, "href").unwrap_or_default();
            if rel_attr.split_whitespace().any(|r| r == "stylesheet") && !href.is_empty() {
                if external_host(&href).is_some() || href.starts_with("//") {
                    warn(
                        warnings,
                        "external-asset",
                        &href,
                        format!("The page loads a stylesheet from {href}. Untl blocks outside requests."),
                    );
                    out.push_str(tag);
                } else if let Some((path, bytes)) = resolve_asset(base_dir, &href, assets) {
                    let css = String::from_utf8_lossy(&bytes);
                    let dir = path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
                    let inlined = inline_css(&css, dir, assets, &mut budget, warnings);
                    out.push_str(&format!("<style>{inlined}</style>"));
                } else {
                    return Err(Error::bad_text(format!(
                        "The page loads {href}, but the upload does not include it."
                    )));
                }
            } else if !href.is_empty() {
                if external_host(&href).is_some() || href.starts_with("//") {
                    warn(
                        warnings,
                        "external-asset",
                        &href,
                        format!("The page loads {href} from outside. Untl blocks outside requests."),
                    );
                }
                // Local preloads and icons are dropped: the page is one file.
            } else {
                out.push_str(tag);
            }
            i = gt + 1;
            continue;
        }
        if tag_start.starts_with("<style") {
            let Some(gt_rel) = lower[pos..].find('>') else {
                out.push_str(&html[pos..]);
                break;
            };
            let gt = pos + gt_rel;
            let Some(close_rel) = lower[gt + 1..].find("</style>") else {
                out.push_str(&html[pos..]);
                break;
            };
            let content_start = gt + 1;
            let content_end = content_start + close_rel;
            let inlined = inline_css(
                &html[content_start..content_end],
                base_dir,
                assets,
                &mut budget,
                warnings,
            );
            out.push_str(&html[pos..content_start]);
            out.push_str(&inlined);
            out.push_str("</style>");
            i = content_end + "</style>".len();
            continue;
        }
        if tag_start.starts_with("<img") {
            let Some(gt_rel) = lower[pos..].find('>') else {
                out.push_str(&html[pos..]);
                break;
            };
            let gt = pos + gt_rel;
            let tag = &html[pos..=gt];
            if let Some((start, end, src)) = attr_span(tag, "src") {
                if external_host(&src).is_some() || src.starts_with("//") {
                    warn(
                        warnings,
                        "external-asset",
                        &src,
                        format!("The page loads an image from {src}. Untl blocks outside requests."),
                    );
                    out.push_str(tag);
                } else if let Some((path, bytes)) = resolve_asset(base_dir, &src, assets) {
                    if let Some(uri) = data_uri(&path, &bytes)
                        && bytes.len() <= budget
                    {
                        budget -= bytes.len();
                        out.push_str(&tag[..start]);
                        out.push_str(&uri);
                        out.push_str(&tag[end..]);
                    } else {
                        out.push_str(tag);
                    }
                } else {
                    out.push_str(tag);
                }
            } else {
                out.push_str(tag);
            }
            i = gt + 1;
            continue;
        }
        out.push('<');
        i = pos + 1;
    }
    Ok(out)
}

fn strip_common_root(files: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    let first: Option<String> = files
        .keys()
        .next()
        .and_then(|k| k.split_once('/').map(|(first, _)| first.to_owned()));
    let Some(first) = first else {
        return files;
    };
    let all_under = files
        .keys()
        .all(|k| k.starts_with(&format!("{first}/")) && k.len() > first.len() + 1);
    if !all_under {
        return files;
    }
    files
        .into_iter()
        .map(|(k, v)| (k[first.len() + 1..].to_owned(), v))
        .collect()
}

fn find_entry(files: &BTreeMap<String, Vec<u8>>) -> Option<String> {
    for candidate in ["dist/index.html", "build/index.html", "index.html"] {
        if files.contains_key(candidate) {
            return Some(candidate.to_owned());
        }
    }
    files
        .keys()
        .filter(|k| k.ends_with("/index.html"))
        .min_by_key(|k| (k.matches('/').count(), !k.contains("/dist/")))
        .cloned()
}

fn bundle_files(
    files: &BTreeMap<String, Vec<u8>>,
    warnings: &mut Vec<Value>,
    rewrites: &mut Vec<String>,
) -> Outcome<String> {
    bundle_from(files, None, warnings, rewrites)
}

fn bundle_from(
    files: &BTreeMap<String, Vec<u8>>,
    explicit_entry: Option<&str>,
    warnings: &mut Vec<Value>,
    rewrites: &mut Vec<String>,
) -> Outcome<String> {
    if files.len() > MAX_ARCHIVE_FILES {
        return Err(Error::bad_text(format!(
            "The archive has {} files. Untl imports at most {MAX_ARCHIVE_FILES}.",
            files.len()
        )));
    }
    let mut root = files.clone();
    if explicit_entry.is_none() {
        root = strip_common_root(root);
    }
    let entry = match explicit_entry {
        Some(entry) => entry.to_owned(),
        None => find_entry(&root).ok_or_else(|| {
            Error::bad("The archive has no index.html. Include the built dist folder or a static site.")
        })?,
    };
    let (root_dir, entry_rel) = if explicit_entry.is_some() {
        (String::new(), entry.clone())
    } else {
        let root_dir = entry.rsplit_once('/').map(|(d, _)| d.to_owned()).unwrap_or_default();
        let entry_rel = entry
            .rsplit_once('/')
            .map(|(_, f)| f.to_owned())
            .unwrap_or_else(|| entry.clone());
        (root_dir, entry_rel)
    };
    let mut assets: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (path, bytes) in &root {
        if root_dir.is_empty() {
            assets.insert(path.clone(), bytes.clone());
        } else if let Some(rest) = path.strip_prefix(&format!("{root_dir}/")) {
            assets.insert(rest.to_owned(), bytes.clone());
        }
    }
    let raw = assets
        .get(&entry_rel)
        .ok_or_else(|| Error::bad_text(format!("The archive does not include {entry}.")))?;
    let raw = String::from_utf8(raw.clone())
        .map_err(|_| Error::bad("The entry HTML is not UTF-8 text."))?;
    let clean = finish_html(&raw)?;
    let base_dir = entry_rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    inline_html(&clean, &assets, base_dir, warnings, rewrites)
}

// ---------------------------------------------------------------- archives

pub(crate) fn read_zip(bytes: &[u8]) -> Outcome<BTreeMap<String, Vec<u8>>> {
    if bytes.len() > MAX_ZIP_BYTES {
        return Err(Error::bad_text(format!(
            "The zip is {} MB. Untl imports zips up to {} MB.",
            bytes.len() / (1024 * 1024) + 1,
            MAX_ZIP_BYTES / (1024 * 1024)
        )));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| Error::bad("The file is not a valid zip."))?;
    if archive.len() > MAX_ARCHIVE_FILES {
        return Err(Error::bad_text(format!(
            "The zip has {} files. Untl imports at most {MAX_ARCHIVE_FILES}.",
            archive.len()
        )));
    }
    let mut files = BTreeMap::new();
    let mut total = 0usize;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|_| Error::bad("The zip could not be read."))?;
        if file.is_dir() {
            continue;
        }
        let name = file
            .name()
            .map_err(|_| Error::bad("The zip has a file name that is not UTF-8."))?
            .into_owned();
        if !manifest::safe_path(&name) {
            return Err(Error::bad_text(format!(
                "The zip contains an unsafe path: \"{name}\". Paths with .., a leading / or a backslash are refused."
            )));
        }
        if file.is_symlink() {
            return Err(Error::bad_text(format!(
                "The zip contains a link: \"{name}\". Untl does not import links."
            )));
        }
        let size = file.size() as usize;
        if size > MAX_ARCHIVE_FILE {
            return Err(Error::bad_text(format!(
                "\"{name}\" is over {} MB. Untl imports files up to {} MB.",
                MAX_ARCHIVE_FILE / (1024 * 1024),
                MAX_ARCHIVE_FILE / (1024 * 1024)
            )));
        }
        total += size;
        if total > MAX_ARCHIVE_TOTAL {
            return Err(Error::bad_text(format!(
                "The zip unpacks to over {} MB.",
                MAX_ARCHIVE_TOTAL / (1024 * 1024)
            )));
        }
        let mut content = Vec::with_capacity(size);
        file.take(MAX_ARCHIVE_FILE as u64 + 1)
            .read_to_end(&mut content)
            .map_err(|_| Error::bad("The zip could not be read."))?;
        if content.len() > MAX_ARCHIVE_FILE {
            return Err(Error::bad_text(format!(
                "\"{name}\" is over {} MB.",
                MAX_ARCHIVE_FILE / (1024 * 1024)
            )));
        }
        files.insert(name, content);
    }
    Ok(files)
}

/// The codeload URL for a public GitHub repository. Only `github.com` URLs are
/// accepted, and the archive is always fetched from `codeload.github.com`.
pub(crate) fn tarball_url(input: &str) -> Outcome<String> {
    let url = reqwest::Url::parse(input.trim())
        .map_err(|_| Error::bad("Enter a public GitHub repository address, such as https://github.com/owner/repo."))?;
    let invalid = || {
        Error::bad(
            "Enter a public GitHub repository address, such as https://github.com/owner/repo.",
        )
    };
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    let path = url.path().trim_matches('/');
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() < 2 {
        return Err(invalid());
    }
    let repo_part = parts[1];
    let repo = format!("{}/{}", parts[0], repo_part);
    let repo = repo.strip_suffix(".git").unwrap_or(&repo).to_owned();
    if !crate::github::valid_repo(&repo) {
        return Err(invalid());
    }
    let git_ref = if parts.len() == 2 {
        "HEAD"
    } else if parts.len() >= 4 && parts[2] == "tree" {
        &path[path.find("/tree/").ok_or_else(invalid)? + "/tree/".len()..]
    } else {
        return Err(invalid());
    };
    if git_ref.is_empty()
        || git_ref.len() > 100
        || git_ref.contains("..")
        || git_ref.starts_with('.')
        || git_ref.ends_with('.')
        || !git_ref
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/'))
    {
        return Err(Error::bad("Use a GitHub repository or a branch name, such as https://github.com/owner/repo/tree/main."));
    }
    Ok(format!("https://{TARBALL_HOST}/{repo}/tar.gz/{git_ref}"))
}

fn github_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(GITHUB_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("untl-import")
        .build()
        .ok()
}

async fn fetch_tarball(url: &str) -> Outcome<Vec<u8>> {
    let parsed = reqwest::Url::parse(url).map_err(|_| Error::internal())?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some(TARBALL_HOST)
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(Error::internal());
    }
    let client = github_client().ok_or_else(Error::internal)?;
    let mut reply = client.get(url).send().await.map_err(|_| {
        Error::bad("GitHub did not answer. Try again in a moment.")
    })?;
    if reply.status() != reqwest::StatusCode::OK {
        return Err(Error::bad(
            "GitHub did not return this repository. Check that it is public and the address is right.",
        ));
    }
    if let Some(length) = reply.content_length()
        && length > MAX_GITHUB_BYTES as u64
    {
        return Err(Error::bad("The repository archive is over 5 MB."));
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| {
        Error::bad("GitHub stopped answering. Try again in a moment.")
    })? {
        if bytes.len() + chunk.len() > MAX_GITHUB_BYTES {
            return Err(Error::bad("The repository archive is over 5 MB."));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn read_tarball(bytes: &[u8]) -> Outcome<BTreeMap<String, Vec<u8>>> {
    let decoder = GzDecoder::new(Cursor::new(bytes));
    let mut archive = tar::Archive::new(decoder);
    let entries = archive
        .entries()
        .map_err(|_| Error::bad("GitHub returned an archive Untl could not read."))?;
    let mut files = BTreeMap::new();
    let mut total = 0usize;
    for entry in entries {
        let entry = entry
            .map_err(|_| Error::bad("GitHub returned an archive Untl could not read."))?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            continue;
        }
        if !kind.is_file() {
            return Err(Error::bad(
                "The repository archive contains a link or special file, which Untl does not import.",
            ));
        }
        let name = {
            let path = entry
                .path()
                .map_err(|_| Error::bad("GitHub returned an archive Untl could not read."))?;
            let Some(name) = path.to_str() else {
                return Err(Error::bad("The repository archive has a file name that is not UTF-8."));
            };
            name.to_owned()
        };
        if !manifest::safe_path(&name) {
            return Err(Error::bad_text(format!(
                "The repository archive contains an unsafe path: \"{name}\"."
            )));
        }
        if files.len() >= MAX_ARCHIVE_FILES {
            return Err(Error::bad_text(format!(
                "The repository has more than {MAX_ARCHIVE_FILES} files. Untl imports at most {MAX_ARCHIVE_FILES}."
            )));
        }
        let size = entry.size() as usize;
        if size > MAX_ARCHIVE_FILE {
            return Err(Error::bad_text(format!(
                "\"{name}\" is over {} MB. Untl imports files up to {} MB.",
                MAX_ARCHIVE_FILE / (1024 * 1024),
                MAX_ARCHIVE_FILE / (1024 * 1024)
            )));
        }
        total += size;
        if total > MAX_ARCHIVE_TOTAL {
            return Err(Error::bad_text(format!(
                "The repository archive unpacks to over {} MB.",
                MAX_ARCHIVE_TOTAL / (1024 * 1024)
            )));
        }
        let mut content = Vec::with_capacity(size);
        entry
            .take(MAX_ARCHIVE_FILE as u64 + 1)
            .read_to_end(&mut content)
            .map_err(|_| Error::bad("GitHub returned an archive Untl could not read."))?;
        if content.len() > MAX_ARCHIVE_FILE {
            return Err(Error::bad_text(format!(
                "\"{name}\" is over {} MB.",
                MAX_ARCHIVE_FILE / (1024 * 1024)
            )));
        }
        files.insert(name, content);
    }
    Ok(files)
}
