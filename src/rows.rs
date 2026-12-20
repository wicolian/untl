//! Per-person row scoping. The owner sets one rule per app, as a sentence:
//! "Each person sees rows where <field> matches their <email | email domain |
//! company from the CRM contact | a list I assign>", or "Everyone sees all rows".
//! The server applies it to every read and every write of a signed-in outside
//! person (own-domain sign-in). An app with no rule shows outside people no
//! rows: only the owner sees them. A share link has no person, so it keeps
//! today's behaviour (everyone with the link sees all rows) until a rule that
//! matches people is set; then the link sees no rows.
//! Design: docs/row-scoping.md.
use crate::{
    api::{Error, Outcome, owner},
    db::Database,
    store::Scope,
    tables::{ColType, Schema, Table},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const MAX_ASSIGNED: usize = 500;
pub const NOT_YOURS_ADD: &str = "You can only add rows that belong to you.";
pub const NOT_YOURS_CHANGE: &str = "You can only change rows so they stay yours.";
pub const CONTACTS_LOCKED: &str =
    "Only a workspace owner can change the contacts this app's rule reads.";

/// A scope refusal keeps its 403 when a function lets it end the call.
pub fn refusal(text: &str) -> bool {
    text == NOT_YOURS_ADD || text == NOT_YOURS_CHANGE || text == CONTACTS_LOCKED
}

/// Before an outside person adds or changes a row of `table`. Under the
/// company rule the CRM contact object decides who belongs to which company,
/// so only the workspace may change it: a person who adds themself as a
/// contact of another company would see that company's rows.
///
/// The contact object lives in the workspace store, shared by every app bound
/// to it, so the lock is workspace wide: when any app of the workspace reads
/// an object as its company-rule contacts, no outside caller of any app may
/// add or change rows of that object, whatever that app's own rule is.
pub fn check_write(view: &View, table: &Table) -> Outcome<()> {
    if view.viewer == Viewer::Owner {
        return Ok(());
    }
    let Some(object) = table.object.as_deref() else {
        return Ok(());
    };
    let own = matches!(&view.rule, Some(Rule::Match { by: By::Company, contacts, .. }) if contacts.object == object);
    if own || view.locked.iter().any(|o| o == object) {
        return Err(Error::forbidden(CONTACTS_LOCKED));
    }
    Ok(())
}

/// A new row from a caller whose filter is `Nothing` under a rule that
/// matches people: it may not carry anyone's value in the rule field, so it
/// can never claim rows for another person or company.
pub fn check_stamp(view: &View, filter: &Filter, data: &Map<String, Value>) -> Outcome<()> {
    if view.viewer == Viewer::Owner || !matches!(filter, Filter::Nothing) {
        return Ok(());
    }
    if let Some(Rule::Match { field, .. }) = &view.rule
        && data
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(|v| !v.trim().is_empty())
    {
        return Err(Error::forbidden(NOT_YOURS_ADD));
    }
    Ok(())
}
const MAX_VALUES: usize = 20;

pub fn init(conn: &Connection) -> Outcome<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS row_rules(
            app TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
            rule TEXT NOT NULL, updated INTEGER NOT NULL);",
    )?;
    Ok(())
}

/// What a person's rows are matched on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    Email,
    Domain,
    Company,
    List,
}

impl By {
    fn parse(text: &str) -> Option<Self> {
        match text {
            "email" => Some(Self::Email),
            "domain" => Some(Self::Domain),
            "company" => Some(Self::Company),
            "list" => Some(Self::List),
            _ => None,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Self::Email => "email",
            Self::Domain => "domain",
            Self::Company => "company",
            Self::List => "list",
        }
    }
    fn words(self) -> &'static str {
        match self {
            Self::Email => "their email",
            Self::Domain => "their email domain",
            Self::Company => "their company from the CRM contact",
            Self::List => "a list you assign",
        }
    }
}

/// Where the company of a person comes from: a map object of CRM contacts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Contacts {
    pub object: String,
    pub email: String,
    pub company: String,
}

impl Default for Contacts {
    fn default() -> Self {
        Self {
            object: "contact".into(),
            email: "email".into(),
            company: "company".into(),
        }
    }
}

/// One app's rule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Rule {
    /// Everyone who may open the app sees all rows. Set only with a confirm.
    Everyone,
    Match {
        field: String,
        by: By,
        contacts: Contacts,
        /// For `By::List`: email to the field values that person sees.
        assign: BTreeMap<String, Vec<String>>,
    },
}

fn bad(message: impl Into<String>) -> Error {
    Error::bad_text(message.into())
}

fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= crate::tables::MAX_NAME
        && name.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn email_of(raw: &str) -> Option<String> {
    let email = raw.trim().to_ascii_lowercase();
    let (user, domain) = email.split_once('@')?;
    (!user.is_empty()
        && domain.contains('.')
        && email.len() <= 254
        && !email.chars().any(|c| c.is_whitespace() || c.is_control()))
    .then_some(email)
}

/// Read a rule the owner sends. `null` clears it. `{"kind":"all"}` needs
/// `"confirm": true`. A match rule names a text field that at least one table
/// of the app has.
pub fn parse_rule(input: &Value, schema: &Schema) -> Outcome<Option<Rule>> {
    if input.is_null() {
        return Ok(None);
    }
    let Some(map) = input.as_object() else {
        return Err(bad("Send a rule object, or null to clear it."));
    };
    for key in map.keys() {
        if !matches!(
            key.as_str(),
            "kind" | "field" | "by" | "contacts" | "assign" | "confirm"
        ) {
            return Err(bad(format!("Unknown rule key \"{key}\".")));
        }
    }
    match map.get("kind").and_then(Value::as_str) {
        Some("all") => {
            if map.get("confirm") != Some(&json!(true)) {
                return Err(bad(
                    "Everyone would see every row. Confirm that this is what you want.",
                ));
            }
            Ok(Some(Rule::Everyone))
        }
        Some("match") => {
            let field = map
                .get("field")
                .and_then(Value::as_str)
                .filter(|f| name_ok(f))
                .ok_or_else(|| bad("Choose the field that holds each person's value."))?;
            let has_text = schema.tables.iter().any(|t| {
                t.columns
                    .iter()
                    .any(|c| c.name == field && c.kind == ColType::Text)
            });
            if !has_text {
                return Err(bad(format!(
                    "No table of this app has a text field \"{field}\"."
                )));
            }
            let by = map
                .get("by")
                .and_then(Value::as_str)
                .and_then(By::parse)
                .ok_or_else(|| bad("Match on email, domain, company or list."))?;
            let mut contacts = Contacts::default();
            if let Some(spec) = map.get("contacts").filter(|v| !v.is_null()) {
                if by != By::Company {
                    return Err(bad("Contacts apply only to the company rule."));
                }
                let spec = spec
                    .as_object()
                    .ok_or_else(|| bad("Contacts must be an object."))?;
                for (key, slot) in [
                    ("object", &mut contacts.object),
                    ("email", &mut contacts.email),
                    ("company", &mut contacts.company),
                ] {
                    if let Some(value) = spec.get(key) {
                        let value = value
                            .as_str()
                            .filter(|v| name_ok(v))
                            .ok_or_else(|| bad(format!("Contacts {key} must be a field name.")))?;
                        *slot = value.to_owned();
                    }
                }
                if spec
                    .keys()
                    .any(|k| !matches!(k.as_str(), "object" | "email" | "company"))
                {
                    return Err(bad("Contacts take object, email and company."));
                }
            }
            let mut assign = BTreeMap::new();
            match (by, map.get("assign").filter(|v| !v.is_null())) {
                (By::List, Some(list)) => {
                    let list = list
                        .as_object()
                        .ok_or_else(|| bad("Assign a list of values to each email."))?;
                    if list.len() > MAX_ASSIGNED {
                        return Err(bad("Assign at most 500 people."));
                    }
                    for (email, values) in list {
                        let email =
                            email_of(email).ok_or_else(|| bad("Check each email in the list."))?;
                        let values = values
                            .as_array()
                            .ok_or_else(|| bad("Each email needs a list of values."))?;
                        if values.len() > MAX_VALUES {
                            return Err(bad("Give each person at most 20 values."));
                        }
                        let mut out: Vec<String> = Vec::new();
                        for v in values {
                            let v = v
                                .as_str()
                                .map(str::trim)
                                .filter(|v| !v.is_empty() && v.len() <= 200)
                                .ok_or_else(|| bad("Each assigned value is short text."))?;
                            if !out.iter().any(|o| o.eq_ignore_ascii_case(v)) {
                                out.push(v.to_owned());
                            }
                        }
                        assign.insert(email, out);
                    }
                }
                (By::List, None) => return Err(bad("Assign values to at least one email.")),
                (_, Some(_)) => return Err(bad("Only the list rule takes assigned values.")),
                (_, None) => {}
            }
            Ok(Some(Rule::Match {
                field: field.to_owned(),
                by,
                contacts,
                assign,
            }))
        }
        _ => Err(bad("Choose who sees which rows.")),
    }
}

pub fn rule_json(rule: &Rule) -> Value {
    match rule {
        Rule::Everyone => json!({"kind": "all"}),
        Rule::Match {
            field,
            by,
            contacts,
            assign,
        } => {
            let mut out = json!({"kind": "match", "field": field, "by": by.as_str()});
            if *by == By::Company {
                out["contacts"] = json!({
                    "object": contacts.object, "email": contacts.email, "company": contacts.company
                });
            }
            if *by == By::List {
                out["assign"] = json!(assign);
            }
            out
        }
    }
}

fn rule_from_stored(text: &str) -> Option<Rule> {
    let value: Value = serde_json::from_str(text).ok()?;
    match value["kind"].as_str()? {
        "all" => Some(Rule::Everyone),
        "match" => {
            let mut contacts = Contacts::default();
            if let Some(c) = value["contacts"].as_object() {
                contacts.object = c.get("object")?.as_str()?.to_owned();
                contacts.email = c.get("email")?.as_str()?.to_owned();
                contacts.company = c.get("company")?.as_str()?.to_owned();
            }
            let mut assign = BTreeMap::new();
            if let Some(a) = value["assign"].as_object() {
                for (email, values) in a {
                    let list = values
                        .as_array()?
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect();
                    assign.insert(email.clone(), list);
                }
            }
            Some(Rule::Match {
                field: value["field"].as_str()?.to_owned(),
                by: By::parse(value["by"].as_str()?)?,
                contacts,
                assign,
            })
        }
        _ => None,
    }
}

/// Save or clear an app's row rule. Import uses it too, so a rule chosen at
/// review applies from the first call.
pub fn store_rule(
    conn: &Connection,
    owner: i64,
    app: &str,
    rule: Option<&Rule>,
    now: i64,
) -> Outcome<()> {
    match rule {
        Some(r) => {
            conn.execute(
                "INSERT INTO row_rules(app,owner,rule,updated) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(app) DO UPDATE SET rule=?3, updated=?4",
                params![app, owner, rule_json(r).to_string(), now],
            )?;
        }
        None => {
            conn.execute("DELETE FROM row_rules WHERE app=?1", [app])?;
        }
    }
    Ok(())
}

/// The rule as one sentence for the Studio and the Business map.
pub fn sentence(rule: Option<&Rule>, link: bool) -> String {
    match rule {
        Some(Rule::Everyone) => "Everyone sees all rows.".into(),
        Some(Rule::Match { field, by, .. }) => {
            format!(
                "Each person sees rows where {field} matches {}.",
                by.words()
            )
        }
        None if link => "Everyone with the link sees all rows.".into(),
        None => "Only you see rows. Set a rule before people outside sign in.".into(),
    }
}

/// Who is asking. Built by the server only, never from a request field.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Viewer {
    /// The owner or a member of the workspace in the Studio.
    Owner,
    /// Someone holding the share link, with no identity.
    Link,
    /// A signed-in outside person, by verified email.
    Person(String),
    /// A signed-in end user whose vendor minted an embed token (docs/embed-auth.md).
    Embed { email: String, company: Option<String> },
    /// A sample person chosen on a demo story app's public link (demo
    /// workspaces only); the same row rule applies as for a real sign-in.
    Demo(String),
}

impl Viewer {
    /// The verified email of an outside person, when there is one.
    pub fn email(&self) -> Option<&str> {
        match self {
            Viewer::Person(email) => Some(email),
            Viewer::Embed { email, .. } => Some(email),
            Viewer::Demo(email) => Some(email),
            _ => None,
        }
    }
}

/// What one call may see: the viewer, the app's rule and, for the company rule,
/// the companies found for the person. Owner by default.
#[derive(Clone, Debug)]
pub struct View {
    pub viewer: Viewer,
    pub rule: Option<Rule>,
    pub companies: Vec<String>,
    /// Map objects any app of the workspace reads as company-rule contacts.
    /// Outside callers may not write them (`check_write`).
    pub locked: Vec<String>,
}

impl Default for View {
    fn default() -> Self {
        Self::owner()
    }
}

impl View {
    pub fn owner() -> Self {
        Self {
            viewer: Viewer::Owner,
            rule: None,
            companies: Vec::new(),
            locked: Vec::new(),
        }
    }
}

/// Which rows of one table a call may touch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Filter {
    All,
    Nothing,
    /// Rows where `column` equals one of `values`, ignoring case. With `domain`,
    /// an email in the column also matches when its domain is a value.
    Match {
        column: String,
        values: Vec<String>,
        domain: bool,
    },
}

impl Filter {
    /// True when the viewer may not see every row.
    pub fn restricted(&self) -> bool {
        !matches!(self, Self::All)
    }

    pub fn allows(&self, data: &Map<String, Value>) -> bool {
        match self {
            Self::All => true,
            Self::Nothing => false,
            Self::Match {
                column,
                values,
                domain,
            } => {
                let Some(value) = data.get(column).and_then(Value::as_str) else {
                    return false;
                };
                let value = value.trim().to_ascii_lowercase();
                if value.is_empty() {
                    return false;
                }
                values.iter().any(|v| {
                    let v = v.to_ascii_lowercase();
                    value == v || (*domain && value.rsplit_once('@').is_some_and(|(_, at)| at == v))
                })
            }
        }
    }

    /// Before a person adds a row: an empty scope field takes the person's one
    /// value, so a new row is theirs. Then the row must be one they may see.
    /// A new row from this caller. `Nothing` sees no rows but may still add
    /// one, like a form: adding shows nothing of anyone else's, and who may
    /// call the action at all is the action's own check.
    pub fn fill(&self, data: &mut Map<String, Value>) -> Outcome<()> {
        if matches!(self, Self::Nothing) {
            return Ok(());
        }
        if let Self::Match { column, values, .. } = self {
            let empty = data
                .get(column)
                .is_none_or(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()));
            if empty && values.len() == 1 {
                data.insert(column.clone(), json!(values[0]));
            }
        }
        if !self.allows(data) {
            return Err(Error::forbidden(NOT_YOURS_ADD));
        }
        Ok(())
    }
}

/// The one scope check for reads and writes: which rows of `table` the caller
/// of this scope may touch. The write path (named actions) calls this too.
pub fn scope_filter(scope: &Scope, table: &Table) -> Filter {
    filter_for(&scope.view, table)
}

pub fn filter_for(view: &View, table: &Table) -> Filter {
    match (&view.viewer, &view.rule) {
        (Viewer::Owner, _) => Filter::All,
        (_, Some(Rule::Everyone)) => Filter::All,
        (Viewer::Link, None) => Filter::All,
        (Viewer::Link, Some(_)) => Filter::Nothing,
        (Viewer::Person(_) | Viewer::Embed { .. } | Viewer::Demo(_), None) => Filter::Nothing,
        (
            Viewer::Person(email) | Viewer::Embed { email, .. } | Viewer::Demo(email),
            Some(Rule::Match {
                field, by, assign, ..
            }),
        ) => {
            let has = table
                .columns
                .iter()
                .any(|c| &c.name == field && c.kind == ColType::Text);
            if !has {
                return Filter::Nothing;
            }
            let (values, domain) = match by {
                By::Email => (vec![email.clone()], false),
                // A personal mail domain is not a company: everyone at
                // gmail.com would see each other's rows.
                By::Domain => (
                    email
                        .rsplit_once('@')
                        .map(|(_, d)| d.to_ascii_lowercase())
                        .filter(|d| !crate::identity::FREE_MAIL.contains(&d.as_str()))
                        .map(|d| vec![d])
                        .unwrap_or_default(),
                    true,
                ),
                By::Company => (view.companies.clone(), false),
                By::List => (assign.get(email).cloned().unwrap_or_default(), false),
            };
            if values.is_empty() {
                return Filter::Nothing;
            }
            Filter::Match {
                column: field.clone(),
                values,
                domain,
            }
        }
    }
}

pub fn rule_of(conn: &Connection, app: &str) -> Outcome<Option<Rule>> {
    let text: Option<String> = conn
        .query_row("SELECT rule FROM row_rules WHERE app=?1", [app], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(text.as_deref().and_then(rule_from_stored))
}

fn app_owner(conn: &Connection, app: &str) -> Outcome<Option<i64>> {
    Ok(conn
        .query_row("SELECT owner FROM custom_apps WHERE id=?1", [app], |r| {
            r.get(0)
        })
        .optional()?)
}

/// Companies of one person, from the workspace's CRM contact object.
fn companies(
    conn: &Connection,
    owner: i64,
    contacts: &Contacts,
    email: &str,
) -> Outcome<Vec<String>> {
    let mut q = conn.prepare("SELECT data FROM app_rows WHERE app=?1 AND tbl=?2")?;
    let rows = q.query_map(params![crate::store::key_of(owner), contacts.object], |r| {
        r.get::<_, String>(0)
    })?;
    let mut out: Vec<String> = Vec::new();
    for row in rows {
        let data: Value = serde_json::from_str(&row?).unwrap_or(Value::Null);
        let matched = data[&contacts.email]
            .as_str()
            .is_some_and(|e| e.trim().eq_ignore_ascii_case(email));
        if let Some(company) = data[&contacts.company].as_str().map(str::trim)
            && matched
            && !company.is_empty()
            && !out.iter().any(|c| c.eq_ignore_ascii_case(company))
        {
            out.push(company.to_owned());
        }
    }
    Ok(out)
}

/// Map objects that any app of this workspace reads as its company-rule
/// contacts: the contact rows decide who belongs to which company, for every
/// app bound to them.
pub fn locked_contacts(conn: &Connection, owner: i64) -> Outcome<Vec<String>> {
    let mut q = conn.prepare(
        "SELECT r.rule FROM row_rules r JOIN custom_apps a ON a.id=r.app WHERE a.owner=?1",
    )?;
    let rows = q.query_map([owner], |r| r.get::<_, String>(0))?;
    let mut out: Vec<String> = Vec::new();
    for row in rows {
        if let Some(Rule::Match { by: By::Company, contacts, .. }) = rule_from_stored(&row?)
            && !out.contains(&contacts.object)
        {
            out.push(contacts.object);
        }
    }
    out.sort();
    Ok(out)
}

/// The locked contact objects of the workspace that owns `app`.
pub fn locked_for_app(conn: &Connection, app: &str) -> Outcome<Vec<String>> {
    match app_owner(conn, app)? {
        Some(owner) => locked_contacts(conn, owner),
        None => Ok(Vec::new()),
    }
}

/// The view of one app for one viewer, read from the app's rule.
pub fn view_for(conn: &Connection, app: &str, viewer: Viewer) -> Outcome<View> {
    if viewer == Viewer::Owner {
        return Ok(View::owner());
    }
    let rule = rule_of(conn, app)?;
    let mut found = Vec::new();
    if let Some(Rule::Match {
        by: By::Company,
        contacts,
        ..
    }) = &rule
        && let Some(email) = viewer.email()
        && let Some(owner) = app_owner(conn, app)?
    {
        found = companies(conn, owner, contacts, email)?;
    }
    // An embed token may carry the person's company (or tenant); it joins the
    // companies found in the CRM contact object.
    if let Viewer::Embed {
        company: Some(company),
        ..
    } = &viewer
        && !found.iter().any(|c| c.eq_ignore_ascii_case(company))
    {
        found.push(company.clone());
    }
    let locked = locked_for_app(conn, app)?;
    Ok(View {
        viewer,
        rule,
        companies: found,
        locked,
    })
}

/// The scope of an app for a viewer: the store scope with the row view on it.
pub fn scope_as(conn: &Connection, app: &str, viewer: Viewer) -> Outcome<Scope> {
    let mut scope = crate::store::scope(conn, app)?;
    scope.view = view_for(conn, app, viewer)?;
    Ok(scope)
}

/// Map objects whose rows are about people or money. Showing all of them to
/// outside people needs the owner to confirm at publish.
const SENSITIVE: &[&str] = &[
    "account",
    "accounts",
    "contact",
    "contacts",
    "customer",
    "customers",
    "deal",
    "deals",
    "employee",
    "employees",
    "invoice",
    "invoices",
    "lead",
    "leads",
    "opportunity",
    "opportunities",
    "order",
    "orders",
    "patient",
    "patients",
    "payment",
    "payments",
    "person",
    "people",
    "ticket",
    "tickets",
    "user",
    "users",
];

pub fn sensitive(object: &str) -> bool {
    SENSITIVE.contains(&object)
}

/// What publishing this app to outside people would expose, before it happens.
/// `blocked` lists bound sensitive objects that everyone would see in full.
pub fn publish_check(conn: &Connection, app: &str, schema: &Schema) -> Outcome<Value> {
    let rule = rule_of(conn, app)?;
    let mut exposed = Vec::new();
    if rule == Some(Rule::Everyone) {
        for t in &schema.tables {
            if let Some(object) = &t.object
                && sensitive(object)
                && !exposed.contains(object)
            {
                exposed.push(object.clone());
            }
        }
    }
    let message = (!exposed.is_empty()).then(|| {
        format!(
            "Everyone who signs in would see every {} record. Set a rule, or confirm.",
            exposed.join(", ")
        )
    });
    Ok(json!({
        "rule": rule.as_ref().map(rule_json),
        "sentence": sentence(rule.as_ref(), false),
        "blocked": !exposed.is_empty(),
        "exposed": exposed,
        "message": message,
    }))
}

/// Refuse publishing to outside people while the check blocks, unless the owner
/// confirmed in the same request.
pub fn require_publishable(conn: &Connection, app: &str, confirmed: bool) -> Outcome<()> {
    if confirmed {
        return Ok(());
    }
    let snapshot: Option<String> = conn
        .query_row("SELECT snapshot FROM custom_apps WHERE id=?1", [app], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(snapshot) = snapshot else {
        return Ok(());
    };
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
    let schema = crate::tables::schema_from(&snapshot["tables"]).unwrap_or_default();
    let check = publish_check(conn, app, &schema)?;
    if check["blocked"] == true {
        return Err(Error::forbidden_text(
            check["message"].as_str().unwrap_or_default().to_owned(),
        ));
    }
    Ok(())
}

/// The rule the hosted runtime needs: the rule and, for the company rule, the
/// store that holds the contacts. Never a row.
pub fn hosted_rule(conn: &Connection, app: &str) -> Outcome<Value> {
    let Some(rule) = rule_of(conn, app)? else {
        return Ok(Value::Null);
    };
    let mut out = rule_json(&rule);
    if let Rule::Match {
        by: By::Company, ..
    } = &rule
    {
        let store = match app_owner(conn, app)? {
            Some(owner) => crate::store::store_id(conn, owner)?,
            None => None,
        };
        out["contacts"]["store"] = json!(store);
    }
    Ok(out)
}

pub fn summary(conn: &Connection, app: &str) -> Outcome<Value> {
    let rule = rule_of(conn, app)?;
    let link = has_link(conn, app)?;
    Ok(json!({
        "rule": rule.as_ref().map(rule_json),
        "sentence": sentence(rule.as_ref(), link),
        "everyoneWithLink": rule.is_none() && link,
    }))
}

fn has_link(conn: &Connection, app: &str) -> Outcome<bool> {
    Ok(conn
        .query_row(
            "SELECT access IS NOT NULL AND closed IS NULL FROM custom_apps WHERE id=?1",
            [app],
            |r| r.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false))
}

// --- Routes ---

struct OwnedApp {
    id: String,
    schema: Schema,
    hosted: bool,
}

fn owned(conn: &Connection, h: &HeaderMap, id: &str) -> Outcome<OwnedApp> {
    let user = owner(conn, h)?;
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT a.snapshot, d.id FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id
             WHERE a.id=?1 AND a.owner=?2",
            params![id, user],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((snapshot, deployed)) = row else {
        return Err(Error::missing());
    };
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
    let schema = crate::tables::schema_from(&snapshot["tables"]).unwrap_or_default();
    Ok(OwnedApp {
        id: id.to_owned(),
        schema,
        hosted: deployed.is_some(),
    })
}

async fn read(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    db.transact(move |conn, _| {
        let app = owned(conn, &h, &id)?;
        let mut out = summary(conn, &app.id)?;
        out["check"] = publish_check(conn, &app.id, &app.schema)?;
        Ok(Json(out))
    })
    .await
}

async fn set(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let rule = body
        .as_object()
        .filter(|m| m.len() == 1 && m.contains_key("rule"))
        .map(|m| m["rule"].clone())
        .ok_or_else(|| bad("Send an object with one key: rule."))?;
    let (out, user) = db
        .transact(move |conn, now| {
            let app = owned(conn, &h, &id)?;
            let parsed = parse_rule(&rule, &app.schema)?;
            if !crate::guest_data::rule_ok(conn, &app.id, &parsed)? {
                return Err(bad(
                    "This app lets prospects connect their own data, so its row rule must stay each person by their email on the same field.",
                ));
            }
            let user = owner(conn, &h)?;
            store_rule(conn, user, &app.id, parsed.as_ref(), now)?;
            let mut out = summary(conn, &app.id)?;
            out["check"] = publish_check(conn, &app.id, &app.schema)?;
            Ok((out, user))
        })
        .await?;
    // Every hosted app of the workspace: this one gets its rule, and all of
    // them get the contact objects the workspace's company rules now lock.
    push_workspace(&db, user).await?;
    Ok(Json(out))
}

/// Send every live hosted app of a workspace its rule and the workspace's
/// locked contact objects, so a rule change in one app locks the contacts in
/// every app bound to them.
pub async fn push_workspace(db: &Database, owner: i64) -> Outcome<()> {
    if crate::cloud::origin().is_none() {
        return Ok(());
    }
    let (targets, locked) = db
        .transact(move |conn, now| {
            let locked = locked_contacts(conn, owner)?;
            let mut q = conn.prepare(
                "SELECT a.id FROM custom_apps a JOIN deployments d ON d.id=a.id
                 WHERE a.owner=?1 AND a.closed IS NULL AND a.deadline>?2 AND d.retired=0",
            )?;
            let ids = q
                .query_map(params![owner, now], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            let mut out = Vec::new();
            for id in ids {
                out.push((hosted_rule(conn, &id)?, id));
            }
            Ok((out, locked))
        })
        .await?;
    use futures_util::{StreamExt, stream};
    let failures = stream::iter(targets)
        .map(|(rule, id)| {
            let payload = json!({"op": "rows", "id": id, "rule": rule, "locked": locked});
            async move {
                for wait in [0, 100, 250] {
                    if wait > 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                    }
                    // The cloud adapter also returns transport failures as
                    // bad requests. Replaying this full replacement is safe.
                    match crate::cloud::owner_call(payload.clone()).await {
                        Ok(_) => return true,
                        Err(e) if matches!(e.status_code(), 401 | 403 | 404 | 410) => break,
                        Err(_) => {}
                    }
                }
                false
            }
        })
        .buffer_unordered(4)
        .filter(|sent| std::future::ready(!*sent))
        .count()
        .await;
    if failures > 0 {
        return Err(Error::bad_text(format!(
            "The rule is saved. Hosted apps still missing this update: {failures}. Save the rule again before sharing."
        )));
    }
    Ok(())
}


/// Exactly the rows one person would see, for each table of the app. Owner and
/// builders only (members.rs); viewers cannot call it.
async fn view_as(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Outcome<Json<Value>> {
    let email = body
        .as_object()
        .filter(|m| m.len() == 1)
        .and_then(|m| m.get("email"))
        .and_then(Value::as_str)
        .and_then(email_of)
        .ok_or_else(|| bad("Enter the email of the person to view as."))?;
    let (app, hosted_rule_value) = db
        .transact({
            let h = h.clone();
            let id = id.clone();
            move |conn, _| {
                let app = owned(conn, &h, &id)?;
                let rule = hosted_rule(conn, &app.id)?;
                Ok((app, rule))
            }
        })
        .await?;
    if app.hosted {
        let mut reply = crate::cloud::owner_call(
            json!({"op": "view-as", "id": app.id, "email": email, "rule": hosted_rule_value}),
        )
        .await?;
        db.transact(move |conn, _| {
            let rule = rule_of(conn, &app.id)?;
            reply["sentence"] = json!(sentence(rule.as_ref(), false));
            reply["email"] = json!(email);
            Ok(Json(reply))
        })
        .await
    } else {
        db.transact(move |conn, now| {
            let scope = scope_as(conn, &app.id, Viewer::Person(email.clone()))?;
            let mut tables = Map::new();
            for table in &app.schema.tables {
                let entry = match crate::tables::table_rows(conn, &scope, &app.schema, &table.name)
                {
                    Ok(rows) => json!({"rows": rows}),
                    Err(e) => json!({"rows": [], "error": e.message()}),
                };
                tables.insert(table.name.clone(), entry);
            }
            let entry = json!({
                "app": app.id, "at": now, "action": "view_as", "kind": "access",
                "caller": format!("View as {email}"), "text": "Checked visible rows", "changes": [], "ok": true
            });
            conn.execute(
                "INSERT INTO app_activity(app,at,entry) VALUES(?1,?2,?3)",
                params![app.id, now, entry.to_string()],
            )?;
            Ok(Json(json!({
                "email": email,
                "sentence": sentence(scope.view.rule.as_ref(), false),
                "tables": tables,
            })))
        })
        .await
    }
}

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/apps/{id}/rows", get(read).post(set))
        .route("/api/apps/{id}/view-as", post(view_as))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schema() -> Schema {
        crate::tables::schema_from(
            &crate::tables::parse_tables(Some(&json!({
                "deals": {"columns": {"name": {"type": "text"}, "owner_email": {"type": "text"},
                                       "account": {"type": "text"}, "amount": {"type": "number"}}},
                "notes": {"columns": {"body": {"type": "text"}}}
            })))
            .unwrap(),
        )
        .unwrap()
    }

    fn person(rule: Value, email: &str) -> View {
        View {
            viewer: Viewer::Person(email.into()),
            rule: parse_rule(&rule, &schema()).unwrap(),
            companies: Vec::new(),
            locked: Vec::new(),
        }
    }

    fn row(pairs: Value) -> Map<String, Value> {
        pairs.as_object().unwrap().clone()
    }

    #[test]
    fn everyone_needs_an_explicit_confirm() {
        assert!(parse_rule(&json!({"kind": "all"}), &schema()).is_err());
        assert!(parse_rule(&json!({"kind": "all", "confirm": false}), &schema()).is_err());
        assert_eq!(
            parse_rule(&json!({"kind": "all", "confirm": true}), &schema()).unwrap(),
            Some(Rule::Everyone)
        );
    }

    #[test]
    fn a_domain_rule_matches_the_domain_or_an_email_at_it_and_nothing_else() {
        let s = schema();
        let deals = s.table("deals").unwrap();
        let view = person(
            json!({"kind": "match", "field": "account", "by": "domain"}),
            "ana@acme.test",
        );
        let f = filter_for(&view, deals);
        assert!(f.allows(&row(json!({"account": "acme.test"}))));
        assert!(f.allows(&row(json!({"account": "Bob@ACME.test"}))));
        assert!(!f.allows(&row(json!({"account": "acme.test.evil.io"}))));
        assert!(!f.allows(&row(json!({"account": "bob@notacme.test"}))));
        assert!(!f.allows(&row(json!({"account": null}))));
        // A table without the field shows outside people nothing.
        assert_eq!(
            filter_for(&view, s.table("notes").unwrap()),
            Filter::Nothing
        );
    }

    #[test]
    fn a_domain_rule_gives_a_personal_mail_address_no_rows() {
        let s = schema();
        let view = person(
            json!({"kind": "match", "field": "account", "by": "domain"}),
            "eve@Gmail.com",
        );
        let f = filter_for(&view, s.table("deals").unwrap());
        assert_eq!(f, Filter::Nothing);
        assert!(!f.allows(&row(json!({"account": "ann@gmail.com"}))));
    }

    #[test]
    fn no_rule_is_owner_only_for_people_and_all_rows_for_an_old_link() {
        let s = schema();
        let deals = s.table("deals").unwrap();
        let none = View {
            viewer: Viewer::Person("ana@acme.test".into()),
            rule: None,
            companies: vec![],
            locked: vec![],
        };
        assert_eq!(filter_for(&none, deals), Filter::Nothing);
        let link = View {
            viewer: Viewer::Link,
            rule: None,
            companies: vec![],
            locked: vec![],
        };
        assert_eq!(filter_for(&link, deals), Filter::All);
        let link_with_rule = View {
            viewer: Viewer::Link,
            rule: parse_rule(
                &json!({"kind": "match", "field": "owner_email", "by": "email"}),
                &s,
            )
            .unwrap(),
            companies: vec![],
            locked: vec![],
        };
        assert_eq!(filter_for(&link_with_rule, deals), Filter::Nothing);
    }

    #[test]
    fn a_new_row_takes_the_persons_value_and_cannot_name_another() {
        let s = schema();
        let view = person(
            json!({"kind": "match", "field": "owner_email", "by": "email"}),
            "ana@acme.test",
        );
        let f = filter_for(&view, s.table("deals").unwrap());
        let mut mine = row(json!({"name": "x", "owner_email": null}));
        f.fill(&mut mine).unwrap();
        assert_eq!(mine["owner_email"], "ana@acme.test");
        let mut theirs = row(json!({"name": "x", "owner_email": "bob@acme.test"}));
        assert!(f.fill(&mut theirs).is_err());
    }
}
