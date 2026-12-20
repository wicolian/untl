#!/usr/bin/env node
// Measure the project builder (/api/builds) on connected-map or standalone prompts.
// For eval-prompts-fit.json set UNTL_WORKSPACE_SCOPE=demo:local on the server.
// For eval-prompts-heldout.json the named datasets come from eval-generator.
// For each prompt: bind the sample SaaS map objects, build with Nexus Auto on a
// local server, launch the app, and score six checks from the saved source and
// a real browser at phone width.
//
// Usage:
//   node scripts/eval-builder.mjs --base http://127.0.0.1:4451 \
//     --out docs/eval/builder-before [--prompts docs/eval/builder-prompts.json]
//     [--only b01,b02] [--shots DIR] [--desktop] [--dump DIR] [--session untl-eval-builder] [--force]
//
// The server must run with UNTL_FIREWORKS_KEY and UNTL_PLAN_LIMIT=1000. Never
// pass the key here or write it to a file. Uses agent-browser (named session,
// closed at the end) for the phone-width check.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { api, agent, agentJson, browserErrors, DATASETS, signup } from "./eval-generator.mjs";

const arg = (name, fallback = "") => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const flag = (name) => process.argv.includes("--" + name);
const base = arg("base", "http://127.0.0.1:4451");
const out = arg("out");
const promptsFile = arg("prompts", "docs/eval/builder-prompts.json");
const only = arg("only").split(",").filter(Boolean);
const shots = arg("shots");
const dump = arg("dump");
const session = arg("session", `untl-eval-builder-${process.pid}`);
if (!out) throw Error("Give --out FILE (without extension)");
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw Error("Use a local server.");
mkdirSync(join(out, ".."), { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS = "0";

const fixture = JSON.parse(readFileSync(promptsFile, "utf8"));
// Generator held-outs name a single dataset instead of supplying a map.
const allPrompts = fixture.prompts;
fixture.map ??= {};
fixture.links ??= [];
for (const p of allPrompts) {
  p.objects ??= p.dataset ? [p.dataset] : [];
  if (p.dataset) fixture.map[p.dataset] ??= DATASETS[p.dataset];
}
const prompts = allPrompts.filter((p) => !only.length || only.includes(p.id));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const MEDIAN = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

export const CHECKS = {
  mapBound: "The built source reads every bound map object with dataset(\"Name\"), uses at least one of its fields, and does not hard-code sample row values.",
  noDeadButtons: "The existing source check finds no button without a working handler (honest.rs dead_buttons, ported here).",
  actionsAndTables: "src/untl.json declares at least one app table with columns and at least one action with a non-empty label.",
  emptyAndError: "The source renders an empty state (Empty from ui/empty) and an error state (ErrorState or role=alert).",
  phoneRenders: "At 390x844 the launched app renders text, has no uncaught error and no horizontal overflow in the app frame.",
  fastBuild: "The project builder finished in under 60 s without falling back to the one-page builder.",
};

// ---------- CDP: inspect the sandboxed app frame (same approach as eval-generator.mjs)
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const p = this.pending.get(msg.id);
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    };
    ws.onclose = () => this.failAll("CDP connection closed");
    ws.onerror = () => this.failAll("CDP connection error");
  }
  failAll(reason) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }
  static open(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => reject(new Error("CDP connection timed out")), 10000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new Cdp(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("CDP connection failed"));
      };
    });
  }
  send(method, params = {}, sessionId, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
  async attach(targetId) {
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    return sessionId;
  }
  async targets() {
    return (await this.send("Target.getTargets")).targetInfos;
  }
  async appFrame(token, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ts = await this.targets();
      const page = ts.find((t) => t.type === "page" && t.url.includes(`/a/${token}`));
      if (page) {
        const frame = ts.find((t) => t.type === "iframe" && t.parentId === page.targetId && t.url === "about:srcdoc");
        if (frame) return this.attach(frame.targetId);
      }
      await sleep(120);
    }
    throw new Error("app frame did not appear");
  }
  async eval(sessionId, expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "evaluation failed");
    }
    return r.result.value;
  }
}

const INSPECT = `(() => {
  const de = document.documentElement, body = document.body;
  return {
    ready: document.readyState,
    iw: window.innerWidth,
    sw: Math.max(de ? de.scrollWidth : 0, body ? body.scrollWidth : 0),
    text: body ? body.innerText : "",
    controls: document.querySelectorAll("button, a, input, select, textarea").length,
  };
})()`;

// ---------- source checks
const BOUND_FIELDS = (fixture, names) => {
  const set = new Set();
  for (const name of names) for (const f of fixture.map[name].fields) set.add(f);
  return [...set];
};

export function checkMapBound(files, prompt, map = fixture.map) {
  const code = Object.entries(files)
    .filter(([p]) => /\.(ts|tsx)$/.test(p))
    .map(([, t]) => t)
    .join("\n");
  const problems = [];
  for (const name of prompt.objects) {
    const re = new RegExp(`dataset(?:\\s*<[^>]*>)?\\(\\s*["']${name}["']\\s*\\)`);
    if (!re.test(code)) problems.push(`dataset("${name}") is not called`);
    const fields = map[name].fields;
    if (!fields.some((f) => new RegExp(`\\b${f}\\b`).test(code))) {
      problems.push(`no field of ${name} is used`);
    }
  }
  // Sample row values must not be copied into the app as static data.
  const asked = prompt.prompt.toLowerCase();
  const invented = [];
  for (const name of prompt.objects) {
    for (const row of map[name].rows) {
      for (const v of Object.values(row)) {
        if (typeof v !== "string" || v.length < 10) continue;
        // Status codes and dates (lowercase, no space) are fine as UI constants.
        if (!/[A-Z]/.test(v) && !/\s/.test(v)) continue;
        if (asked.includes(v.toLowerCase())) continue;
        if (code.includes(v) && !invented.includes(v)) invented.push(v);
      }
    }
  }
  if (invented.length) problems.push(`sample row values appear hard-coded: ${invented.slice(0, 3).join(", ")}`);
  return { ok: problems.length === 0, detail: problems.join("; ") || `${prompt.objects.length} bound objects read` };
}

const PRESSED = ["button", "Button", "DropdownMenuItem", "SidebarMenuButton"];
const EMPTY_HANDLER = ["=>{}}", "=>undefined}", "=>null}", "=>void0}", "=>console.log(", "=>alert("];

function tagAttributes(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(0, i);
  }
  return null;
}

export function checkDeadButtons(files) {
  const problems = [];
  for (const [path, text] of Object.entries(files)) {
    if (!/\.(ts|tsx|js|jsx)$/.test(path)) continue;
    for (const name of PRESSED) {
      const open = `<${name}`;
      let from = 0;
      for (;;) {
        const at = text.indexOf(open, from);
        if (at < 0) break;
        from = at + open.length;
        const next = text[at + open.length];
        if (next && !/[\s>/]/.test(next)) continue;
        const attrs = tagAttributes(text.slice(at + open.length));
        if (attrs === null) continue;
        const squeezed = attrs.replace(/\s+/g, "");
        const wired = ["onClick=", "onSelect=", "onPointerDown=", "asChild", "{...", 'type="submit"'].some((w) =>
          squeezed.includes(w),
        );
        const before = text.slice(0, at).trimEnd();
        const opener = before.endsWith("asChild>");
        const form =
          (before.match(/<form/g) || []).length > (before.match(/<\/form/g) || []).length &&
          !squeezed.includes('type="button"');
        const line = text.slice(0, at).split("\n").length;
        if (EMPTY_HANDLER.some((e) => squeezed.includes(e))) {
          problems.push(`${path}:${line} ${name} handler does nothing`);
        } else if (squeezed.includes("onClick={()=>toast")) {
          problems.push(`${path}:${line} ${name} only shows a toast`);
        } else if (!wired && !opener && !form) {
          problems.push(`${path}:${line} ${name} has no handler and is not a submit button`);
        }
      }
    }
  }
  return { ok: problems.length === 0, detail: problems.slice(0, 4).join("; ") || "no dead buttons" };
}

export function checkActionsAndTables(files) {
  const raw = files["src/untl.json"];
  if (!raw) return { ok: false, detail: "src/untl.json is missing" };
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    return { ok: false, detail: "src/untl.json is not valid JSON" };
  }
  const tables = settings.tables && typeof settings.tables === "object" ? Object.entries(settings.tables) : [];
  const goodTables = tables.filter(([, t]) => t && typeof t === "object" && t.columns && Object.keys(t.columns).length > 0);
  const actions = Array.isArray(settings.actions) ? settings.actions : [];
  const goodActions = actions.filter(
    (a) => a && typeof a.name === "string" && a.name.trim() && typeof a.label === "string" && a.label.trim(),
  );
  const problems = [];
  if (!goodTables.length) problems.push("no table with columns declared");
  if (!goodActions.length) problems.push("no action with a label declared");
  return {
    ok: problems.length === 0,
    detail: problems.join("; ") || `${goodTables.length} table(s), ${goodActions.length} action(s)`,
  };
}

export function checkEmptyAndError(files) {
  const code = Object.entries(files)
    .filter(([p]) => /\.(ts|tsx)$/.test(p))
    .map(([, t]) => t)
    .join("\n");
  const emptyOk = /from\s+["']@\/components\/ui\/empty["']/.test(code) || /<Empty[\s>]/.test(code);
  const errorOk = /\bErrorState\b/.test(code) || /role="alert"/.test(code) || /\berror\s*(?:&&|\?)/.test(code);
  const problems = [];
  if (!emptyOk) problems.push("no Empty state");
  if (!errorOk) problems.push("no error state");
  return { ok: problems.length === 0, detail: problems.join("; ") || "empty and error states present" };
}

async function checkPhone(appToken, url, id) {
  agent(session, ["set", "viewport", "390", "844"]);
  agent(session, ["errors", "--clear"]);
  const opened = agent(session, ["open", url]);
  if (!opened.ok) return { ok: false, detail: "could not open app" };
  await sleep(2500);
  if (shots) agent(session, ["screenshot", join(shots, `${id}-phone.png`)]);
  const errors = browserErrors(session);
  let cdp;
  try {
    const cdpUrl = agentJson(session, ["get", "cdp-url"]).data?.cdpUrl;
    if (!cdpUrl) return { ok: false, detail: "no CDP address" };
    cdp = await Cdp.open(cdpUrl);
    const frame = await cdp.appFrame(appToken);
    let info = await cdp.eval(frame, INSPECT);
    if (!info || info.ready !== "complete" || !String(info.text || "").trim()) {
      await sleep(1500);
      info = await cdp.eval(frame, INSPECT);
    }
    const problems = [];
    if (!info || info.ready !== "complete") problems.push("page not ready");
    if (!info || !String(info.text || "").trim()) problems.push("blank page");
    if (info && info.sw > info.iw + 1) problems.push(`overflow ${info.sw} > ${info.iw}`);
    if (errors.length) problems.push(`js error: ${String(errors[0]).slice(0, 120)}`);
    return {
      ok: problems.length === 0,
      detail: problems.join("; ") || `renders at ${info.iw}px, ${String(info.text).trim().length} chars`,
    };
  } catch (e) {
    return { ok: false, detail: e.message.slice(0, 160) };
  } finally {
    cdp?.close();
    if (shots && flag("desktop")) {
      agent(session, ["set", "viewport", "1440", "900"]);
      await sleep(800);
      agent(session, ["screenshot", join(shots, `${id}-desktop.png`)]);
    }
  }
}

// ---------- build one prompt
async function buildPrompt(cookie, prompt, ids, map) {
  const selection = prompt.objects.map((name) => ({ id: ids[name], fields: map[name].fields }));
  const started = Date.now();
  // --intent runs the intent step the way Studio does before a new app (the
  // person skips any question), so its time counts in the wall time.
  let intent = null;
  let intentMs = 0;
  let intentModel = "";
  if (flag("intent")) {
    const t = Date.now();
    try {
      const { data } = await api(base, "/api/builder/intent", {
        method: "POST",
        cookie,
        timeout: 30000,
        body: { prompt: prompt.prompt, selection },
      });
      intent = data.intent || null;
      intentModel = data.model || "";
    } catch (e) {
      intentModel = `error: ${e.message}`.slice(0, 80);
    }
    intentMs = Date.now() - t;
  }
  const { data: startedBuild } = await api(base, "/api/builds", {
    method: "POST",
    cookie,
    timeout: 180000,
    body: { prompt: prompt.prompt, selection, ...(intent ? { intent } : {}) },
  });
  let now;
  for (;;) {
    await sleep(600);
    const { data } = await api(base, `/api/builds/${startedBuild.id}`, { cookie });
    if (data.state !== "running") {
      now = data;
      break;
    }
    if (Date.now() - started > 170000) throw Error("build timed out");
  }
  const wallMs = Date.now() - started;
  if (now.state !== "done") throw Error(now.error || `build ${now.state}`);
  const r = now.result;
  const saved = (await api(base, `/api/projects/${r.project}/versions/${r.version.n}`, { cookie })).data;
  return { wallMs, intentMs, intentModel, intent, result: r, steps: now.steps || [], file: saved.file, files: saved.source?.files || null };
}

// The AI-UI tells the builder's self-review knows (src/builder/skills/mod.rs),
// counted in the final source with the same overlay and kit exceptions, so the
// on and off runs are scored by one rule. Locked kit files are skipped.
const TELLS = [
  "bg-gradient-to-", "bg-clip-text", "border-l-4", "shadow-xl", "shadow-2xl", "backdrop-blur",
  "rounded-3xl", "hover:scale-", "animate-bounce", "bg-white", "bg-black", "text-gray-",
  "text-5xl", "text-6xl", "text-7xl", "text-8xl",
];
const OVERLAYS = ["Dialog", "Sheet", "Popover", "DropdownMenu", "Tooltip", "Overlay", "Drawer", "fixed inset-0"];
export function countSlop(files) {
  const found = [];
  for (const [path, text] of Object.entries(files || {})) {
    if (!/\.(ts|tsx)$/.test(path)) continue;
    if (path === "src/lib/untl.ts" || path.startsWith("src/components/ui/") || path.startsWith("src/kit/")) continue;
    const lines = text.split("\n");
    for (const tell of TELLS) {
      const hit = lines.some((row) => {
        let at = row.indexOf(tell);
        while (at >= 0) {
          const ok =
            (["shadow-xl", "shadow-2xl", "backdrop-blur"].includes(tell) && OVERLAYS.some((o) => row.includes(o))) ||
            (tell === "bg-black" && row[at + tell.length] === "/");
          if (!ok) return true;
          at = row.indexOf(tell, at + 1);
        }
        return false;
      });
      if (hit) found.push(`${path}: ${tell}`);
    }
    if (path.endsWith(".tsx") && /<(table|button)[\s>/]/.test(text)) found.push(`${path}: raw table/button`);
  }
  return found;
}

function renderMarkdown(doc) {
  const lines = [];
  lines.push(`# Builder evaluation: ${doc.name}`, "");
  lines.push(
    `Method: ${doc.prompts.length} prompts through a local Untl server with Nexus Auto, project builder (/api/builds), a fresh workspace account per prompt, bindings as listed in the fixture. Each app was launched and opened at 390x844 with agent-browser.`,
    "",
  );
  lines.push("Checks (fixed before the first run):", "");
  for (const [k, v] of Object.entries(doc.checks)) lines.push(`- \`${k}\`: ${v}`);
  lines.push("");
  const passed = doc.results.filter((r) => r.pass).length;
  const count = (key) => doc.results.filter((r) => r.checks[key]?.ok).length;
  lines.push(
    `Summary: ${passed} of ${doc.results.length} prompts passed every check. Map ${count("mapBound")}, buttons ${count("noDeadButtons")}, actions+tables ${count("actionsAndTables")}, empty/error ${count("emptyAndError")}, phone ${count("phoneRenders")}, under 60 s ${count("fastBuild")}. Median build ${MEDIAN(doc.results.map((r) => r.wallMs)) ?? 0} ms.`,
    "",
  );
  lines.push(
    "| ID | Group | Prompt | Template | Map | Buttons | Actions+tables | Empty/error | Phone | Time (s) | Pass | Note |",
    "",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of doc.results) {
    const cell = (key) => (r.checks[key]?.ok ? "ok" : `FAIL: ${r.checks[key]?.detail || "not run"}`);
    const short = r.prompt.length > 46 ? r.prompt.slice(0, 43) + "..." : r.prompt;
    lines.push(
      `| ${r.id} | ${r.group} | ${short.replace(/\|/g, "\\|")} | ${r.template || "-"} | ${cell("mapBound")} | ${cell("noDeadButtons")} | ${cell("actionsAndTables")} | ${cell("emptyAndError")} | ${cell("phoneRenders")} | ${(r.wallMs / 1000).toFixed(1)} | ${r.pass ? "PASS" : "FAIL"} | ${(r.note || "").replace(/\|/g, "\\|").slice(0, 180)} |`,
    );
  }
  lines.push("");
  const tokens = doc.results.reduce((a, r) => a + (r.tokens || 0), 0);
  const cost = doc.results.reduce((a, r) => a + (r.costUsd || 0), 0);
  lines.push(`Tokens: ${tokens}. Cost: $${cost.toFixed(6)}. Builds (model loop builds): ${doc.results.reduce((a, r) => a + (r.builds || 0), 0)}.`);
  lines.push("");
  return lines.join("\n");
}

// A fresh workspace per prompt: the map datasets and links are created again
// under a new account so projects never share the 3 MB workspace file limit.
async function setupWorkspace(prompt) {
  const cookie = await signup(base, prompt.demoStory);
  if (prompt.demoStory) {
    await api(base, "/api/demo/story", { method: "POST", cookie, body: {} });
    const { data } = await api(base, "/api/context", { cookie });
    const linked = new Set(data.edges.flatMap((edge) => [edge.fromId, edge.toId]));
    const sets = data.datasets.filter((set) => linked.has(set.id));
    if (!sets.length) throw Error("No linked demo datasets");
    prompt.objects = sets.map((set) => set.name);
    const map = Object.fromEntries(sets.map((set) => [set.name, set]));
    return { cookie, map, ids: Object.fromEntries(sets.map((set) => [set.name, set.id])) };
  }
  const ids = {};
  for (const [name, ds] of Object.entries(fixture.map)) {
    const { data } = await api(base, "/api/datasets", {
      method: "POST",
      cookie,
      body: { name, provider: "csv", description: ds.description, fields: ds.fields, rows: ds.rows, key: ds.key },
    });
    ids[name] = data.id;
  }
  for (const link of fixture.links) {
    await api(base, "/api/edges", {
      method: "POST",
      cookie,
      body: {
        fromId: ids[link.from],
        fromField: link.fromField,
        toId: ids[link.to],
        toField: link.toField,
        label: link.label,
      },
    });
  }
  return { cookie, ids, map: fixture.map };
}

async function main() {
  let doc = null;
  if (existsSync(out + ".json")) {
    try {
      doc = JSON.parse(readFileSync(out + ".json", "utf8"));
    } catch {
      doc = null;
    }
  }
  if (!doc) {
    doc = {
      script: "scripts/eval-builder.mjs",
      name: out.split("/").pop(),
      checks: CHECKS,
      method: { base, promptsFile, viewport: "390x844", session },
      startedAt: nowIso(),
      updatedAt: nowIso(),
      prompts: allPrompts.map((p) => ({ id: p.id, group: p.group, prompt: p.prompt, objects: p.objects })),
      results: [],
    };
  }
  const done = new Map(doc.results.map((r) => [r.id, r]));

  for (const prompt of prompts) {
    if (done.get(prompt.id)?.completed && !flag("force")) {
      console.log(prompt.id, "already done");
      continue;
    }
    const row = {
      id: prompt.id,
      group: prompt.group,
      prompt: prompt.prompt,
      objects: prompt.objects,
      completed: false,
      at: nowIso(),
      template: "",
      title: "",
      wallMs: 0,
      onePage: false,
      builds: 0,
      calls: 0,
      tokens: 0,
      costUsd: 0,
      checks: {},
      pass: false,
      error: null,
      note: "",
      source: null,
    };
    try {
      const { cookie, ids, map } = await setupWorkspace(prompt);
      row.objects = prompt.objects;
      const made = await buildPrompt(cookie, prompt, ids, map);
      const r = made.result;
      row.template =
        made.steps.find((s) => s.kind === "starter")?.text || "";
      row.models = [...new Set((r.calls || []).map((c) => c.model))];
      row.focus = made.steps.find((s) => s.kind === "intent")?.text || "";
      row.vision = made.steps.filter((s) => s.kind === "vision").map((s) => s.text);
      row.title = r.title || "";
      row.wallMs = made.wallMs;
      row.onePage = !!r.onePage;
      row.builds = r.builds ?? 0;
      row.calls = r.calls?.length ?? 0;
      row.tokens = r.receipt?.tokens ?? 0;
      row.intentMs = made.intentMs;
      row.intentModel = made.intentModel;
      row.intent = made.intent;
      // Repair rounds: each time finish held the agent back (honest checks or
      // the self-review), plus each failed build.
      row.finishHolds = made.steps.filter((s) => s.kind === "finish" && s.state === "fail").length;
      row.failedBuilds = made.steps.filter((s) => s.kind === "build" && s.state === "fail").length;
      row.reviewLeft = made.steps.some((s) => s.kind === "review" && s.state === "fail");
      row.skills = made.steps.find((s) => s.kind === "skills")?.text || "";
      row.slop = countSlop(made.files);
      row.reasonSteps = made.steps.filter((s) => s.kind === "reason").length;
      row.costUsd = r.receipt?.costUsd ?? 0;
      const files = made.files || {};
      row.source = Object.keys(files);
      if (dump && Object.keys(files).length) {
        mkdirSync(join(dump, prompt.id), { recursive: true });
        for (const [path, text] of Object.entries(files)) {
          const target = join(dump, prompt.id, path.replace(/^src\//, ""));
          mkdirSync(join(target, ".."), { recursive: true });
          writeFileSync(target, text);
        }
      }
      if (row.onePage || !Object.keys(files).length) {
        const miss = { ok: false, detail: "one-page fallback, no project files" };
        for (const key of ["mapBound", "noDeadButtons", "actionsAndTables", "emptyAndError"]) row.checks[key] = miss;
        row.checks.fastBuild = { ok: false, detail: "one-page fallback" };
        row.checks.phoneRenders = { ok: false, detail: "not launched" };
        row.note = `one-page fallback: ${(r.summary || "").slice(0, 120)}`;
      } else {
        row.checks.mapBound = checkMapBound(files, prompt, map);
        row.checks.noDeadButtons = checkDeadButtons(files);
        row.checks.actionsAndTables = checkActionsAndTables(files);
        row.checks.emptyAndError = checkEmptyAndError(files);
        row.checks.fastBuild = {
          ok: made.wallMs < 60000,
          detail: `${(made.wallMs / 1000).toFixed(1)} s`,
        };
        // Launch on the local server and check the app at phone width.
        try {
          const launch = await api(base, "/api/apps", {
            method: "POST",
            cookie,
            body: {
              title: row.title || "Untl app",
              html: "",
              file: made.file,
              selection: prompt.objects.map((name) => ({ id: ids[name], fields: map[name].fields })),
              deadline: Date.now() + 86400e3,
            },
          });
          const url = `${base}/a/${launch.data.token}`;
          row.checks.phoneRenders = await checkPhone(launch.data.token, url, prompt.id);
        } catch (e) {
          row.checks.phoneRenders = { ok: false, detail: `launch failed: ${e.message}`.slice(0, 160) };
        }
        const failed = Object.entries(row.checks).filter(([, c]) => !c.ok).map(([k]) => k);
        row.note = failed.length ? failed.join(", ") : `${row.calls} calls, ${row.builds} builds`;
      }
      row.pass = Object.values(row.checks).length === Object.keys(CHECKS).length && Object.values(row.checks).every((c) => c.ok);
    } catch (e) {
      row.error = e.message;
      row.note = e.message.slice(0, 160);
      for (const key of Object.keys(CHECKS)) row.checks[key] ??= { ok: false, detail: "build failed" };
    }
    row.completed = true;
    done.set(row.id, row);
    doc.results = allPrompts.map((p) => done.get(p.id)).filter(Boolean);
    doc.updatedAt = nowIso();
    writeFileSync(out + ".json", JSON.stringify(doc, null, 2));
    writeFileSync(out + ".md", renderMarkdown(doc));
    console.log(
      prompt.id,
      row.pass ? "PASS" : "FAIL",
      `${(row.wallMs / 1000).toFixed(1)}s`,
      row.template || "-",
      Object.entries(row.checks).filter(([, c]) => !c.ok).map(([k, c]) => `${k}: ${c.detail}`).join(" | "),
    );
  }
  agent(session, ["close"]);
  writeFileSync(out + ".md", renderMarkdown(doc));
  console.log("done:", doc.results.filter((r) => r.pass).length, "of", doc.results.length, "passed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.stack || e.message);
    try {
      agent(session, ["close"]);
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  });
}
