//! Template-first starters for the project builder. A prompt that matches a
//! proven POC shape starts from a working React project (screens, kit
//! components, app table and a labelled action) shaped like the bound map
//! objects, so the agent tweaks real files instead of writing from scratch.
use super::files::Files;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A starter picked for one fresh build.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Starter {
    pub id: String,
    pub title: String,
    pub files: Files,
}

struct Shape {
    id: &'static str,
    title: &'static str,
    words: &'static [&'static str],
}

const SHAPES: [Shape; 5] = [
    Shape {
        id: "dashboard",
        title: "Usage dashboard",
        words: &[
            "dashboard", "usage", "analytics", "metric", "chart", "kpi", "report", "brief", "qbr",
            "health", "risk", "alert", "expansion", "grow", "adoption", "overview", "workspace",
            "inspection", "console", "ops", "active users", "api calls",
        ],
    },
    Shape {
        id: "approval",
        title: "Discount approvals",
        words: &["approval", "approve", "discount", "sign off", "sign-off", "request", "review", "queue", "flow", "decision"],
    },
    Shape {
        id: "integration",
        title: "Jira integration preview",
        words: &["integration", "jira", "sync", "flowing into", "flow into", "mapping", "preview", "connect"],
    },
    Shape {
        id: "portal",
        title: "Partner portal",
        words: &["portal", "partner", "summit", "event", "registration", "register", "conference", "channel", "external"],
    },
    Shape {
        id: "tracker",
        title: "Renewal tracker",
        words: &[
            "tracker", "renewal", "book of accounts", "pipeline", "checklist", "onboarding",
            "board", "triage", "planner", "track", "ticket", "support", "escalation", "filter",
            "customer success", "status page",
        ],
    },
];

/// The starter ids a plan may name.
pub const IDS: [&str; 5] = ["dashboard", "approval", "integration", "portal", "tracker"];

/// The starter that fits this prompt and these bound map objects, if any.
pub fn pick(prompt: &str, metadata: &Value) -> Option<Starter> {
    let sets = parse_sets(metadata);
    if sets.is_empty() {
        return None;
    }
    let lower = prompt.to_lowercase();
    let mut best: Option<(usize, &Shape)> = None;
    for shape in &SHAPES {
        let score: usize = shape
            .words
            .iter()
            .map(|word| if lower.contains(word) { if word.contains(' ') { 2 } else { 1 } } else { 0 })
            .sum();
        if score >= 2 && best.is_none_or(|(top, _)| score > top) {
            best = Some((score, shape));
        }
    }
    let (_, shape) = best?;
    Some(build(shape, &sets))
}

/// One named starter for these bound map objects, when the id is known.
pub fn get(id: &str, metadata: &Value) -> Option<Starter> {
    let sets = parse_sets(metadata);
    if sets.is_empty() {
        return None;
    }
    let shape = SHAPES.iter().find(|s| s.id == id)?;
    Some(build(shape, &sets))
}

struct Set {
    name: String,
    fields: Vec<String>,
    key: String,
    sample: Vec<Value>,
}

fn parse_sets(metadata: &Value) -> Vec<Set> {
    metadata["datasets"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|d| {
                    let name = d["name"].as_str()?.to_owned();
                    let fields: Vec<String> = d["fields"]
                        .as_array()?
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    if fields.is_empty() {
                        return None;
                    }
                    Some(Set {
                        name,
                        fields,
                        key: d["key"].as_str().unwrap_or_default().to_owned(),
                        sample: d["sample"].as_array().cloned().unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

impl Set {
    fn has(&self, field: &str) -> bool {
        self.fields.iter().any(|f| f == field)
    }
    fn find(&self, names: &[&str]) -> Option<String> {
        names.iter().find(|n| self.has(n)).map(|n| (*n).to_owned())
    }
    fn numeric(&self, field: &str) -> bool {
        let mut seen = 0;
        for row in &self.sample {
            let value = &row[field];
            if value.is_null() {
                continue;
            }
            seen += 1;
            let ok = value.is_number()
                || value.as_str().is_some_and(|s| !s.trim().is_empty() && s.trim().parse::<f64>().is_ok());
            if !ok {
                return false;
            }
        }
        seen > 0
    }
    fn date(&self, field: &str) -> bool {
        let lower = field.to_lowercase();
        if ["date", "week", "day", "created", "updated"].iter().any(|w| lower.contains(w)) {
            return true;
        }
        self.sample.iter().any(|row| {
            row[field]
                .as_str()
                .is_some_and(|s| s.len() == 10 && s.as_bytes()[4] == b'-' && s.as_bytes()[7] == b'-')
        })
    }
    fn name_field(&self) -> String {
        self.find(&["name", "title", "subject", "company", "label"])
            .or_else(|| self.fields.iter().find(|f| !f.ends_with("_id") && !self.numeric(f)).cloned())
            .unwrap_or_else(|| self.fields[0].clone())
    }
    fn status_field(&self) -> String {
        self.find(&["status", "stage", "health", "priority", "plan", "state"]).unwrap_or_default()
    }
    fn date_field(&self) -> String {
        self.fields
            .iter()
            .find(|f| self.date(f))
            .cloned()
            .unwrap_or_default()
    }
    fn value_field(&self) -> String {
        let preferred = [
            "arr", "amount", "api_calls", "active_users", "health_score", "seats", "discount_pct",
            "revenue", "value", "total", "score", "count",
        ];
        preferred
            .iter()
            .find(|f| self.has(f) && self.numeric(f))
            .map(|f| (*f).to_owned())
            .or_else(|| self.fields.iter().find(|f| self.numeric(f)).cloned())
            .unwrap_or_default()
    }
    fn columns(&self) -> Vec<(String, bool)> {
        let mut keys: Vec<String> = Vec::new();
        let push = |k: String, keys: &mut Vec<String>| {
            if !k.is_empty() && !keys.contains(&k) {
                keys.push(k);
            }
        };
        push(self.name_field(), &mut keys);
        push(self.status_field(), &mut keys);
        push(self.value_field(), &mut keys);
        push(self.date_field(), &mut keys);
        for f in &self.fields {
            if keys.len() >= 5 {
                break;
            }
            if self.numeric(f) {
                push(f.clone(), &mut keys);
            }
        }
        for f in &self.fields {
            if keys.len() >= 5 {
                break;
            }
            push(f.clone(), &mut keys);
        }
        keys.into_iter().map(|k| {
            let right = self.numeric(&k);
            (k, right)
        }).collect()
    }
}

fn humanize(field: &str) -> String {
    let text = field.replace(['_', '-'], " ");
    let mut chars = text.chars();
    match chars.next() {
        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
        None => field.to_owned(),
    }
}

fn money_field(field: &str) -> bool {
    ["arr", "amount", "revenue", "value", "price", "mrr", "total"]
        .iter()
        .any(|w| field.to_lowercase().contains(w))
}

fn js(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_owned())
}

fn map_config(sets: &[Set]) -> String {
    let mut out = String::new();
    out.push_str("import { dataset, type Row } from \"@/lib/untl\";\n");
    out.push_str("import { average, groupCount, groupSum, sum } from \"@/lib/map\";\n\n");
    out.push_str("export const DATA: Record<string, readonly Row[]> = {\n");
    for set in sets {
        out.push_str(&format!("  {}: dataset({}),\n", js(&set.name), js(&set.name)));
    }
    out.push_str("};\n\n");

    out.push_str("export type ColumnDef = { key: string; label: string; align?: \"right\" };\n");
    out.push_str("export type ObjectDef = { name: string; label: string; nameField: string; statusField: string; dateField: string; valueField: string; columns: ColumnDef[] };\n");
    out.push_str("export const OBJECTS: ObjectDef[] = [\n");
    for set in sets {
        let cols: Vec<String> = set
            .columns()
            .into_iter()
            .map(|(key, right)| {
                if right {
                    format!("{{ key: {}, label: {}, align: \"right\" }}", js(&key), js(&humanize(&key)))
                } else {
                    format!("{{ key: {}, label: {} }}", js(&key), js(&humanize(&key)))
                }
            })
            .collect();
        out.push_str(&format!(
            "  {{ name: {}, label: {}, nameField: {}, statusField: {}, dateField: {}, valueField: {}, columns: [{}] }},\n",
            js(&set.name),
            js(&set.name),
            js(&set.name_field()),
            js(&set.status_field()),
            js(&set.date_field()),
            js(&set.value_field()),
            cols.join(", "),
        ));
    }
    out.push_str("];\n\n");

    out.push_str("export type StatDef = { label: string; value: number; format: \"money\" | \"number\" | \"int\"; hint: string };\n");
    out.push_str("export const STATS: StatDef[] = [\n");
    let mut stats: Vec<String> = Vec::new();
    for set in sets {
        if stats.len() >= 4 {
            break;
        }
        stats.push(format!(
            "  {{ label: {}, value: DATA[{}].length, format: \"int\", hint: \"Connected map rows\" }},",
            js(&set.name),
            js(&set.name)
        ));
        if stats.len() >= 4 {
            break;
        }
        let value = set.value_field();
        if !value.is_empty() {
            let (label, expr, format) = if value == "health_score" {
                (
                    format!("Avg {}", humanize(&value).to_lowercase()),
                    format!("average(DATA[{}], {})", js(&set.name), js(&value)),
                    "number",
                )
            } else {
                (
                    format!("Total {}", humanize(&value)),
                    format!("sum(DATA[{}], {})", js(&set.name), js(&value)),
                    if money_field(&value) { "money" } else { "number" },
                )
            };
            stats.push(format!(
                "  {{ label: {}, value: {}, format: {}, hint: {} }},",
                js(&label),
                expr,
                js(format),
                js(&format!("{} rows", set.name))
            ));
        }
    }
    out.push_str(&stats.join("\n"));
    out.push_str("\n];\n\n");

    // Chart: prefer Usage, then Deals, then Tickets, then the first set.
    let chart_set = sets
        .iter()
        .find(|s| s.name == "Usage")
        .or_else(|| sets.iter().find(|s| s.name == "Deals"))
        .or_else(|| sets.iter().find(|s| s.name == "Tickets"))
        .unwrap_or(&sets[0]);
    let value = chart_set.value_field();
    let date = chart_set.date_field();
    let status = chart_set.status_field();
    let (title, kind, rows, format) = if !value.is_empty() && !date.is_empty() {
        (
            format!("{} by {}", humanize(&value), date.replace('_', " ")),
            "line",
            format!("groupSum(DATA[{}], {}, {})", js(&chart_set.name), js(&date), js(&value)),
            if money_field(&value) { "money" } else { "number" },
        )
    } else if !value.is_empty() && !status.is_empty() {
        (
            format!("{} by {}", humanize(&value), status.replace('_', " ")),
            "bar",
            format!("groupSum(DATA[{}], {}, {})", js(&chart_set.name), js(&status), js(&value)),
            if money_field(&value) { "money" } else { "number" },
        )
    } else if !status.is_empty() {
        (
            format!("Rows by {}", status.replace('_', " ")),
            "bar",
            format!("groupCount(DATA[{}], {})", js(&chart_set.name), js(&status)),
            "number",
        )
    } else {
        let name = chart_set.name_field();
        (
            format!("Rows by {}", name.replace('_', " ")),
            "bar",
            format!("groupCount(DATA[{}], {})", js(&chart_set.name), js(&name)),
            "number",
        )
    };
    out.push_str("export type ChartDef = { title: string; kind: \"bar\" | \"line\"; rows: { label: string; value: number }[]; format: \"money\" | \"number\" };\n");
    out.push_str(&format!(
        "export const CHART: ChartDef = {{ title: {}, kind: {}, rows: {}, format: {} }};\n\n",
        js(&title),
        js(kind),
        rows,
        js(format)
    ));

    let approval = sets.iter().find(|s| s.name == "Deals").unwrap_or(&sets[0]);
    out.push_str("export type ApprovalDef = { source: string; nameField: string; accountField: string; discountField: string; amountField: string; threshold: number };\n");
    out.push_str(&format!(
        "export const APPROVAL: ApprovalDef = {{ source: {}, nameField: {}, accountField: {}, discountField: {}, amountField: {}, threshold: 20 }};\n\n",
        js(&approval.name),
        js(&approval.name_field()),
        js(&approval.find(&["account_id"]).unwrap_or_default()),
        js(&approval.find(&["discount_pct"]).unwrap_or_default()),
        js(&approval.find(&["amount"]).unwrap_or_default()),
    ));

    let mapping = sets.iter().find(|s| s.name == "Tickets").unwrap_or(&sets[0]);
    let key = if !mapping.key.is_empty() && mapping.has(&mapping.key) {
        mapping.key.clone()
    } else {
        mapping.fields[0].clone()
    };
    out.push_str("export type MappingDef = { source: string; keyField: string; subjectField: string; accountField: string };\n");
    out.push_str(&format!(
        "export const MAPPING: MappingDef = {{ source: {}, keyField: {}, subjectField: {}, accountField: {} }};\n",
        js(&mapping.name),
        js(&key),
        js(&mapping.name_field()),
        js(&mapping.find(&["account_id"]).unwrap_or_default()),
    ));
    out
}

fn untl_json(shape: &Shape) -> String {
    let accent = match shape.id {
        "approval" => "#1f3a5f",
        "integration" => "#4a2c6b",
        "portal" => "#7a3b1e",
        "tracker" => "#2d4a6b",
        _ => "#1c5a43",
    };
    let mut tables = serde_json::Map::new();
    let mut functions = serde_json::Map::new();
    let notes = json!({
        "notes": {
            "columns": {
                "author": {"type": "text"},
                "note": {"type": "text", "required": true}
            }
        }
    });
    let add_note = json!({
        "add_note": {"code": "function (input, db) { const note = String(input.note || '').trim(); if (!note) throw new Error('Write a note first'); const author = String(input.author || 'Team').trim() || 'Team'; return db.insert('notes', { author: author, note: note }); }"}
    });
    let mut include_notes = true;
    match shape.id {
        "approval" => {
            tables.extend(json!({
                "approvals": {
                    "columns": {
                        "deal": {"type": "text", "required": true},
                        "account": {"type": "text"},
                        "discount": {"type": "number"},
                        "amount": {"type": "number"},
                        "status": {"type": "text", "required": true},
                        "decided_by": {"type": "text"}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "request_approval": {"label": "Request approval", "writes": ["approvals"], "code": "function (input, db) { const deal = String(input.deal || '').trim(); if (!deal) throw new Error('Choose a deal'); const waiting = db.list('approvals', { where: { deal: deal, status: 'pending' } }); if (waiting.length) throw new Error('An approval for this deal is already waiting'); return db.insert('approvals', { deal: deal, account: String(input.account || ''), discount: Number(input.discount) || 0, amount: Number(input.amount) || 0, status: 'pending' }); }"},
                "decide_approval": {"label": "Approve or reject", "who": ["owner", "builder"], "writes": ["approvals"], "code": "function (input, db, ctx) { const row = db.get('approvals', String(input.id || '')); if (!row) throw new Error('Request not found'); if (row.status !== 'pending') throw new Error('This request is already decided'); const status = input.decision === 'approve' ? 'approved' : 'rejected'; return db.update('approvals', row.id, { status: status, decided_by: (ctx && ctx.user && ctx.user.email) || '' }); }"}
            }).as_object().unwrap().clone());
        }
        "portal" => {
            include_notes = false;
            tables.extend(json!({
                "registrations": {
                    "columns": {
                        "company": {"type": "text", "required": true},
                        "contact": {"type": "text", "required": true},
                        "email": {"type": "text", "required": true, "unique": true},
                        "seats": {"type": "number", "required": true}
                    },
                    "indexes": ["email"]
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "register_partner": {"code": "function (input, db) { const company = String(input.company || '').trim(); const contact = String(input.contact || '').trim(); const email = String(input.email || '').trim().toLowerCase(); const seats = Number(input.seats) || 0; if (!company || !contact || !email) throw new Error('Fill in company, contact and email'); if (seats < 1) throw new Error('Add at least one seat'); const taken = db.list('registrations', { where: { email: email } }); if (taken.length) throw new Error('This email is already registered'); return db.insert('registrations', { company: company, contact: contact, email: email, seats: seats }); }"}
            }).as_object().unwrap().clone());
        }
        _ => {}
    }
    if include_notes {
        tables.extend(notes.as_object().unwrap().clone());
        functions.extend(add_note.as_object().unwrap().clone());
    }
    let settings = json!({
        "title": shape.title,
        "steps": [],
        "theme": {"accent": accent, "background": "#f6f5f2", "surface": "#fffefa", "text": "#201f1c", "radius": 14, "font": "system"},
        "tables": Value::Object(tables),
        "functions": Value::Object(functions),
        "actions": [{
            "name": "create_jira",
            "label": "Create Jira ticket",
            "tool": "jira.create",
            "with": {"project": "=SUP", "summary": "summary", "description": "detail", "issuetype": "=Task"},
            "mode": "ask"
        }]
    });
    serde_json::to_string_pretty(&settings).unwrap_or_else(|_| "{}".to_owned())
}

fn build(shape: &Shape, sets: &[Set]) -> Starter {
    let mut files = Files::new();
    files.insert("src/lib/map.ts".into(), include_str!("starters/map.ts").into());
    files.insert("src/components/MapTable.tsx".into(), include_str!("starters/MapTable.tsx").into());
    files.insert("src/components/FollowUps.tsx".into(), include_str!("starters/FollowUps.tsx").into());
    let app = match shape.id {
        "approval" => {
            files.insert("src/components/ApprovalQueue.tsx".into(), include_str!("starters/ApprovalQueue.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppApproval.tsx")
        }
        "integration" => {
            files.insert("src/components/MappingPreview.tsx".into(), include_str!("starters/MappingPreview.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppIntegration.tsx")
        }
        "portal" => {
            files.insert("src/components/RegistrationForm.tsx".into(), include_str!("starters/RegistrationForm.tsx").into());
            include_str!("starters/AppPortal.tsx")
        }
        "tracker" => {
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppTracker.tsx")
        }
        _ => {
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppDashboard.tsx")
        }
    };
    files.insert("src/App.tsx".into(), app.into());
    files.insert("src/map-config.ts".into(), map_config(sets));
    files.insert("src/untl.json".into(), untl_json(shape));
    Starter { id: shape.id.to_owned(), title: shape.title.to_owned(), files }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_entry_compiles_into_files() {
        let meta = json!({"datasets": [{"name": "Accounts", "fields": ["account_id", "name", "arr"], "key": "account_id", "sample": [{"account_id": "a1", "name": "One", "arr": 10}]}]});
        let starter = pick("Renewal tracker for my book of accounts", &meta).unwrap();
        assert_eq!(starter.id, "tracker");
        assert!(starter.files.contains_key("src/App.tsx"));
        assert!(starter.files["src/untl.json"].contains("\"tables\""));
    }
}
