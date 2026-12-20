mod rehearsal;
pub(crate) mod retention;
// New cloud apps execute server actions in AWS. Existing local apps retain their original grants.
use crate::{
    api::{Error, Outcome, owner},
    context::{self, Selection},
    db::Database,
    generator,
    model::{label, token},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
type Reply = Outcome<Json<Value>>;

pub fn init(conn: &Connection) -> Outcome<()> {
    rehearsal::init(conn)?;
    retention::init(conn)?;
    crate::assignments::init(conn)?;
    crate::sheets::init(conn)?;
    crate::agent::init(conn)?;
    crate::agent_apps::init(conn)?;
    crate::standins::init(conn)?;
    context::init(conn)?;
    crate::cloud::init(conn)?;
    crate::slack::init(conn)?;
    crate::receipts::init(conn)?;
    crate::live::init(conn)?;
    crate::tables::init(conn)?;
    crate::store::init(conn)?;
    crate::rows::init(conn)?;
    crate::writeback::init(conn)?;
    crate::guest_data::init(conn)?;
    crate::map::init(conn)?;
    crate::embed_token::init(conn)?;
    crate::identity::init(conn)?;
    crate::assist::init(conn)?;
    crate::history::init(conn)?;
    crate::evidence::init(conn)?;
    crate::plans::init(conn)?;
    crate::autofix::init(conn)?;
    crate::limited::init(conn)?;
    crate::site::init(conn)?;
    crate::brand::init(conn)?;
    crate::reminders::init(conn)?;
    crate::forward::init(conn)?;
    crate::records::init(conn)?;
    crate::referral::init(conn)?;
    crate::crm::init(conn)?;
    crate::usage::init(conn)?;
    crate::oauth::init(conn)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id),
        title TEXT NOT NULL, html TEXT NOT NULL, created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS saved_by_owner ON skills(owner,created);",
    )?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS custom_apps (
 id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES owners(id), title TEXT NOT NULL,
 html TEXT NOT NULL, snapshot TEXT NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL,
 closed INTEGER, access TEXT UNIQUE, version INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT '{}');
 CREATE INDEX IF NOT EXISTS app_by_owner ON custom_apps(owner,created);
 CREATE INDEX IF NOT EXISTS app_expiry ON custom_apps(deadline) WHERE closed IS NULL;
 CREATE TABLE IF NOT EXISTS app_saves (
 app TEXT PRIMARY KEY, first INTEGER NOT NULL, last INTEGER NOT NULL);")?;
    crate::projects::init(conn)?;
    crate::github_push::init(conn)?;
    crate::manifest::init(conn)?;
    crate::market::init(conn)?;
    crate::demo::init(conn)?;
    Ok(())
}
/// Remember the first and last time a guest saved changes for an app.
pub fn record_save(conn: &Connection, app: &str, at: i64) -> Outcome<()> {
    conn.execute(
        "INSERT INTO app_saves(app,first,last) VALUES(?1,?2,?2)
         ON CONFLICT(app) DO UPDATE SET first=MIN(first,excluded.first), last=MAX(last,excluded.last)",
        params![app, at],
    )?;
    Ok(())
}
pub fn expire(conn: &Connection, now: i64) -> Outcome<()> {
    conn.execute(
        "UPDATE custom_apps SET closed=deadline,access=NULL WHERE closed IS NULL AND deadline<=?1",
        [now],
    )?;
    crate::guest_data::purge_ended(conn, now)?;
    Ok(())
}
pub fn routes() -> Router<Database> {
    Router::new()
        .merge(rehearsal::routes())
        .merge(retention::routes())
        .merge(crate::assignments::routes())
        .merge(crate::sheets::routes())
        .merge(crate::receipts::routes())
        .merge(crate::history::routes())
        .merge(crate::evidence::routes())
        .merge(crate::plans::routes())
        .route("/api/context", get(workspace))
        .route("/api/connect", post(connect))
        .route("/api/skills", post(save_skill))
        .route("/api/skills/{id}", get(get_skill))
        .route("/api/skills/{id}/remove", post(remove_skill))
        .route("/api/datasets", post(dataset))
        .route("/api/edges", post(link))
        .route("/api/datasets/{id}/remove", post(remove_dataset))
        .route("/api/edges/{id}/remove", post(remove_link))
        .route("/api/generate", post(generate))
        .route("/api/apps", post(launch))
        .route("/api/apps/{id}", get(inspect))
        .route("/api/apps/{id}/status", get(owner_status))
        .route("/api/share/{key}/status", get(guest_status))
        .route("/api/share/{key}/action", post(action))
        .route("/api/apps/{id}/close", post(close))
        .route("/api/apps/{id}/deadline", post(change_deadline))
        .route("/api/apps/{id}/domain", post(change_domain))
        .route("/api/apps/{id}/outcome", get(outcome))
        .route("/api/share/{key}", get(open).post(save))
}
async fn workspace(State(db): State<Database>, h: HeaderMap) -> Reply {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let mut context = context::read(conn, user)?;
        let mut q = conn.prepare(
            "SELECT a.id,a.title,a.created,a.deadline,a.closed,a.version,a.closed+r.days*86400000
         FROM custom_apps a LEFT JOIN app_retention r ON a.id=r.app
         WHERE a.owner=?1 ORDER BY a.created DESC",
        )?;
        let apps = q
            .query_map([user], |r|{let mut app=summary(r)?;app["deleteAfter"]=json!(r.get::<_,Option<i64>>(6)?);Ok(app)})?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut saved = conn
            .prepare("SELECT id,title,created FROM skills WHERE owner=? ORDER BY created DESC")?;
        let skills = saved
            .query_map([user], |row| {
                Ok(json!({
                    "id": row.get::<_,String>(0)?,
                    "title": row.get::<_,String>(1)?,
                    "createdAt": row.get::<_,i64>(2)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        context["products"] = crate::products::list(conn,user)?;
        context["agentDrafts"] = crate::agent_apps::list(conn, user)?;
        context["skills"] = Value::Array(skills);
        context["apps"] = Value::Array(apps);
        context["plans"] = Value::Array(crate::plans::list(conn, user, now)?);
        context["retentionDays"]=json!(retention::policy(conn,user)?);
        context["guidance"]=json!(crate::guide::enabled());
        if crate::voice::available(){context["voice"]=json!(true);}
        context["enabled"] = json!(crate::engine::enabled());
        context["runtime"] = json!(if crate::cloud::origin().is_some() {
            "aws"
        } else {
            "local"
        });
        context["slack"] =
            json!({"available":crate::slack::active(),"private":std::env::var_os("UNTL_SLACK_PRIVATE_USER").is_some(),"linked":crate::pairing::linked(conn,user)?});
        Ok(Json(context))
    })
    .await
}
fn summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,"createdAt":row.get::<_,i64>(2)?,
 "deadline":row.get::<_,i64>(3)?,"closedAt":row.get::<_,Option<i64>>(4)?,"version":row.get::<_,i64>(5)?}),
    )
}

async fn connect(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<crate::connect::ConnectRequest>,
) -> Reply {
    db.transact(move |conn, _| owner(conn, &h)).await?;
    crate::connect::fetch(input).await.map(Json)
}
async fn dataset(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Reply {
    db.transact(move |conn, now| context::add(conn, owner(conn, &h)?, body, now).map(Json))
        .await
}
async fn link(State(db): State<Database>, h: HeaderMap, Json(body): Json<Value>) -> Reply {
    db.transact(move |conn, _| context::link(conn, owner(conn, &h)?, body).map(Json))
        .await
}
async fn remove_dataset(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| context::remove(conn, owner(conn, &h)?, &id, false).map(Json))
        .await
}
async fn remove_link(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| context::remove(conn, owner(conn, &h)?, &id, true).map(Json))
        .await
}
async fn generate(
    State(db): State<Database>,
    h: HeaderMap,
    Json(input): Json<generator::Generate>,
) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let token = input.auto_fix_token().to_owned();
    if !token.is_empty() {
        let Some((previous, previous_server)) = input.auto_fix_target() else {
            return Err(Error::bad(crate::autofix::UNAVAILABLE));
        };
        crate::autofix::consume(&db, user, &token, previous, previous_server).await?;
    }
    let offers = input.offers_auto_fix();
    let selection = input.selection.clone();
    let meta = db
        .transact(move |conn, _| context::describe(conn, user, &selection))
        .await?;
    // The same request check as the project builder, before any build starts.
    // A repair follows an earlier build, so its prompt is a fault, not a request.
    if !input.is_repair() {
        let key = crate::engine::key().unwrap_or_default();
        if let crate::builder::request_check::Decision::Refused(message) = crate::builder::request_check::decide(
            crate::engine::NEXUS_ENDPOINT,
            &key,
            input.prompt_text(),
            None,
            true,
            "new",
        )
        .await
        {
            return Err(Error::refused(message));
        }
    }
    let mut result = generator::make(input, meta).await?;
    crate::receipts::record_json(&db, user, result.get("receipt")).await?;
    if offers
        && let Some(html) = result.get("html").and_then(Value::as_str)
    {
        let server = result.get("server").and_then(Value::as_str).unwrap_or("");
        let token = crate::autofix::issue(&db, user, html, server).await?;
        result["autoFix"] = json!(token);
    }
    Ok(Json(result))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Launch {
    #[serde(default)]
    pub checks: Option<Vec<String>>,
    #[serde(default, rename = "retentionDays")]
    pub retention_days: Option<i64>,
    #[serde(default, rename = "accessPlan")]
    pub access_plan: Option<Value>,
    #[serde(default, rename = "embedOrigin")]
    pub embed_origin: Option<String>,
    #[serde(default, rename = "customDomain")]
    pub custom_domain: bool,
    #[serde(default, rename = "productVersions")]
    pub product_versions: Option<std::collections::BTreeMap<String, i64>>,
    pub title: String,
    pub html: String,
    pub selection: Vec<Selection>,
    pub deadline: i64,
    #[serde(default)]
    pub server: String,
    #[serde(default, rename = "draftId")]
    pub draft_id: Option<String>,
    #[serde(default)]
    pub steps: Option<Value>,
    #[serde(default, rename = "aiLimit")]
    pub ai_limit: Option<i64>,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub assistant: Option<Value>,
    #[serde(default)]
    pub embed: Option<Value>,
    #[serde(default)]
    pub project: Option<String>,
    /// Keep the app off the anonymous share link. An import with sign-in sets
    /// this, so a guest cannot open it until the owner publishes it with sign-in.
    #[serde(default, rename = "requireSignIn")]
    pub require_sign_in: bool,
    /// Who the link opens for: "workspace" (members sign in) or "owner"
    /// (owners only, a private preview). Absent means anyone with the link.
    #[serde(default, rename = "shareWith")]
    pub share_with: Option<String>,
}
async fn launch(State(db): State<Database>, h: HeaderMap, Json(input): Json<Launch>) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    publish(&db, user, input).await.map(Json)
}

pub async fn publish(db: &Database, user: i64, input: Launch) -> Outcome<Value> {
    publish_with(db, user, input, None).await
}

/// The row rule a page names in its config ("defaultRule"), as a starter does,
/// when its field is a text field of the app. A launch applies it, so a link
/// viewer never reads every row of a starter's bound table.
pub(crate) fn default_rule(html: &str, schema: &crate::tables::Schema) -> Option<crate::rows::Rule> {
    let at = html.find("\"defaultRule\"")? + "\"defaultRule\"".len();
    let rest = html[at..].trim_start().strip_prefix(':')?.trim_start();
    if !rest.starts_with('{') {
        return None;
    }
    let end = rest.find('}')?;
    let value: Value = serde_json::from_str(&rest[..=end]).ok()?;
    let field = value["field"].as_str()?;
    // Only a table bound to a map object reads rows the owner did not put in
    // this app; an app's own sample rows keep today's link answer.
    let mapped = schema.tables.iter().any(|t| t.object.is_some());
    if value["kind"] != "match" || !mapped {
        return None;
    }
    let usable = schema.tables.iter().any(|t| {
        t.object.is_some()
            && t.columns
                .iter()
                .any(|c| c.name == field && c.kind == crate::tables::ColType::Text)
    });
    // A bound table with no usable rule field fails closed: the rule names a
    // field no table has, so a link visitor and every outside person see no
    // rows (rows::filter_for gives Filter::Nothing) instead of all of them.
    let parsed = if usable { crate::rows::parse_rule(&value, schema).ok().flatten() } else { None };
    Some(parsed.unwrap_or_else(|| crate::rows::Rule::Match {
        field: field.to_owned(),
        by: crate::rows::By::Domain,
        contacts: Default::default(),
        assign: Default::default(),
    }))
}

/// True when a starter or template file carries sample rows for its own
/// tables only: every table its load_sample function writes is not bound to a
/// map object, so seeding it at publish never copies rows into the shared store.
pub(crate) fn own_sample_only(parts: &crate::appfile::Parts) -> bool {
    let Some(spec) = parts.functions.get("load_sample") else {
        return false;
    };
    let Some(code) = spec["code"].as_str() else {
        return false;
    };
    let Ok(schema) = crate::tables::schema_from(&parts.tables) else {
        return false;
    };
    let mut tables: Vec<String> = spec["writes"]
        .as_array()
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let mut rest = code;
    while let Some(at) = rest.find("db.insert('") {
        let tail = &rest[at + "db.insert('".len()..];
        let Some(end) = tail.find('\'') else {
            return false;
        };
        tables.push(tail[..end].to_owned());
        rest = &tail[end + 1..];
    }
    !tables.is_empty()
        && tables
            .iter()
            .all(|name| schema.table(name).is_some_and(|t| t.object.is_none()))
}

/// Launch with a row rule chosen before launch (an import's review). Without
/// one, the page's default rule applies. The rule is stored with the app and
/// sent with a hosted deploy, so it holds from the first call.
pub async fn publish_with(
    db: &Database,
    user: i64,
    mut input: Launch,
    rule: Option<crate::rows::Rule>,
) -> Outcome<Value> {
    let mut canonical_file: Option<String> = None;
    let mut file_parts: Option<crate::appfile::Parts> = None;
    if let Some(raw) = input.file.clone()
        && !raw.trim().is_empty()
    {
        let parts = crate::appfile::parse(&raw)?;
        crate::tables::preflight(&crate::tables::functions_from(&parts.functions)?)?;
        input.title = parts.title.clone();
        input.html = parts.html.clone();
        input.server = parts.server.clone();
        input.steps = Some(parts.steps.clone());
        input.ai_limit = Some(parts.ai_limit);
        input.assistant = parts.assistant.as_ref().map(|a| a.to_value());
        input.embed = parts.embed.as_ref().map(|origins| json!({"origins": origins}));
        canonical_file = Some(crate::appfile::write(&parts));
        file_parts = Some(parts);
    }
    if input.html.starts_with(
        "<!doctype html><html><body><script type=\"application/json\" id=\"untl-stock-v1\">",
    ) && (input.checks.is_none() || input.access_plan.is_none())
    {
        return Err(Error::bad(
            "Assign and rehearse each stock count before launching.",
        ));
    }
    if input.custom_domain && input.checks.is_none() {
        return Err(Error::bad(
            "Review every assigned view before using a custom address.",
        ));
    }
    let parsed_steps = crate::steps::parse_optional(input.steps.as_ref())?;
    let ai_limit = crate::steps::parse_ai_limit(input.ai_limit)?;
    if !parsed_steps.is_empty()
        && (input.access_plan.is_some()
            || input.checks.is_some()
            || input.embed_origin.is_some()
            || input.custom_domain)
    {
        return Err(Error::bad("AI steps are only available for link apps."));
    }
    let steps_value = crate::steps::steps_to_value(&parsed_steps);
    let remote = crate::cloud::origin().is_some();
    let auto_sample = file_parts.as_ref().is_some_and(own_sample_only);
    // Prefer the exact saved version. For an edited draft the last saved
    // page is authoritative too: omitting its default must not open the rows.
    let mut rule = rule;
    if rule.is_none() && let Some(parts) = &file_parts {
        let schema = crate::tables::schema_from(&parts.tables)?;
        if let Some(project) = input.project.clone().filter(|p| !p.is_empty()) {
            let file = canonical_file.clone();
            let saved = db.transact(move |conn, _| {
                crate::projects::project_row(conn, user, &project)?;
                Ok(conn.query_row(
                    "SELECT file FROM project_versions WHERE project=?1 AND file<>''
                     ORDER BY (file=?2) DESC, n DESC LIMIT 1",
                    params![project, file], |r| r.get::<_, String>(0),
                ).optional()?)
            }).await?;
            if let Some(saved) = saved {
                rule = default_rule(&crate::appfile::parse(&saved)?.html, &schema);
            }
        }
        rule = rule.or_else(|| default_rule(&parts.html, &schema));
    }
    let parsed_assistant = crate::assist::parse_assistant(input.assistant.as_ref())?;
    let parsed_embed = crate::assist::parse_embed(input.embed.as_ref(), remote)?;
    // Workspace sharing is a plain link app behind a sign-in gate: members of
    // the workspace (or only its owners) open it, nobody outside does. It does
    // not combine with assigned access, embeds, custom domains or AI steps.
    let share_mode: Option<String> = match input.share_with.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(mode @ ("workspace" | "owner")) => Some(mode.to_owned()),
        Some(_) => return Err(Error::bad("Choose who can open this app.")),
    };
    if share_mode.is_some() {
        if input.access_plan.is_some() {
            return Err(Error::bad("Choose one way to share this app."));
        }
        if !parsed_steps.is_empty()
            || parsed_assistant.is_some()
            || parsed_embed.is_some()
            || input.checks.is_some()
            || input.custom_domain
            || input.embed_origin.is_some()
            || input.require_sign_in
        {
            return Err(Error::bad(
                "Workspace sharing works for link apps without AI steps, embeds, custom domains or assigned access.",
            ));
        }
    }
    if (parsed_assistant.is_some() || parsed_embed.is_some())
        && (input.access_plan.is_some()
            || input.checks.is_some()
            || input.embed_origin.is_some()
            || input.custom_domain)
    {
        return Err(Error::bad(
            "The assistant and embed sites are only available for link apps.",
        ));
    }
    if let Some(parts) = &file_parts
        && crate::store::uses_objects(&parts.tables)
    {
        let tables = parts.tables.clone();
        db.transact(move |conn, _| {
            crate::store::ready(conn, user, &tables)
        })
        .await?;
    }
    if !remote
        && (!input.server.is_empty() || input.checks.is_some() || input.access_plan.is_some())
    {
        return Err(Error::bad(
            "Server actions, checked launches and assigned access require a configured cloud runtime.",
        ));
    }
    if input.project.as_deref().is_some_and(|p| !p.is_empty()) && canonical_file.is_none() {
        let parts = crate::appfile::Parts {
            title: input.title.clone(),
            html: crate::appfile::strip_blocks(&input.html),
            server: input.server.clone(),
            steps: steps_value.clone(),
            ai_limit,
            theme: None,
            assistant: parsed_assistant.clone(),
            embed: parsed_embed.clone(),
            ..Default::default()
        };
        canonical_file = Some(crate::appfile::write(&parts));
    }
    let (mut launch, versions, input, evidence, period) = db
        .transact(move |conn, now| {
            let prepared = rehearsal::prepare(conn, user, now, &input)?;
            let evidence = input
                .checks
                .as_ref()
                .map(|ids| prepared.approve(conn, user, now, ids))
                .transpose()?;
            Ok((
                prepared.app,
                prepared.versions,
                input,
                evidence,
                retention::policy(conn, user)?,
            ))
        })
        .await?;
    if let Some(parts) = &file_parts {
        if parts.tables.is_object() {
            launch["tables"] = parts.tables.clone();
        }
        if parts.functions.is_object() {
            launch["functions"] = parts.functions.clone();
        }
    }
    let guest_file = match &file_parts {
        Some(parts) => crate::appfile::guest_html(parts),
        None => crate::appfile::strip_blocks(&input.html),
    };
    launch["html"] = json!(guest_file);
    if let Some(mode) = &share_mode {
        launch["shareWith"] = json!(mode);
    }
    let access_plan = input.access_plan;
    let ident = launch["id"]
        .as_str()
        .ok_or_else(Error::internal)?
        .to_owned();
    // A hosted app that uses map objects gets its bindings with the deploy; a new
    // app's bindings start with no access until the owner grants it on the map.
    let mut sent_bindings = None;
    if remote && let Some(parts) = &file_parts {
        let tables = parts.tables.clone();
        let project = input.project.clone().filter(|p| !p.is_empty());
        sent_bindings = db
            .transact(move |conn, _| {
                crate::store::hosted_plan(conn, user, None, project.as_deref(), &tables)
            })
            .await?;
        crate::store::hosted_scope(&sent_bindings)?;
        if let Some(bindings) = &sent_bindings {
            launch["bindings"] = bindings.clone();
        }
    }
    // The hosted runtime keeps the workspace brand with the app, checked again
    // there, so its embed and own-domain pages carry it.
    if remote
        && let Some(brand) = db
            .transact(move |conn, _| crate::brand::load(conn, user))
            .await?
    {
        launch["brand"] = brand;
    }
    // The hosted runtime shows "Made with Untl" on free-plan pages and drops
    // it on paid plans. The server decides here, never the page.
    if remote {
        launch["madeWith"] = json!(crate::brand::made_with());
    }
    // An app that chose sign-in never answers its share link on the runtime,
    // and its row rule scopes rows there from the first call.
    if remote && input.require_sign_in {
        launch["requireSignIn"] = json!(true);
    }
    if remote && let Some(rule) = rule.clone() {
        launch["rowRule"] = db
            .transact(move |conn, _| {
                let mut value = crate::rows::rule_json(&rule);
                if let crate::rows::Rule::Match {
                    by: crate::rows::By::Company,
                    ..
                } = &rule
                {
                    value["contacts"]["store"] = json!(crate::store::store_id(conn, user)?);
                }
                Ok(value)
            })
            .await?;
    }
    // The contact objects the workspace's company rules read, this app's own
    // included: no outside caller of this app may write them.
    if remote {
        let own = match &rule {
            Some(crate::rows::Rule::Match {
                by: crate::rows::By::Company,
                contacts,
                ..
            }) => Some(contacts.object.clone()),
            _ => None,
        };
        launch["lockedContacts"] = db
            .transact(move |conn, _| {
                let mut locked = crate::rows::locked_contacts(conn, user)?;
                if let Some(own) = own
                    && !locked.contains(&own)
                {
                    locked.push(own);
                }
                Ok(json!(locked))
            })
            .await?;
    }
    let company_rule = matches!(
        &rule,
        Some(crate::rows::Rule::Match {
            by: crate::rows::By::Company,
            ..
        })
    );
    // A seeded story app carries the story marker with the deploy, so the
    // hosted runtime can offer the sample people on its public link (the
    // runtime still requires the demo workspace scope and the story title).
    let story_app = if std::env::var("UNTL_WORKSPACE_SCOPE").is_ok_and(|s| s.starts_with("demo:"))
        && let Some(project) = input.project.as_ref().filter(|p| !p.is_empty()).cloned()
    {
        db.transact(move |conn, _| {
            Ok(conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM project_versions WHERE project=?1 AND author=?2)",
                params![project, crate::demo::STORY],
                |r| r.get::<_, bool>(0),
            )?)
        })
        .await?
    } else {
        false
    };
    if story_app {
        launch["demoStory"] = json!(true);
    }
    let guest = if remote {
        Some(crate::cloud::deploy(launch.clone(), &input.server).await?)
    } else {
        None
    };
    let id = ident.clone();
    let project_file = canonical_file.clone();
    let saved=db.transact(move|conn,now|{
      let mut snap=json!({"data":launch["data"].take(),"links":launch["links"].take()});
      let reuse_selection: Vec<Value> = input.selection.iter()
          .map(|s| json!({"id":s.id,"fields":s.fields}))
          .collect();
      snap["reuse"] = json!({"selection":reuse_selection});
      let tables = launch["tables"].take();
      if tables.is_object() { snap["tables"] = tables; }
      let functions = launch["functions"].take();
      if functions.is_object() { snap["functions"] = functions; }
      if let Some(file) = &canonical_file {
          let parts = crate::appfile::parse(file)?;
          if let Some(theme) = parts.theme { snap["theme"] = json!(theme); }
      }
      if let Some(proof)=evidence{snap["verification"]=proof;}
      if input.require_sign_in { snap["requireSignIn"] = json!(true); }
      if let Some(mode) = &share_mode { snap["shareWith"] = json!(mode); }
      if story_app { snap["demoStory"] = json!(true); }
      let mut initial=json!({});
      if let Some(plan)=access_plan {
        // No local public grant or unsliced snapshot for assigned deployments.
        snap["accessPlan"]=plan;
        snap["embedOrigin"]=launch["embedOrigin"].take();
        if input.custom_domain {snap["customDomain"]=json!(true);}
        launch["token"]=Value::Null;
        let mut slots=launch["assignments"].take();
        for slot in slots.as_array_mut().ok_or_else(Error::internal)? {
            let obj=slot.as_object_mut().ok_or_else(Error::internal)?;
            obj.remove("data"); obj.remove("links");
            slot["revoked"]=json!(false);slot["version"]=json!(0);slot["state"]=json!({});
        }
        initial=json!({"assignments":slots,"history":[]});
      }
      conn.execute(
       "INSERT INTO custom_apps(id,owner,title,html,snapshot,created,deadline,access,state) VALUES(?,?,?,?,?,?,?,?,?)",
       params![id,user,launch["title"].as_str(),launch["html"].as_str(),snap.to_string(),launch["createdAt"].as_i64(),input.deadline,launch["token"].as_str(),initial.to_string()]
      )?;
      if period!=retention::policy(conn,user)? {return Err(Error::conflict("Archive settings changed. Review the retention period before launching."))}
      retention::capture(conn,user,&id)?;
      if let Some(rule)=&rule { crate::rows::store_rule(conn,user,&id,Some(rule),now)?; }
      crate::live::save_steps(conn,&id,&steps_value,ai_limit)?;
      if let Some(parts)=&file_parts { crate::hands::launch(conn,user,&id,&parts.feeds,&parts.actions)?; }
      if let Some(parts)=&file_parts { crate::store::sync(conn,user,&id,input.project.as_deref().filter(|p| !p.is_empty()),&parts.tables,now)?; }
      crate::assist::save(conn,&id,&parsed_assistant,&parsed_embed)?;
      for (product,version) in versions {
          conn.execute("INSERT INTO product_runs(product,app,version) VALUES(?,?,?)",params![product,id,version])?;
      }
      if let Some(draft_id)=&input.draft_id && !draft_id.is_empty() {
          conn.execute("DELETE FROM agent_drafts WHERE owner=? AND id=?", params![user,draft_id])?;
      }
      if let Some(host)=guest{conn.execute("INSERT INTO deployments(id,origin,server) VALUES(?,?,?)",params![id,host,input.server])?;}
      if let Some(file)=&project_file {
          let title=launch["title"].as_str().unwrap_or("Untitled app").to_owned();
          let project_id=match input.project.as_deref().filter(|p| !p.is_empty()) {
              Some(project_id)=>{
                  crate::projects::project_row(conn,user,project_id)?;
                  project_id.to_owned()
              }
              None=>{
                  let (project_id,_)=crate::projects::new_project(conn,user,&title,file,"Launched","You",now)?;
                  project_id
              }
          };
          let existing:Option<i64>=conn
              .query_row(
                  "SELECT n FROM project_versions WHERE project=?1 AND file=?2 ORDER BY n DESC LIMIT 1",
                  params![project_id,file],
                  |r| r.get(0),
              )
              .optional()?;
          let n=match existing {
              Some(n)=>n,
              None=>{
                  let version=crate::projects::insert_version(conn,&project_id,file,"Launched","You",now)?;
                  version["n"].as_i64().ok_or_else(Error::internal)?
              }
          };
          conn.execute("UPDATE project_versions SET released=1 WHERE project=?1 AND n=?2",params![project_id,n])?;
          conn.execute("UPDATE projects SET app=?1,live=?2,updated=?3 WHERE id=?4",params![id,n,now,project_id])?;
          conn.execute("UPDATE custom_apps SET project=?1 WHERE id=?2",params![project_id,id])?;
      }
      Ok(read(conn,Some(user),&id)?.0)
    }).await;
    if saved.is_err() && remote {
        crate::cloud::discard(&ident).await;
    }
    // A new company rule locks its contacts in the workspace's other hosted apps.
    if saved.is_ok() && remote && company_rule {
        crate::rows::push_workspace(db, user).await.map_err(|_| Error::bad(
            "The app is published, but some hosted apps did not receive the contact lock. Open Access and save the row rule again before sharing.",
        ))?;
    }
    if saved.is_ok() && remote && crate::hands::push(db, &ident).await.is_err() {
        eprintln!("App tool settings will be sent on the next change.");
    }
    // A starter opened from a template arrives with sample rows in its own
    // tables. Seed them once on publish so View as and the share link show the
    // same rows the draft preview did.
    if saved.is_ok() && auto_sample {
        if remote {
            if crate::cloud::owner_call(json!({
                "op": "fn", "id": ident, "name": "load_sample", "input": {},
                "caller": {"role": "owner", "email": null},
            }))
            .await
            .is_err()
            {
                eprintln!("Sample rows will load on the first click.");
            }
        } else {
            let key = ident.clone();
            let _ = db
                .transact(move |conn, now| {
                    crate::tables::seed_call(
                        conn,
                        &key,
                        "load_sample",
                        &json!({}),
                        &crate::actions::Caller::legacy(true),
                        now,
                    )
                })
                .await;
        }
    }
    if saved.is_ok() && remote && sent_bindings.is_some() {
        let app = ident.clone();
        let stored = db.transact(move |conn, _| crate::store::bindings_of(conn, &app)).await?;
        if stored != sent_bindings
            && crate::cloud::owner_call(json!({"op": "bindings", "id": ident, "bindings": stored
                .unwrap_or(json!({"on": false, "tables": {}}))}))
            .await
            .is_err()
        {
            eprintln!("Map object access will be sent on the next change.");
        }
    }
    saved
}
/// True when the app must not be opened by an anonymous share-link guest: an
/// import whose review chose sign-in stays private until published with it.
pub fn sign_in_required(snapshot: &str) -> bool {
    serde_json::from_str::<Value>(snapshot).is_ok_and(|s| s["requireSignIn"] == true)
}

/// Who a workspace-shared app opens for: anyone with the link, members of the
/// workspace after signing in, or only the workspace's owners.
pub fn share_with(snapshot: &str) -> Option<String> {
    serde_json::from_str::<Value>(snapshot)
        .ok()
        .and_then(|s| s["shareWith"].as_str().map(str::to_owned))
        .filter(|mode| mode == "workspace" || mode == "owner")
}

/// The signed-in viewer of a workspace-shared app, resolved from the session.
#[derive(Clone, Debug)]
pub struct ShareViewer {
    /// The stable member id of this account.
    pub id: String,
    pub name: String,
    pub email: String,
    /// The viewer's role in the app's workspace: owner, builder or viewer.
    pub role: &'static str,
}

/// What a share-link call may do: the viewer when the app is shared with the
/// workspace, the people who can open it, and its share mode.
#[derive(Clone, Debug, Default)]
pub struct ShareAccess {
    pub app: String,
    pub mode: Option<String>,
    pub viewer: Option<ShareViewer>,
    pub people: Vec<Value>,
}

impl ShareAccess {
    /// The runtime session for the viewer, when there is one and the app is hosted.
    pub async fn bearer(&self) -> Outcome<Option<String>> {
        match &self.viewer {
            Some(viewer) if crate::cloud::origin().is_some() => {
                Ok(Some(crate::cloud::viewer_session(&self.app, viewer).await?))
            }
            _ => Ok(None),
        }
    }

    /// Only a live session minted for this story app may cross the proxy.
    /// Workspace membership always takes precedence over a browser bearer.
    pub async fn guest_bearer(
        &self,
        db: &Database,
        headers: &HeaderMap,
        scope: &crate::api::WorkspaceScope,
    ) -> Outcome<Option<String>> {
        if self.mode.is_some() || !scope.is_demo() {
            return self.bearer().await;
        }
        let Some(raw) = crate::embed_token::bearer(headers) else {
            return Ok(None);
        };
        let scope = scope.clone();
        let app = self.app.clone();
        let raw = raw.to_owned();
        db.transact(move |conn, now| {
            let scope = scope.0.as_deref();
            if crate::demo::session_email(scope, conn, &app, &raw, now)?.is_some() {
                return Ok(Some(raw));
            }
            if crate::cloud::origin().is_some()
                && crate::demo::identity_people_in(scope, conn, &app, now)?.is_some()
            {
                return Err(Error::signed_out());
            }
            Ok(None)
        })
        .await
    }
}

fn member_id(conn: &Connection, user: i64) -> Outcome<String> {
    conn.execute(
        "INSERT OR IGNORE INTO member_ids(owner,id) VALUES(?1,?2)",
        params![user, token()],
    )?;
    Ok(conn.query_row("SELECT id FROM member_ids WHERE owner=?1", [user], |r| r.get(0))?)
}

/// The people who can open a workspace-shared app, by name and email. For an
/// owner-only preview that is the owners; never anyone outside the workspace.
pub fn workspace_people(conn: &Connection, workspace: i64, owners_only: bool) -> Outcome<Vec<Value>> {
    let (name, email): (String, String) = conn.query_row(
        "SELECT name,email FROM owners WHERE id=?1",
        [workspace],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut people = vec![json!({
        "id": member_id(conn, workspace)?, "name": name, "email": email, "role": "owner"
    })];
    let mut q = conn.prepare(
        "SELECT o.id,o.name,o.email,m.role FROM members m JOIN owners o ON o.id=m.user
         WHERE m.workspace=?1 ORDER BY m.added,o.id",
    )?;
    let rows = q.query_map([workspace], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (id, name, email, role) = row?;
        if owners_only && role != "owner" {
            continue;
        }
        people.push(json!({
            "id": member_id(conn, id)?, "name": name, "email": email, "role": role
        }));
    }
    Ok(people)
}

/// Refuse a share-link call for an app that chose sign-in, and resolve the
/// signed-in viewer of an app shared with the workspace or its owners. Fail
/// closed: without a session that is a member of the app's workspace, or
/// without the owner role for an owner-only app, the call is refused and no
/// member list leaves the server.
pub async fn share_open(db: &Database, h: &HeaderMap, key: &str) -> Outcome<ShareAccess> {
    let key = key.to_owned();
    let h = h.clone();
    db.transact(move |conn, _| {
        let row: Option<(String, i64, String)> = conn
            .query_row(
                "SELECT id,owner,snapshot FROM custom_apps WHERE access=?1",
                [&key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((app, workspace, snapshot)) = row else {
            return Ok(ShareAccess::default());
        };
        if sign_in_required(&snapshot) {
            return Err(Error::gone());
        }
        let Some(mode) = share_with(&snapshot) else {
            return Ok(ShareAccess { app, ..Default::default() });
        };
        let signed_out = || {
            Error::new(
                axum::http::StatusCode::UNAUTHORIZED,
                "Sign in to open this app.",
                None,
            )
        };
        let access = crate::members::access(conn, &h).map_err(|_| signed_out())?;
        let role = crate::members::role_of(conn, workspace, access.user)?.ok_or_else(|| {
            Error::new(
                axum::http::StatusCode::FORBIDDEN,
                "This app is shared with another workspace.",
                None,
            )
        })?;
        if mode == "owner" && role != crate::members::Role::Owner {
            return Err(Error::new(
                axum::http::StatusCode::FORBIDDEN,
                "Only owners of this workspace can open this app.",
                None,
            ));
        }
        let (name, email): (String, String) = conn
            .query_row(
                "SELECT name,email FROM owners WHERE id=?1",
                [access.user],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(signed_out)?;
        let viewer = ShareViewer {
            id: member_id(conn, access.user)?,
            name,
            email,
            role: role.name(),
        };
        let people = workspace_people(conn, workspace, mode == "owner")?;
        Ok(ShareAccess { app, mode: Some(mode), viewer: Some(viewer), people })
    })
    .await
}


pub(crate) fn read(conn: &Connection, user: Option<i64>, key: &str) -> Reply {
    let predicate = if user.is_some() {
        "owner=?1 AND id=?2"
    } else {
        "closed IS NULL AND access=?2 AND ?1 IS NULL"
    };
    let sql = format!(
        "SELECT id,title,created,deadline,closed,version,html,snapshot,state,access,release,project FROM custom_apps WHERE {predicate}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params![user, key])?;
    let r = rows.next()?.ok_or_else(|| {
        if user.is_some() {
            Error::missing()
        } else {
            Error::gone()
        }
    })?;
    if user.is_none() && sign_in_required(&r.get::<_, String>(7)?) {
        return Err(Error::gone());
    }
    let mut value = summary(r)?;
    if user.is_none() {
        let app_id: String = r.get(0)?;
        if let Some(at) = crate::guest_data::sign_in_at(conn, &app_id)? {
            value["signInAt"] = json!(at);
        }
        // A signed-out link visitor sees no rows when a row rule is set; the
        // page tells them why instead of saying the data has not arrived.
        if crate::rows::rule_of(conn, &app_id)?.is_some() {
            value["rowsScoped"] = json!(true);
        }
    }
    value["html"] = json!(r.get::<_, String>(6)?);
    let mut snapshot: Value = serde_json::from_str(&r.get::<_, String>(7)?)?;
    value["data"] = snapshot["data"].take();
    value["links"] = snapshot["links"].take();
    value["state"] = serde_json::from_str(&r.get::<_, String>(8)?)?;
    let release = r.get::<_, i64>(10)?;
    if release > 0 {
        value["release"] = json!(release);
    }
    if user.is_some() {
        if let Some(site) = crate::site::summary(conn, key)? {
            value["site"] = site;
        }
        value["project"] = json!(r.get::<_, Option<String>>(11)?);
        value["retentionDays"] = json!(retention::days(conn, key)?);
        value["deleteAfter"] = json!(retention::due(conn, key)?);
        if snapshot["verification"].is_object() {
            value["verification"] = snapshot["verification"].take();
        }
        if snapshot["summary"].is_object() {
            value["summary"] = snapshot["summary"].take();
        }
        if snapshot["questions"].is_array() {
            value["questions"] = snapshot["questions"].take();
        }
        if snapshot["reuse"].is_object() {
            value["reuse"] = snapshot["reuse"].take();
        }
        if snapshot["accessPlan"].is_object() {
            value["accessPlan"] = snapshot["accessPlan"].take();
            value["embedOrigin"] = snapshot["embedOrigin"].take();
            if snapshot["customDomain"] == true {
                value["customDomain"] = json!(true);
            }
        } else {
            value["token"] = json!(r.get::<_, Option<String>>(9)?);
        }
        if let Some(end) = crate::crm::end_of(conn, key)? {
            value["end"] = end;
        }
        if value["closedAt"].is_i64() && crate::cloud::origin().is_none() {
            value["outcome"] = local_outcome(conn, user.unwrap_or_default(), key, &snapshot)?;
        }
        if let Some((first, last)) = conn
            .query_row(
                "SELECT first,last FROM app_saves WHERE app=?1",
                [key],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?
        {
            value["firstSave"] = json!(first);
            value["lastSave"] = json!(last);
        }
        value["destinations"] = crate::products::destinations(conn, key)?;
        // Workspace-shared apps open on the Studio origin, where the session
        // cookie is checked, never on the public guest origin.
        let shared_with = share_with(&r.get::<_, String>(7)?);
        if let Some(mode) = &shared_with {
            value["shareWith"] = json!(mode);
        }
        if let Some((host, server, _)) = crate::cloud::deployment(conn, key)? {
            if shared_with.is_none() {
                value["guestOrigin"] = json!(host);
            }
            value["serverEnabled"] = json!(!server.is_empty());
            value["server"] = json!(server);
        }
        if let Some((steps, limit)) = conn
            .query_row(
                "SELECT steps,ai_limit FROM live_apps WHERE app=?1",
                [key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
        {
            value["steps"] = serde_json::from_str(&steps)?;
            value["aiLimit"] = json!(limit);
        }
    }
    let app_id = value["id"].as_str().unwrap_or(key).to_owned();
    let (assistant, embed) = crate::assist::load(conn, &app_id)?;
    if let Some(assistant) = &assistant {
        value["assistant"] = if user.is_some() {
            assistant.to_value()
        } else {
            assistant.public_value()
        };
    }
    if user.is_some()
        && let Some(origins) = &embed
    {
        value["embed"] = json!({"origins": origins});
    }
    if crate::voice::available() {
        value["voice"] = json!(true);
    }
    Ok(Json(value))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DomainChange {
    method: String,
    nonce: String,
}
/// One path for both kinds of address: the reviewed address of an app for
/// chosen people (method and nonce), and an owner's own subdomain for a link
/// app with end-user sign-in (method and hostname).
#[derive(Deserialize)]
#[serde(untagged)]
enum DomainRequest {
    Reviewed(DomainChange),
    Site(crate::site::SiteChange),
}
async fn change_domain(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(change): Json<DomainRequest>,
) -> Reply {
    let change = match change {
        DomainRequest::Reviewed(change) => change,
        DomainRequest::Site(change) => return crate::site::change(&db, h, id, change).await.map(Json),
    };
    if !matches!(change.method.as_str(), "verify" | "detach")
        || change.nonce.len() != 32
        || !change.nonce.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(Error::bad("Choose Verify or Disconnect for this address."));
    }
    let key = id.clone();
    db.transact(move |c, now| {
        let user = owner(c, &h)?;
        let app = read(c, Some(user), &key)?.0;
        if app["customDomain"] != true
            || !app["closedAt"].is_null()
            || app["deadline"].as_i64().unwrap_or(0) <= now
        {
            return Err(Error::gone());
        }
        Ok(())
    })
    .await?;
    let reply = crate::cloud::invoke(
        "untl-runtime-v1",
        json!({"op":"domain","id":id,"method":change.method,"nonce":change.nonce}),
    )
    .await?;
    if reply["ok"] != true {
        return Err(match reply["status"].as_u64() {
            Some(422) => Error::bad(
                "The DNS record has not matched yet. Check the name and value, then allow time for the change to reach Untl.",
            ),
            Some(409) => Error::conflict("The app changed. Reopen it before trying again."),
            Some(503) => Error::site_unavailable(),
            Some(404 | 410) => Error::gone(),
            _ => Error::bad("Could not update the address. Check its status before trying again."),
        });
    }
    Ok(Json(reply["result"].clone()))
}
async fn inspect(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    status(&db, user, id, false).await.map(Json)
}
async fn close(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    status(&db, user, id, true).await.map(Json)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeadlineChange {
    deadline: i64,
}
fn check_deadline(value: i64, now: i64) -> Outcome<()> {
    if value <= now {
        return Err(Error::bad("Choose an end time in the future."));
    }
    if value > now + 365 * 86_400_000 {
        return Err(Error::bad("Choose an end time within 365 days."));
    }
    Ok(())
}
async fn change_deadline(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<DeadlineChange>,
) -> Reply {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let key = id.clone();
    let remote = db
        .transact(move |conn, now| {
            let row = conn
                .query_row(
                    "SELECT a.closed,d.origin,d.retired FROM custom_apps a LEFT JOIN deployments d ON d.id=a.id WHERE a.id=?1 AND a.owner=?2",
                    params![key, user],
                    |r| {
                        Ok((
                            r.get::<_, Option<i64>>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, Option<i64>>(2)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            if row.0.is_some() {
                return Err(Error::conflict(
                    "Closed apps stay closed. Launch a new app to change the end time.",
                ));
            }
            check_deadline(input.deadline, now)?;
            Ok(row.1.is_some() && row.2 != Some(1))
        })
        .await?;
    if remote {
        crate::cloud::call_checked(json!({"op":"deadline","id":id,"deadline":input.deadline})).await?;
    }
    let key = id.clone();
    db.transact(move |conn, _| {
        let changed = conn.execute(
            "UPDATE custom_apps SET deadline=?1 WHERE id=?2 AND owner=?3 AND closed IS NULL",
            params![input.deadline, key, user],
        )?;
        if changed == 0 {
            return Err(Error::conflict(
                "Closed apps stay closed. Launch a new app to change the end time.",
            ));
        }
        Ok(read(conn, Some(user), &key)?.0)
    })
    .await
    .map(Json)
}
pub async fn status(db: &Database, user: i64, id: String, close: bool) -> Outcome<Value> {
    crate::cloud::sync(db, user, &id, close).await?;
    db.transact(move|conn,now|{
        if close {
            let stored: Option<(String, String)> = conn
                .query_row(
                    "SELECT html,snapshot FROM custom_apps WHERE id=?1 AND owner=?2 AND closed IS NULL",
                    params![id, user],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((html, snapshot)) = stored {
                let html = crate::appfile::strip_blocks(&html);
                let mut snap: Value = serde_json::from_str(&snapshot).unwrap_or_else(|_| json!({}));
                if let Some(old) = snap.get("html").and_then(Value::as_str) {
                    snap["html"] = json!(crate::appfile::strip_blocks(old));
                }
                conn.execute(
                    "UPDATE custom_apps SET closed=?1,access=NULL,html=?2,snapshot=?3 WHERE id=?4 AND owner=?5 AND closed IS NULL",
                    params![now, html, snap.to_string(), id, user],
                )?;
                crate::guest_data::purge_ended(conn, now)?;
            }
        }
        Ok(read(conn,Some(user),&id)?.0)
    }).await
}
/// What came of a closed app: its table rows, how many records were saved,
/// and the deal result. Local apps read `app_rows` directly (own tables and
/// bound map objects) so a closed app still counts; hosted apps ask the runtime.
async fn outcome(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Outcome<Json<Value>> {
    let user = db.transact(move |conn, _| owner(conn, &h)).await?;
    let ident = id.clone();
    let row = db
        .transact(move |conn, _| {
            let row = conn
                .query_row(
                    "SELECT title,created,deadline,closed,snapshot FROM custom_apps WHERE id=?1 AND owner=?2",
                    params![ident, user],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, Option<i64>>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(Error::missing)?;
            let hosted: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM deployments WHERE id=?1 AND retired=0)",
                [&ident],
                |r| r.get(0),
            )?;
            Ok((row, hosted))
        })
        .await?;
    let ((title, created, deadline, closed, snapshot), hosted) = row;
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or_else(|_| json!({}));
    let schema = crate::tables::schema_from(&snapshot["tables"]).unwrap_or_default();
    let mut tables = Vec::new();
    let mut records = 0i64;
    for table in &schema.tables {
        let rows: Vec<Value> = if hosted {
            let reply = crate::cloud::owner_call(
                json!({"op": "table", "id": id, "table": table.name}),
            )
            .await?;
            reply["rows"].as_array().cloned().unwrap_or_default()
        } else {
            let (key, tbl) = match &table.object {
                Some(object) => (crate::store::key_of(user), object.clone()),
                None => (id.clone(), table.name.clone()),
            };
            db.transact(move |conn, _| {
                let mut q = conn.prepare(
                    "SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq, id",
                )?;
                let rows = q
                    .query_map(params![key, tbl], |r| r.get::<_, String>(0))?
                    .map(|r| {
                        let text = r?;
                        Ok(serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({})))
                    })
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            })
            .await?
        };
        let count = rows.len() as i64;
        records += count;
        tables.push(json!({"name": table.name, "rows": rows, "count": count}));
    }
    let deal_id = id.clone();
    let deal = db
        .transact(move |conn, _| crate::crm::deal_of(conn, user, &deal_id))
        .await?;
    Ok(Json(json!({
        "id": id,
        "title": title,
        "createdAt": created,
        "deadline": deadline,
        "closedAt": closed,
        "tables": tables,
        "tablesKept": tables.len(),
        "records": records,
        "deal": deal,
    })))
}

/// The rows a local closed app saved, for the app read and the outcome route.
fn local_outcome(conn: &Connection, owner: i64, id: &str, snapshot: &Value) -> Outcome<Value> {
    let schema = crate::tables::schema_from(&snapshot["tables"]).unwrap_or_default();
    let mut tables = Vec::new();
    let mut records = 0i64;
    for table in &schema.tables {
        let (key, tbl) = match &table.object {
            Some(object) => (crate::store::key_of(owner), object.clone()),
            None => (id.to_owned(), table.name.clone()),
        };
        let mut q = conn.prepare("SELECT data FROM app_rows WHERE app=?1 AND tbl=?2 ORDER BY seq, id")?;
        let rows = q
            .query_map(params![key, tbl], |r| r.get::<_, String>(0))?
            .map(|r| {
                let text = r?;
                Ok(serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({})))
            })
            .collect::<rusqlite::Result<Vec<Value>>>()?;
        let count = rows.len() as i64;
        records += count;
        tables.push(json!({"name": table.name, "rows": rows, "count": count}));
    }
    Ok(json!({"tables": tables, "tablesKept": tables.len(), "records": records}))
}

async fn open(
    State(db): State<Database>,
    axum::Extension(scope): axum::Extension<crate::api::WorkspaceScope>,
    h: HeaderMap,
    Path(key): Path<String>,
) -> Reply {
    let access = share_open(&db, &h, &key).await?;
    let bearer = access.guest_bearer(&db, &h, &scope).await?;
    let hosted = crate::cloud::proxy_as(&db, &key, "", None, bearer.as_deref()).await?;
    // An older deployment may lack the story marker. Never offer a sign-in
    // the deployed runtime cannot honor.
    let offers_demo = hosted.as_ref().is_none_or(|reply| reply["demoIdentity"].is_object());
    let mut reply = if let Some(reply) = hosted {
        reply
    } else {
        let lookup = key.clone();
        db.transact(move |conn, _| read(conn, None, &lookup)).await?.0
    };
    crate::slack_front::on_guest_open(&db, &key).await;
    crate::usage::by_key(&db, &key, crate::usage::Kind::Open, "").await;

    // Only the operator's own scope and verified session can supply these fields.
    if let Some(object) = reply.as_object_mut() {
        object.remove("demoIdentity");
        object.remove("demoSignedIn");
    }
    if offers_demo && scope.is_demo() && access.mode.is_none() {
        let app = access.app.clone();
        let (people, signed_in) = db
            .transact(move |conn, now| {
                let scope = scope.0.as_deref();
                let people = crate::demo::identity_people_in(scope, conn, &app, now)?;
                let signed_in = match bearer.as_deref() {
                    Some(raw) => crate::demo::session_email(scope, conn, &app, raw, now)?,
                    None => None,
                };
                Ok((people, signed_in))
            })
            .await?;
        if let Some(people) = people {
            reply["demoIdentity"] = json!({"people": people});
            if let Some(email) = signed_in {
                reply["demoSignedIn"] = json!(email);
            }
        }
    }
    // The signed-in viewer and the people who can open a workspace-shared app
    // travel only in this answer, after the membership check above.
    if let Some(mode) = &access.mode {
        reply["shareWith"] = json!(mode);
        if let Some(viewer) = &access.viewer {
            reply["viewer"] = json!({
                "id": viewer.id, "name": viewer.name, "email": viewer.email, "role": viewer.role
            });
        }
        reply["people"] = json!(access.people);
        if let Some(object) = reply.as_object_mut() {
            object.remove("rowsScoped");
            object.remove("signInAt");
        }
    }
    Ok(Json(reply))
}
async fn action(
    State(db): State<Database>,
    h: HeaderMap,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Reply {
    let access = share_open(&db, &h, &key).await?;
    let bearer = access.bearer().await?;
    crate::cloud::proxy_as(&db, &key, "/action", Some(body), bearer.as_deref())
        .await?
        .map(Json)
        .ok_or_else(Error::gone)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write {
    version: i64,
    state: Value,
}
async fn save(
    State(db): State<Database>,
    h: HeaderMap,
    Path(key): Path<String>,
    Json(body): Json<Write>,
) -> Reply {
    let access = share_open(&db, &h, &key).await?;
    let bearer = access.bearer().await?;
    if let Some(reply) = crate::cloud::proxy_as(
        &db,
        &key,
        "",
        Some(json!({"state":body.state,"version":body.version})),
        bearer.as_deref(),
    )
    .await?
    {
        crate::usage::by_key(&db, &key, crate::usage::Kind::Save, "").await;
        return Ok(Json(reply));
    }
    let data = body.state.to_string();
    if !body.state.is_object() || data.len() > 256_000 {
        return Err(Error::bad("Store an object up to 256 KB."));
    }
    db.transact(move |conn, now| {
        let (id, current, snapshot) = conn
            .query_row(
                "SELECT id,version,snapshot FROM custom_apps WHERE access=?1 AND closed IS NULL",
                [&key],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)),
            )
            .optional()?
            .ok_or_else(Error::gone)?;
        if sign_in_required(&snapshot) {
            return Err(Error::gone());
        }
        if current != body.version {
            return Err(Error::conflict(
                "Another viewer saved changes. Reload before editing.",
            ));
        }
        conn.execute(
            "UPDATE custom_apps SET state=?1,version=version+1 WHERE access=?2",
            params![data, key],
        )?;
        record_save(conn, &id, now)?;
        crate::usage::record(conn, &id, crate::usage::LINK_VISITOR, crate::usage::Kind::Save, "", now)?;
        Ok(Json(json!({"version":current+1})))
    })
    .await
}

async fn owner_status(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    let headers = h.clone();
    let user = db.transact(move |conn, _| owner(conn, &headers)).await?;
    crate::cloud::sync(&db, user, &id, false).await?;
    db.transact(move |conn, _| {
        let result = conn
            .query_row(
                "SELECT version,closed IS NOT NULL,release,deadline FROM custom_apps WHERE owner=? AND id=?",
                params![owner(conn, &h)?, id],
                |r| {
                    let mut value = json!({"version":r.get::<_,i64>(0)?,"closed":r.get::<_,bool>(1)?,"deadline":r.get::<_,i64>(3)?});
                    let release: i64 = r.get(2)?;
                    if release > 0 { value["release"] = json!(release); }
                    Ok(value)
                },
            )
            .optional()?
            .ok_or_else(Error::missing)?;
        Ok(Json(result))
    })
    .await
}
async fn guest_status(State(db): State<Database>, h: HeaderMap, Path(key): Path<String>) -> Reply {
    let access = share_open(&db, &h, &key).await?;
    let bearer = access.bearer().await?;
    if let Some(reply) =
        crate::cloud::proxy_as(&db, &key, "/status?deadline=1", None, bearer.as_deref()).await?
    {
        return Ok(Json(reply));
    }
    db.transact(move |conn, _| {
        let v = conn
            .query_row(
                "SELECT version,release,deadline,snapshot FROM custom_apps WHERE access=? AND closed IS NULL",
                [key],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?)),
            )
            .optional()?
            .ok_or_else(Error::gone)?;
        if sign_in_required(&v.3) {
            return Err(Error::gone());
        }
        let mut value = json!({"version":v.0,"closed":false,"deadline":v.2});
        if v.1 > 0 { value["release"] = json!(v.1); }
        Ok(Json(value))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    #[serde(default)]
    server: String,
    title: String,
    html: String,
    #[serde(default)]
    steps: Option<Value>,
}
async fn save_skill(State(db): State<Database>, h: HeaderMap, Json(input): Json<Skill>) -> Reply {
    db.transact(move |conn, now| {
        let user = owner(conn, &h)?;
        let title = input.title.trim();
        label(title)?;
        let html = crate::appfile::strip_blocks(&input.html);
        generator::check(&html)?;
        let parsed_steps = crate::steps::parse_optional(input.steps.as_ref())?;
        let id = token();
        // Save only the title and code. Grants, data and results stay with the app.
        conn.execute(
            "INSERT INTO skills(id,owner,title,html,created) VALUES(?,?,?,?,?)",
            params![id, user, title, html, now],
        )?;
        if !input.server.is_empty() {
            if input.server.len() > 32000 {
                return Err(Error::bad("Keep the action under 32 KB."));
            }
            conn.execute(
                "INSERT INTO skill_actions(id,server) VALUES(?,?)",
                params![id, input.server],
            )?;
        }
        if !parsed_steps.is_empty() {
            conn.execute(
                "INSERT INTO skill_steps(id,steps) VALUES(?,?)",
                params![id, crate::steps::steps_to_value(&parsed_steps).to_string()],
            )?;
        }
        Ok(Json(json!({"id":id,"title":title,"createdAt":now})))
    })
    .await
}
async fn get_skill(State(db): State<Database>, h: HeaderMap, Path(id): Path<String>) -> Reply {
    db.transact(move |conn, _| {
        conn.query_row(
            "SELECT s.title,s.html,a.server,t.steps FROM skills s LEFT JOIN skill_actions a USING(id) LEFT JOIN skill_steps t USING(id) WHERE s.owner=? AND s.id=?",
            params![owner(conn, &h)?, id],
            |row| {
                let mut value=json!({"title":row.get::<_,String>(0)?,"html":row.get::<_,String>(1)?});
                if let Some(server)=row.get::<_,Option<String>>(2)?{value["server"]=json!(server);}
                if let Some(steps)=row.get::<_,Option<String>>(3)?{value["steps"]=serde_json::from_str(&steps).map_err(|_| rusqlite::Error::InvalidQuery)?;}
                Ok(Json(value))
            },
        )
        .optional()?
        .ok_or_else(Error::missing)
    })
    .await
}
async fn remove_skill(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Reply {
    db.transact(move |conn, _| {
        let count = conn.execute(
            "DELETE FROM skills WHERE owner=? AND id=?",
            params![owner(conn, &h)?, &id],
        )?;
        if count == 0 {
            return Err(Error::missing());
        }
        conn.execute("DELETE FROM skill_actions WHERE id=?", [&id])?;
        conn.execute("DELETE FROM skill_steps WHERE id=?", [&id])?;
        Ok(Json(json!({})))
    })
    .await
}
