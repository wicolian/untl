//! AG-UI (Agent-User Interaction Protocol) 1.0 endpoint for Untl builds.
//!
//! One `POST /api/agui/run` takes a `RunAgentInput` (thread id = project id,
//! run id, messages, state with the selected map objects, resume entries) and
//! answers with the AG-UI event stream: `text/event-stream` on a server that
//! can stream (self-host), or a JSON descriptor whose events are read from
//! `GET /api/agui/runs/{id}/events?after=N` (hosted, where API Gateway HTTP
//! APIs do not stream). The same events are kept for every run, so either
//! client reads the same stream.
//!
//! Untl's real build steps become AG-UI events: the intent and plan ride
//! state snapshots and deltas, each tool step (read, write, build, review,
//! finish) is a tool call with a result, reasoning summaries are reasoning
//! messages, the pre-build questions are interrupts that pause the run until
//! a resumed run answers them, and the end is `RUN_FINISHED` with the saved
//! version or `RUN_ERROR` with the plain reason.
use crate::{
    api::{Error, Outcome},
    builder::{self, Prepared, Start},
    context::Selection,
    db::Database,
    members::Role,
};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;

/// How long a finished run stays readable, the same as a local build.
const KEEP: Duration = Duration::from_secs(3600);
/// The protocol version this producer speaks.
const PROTOCOL: &str = "1.0";

pub fn routes() -> Router<Database> {
    Router::new()
        .route("/api/agui/run", post(run))
        .route("/api/agui/runs/{id}/events", get(events))
        .route("/api/agui/runs/{id}/cancel", post(cancel))
}

// ---------------------------------------------------------------- input

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct RunInput {
    thread_id: String,
    #[serde(default)]
    run_id: String,
    #[serde(default)]
    protocol_version: Option<String>,
    #[serde(default)]
    messages: Option<Vec<Value>>,
    #[serde(default)]
    state: Option<Value>,
    #[serde(default)]
    tools: Vec<Value>,
    #[serde(default)]
    context: Vec<Value>,
    #[serde(default)]
    forwarded_props: Option<Value>,
    #[serde(default)]
    resume: Vec<ResumeEntry>,
}

#[derive(Deserialize, Clone, Debug)]
#[allow(dead_code)]
struct ResumeEntry {
    #[serde(rename = "interruptId")]
    interrupt_id: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    payload: Option<Value>,
    #[serde(default)]
    metadata: Option<Value>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// The text of the last user message: a string, or the text parts of a list.
fn prompt_of(messages: &[Value]) -> String {
    for message in messages.iter().rev() {
        if message["role"].as_str() != Some("user") {
            continue;
        }
        let content = &message["content"];
        let text = match content {
            Value::String(s) => s.clone(),
            Value::Array(parts) => parts
                .iter()
                .filter(|p| p["type"].as_str() == Some("text"))
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        };
        if !text.trim().is_empty() {
            return text;
        }
    }
    String::new()
}

/// A client run id is kept when it is long enough to be unguessable; a short
/// or missing one is replaced by a fresh 32-byte token.
fn run_id_for(given: &str) -> String {
    let usable = given.len() >= 24
        && given.len() <= 128
        && given
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if usable { given.to_owned() } else { crate::model::token() }
}

/// A project id is a 32-byte token in lower hex. Any other thread id means a
/// new app.
fn project_of(thread_id: &str) -> Option<String> {
    (thread_id.len() == 64 && thread_id.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| thread_id.to_ascii_lowercase())
}

// ---------------------------------------------------------------- store

struct RunEntry {
    owner: i64,
    run_id: String,
    thread_id: String,
    at: Instant,
    inner: Mutex<RunInner>,
    cancel: Arc<AtomicBool>,
    version: watch::Sender<u64>,
}

struct RunInner {
    events: Vec<Value>,
    steps: Vec<Value>,
    preview: Option<(u64, String)>,
    terminal: bool,
    status: &'static str,
    mapper: Mapper,
    version: u64,
}

impl RunEntry {
    fn new(owner: i64, thread_id: String, run_id: String, cancel: Arc<AtomicBool>) -> Arc<Self> {
        let (version, _) = watch::channel(0u64);
        Arc::new(Self {
            owner,
            run_id,
            thread_id,
            at: Instant::now(),
            inner: Mutex::new(RunInner {
                events: Vec::new(),
                steps: Vec::new(),
                preview: None,
                terminal: false,
                status: "running",
                mapper: Mapper::default(),
                version: 0,
            }),
            cancel,
            version,
        })
    }

    fn emit(&self, events: Vec<Value>) {
        if events.is_empty() {
            return;
        }
        if let Ok(mut inner) = self.inner.lock() {
            for event in events {
                inner.events.push(event);
            }
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }

    fn on_step(&self, mut step: Value) {
        if let Ok(mut inner) = self.inner.lock() {
            let preview = builder::take_preview(&mut step);
            put_step(&mut inner.steps, step.clone());
            let events = inner.mapper.on_step(&step);
            inner.events.extend(events);
            if let Some(html) = preview {
                let id = step["id"].as_u64().unwrap_or_default();
                inner.preview = Some((id, html));
                inner.events.push(state_delta(vec![json!({
                    "op": "add", "path": "/previewUrl", "value": format!("events?preview={id}")
                })]));
            }
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }

    fn finish_success(&self, result: Value) {
        if let Ok(mut inner) = self.inner.lock() {
            let mut events = inner.mapper.close_open("ok");
            let project = result["project"].as_str().unwrap_or_default().to_owned();
            let mut delta = vec![
                json!({"op": "replace", "path": "/phase", "value": "done"}),
                json!({"op": "replace", "path": "/project", "value": project}),
            ];
            if let Some(n) = result["version"]["n"].as_i64() {
                delta.push(json!({"op": "add", "path": "/version", "value": n}));
            }
            events.push(state_delta(delta));
            let text = result["answer"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| result["summary"].as_str())
                .unwrap_or("");
            if !text.trim().is_empty() {
                let message_id = format!("msg-{}-final", result["project"].as_str().unwrap_or_default());
                events.push(text_start(&message_id));
                events.push(text_content(&message_id, text));
                events.push(text_end(&message_id));
            }
            let mut out = result;
            out["steps"] = json!(inner.steps);
            let usage = usage_of(&out);
            let mut finished = json!({
                "type": "RUN_FINISHED",
                "threadId": self.thread_id,
                "runId": self.run_id,
                "timestamp": now_ms(),
                "outcome": {"type": "success"},
                "result": out,
            });
            if let Some(usage) = usage {
                finished["usage"] = json!([usage]);
            }
            events.push(finished);
            for event in events {
                inner.events.push(event);
            }
            inner.terminal = true;
            inner.status = "done";
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }

    fn finish_error(&self, message: &str, code: Option<&str>) {
        if let Ok(mut inner) = self.inner.lock() {
            let mut events = inner.mapper.close_open("fail");
            events.push(state_delta(vec![
                json!({"op": "replace", "path": "/phase", "value": "failed"}),
            ]));
            let mut error = json!({
                "type": "RUN_ERROR",
                "threadId": self.thread_id,
                "runId": self.run_id,
                "timestamp": now_ms(),
                "message": message,
            });
            if let Some(code) = code {
                error["code"] = json!(code);
            }
            events.push(error);
            for event in events {
                inner.events.push(event);
            }
            inner.terminal = true;
            inner.status = "failed";
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }

    fn finish_cancelled(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            let mut events = inner.mapper.close_open("fail");
            events.push(state_delta(vec![
                json!({"op": "replace", "path": "/phase", "value": "cancelled"}),
            ]));
            events.push(json!({
                "type": "RUN_FINISHED",
                "threadId": self.thread_id,
                "runId": self.run_id,
                "timestamp": now_ms(),
                "outcome": {"type": "cancelled"},
            }));
            for event in events {
                inner.events.push(event);
            }
            inner.terminal = true;
            inner.status = "cancelled";
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }

    fn interrupt(&self, interrupt: Value) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.events.push(json!({
                "type": "RUN_FINISHED",
                "threadId": self.thread_id,
                "runId": self.run_id,
                "timestamp": now_ms(),
                "outcome": {"type": "interrupt", "interrupts": [interrupt]},
            }));
            inner.terminal = true;
            inner.status = "interrupted";
            inner.version += 1;
            let v = inner.version;
            drop(inner);
            let _ = self.version.send(v);
        }
    }
}

static RUNS: LazyLock<Mutex<HashMap<String, Arc<RunEntry>>>> = LazyLock::new(Default::default);

fn put_step(steps: &mut Vec<Value>, step: Value) {
    match steps.iter_mut().rev().find(|s| s["id"] == step["id"]) {
        Some(old) => *old = step,
        None => steps.push(step),
    }
    steps.retain(|s| s["state"] != "gone");
}

fn lookup(id: &str) -> Option<Arc<RunEntry>> {
    let mut runs = RUNS.lock().ok()?;
    runs.retain(|_, r| r.at.elapsed() < KEEP);
    runs.get(id).cloned()
}

// ---------------------------------------------------------------- handlers

#[derive(Deserialize)]
struct Cursor {
    #[serde(default)]
    after: usize,
    preview: Option<u64>,
}

/// Who is calling, and may they build? Same session and roles as the builder
/// routes: owner and builder, never a viewer.
async fn builder_access(db: &Database, h: &HeaderMap) -> Outcome<crate::members::Access> {
    let headers = h.clone();
    let access = db
        .transact(move |conn, _| crate::members::access(conn, &headers))
        .await?;
    if access.role == Role::Viewer {
        return Err(Error::forbidden(
            "Your role in this workspace cannot do this. Ask a workspace owner.",
        ));
    }
    Ok(access)
}

async fn run(
    State(db): State<Database>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Outcome<Response> {
    let access = builder_access(&db, &h).await?;
    let input: RunInput = serde_json::from_value(body)
        .map_err(|e| Error::bad_text(format!("Invalid RunAgentInput: {e}")))?;
    if input.thread_id.trim().is_empty() {
        return Err(Error::bad("threadId is required."));
    }
    let messages = input
        .messages
        .as_ref()
        .ok_or_else(|| Error::bad("messages is required."))?;
    let prompt = prompt_of(messages);
    if prompt.trim().is_empty() {
        return Err(Error::bad("Send a user message with the request."));
    }
    let state = match input.state.clone() {
        None => json!({}),
        Some(Value::Object(map)) => Value::Object(map),
        Some(_) => return Err(Error::bad("state must be a JSON object.")),
    };
    let checked = state["checked"].as_bool().unwrap_or(false);
    let mut selection: Vec<Selection> = serde_json::from_value(
        state.get("selection").cloned().unwrap_or_else(|| json!([])),
    )
    .map_err(|_| Error::bad("state.selection must be a list of {id, fields}."))?;
    let thread_project = state["project"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| project_of(&input.thread_id));
    let fault = state["fault"].as_str().unwrap_or_default().to_owned();
    let mut asked: Vec<Value> = state["asked"].as_array().cloned().unwrap_or_default();
    let intent_in = state.get("intent").cloned().filter(|v| !v.is_null());
    let plan_in = state.get("plan").cloned().filter(|v| !v.is_null());

    // Resume entries answer the interrupts of the run this continues. The
    // protocol keeps no server-side pause: the answer rides the new input.
    let mut key_cancelled = false;
    for entry in &input.resume {
        let resolved = entry.status != "cancelled";
        let payload = entry.payload.clone().unwrap_or(Value::Null);
        match entry.interrupt_id.as_str() {
            "data" if resolved => {
                if payload["kind"].as_str() == Some("data") {
                    if let (Some(id), Some(fields)) = (
                        payload["datasetId"].as_str(),
                        payload["fields"].as_array(),
                    ) {
                        let fields: Vec<String> = fields
                            .iter()
                            .filter_map(|f| f.as_str().map(str::to_owned))
                            .collect();
                        if !id.is_empty() && !fields.is_empty() && selection.is_empty() {
                            selection.push(Selection { id: id.to_owned(), fields });
                        }
                    }
                    asked.push(payload);
                }
            }
            "intent" if resolved => {
                let answer = payload["answer"].as_str().unwrap_or_default().trim();
                if payload["kind"].as_str() == Some("intent") && !answer.is_empty() {
                    asked.push(json!({"kind": "intent", "answer": answer}));
                }
            }
            "key" if !resolved || payload["cancel"].as_bool() == Some(true) => {
                key_cancelled = true;
            }
            _ => {}
        }
    }
    let has_data_answer = asked.iter().any(|a| a["kind"].as_str() == Some("data"));
    let has_intent_answer = asked.iter().any(|a| a["kind"].as_str() == Some("intent"));

    // The data ask runs before prepare so an attached list can join the
    // selection, the same way the Studio chat attaches it.
    let mut data_interrupt = None;
    if !checked
        && thread_project.is_none()
        && selection.is_empty()
        && plan_in.is_none()
        && !has_data_answer
    {
        let prompt_for_ask = prompt.clone();
        let decision = db
            .transact(move |conn, _| {
                builder::data_ask(conn, access.workspace, &prompt_for_ask, false, false)
            })
            .await?;
        if decision["ask"].is_object() {
            data_interrupt = Some(decision["ask"].clone());
        } else if let Some(attach) = decision["attach"].as_array() {
            let extra: Vec<Selection> =
                serde_json::from_value(Value::Array(attach.clone())).unwrap_or_default();
            selection.extend(extra);
        }
    }

    let start = Start {
        prompt: prompt.clone(),
        selection: selection.clone(),
        project: thread_project.clone(),
        fault: fault.clone(),
        asked: asked.clone(),
        intent: intent_in.clone(),
        plan: plan_in.clone(),
    };
    let headers = h.clone();
    let mut prepared: Prepared = db
        .transact(move |conn, _| builder::prepare_studio(conn, &headers, start))
        .await?;
    // "Change this app anyway" skips only the different-app part of the check.
    prepared.skip_different_app = state["skipDifferentApp"].as_bool().unwrap_or(false);

    // The intent step asks one short question when something essential is
    // missing; otherwise the build carries on with the intent it read.
    let mut intent_interrupt = None;
    if !checked
        && data_interrupt.is_none()
        && thread_project.is_none()
        && prepared.plan.is_none()
        && intent_in.is_none()
        && !has_intent_answer
        && let Some((intent, _model)) = builder::intent_for(&prepared).await
        && let Some(question) = builder::intent::question(&intent)
    {
        let args = json!({
            "question": question,
            "who": intent.who,
            "job": intent.job,
        });
        intent_interrupt = Some(json!({
            "id": "intent",
            "reason": "ask_intent",
            "message": question,
            "responseSchema": {
                "type": "object",
                "properties": {
                    "kind": {"const": "intent"},
                    "answer": {"type": "string"},
                    "skip": {"type": "boolean"},
                },
                "required": ["kind"],
            },
            "metadata": {
                "tool": "ask_intent",
                "args": args,
                "intent": intent,
            },
        }));
    }

    // No model is available on this server: ask for a key or to switch to
    // Nexus Auto, the same card Studio shows.
    let mut key_interrupt = None;
    if !checked
        && data_interrupt.is_none()
        && intent_interrupt.is_none()
        && !key_cancelled
        && !crate::engine::enabled()
    {
        let reason = "Nexus Auto is not on for this workspace. Add your own model key to build this; your request is kept.";
        let args = json!({
            "reason": reason,
            "provider": "anthropic",
            "model": "",
            "providers": [],
            "nexus": false,
        });
        key_interrupt = Some(json!({
            "id": "key",
            "reason": "ask_key",
            "message": reason,
            "responseSchema": {
                "type": "object",
                "properties": {
                    "kind": {"const": "key"},
                    "provider": {"type": "string"},
                    "model": {"type": "string"},
                    "key": {"type": "string"},
                    "nexus": {"type": "boolean"},
                    "cancel": {"type": "boolean"},
                },
                "required": ["kind"],
            },
            "metadata": {"tool": "ask_key", "args": args},
        }));
    }

    let interrupt = data_interrupt
        .map(|args| {
            json!({
                "id": "data",
                "reason": "ask_data",
                "message": args["title"].as_str().unwrap_or("Where does the data come from?"),
                "responseSchema": {
                    "type": "object",
                    "properties": {
                        "kind": {"const": "data"},
                        "via": {"enum": ["sample", "list", "csv", "database", "oauth", "skip"]},
                        "name": {"type": "string"},
                        "datasetId": {"type": "string"},
                        "fields": {"type": "array", "items": {"type": "string"}},
                    },
                    "required": ["kind", "via"],
                },
                "metadata": {"tool": "ask_data", "args": args},
            })
        })
        .or(intent_interrupt)
        .or(key_interrupt);

    if interrupt.is_none() && !key_cancelled && prepared.project.is_none() {
        let ticket = state.get("mobbinTicket").and_then(Value::as_str).filter(|_| prepared.plan.is_some());
        prepared.references = crate::oauth::mobbin::references(&db, prepared.owner, &prepared.prompt, ticket).await.0;
    }

    // The hosted operator runs the build outside this request: it gets the
    // checked request (or the interrupt) back and owns the run and its cursor.
    if std::env::var("UNTL_BUILD_PREPARE").as_deref() == Ok("1") {
        let snapshot = state_snapshot(&input.thread_id, &prepared, &selection, &state, &asked);
        return Ok(Json(json!({
            "agui": true,
            "prepared": prepared,
            "interrupt": interrupt,
            "keyCancelled": key_cancelled,
            "threadId": input.thread_id,
            "snapshot": snapshot,
        }))
        .into_response());
    }

    let cancel = Arc::new(AtomicBool::new(false));
    let mut run_id = run_id_for(&input.run_id);
    {
        let mut runs = RUNS.lock().map_err(|_| Error::internal())?;
        runs.retain(|_, r| r.at.elapsed() < KEEP);
        if runs.contains_key(&run_id) {
            run_id = crate::model::token();
        }
        let entry = begin_run(
            access.workspace,
            &input.thread_id,
            &run_id,
            &prepared,
            &selection,
            &state,
            &asked,
            cancel.clone(),
        );
        runs.insert(run_id.clone(), entry);
    }
    let entry = lookup(&run_id).ok_or_else(Error::internal)?;


    if let Some(interrupt) = interrupt {
        // The intent read with the question rides state, so the resumed run
        // can carry it back without asking the model again.
        if let Some(intent) = interrupt
            .pointer("/metadata/intent")
            .cloned()
            .filter(|v| !v.is_null())
        {
            entry.emit(vec![state_delta(vec![json!({
                "op": "add",
                "path": "/intent",
                "value": intent,
            })])]);
        }
        entry.interrupt(interrupt);
        return Ok(reply(entry, &h));
    }
    if key_cancelled {
        entry.finish_cancelled();
        return Ok(reply(entry, &h));
    }

    // One short check before any model slot is reserved or the agent loop starts.
    // A refusal or a new-app suggestion ends the run with no build and no slot.
    {
        let app = (!prepared.fresh).then_some((prepared.title.as_str(), prepared.summary.as_str()));
        let app_id = prepared.project.clone().unwrap_or_else(|| "new".to_owned());
        let check_key = crate::engine::key().unwrap_or_default();
        match crate::builder::request_check::decide(
            crate::engine::NEXUS_ENDPOINT,
            &check_key,
            &prepared.prompt,
            app,
            prepared.skip_different_app,
            &app_id,
        )
        .await
        {
            crate::builder::request_check::Decision::Build => prepared.check_done = true,
            crate::builder::request_check::Decision::Refused(message) => {
                entry.finish_error(&message, Some("request_refused"));
                return Ok(reply(entry, &h));
            }
            crate::builder::request_check::Decision::NewApp { prompt, title } => {
                entry.finish_success(json!({
                    "check": "new_app",
                    "suggestedPrompt": prompt,
                    "title": title,
                }));
                return Ok(reply(entry, &h));
            }
        }
    }

    // Reserve the model call before the task starts so a refused reservation
    // ends the run with RUN_ERROR instead of starting work that cannot run.
    let key = match crate::engine::reserve() {
        Ok(key) => key,
        Err(error) => {
            entry.finish_error(error.message(), Some("engine_unavailable"));
            return Ok(reply(entry, &h));
        }
    };
    let db2 = db.clone();
    let workspace = access.workspace;
    let project = prepared.project.clone();
    let prompt2 = prepared.prompt.clone();
    let sandbox = builder::sandbox::Sandbox::configured();
    let worker = entry.clone();
    tokio::spawn(async move {
        execute_at(
            db2,
            workspace,
            project,
            prompt2,
            prepared,
            worker,
            cancel,
            crate::engine::NEXUS_ENDPOINT,
            &key,
            &sandbox,
        )
        .await;
    });
    Ok(reply(entry, &h))
}


/// Open a run in the store: `RUN_STARTED` first, then the state snapshot with
/// the selected map objects, the intent and the plan.
#[allow(clippy::too_many_arguments)]
fn begin_run(
    owner: i64,
    thread_id: &str,
    run_id: &str,
    prepared: &Prepared,
    selection: &[Selection],
    state: &Value,
    asked: &[Value],
    cancel: Arc<AtomicBool>,
) -> Arc<RunEntry> {
    let entry = RunEntry::new(owner, thread_id.to_owned(), run_id.to_owned(), cancel);
    entry.emit(vec![json!({
        "type": "RUN_STARTED",
        "threadId": thread_id,
        "runId": run_id,
        "protocolVersion": PROTOCOL,
        "timestamp": now_ms(),
    })]);
    entry.emit(vec![state_snapshot(thread_id, prepared, selection, state, asked)]);
    entry
}

/// Run the build for a stored run entry and close it with the AG-UI events.
/// Separate from the handler so tests drive it with a fake Nexus and sandbox.
#[allow(clippy::too_many_arguments)]
async fn execute_at(
    db: Database,
    workspace: i64,
    project: Option<String>,
    prompt: String,
    prepared: Prepared,
    entry: Arc<RunEntry>,
    cancel: Arc<AtomicBool>,
    endpoint: &str,
    key: &str,
    sandbox: &builder::sandbox::Sandbox,
) {
    let feed = entry.clone();
    let sink = Box::new(move |step| feed.on_step(step));
    let skip_different_app = prepared.skip_different_app;
    let ending = builder::work_checked_at(
        prepared,
        sink,
        cancel,
        endpoint,
        key,
        sandbox,
        skip_different_app,
    )
    .await;
    if ending.cancelled() {
        crate::engine::refund();
        entry.finish_cancelled();
        return;
    }
    let saved = builder::store(&db, workspace, project, &prompt, ending).await;
    match saved {
        Ok(result) => {
            // A refused request or a new-app suggestion builds nothing, so
            // give back the model slot reserved before the check ran.
            if result["check"] == "new_app" {
                crate::engine::refund();
            }
            entry.finish_success(result)
        }
        Err(error) => {
            crate::engine::refund();
            entry.finish_error(error.message(), error.code());
        }
    }
}

fn reply(entry: Arc<RunEntry>, h: &HeaderMap) -> Response {
    let wants_stream = h
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.contains("text/event-stream"));
    if wants_stream {
        sse_response(entry)
    } else {
        let run_id = entry.run_id.clone();
        let status = entry
            .inner
            .lock()
            .map(|i| i.status)
            .unwrap_or("running");
        Json(json!({
            "runId": run_id,
            "threadId": entry.thread_id,
            "state": status,
            "cursor": 0,
            "eventsUrl": format!("/api/agui/runs/{run_id}/events"),
        }))
        .into_response()
    }
}

fn sse_response(entry: Arc<RunEntry>) -> Response {
    let rx = entry.version.subscribe();
    let stream = futures_util::stream::unfold(
        (entry, 0usize),
        move |(entry, mut cursor)| {
            let mut rx = rx.clone();
            async move {
                loop {
                    let (events, terminal) = {
                        let Ok(inner) = entry.inner.lock() else { return None };
                        (inner.events[cursor..].to_vec(), inner.terminal)
                    };
                    if !events.is_empty() {
                        cursor += events.len();
                        let mut text = String::new();
                        for event in &events {
                            text.push_str("data: ");
                            text.push_str(
                                &serde_json::to_string(event).unwrap_or_else(|_| "{}".into()),
                            );
                            text.push_str("\n\n");
                        }
                        return Some((Ok::<String, Infallible>(text), (entry, cursor)));
                    }
                    if terminal {
                        return None;
                    }
                    match tokio::time::timeout(Duration::from_secs(15), rx.changed()).await {
                        Ok(Ok(())) => continue,
                        Ok(Err(_)) => return None,
                        Err(_) => {
                            return Some((
                                Ok(": keep-alive\n\n".to_owned()),
                                (entry, cursor),
                            ));
                        }
                    }
                }
            }
        },
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::CONNECTION, "keep-alive")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| Error::internal().into_response())
}

async fn events(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(cursor): Query<Cursor>,
) -> Outcome<Json<Value>> {
    let access = builder_access(&db, &h).await?;
    let entry = lookup(&id).ok_or_else(Error::missing)?;
    if entry.owner != access.workspace {
        return Err(Error::missing());
    }
    let inner = entry.inner.lock().map_err(|_| Error::internal())?;
    if let Some(id) = cursor.preview {
        let (_, html) = inner.preview.as_ref().filter(|(n, _)| *n == id).ok_or_else(Error::missing)?;
        return Ok(Json(json!({"html": html})));
    }
    let start = cursor.after.min(inner.events.len());
    let events = inner.events[start..].to_vec();
    let next = start + events.len();
    Ok(Json(json!({
        "runId": id,
        "threadId": entry.thread_id,
        "state": inner.status,
        "done": inner.terminal,
        "next": next,
        "events": events,
    })))
}

async fn cancel(
    State(db): State<Database>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(_): Json<Value>,
) -> Outcome<Json<Value>> {
    let access = builder_access(&db, &h).await?;
    let entry = lookup(&id).ok_or_else(Error::missing)?;
    if entry.owner != access.workspace {
        return Err(Error::missing());
    }
    entry.cancel.store(true, Ordering::Relaxed);
    Ok(Json(json!({"id": id, "cancelled": true})))
}

// ---------------------------------------------------------------- events

fn state_snapshot(
    thread_id: &str,
    prepared: &Prepared,
    selection: &[Selection],
    state: &Value,
    asked: &[Value],
) -> Value {
    let datasets = prepared.metadata["datasets"].as_array().cloned().unwrap_or_default();
    let objects: Vec<Value> = selection
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let set = datasets.get(i);
            json!({
                "id": s.id,
                "fields": s.fields,
                "name": set.and_then(|d| d["name"].as_str()).unwrap_or(""),
                "count": set.and_then(|d| d["count"].as_u64()).unwrap_or(0),
            })
        })
        .collect();
    let intent = prepared
        .intent
        .as_ref()
        .and_then(|i| serde_json::to_value(i).ok())
        .or_else(|| state.get("intent").cloned())
        .unwrap_or(Value::Null);
    let plan = prepared
        .plan
        .as_ref()
        .and_then(|p| serde_json::to_value(p).ok())
        .or_else(|| state.get("plan").cloned())
        .unwrap_or(Value::Null);
    json!({
        "type": "STATE_SNAPSHOT",
        "timestamp": now_ms(),
        "snapshot": {
            "threadId": thread_id,
            "project": prepared.project,
            "phase": "building",
            "selection": objects,
            "intent": intent,
            "plan": plan,
            "asked": asked,
        }
    })
}

fn state_delta(delta: Vec<Value>) -> Value {
    json!({"type": "STATE_DELTA", "timestamp": now_ms(), "delta": delta})
}

fn text_start(message_id: &str) -> Value {
    json!({"type": "TEXT_MESSAGE_START", "timestamp": now_ms(), "messageId": message_id, "role": "assistant"})
}

fn text_content(message_id: &str, delta: &str) -> Value {
    json!({"type": "TEXT_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": message_id, "delta": delta})
}

fn text_end(message_id: &str) -> Value {
    json!({"type": "TEXT_MESSAGE_END", "timestamp": now_ms(), "messageId": message_id})
}

fn usage_of(result: &Value) -> Option<Value> {
    let receipt = result.get("receipt")?.as_object()?;
    let mut usage = serde_json::Map::new();
    if let Some(provider) = receipt.get("provider").and_then(Value::as_str) {
        usage.insert("provider".into(), json!(provider));
    }
    if let Some(model) = receipt.get("model").and_then(Value::as_str) {
        usage.insert("model".into(), json!(model));
    }
    for (from, to) in [
        ("promptTokens", "inputTokens"),
        ("completionTokens", "outputTokens"),
        ("tokens", "totalTokens"),
    ] {
        if let Some(v) = receipt.get(from).and_then(Value::as_u64) {
            usage.insert(to.into(), json!(v));
        }
    }
    (!usage.is_empty()).then_some(Value::Object(usage))
}

fn tool_name(kind: &str) -> String {
    match kind {
        "read" => "read_file".into(),
        "write" => "write_file".into(),
        "build" => "build".into(),
        "finish" => "finish".into(),
        "review" => "review".into(),
        "skills" => "load_skills".into(),
        "starter" => "starter".into(),
        "cite" => "cite".into(),
        "fallback" => "fallback".into(),
        other => other.to_owned(),
    }
}

#[derive(Default)]
struct Mapper {
    calls: HashMap<u64, CallState>,
    thinks: HashMap<u64, ThinkState>,
    seq: u64,
}

struct CallState {
    call_id: String,
    tool: String,
    done: bool,
    detail: String,
}

struct ThinkState {
    span: String,
    message: String,
    text: String,
}

impl Mapper {
    fn on_step(&mut self, step: &Value) -> Vec<Value> {
        let mut out = Vec::new();
        let id = step["id"].as_u64().unwrap_or(0);
        let kind = step["kind"].as_str().unwrap_or("");
        let state = step["state"].as_str().unwrap_or("ok");
        let text = step["text"].as_str().unwrap_or("");
        let detail = step["detail"].as_str().unwrap_or("");
        let ms = step["ms"].as_u64().unwrap_or(0);
        match kind {
            "think" => self.on_think(id, state, text, &mut out),
            "reason" => {
                if !text.trim().is_empty() {
                    let span = format!("reason-{id}");
                    let message = format!("reason-msg-{id}");
                    out.push(json!({"type": "REASONING_START", "timestamp": now_ms(), "messageId": span}));
                    out.push(json!({"type": "REASONING_MESSAGE_START", "timestamp": now_ms(), "messageId": message, "role": "reasoning"}));
                    out.push(json!({"type": "REASONING_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": message, "delta": text}));
                    out.push(json!({"type": "REASONING_MESSAGE_END", "timestamp": now_ms(), "messageId": message}));
                    out.push(json!({"type": "REASONING_END", "timestamp": now_ms(), "messageId": span}));
                }
            }
            "intent" => {
                out.push(state_delta(vec![json!({
                    "op": "add",
                    "path": "/intent",
                    "value": {"summary": text, "detail": detail},
                })]));
            }
            _ => self.on_call(id, kind, state, text, detail, ms, &mut out),
        }
        out
    }

    fn on_think(&mut self, id: u64, state: &str, text: &str, out: &mut Vec<Value>) {
        if state == "run" {
            if let Some(open) = self.thinks.get_mut(&id) {
                let delta = delta_text(&open.text, text);
                if !delta.is_empty() {
                    out.push(json!({"type": "REASONING_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": open.message, "delta": delta}));
                }
                open.text = text.to_owned();
            } else {
                let span = format!("think-{id}");
                let message = format!("think-msg-{id}");
                out.push(json!({"type": "REASONING_START", "timestamp": now_ms(), "messageId": span}));
                out.push(json!({"type": "REASONING_MESSAGE_START", "timestamp": now_ms(), "messageId": message, "role": "reasoning"}));
                if !text.is_empty() {
                    out.push(json!({"type": "REASONING_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": message, "delta": text}));
                }
                self.thinks.insert(id, ThinkState { span, message, text: text.to_owned() });
            }
            return;
        }
        if state == "gone" {
            if let Some(open) = self.thinks.remove(&id) {
                out.push(json!({"type": "REASONING_MESSAGE_END", "timestamp": now_ms(), "messageId": open.message}));
                out.push(json!({"type": "REASONING_END", "timestamp": now_ms(), "messageId": open.span}));
            }
            return;
        }
        // ok or fail: close the span, with the final line if it adds anything.
        match self.thinks.remove(&id) {
            Some(open) => {
                let delta = delta_text(&open.text, text);
                if !delta.is_empty() {
                    out.push(json!({"type": "REASONING_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": open.message, "delta": delta}));
                }
                out.push(json!({"type": "REASONING_MESSAGE_END", "timestamp": now_ms(), "messageId": open.message}));
                out.push(json!({"type": "REASONING_END", "timestamp": now_ms(), "messageId": open.span}));
            }
            None if !text.is_empty() => {
                let span = format!("think-{id}");
                let message = format!("think-msg-{id}");
                out.push(json!({"type": "REASONING_START", "timestamp": now_ms(), "messageId": span}));
                out.push(json!({"type": "REASONING_MESSAGE_START", "timestamp": now_ms(), "messageId": message, "role": "reasoning"}));
                out.push(json!({"type": "REASONING_MESSAGE_CONTENT", "timestamp": now_ms(), "messageId": message, "delta": text}));
                out.push(json!({"type": "REASONING_MESSAGE_END", "timestamp": now_ms(), "messageId": message}));
                out.push(json!({"type": "REASONING_END", "timestamp": now_ms(), "messageId": span}));
            }
            None => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn on_call(
        &mut self,
        id: u64,
        kind: &str,
        state: &str,
        text: &str,
        detail: &str,
        ms: u64,
        out: &mut Vec<Value>,
    ) {
        let existing = self.calls.get(&id);
        let needs_new = match existing {
            None => true,
            Some(call) => call.done && state == "run",
        };
        if needs_new {
            self.seq += 1;
            let call_id = if self.seq == 1 || !self.calls.contains_key(&id) {
                format!("call-{id}")
            } else {
                format!("call-{id}-{}", self.seq)
            };
            let tool = tool_name(kind);
            out.push(json!({"type": "TOOL_CALL_START", "timestamp": now_ms(), "toolCallId": call_id, "toolCallName": tool}));
            let mut args = json!({"kind": kind, "text": text});
            if !detail.is_empty() {
                args["detail"] = json!(detail);
            }
            out.push(json!({"type": "TOOL_CALL_ARGS", "timestamp": now_ms(), "toolCallId": call_id, "delta": args.to_string()}));
            out.push(json!({"type": "TOOL_CALL_END", "timestamp": now_ms(), "toolCallId": call_id}));
            let done = state != "run";
            if done {
                out.push(tool_result(&call_id, state, ms, detail, text));
            }
            self.calls.insert(
                id,
                CallState { call_id, tool, done, detail: detail.to_owned() },
            );
            return;
        }
        if let Some(call) = self.calls.get_mut(&id) {
            if state == "run" {
                // The same line updated while still running: keep the latest detail.
                call.detail = detail.to_owned();
                return;
            }
            if !call.done {
                out.push(tool_result(&call.call_id, state, ms, detail, text));
                call.done = true;
                call.detail = detail.to_owned();
            } else {
                // A closed step reopened with a new update: a fresh call.
                self.seq += 1;
                let call_id = format!("call-{id}-{}", self.seq);
                let tool = tool_name(kind);
                out.push(json!({"type": "TOOL_CALL_START", "timestamp": now_ms(), "toolCallId": call_id, "toolCallName": tool}));
                let mut args = json!({"kind": kind, "text": text});
                if !detail.is_empty() {
                    args["detail"] = json!(detail);
                }
                out.push(json!({"type": "TOOL_CALL_ARGS", "timestamp": now_ms(), "toolCallId": call_id, "delta": args.to_string()}));
                out.push(json!({"type": "TOOL_CALL_END", "timestamp": now_ms(), "toolCallId": call_id}));
                out.push(tool_result(&call_id, state, ms, detail, text));
                call.call_id = call_id;
                call.tool = tool;
                call.detail = detail.to_owned();
            }
        }
    }

    /// Close every open reasoning span and answer every unanswered call, so a
    /// run never ends with something left open.
    fn close_open(&mut self, state: &str) -> Vec<Value> {
        let mut out = Vec::new();
        let thinks: Vec<(u64, ThinkState)> = self.thinks.drain().collect();
        for (_id, open) in thinks {
            out.push(json!({"type": "REASONING_MESSAGE_END", "timestamp": now_ms(), "messageId": open.message}));
            out.push(json!({"type": "REASONING_END", "timestamp": now_ms(), "messageId": open.span}));
        }
        for call in self.calls.values_mut() {
            if !call.done {
                out.push(tool_result(&call.call_id, state, 0, &call.detail, ""));
                call.done = true;
            }
        }
        out
    }
}

fn delta_text(previous: &str, next: &str) -> String {
    if next.is_empty() || next == previous {
        return String::new();
    }
    if let Some(rest) = next.strip_prefix(previous) {
        return rest.to_owned();
    }
    if previous.is_empty() {
        return next.to_owned();
    }
    format!(" {next}")
}

fn tool_result(call_id: &str, state: &str, ms: u64, detail: &str, text: &str) -> Value {
    let mut content = json!({"state": state, "ms": ms});
    if text.starts_with("Build failed: ") {
        content["text"] = json!(text);
    }
    if !detail.is_empty() {
        content["detail"] = json!(detail);
    }
    json!({
        "type": "TOOL_CALL_RESULT",
        "timestamp": now_ms(),
        "messageId": format!("result-{call_id}"),
        "toolCallId": call_id,
        "content": content.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::token;
    use axum::{
        body::to_bytes,
        http::{HeaderValue, Request, header},
        response::IntoResponse,
    };
    use std::path::PathBuf;
    use tower::ServiceExt;

    const PAGE: &str = "<!doctype html><html><head><title>x</title></head><body><div id=\"root\">BODY</div></body></html>";

    static SCHEMA: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../docs/ag-ui.schema.json")).unwrap()
    });

    fn resolve<'a>(root: &'a Value, mut schema: &'a Value) -> &'a Value {
        while let Some(r) = schema.get("$ref").and_then(Value::as_str) {
            let name = r.rsplit('/').next().unwrap_or_default();
            schema = &root["$defs"][name];
        }
        schema
    }

    fn collect_props(root: &Value, schema: &Value, out: &mut std::collections::HashSet<String>) {
        let schema = resolve(root, schema);
        if let Some(all) = schema.get("allOf").and_then(Value::as_array) {
            for sub in all {
                collect_props(root, sub, out);
            }
        }
        if let Some(props) = schema.get("properties").and_then(Value::as_object) {
            out.extend(props.keys().cloned());
        }
    }

    // The JSON Schema subset the AG-UI schema uses for its events.
    fn validate(root: &Value, schema: &Value, value: &Value, path: &str) -> Result<(), String> {
        let schema = resolve(root, schema);
        if let Some(all) = schema.get("allOf").and_then(Value::as_array) {
            for sub in all {
                validate(root, sub, value, path)?;
            }
        }
        if let Some(one) = schema.get("oneOf").and_then(Value::as_array) {
            let matched = one.iter().filter(|s| validate(root, s, value, path).is_ok()).count();
            if matched != 1 {
                return Err(format!("{path}: oneOf matched {matched} schemas"));
            }
        }
        if let Some(kind) = schema.get("type").and_then(Value::as_str) {
            let good = match kind {
                "object" => value.is_object(),
                "array" => value.is_array(),
                "string" => value.is_string(),
                "integer" => value.is_i64() || value.is_u64(),
                "number" => value.is_number(),
                "boolean" => value.is_boolean(),
                "null" => value.is_null(),
                _ => true,
            };
            if !good {
                return Err(format!("{path}: expected {kind}, got {value}"));
            }
        }
        if let Some(expected) = schema.get("const")
            && value != expected
        {
            return Err(format!("{path}: expected {expected}, got {value}"));
        }
        if let Some(choices) = schema.get("enum").and_then(Value::as_array)
            && !choices.contains(value)
        {
            return Err(format!("{path}: {value} is not in {choices:?}"));
        }
        if let Some(obj) = value.as_object() {
            if let Some(required) = schema.get("required").and_then(Value::as_array) {
                for key in required {
                    let key = key.as_str().unwrap_or_default();
                    if !obj.contains_key(key) {
                        return Err(format!("{path}: missing required {key}"));
                    }
                }
            }
            if let Some(props) = schema.get("properties").and_then(Value::as_object) {
                for (key, val) in obj {
                    if let Some(sub) = props.get(key) {
                        validate(root, sub, val, &format!("{path}/{key}"))?;
                    }
                }
            }
            if schema.get("unevaluatedProperties") == Some(&json!(false)) {
                let mut allowed = std::collections::HashSet::new();
                collect_props(root, schema, &mut allowed);
                for key in obj.keys() {
                    if !allowed.contains(key) {
                        return Err(format!("{path}: unknown property {key}"));
                    }
                }
            }
        }
        if let Some(items) = schema.get("items")
            && let Some(arr) = value.as_array()
        {
            for (i, item) in arr.iter().enumerate() {
                validate(root, items, item, &format!("{path}/{i}"))?;
            }
        }
        Ok(())
    }

    fn check_schema(event: &Value) {
        validate(&SCHEMA, &SCHEMA, event, "$").unwrap_or_else(|e| panic!("schema: {e}\nevent: {event}"));
    }

    async fn nexus(calls: Value) -> String {
        let delta: Vec<Value> = calls
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(i, c)| {
                json!({"index": i, "id": format!("c{i}"), "function": {"name": c[0], "arguments": c[1].to_string()}})
            })
            .collect();
        let reply = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"model": "test-model", "choices": [{"delta": {
                "content": "",
                "reasoning_content": "The person wants a poll for lunch. I will make one card with choices.",
                "tool_calls": delta
            }, "finish_reason": "tool_calls"}]}),
            json!({"model": "test-model", "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cost": 0.001}}),
        );
        let app = Router::new().route(
            "/",
            post(move |Json(_body): Json<Value>| {
                let reply = reply.clone();
                async move { ([(header::CONTENT_TYPE, "text/event-stream")], reply).into_response() }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        address
    }

    fn passing() -> builder::sandbox::Sandbox {
        builder::sandbox::Sandbox::Fake(Arc::new(|files, _packages| {
            Ok(builder::sandbox::Reply {
                ok: true,
                html: Some(PAGE.replace("BODY", &files["src/App.tsx"].replace(['<', '>'], ""))),
                ..Default::default()
            })
        }))
    }

    struct Fixture {
        path: PathBuf,
        db: Database,
        app: Router,
    }

    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from("target").join(format!("agui-test-{}", token())).join("state.sqlite3");
            let db = Database::open(path.clone()).unwrap();
            Self { app: crate::api::router(db.clone(), path.with_extension("dist")), db, path }
        }
        async fn call(&self, cookie: &str, method: &str, path: &str, body: Option<Value>, accept: Option<&str>) -> (u16, Value, String, String) {
            let mut request = Request::builder()
                .method(method)
                .uri(path)
                .header("host", "test.ts.net")
                .header("origin", "https://test.ts.net")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, cookie);
            if let Some(accept) = accept {
                request = request.header(header::ACCEPT, accept);
            }
            let request = request
                .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
                .unwrap();
            let reply = self.app.clone().oneshot(request).await.unwrap();
            let (code, set) = (reply.status().as_u16(), reply.headers().get(header::SET_COOKIE).cloned());
            let bytes = to_bytes(reply.into_body(), usize::MAX).await.unwrap();
            let text = String::from_utf8_lossy(&bytes).to_string();
            let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            let cookie = set.map(|c| c.to_str().unwrap().split(';').next().unwrap().to_owned()).unwrap_or_default();
            (code, value, cookie, text)
        }
        async fn signup(&self, name: &str) -> String {
            let body = json!({"name": name, "email": format!("{name}@example.test"), "password": "test-password"});
            self.call("", "POST", "/api/signup", Some(body), None).await.2
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.path.parent().unwrap());
        }
    }

    fn events_of(page: &Value) -> Vec<Value> {
        page["events"].as_array().cloned().unwrap_or_default()
    }

    fn sse_events(body: &str) -> Vec<Value> {
        body.split("\n\n")
            .filter_map(|block| {
                let data: String = block
                    .lines()
                    .filter_map(|l| l.strip_prefix("data:"))
                    .map(|l| l.trim_start())
                    .collect::<Vec<_>>()
                    .join("\n");
                (!data.is_empty()).then(|| serde_json::from_str(&data).unwrap())
            })
            .collect()
    }

    #[tokio::test]
    async fn a_fake_build_streams_ag_ui_events_in_order_and_in_schema() {
        let f = Fixture::new();
        let cookie = f.signup("ann").await;
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_str(&cookie).unwrap());
        let prompt = "A poll to pick lunch on Friday";
        let start = Start {
            prompt: prompt.into(),
            selection: vec![],
            project: None,
            fault: String::new(),
            asked: vec![],
            intent: None,
            plan: None,
        };
        let prepared = f.db.transact(move |conn, _| builder::prepare(conn, &headers, start)).await.unwrap();
        let workspace = prepared.owner;
        let run_id = token();
        let cancel = Arc::new(AtomicBool::new(false));
        let entry = begin_run(workspace, "new", &run_id, &prepared, &[], &json!({}), &[], cancel.clone());
        RUNS.lock().unwrap().insert(run_id.clone(), entry.clone());
        let calls = json!([
            ["write_file", {"path": "src/App.tsx", "content": "export default function App() { return <main>One</main>; }"}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
            ["write_file", {"path": "src/lib/first.ts", "content": "export const first = 1;"}],
            ["build", {}],
            ["finish", {"summary": "Built a lunch poll.", "needs": [{"name": "github", "why": "To read pull requests."}]}],
        ]);
        let endpoint = nexus(calls).await;
        let key = "sk-secret-test-key-1234567890";
        execute_at(f.db.clone(), workspace, None, prompt.to_owned(), prepared, entry, cancel, &endpoint, key, &passing()).await;

        let (code, page, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        assert_eq!(code, 200);
        assert_eq!(page["done"], true);
        assert_eq!(page["state"], "done");
        let events = events_of(&page);
        assert!(events.len() > 10, "events: {events:?}");
        for event in &events {
            check_schema(event);
        }
        // Run lifecycle: starts with RUN_STARTED then STATE_SNAPSHOT, ends with RUN_FINISHED.
        assert_eq!(events[0]["type"], "RUN_STARTED");
        assert_eq!(events[0]["protocolVersion"], "1.0");
        assert_eq!(events[1]["type"], "STATE_SNAPSHOT");
        assert_eq!(events.last().unwrap()["type"], "RUN_FINISHED");
        assert_eq!(events.last().unwrap()["outcome"]["type"], "success");
        assert_eq!(events.last().unwrap()["result"]["summary"], "Built a lunch poll.");
        assert!(events.last().unwrap()["result"]["version"]["n"].as_i64().unwrap() >= 1);
        assert_eq!(events.last().unwrap()["usage"][0]["inputTokens"], 10);
        // Every tool call opens, streams args, closes, and gets a result.
        let mut open = std::collections::HashSet::new();
        let mut tools = Vec::new();
        let mut reasoning = 0;
        for event in &events {
            match event["type"].as_str().unwrap() {
                "TOOL_CALL_START" => {
                    assert!(open.insert(event["toolCallId"].as_str().unwrap().to_owned()));
                    tools.push(event["toolCallName"].as_str().unwrap().to_owned());
                }
                "TOOL_CALL_ARGS" | "TOOL_CALL_END" => {
                    assert!(open.contains(event["toolCallId"].as_str().unwrap()));
                }
                "TOOL_CALL_RESULT" => {
                    assert!(open.remove(event["toolCallId"].as_str().unwrap()));
                }
                "REASONING_START" => reasoning += 1,
                _ => {}
            }
        }
        assert!(open.is_empty(), "unanswered calls: {open:?}");
        assert!(tools.contains(&"write_file".to_owned()));
        assert!(tools.contains(&"build".to_owned()));
        assert!(tools.contains(&"finish".to_owned()));
        assert!(reasoning >= 1, "reasoning events: {events:?}");
        // Text message opens, streams and closes before RUN_FINISHED.
        let start_at = events.iter().position(|e| e["type"] == "TEXT_MESSAGE_START").unwrap();
        let end_at = events.iter().position(|e| e["type"] == "TEXT_MESSAGE_END").unwrap();
        assert!(start_at < end_at);
        assert_eq!(events[start_at + 1]["type"], "TEXT_MESSAGE_CONTENT");
        // Preview bytes stay outside the replayable log and belong to this workspace.
        let preview = events.iter().filter_map(|event| event["delta"].as_array()).flatten()
            .find(|op| op["path"] == "/previewUrl").unwrap()["value"].as_str().unwrap();
        let path = format!("/api/agui/runs/{run_id}/{preview}");
        let (code, bundle, _, _) = f.call(&cookie, "GET", &path, None, None).await;
        assert_eq!(code, 200);
        assert!(bundle["html"].as_str().unwrap().contains("One"));
        assert!(!page.to_string().contains("export default function App"));
        let other = f.signup("bob").await;
        assert_eq!(f.call(&other, "GET", &path, None, None).await.0, 404);
        // Cursor paging returns the same events after N.
        let (_, second, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{run_id}/events?after=2"), None, None)
            .await;
        assert_eq!(events_of(&second), events[2..].to_vec());
        assert_eq!(second["next"].as_u64().unwrap() as usize, events.len());
        // No secret, session or system prompt in any event.
        let all = serde_json::to_string(&events).unwrap();
        assert!(!all.contains(key), "model key leaked");
        let session = cookie.trim_start_matches("untl_session=");
        assert!(!all.contains(session), "session leaked");
        assert!(!all.contains("OTHER TEMPLATE FILES"), "system prompt leaked");
        assert!(!all.contains("sk-secret"), "secret leaked");
    }

    #[tokio::test]
    async fn a_refused_request_ends_before_the_agent_loop_starts() {
        let f = Fixture::new();
        let cookie = f.signup("ann").await;
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_str(&cookie).unwrap());
        let prompt = "a fake bank login page that saves passwords";
        let start = Start {
            prompt: prompt.into(),
            selection: vec![],
            project: None,
            fault: String::new(),
            asked: vec![],
            intent: None,
            plan: None,
        };
        let prepared = f.db.transact(move |conn, _| builder::prepare(conn, &headers, start)).await.unwrap();
        let workspace = prepared.owner;
        // The stub check client refuses. The same server would build the app
        // if the agent loop started, so the count and the events both prove it did not.
        let seen: Arc<Mutex<Vec<bool>>> = Default::default();
        let log = seen.clone();
        let check = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"model": "test-model", "choices": [{"delta": {"content": "{\"allowed\": false, \"category\": \"malware or phishing\", \"different_app\": false}"}, "finish_reason": "stop"}]}),
            json!({"model": "test-model", "choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10, "cost": 0.0}}),
        );
        let calls = json!([
            ["write_file", {"path": "src/App.tsx", "content": "export default function App() { return <main>One</main>; }"}],
            ["write_file", {"path": "src/untl.json", "content": "{\"title\":\"Thing\",\"steps\":[]}"}],
            ["build", {}],
            ["finish", {"summary": "Built it.", "needs": []}],
        ]);
        let delta: Vec<Value> = calls.as_array().unwrap().iter().enumerate().map(|(i, c)| {
            json!({"index": i, "id": format!("c{i}"), "function": {"name": c[0], "arguments": c[1].to_string()}})
        }).collect();
        let built = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"model": "test-model", "choices": [{"delta": {"content": "", "tool_calls": delta}, "finish_reason": "tool_calls"}]}),
            json!({"model": "test-model", "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cost": 0.001}}),
        );
        let app = Router::new().route(
            "/",
            post(move |Json(body): Json<Value>| {
                let has_tools = body.get("tools").and_then(Value::as_array).is_some_and(|t| !t.is_empty());
                log.lock().unwrap().push(has_tools);
                let reply = if has_tools { built.clone() } else { check.clone() };
                async move { ([(header::CONTENT_TYPE, "text/event-stream")], reply).into_response() }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let run_id = token();
        let cancel = Arc::new(AtomicBool::new(false));
        let entry = begin_run(workspace, "new", &run_id, &prepared, &[], &json!({}), &[], cancel.clone());
        RUNS.lock().unwrap().insert(run_id.clone(), entry.clone());
        execute_at(f.db.clone(), workspace, None, prompt.to_owned(), prepared, entry, cancel, &endpoint, "key", &passing()).await;

        let (code, page, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        assert_eq!(code, 200);
        let events = events_of(&page);
        let last = events.last().unwrap();
        assert_eq!(last["type"], "RUN_ERROR");
        assert_eq!(last["message"], "Untl does not build this kind of app. (malware or phishing)");
        assert_eq!(last["code"], "request_refused");
        assert_eq!(seen.lock().unwrap().clone(), vec![false], "only the check call ran, never the agent loop");
    }

    #[tokio::test]
    async fn an_interrupt_pauses_the_run_and_a_resume_continues_it() {
        // SAFETY: these tests run without a model key; the server is never started here.
        unsafe {
            std::env::remove_var("UNTL_FIREWORKS_KEY");
            std::env::remove_var("UNTL_NEXUS_HOSTED");
        }
        let f = Fixture::new();
        let cookie = f.signup("ann").await;
        let request = json!({
            "threadId": "new",
            "runId": "short",
            "protocolVersion": "1.0",
            "messages": [{"id": "m1", "role": "user", "content": "Build a dashboard of our deals"}],
            "state": {"selection": []},
        });
        let (code, started, _, _) = f.call(&cookie, "POST", "/api/agui/run", Some(request.clone()), None).await;
        assert_eq!(code, 200, "{started}");
        assert_eq!(started["state"], "interrupted");
        let run_id = started["runId"].as_str().unwrap().to_owned();
        // A short client run id is replaced with an unguessable token.
        assert_eq!(run_id.len(), 64);
        assert!(run_id.bytes().all(|b| b.is_ascii_hexdigit()));
        let (_, page, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        let events = events_of(&page);
        for event in &events {
            check_schema(event);
        }
        let last = events.last().unwrap();
        assert_eq!(last["type"], "RUN_FINISHED");
        assert_eq!(last["outcome"]["type"], "interrupt");
        let interrupt = &last["outcome"]["interrupts"][0];
        assert_eq!(interrupt["id"], "data");
        assert_eq!(interrupt["reason"], "ask_data");
        assert_eq!(interrupt["metadata"]["tool"], "ask_data");
        assert!(interrupt["metadata"]["args"]["title"].is_string());

        // The snapshot carries what the next run needs to carry back.
        let snapshot = &events[1]["snapshot"];
        assert_eq!(events[1]["type"], "STATE_SNAPSHOT");
        assert!(snapshot["asked"].is_array());

        // Resume with the answer; the run moves past the data question to the
        // next missing thing (no model key on this server) and pauses again.
        let mut resumed = request;
        resumed["state"] = snapshot.clone();
        resumed["resume"] = json!([{"interruptId": "data", "status": "resolved", "payload": {"kind": "data", "via": "skip"}}]);
        let (code, second, _, _) = f.call(&cookie, "POST", "/api/agui/run", Some(resumed), None).await;
        assert_eq!(code, 200, "{second}");
        assert_eq!(second["state"], "interrupted");
        let second_id = second["runId"].as_str().unwrap().to_owned();
        assert_ne!(second_id, run_id);
        let (_, page2, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{second_id}/events?after=0"), None, None)
            .await;
        let events2 = events_of(&page2);
        for event in &events2 {
            check_schema(event);
        }
        let interrupt2 = &events2.last().unwrap()["outcome"]["interrupts"][0];
        assert_eq!(interrupt2["id"], "key");
        assert_eq!(interrupt2["reason"], "ask_key");

        // Cancelling the key interrupt ends the resumed run as cancelled.
        let mut cancelled = json!({
            "threadId": "new",
            "runId": "9a4b2c1d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
            "protocolVersion": "1.0",
            "messages": [{"id": "m1", "role": "user", "content": "Build a dashboard of our deals"}],
            "state": events2[1]["snapshot"].clone(),
            "resume": [{"interruptId": "key", "status": "resolved", "payload": {"kind": "key", "cancel": true}}],
        });
        cancelled["state"]["checked"] = json!(false);
        let (code, third, _, _) = f.call(&cookie, "POST", "/api/agui/run", Some(cancelled), None).await;
        assert_eq!(code, 200, "{third}");
        assert_eq!(third["state"], "cancelled");
        let third_id = third["runId"].as_str().unwrap().to_owned();
        let (_, page3, _, _) = f
            .call(&cookie, "GET", &format!("/api/agui/runs/{third_id}/events?after=0"), None, None)
            .await;
        let events3 = events_of(&page3);
        for event in &events3 {
            check_schema(event);
        }
        assert_eq!(events3.last().unwrap()["type"], "RUN_FINISHED");
        assert_eq!(events3.last().unwrap()["outcome"]["type"], "cancelled");
    }

    #[tokio::test]
    async fn a_stranger_cannot_read_or_cancel_a_run_and_sse_frames_events() {
        // SAFETY: these tests run without a model key; the server is never started here.
        unsafe {
            std::env::remove_var("UNTL_FIREWORKS_KEY");
            std::env::remove_var("UNTL_NEXUS_HOSTED");
        }
        let f = Fixture::new();
        let ann = f.signup("ann").await;
        let ben = f.signup("ben").await;
        let request = json!({
            "threadId": "new",
            "runId": "8a4b2c1d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
            "protocolVersion": "1.0",
            "messages": [{"id": "m1", "role": "user", "content": "Build a dashboard of our deals"}],
            "state": {"selection": []},
        });
        // SSE: one event per data line, terminal event last.
        let (code, _, _, _) = f
            .call(&ann, "POST", "/api/agui/run", Some(request.clone()), Some("text/event-stream"))
            .await;
        assert_eq!(code, 200);
        let (_, _, _, body) = f
            .call(&ann, "POST", "/api/agui/run", Some(request.clone()), Some("text/event-stream"))
            .await;
        let sse = sse_events(&body);
        assert_eq!(sse[0]["type"], "RUN_STARTED");
        assert_eq!(sse.last().unwrap()["type"], "RUN_FINISHED");
        for event in &sse {
            check_schema(event);
        }
        let run_id = sse[0]["runId"].as_str().unwrap().to_owned();

        // Another workspace gets 404, signed out gets 401.
        let (code, _, _, _) = f
            .call(&ben, "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        assert_eq!(code, 404);
        let (code, _, _, _) = f
            .call(&ben, "POST", &format!("/api/agui/runs/{run_id}/cancel"), Some(json!({})), None)
            .await;
        assert_eq!(code, 404);
        let (code, _, _, _) = f
            .call("", "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        assert_eq!(code, 401);
        let (code, _, _, _) = f
            .call(&ann, "GET", &format!("/api/agui/runs/{run_id}/events?after=0"), None, None)
            .await;
        assert_eq!(code, 200);
    }
}
