//! The agent loop: Nexus picks a tool, Untl runs it, and the result goes back,
//! until the project builds and the agent finishes or a limit is reached.
use super::{
    files::{Files, Project},
    honest,
    intent::Intent,
    nexus::{Call, Nexus, Reply},
    prompt::{self, Past},
    sandbox::{self, Sandbox},
    starters,
};
use crate::{appfile, generator};
use serde_json::{Map, Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

pub const MAX_CALLS: usize = 24;
/// The whole loop. The hosted job passes less when its function has less left.
fn time_limit() -> Duration {
    let seconds = std::env::var("UNTL_BUILD_SECONDS").ok().and_then(|s| s.parse().ok());
    Duration::from_secs(seconds.unwrap_or(150))
}
/// Time kept back for a last build after the model stops.
const RESERVE: Duration = Duration::from_secs(12);
const MAX_READ: usize = 24_000;
/// Anything that builds can also be launched.
const MAX_HTML: usize = generator::MAX_PAGE_BYTES;

pub struct Job {
    pub prompt: String,
    pub metadata: Value,
    pub connections: String,
    /// Service names a request may mention that this server cannot reach.
    pub missing: Vec<String>,
    pub past: Vec<Past>,
    pub files: Files,
    pub notes: String,
    /// A starter template seeded into a fresh project, when one fits.
    pub starter: Option<starters::Starter>,
    /// What the intent step understood from the request, when it ran.
    pub intent: Option<Intent>,
    /// The approved plan this build must follow, when one was approved.
    pub plan: Option<super::plan::Plan>,
    /// The project's pinned package lockfile.
    pub packages: serde_json::Value,
    /// How the visual review renders the built preview.
    pub vision: super::vision::Renderer,
}

#[derive(Clone)]
pub struct Built {
    pub files: Files,
    pub file: String,
    pub parts: appfile::Parts,
    /// The page as the sandbox built it, rendered for the visual review.
    pub html: String,
}

pub struct Done {
    /// None when this turn was a pure question and made no version.
    pub built: Option<Built>,
    pub summary: String,
    /// Markdown answer to a question, empty when the person only asked for a change.
    pub answer: String,
    pub plan: Vec<String>,
    pub needs: Value,
    pub cannot: Vec<String>,
    pub calls: Vec<Value>,
    pub builds: usize,
    pub packages: Value,
}

pub struct Failed {
    pub message: String,
    pub calls: Vec<Value>,
}

/// Progress lines for the page. A line with the same id replaces the earlier one.
pub struct Steps {
    sink: Box<dyn FnMut(Value) + Send>,
    started: Instant,
    next: usize,
}

impl Steps {
    pub fn new(sink: Box<dyn FnMut(Value) + Send>) -> Self {
        Self { sink, started: Instant::now(), next: 0 }
    }
    fn send(&mut self, id: usize, kind: &str, state: &str, text: &str, detail: &str) {
        self.send_shots(id, kind, state, text, detail, &[]);
    }
    fn send_shots(&mut self, id: usize, kind: &str, state: &str, text: &str, detail: &str, images: &[String]) {
        let mut step = json!({"id": id, "kind": kind, "state": state, "text": text,
            "ms": self.started.elapsed().as_millis() as u64});
        if !detail.is_empty() {
            step["detail"] = json!(detail);
        }
        if !images.is_empty() {
            step["images"] = json!(images);
        }
        (self.sink)(step);
    }
    pub fn add(&mut self, kind: &str, state: &str, text: &str, detail: &str) -> usize {
        self.next += 1;
        self.send(self.next, kind, state, text, detail);
        self.next
    }
    fn add_shots(&mut self, kind: &str, state: &str, text: &str, detail: &str, images: &[String]) -> usize {
        self.next += 1;
        self.send_shots(self.next, kind, state, text, detail, images);
        self.next
    }
}

struct Run<'a> {
    project: Project,
    /// The files the turn started from, so a question turn can leave them alone.
    start: Files,
    sandbox: &'a Sandbox,
    steps: Steps,
    last: Option<Built>,
    /// The files of the last build, passing or not, so the same build never runs twice.
    tried: Option<(Files, Result<String, String>)>,
    failed_before: bool,
    builds: usize,
    refusals: usize,
    /// Names of the bound map objects; empty for apps with no attached data.
    bound: Vec<String>,
    /// Packages approved by the gate for this project.
    packages: crate::packages::Lockfile,
    /// The design and UX self-review ran once, so it never loops.
    reviewed: bool,
    /// Where the visual review calls the vision model, and how it renders.
    nexus: &'a Nexus,
    deadline: Instant,
    vision: super::vision::Renderer,
    /// Replies left in the loop, so a held finish always has a reply to fix it.
    calls_left: usize,
    /// Two short lines from the approved plan or first build call.
    focus: String,
    /// Visual review rounds run, the step line it updates, and what it saw.
    vision_rounds: usize,
    vision_step: Option<usize>,
    vision_files: Option<Files>,
    vision_first: Option<Vec<super::vision::Finding>>,
    vision_issues: Vec<super::vision::Finding>,
    vision_thumbs: Vec<String>,
    /// Receipts of calls made outside the loop (the visual review).
    extra_calls: Vec<Value>,
}

enum Ran {
    Text(String),
    Finish(Value),
    Down(String),
}

pub async fn run(
    job: Job,
    nexus: &Nexus,
    sandbox: &Sandbox,
    steps: Steps,
    cancel: Arc<AtomicBool>,
    max_calls: usize,
) -> Result<Done, Failed> {
    let limit = time_limit();
    let deadline = Instant::now() + limit;
    // Leave room for a component and one repair within the same turn.
    let fresh = job.files.is_empty();
    let reserve = if fresh { (limit / 3).min(Duration::from_secs(45)) } else { Duration::ZERO };
    let mut tools = prompt::tools();
    let packages_ok = sandbox.packages_ok();
    let three_ok = sandbox.kit_has("three");
    let http_ok = crate::tables::http_actions_available();
    if !packages_ok && let Some(list) = tools.as_array_mut() {
        list.retain(|t| t["function"]["name"] != "add_package");
    }
    let bound: Vec<String> = job.metadata["datasets"]
        .as_array()
        .map(|sets| {
            sets.iter()
                .filter_map(|s| s["name"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    // A revision keeps the project's own files; a fresh build may start from a starter.
    let seeded = if job.files.is_empty() {
        job.starter.as_ref().map(|s| s.files.clone()).unwrap_or_default()
    } else {
        job.files.clone()
    };
    let mut steps = steps;
    if let Some(intent) = &job.intent {
        let mut detail = format!("For {} ({}).", intent.who, intent.audience.as_str());
        if !intent.data.is_empty() {
            detail.push_str(&format!(" Data: {}.", intent.data.join(", ")));
        }
        if !intent.end.is_empty() {
            detail.push_str(&format!(" Ends: {}.", intent.end));
        }
        steps.add("intent", "ok", &format!("Understood: {}", clip(&intent.job, 80)), &detail);
    }
    let template = job.starter.is_some();
    let skills = super::skills::render(
        &super::skills::pick(&job.prompt, &job.metadata, job.intent.as_ref(), template),
        template,
    );
    let skill_ids = super::skills::shown(&skills);
    if !skill_ids.is_empty() {
        steps.add(
            "skills",
            "ok",
            &format!("Loaded {} skills: {}", skill_ids.len(), skill_ids.join(", ")),
            "",
        );
    }
    if let Some(starter) = &job.starter {
        steps.add("starter", "ok", &format!("Starting from the {} template", starter.title), "");
    }
    let packages = crate::packages::Lockfile::from_value(&job.packages);
    let mut notes = job.notes.clone();
    if !packages.packages.is_empty() {
        notes.push_str("\nPACKAGES ADDED TO THIS PROJECT (approved by the package gate and pinned): ");
        notes.push_str(&packages.names().join(", "));
        notes.push_str(". Import them by name in the page. Call add_package only for a package not listed here.");
    }
    // What this server can do today. The system prompt is the same everywhere
    // (it is cached), so a missing ability is said here, per request.
    if !packages_ok {
        notes.push_str("\nTHIS SERVER CANNOT ADD PACKAGES: add_package is not available here. Use only the kit and the template's packages.");
    }
    if !three_ok {
        notes.push_str("\nTHIS SERVER HAS NO 3D KIT: three.js and Scene3D (@/kit/scene) are not available here. Never import \"three\" or \"@/kit/scene\"; draw a 2D view with SVG instead.");
    }
    if !http_ok {
        notes.push_str("\nTHIS SERVER HAS NO NAMED HTTP ACTIONS YET: never write a function with \"http\" in src/untl.json and never show a Connect card for an outside API. Build the rest of the app and list the API under needs.");
    }
    // The skills block rides in the system message, after the fixed prompt, so
    // the prefix stays byte-stable across every call of the build and Nexus
    // prompt caching can reuse it instead of charging for it on each call.
    let mut messages = vec![
        json!({"role": "system", "content": prompt::system_with(&skills)}),
        json!({"role": "user", "content": prompt::request(
            &job.prompt,
            &job.metadata,
            &job.connections,
            &job.past,
            &job.files,
            &notes,
            job.starter.as_ref().map(|s| (s.title.as_str(), &s.files)),
            job.intent.as_ref(),
            job.plan.as_ref())}),
    ];
    // On a blank canvas, supply the kit references up front and spend
    // the first response on source. Keep the full tool set for revisions.
    let first_tools = if fresh && !template {
        let kit = super::kit::find_except(&job.prompt, &[], if three_ok { &[] } else { &["Scene3D"] });
        messages[1]["content"] = json!(format!(
            "KIT REFERENCES (already looked up)\n{kit}\n{}\nCall write_project once now. Keep all your code in App.tsx. The server builds it immediately.",
            messages[1]["content"].as_str().unwrap_or_default()
        ));
        Some(prompt::first_tools())
    } else {
        None
    };
    let first_tools = if fresh && job.plan.is_none() {
        Some(prompt::require_focus(first_tools.unwrap_or_else(|| tools.clone())))
    } else {
        first_tools
    };
    let vision = job.vision.clone();
    let mut run = Run {
        start: job.files.clone(),
        project: Project::new(seeded),
        sandbox,
        steps,
        last: None,
        tried: None,
        failed_before: false,
        builds: 0,
        refusals: 0,
        bound,
        packages,
        reviewed: false,
        nexus,
        deadline,
        vision,
        calls_left: 0,
        focus: job.plan.as_ref().map(prompt::plan_focus).unwrap_or_default(),
        vision_rounds: 0,
        vision_step: None,
        vision_first: None,
        vision_files: None,
        vision_issues: Vec::new(),
        vision_thumbs: Vec::new(),
        extra_calls: Vec::new(),
    };
    let mut calls: Vec<Value> = Vec::new();
    let mut stop = String::new();
    let mut told_fallback = false;
    for number in 1..=max_calls {
        if cancel.load(Ordering::Relaxed) {
            calls.append(&mut run.extra_calls);
            return Err(Failed { message: "Stopped.".into(), calls });
        }
        let until = if run.last.is_some() { deadline } else { deadline - reserve };
        if fresh && run.last.is_none() && number > 1 && max_calls - number < 2 {
            break;
        }
        if Instant::now() + RESERVE >= until {
            stop = "The build ran out of time.".into();
            break;
        }
        run.calls_left = max_calls - number;
        let thinking = run.steps.add("think", "run", if number == 1 { "Planning the app" } else { "Thinking" }, "");
        let mut shown: Vec<Option<usize>> = Vec::new();
        let reply = {
            let steps = &mut run.steps;
            let project = &run.project;
            let shown = &mut shown;
            let mut started = |at: usize, name: &str, path: Option<&str>| {
                let Some(text) = label(name, path, project) else { return };
                if shown.len() <= at {
                    shown.resize(at + 1, None);
                }
                if shown[at].is_none() {
                    shown[at] = Some(steps.add(kind(name), "run", &text, ""));
                }
            };
            let available = if number == 1 { first_tools.as_ref().unwrap_or(&tools) } else { &tools };
            nexus.ask(&messages, available, until - RESERVE, &mut started).await
        };
        let reply = match reply {
            Ok(reply) => reply,
            Err(message) => {
                run.steps.send(thinking, "think", "fail", &message, "");
                if !fresh && run.last.is_none() && run.project.files == job.files {
                    calls.append(&mut run.extra_calls);
                    return Err(Failed { message, calls });
                }
                // A complete set of writes can still compile even when the
                // model could not issue its final build or finish call.
                stop = message;
                break;
            }
        };
        calls.push(receipt(&reply));
        if !reply.fallback.is_empty() && !told_fallback {
            // Said once per build: which provider answered and why, from the real call.
            told_fallback = true;
            let model = reply.receipt["model"].as_str().unwrap_or("the backup model");
            let text = format!("Nexus Auto did not answer, so {model} is building this ({})", reply.fallback);
            run.steps.add("fallback", "ok", &text, "");
        }
        let said = first_line(&reply.text);
        let (text, state) = if said.is_empty() { ("", "gone") } else { (said.as_str(), "ok") };
        run.steps.send(thinking, "think", state, text, "");
        if let Some(summary) = super::nexus::reasoning_summary(&reply.reasoning, messages[0]["content"].as_str().unwrap_or_default()) {
            run.steps.add("reason", "ok", &summary, "");
        }
        // Keep any complete sibling writes. An oversized first attempt
        // with no entry point gets a smaller output format next.
        let truncated = reply.finish == "length" && fresh && run.last.is_none();
        if truncated && reply.calls.is_empty() {
            break;
        }
        messages.push(reply.message());
        if reply.calls.is_empty() {
            messages.push(json!({"role": "user", "content": if reply.finish == "length" {
                "Your reply was cut off. Use the tools, with smaller files."
            } else {
                "Continue with the tools. When the build passes, call finish."
            }}));
            continue;
        }
        let total = reply.calls.len();
        for (at, call) in reply.calls.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                calls.append(&mut run.extra_calls);
            return Err(Failed { message: "Stopped.".into(), calls });
            }
            let step = shown.get(at).copied().flatten();
            let cut = reply.finish == "length" && at + 1 == total;
            let mut text = match run.tool(call, step, cut, &job.missing, &job.prompt).await {
                Ran::Text(text) => text,
                Ran::Finish(arguments) => {
                    calls.append(&mut run.extra_calls);
                    return Ok(done(run.last.take(), &arguments, calls, run.builds, run.packages.to_value()));
                }
                Ran::Down(message) => {
                    calls.append(&mut run.extra_calls);
                    return Err(Failed { message, calls });
                }
            };
            if at + 1 == total && number + 4 == max_calls {
                text.push_str("\n\nOnly 4 replies are left. Get the build to pass and call finish.");
            }
            messages.push(json!({"role": "tool", "tool_call_id": call.id, "content": text}));
        }
        if truncated && !run.project.files.contains_key("src/App.tsx") {
            break;
        }
    }
    // The agent did not finish by itself. Keep its work when it builds.
    if stop.is_empty() {
        stop = "The builder reached its step limit.".into();
    }
    if cancel.load(Ordering::Relaxed) {
        calls.append(&mut run.extra_calls);
        return Err(Failed { message: "Stopped.".into(), calls });
    }
    if run.project.files.contains_key("src/App.tsx")
        && run.project.files != job.files
        && job.starter.as_ref().is_none_or(|s| s.files != run.project.files)
        && run.last.as_ref().is_none_or(|b| b.files != run.project.files)
    {
        let _ = run.build(None).await;
    }
    let compact = fresh && run.last.is_none();
    if compact {
        let attempts = max_calls.saturating_sub(calls.len()).min(2);
        if attempts > 0 {
            run.compact(&job, &mut calls, &cancel, attempts).await;
        }
    }
    if cancel.load(Ordering::Relaxed) {
        calls.append(&mut run.extra_calls);
        return Err(Failed { message: "Stopped.".into(), calls });
    }
    // A passing build the agent never finished still gets one look. The loop is
    // over, so there is no repair round to offer; the step records what it saw.
    if super::vision::enabled()
        && run.vision_rounds == 0
        && let Some(built) = run.last.clone()
        && built.files == run.project.files
    {
        let outcome = super::vision::review(&built.html, run.nexus, run.deadline, &run.vision, &run.focus).await;
        if let Some(receipt) = &outcome.receipt {
            run.extra_calls.push(receipt.clone());
        }
        if outcome.ran {
            let verb = if outcome.receipt.is_some() { "Looked at the app" } else { "Checked the app layout" };
            let text = if outcome.issues.is_empty() {
                format!("{verb}: no visual issues")
            } else {
                format!("{verb}: {}", issues_phrase(&outcome.issues))
            };
            let detail = clip(
                &outcome
                    .issues
                    .iter()
                    .map(|f| format!("{}: {}", f.category, f.issue))
                    .collect::<Vec<_>>()
                    .join("; "),
                600,
            );
            let state = if outcome.issues.is_empty() { "ok" } else { "fail" };
            run.steps.add_shots("vision", state, &text, &detail, &outcome.thumbs);
        }
    }
    match run.last.take() {
        Some(built) => {
            let part = built.files != run.project.files;
            let summary = stopped_summary(compact, part, fresh);
            let arguments = json!({"summary": summary, "needs": []});
            calls.append(&mut run.extra_calls);
            Ok(done(Some(built), &arguments, calls, run.builds, run.packages.to_value()))
        }
        None => {
            calls.append(&mut run.extra_calls);
            Err(Failed {
                message: format!("{stop} The project does not build yet. Try again, or ask for a smaller first version."),
                calls,
            })
        }
    }
}

/// The result card line when the loop ends without the agent calling finish.
fn stopped_summary(compact: bool, part: bool, fresh: bool) -> &'static str {
    if compact {
        "Built a smaller React project. Check the core features before sharing, or ask for another change."
    } else if part && !fresh {
        // Only a revision can fall back to the version before a failed change.
        // A first build saved the passing version it started with.
        "The last change did not build, so this is the version just before it."
    } else {
        "The app builds. The builder stopped before its final check, so try it before you share it."
    }
}

fn done(built: Option<Built>, arguments: &Value, calls: Vec<Value>, builds: usize, packages: Value) -> Done {
    let lines = |key: &str, max: usize| -> Vec<String> {
        arguments[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str())
            .map(|s| clip(s, 240))
            .filter(|s| !s.is_empty())
            .take(max)
            .collect()
    };
    let needs: Vec<Value> = arguments["needs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| {
            let name = clip(n["name"].as_str().or(n.as_str())?, 40).to_lowercase();
            (!name.is_empty())
                .then(|| json!({"name": name, "why": clip(n["why"].as_str().unwrap_or_default(), 240)}))
        })
        .take(5)
        .collect();
    let summary = clip(arguments["summary"].as_str().unwrap_or_default(), 400);
    let fallback = match &built {
        Some(b) => format!("{} is ready.", b.parts.title),
        None => "Answered your question.".into(),
    };
    Done {
        summary: if summary.is_empty() { fallback } else { summary },
        answer: tidy_answer(arguments["answer"].as_str().unwrap_or_default()),
        plan: lines("plan", 5),
        needs: json!(needs),
        cannot: lines("cannot", 5),
        built,
        calls,
        builds,
        packages,
    }
}

/// Keep markdown line breaks; only trim the edges and cap the length.
fn tidy_answer(text: &str) -> String {
    let text = text.trim();
    if text.chars().count() <= 6000 {
        return text.to_owned();
    }
    text.chars().take(6000).collect::<String>().trim_end().to_owned()
}

fn words(text: &str) -> usize {
    text.split_whitespace().count()
}

fn clip(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

fn first_line(text: &str) -> String {
    let line = text.trim().lines().next().unwrap_or_default();
    if line.starts_with(['{', '<', '`', '[']) {
        return String::new();
    }
    clip(line, 200)
}

/// What one model call cost, without any of its text.
fn receipt(reply: &Reply) -> Value {
    let usage = &reply.receipt["usage"];
    json!({
        "model": reply.receipt["model"], "ms": reply.ms,
        "provider": reply.provider, "fallback": reply.fallback,
        "usage": {
            "prompt_tokens": usage["prompt_tokens"], "completion_tokens": usage["completion_tokens"],
            "total_tokens": usage["total_tokens"], "cost": usage["cost"],
            "cached_tokens": usage["prompt_tokens_details"]["cached_tokens"],
        }
    })
}

fn kind(name: &str) -> &'static str {
    match name {
        "list_files" | "read_file" | "find_components" | "read_component" => "read",
        "write_project" | "write_file" | "edit_file" | "delete_file" => "write",
        "add_package" => "package",
        "build" => "build",
        _ => "finish",
    }
}

fn label(name: &str, path: Option<&str>, project: &Project) -> Option<String> {
    let path = path.map(|p| clip(p, 120)).unwrap_or_default();
    Some(match name {
        "list_files" => "Looking at the files".into(),
        "find_components" | "read_component" => "Choosing components".into(),
        "read_file" => format!("Reading {path}"),
        "write_project" => "Writing the React app".into(),
        "write_file" if project.files.contains_key(&path) => format!("Rewriting {path}"),
        "write_file" => format!("Writing {path}"),
        "edit_file" => format!("Editing {path}"),
        "delete_file" => format!("Deleting {path}"),
        "add_package" => "Adding a package".into(),
        "build" => "Building the app".into(),
        "finish" => "Checking the result".into(),
        _ => return None,
    })
}

impl Run<'_> {
    async fn tool(
        &mut self,
        call: &Call,
        step: Option<usize>,
        cut: bool,
        missing: &[String],
        request: &str,
    ) -> Ran {
        let arguments: Value = if call.arguments.trim().is_empty() {
            json!({})
        } else {
            match serde_json::from_str(&call.arguments) {
                Ok(v) => v,
                Err(_) => {
                    let why = if cut {
                        "The call was cut off by the output limit. Write a smaller file."
                    } else {
                        "The arguments were not valid JSON. Send the call again."
                    };
                    if let Some(id) = step {
                        self.steps.send(id, kind(&call.name), "fail", "A step was cut off, trying again", "");
                    }
                    return Ran::Text(why.into());
                }
            }
        };
        let field = |name: &str| arguments[name].as_str().unwrap_or_default();
        if self.focus.is_empty() && let Some(focus) = arguments.get("focus") {
            let line = |key: &str| clip(focus[key].as_str().unwrap_or_default().trim(), 120);
            let (show, action) = (line("show"), line("action"));
            if !show.is_empty() && !action.is_empty() {
                self.focus = format!("Show: {show}\nAction: {action}");
                self.steps.add("intent", "ok", &show, &action);
            }
        }
        let path = field("path").trim().trim_start_matches("./").to_owned();
        let label = label(&call.name, Some(&path), &self.project).unwrap_or_default();
        let result: Result<String, String> = if matches!(
            call.name.as_str(),
            "write_file" | "edit_file" | "delete_file"
        ) && let Some(why) = super::derived::locked_note(&self.project.files, &path)
        {
            Err(why)
        } else {
            match call.name.as_str() {
            "write_project" if self.start.is_empty() && self.project.files.is_empty() => {
                if field("app").trim().is_empty() || field("settings").trim().is_empty() {
                    let text = "Supply both src/App.tsx and src/untl.json using write_file, then build.";
                    if let Some(id) = step {
                        self.steps.send(id, "write", "fail", "The project was incomplete", text);
                    }
                    return Ran::Text(text.into());
                }
                let mut project = Project::default();
                let written = project.write("src/untl.json", field("settings"))
                    .and_then(|_| project.write("src/App.tsx", field("app")));
                match written {
                    Err(reason) => Err(reason),
                    Ok(()) => {
                        self.project = project;
                        let id = step.unwrap_or_else(|| self.steps.add("write", "run", &label, ""));
                        self.steps.send(id, "write", "ok", "Wrote the React app and settings", "");
                        return match self.build(None).await {
                            Ok(text) => Ran::Text(text),
                            Err(message) => Ran::Down(message),
                        };
                    }
                }
            }
            "list_files" => Ok(self.project.list()),
            "find_components" => {
                let tags: Vec<String> = arguments["tags"]
                    .as_array()
                    .map(|t| t.iter().filter_map(Value::as_str).map(str::to_owned).collect())
                    .unwrap_or_default();
                if self.sandbox.kit_has("three") {
                    Ok(super::kit::find(field("query"), &tags))
                } else {
                    Ok(super::kit::find_except(field("query"), &tags, &["Scene3D"]))
                }
            }
            "read_component" => super::kit::read(field("name")),
            "read_file" => self.project.read(&path).map(|text| {
                if text.len() > MAX_READ {
                    let end = (0..=MAX_READ).rev().find(|i| text.is_char_boundary(*i)).unwrap_or(0);
                    format!("{}\n[cut at 24 KB]", &text[..end])
                } else {
                    text
                }
            }),
            "write_file" => self.project.write(&path, field("content")).map(|()| format!("Wrote {path}.")),
            "edit_file" => self
                .project
                .edit(&path, field("old"), field("new"))
                .map(|()| format!("Changed {path}.")),
            "delete_file" => self.project.delete(&path).map(|()| format!("Deleted {path}.")),
            "add_package" => return self.add_package(&arguments, step).await,
            "build" => {
                return match self.build(step).await {
                    Ok(text) => Ran::Text(text),
                    Err(message) => Ran::Down(message),
                };
            }
            "finish" => return self.finish(arguments, step, missing, request).await,
            other => Err(format!("There is no tool {other}.")),
            }
        };
        let id = step.unwrap_or_else(|| self.steps.add(kind(&call.name), "run", &label, ""));
        match result {
            Ok(text) => {
                self.steps.send(id, kind(&call.name), "ok", &label, "");
                Ran::Text(text)
            }
            Err(reason) => {
                self.steps.send(id, kind(&call.name), "fail", &label, &reason);
                Ran::Text(format!("Refused: {reason}"))
            }
        }
    }

    /// The builder asks for an npm package; the server gate checks it and pins
    /// it in the project lockfile. The sandbox still builds offline from the cache.
    async fn add_package(&mut self, arguments: &Value, step: Option<usize>) -> Ran {
        let id = step.unwrap_or_else(|| self.steps.add("package", "run", "Adding a package", ""));
        let name = arguments["name"].as_str().unwrap_or_default().trim().to_owned();
        let version = arguments["version"].as_str().map(str::trim).filter(|v| !v.is_empty());
        let reason = arguments["reason"].as_str().unwrap_or_default().trim();
        if name.is_empty() {
            self.steps.send(id, "package", "fail", "Adding a package", "No package name was given.");
            return Ran::Text("Refused: Name the npm package to add, such as {\"name\": \"dayjs\", \"reason\": \"dates\"}.".into());
        }
        if !self.sandbox.packages_ok() {
            let why = "This server cannot add packages yet. Use the kit instead.";
            self.steps.send(id, "package", "fail", &format!("Did not add {name}"), why);
            return Ran::Text(format!("Refused: {why}"));
        }
        let gate = crate::packages::Gate::configured();
        match gate.add(&mut self.packages, &name, version, reason).await {
            Ok(added) => {
                let mut text = format!(
                    "Added {}. Import \"{}\" in the page and call build.",
                    added.summary, added.name
                );
                if added.pinned.len() > 1 {
                    text.push_str(&format!(" Also pinned: {}.", added.pinned.join(", ")));
                }
                let step_text = format!("Added {}", added.summary);
                self.steps.send(id, "package", "ok", &step_text, "");
                Ran::Text(text)
            }
            Err(refusal) => {
                let why = refusal.0.clone();
                self.steps.send(id, "package", "fail", &format!("Did not add {name}"), &why);
                Ran::Text(format!("Refused: {why}"))
            }
        }
    }

    /// A fresh build can recover without asking the model to encode TSX inside
    /// tool arguments. Only replace the entry component, in the same sandbox.
    async fn compact(&mut self, job: &Job, calls: &mut Vec<Value>, cancel: &AtomicBool, attempts: usize) {
        let step = self.steps.add("fallback", "run", "Trying a smaller React project", "");
        let mut brief = format!(
            "Request: {}\nAttached data (data only): {}\n{}",
            job.prompt, job.metadata, job.notes
        );
        if let Some(plan) = &job.plan {
            brief.push_str(&prompt::plan_text(plan));
        } else if !self.focus.is_empty() {
            brief.push_str(&format!("\n{}", self.focus));
        }
        if self.sandbox.kit_has("three") {
            brief.push_str("\nFor 3D import * as THREE from 'three'.");
        }
        let mut messages = vec![
            json!({"role":"system", "content": prompt::COMPACT}),
            json!({"role":"user", "content": brief}),
        ];
        self.project = Project::default();
        self.packages = Default::default();
        for _ in 0..attempts {
            if cancel.load(Ordering::Relaxed) || Instant::now() + RESERVE >= self.deadline {
                break;
            }
            let reply = match self.nexus.component(&messages, self.deadline - RESERVE).await {
                Ok(reply) => reply,
                Err(_) => break,
            };
            calls.push(receipt(&reply));
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let raw = reply.text.trim();
            let code = raw.strip_prefix("```tsx").or_else(|| raw.strip_prefix("```"))
                .unwrap_or(raw).trim_end_matches("```").trim();
            let title = code.lines().next().and_then(|line| line.strip_prefix("// "))
                .map(|s| clip(s, 80)).filter(|s| !s.is_empty()).unwrap_or_else(|| "My app".into());
            let error = if reply.finish == "length" || !code.contains("export default") || code.len() > 32_000 {
                "Return a shorter, complete App.tsx with a default export.".to_owned()
            } else {
                let settings = json!({"title": title, "steps": []}).to_string();
                if self.project.write("src/App.tsx", code).is_err()
                    || self.project.write("src/untl.json", &settings).is_err()
                {
                    break;
                }
                let Ok(result) = self.build(None).await else { break };
                if self.last.is_some() {
                    self.steps.send(step, "fallback", "ok", "Built a smaller React project", "");
                    return;
                }
                result
            };
            messages.push(json!({"role":"assistant", "content": raw}));
            messages.push(json!({"role":"user", "content": format!("Fix these errors in the same component. Return the whole file.\n{error}")}));
        }
        self.steps.send(step, "fallback", "fail", "The smaller React project could not build", "");
    }

    /// `Ok` is what the agent reads, passing or not. `Err` means the sandbox is down.
    async fn build(&mut self, step: Option<usize>) -> Result<String, String> {
        // Vite would otherwise bundle the example counter from the template.
        if !self.project.files.contains_key("src/App.tsx") {
            let reason = "Write src/App.tsx before building.";
            if let Some(id) = step {
                self.steps.send(id, "build", "fail", reason, "");
            }
            return Ok(reason.into());
        }
        // The typed bindings and actions follow src/untl.json, so the code can import them.
        super::derived::add(&mut self.project.files);
        if let Some((files, result)) = &self.tried
            && *files == self.project.files
        {
            let text = match result {
                Ok(text) | Err(text) => text.clone(),
            };
            let state = if result.is_ok() { "ok" } else { "fail" };
            if let Some(id) = step {
                self.steps.send(id, "build", state, "Nothing changed since the last build", "");
            }
            return Ok(format!("Nothing changed since the last build.\n{text}"));
        }
        let id = step.unwrap_or_else(|| self.steps.add("build", "run", "Building the app", ""));
        let began = Instant::now();
        let packages = self.packages.sandbox_packages();
        let reply = match self.sandbox.build(&self.project.files, &packages).await {
            Ok(reply) => reply,
            Err(message) => match self.sandbox.build(&self.project.files, &packages).await {
                Ok(reply) => reply,
                Err(_) => {
                    self.steps.send(id, "build", "fail", "The build sandbox is not available", &message);
                    return Err(message);
                }
            },
        };
        self.builds += 1;
        let seconds = began.elapsed().as_millis() as f64 / 1000.0;
        let result = self.judge(&reply);
        match &result {
            Ok(_) => {
                let word = if self.failed_before { "Fixed, build passed" } else { "Build passed" };
                // Only a judged, assembled bundle may replace the previous preview.
                (self.steps.sink)(json!({
                    "id": id, "kind": "build", "state": "ok",
                    "text": format!("{word} in {seconds:.1} s"),
                    "ms": self.steps.started.elapsed().as_millis() as u64,
                    "preview": self.last.as_ref().map(|app| &app.file),
                }));
                self.failed_before = false;
            }
            Err(text) => {
                self.steps.send(id, "build", "fail", &failure_line(&reply), &clip(text, 600));
                self.failed_before = true;
            }
        }
        let text = match &result {
            Ok(text) | Err(text) => text.clone(),
        };
        self.tried = Some((self.project.files.clone(), result));
        Ok(text)
    }

    fn judge(&mut self, reply: &sandbox::Reply) -> Result<String, String> {
        if reply.ok {
            crate::vendor::store_all(&reply.vendor, &self.packages, self.sandbox.vendor_ok())?;
        }
        let Some(html) = reply.html.as_deref().filter(|_| reply.ok) else {
            let mut text = format!("Build failed.\n{}", self.diagnostics(reply));
            if reply.diagnostics.is_empty() {
                let tail: String = reply.log.chars().rev().take(3000).collect::<Vec<_>>().into_iter().rev().collect();
                text.push_str(reply.error.as_deref().unwrap_or(&tail));
            }
            return Err(text);
        };
        if html.len() > MAX_HTML {
            return Err(format!(
                "The built app is {} KB and the limit is {} KB. Use fewer shadcn components (dialog, select, dropdown-menu and popover are the big ones).",
                html.len() / 1000, MAX_HTML / 1000
            ));
        }
        let (parts, file) = assemble(html, self.project.files.get("src/untl.json").map(String::as_str))
            .map_err(|why| format!("The project compiles, but src/untl.json is not right: {why}"))?;
        let problems = honest::problems(&self.project.files, &parts.steps, &self.bound);
        // The design lint runs with every passing build (like a linter in the
        // edit loop), so the model fixes AI-UI tells while it is still writing,
        // not in an extra round after it calls finish.
        let design = super::skills::review(&self.project.files);
        self.last = Some(Built { files: self.project.files.clone(), file, parts, html: html.to_owned() });
        let lint = if design.is_empty() {
            String::new()
        } else {
            format!("\nDesign lint (fix in this pass, finish checks it again):\n- {}", design.join("\n- "))
        };
        if problems.is_empty() {
            Ok(format!("Build passed. The app is {} KB. Call finish if the request is done.{lint}", html.len() / 1000))
        } else {
            Ok(format!("Build passed, but fix these before finish:\n- {}{lint}", problems.join("\n- ")))
        }
    }

    fn diagnostics(&self, reply: &sandbox::Reply) -> String {
        let mut out = String::new();
        for d in reply.diagnostics.iter().take(6) {
            out.push_str(&format!("{}:{}:{} {}\n", d.file, d.line, d.col, clip(&d.message, 300)));
            if d.line > 0
                && let Ok(text) = self.project.read(&d.file)
                && let Some(source) = text.lines().nth(d.line as usize - 1)
            {
                out.push_str(&format!("    {}\n", clip(source, 200)));
            }
        }
        if reply.diagnostics.len() > 6 {
            out.push_str(&format!("and {} more\n", reply.diagnostics.len() - 6));
        }
        for file in [super::derived::ACTIONS, super::derived::BINDINGS] {
            if reply.diagnostics.iter().any(|d| d.file == file) {
                out.push_str(&format!(
                    "{file} is made by Untl from src/untl.json. Fix src/untl.json or the code that imports it; edits to {file} are replaced on the next build.\n"
                ));
            }
        }
        out
    }

    async fn finish(
        &mut self,
        arguments: Value,
        step: Option<usize>,
        missing: &[String],
        request: &str,
    ) -> Ran {
        let id = step.unwrap_or_else(|| self.steps.add("finish", "run", "Checking the result", ""));
        let answer = arguments["answer"].as_str().unwrap_or_default().trim().to_owned();
        if words(&answer) > 450 {
            self.steps.send(id, "finish", "fail", "The answer is too long", "");
            return Ran::Text("The answer is too long. Keep it to about 400 words and call finish again.".into());
        }
        let unchanged = self.project.files == self.start;
        // A pure question: answer it and make no version, no files, no build.
        if !answer.is_empty() && unchanged && !self.project.files.is_empty() {
            self.steps.send(id, "finish", "ok", "Answered", "");
            return Ran::Finish(arguments);
        }
        if !self.project.files.contains_key("src/App.tsx") {
            self.steps.send(id, "finish", "fail", "Nothing is written yet", "");
            return Ran::Text("Nothing is written yet. Write the app first.".into());
        }
        if unchanged {
            self.steps.send(id, "finish", "fail", "Nothing changed", "");
            return Ran::Text(
                "Nothing changed. If the person asked a question, put the answer in finish.answer. Otherwise make the change first."
                    .into(),
            );
        }
        if self.tried.as_ref().is_none_or(|(files, _)| *files != self.project.files)
            && let Err(message) = self.build(None).await
        {
            return Ran::Down(message);
        }
        if let Some((_, Err(text))) = &self.tried {
            let text = format!("Not finished.\n{text}");
            self.steps.send(id, "finish", "fail", "The build does not pass yet", "");
            return Ran::Text(text);
        }
        let mut problems = self
            .last
            .as_ref()
            .map(|b| honest::problems(&b.files, &b.parts.steps, &self.bound))
            .unwrap_or_default();
        let asked = request.to_lowercase();
        let named = arguments["needs"].to_string().to_lowercase();
        for name in missing {
            if mentions(&asked, name) && !named.contains(name.as_str()) {
                problems.push(format!(
                    "The request mentions {name}, which is not connected. Say so on the page in one sentence, and list it in finish.needs."
                ));
            }
        }
        // The checks read text, so they can be wrong. They may hold the agent back
        // twice, or three times when the app is bound to map objects and has more to check.
        let allowed = if self.bound.is_empty() { 2 } else { 3 };
        if !problems.is_empty() && self.refusals < allowed {
            self.refusals += 1;
            let text = format!("Not finished. Fix these, build, and call finish again:\n- {}", problems.join("\n- "));
            self.steps.send(id, "finish", "fail", &format!("Found {} to fix before it is ready",
                if problems.len() == 1 { "1 thing".to_owned() } else { format!("{} things", problems.len()) }),
                &clip(&problems.join(" "), 600));
            return Ran::Text(text);
        }
        // The self-review pass: check the written code against the design and
        // UX skills, hold the agent once for the fixes, then let it finish. The
        // second look runs again, so the step never says "passed" for code that
        // still breaks the rules.
        let issues = self
            .last
            .as_ref()
            .map(|b| super::skills::review(&b.files))
            .unwrap_or_default();
        if !self.reviewed {
            self.reviewed = true;
            if !issues.is_empty() {
                let text = format!(
                    "Self-review found these design and UX issues. Fix them, build, and call finish again:\n- {}",
                    issues.join("\n- ")
                );
                self.steps.send(id, "finish", "fail", &format!("Review found {} to fix",
                    if issues.len() == 1 { "1 thing".to_owned() } else { format!("{} things", issues.len()) }),
                    &clip(&issues.join(" "), 600));
                return Ran::Text(text);
            }
        }
        if !issues.is_empty() {
            let left = if issues.len() == 1 { "1 design issue".to_owned() } else { format!("{} design issues", issues.len()) };
            self.steps.add("review", "fail", &format!("Finished with {left} left"), &clip(&issues.join(" "), 600));
        } else if super::skills::enabled() {
            self.steps.add("review", "ok", "Design and UX review passed", "");
        }
        if super::vision::enabled() && self.vision_rounds < super::vision::MAX_ROUNDS && self.calls_left > 0
            && let Some(built) = self.last.clone()
        {
            let same = self.vision_files.as_ref() == Some(&built.files);
            let outcome = if same {
                super::vision::Outcome {
                    ran: true,
                    issues: self.vision_issues.clone(),
                    thumbs: self.vision_thumbs.clone(),
                    receipt: None,
                }
            } else {
                let outcome =
                    super::vision::review(&built.html, self.nexus, self.deadline, &self.vision, &self.focus).await;
                if let Some(receipt) = &outcome.receipt {
                    self.extra_calls.push(receipt.clone());
                }
                outcome
            };
            if outcome.ran {
                self.vision_rounds += 1;
                if !same {
                    self.vision_files = Some(built.files.clone());
                    self.vision_issues = outcome.issues.clone();
                    self.vision_thumbs = outcome.thumbs.clone();
                }
                if self.vision_first.is_none() {
                    self.vision_first = Some(outcome.issues.clone());
                }
                let first = self.vision_first.clone().unwrap_or_default();
                let found = first.len();
                let seen = outcome.issues.len();
                // Say plainly when only the measured checks ran: the screenshots
                // were rendered but no vision model answered.
                let verb = if outcome.receipt.is_some() || same { "Looked at the app" } else { "Checked the app layout" };
                let text = if found == 0 {
                    format!("{verb}: no visual issues")
                } else if seen == 0 {
                    format!("{verb}: {}, fixed", issues_phrase(&first))
                } else if same || self.vision_rounds >= super::vision::MAX_ROUNDS {
                    format!("{verb}: {}, {seen} left ({})", issues_phrase(&first), categories(&outcome.issues))
                } else {
                    format!("{verb}: {}", issues_phrase(&outcome.issues))
                };
                let detail = clip(
                    &outcome
                        .issues
                        .iter()
                        .map(|f| format!("{}: {}", f.category, f.issue))
                        .collect::<Vec<_>>()
                        .join("; "),
                    600,
                );
                let state = if seen == 0 { "ok" } else { "fail" };
                match self.vision_step {
                    Some(step) => self.steps.send_shots(step, "vision", state, &text, &detail, &outcome.thumbs),
                    None => self.vision_step = Some(self.steps.add_shots("vision", state, &text, &detail, &outcome.thumbs)),
                }
                if seen > 0 && self.vision_rounds < super::vision::MAX_ROUNDS && !same {
                    let lines: Vec<String> =
                        outcome.issues.iter().map(|f| format!("[{}] {}", f.category, f.issue)).collect();
                    return Ran::Text(format!(
                        "A visual review of the rendered app (screenshots at 1440 and 390) found these issues. Make one focused repair, build, then call finish again:\n- {}",
                        lines.join("\n- ")
                    ));
                }
            }
        }
        self.steps.send(id, "finish", "ok", "Ready to try", "");
        Ran::Finish(arguments)
    }
}

/// "3 issues (spacing, contrast, empty)" for the Thinking block line.
fn issues_phrase(issues: &[super::vision::Finding]) -> String {
    let n = issues.len();
    let word = if n == 1 { "issue" } else { "issues" };
    format!("{n} {word} ({})", categories(issues))
}

/// Up to three distinct categories, in the order they were found.
fn categories(issues: &[super::vision::Finding]) -> String {
    let mut seen: Vec<&str> = Vec::new();
    for finding in issues {
        let name = finding.category.as_str();
        if !seen.contains(&name) {
            seen.push(name);
        }
    }
    seen.truncate(3);
    seen.join(", ")
}

/// A service named as a word of its own in the request.
fn mentions(request: &str, name: &str) -> bool {
    let words: &[&str] = match name {
        "github" => &["github", "pull request", "pull requests", "pr reviewing", "pr review"],
        "email" => &["send an email", "send email", "email them", "by email"],
        other => return request.split(|c: char| !c.is_alphanumeric()).any(|w| w == other),
    };
    words.iter().any(|w| request.contains(w))
}

fn failure_line(reply: &sandbox::Reply) -> String {
    let count = reply.diagnostics.len();
    match reply.diagnostics.first() {
        Some(d) if !d.file.is_empty() => {
            let name = d.file.rsplit('/').next().unwrap_or(&d.file);
            let place = if d.line > 0 { format!("{name}:{}", d.line) } else { name.to_owned() };
            format!("Build failed: {} in {place}", crate::builder::count(count, "error"))
        }
        _ if reply.ok => "Built, but it needs a change".into(),
        _ => "Build failed".into(),
    }
}

/// Marks a page built from a React project, so Studio knows how to change it.
pub const MARK: &str = "<meta name=\"untl-project\" content=\"react\">";

/// The app file: the built page plus the settings the agent wrote.
pub fn assemble(html: &str, settings: Option<&str>) -> Result<(appfile::Parts, String), String> {
    let settings: Map<String, Value> = match settings {
        None => return Err("write it with at least a title.".into()),
        Some(text) => serde_json::from_str(text).map_err(|e| format!("it is not a JSON object ({e})."))?,
    };
    let mut block = settings;
    // Only connector actions belong in the runtime settings. Server functions
    // already carry their own labels and access rules.
    if let Some(posts) = block.get_mut("actions").and_then(Value::as_array_mut) {
        posts.retain(|a| !super::declarations::local(a));
    }
    block.insert("untl".into(), json!(1));
    if block.contains_key("embed") {
        return Err("embed is set by the owner. Remove it.".into());
    }
    let title = block["title"].as_str().unwrap_or_default().trim().to_owned();
    let page = retitle(&appfile::strip_blocks(html), &title);
    let page = match page.find("</head>") {
        Some(at) if !page.contains(MARK) => format!("{}{MARK}{}", &page[..at], &page[at..]),
        _ => page,
    };
    let text = appfile::with_settings(&page, &Value::Object(block));
    let parts = appfile::parse(&text).map_err(|e| e.message().to_owned())?;
    let file = appfile::write(&parts);
    Ok((parts, file))
}

fn retitle(html: &str, title: &str) -> String {
    let safe = title.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    match (html.find("<title>"), html.find("</title>")) {
        (Some(a), Some(b)) if a < b && !title.is_empty() => {
            format!("{}<title>{safe}{}", &html[..a], &html[b..])
        }
        _ => html.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::stopped_summary;

    #[test]
    fn a_first_build_that_passed_is_not_called_a_failed_change() {
        // A fresh build can pass, then fail on a later edit, and still save its
        // first passing version. There is no earlier version to fall back to.
        assert_eq!(
            stopped_summary(false, true, true),
            "The app builds. The builder stopped before its final check, so try it before you share it."
        );
        assert_eq!(
            stopped_summary(false, true, false),
            "The last change did not build, so this is the version just before it."
        );
    }
}
