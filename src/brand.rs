// A workspace's brand: what end users see on its apps instead of Untl.
//
// The owner sets a name, a logo, an accent colour, a corner radius, a font
// from a short list, a light or dark preference and whether "Powered by Untl"
// shows. Every value is checked against an allowlist here, and the page gets
// it as CSS variables and one escaped meta tag that this server writes. No
// brand value is ever written into a page as CSS or script text of its own:
// the colour is six hex digits, the radius a number, the font a key that maps
// to a fixed stack, and the name and logo only appear inside an escaped
// attribute value.
use crate::api::{self, Error, Outcome};
use crate::db::Database;
use axum::{Json, Router, extract::State, http::HeaderMap, routing::get};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

const NAME_MAX: usize = 60;
const URL_MAX: usize = 500;
const FONT_NOTE_MAX: usize = 240;
const VOICE_MAX: usize = 400;
// An uploaded logo is kept as a data URL. 48 KB of image is plenty for a
// header mark and keeps every branded page small.
const LOGO_BYTES: usize = 48 * 1024;
const RADIUS_MAX: i64 = 24;
pub const FONTS: [(&str, &str); 5] = [
    ("geist", "Geist, ui-sans-serif, system-ui, sans-serif"),
    (
        "system",
        "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif",
    ),
    (
        "rounded",
        "ui-rounded, \"SF Pro Rounded\", system-ui, sans-serif",
    ),
    ("serif", "ui-serif, Georgia, \"Times New Roman\", serif"),
    ("mono", "Mono, ui-monospace, \"SFMono-Regular\", monospace"),
];
const MODES: [&str; 3] = ["light", "dark", "auto"];
const INK: &str = "#12151b";

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace_brand(
            owner INTEGER PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL);",
    )?;
    Ok(())
}

pub(crate) fn hex6(raw: &str) -> Option<String> {
    let value = raw.trim();
    (value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|b| b.is_ascii_hexdigit()))
    .then(|| value.to_ascii_lowercase())
}

fn channel(value: u8) -> f64 {
    let c = f64::from(value) / 255.0;
    if c <= 0.03928 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn luminance(hex: &str) -> f64 {
    let part = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0);
    0.2126 * channel(part(1)) + 0.7152 * channel(part(3)) + 0.0722 * channel(part(5))
}

/// WCAG contrast ratio between two `#rrggbb` colours.
pub fn contrast(a: &str, b: &str) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    let (hi, lo) = if x > y { (x, y) } else { (y, x) };
    (hi + 0.05) / (lo + 0.05)
}

/// Text colour for buttons filled with the accent: white or ink, whichever
/// reads better.
pub fn on_accent(accent: &str) -> &'static str {
    let white = contrast(accent, "#ffffff");
    if white >= 4.5 {
        "#ffffff"
    } else if contrast(accent, INK) >= 4.5 {
        INK
    } else if white >= contrast(accent, "#000000") {
        "#ffffff"
    } else {
        "#000000"
    }
}

const B64: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn unbase64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut buf, mut bits) = (0u32, 0u32);
    let body = text.trim_end_matches('=');
    if text.len() - body.len() > 2 || !text.len().is_multiple_of(4) {
        return None;
    }
    for b in body.bytes() {
        let v = B64.iter().position(|c| *c == b)? as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

/// A logo is an https address or an uploaded PNG, JPEG or WebP. SVG is
/// refused: it can carry script.
fn logo(raw: &str) -> Outcome<String> {
    let value = raw.trim();
    if let Some(rest) = value.strip_prefix("data:") {
        let (kind, data) = rest
            .split_once(";base64,")
            .ok_or_else(|| Error::bad("Upload a PNG, JPEG or WebP logo."))?;
        let bytes = unbase64(data).ok_or_else(|| Error::bad("Upload a PNG, JPEG or WebP logo."))?;
        if bytes.len() > LOGO_BYTES {
            return Err(Error::bad("Use a logo under 48 KB."));
        }
        let ok = match kind {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
            "image/webp" => bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
            _ => false,
        };
        if !ok {
            return Err(Error::bad("Upload a PNG, JPEG or WebP logo."));
        }
        return Ok(format!("data:{kind};base64,{data}"));
    }
    let url =
        reqwest::Url::parse(value).map_err(|_| Error::bad("Use an https:// logo address."))?;
    if value.len() > URL_MAX
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none_or(|h| !h.contains('.'))
        || value
            .bytes()
            .any(|b| b <= b' ' || b == b'"' || b == b'\'' || b == b'<' || b == b'>' || b == b'\\')
    {
        return Err(Error::bad("Use an https:// logo address."));
    }
    Ok(url.to_string())
}

/// Check every field and return the stored, canonical brand. Unknown fields
/// are refused, so nothing unchecked is ever kept.
pub fn parse(input: &Value) -> Outcome<Value> {
    let map = input
        .as_object()
        .ok_or_else(|| Error::bad("Send the brand as an object."))?;
    let known = [
        "name", "logo", "accent", "secondary", "ink", "surface", "radius", "font",
        "fontNote", "voice", "mode", "powered",
    ];
    if map.keys().any(|k| !known.contains(&k.as_str())) {
        return Err(Error::bad("Unknown brand setting."));
    }
    let name = map
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if name.is_empty() || name.chars().count() > NAME_MAX || name.chars().any(char::is_control) {
        return Err(Error::bad(
            "Use a brand name of 1 to 60 characters on one line.",
        ));
    }
    let accent = map
        .get("accent")
        .and_then(Value::as_str)
        .and_then(hex6)
        .ok_or_else(|| Error::bad("Use an accent colour like #2457ff."))?;
    let optional_hex = |key: &str| -> Outcome<Value> {
        match map.get(key) {
            None | Some(Value::Null) => Ok(Value::Null),
            Some(Value::String(s)) if s.trim().is_empty() => Ok(Value::Null),
            Some(Value::String(s)) => hex6(s)
                .map(Value::String)
                .ok_or_else(|| Error::bad("Use a six digit hex colour like #2457ff.")),
            Some(_) => Err(Error::bad("Use a six digit hex colour like #2457ff.")),
        }
    };
    let secondary = optional_hex("secondary")?;
    let ink = optional_hex("ink")?;
    let surface = optional_hex("surface")?;
    let text_field = |key: &str, max: usize, message: &'static str| -> Outcome<String> {
        let value = match map.get(key) {
            None | Some(Value::Null) => "",
            Some(Value::String(s)) => s.trim(),
            Some(_) => return Err(Error::bad(message)),
        };
        if value.chars().count() > max || value.chars().any(char::is_control) {
            return Err(Error::bad(message));
        }
        Ok(value.to_owned())
    };
    let font_note = text_field(
        "fontNote",
        FONT_NOTE_MAX,
        "Keep the font note under 240 characters on one line.",
    )?;
    let voice = text_field(
        "voice",
        VOICE_MAX,
        "Keep the voice notes under 400 characters on one line.",
    )?;
    let radius = match map.get("radius") {
        None => 12,
        Some(v) => v
            .as_i64()
            .filter(|r| (0..=RADIUS_MAX).contains(r))
            .ok_or_else(|| Error::bad("Use a corner radius from 0 to 24."))?,
    };
    let font = match map.get("font").and_then(Value::as_str) {
        None => "geist",
        Some(f) => FONTS
            .iter()
            .find(|(k, _)| *k == f)
            .map(|(k, _)| *k)
            .ok_or_else(|| Error::bad("Choose a font from the list."))?,
    };
    let mode = match map.get("mode").and_then(Value::as_str) {
        None => "light",
        Some(m) => MODES
            .iter()
            .find(|k| **k == m)
            .copied()
            .ok_or_else(|| Error::bad("Choose light, dark or match the device."))?,
    };
    let powered = match map.get("powered") {
        None => true,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| Error::bad("Powered by Untl is on or off."))?,
    };
    let logo = match map.get("logo") {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(s)) if s.trim().is_empty() => Value::Null,
        Some(Value::String(s)) => json!(logo(s)?),
        Some(_) => return Err(Error::bad("Use an https:// logo address.")),
    };
    Ok(json!({
        "name": name, "logo": logo, "accent": accent, "secondary": secondary,
        "ink": ink, "surface": surface, "radius": radius, "font": font,
        "fontNote": font_note, "voice": voice, "mode": mode, "powered": powered
    }))
}

pub fn load(conn: &Connection, owner: i64) -> Outcome<Option<Value>> {
    let body: Option<String> = conn
        .query_row(
            "SELECT body FROM workspace_brand WHERE owner=?1",
            [owner],
            |r| r.get(0),
        )
        .optional()?;
    // Stored values were checked on save; check again so a hand-edited row
    // can never reach a page unchecked.
    Ok(body
        .and_then(|b| serde_json::from_str::<Value>(&b).ok())
        .and_then(|v| parse(&v).ok()))
}

/// The owner whose brand a page shows: a connected site's app, a shared app
/// link, or a guest link.
pub fn for_page(conn: &Connection, path: &str, site_app: Option<&str>) -> Outcome<Option<Value>> {
    let owner: Option<i64> = if let Some(app) = site_app {
        conn.query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| {
            r.get(0)
        })
        .optional()?
    } else if let Some(token) = path.strip_prefix("/a/").map(|t| t.trim_end_matches('/'))
        && token.len() == 64
        && token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        conn.query_row(
            "SELECT owner FROM custom_apps WHERE access=?1 AND closed IS NULL",
            [token],
            |r| r.get(0),
        )
        .optional()?
    } else if let Some(token) = path.strip_prefix("/g/").map(|t| t.trim_end_matches('/'))
        && !token.is_empty()
        && !token.contains('/')
    {
        conn.query_row("SELECT owner FROM grants WHERE token=?1", [token], |r| {
            r.get(0)
        })
        .optional()?
    } else {
        None
    };
    match owner {
        Some(owner) => load(conn, owner),
        None => Ok(None),
    }
}

fn attr(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// The tags a branded page gets before `</head>`. Values come from `parse`,
/// and are checked again here, so a value that is not allowlisted never
/// reaches the style text.
pub fn tags(brand: &Value) -> Option<String> {
    let brand = parse(brand).ok()?;
    let accent = brand["accent"].as_str()?;
    let radius = brand["radius"].as_i64()?;
    let font = FONTS
        .iter()
        .find(|(k, _)| Some(*k) == brand["font"].as_str())?
        .1;
    let on = on_accent(accent);
    let mut extra = String::new();
    if let Some(v) = brand["secondary"].as_str() {
        extra.push_str(&format!("--brand-secondary:{v};"));
    }
    if let Some(v) = brand["ink"].as_str() {
        extra.push_str(&format!("--brand-ink:{v};--untl-text:{v};"));
    }
    if let Some(v) = brand["surface"].as_str() {
        extra.push_str(&format!(
            "--brand-surface:{v};--untl-background:{v};--untl-surface:{v};"
        ));
    }
    let style = format!(
        ":root:root:root{{--accent:{accent};--btn:{accent};--on:{on};--focus:{accent};\
         --radius:{radius}px;--radius-md:{radius}px;--font-sans:{font};\
         --brand-accent:{accent};--brand-on-accent:{on};--brand-radius:{radius}px;\
         --untl-accent:{accent};--untl-radius:{radius}px;--untl-font:{font};{extra}}}\
         body{{font-family:var(--font-sans)}}"
    );
    let meta = json!({"name":brand["name"],"logo":brand["logo"],"mode":brand["mode"],"powered":brand["powered"]});
    Some(format!(
        "<style id=\"untl-brand\">{style}</style><meta name=\"untl-brand\" content=\"{}\">",
        attr(&meta.to_string())
    ))
}

pub fn inject(html: &[u8], brand: &Value) -> Vec<u8> {
    let page = String::from_utf8_lossy(html);
    match tags(brand) {
        Some(tags) if page.contains("</head>") => page
            .replacen("</head>", &(tags + "</head>"), 1)
            .into_bytes(),
        _ => html.to_vec(),
    }
}

/// Paid plans remove the "Made with Untl" footer on end-user pages. Pilot
/// (the free plan) and a server without billing keep it.
pub fn made_with_for(plan: Option<&str>) -> bool {
    !matches!(
        plan.map(|p| p.trim().to_ascii_lowercase()).as_deref(),
        Some("design" | "team" | "enterprise")
    )
}

/// Whether end-user pages carry the footer. A hosted server passes the
/// workspace plan (Pilot and billing off keep it; paid plans drop it). On a
/// self-hosted server there is no plan: the free evaluation license keeps the
/// footer and a commercial license hides it.
pub fn made_with_value(plan: Option<&str>, evaluation: bool) -> bool {
    match plan.map(str::trim).filter(|p| !p.is_empty()) {
        Some(plan) => made_with_for(Some(plan)),
        None => evaluation,
    }
}

/// The workspace plan the operator passed to this request, or on self-host
/// the license the server started with.
pub fn made_with() -> bool {
    let plan = std::env::var("UNTL_PLAN").ok();
    made_with_value(plan.as_deref(), crate::license::evaluation())
}

/// Send the current footer flag to every live hosted app of a workspace, or
/// of every workspace in the database when `owner` is None. Called when a
/// hosted plan changes, so an upgrade removes the footer from apps already
/// published.
pub async fn push_made_with(db: &Database, owner: Option<i64>) -> Outcome<usize> {
    if crate::cloud::origin().is_none() {
        return Ok(0);
    }
    let show = made_with();
    let ids = db
        .transact(move |conn, now| {
            let out = if let Some(owner) = owner {
                let mut q = conn.prepare(
                    "SELECT a.id FROM custom_apps a JOIN deployments d ON d.id=a.id
                     WHERE a.owner=?1 AND a.closed IS NULL AND a.deadline>?2 AND d.retired=0",
                )?;
                q.query_map(params![owner, now], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            } else {
                let mut q = conn.prepare(
                    "SELECT a.id FROM custom_apps a JOIN deployments d ON d.id=a.id
                     WHERE a.closed IS NULL AND a.deadline>?2 AND d.retired=0",
                )?;
                q.query_map(params![now], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            };
            Ok(out)
        })
        .await?;
    let mut failures = 0;
    for id in &ids {
        let payload = json!({"op": "made-with", "id": id, "madeWith": show});
        let mut sent = false;
        for wait in [0u64, 100, 250] {
            if wait > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
            }
            match crate::cloud::owner_call(payload.clone()).await {
                Ok(_) => {
                    sent = true;
                    break;
                }
                Err(e) if matches!(e.status_code(), 401 | 403 | 404 | 410) => break,
                Err(_) => {}
            }
        }
        if !sent {
            failures += 1;
        }
    }
    if failures > 0 {
        return Err(Error::bad_text(format!(
            "The plan is saved. Hosted apps still missing the footer update: {failures}. Republish them to update."
        )));
    }
    Ok(ids.len())
}

/// Add the footer flag to a page before `</head>`. The page shows the link
/// when the content is "1" and hides it when "0".
pub fn inject_made_with(html: &[u8], show: bool) -> Vec<u8> {
    let page = String::from_utf8_lossy(html);
    let meta = format!(
        "<meta name=\"untl-made-with\" content=\"{}\">",
        if show { "1" } else { "0" }
    );
    if page.contains("</head>") {
        page.replacen("</head>", &(meta + "</head>"), 1).into_bytes()
    } else {
        html.to_vec()
    }
}

/// The app theme (src/untl.json "theme") for a workspace brand.
pub fn theme_for_app(brand: &Value) -> Option<Value> {
    let brand = parse(brand).ok()?;
    let accent = brand["accent"].as_str()?;
    let surface = brand["surface"].as_str().unwrap_or("#ffffff");
    let ink = brand["ink"].as_str().unwrap_or("#1b1a17");
    let radius = brand["radius"].as_i64().unwrap_or(12);
    let font = match brand["font"].as_str().unwrap_or("geist") {
        "serif" => "serif",
        "mono" => "mono",
        "rounded" => "rounded",
        _ => "system",
    };
    Some(json!({
        "accent": accent, "background": surface, "surface": surface,
        "text": ink, "radius": radius, "font": font
    }))
}

/// Write the workspace brand theme into a starter template's src/untl.json,
/// so a fresh build starts themed even before the agent edits it.
pub fn seed_starter_theme(files: &mut std::collections::BTreeMap<String, String>, brand: &Value) {
    let Some(theme) = theme_for_app(brand) else {
        return;
    };
    let Some(text) = files.get("src/untl.json") else {
        return;
    };
    let Ok(mut settings) = serde_json::from_str::<Value>(text) else {
        return;
    };
    if settings.get("theme").is_some() {
        settings["theme"] = theme;
        if let Ok(pretty) = serde_json::to_string_pretty(&settings) {
            files.insert("src/untl.json".into(), pretty);
        }
    }
}

/// The workspace brand as the builder reads it: the theme to write into
/// src/untl.json, the logo for the app header and the voice for copy.
pub fn builder_note(brand: &Value) -> String {
    let Ok(brand) = parse(brand) else {
        return String::new();
    };
    let accent = brand["accent"].as_str().unwrap_or("#254fff");
    let surface = brand["surface"].as_str().unwrap_or("#ffffff");
    let ink = brand["ink"].as_str().unwrap_or("#1b1a17");
    let radius = brand["radius"].as_i64().unwrap_or(12);
    let font = match brand["font"].as_str().unwrap_or("geist") {
        "serif" => "serif",
        "mono" => "mono",
        "rounded" => "rounded",
        _ => "system",
    };
    let mut out = String::from(
        "WORKSPACE BRAND (the owner's own brand from Settings > Brand; it is their product, so use it in this app. Never claim affiliation with any other company.)\n",
    );
    out.push_str(&format!(
        "- Name: {}\n- src/untl.json theme: set \"theme\" to {{\"accent\":\"{accent}\",\"background\":\"{surface}\",\"surface\":\"{surface}\",\"text\":\"{ink}\",\"radius\":{radius},\"font\":\"{font}\"}} (keep any other settings; if the project already has a theme, update it to these values on this build so the app is re-themed).\n",
        brand["name"].as_str().unwrap_or("")
    ));
    match brand["logo"].as_str() {
        Some(logo) => out.push_str(&format!(
            "- Logo: {logo}\n  Put the logo in AppHeader as its icon: icon={{<img src=\"{logo}\" alt=\"\" className=\"size-6 object-contain\" />}} and use the brand name as the header title when no app name is clearer.\n"
        )),
        None => out.push_str(
            "- Logo: none. Use the brand name as the AppHeader title when no app name is clearer.\n",
        ),
    }
    if let Some(note) = brand["fontNote"].as_str().filter(|s| !s.is_empty()) {
        out.push_str(&format!("- Font note: {note}\n"));
    }
    if let Some(voice) = brand["voice"].as_str().filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "- Voice for copy: {voice} Write labels, empty states and messages in this voice.\n"
        ));
    }
    out
}

fn view(brand: Option<Value>) -> Value {
    match brand {
        Some(b) => {
            let accent = b["accent"].as_str().unwrap_or("#254fff").to_owned();
            let on = on_accent(&accent);
            json!({"brand": b, "contrast": {
                "onAccent": on,
                "button": (contrast(&accent, on) * 100.0).round() / 100.0,
                "onWhite": (contrast(&accent, "#ffffff") * 100.0).round() / 100.0,
            }})
        }
        None => json!({"brand": null}),
    }
}

async fn read(State(db): State<Database>, h: HeaderMap) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let owner = api::owner(conn, &h)?;
        Ok(Json(view(load(conn, owner)?)))
    })
    .await
}

async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, now| {
        let owner = api::owner(conn, &h)?;
        if body.get("clear") == Some(&Value::Bool(true))
            && body.as_object().is_some_and(|m| m.len() == 1)
        {
            conn.execute("DELETE FROM workspace_brand WHERE owner=?1", [owner])?;
            return Ok(Json(view(None)));
        }
        let brand = parse(&body)?;
        conn.execute(
            "INSERT INTO workspace_brand(owner,body,updated) VALUES(?1,?2,?3)
             ON CONFLICT(owner) DO UPDATE SET body=excluded.body,updated=excluded.updated",
            params![owner, brand.to_string(), now],
        )?;
        Ok(Json(view(Some(brand))))
    })
    .await
}

pub fn routes() -> Router<Database> {
    Router::new().route("/api/brand", get(read).post(save))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Value {
        json!({"name":"Acme Ops","accent":"#0F766E","radius":6,"font":"serif","mode":"dark","powered":false})
    }

    #[test]
    fn brand_values_are_allowlisted_and_escaped() {
        let brand = parse(&good()).unwrap();
        assert_eq!(brand["accent"], "#0f766e");
        // Script or a closing style tag in the colour, font or radius is refused.
        for (field, bad) in [
            ("accent", json!("red;}</style><script>alert(1)</script>")),
            ("accent", json!("#12345")),
            ("accent", json!("url(x)")),
            ("font", json!("Arial;}</style>")),
            ("radius", json!("4px;}")),
            ("radius", json!(99)),
            ("mode", json!("<script>")),
            ("logo", json!("javascript:alert(1)")),
            ("logo", json!("http://example.com/logo.png")),
            ("logo", json!("https://example.com/a\".png")),
            ("logo", json!("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")),
            ("logo", json!("data:image/png;base64,PHN2Zz48L3N2Zz4=")),
            ("name", json!("two\nlines")),
            ("name", json!("")),
            ("css", json!("body{}")),
        ] {
            let mut input = good();
            input[field] = bad.clone();
            assert!(parse(&input).is_err(), "{field}={bad} passed");
        }
        // A name with markup is kept as text and escaped in the page.
        let mut input = good();
        input["name"] = json!("Acme</style><script>alert(1)</script>");
        let html = String::from_utf8(inject(
            b"<html><head></head><body></body></html>",
            &parse(&input).unwrap(),
        ))
        .unwrap();
        assert!(!html.contains("<script>"), "{html}");
        assert_eq!(html.matches("</style>").count(), 1, "{html}");
        assert!(html.contains("&lt;/style&gt;&lt;script&gt;"));
        assert!(html.contains("--accent:#0f766e;"));
        assert!(html.contains("--radius:6px;"));
        // A valid PNG upload is kept.
        let mut input = good();
        input["logo"] = json!(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        );
        assert!(parse(&input).is_ok());
    }

    #[test]
    fn free_pages_keep_the_made_with_flag_and_paid_plans_drop_it() {
        assert!(made_with_for(None));
        assert!(made_with_for(Some("free")));
        assert!(!made_with_for(Some("design")));
        assert!(!made_with_for(Some("Team")));
        assert!(!made_with_for(Some("enterprise")));
        let page = b"<html><head></head><body></body></html>";
        let shown = String::from_utf8(inject_made_with(page, true)).unwrap();
        assert!(shown.contains("<meta name=\"untl-made-with\" content=\"1\">"), "{shown}");
        let hidden = String::from_utf8(inject_made_with(page, false)).unwrap();
        assert!(hidden.contains("<meta name=\"untl-made-with\" content=\"0\">"), "{hidden}");
        // A page without a head is left untouched.
        let bare = b"<p>plain</p>";
        assert_eq!(inject_made_with(bare, true), bare.to_vec());
    }

    #[test]
    fn self_host_footer_follows_the_license_and_hosted_follows_the_plan() {
        // A commercial self-host licence hides the footer; the evaluation licence shows it.
        assert!(!made_with_value(None, false));
        assert!(made_with_value(None, true));
        // Hosted with billing off is Pilot and keeps the footer.
        assert!(made_with_value(Some("free"), false));
        // An empty or missing plan means self-host: the licence decides.
        assert!(!made_with_value(Some(""), false));
        assert!(made_with_value(Some(" "), true));
        // A hosted paid plan drops it, whatever licence the operator holds.
        assert!(!made_with_value(Some("design"), true));
        assert!(!made_with_value(Some("team"), true));
        assert!(!made_with_value(Some("enterprise"), true));
    }

    #[test]
    fn button_text_always_reads_on_the_accent() {
        for accent in [
            "#ffff00", "#000000", "#254fff", "#0f766e", "#f59e0b", "#ffffff", "#7a7a7a", "#808080",
            "#ff0000",
        ] {
            assert!(contrast(accent, on_accent(accent)) >= 4.5, "{accent}");
        }
    }
}
