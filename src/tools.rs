//! Tools an app may use: feeds the host fills by itself, read tools that run
//! just before a step's model call, and write actions the owner allows.
//! This file holds the tool table and the strict app file schema for them.
use crate::api::{Error, Outcome};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub const MAX_FEEDS: usize = 3;
pub const MAX_USES: usize = 3;
pub const MAX_ACTIONS: usize = 4;
pub const MIN_EVERY: i64 = 60;
pub const MAX_EVERY: i64 = 3600;
pub const DEFAULT_EVERY: i64 = 300;
const MAX_LITERAL: usize = 2000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Feed,
    Read,
    Write,
}

pub struct Tool {
    pub name: &'static str,
    pub kind: Kind,
    pub params: &'static [&'static str],
    /// Parameters a use may leave out.
    pub optional: &'static [&'static str],
    pub gives: &'static [&'static str],
}

pub const TOOLS: &[Tool] = &[
    Tool {
        name: "github.pulls",
        kind: Kind::Feed,
        params: &[],
        optional: &[],
        gives: &[
            "number", "title", "author", "url", "branch", "draft", "updated_at", "head_sha",
            "additions", "deletions", "changed_files", "labels", "review_requested", "mentioned",
        ],
    },
    Tool {
        name: "github.issues",
        kind: Kind::Feed,
        params: &[],
        optional: &[],
        gives: &["number", "title", "author", "url", "body", "labels", "updated_at"],
    },
    Tool {
        name: "github.pull",
        kind: Kind::Read,
        params: &["number"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "notes.read",
        kind: Kind::Read,
        params: &[],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "list.rows",
        kind: Kind::Read,
        params: &["list"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "slack.messages",
        kind: Kind::Read,
        params: &["query"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "github.review",
        kind: Kind::Write,
        params: &["number", "verdict", "body"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "github.comment",
        kind: Kind::Write,
        params: &["number", "body"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "slack.post",
        kind: Kind::Write,
        params: &["text"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "postgres.query",
        kind: Kind::Feed,
        params: &["sql"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &["*"],
    },
    Tool {
        name: "postgres.read",
        kind: Kind::Read,
        params: &["sql"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &[],
    },
    Tool {
        name: "postgres.write",
        kind: Kind::Write,
        params: &["sql"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &[],
    },
    Tool {
        name: "http.fetch",
        kind: Kind::Feed,
        params: &["endpoint"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &["*"],
    },
    Tool {
        name: "http.read",
        kind: Kind::Read,
        params: &["endpoint"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &[],
    },
    Tool {
        name: "http.send",
        kind: Kind::Write,
        params: &["endpoint"],
        optional: &["arg1", "arg2", "arg3", "arg4"],
        gives: &[],
    },
    Tool {
        name: "jira.issues",
        kind: Kind::Feed,
        params: &["jql"],
        optional: &[],
        gives: &["key", "id", "summary", "status", "assignee", "reporter", "priority", "issue_type", "labels", "created", "updated", "url"],
    },
    Tool {
        name: "jira.create",
        kind: Kind::Write,
        params: &["project", "summary", "description"],
        optional: &["issuetype"],
        gives: &[],
    },
    Tool {
        name: "jira.comment",
        kind: Kind::Write,
        params: &["issue", "body"],
        optional: &[],
        gives: &[],
    },
    Tool {
        name: "jira.transition",
        kind: Kind::Write,
        params: &["issue", "transition"],
        optional: &[],
        gives: &[],
    },
];

pub fn tool(name: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.name == name)
}

/// Where a parameter value comes from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// A record field, filled by a feed or by the page.
    Field(String),
    /// An output of a step: `step.output`.
    Output(String, String),
    /// A fixed value the owner wrote: `=text`.
    Literal(String),
}

impl Source {
    fn to_value(&self) -> Value {
        match self {
            Source::Field(f) => json!(f),
            Source::Output(s, o) => json!(format!("{s}.{o}")),
            Source::Literal(l) => json!(format!("={l}")),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Use {
    pub tool: String,
    pub with: BTreeMap<String, Source>,
}

impl Use {
    pub fn to_value(&self) -> Value {
        json!({"tool": self.tool, "with": with_value(&self.with)})
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Feed {
    pub name: String,
    pub label: String,
    pub tool: String,
    /// Fixed values a connector feed sends, such as a SQL query or JQL.
    pub with: BTreeMap<String, Source>,
    pub key: Option<String>,
    pub every: i64,
}

impl Feed {
    pub fn to_value(&self) -> Value {
        let mut v = json!({"name": self.name, "label": self.label, "tool": self.tool, "with": with_value(&self.with), "every": self.every});
        if let Some(key) = &self.key {
            v["key"] = json!(key);
        }
        v
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Action {
    pub name: String,
    pub label: String,
    pub tool: String,
    pub with: BTreeMap<String, Source>,
    pub auto: bool,
}

impl Action {
    pub fn to_value(&self) -> Value {
        json!({
            "name": self.name, "label": self.label, "tool": self.tool,
            "with": with_value(&self.with), "mode": if self.auto { "auto" } else { "ask" },
        })
    }
}

fn with_value(with: &BTreeMap<String, Source>) -> Value {
    Value::Object(with.iter().map(|(k, v)| (k.clone(), v.to_value())).collect())
}

fn bad(message: &'static str) -> Error {
    Error::bad(message)
}

fn ident(s: &str, max: usize) -> bool {
    let mut bytes = s.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z'))
        && s.len() <= max
        && bytes.all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

fn field_name(s: &str) -> bool {
    !s.is_empty() && s.chars().count() <= 64 && s.trim() == s && !s.chars().any(|c| c.is_control())
}

fn keys_only(obj: &Map<String, Value>, allowed: &[&str], message: &'static str) -> Outcome<()> {
    if obj.keys().any(|k| !allowed.contains(&k.as_str())) {
        return Err(bad(message));
    }
    Ok(())
}

fn label_of(obj: &Map<String, Value>, message: &'static str) -> Outcome<String> {
    obj.get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 40)
        .map(str::to_string)
        .ok_or_else(|| bad(message))
}

/// The verdict words a review may carry, from any spelling the owner used.
pub fn verdict_word(text: &str) -> Option<&'static str> {
    match text.trim().to_ascii_lowercase().replace([' ', '-'], "_").as_str() {
        "approve" | "approved" | "lgtm" => Some("APPROVE"),
        "request_changes" | "changes_requested" | "changes" => Some("REQUEST_CHANGES"),
        "comment" => Some("COMMENT"),
        _ => None,
    }
}

/// Parse `with`. `outputs` lists the step outputs that may be read.
fn parse_with(
    value: Option<&Value>,
    tool: &Tool,
    outputs: &[(String, BTreeMap<String, crate::steps::Spec>)],
) -> Outcome<BTreeMap<String, Source>> {
    let empty = Map::new();
    let obj = match value {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(map)) => map,
        Some(_) => return Err(bad("A tool's with must be an object.")),
    };
    let mut out = BTreeMap::new();
    for (param, raw) in obj {
        if !tool.params.contains(&param.as_str()) && !tool.optional.contains(&param.as_str()) {
            return Err(bad("A tool's with names a parameter the tool does not take."));
        }
        let text = raw.as_str().ok_or_else(|| bad("A tool parameter must be a field name, step.output or =text."))?;
        let source = if let Some(literal) = text.strip_prefix('=') {
            if literal.chars().count() > MAX_LITERAL || literal.chars().any(|c| c.is_control()) {
                return Err(bad("A fixed tool value must be at most 200 plain characters."));
            }
            Source::Literal(literal.to_string())
        } else if let Some((step, output)) = text.split_once('.') {
            let found = outputs
                .iter()
                .find(|(s, _)| s == step)
                .is_some_and(|(_, o)| o.contains_key(output));
            if !found {
                return Err(bad("A tool parameter reads a step output that does not exist."));
            }
            Source::Output(step.to_string(), output.to_string())
        } else if field_name(text) {
            Source::Field(text.to_string())
        } else {
            return Err(bad("A tool parameter must be a field name, step.output or =text."));
        };
        out.insert(param.clone(), source);
    }
    for param in tool.params {
        if !out.contains_key(*param) {
            return Err(bad("A tool is missing a parameter in with."));
        }
    }
    // Optional arguments run from arg1 upward with no gaps.
    for i in 2..=4 {
        if out.contains_key(&format!("arg{i}")) && !out.contains_key(&format!("arg{}", i - 1)) {
            return Err(bad("Tool arguments must run from arg1 upward with no gaps."));
        }
    }
    // SQL, endpoint names and JQL are fixed text the owner approved, never a
    // record field or model output.
    for param in ["sql", "endpoint", "jql"] {
        if let Some(source) = out.get(param)
            && !matches!(source, Source::Literal(_))
        {
            return Err(bad("A query, endpoint or JQL value must be fixed text starting with =."));
        }
    }
    // The pull request number always comes from the record, never from the model or a fixed value.
    if let Some(source) = out.get("number")
        && !matches!(source, Source::Field(_))
    {
        return Err(bad("A pull request number must come from a record field."));
    }
    // A verdict is a fixed word or a step output whose every option is a verdict.
    if let Some(source) = out.get("verdict") {
        let ok = match source {
            Source::Literal(l) => verdict_word(l).is_some(),
            Source::Output(step, output) => outputs
                .iter()
                .find(|(s, _)| s == step)
                .and_then(|(_, o)| o.get(output))
                .is_some_and(|spec| match spec {
                    crate::steps::Spec::Enum(options) => options.iter().all(|o| verdict_word(o).is_some()),
                    _ => false,
                }),
            Source::Field(_) => false,
        };
        if !ok {
            return Err(bad("A review verdict must be approve, request_changes or comment, fixed or from a step's list of options."));
        }
    }
    Ok(out)
}

/// Parse a step's `use` list. Only read tools; record fields, earlier step outputs or fixed values.
pub fn parse_uses(
    value: Option<&Value>,
    earlier: &[(String, BTreeMap<String, crate::steps::Spec>)],
) -> Outcome<Vec<Use>> {
    let items = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(bad("A step's use must be a list of at most 3 tools.")),
    };
    if items.len() > MAX_USES {
        return Err(bad("A step can use at most 3 tools."));
    }
    let mut out = Vec::new();
    for item in items {
        let obj = item.as_object().ok_or_else(|| bad("Each tool a step uses must be an object."))?;
        keys_only(obj, &["tool", "with"], "A tool a step uses has an unknown field.")?;
        let name = obj.get("tool").and_then(Value::as_str).unwrap_or("");
        let tool = tool(name)
            .filter(|t| t.kind == Kind::Read)
            .ok_or_else(|| bad("A step can only use read tools: github.pull, notes.read, list.rows, slack.messages, postgres.read, http.read."))?;
        let with = parse_with(obj.get("with"), tool, earlier)?;
        if out.iter().any(|u: &Use| u.tool == tool.name && u.with == with) {
            return Err(bad("A step uses the same tool twice."));
        }
        out.push(Use { tool: tool.name.to_string(), with });
    }
    Ok(out)
}

pub fn parse_feeds(value: Option<&Value>) -> Outcome<Vec<Feed>> {
    let items = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(bad("feeds must be a list of at most 3 feeds.")),
    };
    if items.len() > MAX_FEEDS {
        return Err(bad("An app can have at most 3 feeds."));
    }
    let mut out: Vec<Feed> = Vec::new();
    for item in items {
        let obj = item.as_object().ok_or_else(|| bad("Each feed must be an object."))?;
        keys_only(obj, &["name", "label", "tool", "with", "key", "every"], "A feed has an unknown field.")?;
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| ident(s, 24))
            .ok_or_else(|| bad("A feed name must be lowercase letters, digits or underscores."))?
            .to_string();
        if out.iter().any(|f| f.name == name) {
            return Err(bad("Feed names must be unique."));
        }
        let label = label_of(obj, "A feed label must be 1 to 40 characters.")?;
        let tool_name = obj.get("tool").and_then(Value::as_str).unwrap_or("");
        let tool = tool(tool_name)
            .filter(|t| t.kind == Kind::Feed)
            .ok_or_else(|| bad("A feed tool must be github.pulls, github.issues, postgres.query, http.fetch or jira.issues."))?;
        let with = parse_with(obj.get("with"), tool, &[])?;
        // A feed has no record behind it, so every value it sends is fixed text.
        if with.values().any(|source| !matches!(source, Source::Literal(_))) {
            return Err(bad("A feed's with values must be fixed text starting with =."));
        }
        let key = match obj.get("key") {
            None | Some(Value::Null) => None,
            Some(Value::String(k)) if tool.gives.contains(&"*") && ident(k, 64) => Some(k.clone()),
            Some(Value::String(k)) if tool.gives.contains(&k.as_str()) => Some(k.clone()),
            Some(_) => return Err(bad("A feed key must be a field the feed gives, such as number.")),
        };
        let every = match obj.get("every") {
            None | Some(Value::Null) => DEFAULT_EVERY,
            Some(v) => v
                .as_i64()
                .filter(|n| (MIN_EVERY..=MAX_EVERY).contains(n))
                .ok_or_else(|| bad("A feed's every must be 60 to 3600 seconds."))?,
        };
        out.push(Feed { name, label, tool: tool.name.to_string(), with, key, every });
    }
    Ok(out)
}

/// Parse actions against the app's parsed steps.
pub fn parse_actions(value: Option<&Value>, steps: &[crate::steps::Step]) -> Outcome<Vec<Action>> {
    let items = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(bad("actions must be a list of at most 4 actions.")),
    };
    if items.len() > MAX_ACTIONS {
        return Err(bad("An app can have at most 4 actions."));
    }
    let outputs: Vec<(String, BTreeMap<String, crate::steps::Spec>)> =
        steps.iter().map(|s| (s.name.clone(), s.output.clone())).collect();
    let mut out: Vec<Action> = Vec::new();
    for item in items {
        let obj = item.as_object().ok_or_else(|| bad("Each action must be an object."))?;
        keys_only(obj, &["name", "label", "tool", "with", "mode"], "An action has an unknown field.")?;
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| ident(s, 24))
            .ok_or_else(|| bad("An action name must be lowercase letters, digits or underscores."))?
            .to_string();
        if out.iter().any(|a| a.name == name) {
            return Err(bad("Action names must be unique."));
        }
        let label = label_of(obj, "An action label must be 1 to 40 characters.")?;
        let tool_name = obj.get("tool").and_then(Value::as_str).unwrap_or("");
        let tool = tool(tool_name)
            .filter(|t| t.kind == Kind::Write)
            .ok_or_else(|| bad("An action tool must be github.review, github.comment, slack.post, postgres.write, http.send, jira.create, jira.comment or jira.transition."))?;
        let with = parse_with(obj.get("with"), tool, &outputs)?;
        let auto = match obj.get("mode").map(|m| m.as_str()) {
            None | Some(Some("ask")) => false,
            Some(Some("auto")) if connector_write(tool.name) => return Err(bad(CONNECTOR_AUTO)),
            Some(Some("auto")) => true,
            _ => return Err(bad("An action mode must be ask or auto.")),
        };
        out.push(Action { name, label, tool: tool.name.to_string(), with, auto });
    }
    Ok(out)
}

/// Writes to the company's own database, API or Jira. They always wait for
/// the owner's confirm: never mode auto.
pub fn connector_write(tool: &str) -> bool {
    matches!(tool, "postgres.write" | "http.send" | "jira.create" | "jira.comment" | "jira.transition")
}

/// Reads of the company's own systems in a step. Only the app's owner (or the
/// server itself) runs them; a guest's step that uses one is refused.
pub fn connector_read(tool: &str) -> bool {
    matches!(tool, "postgres.read" | "http.read") || (tool.starts_with("jira.") && self::tool(tool).is_some_and(|t| t.kind == Kind::Read))
}

pub const CONNECTOR_AUTO: &str = "Database, API and Jira actions always wait for the owner's confirm. Use mode ask.";

pub fn feeds_to_value(feeds: &[Feed]) -> Value {
    Value::Array(feeds.iter().map(Feed::to_value).collect())
}

pub fn actions_to_value(actions: &[Action]) -> Value {
    Value::Array(actions.iter().map(Action::to_value).collect())
}

/// Check and normalise the feeds and actions of an app file against its steps.
pub fn canonical(feeds: Option<&Value>, actions: Option<&Value>, steps: &Value) -> Outcome<(Value, Value)> {
    let parsed_steps = crate::steps::parse_optional(Some(steps))?;
    let feeds = parse_feeds(feeds)?;
    let actions = parse_actions(actions, &parsed_steps)?;
    Ok((feeds_to_value(&feeds), actions_to_value(&actions)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn review_steps() -> Value {
        json!([{
            "name": "review", "label": "Review", "kind": "record", "auto": true,
            "use": [
                {"tool": "github.pull", "with": {"number": "number"}},
                {"tool": "notes.read", "with": {}},
                {"tool": "slack.messages", "with": {"query": "title"}}
            ],
            "instruction": "Review the pull request.",
            "input": ["number", "title"],
            "output": {"verdict": ["approve", "request_changes"], "summary": "text", "comment": "long", "customers": "text"}
        }])
    }

    #[test]
    fn contract_example_parses_and_round_trips() {
        let feeds = json!([{"name":"pulls","label":"Open pull requests","tool":"github.pulls","with":{},"key":"number","every":120}]);
        let actions = json!([{"name":"post_review","label":"Post review","tool":"github.review",
            "with":{"number":"number","verdict":"review.verdict","body":"review.comment"},"mode":"ask"}]);
        let (f, a) = canonical(Some(&feeds), Some(&actions), &review_steps()).unwrap();
        assert_eq!(f, feeds);
        assert_eq!(a, actions);
        let (f2, a2) = canonical(Some(&f), Some(&a), &review_steps()).unwrap();
        assert_eq!((f2, a2), (f, a));
    }

    #[test]
    fn targets_and_verdicts_cannot_come_from_the_model() {
        let steps = review_steps();
        let model_number = json!([{"name":"post","label":"Post","tool":"github.review",
            "with":{"number":"review.summary","verdict":"review.verdict","body":"review.comment"}}]);
        assert!(canonical(None, Some(&model_number), &steps).is_err());
        let free_verdict = json!([{"name":"post","label":"Post","tool":"github.review",
            "with":{"number":"number","verdict":"review.summary","body":"review.comment"}}]);
        assert!(canonical(None, Some(&free_verdict), &steps).is_err());
        let field_verdict = json!([{"name":"post","label":"Post","tool":"github.review",
            "with":{"number":"number","verdict":"verdict","body":"review.comment"}}]);
        assert!(canonical(None, Some(&field_verdict), &steps).is_err());
        let repo = json!([{"name":"post","label":"Post","tool":"github.comment",
            "with":{"number":"number","body":"=hi","repo":"=evil/repo"}}]);
        assert!(canonical(None, Some(&repo), &steps).is_err());
        let read_as_action = json!([{"name":"post","label":"Post","tool":"github.pull","with":{"number":"number"}}]);
        assert!(canonical(None, Some(&read_as_action), &steps).is_err());
    }

    #[test]
    fn limits_hold() {
        let feed = json!({"name":"a","label":"A","tool":"github.pulls"});
        let mut four = vec![];
        for (i, n) in ["a", "b", "c", "d"].iter().enumerate() {
            let mut f = feed.clone();
            f["name"] = json!(n);
            f["every"] = json!(60 + i);
            four.push(f);
        }
        assert!(parse_feeds(Some(&json!(four))).is_err());
        assert!(parse_feeds(Some(&json!([{"name":"a","label":"A","tool":"github.pulls","every":30}]))).is_err());
        assert!(parse_feeds(Some(&json!([{"name":"a","label":"A","tool":"github.pull"}]))).is_err());
        assert_eq!(parse_feeds(Some(&json!([feed]))).unwrap()[0].every, DEFAULT_EVERY);
    }

    #[test]
    fn connector_tools_parse_with_fixed_sql_and_literal_args() {
        let steps = json!([{
            "name": "note", "label": "Note", "kind": "record", "auto": false,
            "use": [{"tool": "postgres.read", "with": {"sql": "=SELECT note FROM customers WHERE id = $1", "arg1": "customer_id"}}],
            "instruction": "Read the note.", "input": ["customer_id"],
            "output": {"summary": "text"}
        }]);
        let parsed = crate::steps::parse_optional(Some(&steps)).unwrap();
        assert_eq!(parsed[0].uses.len(), 1);
        // A query that is not fixed text is refused, and so is a wrong arg name.
        let bad_sql = json!([{"name": "n", "label": "N", "kind": "record", "auto": false,
            "use": [{"tool": "postgres.read", "with": {"sql": "some_field"}}],
            "instruction": "Read.", "input": ["x"], "output": {"s": "text"}}]);
        assert!(crate::steps::parse_optional(Some(&bad_sql)).is_err());
        let bad_arg = json!([{"name": "n", "label": "N", "kind": "record", "auto": false,
            "use": [{"tool": "http.read", "with": {"endpoint": "=orders", "arg9": "x"}}],
            "instruction": "Read.", "input": ["x"], "output": {"s": "text"}}]);
        assert!(crate::steps::parse_optional(Some(&bad_arg)).is_err());

        // A SQL feed: fixed query, fixed args, any column as the key.
        let feeds = json!([{"name":"top","label":"Top customers","tool":"postgres.query",
            "with":{"sql":"=SELECT name, sum(total) AS revenue FROM orders WHERE created_at >= $1 GROUP BY name ORDER BY revenue DESC", "arg1":"=2026-12-01"},
            "key":"name", "every":300}]);
        let parsed = parse_feeds(Some(&feeds)).unwrap();
        assert_eq!(parsed[0].key.as_deref(), Some("name"));
        assert!(parse_feeds(Some(&json!([{"name":"top","label":"Top","tool":"postgres.query",
            "with":{"sql":"=SELECT 1"}}]))).is_ok());
        // A feed that reads a record field is refused: there is no record yet.
        let field_feed = json!([{"name":"top","label":"Top","tool":"postgres.query",
            "with":{"sql":"=SELECT 1", "arg1":"customer_id"}}]);
        assert!(parse_feeds(Some(&field_feed)).is_err());
        // A write action names its SQL and can take record fields as arguments.
        let actions = json!([
            {"name":"save_note","label":"Save note","tool":"postgres.write",
             "with":{"sql":"=INSERT INTO notes (customer, note) VALUES ($1, $2)", "arg1":"customer", "arg2":"note.summary"}, "mode":"ask"},
            {"name":"file_it","label":"File it","tool":"jira.create",
             "with":{"project":"=SUP", "summary":"note.summary", "description":"note.summary", "issuetype":"=Task"}},
            {"name":"comment","label":"Comment","tool":"jira.comment","with":{"issue":"issue", "body":"note.summary"}},
            {"name":"close","label":"Close","tool":"jira.transition","with":{"issue":"issue", "transition":"=Done"}}
        ]);
        let steps_all = json!([{
            "name": "note", "label": "Note", "kind": "record", "auto": false,
            "instruction": "Read it.", "input": ["customer", "issue"],
            "output": {"summary": "text"}
        }]);
        let parsed = parse_actions(Some(&actions), &crate::steps::parse_optional(Some(&steps_all)).unwrap()).unwrap();
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[1].with.get("project").and_then(|s| match s { Source::Literal(l) => Some(l.as_str()), _ => None }), Some("SUP"));
        let http_action = json!([{"name":"flag","label":"Flag","tool":"http.send","with":{"endpoint":"=flag", "arg1":"customer", "arg2":"note.summary"}}]);
        assert!(parse_actions(Some(&http_action), &crate::steps::parse_optional(Some(&steps_all)).unwrap()).is_ok());
        // Reading through a write tool, or writing through a read tool, is refused.
        let read_tool = json!([{"name":"x","label":"X","tool":"postgres.read","with":{"sql":"=SELECT 1"}}]);
        assert!(parse_actions(Some(&read_tool), &[]).is_err());
        let jira_feed = json!([{"name":"sup","label":"Support","tool":"jira.issues","with":{"jql":"=project = SUP AND status != Done"},"key":"key"}]);
        assert!(parse_feeds(Some(&jira_feed)).is_ok());
        let jql_from_field = json!([{"name":"sup","label":"Support","tool":"jira.issues","with":{"jql":"query"}}]);
        assert!(parse_feeds(Some(&jql_from_field)).is_err());
    }

    #[test]
    fn database_api_and_jira_writes_never_run_by_themselves() {
        let steps = crate::steps::parse_optional(Some(&json!([{
            "name": "note", "label": "Note", "kind": "record", "auto": false,
            "instruction": "Read it.", "input": ["customer", "issue"], "output": {"summary": "text"}
        }]))).unwrap();
        for (tool, with) in [
            ("postgres.write", json!({"sql": "=DELETE FROM t WHERE id = $1", "arg1": "customer"})),
            ("http.send", json!({"endpoint": "=flag", "arg1": "customer"})),
            ("jira.create", json!({"project": "=SUP", "summary": "note.summary", "description": "note.summary"})),
            ("jira.comment", json!({"issue": "issue", "body": "note.summary"})),
            ("jira.transition", json!({"issue": "issue", "transition": "=Done"})),
        ] {
            let action = json!([{"name": "w", "label": "W", "tool": tool, "with": with, "mode": "auto"}]);
            let err = parse_actions(Some(&action), &steps).unwrap_err();
            assert_eq!(err.message(), CONNECTOR_AUTO, "{tool}");
        }
    }
}
