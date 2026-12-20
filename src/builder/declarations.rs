//! The project's actions list describes both local writes and connector posts.
//! Only posts go to act() and the app file. Local entries are rebuilt from the
//! implementation on every save, so editing one cannot grant access.
use super::{derived, files::Files};
use regex_lite::Regex;
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::LazyLock};

pub fn local(action: &Value) -> bool {
    matches!(
        action["source"].as_str(),
        Some("function" | "records" | "state")
    ) && action.as_object().is_some_and(|a| {
        a.keys()
            .all(|k| matches!(k.as_str(), "name" | "label" | "source"))
    })
}

fn label(name: &str, spec: &mut Value) -> String {
    if let Some(text) = spec["label"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return text.to_owned();
    }
    let mut words = name.replace('_', " ");
    words[..1].make_ascii_uppercase();
    spec["label"] = json!(words);
    words
}

pub fn sync(files: &Files, settings: &mut Value) {
    if !settings.is_object() || !(settings["actions"].is_null() || settings["actions"].is_array()) {
        return;
    }
    let mut list = settings["actions"].as_array().cloned().unwrap_or_default();
    list.retain(|a| !local(a));
    for post in &mut list {
        if post["tool"].is_string()
            && let Some(name) = post["name"]
                .as_str()
                .filter(|s| crate::tables::name_ok(s))
                .map(str::to_owned)
        {
            label(&name, post);
        }
    }
    if let Some(functions) = settings.get_mut("functions").and_then(Value::as_object_mut) {
        for (name, spec) in functions {
            if !crate::tables::name_ok(name) || !writes(spec) {
                continue;
            }
            let label = label(name, spec);
            list.push(json!({"name":name, "label":label, "source":"function"}));
        }
    }
    for (name, label, source) in bridge_writes(files) {
        list.push(json!({"name":name, "label":label, "source":source}));
    }
    if !list.is_empty() || settings["actions"].is_array() {
        settings["actions"] = Value::Array(list);
    }
}

fn writes(spec: &Value) -> bool {
    if spec["http"]["endpoint"].is_string() {
        return true;
    }
    let Some(code) = spec["code"].as_str().filter(|s| !s.trim().is_empty()) else {
        return false;
    };
    // Older functions may omit writes. An explicit empty list forbids writes.
    static MUTATION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\bdb\s*\.\s*(insert|update|delete)\s*\(").unwrap());
    !spec["writes"].as_array().is_some_and(Vec::is_empty)
        && MUTATION.is_match(&CODE_ONLY.replace_all(code, " "))
}

static CODE_ONLY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"//[^\n]*|/\*(?s:.*?)\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`"#)
        .unwrap()
});

// Simple apps use the bridge directly, without a server function. Require a
// call through the imported API or its hook binding, not just a hook read.
fn bridge_writes(files: &Files) -> BTreeSet<(&'static str, &'static str, &'static str)> {
    static IMPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\bimport\s*\{([^}]*)\}\s*from\s*["']@/lib/untl["']"#).unwrap()
    });
    static HOOK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:const|let)\s+(\{[^}]*\}|\w+)\s*=\s*(useRecords|useSharedState)\b")
            .unwrap()
    });
    static CALL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|[^\w.])(?:(\w+)\s*\.\s*)?(\w+)\s*(?:<[^>]*>)?\s*\(").unwrap()
    });
    let mut found = BTreeSet::new();
    for (path, text) in files {
        if !(path.ends_with(".tsx") || path.ends_with(".ts")) || derived::generated(files, path) {
            continue;
        }
        let imports: BTreeSet<_> = IMPORT
            .captures_iter(text)
            .flat_map(|c| c.get(1).unwrap().as_str().split(',').map(str::trim))
            .collect();
        if imports.is_empty() {
            continue;
        }
        let code = CODE_ONLY.replace_all(text, " ");
        let calls: BTreeSet<_> = CALL
            .captures_iter(&code)
            .map(|c| {
                (
                    c.get(1).map_or("", |m| m.as_str()),
                    c.get(2).unwrap().as_str(),
                )
            })
            .collect();
        let add = ("add_record", "Add a record", "records");
        let update = ("update_record", "Update a record", "records");
        let save = ("save_state", "Save changes", "state");
        for (api, method, action) in [
            ("records", "add", add),
            ("records", "update", update),
            ("patchState", "", save),
            ("saveState", "", save),
        ] {
            let call = if method.is_empty() {
                ("", api)
            } else {
                (api, method)
            };
            if imports.contains(api) && calls.contains(&call) {
                found.insert(action);
            }
        }
        for binding in HOOK.captures_iter(&code) {
            let (target, hook) = (&binding[1], &binding[2]);
            if !imports.contains(hook) {
                continue;
            }
            let methods: &[_] = if hook == "useRecords" {
                &[("add", add), ("update", update)]
            } else {
                &[("patch", save)]
            };
            for &(method, action) in methods {
                if let Some(fields) = target.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                    for field in fields.split(',').map(str::trim) {
                        let (name, alias) = field.split_once(':').unwrap_or((field, field));
                        if name.trim() == method && calls.contains(&("", alias.trim())) {
                            found.insert(action);
                        }
                    }
                } else if calls.contains(&(target, method)) {
                    found.insert(action);
                }
            }
        }
    }
    found
}
