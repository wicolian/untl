#!/usr/bin/env node
// Small load test for docs/self-host.md "High availability": opening an app and
// calling an action, against one or more Untl servers that share storage.
//
//   cargo test write_loadtest_app_file -- --ignored      # writes target/loadtest-app.txt
//   node scripts/loadtest-ha.mjs http://127.0.0.1:4401 [http://127.0.0.1:4402 ...]
//
// Env: SECONDS_PER_PHASE (default 20), CONCURRENCY (default 16), APPS (default 60).
// Untl limits each app to 300 table reads and 120 function calls per 10 seconds,
// so the load is spread over APPS apps, as many people's apps would be.
// The first server gets the sign-up and the app; requests then go round-robin
// to every server (a load balancer without sticky sessions, the hardest case).
import { readFileSync } from "node:fs";

const servers = process.argv.slice(2);
if (!servers.length) {
  console.error("usage: node scripts/loadtest-ha.mjs URL [URL...]");
  process.exit(2);
}
const seconds = Number(process.env.SECONDS_PER_PHASE || 20);
const concurrency = Number(process.env.CONCURRENCY || 16);
const appCount = Number(process.env.APPS || 60);
const file = readFileSync("target/loadtest-app.txt", "utf8");

async function call(base, path, body, cookie = "") {
  const url = new URL(path, base);
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      origin: url.origin,
      cookie,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, cookie: res.headers.get("set-cookie") || "" };
}

async function setup() {
  const name = `load${Date.now()}`;
  const signup = await call(servers[0], "/api/signup", {
    name,
    email: `${name}@example.test`,
    password: "load-test-password",
  });
  if (signup.status !== 200) throw new Error(`signup ${signup.status} ${signup.text}`);
  const cookie = signup.cookie.split(";")[0];
  const apps = [];
  for (let k = 0; k < appCount; k++) {
    const app = await call(
      servers[0],
      "/api/apps",
      { title: `Deal room ${k}`, html: file, file, selection: [], deadline: Date.now() + 3_600_000 },
      cookie,
    );
    if (app.status !== 200) throw new Error(`launch ${app.status} ${app.text}`);
    const { token } = JSON.parse(app.text);
    const note = await call(servers[0], `/api/share/${token}/fn/add_note`, { input: { text: "first" } });
    if (note.status !== 200) throw new Error(`add_note ${note.status} ${note.text}`);
    apps.push({ token, note: JSON.parse(note.text).output.id });
  }
  return apps;
}

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function phase(label, op) {
  const times = [];
  const statuses = {};
  let errors = 0;
  let n = 0;
  const end = Date.now() + seconds * 1000;
  async function worker() {
    while (Date.now() < end) {
      const base = servers[n++ % servers.length];
      const t = performance.now();
      try {
        const status = await op(base);
        statuses[status] = (statuses[status] || 0) + 1;
        if (status !== 200) errors++;
      } catch (e) {
        errors++;
        const code = `thrown:${e.cause?.code || e.name}`;
        statuses[code] = (statuses[code] || 0) + 1;
      }
      times.push(performance.now() - t);
    }
  }
  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsed = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const row = {
    phase: label,
    servers: servers.length,
    concurrency,
    requests: times.length,
    errors,
    rps: Math.round(times.length / elapsed),
    p50_ms: Math.round(pct(times, 50)),
    p95_ms: Math.round(pct(times, 95)),
    p99_ms: Math.round(pct(times, 99)),
    statuses,
  };
  console.log(JSON.stringify(row));
  return row;
}

const apps = await setup();
let pick = 0;
const nextApp = () => apps[pick++ % apps.length];
// Open an app: what a guest's browser loads for a shared app (the app, then its rows).
await phase("open app", async (base) => {
  const { token } = nextApp();
  const a = await call(base, `/api/share/${token}`);
  const b = await call(base, `/api/share/${token}/tables/notes`);
  const bad = a.status !== 200 ? a : b;
  if (bad.status !== 200 && !globalThis.shownOpen) {
    globalThis.shownOpen = true;
    console.error(a.status === 200 ? "rows" : "app", bad.status, bad.text.slice(0, 200));
  }
  return bad.status;
});
// Call an action: a server function that changes a row (runs the function sandbox, then writes).
let i = 0;
await phase("call action", async (base) => {
  const { token, note } = nextApp();
  const r = await call(base, `/api/share/${token}/fn/touch`, { input: { id: note, text: `v${i++}` } });
  if (r.status !== 200 && !globalThis.shown) {
    globalThis.shown = true;
    console.error(r.status, r.text.slice(0, 200));
  }
  return r.status;
});
