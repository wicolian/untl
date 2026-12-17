//! The app as one `.untl.html` file: a normal HTML document with one pretty
//! printed settings block in <head>, and an optional server action block.
use crate::api::{Error, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

pub const MAX_FILE_BYTES: usize = 345_000;
pub const MAX_TITLE: usize = 120;
pub const MAX_ASSISTANT_INSTRUCTION: usize = 1200;
pub const MAX_ASSISTANT_NAME: usize = 80;
pub const MAX_SUGGESTIONS: usize = 4;
pub const MAX_SUGGESTION: usize = 80;
pub const MAX_ORIGINS: usize = 5;
pub const FONTS: [&str; 4] = ["system", "serif", "mono", "rounded"];

const APP_OPEN: &str = "<script type=\"application/json\" id=\"untl-app\">";
const SERVER_OPEN: &str = "<script type=\"text/plain\" id=\"untl-server\">";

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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Assistant {
    pub name: String,
    pub instruction: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub suggestions: Vec<String>,
    #[serde(default)]
    pub actions: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Embed {
    pub origins: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Parts {
    pub title: String,
    pub html: String,
    pub server: String,
    pub steps: Value,
    pub ai_limit: i64,
    pub theme: Option<Theme>,
    pub assistant: Option<Assistant>,
    pub embed: Option<Embed>,
}

fn bad(message: String) -> Error {
    Error::bad(Box::leak(message.into_boxed_str()))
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

fn parse_assistant(value: &Value) -> Outcome<Assistant> {
    let map = object(value, "assistant", "name, instruction, suggestions, actions")?;
    let name = match map.get("name") {
        Some(Value::String(text)) if !text.trim().is_empty() && text.chars().count() <= MAX_ASSISTANT_NAME => {
            text.trim().to_owned()
        }
        _ => {
            return Err(bad(format!(
                "assistant.name must be 1 to {MAX_ASSISTANT_NAME} characters of plain text."
            )));
        }
    };
    let instruction = match map.get("instruction") {
        Some(Value::String(text)) if !text.trim().is_empty() && text.chars().count() <= MAX_ASSISTANT_INSTRUCTION => {
            text.trim().to_owned()
        }
        _ => {
            return Err(bad(format!(
                "assistant.instruction must be 1 to {MAX_ASSISTANT_INSTRUCTION} characters."
            )));
        }
    };
    let mut suggestions = Vec::new();
    if let Some(v) = map.get("suggestions") {
        let Some(list) = v.as_array() else {
            return Err(bad(format!(
                "assistant.suggestions must be a list of up to {MAX_SUGGESTIONS} questions."
            )));
        };
        if list.len() > MAX_SUGGESTIONS {
            return Err(bad(format!(
                "assistant.suggestions allows at most {MAX_SUGGESTIONS} questions."
            )));
        }
        for item in list {
            match item {
                Value::String(text)
                    if !text.trim().is_empty() && text.chars().count() <= MAX_SUGGESTION =>
                {
                    suggestions.push(text.trim().to_owned());
                }
                _ => {
                    return Err(bad(format!(
                        "assistant.suggestions items must be 1 to {MAX_SUGGESTION} characters."
                    )));
                }
            }
        }
    }
    let actions = match map.get("actions") {
        None => false,
        Some(Value::Bool(v)) => *v,
        Some(_) => return Err(bad("assistant.actions must be true or false.".into())),
    };
    Ok(Assistant {
        name,
        instruction,
        suggestions,
        actions,
    })
}

fn local_origin(text: &str) -> bool {
    let Some(rest) = text
        .strip_prefix("http://localhost:")
        .or_else(|| text.strip_prefix("http://127.0.0.1:"))
    else {
        return false;
    };
    !rest.is_empty()
        && rest.len() <= 5
        && rest.bytes().all(|b| b.is_ascii_digit())
        && rest.parse::<u16>().is_ok_and(|p| p > 0)
}

fn valid_origin(text: &str) -> bool {
    if local_origin(text) {
        return true;
    }
    let Some(rest) = text.strip_prefix("https://") else {
        return false;
    };
    if rest.is_empty() || rest.len() > 200 || rest.ends_with('/') {
        return false;
    }
    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return false;
    }
    let host = rest;
    if host.starts_with('-')
        || host.ends_with('-')
        || host.contains("..")
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
    {
        return false;
    }
    let name = host.split(':').next().unwrap_or("");
    name.contains('.') && !name.starts_with('.') && !name.ends_with('.')
}

fn parse_embed(value: &Value) -> Outcome<Embed> {
    let map = object(value, "embed", "origins")?;
    let Some(list) = map.get("origins").and_then(Value::as_array) else {
        return Err(bad(
            "embed.origins must be a list of up to 5 https origins.".into(),
        ));
    };
    if list.len() > MAX_ORIGINS {
        return Err(bad(format!(
            "embed.origins allows at most {MAX_ORIGINS} origins."
        )));
    }
    let mut origins = Vec::new();
    for item in list {
        let Some(text) = item.as_str() else {
            return Err(bad(
                "embed.origins items must be exact https origins, for example \"https://example.com\"."
                    .into(),
            ));
        };
        if !valid_origin(text) {
            return Err(bad(format!(
                "embed.origins item \"{}\" must be an exact https origin, for example \"https://example.com\". Local http origins need a port.",
                text.chars().take(80).collect::<String>()
            )));
        }
        if !origins.iter().any(|o: &String| o == text) {
            origins.push(text.to_owned());
        }
    }
    Ok(Embed { origins })
}

/// Remove the first `<script ... id="untl-app">...</script>` block and return its body.
fn take_block(text: &str, open: &str, _id: &str) -> Option<(String, String)> {
    let start = text.find(open)?;
    let after = start + open.len();
    let end_rel = text[after..].find("</script>")?;
    let body = text[after..after + end_rel].to_owned();
    let mut rest = String::with_capacity(text.len());
    rest.push_str(&text[..start]);
    rest.push_str(&text[after + end_rel + "</script>".len()..]);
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
    let Some((rest, body)) = take_block(&html, APP_OPEN, "untl-app") else {
        return Ok(Parts {
            title: doc_title(&html),
            html,
            server,
            steps: json!([]),
            ai_limit: crate::steps::DEFAULT_AI_LIMIT,
            theme: None,
            assistant: None,
            embed: None,
        });
    };
    html = rest;
    let value = json_value(&body)?;
    let Some(map) = value.as_object() else {
        return Err(bad(
            "The untl-app block must be a JSON object with untl and title.".into(),
        ));
    };
    const ALLOWED: &str = "untl, title, theme, steps, aiLimit, assistant, embed";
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
    let assistant = match map.get("assistant") {
        None | Some(Value::Null) => None,
        Some(v) => Some(parse_assistant(v)?),
    };
    let embed = match map.get("embed") {
        None | Some(Value::Null) => None,
        Some(v) => Some(parse_embed(v)?),
    };
    Ok(Parts {
        title,
        html,
        server,
        steps,
        ai_limit,
        theme,
        assistant,
        embed,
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
    if let Some(start) = lower.find("<head") {
        if let Some(gt) = lower[start..].find('>') {
            let at = start + gt + 1;
            let mut out = String::with_capacity(html.len() + block.len());
            out.push_str(&html[..at]);
            out.push_str(block);
            out.push_str(&html[at..]);
            return out;
        }
    }
    if let Some(start) = lower.find("<!doctype html>") {
        let at = start + "<!doctype html>".len();
        return format!("{}<head>{block}</head>{}", &html[..at], &html[at..]);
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
    format!("{html}\n{block}")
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
        settings.insert("assistant".into(), json!(assistant));
    }
    if let Some(embed) = &parts.embed {
        settings.insert("embed".into(), json!(embed));
    }
    let pretty = serde_json::to_string_pretty(&Value::Object(settings))
        .unwrap_or_else(|_| "{}".into());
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

/// Convert a stored app (html + optional server + settings) into one file.
#[allow(dead_code)]
pub fn from_app(
    title: &str,
    html: &str,
    server: &str,
    steps: &Value,
    ai_limit: i64,
    theme: Option<Theme>,
    assistant: Option<Assistant>,
    embed: Option<Embed>,
) -> String {
    let steps = crate::steps::parse_optional(Some(steps))
        .map(|list| crate::steps::steps_to_value(&list))
        .unwrap_or_else(|_| json!([]));
    write(&Parts {
        title: title.chars().take(MAX_TITLE).collect(),
        html: strip_blocks(html),
        server: server.to_owned(),
        steps,
        ai_limit: if crate::steps::AI_LIMITS.contains(&ai_limit) {
            ai_limit
        } else {
            crate::steps::DEFAULT_AI_LIMIT
        },
        theme,
        assistant,
        embed,
    })
}

/// Remove settings and server blocks from existing HTML so a rewritten file
/// never contains two of them.
pub fn strip_blocks(html: &str) -> String {
    let mut text = html.to_owned();
    for (open, _) in [(APP_OPEN, "untl-app"), (SERVER_OPEN, "untl-server")] {
        while let Some((rest, _)) = take_block(&text, open, "") {
            text = rest;
        }
    }
    text
}
