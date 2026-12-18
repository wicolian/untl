//! The app as one `.untl.html` file: a normal HTML document with one pretty
//! printed settings block in <head>, and an optional server action block.
use crate::api::{Error, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

pub const MAX_FILE_BYTES: usize = 345_000;
pub const MAX_TITLE: usize = 120;
pub const FONTS: [&str; 4] = ["system", "serif", "mono", "rounded"];

const APP_OPEN: &str = "<script type=\"application/json\" id=\"untl-app\">";
const SERVER_OPEN: &str = "<script type=\"text/plain\" id=\"untl-server\">";
const STEPS_OPEN: &str = "<script type=\"application/json\" id=\"untl-steps\">";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Theme {
    pub accent: String,
    pub background: String,
    pub surface: String,
    pub text: String,
    pub radius: i64,
    pub font: String,
}

impl Default for Theme {
    fn default() -> Self {
        Self {
            accent: "#1c5a43".into(),
            background: "#ffffff".into(),
            surface: "#ffffff".into(),
            text: "#1b1a17".into(),
            radius: 12,
            font: "system".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Parts {
    pub title: String,
    pub html: String,
    pub server: String,
    pub steps: Value,
    pub ai_limit: i64,
    pub theme: Option<Theme>,
    pub assistant: Option<crate::assist::Assistant>,
    pub embed: Option<Vec<String>>,
    /// Feeds the host fills by itself. Null or an empty list means none.
    pub feeds: Value,
    /// Write actions. Null or an empty list means none.
    pub actions: Value,
    /// Typed app tables declared in the settings block. Null means none.
    pub tables: Value,
    /// Server functions declared in the settings block. Null means none.
    pub functions: Value,
}

fn bad(message: String) -> Error {
    Error::bad_text(message)
}

fn colour(value: &Value, key: &str) -> Outcome<String> {
    let Some(text) = value.as_str() else {
        return Err(bad(format!(
            "{key} must be a #rrggbb colour, for example \"#1c5a43\"."
        )));
    };
    let ok = text.len() == 7
        && text.starts_with('#')
        && text[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if !ok {
        return Err(bad(format!(
            "{key} must be a #rrggbb colour, for example \"#1c5a43\"."
        )));
    }
    Ok(text.to_ascii_lowercase())
}

fn object<'a>(value: &'a Value, key: &str, allowed: &str) -> Outcome<&'a Map<String, Value>> {
    let Some(map) = value.as_object() else {
        return Err(bad(format!(
            "{key} must be an object with these keys: {allowed}."
        )));
    };
    for name in map.keys() {
        if !allowed.split(", ").any(|item| item == name) {
            return Err(bad(format!(
                "Unknown key \"{key}.{name}\". Allowed keys: {allowed}."
            )));
        }
    }
    Ok(map)
}

fn parse_theme(value: &Value) -> Outcome<Theme> {
    let map = object(value, "theme", "accent, background, surface, text, radius, font")?;
    let mut theme = Theme::default();
    if let Some(v) = map.get("accent") {
        theme.accent = colour(v, "theme.accent")?;
    }
    if let Some(v) = map.get("background") {
        theme.background = colour(v, "theme.background")?;
    }
    if let Some(v) = map.get("surface") {
        theme.surface = colour(v, "theme.surface")?;
    }
    if let Some(v) = map.get("text") {
        theme.text = colour(v, "theme.text")?;
    }
    if let Some(v) = map.get("radius") {
        let Some(n) = v.as_i64() else {
            return Err(bad(
                "theme.radius must be a whole number from 0 to 24.".into(),
            ));
        };
        if !(0..=24).contains(&n) {
            return Err(bad(
                "theme.radius must be a whole number from 0 to 24.".into(),
            ));
        }
        theme.radius = n;
    }
    if let Some(v) = map.get("font") {
        let Some(text) = v.as_str() else {
            return Err(bad(format!(
                "theme.font must be one of: {}.",
                FONTS.join(", ")
            )));
        };
        if !FONTS.contains(&text) {
            return Err(bad(format!(
                "theme.font must be one of: {}.",
                FONTS.join(", ")
            )));
        }
        theme.font = text.to_owned();
    }
    Ok(theme)
}

/// Remove the first `<script ... id="untl-app">...</script>` block and return its body.
fn take_block(text: &str, open: &str, _id: &str) -> Option<(String, String)> {
    let start = text.find(open)?;
    let after = start + open.len();
    let end_rel = text[after..].find("</script>")?;
    let body = text[after..after + end_rel].to_owned();
    // The settings block adds exactly one newline when it is written. Remove that
    // one, so the page comes back byte for byte: component views and stock counts
    // are recognised by their exact text.
    let end = after + end_rel + "</script>".len();
    let before = if open == APP_OPEN && text[..start].ends_with(">\n") {
        start - 1
    } else {
        start
    };
    let end = if open == APP_OPEN && start == 0 && text[end..].starts_with('\n') {
        end + 1
    } else {
        end
    };
    let mut rest = String::with_capacity(text.len());
    rest.push_str(&text[..before]);
    rest.push_str(&text[end..]);
    Some((rest, body))
}

fn doc_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<title") else {
        return "Untitled app".into();
    };
    let Some(gt) = lower[start..].find('>') else {
        return "Untitled app".into();
    };
    let body_start = start + gt + 1;
    let Some(end) = lower[body_start..].find("</title>") else {
        return "Untitled app".into();
    };
    let text = html[body_start..body_start + end]
        .trim()
        .chars()
        .take(MAX_TITLE)
        .collect::<String>();
    if text.is_empty() {
        "Untitled app".into()
    } else {
        text
    }
}

fn json_value(body: &str) -> Outcome<Value> {
    serde_json::from_str(body).map_err(|_| {
        bad("The untl-app block must be valid JSON with 2-space indentation.".into())
    })
}

pub fn parse(text: &str) -> Outcome<Parts> {
    if text.len() > MAX_FILE_BYTES {
        return Err(bad(format!(
            "The app file is {} KB. Keep it under {} KB.",
            text.len() / 1024,
            MAX_FILE_BYTES / 1000
        )));
    }
    let (mut html, server_body) = match take_block(text, SERVER_OPEN, "untl-server") {
        Some((rest, body)) => (rest, body),
        None => (text.to_owned(), String::new()),
    };
    let server = server_body
        .strip_prefix('\n')
        .unwrap_or(&server_body)
        .strip_suffix('\n')
        .unwrap_or(server_body.strip_prefix('\n').unwrap_or(&server_body))
        .replace("<\\/script", "</script");
    // Older apps kept their steps in their own tag. The settings block wins.
    let mut old_steps = json!([]);
    while let Some((rest, body)) = take_block(&html, STEPS_OPEN, "untl-steps") {
        html = rest;
        if let Ok(value) = serde_json::from_str::<Value>(&body)
            && let Ok(steps) = crate::steps::parse_optional(Some(&value))
        {
            old_steps = crate::steps::steps_to_value(&steps);
        }
    }
    let Some((rest, body)) = take_block(&html, APP_OPEN, "untl-app") else {
        return Ok(Parts {
            title: doc_title(&html),
            html,
            server,
            steps: old_steps,
            ai_limit: crate::steps::DEFAULT_AI_LIMIT,
            theme: None,
            assistant: None,
            embed: None,
            ..Parts::default()
        });
    };
    html = rest;
    let value = json_value(&body)?;
    let Some(map) = value.as_object() else {
        return Err(bad(
            "The untl-app block must be a JSON object with untl and title.".into(),
        ));
    };
    const ALLOWED: &str = "untl, title, theme, steps, aiLimit, assistant, embed, feeds, actions, tables, functions";
    for key in map.keys() {
        if !ALLOWED.split(", ").any(|item| item == key) {
            return Err(bad(format!(
                "Unknown key \"{key}\" in the untl-app block. Allowed keys: {ALLOWED}."
            )));
        }
    }
    match map.get("untl") {
        Some(v) if v.as_i64() == Some(1) => {}
        Some(_) => return Err(bad("untl must be 1.".into())),
        None => return Err(bad("untl is required and must be 1.".into())),
    }
    let title = match map.get("title") {
        Some(Value::String(text)) if !text.trim().is_empty() && text.chars().count() <= MAX_TITLE => {
            text.trim().to_owned()
        }
        Some(_) => {
            return Err(bad(format!(
                "title must be 1 to {MAX_TITLE} characters of plain text."
            )));
        }
        None => return Err(bad("title is required.".into())),
    };
    let theme = match map.get("theme") {
        None | Some(Value::Null) => None,
        Some(v) => Some(parse_theme(v)?),
    };
    let steps = match map.get("steps") {
        None | Some(Value::Null) => json!([]),
        Some(v) => {
            let parsed = crate::steps::parse_optional(Some(v))?;
            crate::steps::steps_to_value(&parsed)
        }
    };
    let ai_limit = match map.get("aiLimit") {
        None | Some(Value::Null) => crate::steps::DEFAULT_AI_LIMIT,
        Some(v) => {
            let Some(n) = v.as_i64() else {
                return Err(bad(
                    "aiLimit must be one of: 50, 200, 1000.".into(),
                ));
            };
            if !crate::steps::AI_LIMITS.contains(&n) {
                return Err(bad("aiLimit must be one of: 50, 200, 1000.".into()));
            }
            n
        }
    };
    let assistant = crate::assist::parse_assistant(map.get("assistant"))?;
    let hosted = crate::cloud::origin().is_some();
    let embed = crate::assist::parse_embed(map.get("embed"), hosted)?;
    let (feeds, actions) = crate::tools::canonical(map.get("feeds"), map.get("actions"), &steps)?;
    let tables = crate::tables::parse_tables(map.get("tables"))?;
    let functions = crate::tables::parse_functions(map.get("functions"))?;
    Ok(Parts {
        title,
        html,
        server,
        steps,
        ai_limit,
        theme,
        assistant,
        embed,
        feeds,
        actions,
        tables,
        functions,
    })
}

fn escape_server(server: &str) -> String {
    let lower = server.to_ascii_lowercase();
    let mut out = String::with_capacity(server.len());
    let mut at = 0;
    while let Some(found) = lower[at..].find("</script") {
        let cut = at + found;
        out.push_str(&server[at..cut]);
        out.push_str("<\\/script");
        at = cut + "</script".len();
    }
    out.push_str(&server[at..]);
    out
}

/// Put the settings block into the head and the server action before </body>.
fn insert_after_head(html: &str, block: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(start) = lower.find("<head")
        && let Some(gt) = lower[start..].find('>')
    {
        let at = start + gt + 1;
        return format!("{}\n{block}{}", &html[..at], &html[at..]);
    }
    if let Some(start) = lower.find("<!doctype html>") {
        let at = start + "<!doctype html>".len();
        return format!("{}\n{block}{}", &html[..at], &html[at..]);
    }
    format!("{block}\n{html}")
}

fn insert_before_body_end(html: &str, block: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(end) = lower.rfind("</body>") {
        let mut out = String::with_capacity(html.len() + block.len() + 1);
        out.push_str(&html[..end]);
        out.push_str(block);
        out.push_str(&html[end..]);
        return out;
    }
    if let Some(end) = lower.rfind("</html>") {
        let mut out = String::with_capacity(html.len() + block.len());
        out.push_str(&html[..end]);
        out.push_str(block);
        out.push_str(&html[end..]);
        return out;
    }
    format!("{html}{block}")
}

/// A page with the given settings block, not yet checked. `parse` checks it.
pub fn with_settings(html: &str, settings: &Value) -> String {
    let pretty = serde_json::to_string_pretty(settings)
        .unwrap_or_else(|_| "{}".into())
        .replace("</script", "<\\/script")
        .replace("</SCRIPT", "<\\/SCRIPT");
    insert_after_head(html, &format!("{APP_OPEN}\n{pretty}\n</script>"))
}

pub fn write(parts: &Parts) -> String {
    let mut settings = Map::new();
    settings.insert("untl".into(), json!(1));
    settings.insert("title".into(), json!(parts.title));
    if let Some(theme) = &parts.theme {
        settings.insert("theme".into(), json!(theme));
    }
    settings.insert("steps".into(), parts.steps.clone());
    settings.insert("aiLimit".into(), json!(parts.ai_limit));
    if let Some(assistant) = &parts.assistant {
        settings.insert("assistant".into(), assistant.to_value());
    }
    if let Some(origins) = &parts.embed {
        settings.insert("embed".into(), json!({"origins": origins}));
    }
    // Old files stay byte for byte: the new keys appear only when used.
    for (key, value) in [("feeds", &parts.feeds), ("actions", &parts.actions)] {
        if value.as_array().is_some_and(|items| !items.is_empty()) {
            settings.insert(key.into(), value.clone());
        }
    }
    for (key, value) in [("tables", &parts.tables), ("functions", &parts.functions)] {
        if value.is_object() {
            settings.insert(key.into(), value.clone());
        }
    }
    let pretty = serde_json::to_string_pretty(&Value::Object(settings))
        .unwrap_or_else(|_| "{}".into())
        .replace("</script", "<\\/script")
        .replace("</SCRIPT", "<\\/SCRIPT");
    let block = format!("{APP_OPEN}\n{pretty}\n</script>");
    let mut html = insert_after_head(&parts.html, &block);
    if !parts.server.is_empty() {
        let server = format!(
            "{SERVER_OPEN}\n{}\n</script>",
            escape_server(&parts.server)
        );
        html = insert_before_body_end(&html, &server);
    }
    html
}

/// The HTML a guest receives: the page without settings or server blocks, and
/// when there is a theme a small settings block with only untl, title and theme.
pub fn guest_html(parts: &Parts) -> String {
    let page = strip_blocks(&parts.html);
    let Some(theme) = &parts.theme else {
        return page;
    };
    let mut settings = Map::new();
    settings.insert("untl".into(), json!(1));
    settings.insert("title".into(), json!(parts.title));
    settings.insert("theme".into(), json!(theme));
    let pretty = serde_json::to_string_pretty(&Value::Object(settings))
        .unwrap_or_else(|_| "{}".into())
        .replace("</script", "<\\/script")
        .replace("</SCRIPT", "<\\/SCRIPT");
    insert_after_head(&page, &format!("{APP_OPEN}\n{pretty}\n</script>"))
}

/// Remove settings and server blocks from existing HTML so a rewritten file
/// never contains two of them.
pub fn strip_blocks(html: &str) -> String {
    let mut text = html.to_owned();
    for open in [APP_OPEN, SERVER_OPEN, STEPS_OPEN] {
        while let Some((rest, _)) = take_block(&text, open, "") {
            text = rest;
        }
    }
    text
}
