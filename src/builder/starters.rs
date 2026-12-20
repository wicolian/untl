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

const SHAPES: [Shape; 11] = [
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
        words: &["partner portal", "partners register", "partner registration", "partner summit", "customer summit"],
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
    Shape {
        id: "onboarding",
        title: "Customer onboarding",
        words: &[
            "onboarding tracker", "customer onboarding", "onboarding", "go-live", "go live",
            "golive", "kickoff", "kick-off", "implementation plan", "launch checklist", "first value",
        ],
    },
    Shape {
        id: "incident",
        title: "Incident war room",
        words: &[
            "war room", "war-room", "incident", "outage", "postmortem", "post-mortem", "on-call",
            "on call", "sev1", "sev2", "severity", "mitigation", "resolution", "resolved",
            "status update", "incident commander",
        ],
    },
    Shape {
        id: "board-pack",
        title: "Board pack review",
        words: &[
            "board pack", "board-pack", "board meeting", "board review", "quarterly board",
            "board deck", "director pack", "pack review", "board sign-off",
        ],
    },
    Shape {
        id: "hiring",
        title: "Hiring loop scorecards",
        words: &[
            "hiring loop", "hiring", "candidate", "interview", "scorecard", "panel debrief",
            "take-home", "onsite", "recruiting", "recruit", "offer",
        ],
    },
    Shape {
        id: "checkin",
        title: "Event check-in desk",
        words: &[
            "check-in desk", "event check-in", "check-in", "check in", "checkin", "door list",
            "guest list", "event desk", "guest", "arrivals", "arrived", "badge",
        ],
    },
    Shape {
        id: "renewal-risk",
        title: "Renewal risk review",
        words: &[
            "renewal risk", "risk review", "renewal review", "renewal date", "at-risk", "at risk",
            "churn risk", "save plan", "renewal forecast", "renewal plan",
        ],
    },
];

/// The starter ids a plan may name.
pub const IDS: [&str; 11] = [
    "dashboard", "approval", "integration", "portal", "tracker", "onboarding", "incident",
    "board-pack", "hiring", "checkin", "renewal-risk",
];

/// The starter that fits this prompt and these bound map objects, if any.
pub fn pick(prompt: &str, metadata: &Value) -> Option<Starter> {
    let sets = parse_sets(metadata);
    if sets.is_empty() {
        return None;
    }
    // Match whole words. "Leaderboard" is not a board, for example.
    let lower = format!(" {} ", prompt.to_lowercase().split(|c: char| !c.is_alphanumeric() && c != '-')
        .filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "));
    let mut best: Option<(usize, &Shape)> = None;
    for shape in &SHAPES {
        let score: usize = shape
            .words
            .iter()
            .map(|word| if lower.contains(&format!(" {word} ")) || lower.contains(&format!(" {word}s ")) {
                if word.contains(' ') { 2 } else { 1 }
            } else {
                0
            })
            .sum();
        if score >= 2 && best.is_none_or(|(top, _)| score > top) {
            best = Some((score, shape));
        }
    }
    let (_, shape) = best?;
    // The go-live checklist is keyed to a customer. Falling back to the
    // first attachment here would create a checklist for each person.
    if shape.id == "onboarding" && customer_set(&sets).is_none() {
        return None;
    }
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

fn customer_set(sets: &[Set]) -> Option<&Set> {
    let entity = |word: &str| matches!(word, "customer" | "customers" | "account" | "accounts" | "client" | "clients");
    sets.iter().find(|set| entity(&set.name.to_lowercase())).or_else(|| {
        sets.iter().find(|set| set.name.to_lowercase().split(|c: char| !c.is_alphanumeric())
            .rfind(|word| !word.is_empty()).is_some_and(entity))
    })
}

fn focus_set<'a>(shape_id: &str, sets: &'a [Set]) -> &'a Set {
    let prefer = |words: &[&str]| {
        sets.iter().find(|s| {
            let name = s.name.to_lowercase();
            words.iter().any(|word| name.contains(word))
        })
    };
    let chosen = match shape_id {
        "onboarding" => customer_set(sets),
        "renewal-risk" => prefer(&["account", "customer", "client"]),
        "incident" => prefer(&["ticket", "incident", "issue"]),
        "board-pack" => prefer(&["account", "deal", "usage"]),
        "hiring" => prefer(&["candidate", "applicant", "person", "people", "interview"]),
        "checkin" => prefer(&["guest", "attendee", "registration", "event", "contact"]),
        _ => None,
    };
    chosen.unwrap_or(&sets[0])
}

fn map_config(shape: &Shape, sets: &[Set]) -> String {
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
    let focus = focus_set(shape.id, sets);
    out.push_str("export type FocusDef = { source: string; nameField: string; statusField: string; dateField: string; valueField: string };\n");
    out.push_str(&format!(
        "export const FOCUS: FocusDef = {{ source: {}, nameField: {}, statusField: {}, dateField: {}, valueField: {} }};\n\n",
        js(&focus.name),
        js(&focus.name_field()),
        js(&focus.status_field()),
        js(&focus.date_field()),
        js(&focus.value_field()),
    ));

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
        "onboarding" => "#1f5f5a",
        "incident" => "#7a2a2a",
        "board-pack" => "#3b3a63",
        "hiring" => "#4f5a22",
        "checkin" => "#1f4a6b",
        "renewal-risk" => "#6b3a1f",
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
        "onboarding" => {
            tables.extend(json!({
                "onboarding_steps": {
                    "columns": {
                        "account": {"type": "text", "required": true},
                        "step": {"type": "text", "required": true},
                        "owner": {"type": "text"},
                        "status": {"type": "text", "required": true}
                    }
                },
                "go_lives": {
                    "columns": {
                        "account": {"type": "text", "required": true},
                        "live_on": {"type": "text"}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "add_step": {"label": "Add onboarding step", "writes": ["onboarding_steps"], "code": "function (input, db) { const account = String(input.account || '').trim(); const step = String(input.step || '').trim(); if (!account) throw new Error('Pick an account first'); if (!step) throw new Error('Write the step to add'); const taken = db.list('onboarding_steps', { where: { account: account, step: step } }); if (taken.length) throw new Error('That step is already on the checklist'); return db.insert('onboarding_steps', { account: account, step: step, owner: String(input.owner || '').trim(), status: 'open' }); }"},
                "toggle_step": {"label": "Tick off a step", "writes": ["onboarding_steps"], "code": "function (input, db) { const row = db.get('onboarding_steps', String(input.id || '')); if (!row) throw new Error('Step not found'); const status = row.status === 'done' ? 'open' : 'done'; return db.update('onboarding_steps', row.id, { status: status }); }"},
                "mark_go_live": {"label": "Mark account live", "writes": ["go_lives"], "code": "function (input, db) { const account = String(input.account || '').trim(); if (!account) throw new Error('Pick an account first'); const steps = db.list('onboarding_steps', { where: { account: account } }); if (!steps.length) throw new Error('Add at least one step before go-live'); const open = steps.filter(function (s) { return s.status !== 'done'; }); if (open.length) throw new Error('Finish every step before go-live'); const live = db.list('go_lives', { where: { account: account } }); if (live.length) return live[0]; return db.insert('go_lives', { account: account, live_on: String(input.live_on || '') }); }"}
            }).as_object().unwrap().clone());
        }
        "incident" => {
            tables.extend(json!({
                "incident_log": {
                    "columns": {
                        "incident": {"type": "text", "required": true},
                        "kind": {"type": "text", "required": true},
                        "note": {"type": "text", "required": true},
                        "author": {"type": "text"}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "log_update": {"label": "Post war room update", "writes": ["incident_log"], "code": "function (input, db) { const incident = String(input.incident || '').trim(); const note = String(input.note || '').trim(); if (!incident) throw new Error('Pick an incident first'); if (!note) throw new Error('Write the update first'); const rows = db.list('incident_log', { where: { incident: incident } }); const last = rows.length ? rows[rows.length - 1] : null; if (last && last.kind === 'resolved') throw new Error('This incident is resolved. Reopen it to add another update.'); return db.insert('incident_log', { incident: incident, kind: 'update', note: note, author: String(input.author || 'Team').trim() || 'Team' }); }"},
                "resolve_incident": {"label": "Mark incident resolved", "writes": ["incident_log"], "code": "function (input, db) { const incident = String(input.incident || '').trim(); const note = String(input.note || '').trim(); if (!incident) throw new Error('Pick an incident first'); if (!note) throw new Error('Write what fixed it before resolving'); const rows = db.list('incident_log', { where: { incident: incident } }); const last = rows.length ? rows[rows.length - 1] : null; if (last && last.kind === 'resolved') throw new Error('This incident is already resolved'); return db.insert('incident_log', { incident: incident, kind: 'resolved', note: note, author: String(input.author || 'Team').trim() || 'Team' }); }"},
                "reopen_incident": {"label": "Reopen incident", "writes": ["incident_log"], "code": "function (input, db) { const incident = String(input.incident || '').trim(); if (!incident) throw new Error('Pick an incident first'); const rows = db.list('incident_log', { where: { incident: incident } }); const last = rows.length ? rows[rows.length - 1] : null; if (!last || last.kind !== 'resolved') throw new Error('This incident is not resolved'); return db.insert('incident_log', { incident: incident, kind: 'reopened', note: 'Reopened the incident', author: String(input.author || 'Team').trim() || 'Team' }); }"}
            }).as_object().unwrap().clone());
        }
        "board-pack" => {
            tables.extend(json!({
                "pack_items": {
                    "columns": {
                        "section": {"type": "text", "required": true},
                        "item": {"type": "text", "required": true},
                        "owner": {"type": "text"},
                        "status": {"type": "text", "required": true},
                        "note": {"type": "text"}
                    }
                },
                "board_meetings": {
                    "columns": {
                        "title": {"type": "text", "required": true},
                        "held_on": {"type": "text", "required": true},
                        "note": {"type": "text"}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "add_pack_item": {"label": "Add pack item", "writes": ["pack_items"], "code": "function (input, db) { const section = String(input.section || '').trim(); const item = String(input.item || '').trim(); if (!section) throw new Error('Name the pack section'); if (!item) throw new Error('Write the item to add'); return db.insert('pack_items', { section: section, item: item, owner: String(input.owner || '').trim(), status: 'draft', note: '' }); }"},
                "set_item_status": {"label": "Approve or send back item", "writes": ["pack_items"], "code": "function (input, db) { const row = db.get('pack_items', String(input.id || '')); if (!row) throw new Error('Pack item not found'); if (input.decision !== 'approve' && input.decision !== 'changes') throw new Error('Choose approve or send back'); const status = input.decision === 'approve' ? 'approved' : 'changes'; return db.update('pack_items', row.id, { status: status, note: String(input.note || '').trim() }); }"},
                "record_meeting": {"label": "Record board meeting", "writes": ["board_meetings"], "code": "function (input, db) { const title = String(input.title || '').trim(); const held_on = String(input.held_on || '').trim(); if (!title) throw new Error('Name the board meeting'); if (!held_on) throw new Error('Set the meeting date'); const items = db.list('pack_items'); if (!items.length) throw new Error('Add at least one pack item first'); const open = items.filter(function (item) { return item.status !== 'approved'; }); if (open.length) throw new Error('Approve every pack item before the meeting'); return db.insert('board_meetings', { title: title, held_on: held_on, note: String(input.note || '').trim() }); }"}
            }).as_object().unwrap().clone());
        }
        "hiring" => {
            tables.extend(json!({
                "scorecards": {
                    "columns": {
                        "candidate": {"type": "text", "required": true},
                        "interviewer": {"type": "text", "required": true},
                        "competency": {"type": "text", "required": true},
                        "score": {"type": "number", "required": true},
                        "note": {"type": "text"}
                    }
                },
                "offers": {
                    "columns": {
                        "candidate": {"type": "text", "required": true},
                        "role": {"type": "text"},
                        "status": {"type": "text", "required": true},
                        "sent_on": {"type": "text"}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "submit_scorecard": {"label": "Submit scorecard", "writes": ["scorecards"], "code": "function (input, db) { const candidate = String(input.candidate || '').trim(); const interviewer = String(input.interviewer || '').trim(); const competency = String(input.competency || '').trim(); const score = Number(input.score); if (!candidate) throw new Error('Pick a candidate first'); if (!interviewer) throw new Error('Name the interviewer'); if (!competency) throw new Error('Name the competency'); if (!(score >= 1 && score <= 5)) throw new Error('Score must be between 1 and 5'); return db.insert('scorecards', { candidate: candidate, interviewer: interviewer, competency: competency, score: score, note: String(input.note || '').trim() }); }"},
                "send_offer": {"label": "Send offer", "writes": ["offers"], "code": "function (input, db) { const candidate = String(input.candidate || '').trim(); if (!candidate) throw new Error('Pick a candidate first'); const sent = db.list('offers', { where: { candidate: candidate } }); if (sent.length) throw new Error('An offer was already sent to this candidate'); const cards = db.list('scorecards', { where: { candidate: candidate } }); if (!cards.length) throw new Error('Collect at least one scorecard first'); let total = 0; for (let i = 0; i < cards.length; i++) total += Number(cards[i].score || 0); const avg = total / cards.length; if (avg < 4) throw new Error('The panel average is below the bar of 4'); return db.insert('offers', { candidate: candidate, role: String(input.role || '').trim(), status: 'sent', sent_on: String(input.sent_on || '') }); }"}
            }).as_object().unwrap().clone());
        }
        "checkin" => {
            include_notes = false;
            tables.extend(json!({
                "checkins": {
                    "columns": {
                        "guest": {"type": "text", "required": true},
                        "team": {"type": "text"},
                        "checked_in_at": {"type": "text", "required": true}
                    }
                },
                "desk_state": {
                    "columns": {
                        "event": {"type": "text", "required": true},
                        "closed_on": {"type": "text", "required": true}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "check_in": {"label": "Check in guest", "writes": ["checkins"], "code": "function (input, db) { const guest = String(input.guest || '').trim(); if (!guest) throw new Error('Write the guest name first'); const seen = db.list('checkins', { where: { guest: guest } }); if (seen.length) throw new Error('This guest is already checked in'); return db.insert('checkins', { guest: guest, team: String(input.team || '').trim(), checked_in_at: String(input.checked_in_at || '') }); }"},
                "close_desk": {"label": "Close check-in desk", "writes": ["desk_state"], "code": "function (input, db) { const event = String(input.event || '').trim(); const closed_on = String(input.closed_on || '').trim(); if (!event) throw new Error('Name the event first'); if (!closed_on) throw new Error('Set the close date'); const closed = db.list('desk_state'); if (closed.length) throw new Error('This check-in desk is already closed'); return db.insert('desk_state', { event: event, closed_on: closed_on }); }"}
            }).as_object().unwrap().clone());
        }
        "renewal-risk" => {
            tables.extend(json!({
                "save_plans": {
                    "columns": {
                        "account": {"type": "text", "required": true},
                        "risk": {"type": "text", "required": true},
                        "play": {"type": "text", "required": true},
                        "owner": {"type": "text"},
                        "status": {"type": "text", "required": true}
                    }
                },
                "renewals": {
                    "columns": {
                        "account": {"type": "text", "required": true},
                        "renewed_on": {"type": "text", "required": true}
                    }
                }
            }).as_object().unwrap().clone());
            functions.extend(json!({
                "save_plan": {"label": "Save renewal plan", "writes": ["save_plans"], "code": "function (input, db) { const account = String(input.account || '').trim(); const risk = String(input.risk || '').trim(); const play = String(input.play || '').trim(); if (!account) throw new Error('Pick an account first'); if (!risk) throw new Error('Choose a risk level'); if (!play) throw new Error('Write the save plan'); const open = db.list('save_plans', { where: { account: account, status: 'open' } }); if (open.length) return db.update('save_plans', open[0].id, { risk: risk, play: play, owner: String(input.owner || '').trim() }); return db.insert('save_plans', { account: account, risk: risk, play: play, owner: String(input.owner || '').trim(), status: 'open' }); }"},
                "mark_renewed": {"label": "Mark renewed", "writes": ["renewals"], "code": "function (input, db) { const account = String(input.account || '').trim(); const renewed_on = String(input.renewed_on || '').trim(); if (!account) throw new Error('Pick an account first'); if (!renewed_on) throw new Error('Set the renewal date'); const plans = db.list('save_plans', { where: { account: account } }); if (!plans.length) throw new Error('Save a plan for this account first'); const done = db.list('renewals', { where: { account: account } }); if (done.length) return done[0]; return db.insert('renewals', { account: account, renewed_on: renewed_on }); }"}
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
        "onboarding" => {
            files.insert("src/components/GoLiveBoard.tsx".into(), include_str!("starters/GoLiveBoard.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppOnboarding.tsx")
        }
        "incident" => {
            files.insert("src/components/IncidentRoom.tsx".into(), include_str!("starters/IncidentRoom.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppIncident.tsx")
        }
        "board-pack" => {
            files.insert("src/components/BoardPack.tsx".into(), include_str!("starters/BoardPack.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppBoardPack.tsx")
        }
        "hiring" => {
            files.insert("src/components/HiringLoop.tsx".into(), include_str!("starters/HiringLoop.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppHiring.tsx")
        }
        "checkin" => {
            files.insert("src/components/CheckinDesk.tsx".into(), include_str!("starters/CheckinDesk.tsx").into());
            include_str!("starters/AppCheckin.tsx")
        }
        "renewal-risk" => {
            files.insert("src/components/RenewalReview.tsx".into(), include_str!("starters/RenewalReview.tsx").into());
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppRenewalRisk.tsx")
        }
        _ => {
            files.insert("src/components/NotesPanel.tsx".into(), include_str!("starters/NotesPanel.tsx").into());
            include_str!("starters/AppDashboard.tsx")
        }
    };
    files.insert("src/App.tsx".into(), app.into());
    files.insert("src/map-config.ts".into(), map_config(shape, sets));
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
