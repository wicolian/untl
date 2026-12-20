#!/usr/bin/env node
// Measure the app generator end to end against a LOCAL Untl server with Nexus Auto.
//
// For each prompt: generate the app through POST /api/generate (provider nexus),
// launch it with POST /api/apps, then open the participant link at 390 px wide
// with agent-browser and run the checks below. One JSON file and one Markdown
// table are written; the JSON is saved after every prompt, so a stopped run
// resumes where it left off (use --force to start over).
//
// Usage:
//   node scripts/eval-generator.mjs --base http://127.0.0.1:4412 \
//     --out docs/eval/generator-before [--prompts file.json] [--only p01,p02]
//     [--concurrency 4] [--session untl-nx-quality] [--shots dir] [--force]
//   Hosted mode (same instructions as the hosted site):
//   node scripts/eval-generator.mjs --mode hosted \
//     --hosted-base http://127.0.0.1:4414 --base http://127.0.0.1:4412 --out ...
//   Re-score saved HTML of a finished run without generating again:
//   node scripts/eval-generator.mjs --rescore docs/eval/generator-round3-old-normal-1.json \
//     --base http://127.0.0.1:4412 --out docs/eval/generator-round3-v5-old-normal-1 [--legacy-v4]
//
// --base is a normal local server (no UNTL_GUEST_ORIGIN) used to launch apps
// and run the browser checks. In hosted mode, generation goes to --hosted-base,
// a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi so the
// hosted instructions are used. The script never launches to AWS and never
// calls run.untl.fyi: replies with a server action are run through the
// repository's local runtime sandbox (runtime/sandbox.js and rehearse.js)
// behind the page's own window.untl.run calls. Install runtime dependencies
// first with: (cd runtime && npm ci --ignore-scripts).
//
// The servers must run with UNTL_FIREWORKS_KEY (host Nexus key) and a plan
// limit high enough for the run (UNTL_PLAN_LIMIT=1000). Never pass the key
// here or write it to a file.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CHECKS_VERSION = 5;
export const LEGACY_CHECKS_VERSION = 4;
export const CHECKS = {
  jsError:
    "No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.",
  mainAction:
    "A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.",
  stateSaved:
    "After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.",
  stateRestored:
    "State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.",
  overflow:
    "At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.",
};

export const DATASETS = {
  event_guests: {
    description: "Guests registered for the community event",
    fields: ["id", "name", "team", "dietary"],
    rows: [
      { id: "g1", name: "Asha Rao", team: "Coral", dietary: "None" },
      { id: "g2", name: "Ben Li", team: "Coral", dietary: "Vegetarian" },
      { id: "g3", name: "Cara Patel", team: "Dune", dietary: "None" },
      { id: "g4", name: "Devon Kim", team: "Dune", dietary: "Gluten free" },
      { id: "g5", name: "Eli Novak", team: "Fern", dietary: "None" },
      { id: "g6", name: "Fatima Noor", team: "Fern", dietary: "Vegetarian" },
      { id: "g7", name: "Gus Moreau", team: "Harbor", dietary: "None" },
      { id: "g8", name: "Hana Sato", team: "Harbor", dietary: "Vegan" },
    ],
  },
  stock_items: {
    description: "Items on the weekly stock count sheet",
    fields: ["sku", "name", "category", "on_hand"],
    rows: [
      { sku: "A100", name: "Oat milk", category: "Dairy", on_hand: 24 },
      { sku: "A101", name: "Coffee beans", category: "Dry goods", on_hand: 12 },
      { sku: "A102", name: "Paper cups", category: "Packaging", on_hand: 300 },
      { sku: "A103", name: "Honey", category: "Dry goods", on_hand: 9 },
      { sku: "A104", name: "Tea bags", category: "Dry goods", on_hand: 80 },
      { sku: "A105", name: "Napkins", category: "Packaging", on_hand: 150 },
      { sku: "A106", name: "Almond milk", category: "Dairy", on_hand: 18 },
      { sku: "A107", name: "Lids", category: "Packaging", on_hand: 220 },
    ],
  },
  staff_shifts: {
    description: "Staff available for the weekend shifts",
    fields: ["id", "name", "role", "hours"],
    rows: [
      { id: "s1", name: "Aisha Khan", role: "Front desk", hours: 16 },
      { id: "s2", name: "Bruno Silva", role: "Kitchen", hours: 12 },
      { id: "s3", name: "Chen Wei", role: "Front desk", hours: 20 },
      { id: "s4", name: "Dana Fox", role: "Kitchen", hours: 8 },
      { id: "s5", name: "Efe Adeyemi", role: "Cleaner", hours: 16 },
      { id: "s6", name: "Gina Rossi", role: "Kitchen", hours: 24 },
    ],
  },
};

export const PROMPTS = [
  {
    id: "p01",
    group: "poll",
    prompt:
      "Create a team lunch poll. Show five lunch options as radio buttons with a Cast vote button and a bar for each option's share of votes. Let people change their vote and show the total votes. Add a Reset poll button that clears all votes.",
  },
  {
    id: "p02",
    group: "poll",
    prompt:
      "Build a poll for our weekly team meeting time with three choices: Monday 10am, Wednesday 2pm and Friday 4pm. People pick one and see live counts. Show which option is leading.",
  },
  {
    id: "p03",
    group: "sign-up",
    prompt:
      "Make a volunteer sign-up sheet for a beach cleanup on Saturday. Collect name, email and a shift choice of morning or afternoon. Show the list of everyone who signed up and let people remove their own entry.",
  },
  {
    id: "p04",
    group: "sign-up",
    prompt:
      "Create a class sign-up page for a pottery workshop. Each person enters their name and picks one of three time slots with a capacity of 8 each. Show remaining spots per slot and a list of names.",
  },
  {
    id: "p05",
    group: "checklist",
    prompt:
      "Build a packing checklist for a two day camping trip. Group items into shelter, food and clothing with checkboxes. Show how many items are packed and let people add a custom item.",
  },
  {
    id: "p06",
    group: "checklist",
    prompt:
      "Make a daily opening checklist for a cafe with eight tasks such as turning on the espresso machine and checking the till float. Each task has a checkbox, a done count and a Reset for tomorrow button.",
  },
  {
    id: "p07",
    group: "calculator",
    prompt:
      "Create a tip splitter calculator. Enter the bill amount, tip percentage and number of people. Show the tip, total and amount per person. Keep a short history of the last five calculations.",
  },
  {
    id: "p08",
    group: "calculator",
    prompt:
      "Build a loan repayment calculator with loan amount, annual interest rate and years. Show the monthly payment and total interest. Save recent calculations so people can compare them.",
  },
  {
    id: "p09",
    group: "quiz",
    prompt:
      "Make a five question quiz about world capitals. Each question has four choices, show right or wrong after each answer, then show the final score with a Retry button.",
  },
  {
    id: "p10",
    group: "quiz",
    prompt:
      "Create a true or false quiz about the water cycle with six statements. Show immediate feedback with a short explanation, track the score and let people play again.",
  },
  {
    id: "p11",
    group: "booking",
    prompt:
      "Build a tennis court booking form. Collect name, date, start time and court number 1 to 3. Reject a time already booked for that court, list the bookings and allow cancelling a booking.",
  },
  {
    id: "p12",
    group: "booking",
    prompt:
      "Create a meeting room reservation tool. People enter their name, choose a room, a start time and a duration in minutes. Warn when a new booking overlaps an existing one and show all bookings in order.",
  },
  {
    id: "p13",
    group: "tracker",
    prompt:
      "Make a seven day habit tracker. People add habits by name, tick each day of the week and see a streak count for every habit.",
  },
  {
    id: "p14",
    group: "tracker",
    prompt:
      "Build an expense tracker. Add an expense with description, amount and category. Show the running total, a category summary and let people delete an expense.",
  },
  {
    id: "p15",
    group: "game",
    prompt:
      "Create a memory match game with eight pairs of cards showing words. Cards flip when clicked, matching pairs stay open, and show the number of moves and a New game button.",
  },
  {
    id: "p16",
    group: "game",
    prompt:
      "Build a number guessing game. Pick a secret number from 1 to 100, let the player guess, say higher or lower, count attempts and keep the best score.",
  },
  {
    id: "p17",
    group: "form with data",
    dataset: "event_guests",
    prompt:
      "Build a check-in form for the event guest list. Show each guest from the attached list with a checked in toggle. Also let staff add a walk-in guest with name and team, and show how many guests have checked in.",
  },
  {
    id: "p18",
    group: "form with data",
    dataset: "stock_items",
    prompt:
      "Create a stock count form using the attached items. For each item staff enter the counted quantity and a note. Save the count, show the difference from on hand and list the saved count entries.",
  },
  {
    id: "p19",
    group: "tamil",
    prompt:
      "ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்கள். நான்கு உணவு விருப்பங்களைக் காட்டி, ஒவ்வொன்றிற்கும் வாக்குகளின் எண்ணிக்கையையும் சதவீதத்தையும் காட்டுங்கள். முடிவை மாற்ற முடியும்.",
  },
  {
    id: "p20",
    group: "tamil",
    prompt:
      "இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங்கள். ஐந்து பணிகளைக் கொடுத்து, முடிந்ததும் குறிக்கும் பெட்டியை வையுங்கள். எத்தனை முடிந்தது என்று காட்டி, புதிய பணியையும் சேர்க்க விடுங்கள்.",
  },
  { id: "p21", group: "vague", prompt: "Make something useful for a small team." },
  { id: "p22", group: "vague", prompt: "A little tool for my shop." },
  {
    id: "p23",
    group: "very long",
    prompt:
      "Build a workshop registration manager for a community coding day. The header should show the event name, a short description and the number of seats left out of 24. Below it, a registration form with full name, email, age group (teen, adult, senior), session choice (morning or afternoon) and a checkbox for a vegetarian lunch. Validate that name and a valid email are present and that the email has not already registered; show a clear inline message for each problem. On success add the registration to a list sorted by signup time, show the list with name, email, age group, session and lunch preference, and let the organiser remove a registration with confirmation. Above the list show summary tiles: total registered, seats left, number in each session and number of vegetarian lunches. Include a search box that filters the list by name or email. Keep everything saved in shared state so it survives a reload, and make the layout work well on a phone.",
  },
  {
    id: "p24",
    group: "very long",
    prompt:
      "Build a personal reading tracker. People add a book with title, author, total pages and a status of want to read, reading or finished. Each book shows a progress input for the current page and a percentage bar. Provide filter tabs for all, reading and finished, and summary tiles for books finished, total pages read and average rating. Finished books can be given a star rating from 1 to 5. Let people edit the current page and delete a book. Save every change in shared state so it survives a reload. Use a calm card layout with clear empty states and make it work well at phone width.",
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
const nowIso = () => new Date().toISOString();

function parseArgs(argv) {
  const opts = {
    base: "http://127.0.0.1:4412",
    hostedBase: "",
    mode: "normal",
    out: "docs/eval/generator",
    prompts: "",
    extraPrompts: "",
    only: "",
    concurrency: 4,
    session: "untl-nx-quality",
    shots: "",
    force: false,
    retryFailed: false,
    keepBrowser: false,
    rescore: "",
    legacyV4: false,
  };
  let outGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === "--base") opts.base = next().replace(/\/+$/, "");
    else if (a === "--hosted-base") opts.hostedBase = next().replace(/\/+$/, "");
    else if (a === "--mode") opts.mode = next();
    else if (a === "--out") {
      opts.out = next();
      outGiven = true;
    }
    else if (a === "--prompts") opts.prompts = next();
    else if (a === "--extra-prompts") opts.extraPrompts = next();
    else if (a === "--only") opts.only = next();
    else if (a === "--concurrency") opts.concurrency = Math.max(1, Number(next()) || 4);
    else if (a === "--session") opts.session = next();
    else if (a === "--shots") opts.shots = next();
    else if (a === "--force") opts.force = true;
    else if (a === "--retry-failed") opts.retryFailed = true;
    else if (a === "--keep-browser") opts.keepBrowser = true;
    else if (a === "--rescore") opts.rescore = next();
    else if (a === "--legacy-v4") opts.legacyV4 = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/eval-generator.mjs --base URL --out PATH [--mode normal|hosted] [--hosted-base URL] [--prompts FILE] [--extra-prompts FILE] [--only p01,p02] [--concurrency 4] [--session NAME] [--shots DIR] [--force] [--retry-failed] [--rescore FILE] [--legacy-v4]",
      );
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  if (opts.rescore) {
    if (!outGiven) throw new Error("--rescore needs --out with a new file path");
    return opts;
  }
  if (opts.mode !== "normal" && opts.mode !== "hosted") {
    throw new Error("--mode must be normal or hosted");
  }
  if (opts.hostedBase && opts.mode === "normal") opts.mode = "hosted";
  if (opts.mode === "hosted" && !opts.hostedBase) {
    throw new Error("--mode hosted needs --hosted-base (local server with UNTL_GUEST_ORIGIN)");
  }
  if (opts.shots) mkdirSync(opts.shots, { recursive: true });
  return opts;
}

function loadPrompts(file) {
  if (!file) return PROMPTS;
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const list = Array.isArray(raw) ? raw : raw.prompts;
  if (!Array.isArray(list) || !list.length) throw new Error("Prompts file must hold a non-empty array");
  return list;
}

function loadPromptSets(opts) {
  const base = loadPrompts(opts.prompts);
  if (!opts.extraPrompts) return base;
  const extra = loadPrompts(opts.extraPrompts);
  const seen = new Set(base.map((p) => p.id));
  for (const p of extra) {
    if (seen.has(p.id)) throw new Error(`Duplicate prompt id ${p.id} in --extra-prompts`);
    seen.add(p.id);
  }
  return [...base, ...extra];
}

export async function api(base, path, { cookie, method = "GET", body, timeout = 15000 } = {}) {
  const res = await fetch(base + path, {
    method,
    signal: AbortSignal.timeout(timeout),
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return { data, res };
}

export async function signup(base, demo = false) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `eval-${stamp}@${demo ? "demo.invalid" : "example.test"}`;
  const password = `eval-${stamp}-pass`;
  const { res } = await api(base, "/api/signup", {
    method: "POST",
    body: { name: "Generator eval", email, password },
  });
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  const pair = cookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("untl_session="));
  if (!pair) throw new Error("Signup did not return a session cookie");
  return pair;
}

async function checkServer(base) {
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Error(`Invalid --base URL: ${base}`);
  }
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname)) {
    throw new Error(`--base must be a local loopback server, not ${url.hostname}`);
  }
  try {
    const res = await fetch(base + "/api/state", { signal: AbortSignal.timeout(5000) });
    if (res.status !== 401) throw new Error(`expected 401 from /api/state, got ${res.status}`);
  } catch (e) {
    throw new Error(`Local server not reachable at ${base}: ${e.message}`);
  }
}

// --- local runtime sandbox runner (hosted mode, server actions) -------------

function runtimeTools() {
  const dir = fileURLToPath(new URL("../runtime", import.meta.url));
  const req = createRequire(join(dir, "package.json"));
  return { sandbox: req("./sandbox.js"), rehearse: req("./rehearse.js").rehearse };
}

export async function startRunner() {
  const tools = runtimeTools();
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./eval-runner.cjs", import.meta.url))],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const url = await new Promise((resolve, reject) => {
    let buf = "";
    const fail = (error) => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new Error("runner did not start: " + stderr.slice(0, 200))),
      10000,
    );
    child.once("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      if (!buf.includes("\n")) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(buf.split("\n")[0]).url);
      } catch (e) {
        fail(e);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`runner exited ${code}: ${stderr.slice(0, 200)}`));
    });
  });
  return {
    url,
    async register(app) {
      const res = await fetch(url + "/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(app),
      });
      if (!res.ok) throw new Error("runner register failed");
      const { id } = await res.json();
      return `${url}/runner/${id}`;
    },
    async preflight(serverSource) {
      class Failure extends Error {
        constructor(status, message) {
          super(message);
          this.status = status;
        }
      }
      const app = {
        id: "eval",
        server: serverSource,
        snapshot: JSON.stringify({ projections: {} }),
        state: "{}",
        deadline: Date.now() + 86400000,
      };
      const env = {
        check(condition, status = 400, message = "Invalid.") {
          if (!condition) throw new Failure(status, message);
        },
        Failure,
        deployment: () => ({ snapshot: app.snapshot, state: app.state, deadline: app.deadline }),
        preflight: (source) => tools.sandbox.preflight(source),
        update: async (_kind, _grant, source, body, state, data, links) =>
          tools.sandbox.reduce(source, body.input, state, data, links),
        encodeState: (state) => {
          if (Buffer.byteLength(JSON.stringify(state)) > 64_000) throw new Failure(413, "State exceeds 64 KB.");
        },
        clock: () => Date.now(),
      };
      await tools.rehearse({ app, index: 0, inputs: [] }, env);
    },
    close() {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}


// --- agent-browser and CDP helpers -----------------------------------------

export function agent(session, args, { timeout = 60000 } = {}) {
  const r = spawnSync("agent-browser", ["--session", session, ...args], {
    encoding: "utf8",
    timeout,
  });
  return { ok: r.status === 0, stdout: r.stdout || "", stderr: r.stderr || "" };
}

export function agentJson(session, args) {
  const r = agent(session, [...args, "--json"]);
  if (!r.ok) throw new Error(`agent-browser ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
  return JSON.parse(r.stdout);
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    const failAll = (reason) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      this.pending.clear();
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    };
    ws.onclose = () => failAll("CDP connection closed");
    ws.onerror = () => failAll("CDP connection error");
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
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("CDP connection is not open"));
      }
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
  // The sandboxed app frame is an out-of-process iframe target whose parentId
  // is the page target. Poll until the page and its app frame exist.
  async appFrame(pageUrl, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ts = await this.targets();
      const page = ts.find((t) => t.type === "page" && t.url === pageUrl);
      if (page) {
        const frame = ts.find((t) => t.type === "iframe" && t.parentId === page.targetId && t.url === "about:srcdoc");
        if (frame) return this.attach(frame.targetId);
      }
      await sleep(120);
    }
    throw new Error("app frame did not appear");
  }
  async eval(sessionId, expression) {
    const r = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (r.exceptionDetails) {
      throw new Error(
        r.exceptionDetails.exception?.description || r.exceptionDetails.text || "evaluation failed",
      );
    }
    return r.result.value;
  }
}

const INSPECT_EXPR = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const de = document.documentElement;
  const body = document.body;
  const inputs = [...document.querySelectorAll("input, textarea, select")].map((el, i) => ({
    i, id: el.id || "", tag: el.tagName.toLowerCase(), type: (el.getAttribute("type") || "").toLowerCase(),
    name: el.getAttribute("name") || "", label: el.getAttribute("aria-label") || "",
    labelText: ((el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute("placeholder") || el.getAttribute("name") || "") + "").replace(/\s+/g, " ").trim(),
    value: el.value || "", checked: !!el.checked, disabled: !!el.disabled, visible: vis(el),
    required: !!el.required, min: el.getAttribute("min") || "", max: el.getAttribute("max") || "",
  }));
  return {
    ready: document.readyState,
    iw: window.innerWidth,
    sw: Math.max(de ? de.scrollWidth : 0, body ? body.scrollWidth : 0),
    text: body ? body.innerText : "",
    checked: [...document.querySelectorAll('input[type="checkbox"]:checked')]
      .map((el) => (el.getAttribute("aria-label") || el.name || el.value || "checked") + ":" + el.checked)
      .sort()
      .join("|"),
    inputs,
  };
})()`;

// Fill empty native date and time inputs, which Chrome exposes as segmented
// spinbuttons that a plain text fill cannot set.
function dateFillExpr() {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const values = {
    date: tomorrow,
    time: "10:00",
    "datetime-local": tomorrow + "T10:00",
    month: tomorrow.slice(0, 7),
    week: "2026-W51",
  };
  return `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const values = ${JSON.stringify(values)};
  const notes = [];
  let touched = 0;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const el of document.querySelectorAll("input")) {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (!values[type] || el.disabled || !vis(el) || el.value) continue;
    setter.call(el, values[type]);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    notes.push("input:" + type + "=" + el.value);
    touched++;
  }
  return { notes, touched };
})()`;
}

const PREPARE_EXPR = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const notes = [];
  let touched = 0;
  for (const el of document.querySelectorAll("select")) {
    if (el.disabled || !vis(el)) continue;
    if (el.selectedIndex > 0 && el.value !== "") continue;
    const pick = el.options.length > 1 ? 1 : 0;
    if (el.options.length) {
      el.selectedIndex = pick;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      notes.push("select:" + (el.getAttribute("aria-label") || el.name || "select") + "=" + el.value);
      touched++;
    }
  }
  const radioGroups = new Map();
  for (const el of document.querySelectorAll('input[type="radio"]')) {
    if (el.disabled || !vis(el)) continue;
    const key = el.name || ("__" + radioGroups.size);
    if (!radioGroups.has(key)) radioGroups.set(key, []);
    radioGroups.get(key).push(el);
  }
  for (const group of radioGroups.values()) {
    if (group.some((r) => r.checked)) continue;
    group[0].click();
    notes.push("radio:" + (group[0].getAttribute("aria-label") || group[0].value || "option"));
    touched++;
  }
  let boxes = 0;
  for (const el of document.querySelectorAll('input[type="checkbox"]')) {
    if (boxes >= 2) break;
    if (el.disabled || !vis(el) || el.checked) continue;
    el.click();
    notes.push("checkbox:" + (el.getAttribute("aria-label") || el.name || "box"));
    touched++;
    boxes++;
  }
  return { notes, touched };
})()`;

const LISTEN_EXPR = `(() => {
  if (!window.__evalListening) {
    window.__evalListening = true;
    window.__evalErrors = [];
    window.addEventListener("error", (e) => {
      window.__evalErrors.push(String(e.message || (e.error && e.error.message) || "error"));
    });
    window.addEventListener("unhandledrejection", (e) => {
      const r = e.reason;
      window.__evalErrors.push("unhandledrejection: " + String((r && r.message) || r));
    });
  }
  return true;
})()`;

export function parseSnapshot(snapshotText) {
  const lines = snapshotText.split("\n");
  const iframeAt = lines.findIndex((l) => /\[Iframe\b/.test(l) || /^\s*- Iframe /.test(l));
  const indent = (l) => l.length - l.trimStart().length;
  const appLines =
    iframeAt >= 0
      ? lines
          .slice(iframeAt + 1)
          .filter((l) => /^\s*- \S/.test(l) && indent(l) > indent(lines[iframeAt]))
      : lines.filter((l) => /^\s*- \S/.test(l));
  const controls = [];
  for (const line of appLines) {
    const m = line.match(/^\s*- (\w+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/);
    if (!m) continue;
    const refMatch = m[3].match(/ref=(e\d+)/);
    if (!refMatch) continue;
    const rest = m[3];
    controls.push({
      role: m[1].toLowerCase(),
      name: (m[2] || "").replace(/\\"/g, '"'),
      ref: refMatch[1],
      disabled: /\bdisabled\b/.test(rest),
      checked: /checked=true/.test(rest),
      rest,
    });
  }
  return controls;
}

function fillValueFor(control, index, input, legacy = false) {
  const name = control.name || "";
  if (legacy) {
    if (control.role === "spinbutton") return "5";
    if (/email/i.test(name)) return "sam@example.com";
    if (/phone|tel\b|mobile/i.test(name)) return "5551234567";
    if (/date|day\b/i.test(name)) return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    if (/time|hour/i.test(name)) return "10:00";
    if (/url|link|website/i.test(name)) return "example.com";
    if (/number|amount|price|quantity|count|qty|pages|minutes|duration|age|guests|people|tip|rate|years|bill|guess|score|target|goal/i.test(name)) return "5";
    return index % 2 === 0 ? "Sample entry" : "Test note";
  }
  // Version 5: the input type wins over the label, so a Tamil email field
  // still gets an email address and a number stays inside its min and max.
  const type = (input && input.type) || "";
  if (type === "email") return "sam@example.com";
  if (type === "tel") return "5551234567";
  if (type === "url") return "example.com";
  if (type === "number" || control.role === "spinbutton") {
    const min = input && input.min !== "" ? Number(input.min) : null;
    const max = input && input.max !== "" ? Number(input.max) : null;
    let value = 5;
    if (min !== null && Number.isFinite(min) && value < min) value = min;
    if (max !== null && Number.isFinite(max) && value > max) value = max;
    if (min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max) && min > max) value = 5;
    return String(value);
  }
  if (/email/i.test(name)) return "sam@example.com";
  if (/phone|tel\b|mobile/i.test(name)) return "5551234567";
  if (/date|day\b/i.test(name)) return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  if (/time|hour/i.test(name)) return "10:00";
  if (/url|link|website/i.test(name)) return "example.com";
  if (/number|amount|price|quantity|count|qty|pages|minutes|duration|age|guests|people|tip|rate|years|bill|guess|score|target|goal/i.test(name)) return "5";
  return index % 2 === 0 ? "Sample entry" : "Test note";
}

const FILL_TYPES = ["text", "email", "tel", "url", "number", "password"];
function fillableInputs(inspect) {
  return ((inspect && inspect.inputs) || []).filter(
    (el) =>
      el.visible &&
      !el.disabled &&
      ((el.tag === "textarea") || (el.tag === "input" && FILL_TYPES.includes(el.type || "text"))),
  );
}
const DATE_TYPES = ["date", "time", "datetime-local", "month", "week"];
const SEGMENT_TOKENS = /^(month|day|year|week|hours?|minutes?|am\/pm)$/i;
const SEGMENTED = /^(month|day|year|week|hours?|minutes?|am\/pm)\s+\1$/i;
const SEGMENTED_V4 = /^(month|day|year|hours|minutes|am\/pm)\b/i;

async function fillFields(cdp, frameSession, session, inspect, { legacy = false, onlyEmpty = false, notes = [] } = {}) {
  let touched = 0;
  // Version 4 took its control list before filling date inputs; keep that for
  // the legacy comparison.
  let snap = legacy ? agentJson(session, ["snapshot", "-i"]) : null;
  const dateFill = await cdp.eval(frameSession, dateFillExpr());
  touched += dateFill.touched;
  notes.push(...dateFill.notes);
  if (!snap) snap = agentJson(session, ["snapshot", "-i"]);
  const controls = parseSnapshot(snap.data.snapshot || "");
  const inputs = fillableInputs(inspect);
  // A date or time input exposes spinbuttons for its segments. Labeled ones
  // show duplicated names ("Month Month"); unlabeled ones show single tokens
  // ("Month"). Count the segments from the DOM inputs and only treat that many
  // spinbuttons as segments, so a real number field named Minutes stays a field.
  const SEGMENT_COUNT = { date: 3, time: 3, "datetime-local": 6, month: 2, week: 2 };
  const dateSegments = ((inspect && inspect.inputs) || [])
    .filter((el) => el.visible && !el.disabled && el.tag === "input" && SEGMENT_COUNT[el.type])
    .reduce((n, el) => n + SEGMENT_COUNT[el.type], 0);
  const labelTexts = inputs.map((el) => norm(el.labelText).toLowerCase()).filter(Boolean);
  const looksReal = (name) => {
    const n = norm(name).toLowerCase();
    return labelTexts.some((t) => n === t || (t.length >= 3 && (n.startsWith(t) || t.startsWith(n))));
  };
  const segmentSet = new Set();
  if (!legacy) {
    const dup = controls.filter((c) => SEGMENTED.test(c.name));
    dup.forEach((c) => segmentSet.add(c));
    let remaining = Math.max(0, dateSegments - dup.length);
    for (const c of controls) {
      if (remaining <= 0) break;
      if (segmentSet.has(c) || c.role !== "spinbutton" || !SEGMENT_TOKENS.test(c.name.trim())) continue;
      if (looksReal(c.name)) continue;
      segmentSet.add(c);
      remaining--;
    }
  }
  const isSegment = (c) => (legacy ? SEGMENTED_V4.test(c.name) : segmentSet.has(c));
  const active = controls.filter(
    (c) =>
      ["textbox", "spinbutton"].includes(c.role) &&
      !c.disabled &&
      !isSegment(c) &&
      !/search|filter/i.test(c.name),
  );
  const matched = new Map();
  const used = new Set();
  if (!legacy) {
    for (const c of active) {
      const key = norm(c.name).toLowerCase();
      const i = inputs.findIndex((el, idx) => !used.has(idx) && key && norm(el.labelText).toLowerCase() === key);
      if (i >= 0) {
        used.add(i);
        matched.set(c, inputs[i]);
      }
    }
    const restC = active.filter((c) => !matched.has(c));
    const restI = inputs.filter((_, i) => !used.has(i));
    if (restC.length === restI.length) restC.forEach((c, k) => matched.set(c, restI[k]));
  }
  let filled = 0;
  for (const c of active) {
    if (filled >= 24) break;
    const input = legacy ? null : matched.get(c) || null;
    // Date and time inputs are filled by dateFillExpr; never type into their
    // segments, and leave prefilled ones alone.
    if (!legacy && input && DATE_TYPES.includes(input.type)) continue;
    if (!legacy && input && onlyEmpty && String(input.value || "") !== "") continue;
    const value = fillValueFor(c, filled, input, legacy);
    const r = agent(session, ["fill", "@" + c.ref, value]);
    if (r.ok) {
      touched++;
      filled++;
    } else {
      notes.push(`fill failed on "${c.name || c.role}"`);
    }
  }
  const prep = await cdp.eval(frameSession, PREPARE_EXPR);
  touched += prep.touched;
  notes.push(...prep.notes);
  return { touched, filled };
}

const SECONDARY =
  /(reset|clear|delete|remove|close|cancel|back|undo|edit|download|export|print|share|copy|help|settings|toggle|show|hide|retry|play again|new game|start over|sign out|log out|unselect|deselect|நீக்கு|அழி|மீட்டமை|हटाएं|मिटाएं|रीसेट|eliminar|borrar|restablecer|supprimer|effacer|réinitialiser)/i;
const PRIMARY =
  /(add|save|submit|vote|cast|book|reserve|start|play|calculate|compute|check|score|answer|send|create|log|mark|complete|join|sign|register|record|verify|update|apply|confirm|enter|guess|flip|finish|count|ok\b|yes\b|சேர்|சேமி|அனுப்பு)/i;

function choosePrimaryButton(controls) {
  const buttons = controls.filter((c) => c.role === "button" && !c.disabled);
  const preferred = buttons.find((b) => PRIMARY.test(b.name) && !SECONDARY.test(b.name));
  if (preferred) return preferred;
  const other = buttons.find((b) => b.name.trim() && !SECONDARY.test(b.name));
  if (other) return other;
  // Clickable choices (cards, options) when no primary button exists.
  const choices = controls.filter(
    (c) => ["gridcell", "option", "link", "menuitem", "tab"].includes(c.role) && !c.disabled,
  );
  if (choices.length) return choices[0];
  return null;
}

async function guestState(base, token) {
  const { data } = await api(base, `/api/share/${token}`);
  return { version: data.version, state: data.state };
}

async function hostAlert(session) {
  const r = agent(session, ["eval", "document.querySelector('.studio-warning')?.innerText || ''"]);
  if (!r.ok) return "";
  try {
    const v = JSON.parse(r.stdout);
    return typeof v === "string" ? v : "";
  } catch {
    return r.stdout.trim();
  }
}

export function browserErrors(session) {
  try {
    const j = agentJson(session, ["errors"]);
    const list = (j.data && j.data.errors) || [];
    return list.map((e) => (typeof e === "string" ? e : e.message || JSON.stringify(e)));
  } catch {
    return [];
  }
}

async function waitReady(cdp, frameSession) {
  const deadline = Date.now() + 10000;
  let info = null;
  while (Date.now() < deadline) {
    try {
      info = await cdp.eval(frameSession, INSPECT_EXPR);
      if (info && info.ready === "complete" && norm(info.text).length > 0) break;
    } catch {
      /* frame still loading */
    }
    await sleep(150);
  }
  await sleep(250);
  return info;
}

function leafEntries(value, key, out) {
  if (value && typeof value === "object") {
    if (Array.isArray(value)) for (const item of value) leafEntries(item, key, out);
    else for (const [k, v] of Object.entries(value)) leafEntries(v, k, out);
  } else if (typeof value === "string" || typeof value === "number") {
    out.push({ key: key || "", value });
  }
  return out;
}

const META_KEY = /^(id|.*Id|.*_id|rev|version|updatedAt|updated_at|at|createdAt|created_at|timestamp|ts|seq|nonce|token|uid|uuid)$/;

// After reload, the saved data must be shown on the page. Ignore ids,
// timestamps, version counters, negative sentinels and long internal floats;
// count values that appear in the reloaded app text (numbers may be formatted,
// e.g. 5 as "$5.00"). At least 40% must be visible. The caller also requires
// the reloaded page to differ from the first load, so a reset page fails.
export function restoredStateMatches(savedState, restoredText) {
  const text = norm(restoredText).toLowerCase();
  if (!text) return { ok: false, detail: "app is blank after reload" };
  const entries = leafEntries(savedState, "", []).filter(({ key, value }) => {
    if (META_KEY.test(key)) return false;
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) >= 1_000_000) return false;
      if (value < 0) return false;
      if (!Number.isInteger(value) && Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) return false;
      return true;
    }
    const s = value.trim().toLowerCase();
    if (s.length < 2) return false;
    if (/^[a-z0-9_-]{12,}$/i.test(s)) return false;
    if (/^[a-z]{1,10}\d{1,6}$/i.test(s)) return false;
    if (/^\d{4}-\d{2}-\d{2}(t.*)?$/.test(s)) return false;
    return true;
  });
  if (!entries.length) return { ok: true, detail: "" };
  const shownValue = ({ value }) => {
    if (typeof value === "number") {
      const raw = String(value);
      const fixed = Number.isInteger(value) ? raw : value.toFixed(2);
      return text.includes(raw) || text.includes(fixed);
    }
    return text.includes(value.trim().toLowerCase());
  };
  const visible = entries.filter(shownValue);
  if (!visible.length) return { ok: false, detail: "saved values not shown after reload" };
  if (visible.length / entries.length < 0.4) {
    return { ok: false, detail: `only ${visible.length} of ${entries.length} saved values shown after reload` };
  }
  return { ok: true, detail: "" };
}

// Wait for transient messages (toasts, short animations) to clear, so the
// restored-after-reload comparison uses settled app text.
async function settledText(cdp, frameSession, maxMs = 4500) {
  const deadline = Date.now() + maxMs;
  let last = norm((await cdp.eval(frameSession, INSPECT_EXPR)).text);
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await sleep(200);
    const current = norm((await cdp.eval(frameSession, INSPECT_EXPR)).text);
    if (current !== last) {
      last = current;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 600) break;
  }
  return last;
}

export async function checkApp(opts, result, app, cdpUrl) {
  const { session, base, shots } = opts;
  const url = app.url || `${base}/a/${app.token}`;
  const checks = {};
  const notes = [];
  const set = (key, ok, detail = "") => {
    checks[key] = { ok: !!ok, detail };
  };
  const failAll = (detail) => {
    for (const key of ["jsError", "mainAction", "stateSaved", "stateRestored", "overflow"]) {
      if (!checks[key]) set(key, false, detail);
    }
  };

  agent(session, ["set", "viewport", "390", "844"]);
  agent(session, ["errors", "--clear"]);
  agent(session, ["console", "--clear"]);
  const opened = agent(session, ["open", url]);
  if (!opened.ok) {
    failAll("could not open app: " + (opened.stderr || opened.stdout).trim().slice(0, 120));
    return { checks, notes, finalState: null, afterText: "", restoredText: "" };
  }

  const extra = { finalState: null, afterText: "", restoredText: "" };
  let cdp = null;
  try {
    cdp = await Cdp.open(cdpUrl);
    let frameSession = await cdp.appFrame(url);
    let before = await waitReady(cdp, frameSession);
    if (!before) before = await cdp.eval(frameSession, INSPECT_EXPR);
    // State after the page has loaded and before any interaction. Load-time
    // saves are part of this baseline and cannot satisfy the checks.
    const loadState = await guestState(base, app.token);

    const loadAlert = await hostAlert(session);
    const loadErrors = browserErrors(session);
    const overflowLoad = before.sw > before.iw + 1;
    if (shots) agent(session, ["screenshot", join(shots, `${result.id}-load.png`)]);

    // Install error listeners in the app frame before interacting.
    await cdp.eval(frameSession, LISTEN_EXPR);

    // Read interactive controls (agent-browser snapshot includes the app frame).
    const stripRefs = (s) => String(s || "").replace(/ref=e\d+/g, "ref").replace(/\s+/g, " ").trim();
    let snap = agentJson(session, ["snapshot", "-i"]);
    const loadSnap = stripRefs(snap.data.snapshot);
    let controls = parseSnapshot(snap.data.snapshot || "");

    // Fill empty text fields with plausible values.
    const initialFill = await fillFields(cdp, frameSession, session, before, {
      legacy: !!opts.legacyV4,
      notes,
    });
    let touched = initialFill.touched;

    // Fresh snapshot for the primary action button.
    snap = agentJson(session, ["snapshot", "-i"]);
    controls = parseSnapshot(snap.data.snapshot || "");
    const prepSnap = stripRefs(snap.data.snapshot);
    let button = choosePrimaryButton(controls);
    let clickedName = "";
    const click = (c) => {
      const r = agent(session, ["click", "@" + c.ref]);
      if (r.ok) {
        clickedName = clickedName ? `${clickedName}, "${c.name || c.role}"` : c.name || c.role;
        touched++;
        return true;
      }
      notes.push(`click failed on "${c.name}": ${(r.stderr || r.stdout).trim().slice(0, 100)}`);
      return false;
    };
    // Select an option first when the app offers choice buttons (time slots,
    // plans) that are neither the primary action nor a secondary control.
    // Require a non-empty name with a number (time, price, count) so plain
    // filter tabs and icon-only buttons are left alone.
    const option =
      button &&
      controls.find(
        (c) =>
          c.role === "button" &&
          !c.disabled &&
          c !== button &&
          c.name.trim().length > 0 &&
          !SECONDARY.test(c.name) &&
          !PRIMARY.test(c.name) &&
          /\d/.test(c.name),
      );
    let preClickState = null;
    let preClickInspect = null;
    let optionClicked = false;
    if (option) {
      preClickState = await guestState(base, app.token);
      preClickInspect = await cdp.eval(frameSession, INSPECT_EXPR);
      if (click(option)) {
        optionClicked = true;
        snap = agentJson(session, ["snapshot", "-i"]);
        controls = parseSnapshot(snap.data.snapshot || "");
        button = choosePrimaryButton(controls);
        // Apps where the option click is the whole action have no separate
        // primary button; do not click the same option again.
        if (button && button.name === option.name && button.role === option.role) button = null;
      }
    }

    // Baseline just before the primary click: preparation changes must not
    // count as the main action or as its saved state. Apps with no primary
    // button are driven by field changes, so their baseline is page load.
    let actionState;
    let preActionText;
    let preActionSnap;
    let actionInspect;
    if (optionClicked && !button) {
      actionState = preClickState;
      preActionText = preClickInspect.text;
      preActionSnap = prepSnap;
      actionInspect = preClickInspect;
    } else if (button) {
      actionState = await guestState(base, app.token);
      actionInspect = await cdp.eval(frameSession, INSPECT_EXPR);
      preActionText = actionInspect.text;
      preActionSnap = stripRefs(agentJson(session, ["snapshot", "-i"]).data.snapshot);
    } else {
      actionState = loadState;
      preActionText = before.text;
      preActionSnap = loadSnap;
      actionInspect = before;
    }
    const preClickControls = controls;
    if (button) click(button);

    // Wait for the app to save or change its visible output. When the output
    // changes first, keep polling a little longer for the save to land.
    let afterState = await guestState(base, app.token);
    let after = await cdp.eval(frameSession, INSPECT_EXPR);
    const isSaved = () =>
      afterState.version > actionState.version ||
      JSON.stringify(afterState.state) !== JSON.stringify(actionState.state);
    const waitForSave = async (ms) => {
      const deadline = Date.now() + ms;
      let changedSince = 0;
      while (Date.now() < deadline) {
        if (isSaved()) break;
        const changedText = clickedName
          ? norm(after.text) !== norm(preActionText)
          : norm(after.text) !== norm(preActionText);
        if (changedText && !changedSince) changedSince = Date.now();
        if (changedSince && Date.now() - changedSince > 1600) break;
        await sleep(200);
        afterState = await guestState(base, app.token);
        after = await cdp.eval(frameSession, INSPECT_EXPR);
      }
    };
    await waitForSave(5000);
    // Version 5: when the first primary click only opens a form with empty
    // required fields (for example Claim plot opens a name and crop form),
    // fill it and submit once.
    let openedForm = false;
    if (!isSaved() && !opts.legacyV4 && button) {
      const freshInspect = await cdp.eval(frameSession, INSPECT_EXPR);
      const all = freshInspect.inputs || [];
      const emptyRequired = all.some(
        (el) =>
          el.visible &&
          !el.disabled &&
          el.required &&
          (el.tag === "select"
            ? el.value === ""
            : el.type === "checkbox"
              ? !el.checked
              : el.type === "radio"
                ? !all.some((x) => x.name === el.name && x.checked)
                : String(el.value || "") === ""),
      );
      const beforeFields = fillableInputs(actionInspect);
      const afterFields = fillableInputs(freshInspect);
      const newEmpty =
        afterFields.length > beforeFields.length &&
        afterFields.some((el) => String(el.value || "") === "");
      if (emptyRequired || newEmpty) {
        const markIdx = [
          ...new Set([
            ...afterFields.filter((el) => String(el.value || "") === "").map((el) => el.i),
            ...all
              .filter(
                (el) =>
                  el.visible &&
                  !el.disabled &&
                  el.required &&
                  (el.tag === "select" ? el.value === "" : el.type === "checkbox" ? !el.checked : String(el.value || "") === ""),
              )
              .map((el) => el.i),
          ]),
        ];
        await cdp.eval(
          frameSession,
          `(() => { const els = [...document.querySelectorAll("input, textarea, select")]; for (const i of ${JSON.stringify(markIdx)}) { if (els[i]) els[i].setAttribute("data-untl-form", "1"); } return true; })()`,
        );
        const formFill = await fillFields(cdp, frameSession, session, freshInspect, {
          onlyEmpty: true,
          notes,
        });
        touched += formFill.touched;
        const submitName = await cdp.eval(
          frameSession,
          `(() => {
            const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
            const P = new RegExp(${JSON.stringify(PRIMARY.source)}, "i");
            const S = new RegExp(${JSON.stringify(SECONDARY.source)}, "i");
            const marked = [...document.querySelectorAll("[data-untl-form]")];
            const clear = () => marked.forEach((m) => m.removeAttribute("data-untl-form"));
            if (!marked.length) return "";
            const name = (b) => ((b.getAttribute("aria-label") || b.textContent || "") + "").replace(/\s+/g, " ").trim();
            let node = marked[0].parentElement;
            while (node && node !== document.documentElement) {
              const btns = [...node.querySelectorAll("button")].filter((b) => vis(b) && !b.disabled);
              const pick = btns.find((b) => P.test(name(b)) && !S.test(name(b))) || btns.find((b) => name(b) && !S.test(name(b)));
              if (pick) { const n = name(pick); pick.click(); clear(); return n; }
              node = node.parentElement;
            }
            clear();
            return "";
          })()`,
        );
        if (formFill.touched > 0 && submitName) {
          clickedName = clickedName ? `${clickedName}, "${submitName}"` : submitName;
          touched++;
          notes.push(`form: filled ${formFill.touched} field(s), clicked "${submitName}"`);
          openedForm = true;
          await waitForSave(5000);
        }
      }
    }
    // Some apps compute first and save with a second button (for example
    // Calculate then Save result). Try a clear save button when nothing saved.
    if (!isSaved() && !openedForm) {
      const fresh = parseSnapshot(agentJson(session, ["snapshot", "-i"]).data.snapshot || "");
      const saveNext = fresh.find(
        (c) =>
          c.role === "button" &&
          !c.disabled &&
          !SECONDARY.test(c.name) &&
          c.name !== button?.name &&
          /^(save|record|store|keep|confirm|submit|add|book|register|finish|complete)\b/i.test(c.name),
      );
      if (saveNext && click(saveNext)) await waitForSave(3500);
    }
    await sleep(300);
    afterState = await guestState(base, app.token);
    after = await cdp.eval(frameSession, INSPECT_EXPR);
    const afterSnap = stripRefs(agentJson(session, ["snapshot", "-i"]).data.snapshot);

    const postAlert = await hostAlert(session);
    const postErrors = browserErrors(session);
    const frameErrors = await cdp.eval(frameSession, "window.__evalErrors || []");
    const overflowAfter = after.sw > after.iw + 1;
    extra.finalState = afterState.state;
    extra.afterText = after.text;
    if (shots) agent(session, ["screenshot", join(shots, `${result.id}-after.png`)]);

    // 3. State saved (measured against the state just before the primary click)
    const savedOk =
      afterState.version > actionState.version &&
      afterState.state &&
      typeof afterState.state === "object" &&
      !Array.isArray(afterState.state) &&
      Object.keys(afterState.state).length > 0;
    set(
      "stateSaved",
      savedOk,
      savedOk
        ? `version ${actionState.version} -> ${afterState.version}`
        : afterState.version > actionState.version
          ? "saved state is empty"
          : "no save reached the server",
    );

    // 2. Main action
    const stateChanged = JSON.stringify(afterState.state) !== JSON.stringify(actionState.state);
    const versionChanged = afterState.version > actionState.version;
    const actionLabel = clickedName
      ? `clicked "${clickedName}"`
      : touched
        ? `changed ${touched} field(s)`
        : "no usable control found";
    if (!touched) {
      set("mainAction", false, "no visible enabled control found");
    } else if (clickedName) {
      const textChanged = norm(after.text) !== norm(preActionText) || afterSnap !== preActionSnap;
      if (textChanged || stateChanged || versionChanged) set("mainAction", true, actionLabel);
      else set("mainAction", false, `no visible or saved change after ${actionLabel}`);
    } else {
      // Apps driven only by field changes (checkboxes, selects, typing).
      const textChanged = norm(after.text) !== norm(preActionText) || afterSnap !== preActionSnap;
      const loadChanged =
        JSON.stringify(afterState.state) !== JSON.stringify(loadState.state) ||
        afterState.version > loadState.version;
      if (textChanged || loadChanged) set("mainAction", true, actionLabel);
      else set("mainAction", false, `no visible or saved change after ${actionLabel}`);
    }

    // 4. State restored after reload
    const reloaded = agent(session, ["reload"]);
    let reloadMessages = [];
    if (!reloaded.ok) {
      set("stateRestored", false, "reload failed");
    } else {
      // Let the old frame target go away before attaching to the new one.
      await sleep(400);
      frameSession = await cdp.appFrame(url);
      await waitReady(cdp, frameSession);
      await cdp.eval(frameSession, LISTEN_EXPR);
      const restoredText = await settledText(cdp, frameSession);
      extra.restoredText = restoredText;
      const restoredInfo = await cdp.eval(frameSession, INSPECT_EXPR);
      const restoredState = await guestState(base, app.token);
      const reloadAlert = await hostAlert(session);
      const reloadErrors = browserErrors(session);
      const reloadFrameErrors = await cdp.eval(frameSession, "window.__evalErrors || []");
      reloadMessages = [
        ...(reloadAlert && /App error\./.test(reloadAlert) ? [reloadAlert.trim()] : []),
        ...reloadErrors,
        ...(Array.isArray(reloadFrameErrors) ? reloadFrameErrors : []),
      ].filter(Boolean);
      if (!savedOk) {
        set("stateRestored", false, "no saved state to restore");
      } else {
        const textCheck = restoredStateMatches(afterState.state, restoredText);
        const sameState = JSON.stringify(restoredState.state) === JSON.stringify(afterState.state);
        const checkedSame = (restoredInfo?.checked || "") === (after.checked || "");
        const changedFromLoad =
          norm(restoredText) !== norm(before.text) ||
          (restoredInfo?.checked || "") !== (before.checked || "");
        const ok =
          textCheck.ok && sameState && checkedSame && changedFromLoad && restoredState.version === afterState.version;
        set(
          "stateRestored",
          ok,
          ok
            ? ""
            : !sameState || restoredState.version !== afterState.version
              ? "saved state changed after reload"
              : !checkedSame
                ? "checked fields changed after reload"
                : !changedFromLoad
                  ? "reloaded page looks like the first load"
                  : textCheck.detail,
        );
      }
      if (shots) agent(session, ["screenshot", join(shots, `${result.id}-reload.png`)]);
    }

    // 1. JavaScript error (load, action and reload)
    const appError = [loadAlert, postAlert].find((t) => /App error\./.test(t)) || "";
    const jsMessages = [
      ...(appError ? [appError.trim()] : []),
      ...loadErrors,
      ...postErrors,
      ...(Array.isArray(frameErrors) ? frameErrors : []),
      ...reloadMessages,
    ].filter(Boolean);
    set(
      "jsError",
      jsMessages.length === 0,
      jsMessages.length ? jsMessages[0].slice(0, 140) : "",
    );
    if (postAlert && !/App error\./.test(postAlert)) notes.push("host warning: " + postAlert.trim().slice(0, 120));

    // 5. Sideways overflow
    set(
      "overflow",
      !overflowLoad && !overflowAfter,
      overflowLoad
        ? `load: scrollWidth ${before.sw} > ${before.iw}`
        : overflowAfter
          ? `after action: scrollWidth ${after.sw} > ${after.iw}`
          : "",
    );
  } catch (e) {
    failAll(e.message || String(e));
  } finally {
    if (cdp) cdp.close();
  }
  return { checks, notes, ...extra };
}

// --- per-prompt pipeline ----------------------------------------------------

async function runPrompt(opts, ctx, prompt, datasets) {
  const result = {
    id: prompt.id,
    group: prompt.group,
    prompt: prompt.prompt,
    completed: true,
    at: nowIso(),
    title: "",
    model: "",
    wallMs: 0,
    receipt: null,
    tokens: null,
    costUsd: null,
    attempts: 1,
    serverAction: false,
    mode: opts.mode,
    html: "",
    server: "",
    appId: null,
    token: null,
    url: null,
    checks: {},
    notes: [],
    pass: false,
    error: null,
  };
  const notRun = (detail) => ({
    jsError: { ok: false, detail },
    mainAction: { ok: false, detail },
    stateSaved: { ok: false, detail },
    stateRestored: { ok: false, detail },
    overflow: { ok: false, detail },
  });

  let genSelection = [];
  let launchSelection = [];
  let launched = null;
  const hosted = opts.mode === "hosted";
  const genBase = hosted ? opts.hostedBase : opts.base;
  const genCookie = hosted ? ctx.hostedCookie : ctx.cookie;
  try {
    if (prompt.dataset) {
      if (!datasets.has(prompt.dataset)) {
        const ds = DATASETS[prompt.dataset];
        if (!ds) throw new Error(`Unknown dataset ${prompt.dataset}`);
        const create = async (base, cookie) => {
          const { data } = await api(base, "/api/datasets", {
            method: "POST",
            cookie,
            body: { name: prompt.dataset, provider: "csv", description: ds.description, fields: ds.fields, rows: ds.rows },
          });
          return { id: data.id, fields: ds.fields };
        };
        const entry = { base: await create(opts.base, ctx.cookie) };
        if (hosted) entry.hosted = await create(opts.hostedBase, ctx.hostedCookie);
        datasets.set(prompt.dataset, entry);
      }
      const ds = datasets.get(prompt.dataset);
      launchSelection = [{ id: ds.base.id, fields: ds.base.fields }];
      genSelection = hosted ? [{ id: ds.hosted.id, fields: ds.hosted.fields }] : launchSelection;
    }
    const started = Date.now();
    const { data } = await api(genBase, "/api/generate", {
      method: "POST",
      cookie: genCookie,
      timeout: 125000,
      body: { selection: genSelection, prompt: prompt.prompt, provider: "nexus", model: "", key: "" },
    });
    result.wallMs = Date.now() - started;
    result.title = data.title || "";
    result.model = data.model || "";
    result.html = data.html || "";
    result.server = data.server || "";
    result.receipt = data.receipt || null;
    result.tokens = data.tokens ?? data.receipt?.tokens ?? null;
    result.costUsd = data.receipt?.costUsd ?? null;
    result.attempts = Number.isInteger(data.attempts) ? data.attempts : data.attempts || 1;
    result.serverAction = !!(result.server && result.server.trim());
    if (!result.html) throw new Error("generation returned no HTML");

    // Never launch to AWS: the hosted-instructions server is only used for
    // generation. Apps always launch on the normal local --base server.
    const launch = await api(opts.base, "/api/apps", {
      method: "POST",
      cookie: ctx.cookie,
      body: {
        title: result.title || "Untitled app",
        html: result.html,
        selection: launchSelection,
        deadline: Date.now() + 7 * 86400000,
        server: "",
      },
    });
    result.appId = launch.data.id;
    result.token = launch.data.token;
    result.url = `${opts.base}/a/${launch.data.token}`;
    launched = { token: launch.data.token, version: launch.data.version ?? 0, state: launch.data.state ?? {}, url: result.url };
    if (hosted && result.serverAction) {
      result.url = await ctx.runner.register({
        html: result.html,
        server: result.server,
        token: launch.data.token,
        base: opts.base,
        data: launch.data.data || {},
        links: launch.data.links || [],
      });
      launched.url = result.url;
    }
  } catch (e) {
    result.error = e.message || String(e);
    result.checks = notRun("not run: " + result.error.slice(0, 120));
    if (result.appId) {
      try {
        await api(opts.base, `/api/apps/${result.appId}/close`, { method: "POST", cookie: ctx.cookie, body: {} });
      } catch {
        /* local cleanup only */
      }
    }
    return result;
  }

  try {
    if (hosted && result.serverAction) {
      try {
        await ctx.runner.preflight(result.server);
      } catch (e) {
        throw new Error("server action preflight failed: " + (e.message || String(e)).slice(0, 120));
      }
    }
    const browser = await ctx.browserQueue(async () => {
      const isBrowserError = (checks) => {
        const details = Object.values(checks || {}).map((c) => c.detail || "");
        return (
          details.length > 0 &&
          details.every((d) => !d || d === "ok") === false &&
          details.every((d) =>
            /Session with given id|outcome_unknown|CDP .*timed out|CDP connection|app frame did not appear|could not open app|agent-browser get failed|browser check failed/.test(d),
          ) &&
          details.some(Boolean)
        );
      };
      let last = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          agent(opts.session, ["close"]);
          const opened = agent(opts.session, ["open", "about:blank"]);
          if (!opened.ok) throw new Error((opened.stderr || opened.stdout).trim().slice(0, 120));
          const cdpUrl = agentJson(opts.session, ["get", "cdp-url"]).data?.cdpUrl;
          if (!cdpUrl) throw new Error("could not read the agent-browser CDP address");
          const checked = await checkApp(opts, result, launched, cdpUrl);
          last = checked;
          if (!isBrowserError(checked.checks)) break;
          checked.notes.push("browser error, retried with a fresh browser session");
        } catch (e) {
          last = { checks: notRun("browser check failed: " + (e.message || String(e)).slice(0, 120)), notes: [] };
          if (attempt === 0) continue;
          throw e;
        } finally {
          agent(opts.session, ["close"]);
        }
      }
      return last;
    });
    result.checks = browser.checks;
    result.notes = browser.notes;
  } catch (e) {
    result.checks = notRun("browser check failed: " + (e.message || String(e)).slice(0, 120));
    result.error = e.message || String(e);
  } finally {
    // Close the app this run created so no guest link stays open.
    if (result.appId) {
      try {
        await api(opts.base, `/api/apps/${result.appId}/close`, {
          method: "POST",
          cookie: ctx.cookie,
          body: {},
        });
      } catch {
        /* local cleanup only */
      }
    }
  }
  result.pass = ["jsError", "mainAction", "stateSaved", "stateRestored", "overflow"].every(
    (k) => result.checks[k]?.ok === true,
  );
  return result;
}

// --- output -----------------------------------------------------------------

function summarize(results, prompts) {
  const done = results.length;
  const countFail = (key) => results.filter((r) => r.checks[key] && !r.checks[key].ok).length;
  const times = results.filter((r) => r.wallMs > 0).map((r) => r.wallMs).sort((a, b) => a - b);
  const tokens = results.filter((r) => typeof r.tokens === "number").map((r) => r.tokens).sort((a, b) => a - b);
  const costs = results.filter((r) => typeof r.costUsd === "number").map((r) => r.costUsd).sort((a, b) => a - b);
  const median = (a) => (a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null);
  return {
    prompts: prompts.length,
    completed: done,
    passedAll: results.filter((r) => r.pass).length,
    failed: {
      jsError: countFail("jsError"),
      mainAction: countFail("mainAction"),
      stateSaved: countFail("stateSaved"),
      stateRestored: countFail("stateRestored"),
      overflow: countFail("overflow"),
      generation: results.filter((r) => r.error && !r.html).length,
    },
    timeMs: { median: median(times), max: times.length ? times[times.length - 1] : null },
    tokens: { total: tokens.reduce((a, b) => a + b, 0), median: median(tokens) },
    costUsd: { total: costs.reduce((a, b) => a + b, 0), median: median(costs) },
    attemptsTotal: results.reduce((n, r) => n + (Number(r.attempts) || 1), 0),
    retried: results.filter((r) => (Number(r.attempts) || 1) > 1).length,
    serverActions: results.filter((r) => r.serverAction).length,
  };
}

const short = (s, n = 52) => {
  const t = norm(s);
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const cell = (s) => String(s || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const fmtSec = (ms) => (ms == null ? "n/a" : (ms / 1000).toFixed(1));
const fmtCost = (c) => (c == null ? "n/a" : "$" + c.toFixed(6));

function renderMarkdown(doc) {
  const { results, prompts, summary } = doc;
  const lines = [];
  lines.push(`# Generator evaluation: ${doc.name || "run"}`);
  lines.push("");
  const modeLine =
    doc.method.mode === "hosted"
      ? `Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at ${doc.method.hostedBase} so the hosted instructions applied; apps were launched and checked on the normal local server (${doc.method.base}); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.`
      : "Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.";
  if (doc.method.rescoredFrom) {
    lines.push(
      `Re-scored from the saved HTML of ${doc.method.rescoredFrom} without generating again, using checker version ${doc.checksVersion}${doc.method.checker === "v4" ? " (the version 4 rules kept for comparison)" : " (input type before label, prefilled dates left alone, and one form fill and submit after the first click)"}. No generation ran; prompt text, times, tokens and costs below are from the original run. Each app was launched on a local server and opened at ${doc.method.viewport} wide with agent-browser. ${modeLine}`,
    );
  } else {
    lines.push(
      `Method: ${doc.prompts.length} prompts through a local Untl server with Nexus Auto, ${doc.method.concurrency} generations at a time, each launched and opened at ${doc.method.viewport} wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. ${modeLine}`,
    );
  }
  lines.push("");
  lines.push(
    doc.method.rescoredFrom
      ? `Checks (version ${doc.checksVersion}):`
      : `Checks (version ${doc.checksVersion}, fixed before the first run):`,
  );
  for (const [k, v] of Object.entries(doc.checks)) lines.push(`- \`${k}\`: ${v}`);
  lines.push("");
  lines.push(
    `Summary: ${summary.completed} of ${summary.prompts} prompts run, ${summary.passedAll} passed every check. Failures: JS error ${summary.failed.jsError}, main action ${summary.failed.mainAction}, state saved ${summary.failed.stateSaved}, state restored ${summary.failed.stateRestored}, overflow ${summary.failed.overflow}, generation ${summary.failed.generation}. Generation time median ${fmtSec(summary.timeMs.median)} s (max ${fmtSec(summary.timeMs.max)} s), tokens total ${summary.tokens.total}, cost total ${fmtCost(summary.costUsd.total)}. Retries: ${summary.retried} of ${summary.completed} generations needed more than one Nexus call (${summary.attemptsTotal} calls total). Server actions: ${summary.serverActions}.`,
  );
  lines.push("");
  lines.push(
    "| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const byId = new Map(results.map((r) => [r.id, r]));
  for (const p of prompts) {
    const r = byId.get(p.id);
    if (!r) {
      lines.push(`| ${cell(p.id)} | ${cell(p.group)} | ${cell(short(p.prompt))} | pending | pending | pending | pending | pending | | | | |`);
      continue;
    }
    const mark = (k) => {
      const c = r.checks[k];
      if (!c) return "FAIL: not run";
      return c.ok ? "ok" : "FAIL: " + cell(c.detail || "failed");
    };
    const noteParts = [];
    if (r.error) noteParts.push(r.error);
    if ((Number(r.attempts) || 1) > 1) noteParts.push(`attempts: ${r.attempts}`);
    if (r.serverAction) noteParts.push("server action");
    if (r.notes && r.notes.length) noteParts.push(r.notes.join("; "));
    if (r.title) noteParts.push(`title: ${r.title}`);
    lines.push(
      `| ${cell(p.id)} | ${cell(p.group)} | ${cell(short(p.prompt))} | ${mark("jsError")} | ${mark("mainAction")} | ${mark("stateSaved")} | ${mark("stateRestored")} | ${mark("overflow")} | ${fmtSec(r.wallMs)} | ${r.tokens ?? "n/a"} | ${fmtCost(r.costUsd)} | ${cell(short(noteParts.join(" | "), 120))} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function writeOutputs(out, doc) {
  mkdirSync(dirname(out), { recursive: true });
  const jsonTmp = out + ".json.tmp";
  writeFileSync(jsonTmp, JSON.stringify(doc, null, 2) + "\n");
  renameSync(jsonTmp, out + ".json");
  const mdTmp = out + ".md.tmp";
  writeFileSync(mdTmp, renderMarkdown(doc));
  renameSync(mdTmp, out + ".md");
}

// --- main -------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let runner = null;
  try {
    if (opts.rescore) {
      const input = JSON.parse(readFileSync(opts.rescore, "utf8"));
      if (input.method?.mode === "hosted") runner = await startRunner();
      opts.runner = runner;
      await runRescore(opts, input, runner);
    } else {
      if (opts.mode === "hosted") runner = await startRunner();
      opts.runner = runner;
      await run(opts);
    }
  } finally {
    if (runner) runner.close();
    if (!opts.keepBrowser) agent(opts.session, ["close"]);
  }
}

async function rescoreOne(opts, result, launched, hosted) {
  const notRun = (detail) => ({
    jsError: { ok: false, detail },
    mainAction: { ok: false, detail },
    stateSaved: { ok: false, detail },
    stateRestored: { ok: false, detail },
    overflow: { ok: false, detail },
  });
  const isBrowserError = (checks) => {
    const details = Object.values(checks || {}).map((c) => c.detail || "");
    return (
      details.some(Boolean) &&
      details.every(
        (d) =>
          !d ||
          /Session with given id|outcome_unknown|CDP .* timed out|CDP connection|app frame did not appear|could not open app|agent-browser get failed|Invalid response: EOF|browser check failed/.test(
            d,
          ),
      )
    );
  };
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      agent(opts.session, ["close"]);
      const opened = agent(opts.session, ["open", "about:blank"]);
      if (!opened.ok) throw new Error((opened.stderr || opened.stdout).trim().slice(0, 120));
      const cdpUrl = agentJson(opts.session, ["get", "cdp-url"]).data?.cdpUrl;
      if (!cdpUrl) throw new Error("could not read the agent-browser CDP address");
      const checked = await checkApp({ ...opts, mode: hosted ? "hosted" : "normal" }, { id: result.id }, launched, cdpUrl);
      last = checked;
      if (!isBrowserError(checked.checks)) break;
      checked.notes.push("browser error, retried with a fresh browser session");
    } catch (e) {
      last = { checks: notRun("browser check failed: " + (e.message || String(e)).slice(0, 120)), notes: [] };
      if (attempt === 0) continue;
      throw e;
    } finally {
      agent(opts.session, ["close"]);
    }
  }
  return last;
}

async function runRescore(opts, input, runner) {
  if (!Array.isArray(input.results)) throw new Error("Rescore file has no results");
  const outName = opts.out.split("/").pop();
  if (/^generator-round3-(old|new)-(normal|hosted)-\d$/.test(outName)) {
    throw new Error("Refusing to overwrite published round three results; choose a new --out path");
  }
  if (opts.legacyV4 && /-v5-/.test(outName)) {
    throw new Error("Refusing to write legacy version 4 results into a version 5 file");
  }
  await checkServer(opts.base);
  const cookie = await signup(opts.base);
  const { data: context } = await api(opts.base, "/api/context", { cookie });
  if (context.runtime !== "local") {
    throw new Error(`--base must be a local server (got runtime ${context.runtime}); refusing to rescore`);
  }
  const hosted = input.method?.mode === "hosted";
  const version = opts.legacyV4 ? LEGACY_CHECKS_VERSION : CHECKS_VERSION;
  const checker = opts.legacyV4 ? "v4" : "v5";
  let doc = null;
  if (existsSync(opts.out + ".json")) {
    try {
      doc = JSON.parse(readFileSync(opts.out + ".json", "utf8"));
    } catch {
      doc = null;
    }
  }
  if (!doc || doc.checksVersion !== version || doc.method?.rescoredFrom !== opts.rescore || doc.method?.checker !== checker) {
    doc = {
      script: "scripts/eval-generator.mjs",
      name: opts.out.split("/").pop(),
      checksVersion: version,
      checks: CHECKS,
      method: {
        ...input.method,
        rescoredFrom: opts.rescore,
        checker,
        rescoredAt: nowIso(),
      },
      startedAt: nowIso(),
      updatedAt: nowIso(),
      prompts: input.prompts,
      summary: null,
      results: [],
    };
  }
  const done = new Map(doc.results.map((r) => [r.id, r]));
  const only = opts.only ? new Set(opts.only.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const promptMap = new Map();
  for (const p of PROMPTS) promptMap.set(p.id, p);
  if (input.method?.extraPromptsFile) {
    try {
      for (const p of loadPrompts(input.method.extraPromptsFile)) promptMap.set(p.id, p);
    } catch {
      /* extra prompt file is optional for rescoring */
    }
  }
  const selected = input.results.filter(
    (r) => r.html && (!only || only.has(r.id)) && !(done.has(r.id) && !opts.force),
  );
  if (!selected.length) {
    console.log(`Nothing to do: all selected results already re-scored in ${opts.out}.json (use --force to rescore again).`);
    return;
  }
  const datasets = new Map();
  const ensureDataset = async (name) => {
    if (datasets.has(name)) return datasets.get(name);
    const ds = DATASETS[name];
    if (!ds) throw new Error(`Unknown dataset ${name}`);
    const { data } = await api(opts.base, "/api/datasets", {
      method: "POST",
      cookie,
      body: { name, provider: "csv", description: ds.description, fields: ds.fields, rows: ds.rows },
    });
    const entry = { id: data.id, fields: ds.fields };
    datasets.set(name, entry);
    return entry;
  };
  const save = () => {
    doc.results = input.results.map((r) => done.get(r.id)).filter(Boolean);
    doc.summary = summarize(doc.results, input.prompts || input.results);
    doc.updatedAt = nowIso();
    doc.finishedAt = doc.results.length === input.results.length ? doc.finishedAt || nowIso() : null;
    writeOutputs(opts.out, doc);
  };
  save();
  let finished = 0;
  try {
    for (const old of selected) {
      const prompt = promptMap.get(old.id);
      let launched = null;
      let next;
      let appId = null;
      try {
        let selection = [];
        if (prompt && prompt.dataset) {
          const entry = await ensureDataset(prompt.dataset);
          selection = [{ id: entry.id, fields: entry.fields }];
        }
        const launch = await api(opts.base, "/api/apps", {
          method: "POST",
          cookie,
          body: {
            title: old.title || "Untitled app",
            html: old.html,
            selection,
            deadline: Date.now() + 7 * 86400000,
            server: "",
          },
        });
        appId = launch.data.id;
        let url = `${opts.base}/a/${launch.data.token}`;
        launched = {
          token: launch.data.token,
          version: launch.data.version ?? 0,
          state: launch.data.state ?? {},
          url,
        };
        if (hosted && old.server && old.server.trim()) {
          if (!runner) throw new Error("hosted rescore needs the local runtime runner");
          await runner.preflight(old.server);
          url = await runner.register({
            html: old.html,
            server: old.server,
            token: launch.data.token,
            base: opts.base,
            data: launch.data.data || {},
            links: launch.data.links || [],
          });
          launched.url = url;
        }
        const checked = await rescoreOne(opts, old, launched, hosted);
        const pass = ["jsError", "mainAction", "stateSaved", "stateRestored", "overflow"].every(
          (k) => checked.checks[k]?.ok === true,
        );
        next = {
          ...old,
          checks: checked.checks,
          notes: checked.notes,
          pass,
          error: null,
          checkerVersion: version,
          rescoredAt: nowIso(),
        };
      } catch (e) {
        next = {
          ...old,
          checks: {
            jsError: { ok: false, detail: "not run: " + (e.message || String(e)).slice(0, 120) },
            mainAction: { ok: false, detail: "not run" },
            stateSaved: { ok: false, detail: "not run" },
            stateRestored: { ok: false, detail: "not run" },
            overflow: { ok: false, detail: "not run" },
          },
          notes: [],
          pass: false,
          error: e.message || String(e),
          checkerVersion: version,
          rescoredAt: nowIso(),
        };
      } finally {
        if (appId) {
          try {
            await api(opts.base, `/api/apps/${appId}/close`, { method: "POST", cookie, body: {} });
          } catch {
            /* local cleanup only */
          }
        }
      }
      done.set(old.id, next);
      finished++;
      save();
      const bad = Object.entries(next.checks).filter(([, c]) => !c.ok).map(([k]) => k);
      const was = old.pass ? "pass" : "fail";
      console.log(
        `[${finished}/${selected.length}] ${old.id} was ${was}, now ${next.pass ? "pass" : "FAIL " + bad.join(",")}${next.error ? " (" + next.error.slice(0, 60) + ")" : ""}`,
      );
    }
  } finally {
    for (const ds of datasets.values()) {
      try {
        await api(opts.base, `/api/datasets/${ds.id}/remove`, { method: "POST", cookie, body: {} });
      } catch {
        /* local cleanup only */
      }
    }
  }
  doc.results = input.results.map((r) => done.get(r.id)).filter(Boolean);
  doc.summary = summarize(doc.results, input.prompts || input.results);
  doc.updatedAt = nowIso();
  doc.finishedAt = nowIso();
  writeOutputs(opts.out, doc);
  console.log(
    `Done: ${doc.summary.completed}/${doc.summary.prompts} re-scored, ${doc.summary.passedAll} passed all checks (checker version ${version}). Wrote ${opts.out}.json and ${opts.out}.md`,
  );
}

async function run(opts) {
  await checkServer(opts.base);
  if (opts.mode === "hosted") {
    await checkServer(opts.hostedBase);
    if (opts.hostedBase === opts.base) {
      throw new Error("Hosted mode needs a separate normal --base server; never launch on the hosted-instructions server");
    }
  }
  const prompts = loadPromptSets(opts);
  const only = opts.only ? new Set(opts.only.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const selected = only ? prompts.filter((p) => only.has(p.id)) : prompts;

  let doc = null;
  if (existsSync(opts.out + ".json") && !opts.force) {
    try {
      doc = JSON.parse(readFileSync(opts.out + ".json", "utf8"));
    } catch {
      doc = null;
    }
  }
  if (
    !doc ||
    doc.checksVersion !== CHECKS_VERSION ||
    doc.method?.mode !== opts.mode ||
    (opts.mode === "hosted" && !doc.method?.hostedBase)
  ) {
    doc = {
      script: "scripts/eval-generator.mjs",
      name: opts.out.split("/").pop(),
      checksVersion: CHECKS_VERSION,
      checks: CHECKS,
      method: {
        mode: opts.mode,
        base: opts.base,
        hostedBase: opts.hostedBase,
        concurrency: opts.concurrency,
        viewport: "390x844",
        session: opts.session,
        provider: "nexus",
        promptsFile: opts.prompts || "built-in 24",
        ...(opts.extraPrompts ? { extraPromptsFile: opts.extraPrompts } : {}),
      },
      startedAt: nowIso(),
      updatedAt: nowIso(),
      prompts: prompts.map((p) => ({ id: p.id, group: p.group, prompt: p.prompt })),
      summary: null,
      results: [],
    };
  }
  doc.method = {
    ...doc.method,
    mode: opts.mode,
    base: opts.base,
    hostedBase: opts.hostedBase,
    concurrency: opts.concurrency,
    viewport: "390x844",
    session: opts.session,
    promptsFile: opts.prompts || "built-in 24",
    ...(opts.extraPrompts ? { extraPromptsFile: opts.extraPrompts } : {}),
  };
  doc.prompts = prompts.map((p) => ({ id: p.id, group: p.group, prompt: p.prompt }));

  const done = new Map(doc.results.map((r) => [r.id, r]));
  // Drop stored results whose prompt text changed, so a resume cannot mix runs.
  for (const p of prompts) {
    const old = done.get(p.id);
    if (old && old.prompt !== p.prompt) done.delete(p.id);
  }
  const isFailed = (r) => !!r.error || Object.values(r.checks || {}).some((c) => !c.ok);
  const todo = selected.filter((p) => {
    const old = done.get(p.id);
    if (!old) return true;
    return opts.retryFailed && isFailed(old);
  });
  if (!todo.length) {
    console.log(`Nothing to do: all ${selected.length} selected prompts already have results in ${opts.out}.json (use --force to rerun, --retry-failed for failed prompts).`);
  } else {
    const cookie = await signup(opts.base);
    const hostedCookie = opts.mode === "hosted" ? await signup(opts.hostedBase) : "";
    const checkRuntime = async (base, auth, want, label) => {
      const { data } = await api(base, "/api/context", { cookie: auth });
      if (data.runtime !== want) {
        throw new Error(`${label} must be a ${want} server (got runtime ${data.runtime}); refusing to launch or generate`);
      }
    };
    await checkRuntime(opts.base, cookie, "local", "--base");
    if (opts.mode === "hosted") await checkRuntime(opts.hostedBase, hostedCookie, "aws", "--hosted-base");
    const datasets = new Map();
    // Create the datasets needed by this run once, in order, so two workers
    // never race to create the same one. In hosted mode each server has its
    // own copy: generation uses the hosted server, launch uses the normal one.
    for (const p of todo) {
      if (!p.dataset || datasets.has(p.dataset)) continue;
      const ds = DATASETS[p.dataset];
      if (!ds) throw new Error(`Unknown dataset ${p.dataset}`);
      const create = async (base, auth) => {
        const { data } = await api(base, "/api/datasets", {
          method: "POST",
          cookie: auth,
          body: { name: p.dataset, provider: "csv", description: ds.description, fields: ds.fields, rows: ds.rows },
        });
        return { id: data.id, fields: ds.fields };
      };
      const entry = { base: await create(opts.base, cookie) };
      if (opts.mode === "hosted") entry.hosted = await create(opts.hostedBase, hostedCookie);
      datasets.set(p.dataset, entry);
    }
    let browserChain = Promise.resolve();
    const ctx = {
      cookie,
      hostedCookie,
      runner: opts.runner,
      browserQueue: (fn) => {
        const run = browserChain.then(fn, fn);
        browserChain = run.catch(() => {});
        return run;
      },
    };
    console.log(`Running ${todo.length} of ${selected.length} prompts (${opts.concurrency} at a time) against ${opts.base}`);
    const ordered = [...todo];
    let cursor = 0;
    let finished = 0;
    const save = () => {
      doc.results = prompts.map((p) => done.get(p.id)).filter(Boolean);
      doc.summary = summarize(doc.results, prompts);
      doc.updatedAt = nowIso();
      doc.finishedAt = doc.results.length === prompts.length ? doc.finishedAt || nowIso() : null;
      writeOutputs(opts.out, doc);
    };
    save();
    const worker = async () => {
      while (cursor < ordered.length) {
        const prompt = ordered[cursor++];
        const result = await runPrompt(opts, ctx, prompt, datasets);
        done.set(prompt.id, result);
        finished++;
        save();
        const bad = Object.entries(result.checks).filter(([, c]) => !c.ok).map(([k]) => k);
        console.log(
          `[${finished}/${ordered.length}] ${prompt.id} ${result.pass ? "pass" : "FAIL " + bad.join(",")} ${fmtSec(result.wallMs)}s ${result.tokens ?? "-"} tokens ${result.error ? "(" + result.error.slice(0, 60) + ")" : ""}`,
        );
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(opts.concurrency, ordered.length) }, worker));
    } finally {
      for (const ds of datasets.values()) {
        try {
          await api(opts.base, `/api/datasets/${ds.base.id}/remove`, { method: "POST", cookie, body: {} });
        } catch {
          /* local cleanup only */
        }
        if (ds.hosted) {
          try {
            await api(opts.hostedBase, `/api/datasets/${ds.hosted.id}/remove`, {
              method: "POST",
              cookie: hostedCookie,
              body: {},
            });
          } catch {
            /* local cleanup only */
          }
        }
      }
    }
  }

  doc.results = prompts.map((p) => done.get(p.id)).filter(Boolean);
  doc.summary = summarize(doc.results, prompts);
  doc.updatedAt = nowIso();
  doc.finishedAt = doc.results.length === prompts.length ? doc.finishedAt || nowIso() : null;
  writeOutputs(opts.out, doc);
  console.log(
    `Done: ${doc.summary.completed}/${doc.summary.prompts} run, ${doc.summary.passedAll} passed all checks. Wrote ${opts.out}.json and ${opts.out}.md`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(2);
  });
}
