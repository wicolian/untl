//! Files made from the app's own settings, so the project reads like a normal
//! Vite app: `src/data/bindings.ts` (typed access to the map objects and app
//! tables the app reads) and `src/actions.ts` (one typed wrapper per named
//! action). They are written again on every saved version and never by hand,
//! unless someone replaced them with their own file (no header).
use super::files::Files;
use serde_json::Value;
use std::collections::BTreeSet;

pub const BINDINGS: &str = "src/data/bindings.ts";
pub const ACTIONS: &str = "src/actions.ts";
const HEADER: &str = "// Made by Untl from src/untl.json and the app's code. Edits here are replaced on the next save.";

/// True when the file at `path` is Untl's own and will be written again.
pub fn generated(files: &Files, path: &str) -> bool {
    (path == BINDINGS || path == ACTIONS)
        && files.get(path).is_none_or(|text| text.starts_with(HEADER))
}

/// Why the agent must not edit `path`, when Untl regenerates it on every build.
pub fn locked_note(files: &Files, path: &str) -> Option<String> {
    if (path == BINDINGS || path == ACTIONS) && generated(files, path) {
        return Some(format!(
            "{path} is made by Untl from src/untl.json on every build. Change src/untl.json or the code that imports it instead; edits to {path} are replaced."
        ));
    }
    None
}

fn settings(files: &Files) -> Value {
    files
        .get("src/untl.json")
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or(Value::Null)
}

/// Restore generated TypeScript on read without changing a saved manifest.
pub fn restore(files: &mut Files) {
    generate(files, &settings(files));
}

/// Update the source declarations before the sandbox and version save.
pub fn add(files: &mut Files) {
    let mut settings = settings(files);
    let original = settings.clone();
    super::declarations::sync(files, &mut settings);
    if settings != original {
        files.insert("src/untl.json".into(), serde_json::to_string_pretty(&settings).unwrap());
    }
    generate(files, &settings);
}

fn generate(files: &mut Files, settings: &Value) {
    let bindings = bindings(files, settings);
    let actions = actions(settings);
    for (path, text) in [(BINDINGS, bindings), (ACTIONS, actions)] {
        if generated(files, path) {
            files.insert(path.to_owned(), text);
        }
    }
}

fn camel(name: &str, upper: bool) -> String {
    let mut out = String::new();
    let mut up = upper;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(if up { c.to_ascii_uppercase() } else { c });
            up = false;
        } else {
            up = !out.is_empty() || upper;
        }
    }
    if out.is_empty() || out.starts_with(|c: char| c.is_ascii_digit()) {
        out.insert(0, if upper { 'T' } else { '_' });
    }
    const RESERVED: [&str; 45] = [
        "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do",
        "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "implements", "import",
        "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public",
        "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while",
        "with",
    ];
    const IMPORTS: [&str; 10] = [
        "ActionOptions", "Row", "TableRow", "act", "call", "dataset", "readTable", "useTable", "yield", "arguments",
    ];
    if RESERVED.contains(&out.as_str()) || IMPORTS.contains(&out.as_str()) {
        out.push('_');
    }
    out
}

fn quote(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

/// Comment text without anything that could close the comment.
fn comment(text: &str) -> String {
    text.replace("*/", "* /").replace(['\n', '\r'], " ")
}

/// The map objects the code reads with dataset("Name").
fn dataset_names(files: &Files) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for (path, text) in files {
        if !(path.ends_with(".ts") || path.ends_with(".tsx")) || generated(files, path) {
            continue;
        }
        let mut rest = text.as_str();
        while let Some(at) = rest.find("dataset") {
            rest = &rest[at + "dataset".len()..];
            let mut tail = rest.trim_start();
            if tail.starts_with('<') {
                let Some(end) = tail.find('>') else { break };
                tail = tail[end + 1..].trim_start();
            }
            let Some(tail) = tail.strip_prefix('(') else { continue };
            let tail = tail.trim_start();
            let Some(q) = tail.chars().next().filter(|c| matches!(c, '"' | '\'' | '`')) else { continue };
            let body = &tail[1..];
            if let Some(end) = body.find(q) {
                let name = &body[..end];
                if !name.is_empty() && name.len() <= 80 && !name.contains(['\n', '$', '\\']) {
                    names.insert(name.to_owned());
                }
            }
        }
    }
    names
}

fn column_type(spec: &Value) -> &'static str {
    match spec["type"].as_str() {
        Some("number") => "number",
        Some("yesno") => "boolean",
        _ => "string",
    }
}

fn bindings(files: &Files, settings: &Value) -> String {
    let datasets = dataset_names(files);
    let tables = settings["tables"].as_object();
    let mut out = format!("{HEADER}\n");
    if datasets.is_empty() && tables.is_none_or(|t| t.is_empty()) {
        out.push_str("// This app reads no map objects or app tables yet.\nexport {};\n");
        return out;
    }
    let mut imports = Vec::new();
    if !datasets.is_empty() {
        imports.extend(["dataset", "type Row"]);
    }
    if tables.is_some_and(|t| !t.is_empty()) {
        imports.extend(["readTable", "useTable", "type UntlRow as _UntlRow"]);
    }
    out.push_str(&format!("import {{ {} }} from \"@/lib/untl\";\n", imports.join(", ")));
    if !datasets.is_empty() {
        out.push_str("\n/** Map objects this app reads (read only). */\nexport const datasets = {\n");
        for name in &datasets {
            out.push_str(&format!(
                "  {}: <T extends Row = Row>() => dataset<T>({}),\n",
                quote(name),
                quote(name)
            ));
        }
        out.push_str("} as const;\n");
    }
    if let Some(tables) = tables {
        for (name, table) in tables {
            let type_name = format!("{}Row", camel(name, true));
            out.push_str(&format!("\n/** One row of the app table {}. */\nexport type {type_name} = _UntlRow & {{\n", comment(name)));
            if let Some(columns) = table["columns"].as_object() {
                for (column, spec) in columns {
                    let optional = if spec["required"].as_bool() == Some(true) { "" } else { "?" };
                    out.push_str(&format!("  readonly {}{optional}: {};\n", quote(column), column_type(spec)));
                }
            }
            out.push_str("};\n");
            let fn_name = camel(name, true);
            out.push_str(&format!(
                "export const read{fn_name} = () => readTable<{type_name}>({q});\nexport const use{fn_name} = () => useTable<{type_name}>({q});\n",
                q = quote(name)
            ));
        }
    }
    out
}

fn actions(settings: &Value) -> String {
    let functions = settings["functions"].as_object().filter(|f| !f.is_empty());
    let posts = settings["actions"].as_array().into_iter().flatten()
        .filter(|a| !super::declarations::local(a));
    let mut out = format!("{HEADER}\n");
    let has_posts = posts.clone().next().is_some();
    if functions.is_none() && !has_posts {
        out.push_str("// This app has no named actions yet.\nexport {};\n");
        return out;
    }
    let mut imports = Vec::new();
    if functions.is_some() {
        imports.extend(["call", "type ActionOptions"]);
    }
    if has_posts {
        imports.push("act");
    }
    out.push_str(&format!("import {{ {} }} from \"@/lib/untl\";\n", imports.join(", ")));
    let mut used = BTreeSet::new();
    for (name, spec) in functions.into_iter().flatten() {
        let ident = camel(name, false);
        if !used.insert(ident.clone()) {
            continue;
        }
        let label = spec["label"].as_str().unwrap_or(name);
        let writes = spec["writes"]
            .as_array()
            .map(|w| w.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
            .unwrap_or_default();
        let who = match &spec["who"] {
            Value::String(s) => s.clone(),
            Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
            _ if spec["ownerOnly"].as_bool() == Some(true) => "owner".into(),
            _ => "anyone".into(),
        };
        out.push_str(&format!(
            "\n/** {}. Runs on the server. Writes: {}. Who: {}. */\nexport function {ident}<O = unknown>(input: Record<string, unknown> = {{}}, options?: ActionOptions): Promise<O> {{\n  return call<O>({}, input, options);\n}}\n",
            comment(label),
            comment(if writes.is_empty() { "nothing" } else { &writes }),
            comment(&who),
            quote(name)
        ));
    }
    for item in posts {
        let Some(name) = item["name"].as_str() else { continue };
        let ident = camel(name, false);
        if !used.insert(ident.clone()) {
            continue;
        }
        let label = item["label"].as_str().unwrap_or(name);
        out.push_str(&format!(
            "\n/** {}. The owner confirms before it is posted. */\nexport function {ident}(recordId: string) {{\n  return act({}, recordId);\n}}\n",
            comment(label),
            quote(name)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn action_names_never_clash_with_imports_or_keywords() {
        let settings = json!({
            "functions": {
                "call": {"label": "Call", "writes": ["a"], "code": "function () {}"},
                "switch": {"label": "Switch", "writes": ["a"], "code": "function () {}"}
            },
            "actions": [{"name": "act", "label": "Act"}]
        });
        let text = actions(&settings);
        assert!(text.contains("export function call_<"), "{text}");
        assert!(text.contains("export function switch_<"), "{text}");
        assert!(text.contains("export function act_("), "{text}");
        assert!(!text.contains("export function call<"), "{text}");
        assert!(!text.contains("export function switch<"), "{text}");
    }

    #[test]
    fn generated_files_cannot_be_edited_by_the_agent() {
        let mut files = Files::new();
        assert!(locked_note(&files, ACTIONS).is_some());
        add(&mut files);
        assert!(files.contains_key(ACTIONS));
        assert!(locked_note(&files, ACTIONS).unwrap().contains("src/untl.json"));
        let mut own = Files::new();
        own.insert(ACTIONS.into(), "export const mine = 1;\n".into());
        assert!(locked_note(&own, ACTIONS).is_none());
    }
}
