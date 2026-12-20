//! Plain checks on the source for things a type check cannot see: buttons that
//! do nothing, calls the sandboxed page refuses, and AI steps nobody uses.
use super::files::Files;
use serde_json::Value;

const REFUSED: [(&str, &str); 11] = [
    ("fetch(", "the page has no network. Use untl.ts"),
    ("XMLHttpRequest", "the page has no network. Use untl.ts"),
    ("WebSocket(", "the page has no network. Use untl.ts"),
    ("localStorage", "browser storage is off. Save with untl.ts"),
    ("sessionStorage", "browser storage is off. Save with untl.ts"),
    ("indexedDB", "browser storage is off. Save with untl.ts"),
    ("window.untl", "use the functions of src/lib/untl.ts"),
    ("window.open(", "the page cannot open windows. Use a normal link with target=\"_blank\""),
    ("window.alert(", "dialogs are blocked. Show the text on the page"),
    ("window.confirm(", "dialogs are blocked. Ask on the page"),
    ("window.prompt(", "dialogs are blocked. Use an input on the page"),
];
const UNFINISHED: [&str; 5] = ["coming soon", "not implemented", "todo:", "lorem ipsum", "in a real app"];
const EMPTY: [&str; 6] = ["=>{}}", "=>undefined}", "=>null}", "=>void0}", "=>console.log(", "=>alert("];
const PRESSED: [&str; 4] = ["button", "Button", "DropdownMenuItem", "SidebarMenuButton"];

pub fn problems(files: &Files, steps: &Value, bound: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let code: Vec<(&String, &String)> = files
        .iter()
        .filter(|(p, _)| p.ends_with(".tsx") || p.ends_with(".ts"))
        .collect();
    for (path, text) in &code {
        for (word, why) in REFUSED {
            if let Some(at) = find_word(text, word) {
                out.push(format!("{path}:{} {word} does not work here: {why}.", line(text, at)));
            }
        }
        let lower = text.to_lowercase();
        for word in UNFINISHED {
            if let Some(at) = lower.find(word) {
                out.push(format!(
                    "{path}:{} says \"{word}\". Finish it, or take it out and tell the person in finish.cannot.",
                    line(&lower, at)
                ));
            }
        }
        out.extend(dead_buttons(path, text));
    }
    let all: String = code.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n");
    if all.contains("useSharedState(") && !all.contains("useRecords") {
        out.push("The app keeps what people add in useSharedState. Save each vote, booking, answer or entry as its own record with useRecords, so the owner gets a list of results. Keep useSharedState only for one shared setting.".into());
    }
    for step in steps.as_array().into_iter().flatten() {
        let name = step["name"].as_str().unwrap_or_default();
        if !name.is_empty() && !all.contains(name) {
            out.push(format!(
                "src/untl.json has the AI step \"{name}\" but no file shows its result. Show record.ai.{name} (or its report), or remove the step."
            ));
        }
    }
    if steps.as_array().is_none_or(Vec::is_empty)
        && [".ai[", ".ai?.", ".ai.", "records.run(", "records.report("]
            .iter()
            .any(|w| all.contains(w) && !all.contains("ai.used"))
    {
        out.push("The page reads AI results but src/untl.json has no steps. Add the step there.".into());
    }
    if !bound.is_empty() {
        for name in bound {
            let double = format!("dataset(\"{name}\")");
            let single = format!("dataset('{name}')");
            if !all.contains(&double) && !all.contains(&single) {
                out.push(format!(
                    "The app is bound to the map object \"{name}\", but no file reads it with dataset(\"{name}\"). Show its real rows instead of inventing data."
                ));
            }
        }
        if !all.contains("@/components/ui/empty") && !all.contains("<Empty") {
            out.push("The page has no empty state. Use Empty from @/components/ui/empty for the case with no rows.".into());
        }
        if !all.contains("ErrorState") && !all.contains("role=\"alert\"") {
            out.push("The page has no error state. Use ErrorState from @/kit/states, or a role=\"alert\" message next to the action.".into());
        }
        let settings: Option<Value> = files.get("src/untl.json").and_then(|t| serde_json::from_str(t).ok());
        let tables_ok = settings.as_ref().is_some_and(|s| {
            s["tables"].as_object().is_some_and(|tables| {
                !tables.is_empty()
                    && tables.values().all(|t| t["columns"].as_object().is_some_and(|c| !c.is_empty()))
            })
        });
        if !tables_ok {
            out.push("src/untl.json declares no app table with columns. Add at least one table in tables and the server function that writes it.".into());
        }
        let actions_ok = settings.as_ref().and_then(|s| s["actions"].as_array()).is_some_and(|list| {
            !list.is_empty()
                && list.iter().all(|a| {
                    a["name"].as_str().is_some_and(|s| !s.trim().is_empty())
                        && a["label"].as_str().is_some_and(|s| !s.trim().is_empty())
                })
        });
        if !actions_ok {
            out.push("src/untl.json declares no write action with a label. For a requested write, implement the server function with a label and writes. Never add an unrelated connector.".into());
        }
    }
    out.truncate(12);
    out
}

fn line(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 1
}

/// Skip longer names such as `refetch(` and text inside comments.
fn find_word(text: &str, word: &str) -> Option<usize> {
    text.match_indices(word).map(|(i, _)| i).find(|i| {
        let before = text[..*i].chars().next_back();
        let start = text[..*i].rfind('\n').map_or(0, |n| n + 1);
        !before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$' || c == '.')
            && !text[start..*i].contains("//")
    })
}

fn dead_buttons(path: &str, text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for name in PRESSED {
        let open = format!("<{name}");
        for (at, _) in text.match_indices(&open) {
            let rest = &text[at + open.len()..];
            if !rest.starts_with(|c: char| c.is_whitespace() || c == '>' || c == '/') {
                continue;
            }
            let Some(attributes) = tag(rest) else { continue };
            let squeezed: String = attributes.chars().filter(|c| !c.is_whitespace()).collect();
            let wired = ["onClick=", "onSelect=", "onPointerDown=", "asChild", "{...", "type=\"submit\""]
                .iter()
                .any(|w| squeezed.contains(w));
            let before = text[..at].trim_end();
            let opener = before.ends_with("asChild>");
            let form = before.matches("<form").count() > before.matches("</form").count()
                && !squeezed.contains("type=\"button\"");
            if EMPTY.iter().any(|e| squeezed.contains(e)) {
                out.push(format!("{path}:{} this button's handler does nothing. Make it work or remove the button.", line(text, at)));
            } else if squeezed.contains("onClick={()=>toast") {
                out.push(format!("{path}:{} this button only shows a message and does nothing else. Make it do what it says or remove it.", line(text, at)));
            } else if !wired && !opener && !form {
                out.push(format!("{path}:{} this button has no onClick and is not a submit button. Make it work or remove it.", line(text, at)));
            }
        }
    }
    out
}

/// The attributes of a JSX tag, up to its closing `>`, with braces and strings skipped.
fn tag(text: &str) -> Option<&str> {
    let (mut depth, mut quote) = (0i32, None);
    for (i, c) in text.char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'' | '`') => quote = Some(c),
            (None, '{') => depth += 1,
            (None, '}') => depth -= 1,
            (None, '>') if depth == 0 => return Some(&text[..i]),
            _ => {}
        }
    }
    None
}
