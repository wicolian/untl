//! Buildathon portal starter: a complete event portal for organizers,
//! builders and judges. One app file with typed tables and named actions.
//! Organizers approve applications, review private usage proof, sync judge
//! sheets and publish results. Builders sign in by email, submit a project
//! with proof and join community activities. Judges sign in by email and score
//! each submission on a weighted rubric. The app is designed for the row rule
//! "Each person sees rows where email matches their email", so each person
//! reads only their own rows; the proof table has no email field, so only
//! organizers see it.
use super::file;
use serde_json::{Map, Value, json};

const EVENT: &str = "Buildathon 2027";
const ENDS: &str = "2027-01-10T23:59";
const TRACKS: [&str; 3] = ["Agents and automation", "Developer tools", "Business apps"];
const MODELS: [&str; 2] = ["Nexus Auto", "Bring your own model"];
const AGENTS: [&str; 4] = ["Claude Code", "Codex", "Cursor", "Other"];
const MAX_TEAM: i64 = 5;
const MAX_TAKES: i64 = 5;
const DEMO_GOAL: i64 = 25;
const JUDGES: [(&str, &str, &str); 3] = [
    ("Priya Raman", "priya@judges.example", "Product"),
    ("Daniel Cho", "daniel@judges.example", "Engineering"),
    ("Nadia Petrova", "nadia@judges.example", "Design"),
];
const RUBRIC: [(&str, &str, i64); 5] = [
    ("business", "Business value", 30),
    ("market", "Market readiness", 25),
    ("technical", "Technical execution", 20),
    ("presentation", "Presentation", 20),
    ("docs", "Documentation", 5),
];
const CHALLENGES: [(&str, &str, i64, &str, &str); 4] = [
    ("first-demo", "Post your first community demo", 10, "2026-12-15T09:00", "Share a short take of your project on video."),
    ("agent-story", "Share how your coding agent built it", 15, "2026-12-17T09:00", "Post a thread or clip on how you worked with your agent."),
    ("open-source", "Publish a starter template", 20, "2026-12-19T09:00", "Open source a small template others can reuse."),
    ("feedback", "Give feedback on two demos", 10, "2026-12-22T09:00", "Watch two community demos and leave useful notes."),
];

const PAGE_JS: &str = include_str!("buildathon_page.js");

fn config() -> Value {
    let judges: Vec<Value> = JUDGES
        .iter()
        .map(|(name, email, focus)| json!({"name": name, "email": email, "focus": focus}))
        .collect();
    let rubric: Vec<Value> = RUBRIC
        .iter()
        .map(|(id, name, weight)| json!({"id": id, "name": name, "weight": weight}))
        .collect();
    let challenges: Vec<Value> = CHALLENGES
        .iter()
        .map(|(id, title, credits, opens, detail)| json!({"id": id, "title": title, "credits": credits, "opens": opens, "detail": detail}))
        .collect();
    json!({
        "event": EVENT,
        "ends": ENDS,
        "tracks": TRACKS,
        "models": MODELS,
        "agents": AGENTS,
        "rubric": rubric,
        "judges": judges,
        "challenges": challenges,
        "demo_goal": DEMO_GOAL,
        "max_takes": MAX_TAKES,
        "max_team": MAX_TEAM,
    })
}

/// Every table the starter declares, with its columns. `participants` and
/// `submissions` can bind to map objects of the same name when the workspace
/// has them.
fn column_map(table: &str) -> Map<String, Value> {
    let cols: Value = match table {
        "participants" => json!({
            "email": {"type": "text", "required": true},
            "name": {"type": "text", "required": true},
            "country": {"type": "text"},
            "track": {"type": "text"},
            "model_option": {"type": "text"},
            "team_size": {"type": "number"},
            "team_name": {"type": "text"},
            "team_members": {"type": "text"},
            "links": {"type": "text"},
            "status": {"type": "text", "required": true},
            "reason": {"type": "text"},
            "verification": {"type": "text", "required": true},
            "created": {"type": "text", "required": true},
        }),
        "submissions" => json!({
            "email": {"type": "text", "required": true},
            "title": {"type": "text"},
            "overview": {"type": "text"},
            "repo": {"type": "text"},
            "video": {"type": "text"},
            "builders": {"type": "text"},
            "track": {"type": "text"},
            "agent": {"type": "text"},
            "model": {"type": "text"},
            "socials": {"type": "text"},
            "intro_video": {"type": "text"},
            "proof_id": {"type": "text"},
            "proof_at": {"type": "text"},
            "ready": {"type": "yesno"},
            "submitted": {"type": "yesno"},
            "submitted_at": {"type": "text"},
        }),
        "proof" => json!({
            "uploader": {"type": "text", "required": true},
            "submission": {"type": "text"},
            "id_number": {"type": "text", "required": true},
            "shot1": {"type": "text"},
            "shot2": {"type": "text"},
            "shot1_name": {"type": "text"},
            "shot2_name": {"type": "text"},
            "at": {"type": "text", "required": true},
        }),
        "demos" => json!({
            "email": {"type": "text", "required": true},
            "title": {"type": "text", "required": true},
            "url": {"type": "text", "required": true},
            "seconds": {"type": "number", "required": true},
            "note": {"type": "text"},
            "at": {"type": "text", "required": true},
        }),
        "claims" => json!({
            "email": {"type": "text", "required": true},
            "challenge": {"type": "text", "required": true},
            "note": {"type": "text"},
            "status": {"type": "text", "required": true},
            "at": {"type": "text", "required": true},
            "granted_at": {"type": "text"},
            "granted_by": {"type": "text"},
        }),
        "scores" => json!({
            "email": {"type": "text", "required": true},
            "judge_name": {"type": "text"},
            "submission": {"type": "text", "required": true},
            "criterion": {"type": "text", "required": true},
            "score": {"type": "number", "required": true},
            "note": {"type": "text"},
            "at": {"type": "text", "required": true},
        }),
        "cards" => json!({
            "email": {"type": "text", "required": true},
            "kind": {"type": "text", "required": true},
            "submission": {"type": "text", "required": true},
            "title": {"type": "text"},
            "overview": {"type": "text"},
            "repo": {"type": "text"},
            "video": {"type": "text"},
            "builders": {"type": "text"},
            "track": {"type": "text"},
            "agent": {"type": "text"},
            "model": {"type": "text"},
            "rank": {"type": "number"},
            "weighted": {"type": "number"},
            "at": {"type": "text", "required": true},
        }),
        "settings" => json!({
            "key": {"type": "text", "required": true},
            "value": {"type": "text", "required": true},
            "at": {"type": "text", "required": true},
        }),
        _ => json!({}),
    };
    cols.as_object().cloned().unwrap_or_default()
}

/// True when an existing map object's fields fit this table's columns, so
/// binding it will not clash on a field's type.
pub fn compatible(table: &str, fields: &Map<String, Value>) -> bool {
    for (name, spec) in column_map(table) {
        if let Some(existing) = fields.get(&name) {
            let ours = spec["type"].as_str().unwrap_or("text");
            let theirs = existing["type"].as_str().unwrap_or("text");
            if ours != theirs {
                return false;
            }
        }
    }
    true
}

fn tables(participants_object: Option<&str>, submissions_object: Option<&str>) -> Value {
    let mut out = Map::new();
    for name in ["participants", "submissions", "proof", "demos", "claims", "scores", "cards", "settings"] {
        let mut body = Map::new();
        body.insert("columns".into(), Value::Object(column_map(name)));
        let bound = match name {
            "participants" => participants_object,
            "submissions" => submissions_object,
            _ => None,
        };
        if let Some(object) = bound {
            body.insert("object".into(), json!(object));
        }
        out.insert(name.to_owned(), Value::Object(body));
    }
    Value::Object(out)
}

fn js(text: &str) -> String {
    Value::String(text.to_owned()).to_string().replace("</", "<\\/")
}

fn consts(names: &[&str]) -> String {
    let judges: Vec<Value> = JUDGES
        .iter()
        .map(|(name, email, _)| json!({"name": name, "email": email}))
        .collect();
    let rubric: Vec<Value> = RUBRIC
        .iter()
        .map(|(id, name, weight)| json!({"id": id, "name": name, "weight": weight}))
        .collect();
    let challenges: Vec<Value> = CHALLENGES
        .iter()
        .map(|(id, _, _, opens, _)| json!({"id": id, "opens": opens}))
        .collect();
    let all: Vec<(&str, String)> = vec![
        ("ENDS", js(ENDS)),
        ("TRACKS", json!(TRACKS).to_string()),
        ("MODELS", json!(MODELS).to_string()),
        ("AGENTS", json!(AGENTS).to_string()),
        ("JUDGES", Value::Array(judges).to_string()),
        ("RUBRIC", Value::Array(rubric).to_string()),
        ("CHALLENGES", Value::Array(challenges).to_string()),
    ];
    names
        .iter()
        .map(|name| {
            let (_, value) = all.iter().find(|(k, _)| k == name).expect("known const");
            format!("const {name}={value};")
        })
        .collect::<Vec<_>>()
        .join("")
}

fn fn_code(names: &[&str], body: &str) -> String {
    // The function is one expression: the shared constants live inside it.
    let (head, rest) = if let Some(rest) = body.strip_prefix("function (input, db, ctx) {") {
        ("function (input, db, ctx) {", rest)
    } else if let Some(rest) = body.strip_prefix("function (input, db) {") {
        ("function (input, db) {", rest)
    } else {
        ("function (input, db, ctx) {", body)
    };
    let inner = rest.strip_suffix('}').unwrap_or(rest);
    format!("{head}{}{inner}}}", consts(names))
}

fn functions() -> Value {
    let mut out = Map::new();
    let mut add = |name: &str, label: &str, who: &[&str], writes: &[&str], names: &[&str], body: &str| {
        out.insert(
            name.to_owned(),
            json!({
                "label": label,
                "who": who,
                "writes": writes,
                "code": fn_code(names, body),
            }),
        );
    };
    add("register", "Register for the buildathon", &["anyone"], &["participants"], &["TRACKS", "MODELS", "JUDGES"], REGISTER);
    add("review_application", "Approve, reject or verify an application", &["owner"], &["participants"], &[], REVIEW);
    add("save_submission", "Save project submission and proof", &["user", "owner"], &["submissions", "proof"], &["ENDS", "TRACKS", "MODELS", "AGENTS", "JUDGES"], SAVE_SUBMISSION);
    add("submit_project", "Submit project", &["user", "owner"], &["submissions"], &["ENDS", "JUDGES"], SUBMIT_PROJECT);
    add("post_activity", "Post a demo, enter a challenge or grant a claim", &["user", "owner"], &["demos", "claims"], &["JUDGES", "CHALLENGES"], POST_ACTIVITY);
    add("score_submission", "Score a submission", &["user"], &["scores"], &["JUDGES", "RUBRIC"], SCORE_SUBMISSION);
    add("publish_results", "Sync judge sheets or publish results", &["owner"], &["settings", "cards"], &["RUBRIC", "JUDGES"], PUBLISH_RESULTS);
    add("load_sample", "Load sample data", &["owner"], &["participants", "submissions", "proof", "demos", "claims", "scores", "cards", "settings"], &["JUDGES", "RUBRIC"], LOAD_SAMPLE);
    Value::Object(out)
}

/// The starter's title and app file. Each argument is the name of a map object
/// to bind that table to, when the workspace already has one.
pub fn buildathon(participants_object: Option<&str>, submissions_object: Option<&str>) -> String {
    file(
        "Buildathon portal",
        "Register, submit a project with proof, post community demos, earn challenge credits and judge on a weighted rubric.",
        config(),
        PAGE_JS,
        tables(participants_object, submissions_object),
        functions(),
    )
}

const REGISTER: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const email = String((ctx.user && ctx.user.email) || input.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email.');
  if (JUDGES.some((j) => j.email === email)) throw new Error('Judges do not register as builders.');
  const name = clean(input.name, 80);
  if (!name) throw new Error('Write your name.');
  const country = clean(input.country, 60);
  if (!country) throw new Error('Write your country.');
  const track = clean(input.track, 60);
  if (TRACKS.indexOf(track) < 0) throw new Error('Choose a track.');
  const model = clean(input.model_option, 60);
  if (MODELS.indexOf(model) < 0) throw new Error('Choose a model option.');
  const team_size = Number(input.team_size);
  if (!Number.isInteger(team_size) || team_size < 1 || team_size > 5) throw new Error('Team size must be a whole number from 1 to 5.');
  const team_name = clean(input.team_name, 80);
  const team_members = clean(input.team_members, 400);
  const links = clean(input.links, 400);
  const at = when(input.at);
  const mine = db.list('participants', {limit: 500}).find((r) => String(r.email || '').toLowerCase() === email);
  if (mine) {
    if (mine.status === 'approved') throw new Error('Your application is already approved.');
    db.update('participants', mine.id, {name, country, track, model_option: model, team_size, team_name, team_members, links, status: 'pending', reason: ''});
    return {id: mine.id, updated: true};
  }
  const row = db.insert('participants', {email, name, country, track, model_option: model, team_size, team_name, team_members, links, status: 'pending', reason: '', verification: 'under_review', created: at});
  return {id: row.id, updated: false};
}"#;

const REVIEW: &str = r#"function (input, db, ctx) {
  const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const row = db.get('participants', String(input.id || ''));
  if (!row) throw new Error('Choose an application.');
  const patch = {};
  if (input.decision !== undefined && input.decision !== null && input.decision !== '') {
    const d = String(input.decision);
    if (d !== 'approved' && d !== 'rejected' && d !== 'pending') throw new Error('Choose approved or rejected.');
    const reason = clean(input.reason, 300);
    if (d === 'rejected' && !reason) throw new Error('Write why you reject this application.');
    patch.status = d;
    patch.reason = d === 'rejected' ? reason : '';
  }
  if (input.verification !== undefined && input.verification !== null && input.verification !== '') {
    const v = String(input.verification);
    if (v !== 'under_review' && v !== 'verified' && v !== 'needs_info') throw new Error('Choose a verification status.');
    patch.verification = v;
  }
  if (!Object.keys(patch).length) throw new Error('Choose a decision or a verification status.');
  db.update('participants', row.id, patch);
  return {id: row.id, status: patch.status || row.status, verification: patch.verification || row.verification};
}"#;

const SAVE_SUBMISSION: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const at = when(input.at);
  const role = ctx.user && ctx.user.role;
  const email = String((ctx.user && ctx.user.email) || input.email || '').trim().toLowerCase();
  if (!email) throw new Error('Sign in to save your project.');
  if (JUDGES.some((j) => j.email === email)) throw new Error('Judges cannot change submissions.');
  if (at > ENDS) throw new Error('The buildathon has ended. Submissions are locked.');
  if (role === 'user') {
    const p = db.list('participants', {limit: 20}).find((r) => String(r.email || '').toLowerCase() === email);
    if (!p || p.status !== 'approved') throw new Error('Your application must be approved before you can submit.');
  }
  const link = (v, label) => { const s = clean(v, 300); if (!s) return ''; if (!/^https:\/\/[^\s]+$/i.test(s)) throw new Error('The ' + label + ' must start with https://'); return s; };
  const fields = {
    title: clean(input.title, 100),
    overview: clean(input.overview, 300),
    repo: link(input.repo, 'public repo URL'),
    video: link(input.video, 'demo video URL'),
    builders: clean(input.builders, 300),
    track: clean(input.track, 60),
    agent: clean(input.agent, 60),
    model: clean(input.model, 60),
    socials: clean(input.socials, 400),
    intro_video: link(input.intro_video, 'intro video URL')
  };
  if (fields.overview.length > 180) throw new Error('Keep the overview to 180 characters.');
  if (fields.track && TRACKS.indexOf(fields.track) < 0) throw new Error('Choose a track from the list.');
  if (fields.agent && AGENTS.indexOf(fields.agent) < 0) throw new Error('Choose a coding agent from the list.');
  if (fields.model && MODELS.indexOf(fields.model) < 0) throw new Error('Choose a model option from the list.');
  const mine = db.list('submissions', {limit: 200}).find((r) => String(r.email || '').toLowerCase() === email);
  const savedProof = mine ? String(mine.proof_id || '') : '';
  const hasShot = input.shot1 !== undefined || input.shot2 !== undefined || input.shot1_name !== undefined || input.shot2_name !== undefined;
  const pidIn = input.proof_id !== undefined && input.proof_id !== null && String(input.proof_id).trim() !== '';
  let proof = null;
  if (hasShot || (pidIn && clean(input.proof_id, 80) !== savedProof)) {
    const pid = clean(input.proof_id, 80);
    const s1 = String(input.shot1 || '');
    const s2 = String(input.shot2 || '');
    if (!pid) throw new Error('Write the usage proof account ID.');
    if (!s1.startsWith('data:image/') || !s2.startsWith('data:image/')) throw new Error('Upload both usage proof images.');
    if (s1.length > 1900 || s2.length > 1900) throw new Error('Each proof image must be smaller.');
    proof = {id_number: pid, shot1: s1, shot2: s2, shot1_name: clean(input.shot1_name, 80), shot2_name: clean(input.shot2_name, 80)};
    fields.proof_id = pid;
    fields.proof_at = at;
  }
  const wantReady = input.ready === true;
  const merged = Object.assign({}, mine || {}, fields);
  if (wantReady) {
    const missing = [];
    const need = [['title', 'project title'], ['overview', 'overview'], ['repo', 'public repo URL'], ['video', 'demo video URL'], ['builders', 'builders'], ['track', 'track'], ['agent', 'coding agent'], ['model', 'model option'], ['proof_id', 'usage proof']];
    for (const item of need) if (!String(merged[item[0]] || '').trim()) missing.push(item[1]);
    if (missing.length) throw new Error('Add before marking ready: ' + missing.join(', ') + '.');
    if (String(merged.overview).length > 180) throw new Error('Keep the overview to 180 characters.');
  }
  let id;
  if (mine) {
    const changed = Object.keys(fields).some((k) => String(mine[k] == null ? '' : mine[k]) !== String(fields[k] == null ? '' : fields[k])) || (proof !== null && proof.id_number !== savedProof);
    const keepSubmitted = wantReady && mine.submitted === true && !changed;
    const patch = Object.assign({}, fields, {ready: wantReady, submitted: keepSubmitted});
    if (!keepSubmitted) patch.submitted_at = '';
    db.update('submissions', mine.id, patch);
    id = mine.id;
  } else {
    const row = db.insert('submissions', Object.assign({email, ready: wantReady, submitted: false, submitted_at: ''}, fields));
    id = row.id;
  }
  if (proof) db.insert('proof', Object.assign({uploader: email, submission: id, at}, proof));
  return {id, ready: wantReady};
}"#;

const SUBMIT_PROJECT: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const at = when(input.at);
  const email = String((ctx.user && ctx.user.email) || input.email || '').trim().toLowerCase();
  if (!email) throw new Error('Sign in to submit.');
  if (JUDGES.some((j) => j.email === email)) throw new Error('Judges cannot change submissions.');
  if ((ctx.user && ctx.user.role) === 'user') {
    const p = db.list('participants', {limit: 20}).find((r) => String(r.email || '').toLowerCase() === email);
    if (!p || p.status !== 'approved') throw new Error('Your application must be approved before you can submit.');
  }
  if (at > ENDS) throw new Error('The buildathon has ended. Submissions are locked.');
  const mine = db.list('submissions', {limit: 200}).find((r) => String(r.email || '').toLowerCase() === email);
  if (!mine) throw new Error('Save your project first.');
  const missing = [];
  const need = [['title', 'project title'], ['overview', 'overview'], ['repo', 'public repo URL'], ['video', 'demo video URL'], ['builders', 'builders'], ['track', 'track'], ['agent', 'coding agent'], ['model', 'model option'], ['proof_id', 'usage proof']];
  for (const item of need) if (!String(mine[item[0]] || '').trim()) missing.push(item[1]);
  if (missing.length) throw new Error('Add before submitting: ' + missing.join(', ') + '.');
  if (String(mine.overview).length > 180) throw new Error('Keep the overview to 180 characters.');
  if (mine.ready !== true) throw new Error('Turn on ready to submit first.');
  if (mine.submitted === true) throw new Error('This project is already submitted.');
  db.update('submissions', mine.id, {submitted: true, submitted_at: at});
  return {id: mine.id, submitted_at: at};
}"#;

const POST_ACTIVITY: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const at = when(input.at);
  const role = ctx.user && ctx.user.role;
  const email = String((ctx.user && ctx.user.email) || '').trim().toLowerCase();
  const kind = String(input.kind || '');
  if (kind === 'grant') {
    if (role !== 'owner') throw new Error('Only the organizer can grant a claim.');
    const c = db.get('claims', String(input.id || ''));
    if (!c) throw new Error('Choose a claim.');
    if (c.status === 'granted') throw new Error('This claim is already granted.');
    db.update('claims', c.id, {status: 'granted', granted_at: at, granted_by: String((ctx.user && ctx.user.email) || 'organizer')});
    return {id: c.id, status: 'granted'};
  }
  if (!email) throw new Error('Sign in first.');
  if (role !== 'owner') {
    if (JUDGES.some((j) => j.email === email)) throw new Error('Judges do not post activities.');
    const p = db.list('participants', {limit: 20}).find((r) => String(r.email || '').toLowerCase() === email);
    if (!p || p.status !== 'approved') throw new Error('Your application must be approved first.');
  }
  if (kind === 'demo') {
    const mine = db.list('demos', {limit: 500}).filter((d) => String(d.email || '').toLowerCase() === email);
    if (mine.length >= 5) throw new Error('You can post up to 5 community demos.');
    const title = clean(input.title, 100);
    if (!title) throw new Error('Write a title for the demo.');
    const url = clean(input.url, 300);
    if (!/^https:\/\/[^\s]+$/i.test(url)) throw new Error('The demo link must start with https://');
    const seconds = Number(input.seconds);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 180) throw new Error('Keep each demo take to 3 minutes (180 seconds) or less.');
    const row = db.insert('demos', {email, title, url, seconds, note: clean(input.note, 300), at});
    return {id: row.id, takes: mine.length + 1};
  }
  if (kind === 'claim') {
    const id = String(input.challenge || '');
    const ch = CHALLENGES.find((c) => c.id === id);
    if (!ch) throw new Error('Choose a challenge.');
    if (at < ch.opens) throw new Error('This challenge opens on ' + ch.opens.replace('T', ' ') + ' UTC.');
    const mine = db.list('claims', {limit: 200}).filter((c) => String(c.email || '').toLowerCase() === email);
    const old = mine.find((c) => c.challenge === id);
    const note = clean(input.note, 400);
    if (!note) throw new Error('Write a short note about your entry.');
    if (old) {
      if (old.status === 'granted') throw new Error('You already earned this challenge.');
      db.update('claims', old.id, {note, at, status: 'pending'});
      return {id: old.id, updated: true};
    }
    const row = db.insert('claims', {email, challenge: id, note, status: 'pending', at, granted_at: '', granted_by: ''});
    return {id: row.id, updated: false};
  }
  throw new Error('Choose a demo or a challenge.');
}"#;

const SCORE_SUBMISSION: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const email = String((ctx.user && ctx.user.email) || '').trim().toLowerCase();
  const judge = JUDGES.find((j) => j.email === email);
  if (!judge) throw new Error('Only named judges can score submissions.');
  const at = when(input.at);
  const sub = String(input.submission || '');
  if (!sub) throw new Error('Choose a submission.');
  const card = db.list('cards', {limit: 500}).find((c) => c.kind === 'judge' && c.submission === sub);
  if (!card) throw new Error('This submission is not on your judging sheet.');
  const crit = RUBRIC.find((c) => c.id === String(input.criterion || ''));
  if (!crit) throw new Error('Choose a rubric criterion.');
  const score = Number(input.score);
  if (!Number.isInteger(score) || score < 1 || score > 10) throw new Error('Score must be a whole number from 1 to 10.');
  const note = clean(input.note, 500);
  if (!note) throw new Error('Write a short note for this score.');
  const old = db.list('scores', {limit: 500}).find((s) => s.submission === sub && s.criterion === crit.id);
  if (old) { db.update('scores', old.id, {score, note, judge_name: judge.name, at}); return {id: old.id, updated: true}; }
  const row = db.insert('scores', {email, judge_name: judge.name, submission: sub, criterion: crit.id, score, note, at});
  return {id: row.id, updated: false};
}"#;

const PUBLISH_RESULTS: &str = r#"function (input, db, ctx) {
  const when = (v) => { const t = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) throw new Error('The change needs its time.'); return t.slice(0, 16); };
  const action = String(input.action || '');
  if (action === 'whoami') return {owner: true};
  const at = when(input.at);
  const cards = db.list('cards', {limit: 500});
  const setPublished = (val) => {
    const s = db.list('settings', {limit: 50}).find((r) => r.key === 'published');
    if (s) db.update('settings', s.id, {value: val, at});
    else db.insert('settings', {key: 'published', value: val, at});
  };
  if (action === 'sync') {
    const subs = db.list('submissions', {limit: 500}).filter((s) => s.submitted === true);
    for (const j of JUDGES) {
      for (const c of cards.filter((x) => x.kind === 'judge' && x.email === j.email)) db.delete('cards', c.id);
      for (const s of subs) db.insert('cards', {email: j.email, kind: 'judge', submission: s.id, title: s.title || '', overview: s.overview || '', repo: s.repo || '', video: s.video || '', builders: s.builders || '', track: s.track || '', agent: s.agent || '', model: s.model || '', rank: 0, weighted: 0, at});
    }
    return {cards: subs.length * JUDGES.length, submissions: subs.length};
  }
  if (action === 'publish' || action === 'unpublish') {
    for (const c of cards.filter((x) => x.kind === 'result')) db.delete('cards', c.id);
    if (action === 'unpublish') { setPublished('no'); return {published: false, ranked: 0}; }
    const subs = db.list('submissions', {limit: 500}).filter((s) => s.submitted === true);
    const scores = db.list('scores', {limit: 500});
    const ranked = [];
    for (const s of subs) {
      let total = 0, count = 0;
      for (const c of RUBRIC) {
        const list = scores.filter((x) => x.submission === s.id && x.criterion === c.id);
        if (list.length) { const avg = list.reduce((a, x) => a + Number(x.score || 0), 0) / list.length; total += avg / 10 * c.weight; count++; }
      }
      if (count) ranked.push({s, weighted: Math.round(total * 10) / 10});
    }
    ranked.sort((a, b) => b.weighted - a.weighted || String(a.s.title || '').localeCompare(String(b.s.title || '')));
    ranked.forEach((x, i) => {
      db.insert('cards', {email: x.s.email, kind: 'result', submission: x.s.id, title: x.s.title || '', overview: x.s.overview || '', repo: x.s.repo || '', video: x.s.video || '', builders: x.s.builders || '', track: x.s.track || '', agent: x.s.agent || '', model: x.s.model || '', rank: i + 1, weighted: x.weighted, at});
    });
    setPublished('yes');
    return {published: true, ranked: ranked.length};
  }
  throw new Error('Choose sync, publish or unpublish.');
}"#;

const LOAD_SAMPLE: &str = r##"function (input, db) {
  if (db.list('participants', {limit: 1}).length || db.list('submissions', {limit: 1}).length) throw new Error('Sample data is already loaded.');
  const shot = (label, n) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e8efe9"/><text x="20" y="38" font-family="sans-serif" font-size="15" fill="#1b1a17">' + label + '</text><rect x="20" y="120" width="' + n + '" height="36" fill="#1c5a43"/></svg>');
  const people = [
    ['maya@lumen.example', 'Maya Iyer', 'India', 'Agents and automation', 'Nexus Auto', 3, 'Team Lumen', 'Maya Iyer, Ravi Shah, Ana Dias', 'https://lumen.example', 'approved', '', 'verified', '2026-12-15T10:15'],
    ['leo@brandt.example', 'Leo Brandt', 'Germany', 'Developer tools', 'Bring your own model', 1, 'Solo', '', 'https://brandt.example', 'approved', '', 'under_review', '2026-12-15T11:40'],
    ['amara@paperless.example', 'Amara Okafor', 'Nigeria', 'Business apps', 'Nexus Auto', 2, 'Paperless', 'Amara Okafor, Tunde Bello', 'https://paperless.example', 'approved', '', 'under_review', '2026-12-16T08:20'],
    ['sofia@shelfwise.example', 'Sofia Mendes', 'Brazil', 'Business apps', 'Nexus Auto', 4, 'Shelfwise', 'Sofia Mendes, Joao Pires, Lia Costa, Bia Rocha', 'https://shelfwise.example', 'approved', '', 'verified', '2026-12-16T09:05'],
    ['kenji@waitless.example', 'Kenji Sato', 'Japan', 'Agents and automation', 'Nexus Auto', 3, 'Waitless', 'Kenji Sato, Hana Mori, Ren Ito', 'https://waitless.example', 'pending', '', 'under_review', '2026-12-19T14:10'],
    ['noah@kite.example', 'Noah Kim', 'Canada', 'Developer tools', 'Bring your own model', 1, 'Solo', '', 'https://kite.example', 'rejected', 'Needs a public demo link and a smaller team.', 'under_review', '2026-12-18T16:30']
  ];
  for (const p of people) db.insert('participants', {email: p[0], name: p[1], country: p[2], track: p[3], model_option: p[4], team_size: p[5], team_name: p[6], team_members: p[7], links: p[8], status: p[9], reason: p[10], verification: p[11], created: p[12]});
  const s1 = db.insert('submissions', {email: 'maya@lumen.example', title: 'Lumen shelf scanner', overview: 'Counts stock from one phone photo and flags gaps before the shift.', repo: 'https://c.example/lumen/shelf-scanner', video: 'https://v.example/lumen-demo', builders: 'Maya Iyer, Ravi Shah, Ana Dias', track: 'Agents and automation', agent: 'Claude Code', model: 'Nexus Auto', socials: 'https://s.example/maya', intro_video: 'https://v.example/maya-intro', proof_id: 'NX-48213', proof_at: '2026-12-18T17:00', ready: true, submitted: true, submitted_at: '2026-12-19T15:20'});
  const s2 = db.insert('submissions', {email: 'leo@brandt.example', title: 'Invoice inbox', overview: 'Reads supplier invoices, checks totals and files each one to the right project.', repo: 'https://c.example/brandt/invoice-inbox', video: 'https://v.example/brandt-invoice', builders: 'Leo Brandt', track: 'Developer tools', agent: 'Codex', model: 'Bring your own model', socials: 'https://s.example/leo', intro_video: '', proof_id: 'NX-51902', proof_at: '2026-12-19T17:30', ready: true, submitted: true, submitted_at: '2026-12-19T18:05'});
  const s3 = db.insert('submissions', {email: 'amara@paperless.example', title: 'Clinic queue', overview: 'Tells patients when to leave home so the waiting room stays under ten people.', repo: 'https://c.example/paperless/clinic-queue', video: 'https://v.example/paperless-clinic', builders: 'Amara Okafor, Tunde Bello', track: 'Business apps', agent: 'Claude Code', model: 'Nexus Auto', socials: 'https://s.example/amara', intro_video: '', proof_id: 'NX-50331', proof_at: '2026-12-20T09:10', ready: true, submitted: true, submitted_at: '2026-12-20T09:40'});
  db.insert('submissions', {email: 'sofia@shelfwise.example', title: 'Shelfwise counts', overview: 'Recounts only the differences after a stock take.', repo: '', video: '', builders: 'Sofia Mendes', track: 'Business apps', agent: 'Claude Code', model: 'Nexus Auto', socials: '', intro_video: '', proof_id: '', proof_at: '', ready: false, submitted: false, submitted_at: ''});
  const proofs = [[s1, 'maya@lumen.example', 'NX-48213', 'Usage: 42 calls', 120, '2026-12-18T17:00'], [s2, 'leo@brandt.example', 'NX-51902', 'Usage: 31 calls', 95, '2026-12-19T17:30'], [s3, 'amara@paperless.example', 'NX-50331', 'Usage: 27 calls', 85, '2026-12-20T09:10']];
  for (const p of proofs) db.insert('proof', {uploader: p[1], submission: p[0].id, id_number: p[2], shot1: shot(p[3], p[4]), shot2: shot('Daily usage', 60), shot1_name: 'usage.png', shot2_name: 'days.png', at: p[5]});
  const demos = [
    ['maya@lumen.example', 'Shelf scanner in two minutes', 'https://v.example/lumen/shelf-scanner', 118, 'One photo to a restock list.', '2026-12-16T10:00'],
    ['leo@brandt.example', 'Invoice inbox walkthrough', 'https://v.example/brandt/invoice-inbox', 152, 'Inbox to filed.', '2026-12-16T14:20'],
    ['amara@paperless.example', 'Clinic queue demo', 'https://v.example/paperless/clinic-queue', 95, 'Waiting room under ten.', '2026-12-17T09:10'],
    ['sofia@shelfwise.example', 'Shelfwise recount', 'https://v.example/shelfwise/recount', 170, 'Only differences recounted.', '2026-12-17T11:45'],
    ['maya@lumen.example', 'Agent run log', 'https://v.example/lumen/agent-log', 104, 'How Claude Code built it.', '2026-12-18T15:00'],
    ['amara@paperless.example', 'Team handoff', 'https://v.example/paperless/handoff', 141, 'Two builders, one repo.', '2026-12-19T13:30']
  ];
  for (const d of demos) db.insert('demos', {email: d[0], title: d[1], url: d[2], seconds: d[3], note: d[4], at: d[5]});
  const claims = [
    ['maya@lumen.example', 'first-demo', 'Posted the shelf scanner demo.', 'granted', '2026-12-16T10:30', '2026-12-16T12:00', 'organizer@buildathon.example'],
    ['leo@brandt.example', 'first-demo', 'Invoice inbox walkthrough.', 'granted', '2026-12-16T14:40', '2026-12-16T16:00', 'organizer@buildathon.example'],
    ['amara@paperless.example', 'agent-story', 'Thread on the agent run.', 'pending', '2026-12-19T09:15', '', ''],
    ['maya@lumen.example', 'open-source', 'Published shelf scanner starter.', 'granted', '2026-12-19T14:00', '2026-12-19T16:30', 'organizer@buildathon.example']
  ];
  for (const c of claims) db.insert('claims', {email: c[0], challenge: c[1], note: c[2], status: c[3], at: c[4], granted_at: c[5], granted_by: c[6]});
  const seedScores = (judge, sub, values) => RUBRIC.forEach((c, i) => db.insert('scores', {email: judge.email, judge_name: judge.name, submission: sub.id, criterion: c.id, score: values[i], note: 'Sample note.', at: '2026-12-20T08:30'}));
  seedScores(JUDGES[0], s1, [9, 8, 8, 9, 7]); seedScores(JUDGES[1], s1, [8, 8, 9, 8, 8]); seedScores(JUDGES[2], s1, [9, 9, 8, 9, 8]);
  seedScores(JUDGES[0], s2, [8, 7, 8, 7, 8]); seedScores(JUDGES[1], s2, [8, 8, 8, 7, 7]); seedScores(JUDGES[2], s2, [7, 7, 8, 8, 8]);
  seedScores(JUDGES[0], s3, [9, 8, 9, 8, 7]);
  const at = '2026-12-20T08:00';
  for (const j of JUDGES) for (const s of [s1, s2, s3]) db.insert('cards', {email: j.email, kind: 'judge', submission: s.id, title: s.title, overview: s.overview, repo: s.repo, video: s.video, builders: s.builders, track: s.track, agent: s.agent, model: s.model, rank: 0, weighted: 0, at});
  db.insert('settings', {key: 'published', value: 'no', at});
  return {loaded: true};
}"##;

#[cfg(test)]
mod tests {
    use super::buildathon;
    use crate::{
        api::router,
        appfile,
        db::Database,
        model::{now, token},
    };
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, header},
    };
    use serde_json::{Value, json};
    use sha2::{Digest, Sha256};
    use std::path::PathBuf;
    use tower::ServiceExt;

    struct Fixture {
        app: Router,
        db: Database,
        path: PathBuf,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    async fn call(f: &Fixture, host: &str, method: &str, path: &str, cookie: &str, body: Option<Value>) -> (u16, Value, String) {
        let mut req = Request::builder().method(method).uri(path).header("host", host);
        if body.is_some() {
            req = req.header("origin", format!("http://{host}")).header(header::CONTENT_TYPE, "application/json");
        }
        if !cookie.is_empty() {
            req = req.header(header::COOKIE, cookie);
        }
        let body = body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty);
        let response = f.app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
        let code = response.status().as_u16();
        let set = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap_or_default()
            .to_owned();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null), set)
    }

    async fn ok(f: &Fixture, host: &str, path: &str, cookie: &str, body: Value) -> Value {
        let (code, out, _) = call(f, host, "POST", path, cookie, Some(body)).await;
        assert_eq!(code, 200, "{path}: {out}");
        out
    }

    fn dns(host: &str, values: &[&str]) {
        crate::site::FAKE_TXT.with(|m| {
            m.borrow_mut().insert(format!("_untl.{host}"), values.iter().map(|v| v.to_string()).collect())
        });
    }

    async fn known_code(f: &Fixture, app: &str, email: &str) {
        let (app, email) = (app.to_owned(), email.to_owned());
        f.db.transact(move |conn, now| {
            let hash = format!("{:x}", Sha256::digest(format!("untl-site-code:{app}:{email}:s:123456").as_bytes()));
            conn.execute(
                "INSERT INTO site_codes(app,email,salt,hash,tries,expires) VALUES(?1,?2,'s',?3,0,?4)
                 ON CONFLICT(app,email) DO UPDATE SET salt='s',hash=excluded.hash,tries=0,expires=excluded.expires",
                rusqlite::params![app, email, hash, now + 600_000],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    }

    async fn sign_in(f: &Fixture, host: &str, app: &str, email: &str) -> String {
        known_code(f, app, email).await;
        let (code, body, cookie) = call(
            f,
            host,
            "POST",
            "/api/site/signin/check",
            "",
            Some(json!({"email": email, "code": "123456"})),
        )
        .await;
        assert_eq!(code, 200, "{body}");
        cookie
    }

    /// A workspace owner, the Buildathon portal launched from the starter, its
    /// sample data loaded, the email row rule set and a host with open sign-in.
    async fn portal() -> (Fixture, String, String, String) {
        let path = PathBuf::from("target").join(format!("buildathon-{}", token()));
        std::fs::create_dir_all(path.join("dist")).unwrap();
        std::fs::write(path.join("dist/index.html"), "<html><head></head><body></body></html>").unwrap();
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let f = Fixture { app: router(db.clone(), path.join("dist")), db, path };
        let studio = "studio.local.test";
        let (code, out, cookie) = call(
            &f,
            studio,
            "POST",
            "/api/signup",
            "",
            Some(json!({"name": "owner", "email": "owner@example.test", "password": "test-password"})),
        )
        .await;
        assert_eq!(code, 200, "{out}");
        let owner = cookie;
        let opened = ok(&f, studio, "/api/templates/starter", &owner, json!({"id": "buildathon"})).await;
        let project = opened["project"]["id"].as_str().or(opened["project"].as_str()).unwrap().to_owned();
        let (code, v1, _) = call(&f, studio, "GET", &format!("/api/projects/{project}/versions/1"), &owner, None).await;
        assert_eq!(code, 200, "{v1}");
        let file = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap().to_owned();
        let launched = ok(
            &f,
            studio,
            "/api/apps",
            &owner,
            json!({"title": "Buildathon portal", "html": file, "file": file, "selection": [], "deadline": now() + 30 * 86_400_000, "project": project}),
        )
        .await;
        let app = launched["id"].as_str().unwrap().to_owned();
        ok(&f, studio, &format!("/api/apps/{app}/fn/load_sample"), &owner, json!({"input": {}})).await;
        ok(
            &f,
            studio,
            &format!("/api/apps/{app}/rows"),
            &owner,
            json!({"rule": {"kind": "match", "field": "email", "by": "email"}}),
        )
        .await;
        let host = "buildathon.example.test";
        let (code, view, _) = call(
            &f,
            studio,
            "POST",
            &format!("/api/apps/{app}/domain"),
            &owner,
            Some(json!({"method": "attach", "hostname": host, "signIn": {"mode": "open"}})),
        )
        .await;
        assert_eq!(code, 200, "{view}");
        dns(host, &[view["site"]["records"][0]["value"].as_str().unwrap()]);
        let (code, view, _) = call(
            &f,
            studio,
            "POST",
            &format!("/api/apps/{app}/domain"),
            &owner,
            Some(json!({"method": "status", "hostname": host})),
        )
        .await;
        assert_eq!((code, view["site"]["status"].as_str()), (200, Some("live")), "{view}");
        (f, owner, app, host.to_owned())
    }

    fn rows_of(out: &Value) -> Vec<Value> {
        out["rows"].as_array().cloned().unwrap_or_default()
    }

    #[test]
    fn buildathon_file_fits_app_limits() {
        let file = buildathon(None, None);
        let parts = appfile::parse(&file).unwrap();
        crate::tables::parse_tables(Some(&parts.tables)).unwrap();
        let functions = crate::tables::parse_functions(Some(&parts.functions)).unwrap();
        let map = functions.as_object().unwrap();
        assert_eq!(map.len(), 8);
        for (name, spec) in map {
            let code = spec["code"].as_str().unwrap();
            assert!(code.len() <= crate::tables::MAX_CODE_BYTES, "{name} is {} bytes", code.len());
            assert!(spec["label"].is_string(), "{name} has a label");
            assert!(spec["who"].is_array(), "{name} names who may call it");
            assert!(spec["writes"].is_array(), "{name} declares its writes");
        }
        // Bound tables keep their declared columns and add the object name.
        let bound = buildathon(Some("participants"), Some("submissions"));
        let parts = appfile::parse(&bound).unwrap();
        assert_eq!(parts.tables["participants"]["object"], "participants");
        assert_eq!(parts.tables["submissions"]["object"], "submissions");
        assert!(parts.tables["proof"].get("object").is_none());
    }

    #[tokio::test]
    async fn buildathon_rows_scope_submissions_and_hide_proof_from_builders() {
        let (f, owner, app, host) = portal().await;
        let studio = "studio.local.test";
        // Organizers see every proof upload with both images.
        let (code, all, _) = call(&f, studio, "GET", &format!("/api/apps/{app}/tables/proof"), &owner, None).await;
        assert_eq!(code, 200, "{all}");
        let proofs = rows_of(&all);
        assert_eq!(proofs.len(), 3, "{all}");
        assert!(proofs.iter().all(|p| p["shot1"].as_str().is_some_and(|s| s.starts_with("data:image/"))));

        let maya = sign_in(&f, &host, &app, "maya@lumen.example").await;
        let leo = sign_in(&f, &host, &app, "leo@brandt.example").await;

        // Proof uploads are organizers only: a signed-in builder reads none.
        let (code, out, _) = call(&f, &host, "GET", "/api/site/tables/proof", &maya, None).await;
        assert_eq!((code, rows_of(&out).len()), (200, 0), "{out}");
        let (code, out, _) = call(&f, &host, "GET", "/api/site/tables/proof", &leo, None).await;
        assert_eq!((code, rows_of(&out).len()), (200, 0), "{out}");

        // Each builder reads only their own submission, never another builder's.
        let (_, mine, _) = call(&f, &host, "GET", "/api/site/tables/submissions", &maya, None).await;
        let mine = rows_of(&mine);
        assert_eq!(mine.len(), 1, "{mine:?}");
        assert_eq!(mine[0]["email"], "maya@lumen.example");
        let (_, theirs, _) = call(&f, &host, "GET", "/api/site/tables/submissions", &leo, None).await;
        let theirs = rows_of(&theirs);
        assert_eq!(theirs.len(), 1, "{theirs:?}");
        assert_eq!(theirs[0]["email"], "leo@brandt.example");
        let (_, parts, _) = call(&f, &host, "GET", "/api/site/tables/participants", &leo, None).await;
        assert!(rows_of(&parts).iter().all(|p| p["email"] == "leo@brandt.example"), "{parts}");
    }

    #[tokio::test]
    async fn buildathon_judge_scores_but_cannot_change_submissions() {
        let (f, owner, app, host) = portal().await;
        let studio = "studio.local.test";
        ok(&f, studio, &format!("/api/apps/{app}/fn/publish_results"), &owner, json!({"input": {"action": "sync", "at": "2026-12-20T12:00"}})).await;
        let (_, subs, _) = call(&f, studio, "GET", &format!("/api/apps/{app}/tables/submissions"), &owner, None).await;
        let subs = rows_of(&subs);
        let target = subs.iter().find(|s| s["email"] == "maya@lumen.example").unwrap().clone();
        let target_id = target["id"].as_str().unwrap().to_owned();

        let judge = sign_in(&f, &host, &app, "priya@judges.example").await;
        // The judge sees their own sheet, not the raw submissions table.
        let (_, cards, _) = call(&f, &host, "GET", "/api/site/tables/cards", &judge, None).await;
        assert_eq!(rows_of(&cards).len(), 3, "{cards}");
        let (_, raw, _) = call(&f, &host, "GET", "/api/site/tables/submissions", &judge, None).await;
        assert_eq!(rows_of(&raw).len(), 0, "{raw}");

        // A judge scores a criterion with a note.
        let (code, scored, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/score_submission",
            &judge,
            Some(json!({"input": {"submission": target_id, "criterion": "business", "score": 10, "note": "Clear buyer and pain.", "at": "2026-12-20T12:00"}})),
        )
        .await;
        assert_eq!(code, 200, "{scored}");

        // A judge cannot save over or submit another builder's project.
        let (code, refused, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/save_submission",
            &judge,
            Some(json!({"input": {"title": "Taken over", "overview": "Changed", "at": "2026-12-20T12:01"}})),
        )
        .await;
        assert!(code >= 400, "{refused}");
        assert!(refused.to_string().contains("Judges cannot change submissions"), "{refused}");
        let (code, refused, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/submit_project",
            &judge,
            Some(json!({"input": {"at": "2026-12-20T12:02"}})),
        )
        .await;
        assert!(code >= 400, "{refused}");
        let (_, after, _) = call(&f, studio, "GET", &format!("/api/apps/{app}/tables/submissions"), &owner, None).await;
        let after = rows_of(&after);
        let row = after.iter().find(|s| s["id"] == json!(target_id)).unwrap();
        assert_eq!(row["title"], target["title"]);
        assert_eq!(row["overview"], target["overview"]);
        assert_eq!(row["submitted"], true);
        assert_eq!(after.len(), subs.len());

        // A builder cannot score.
        let maya = sign_in(&f, &host, &app, "maya@lumen.example").await;
        let (code, refused, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/score_submission",
            &maya,
            Some(json!({"input": {"submission": target_id, "criterion": "business", "score": 10, "note": "Self score", "at": "2026-12-20T12:03"}})),
        )
        .await;
        assert!(code >= 400, "{refused}");
    }

    #[tokio::test]
    async fn buildathon_submission_is_refused_after_the_deadline() {
        let (f, owner, app, host) = portal().await;
        let studio = "studio.local.test";
        let sofia = sign_in(&f, &host, &app, "sofia@shelfwise.example").await;
        let fields = json!({
            "title": "Shelfwise counts",
            "overview": "Recounts only the differences after a stock take.",
            "repo": "https://code.example/shelfwise/counts",
            "video": "https://video.example/shelfwise/counts",
            "builders": "Sofia Mendes",
            "track": "Business apps",
            "agent": "Claude Code",
            "model": "Nexus Auto",
            "socials": "https://social.example/sofia",
            "intro_video": "",
            "proof_id": "NX-77777",
            "shot1": "data:image/png;base64,AAAA",
            "shot2": "data:image/png;base64,BBBB",
            "shot1_name": "usage.png",
            "shot2_name": "days.png"
        });
        let mut ready = fields.clone();
        ready["ready"] = json!(true);
        ready["at"] = json!("2026-12-21T10:00");
        let (code, saved, _) = call(&f, &host, "POST", "/api/site/fn/save_submission", &sofia, Some(json!({"input": ready}))).await;
        assert_eq!(code, 200, "{saved}");

        // After the event end the submit is refused and the project stays a draft.
        let (code, late, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/submit_project",
            &sofia,
            Some(json!({"input": {"at": "2027-01-11T00:00"}})),
        )
        .await;
        assert!(code >= 400, "{late}");
        assert!(late.to_string().contains("ended"), "{late}");
        let mut late_edit = fields.clone();
        late_edit["at"] = json!("2027-01-11T00:00");
        let (code, refused, _) = call(&f, &host, "POST", "/api/site/fn/save_submission", &sofia, Some(json!({"input": late_edit}))).await;
        assert!(code >= 400, "{refused}");
        let (_, mine, _) = call(&f, &host, "GET", "/api/site/tables/submissions", &sofia, None).await;
        assert_eq!(rows_of(&mine)[0]["submitted"], false, "{mine}");

        // Before the deadline the same project submits.
        let (code, done, _) = call(
            &f,
            &host,
            "POST",
            "/api/site/fn/submit_project",
            &sofia,
            Some(json!({"input": {"at": "2026-12-21T10:05"}})),
        )
        .await;
        assert_eq!(code, 200, "{done}");
        let (_, mine, _) = call(&f, &host, "GET", "/api/site/tables/submissions", &sofia, None).await;
        assert_eq!(rows_of(&mine)[0]["submitted"], true, "{mine}");
        // The organizer sees the proof the builder uploaded, with both images.
        let (_, proofs, _) = call(&f, studio, "GET", &format!("/api/apps/{app}/tables/proof"), &owner, None).await;
        assert!(rows_of(&proofs).iter().any(|p| p["uploader"] == "sofia@shelfwise.example" && p["id_number"] == "NX-77777"), "{proofs}");
    }

    #[tokio::test]
    async fn buildathon_binds_participants_and_submissions_map_objects() {
        let path = PathBuf::from("target").join(format!("buildathon-bind-{}", token()));
        let db = Database::open(path.join("state.sqlite3")).unwrap();
        let f = Fixture { app: router(db.clone(), path.join("dist")), db, path };
        let studio = "studio.local.test";
        let (code, _, owner) = call(
            &f,
            studio,
            "POST",
            "/api/signup",
            "",
            Some(json!({"name": "owner", "email": "bind@example.test", "password": "test-password"})),
        )
        .await;
        assert_eq!(code, 200);
        ok(&f, studio, "/api/map/store", &owner, json!({"on": true})).await;
        f.db.transact(|conn, now| {
            let user: i64 = conn.query_row("SELECT id FROM owners WHERE email='bind@example.test'", [], |r| r.get(0))?;
            for object in ["participants", "submissions", "unrelated"] {
                crate::store::seed_object(conn, user, object, &serde_json::Map::new(), &[], now)?;
            }
            Ok(())
        })
        .await
        .unwrap();
        let opened = ok(&f, studio, "/api/templates/starter", &owner, json!({"id": "buildathon"})).await;
        let project = opened["project"]["id"].as_str().or(opened["project"].as_str()).unwrap().to_owned();
        let (_, v1, _) = call(&f, studio, "GET", &format!("/api/projects/{project}/versions/1"), &owner, None).await;
        let file = v1["version"]["file"].as_str().or(v1["file"].as_str()).unwrap();
        let parts = appfile::parse(file).unwrap();
        assert_eq!(parts.tables["participants"]["object"], "participants");
        assert_eq!(parts.tables["submissions"]["object"], "submissions");
        assert!(parts.tables["demos"].get("object").is_none());
    }
}
