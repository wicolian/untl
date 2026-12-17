#!/usr/bin/env node
// Measure one job repeated ten times: generated each time with Nexus Auto, and
// reused as a saved skill. Runs against a LOCAL Untl server. No browser is
// used: time is wall time measured in this script around the API calls that
// give a launched app link and one guest submission (generate + launch +
// submit, or fetch saved skill + launch + submit).
//
// Usage:
//   node scripts/benchmark-reuse.mjs --base http://127.0.0.1:4421 \
//     --out docs/eval/reuse-benchmark [--repeats 10]
//
// The server needs UNTL_FIREWORKS_KEY (host Nexus key) and UNTL_PLAN_LIMIT high
// enough for the run. Never pass the key here or write it to a file.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

async function api(base, path, { cookie, method = "GET", body, timeout = 15000 } = {}) {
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

async function signup(base) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `bench-${stamp}@example.test`;
  const password = `bench-${stamp}-pass`;
  const { res } = await api(base, "/api/signup", {
    method: "POST",
    body: { name: "Reuse benchmark", email, password },
  });
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  const pair = cookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("untl_session="));
  if (!pair) throw new Error("Signup did not return a session cookie");
  return pair;
}

const DEFAULT_PROMPT =
  "Make a volunteer sign-up sheet for a beach cleanup on Saturday. Collect name, email and a shift choice of morning or afternoon. Show the list of everyone who signed up and let people remove their own entry.";

const median = (a) =>
  a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;

function parseArgs(argv) {
  const opts = {
    base: "http://127.0.0.1:4421",
    out: "docs/eval/reuse-benchmark",
    repeats: 10,
    prompt: DEFAULT_PROMPT,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === "--base") opts.base = next().replace(/\/+$/, "");
    else if (a === "--out") opts.out = next();
    else if (a === "--repeats") {
      const n = Number(next());
      if (!Number.isFinite(n) || n < 1) throw new Error("--repeats must be a whole number of 1 or more");
      opts.repeats = Math.floor(n);
    }
    else if (a === "--prompt") opts.prompt = next();
    else if (a === "--help" || a === "-h") {
      console.log("Usage: node scripts/benchmark-reuse.mjs --base URL --out PATH [--repeats 10] [--prompt TEXT]");
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  const url = new URL(opts.base);
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname)) {
    throw new Error(`--base must be a local loopback server, not ${url.hostname}`);
  }
  return opts;
}

async function launch(base, cookie, html, title) {
  const { data } = await api(base, "/api/apps", {
    method: "POST",
    cookie,
    body: {
      title: title || "Reuse benchmark",
      html,
      selection: [],
      deadline: Date.now() + 7 * 86400000,
      server: "",
    },
  });
  return data;
}

// One participant submission through the launched app's share link. Both arms
// run the same submission so the comparison includes the same participant work.
async function submitOnce(base, launched) {
  const t0 = performance.now();
  const { data } = await api(base, `/api/share/${launched.token}`, {
    method: "POST",
    body: { version: 0, state: { benchmark: { name: "Bench Guest", choice: "morning" } } },
  });
  if (!data || data.version !== 1) throw new Error("Guest submission was not accepted");
  return performance.now() - t0;
}

async function closeApp(base, cookie, id) {
  if (!id) return;
  try {
    await api(base, `/api/apps/${id}/close`, { method: "POST", cookie, body: {} });
  } catch (e) {
    console.error(`warning: could not close app ${id}: ${e.message || e}`);
  }
}

function stats(rows, field) {
  const values = rows.map((r) => r[field]).filter((v) => typeof v === "number");
  if (!values.length) return { median: null, max: null, total: null };
  return {
    median: median([...values].sort((a, b) => a - b)),
    max: Math.max(...values),
    total: values.reduce((a, b) => a + b, 0),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cookie = await signup(opts.base);
  const startedAt = new Date().toISOString();

  // A. Generated each time: generate a new app and launch it, repeated.
  const generated = [];
  let skillSource = null;
  for (let i = 0; i < opts.repeats; i++) {
    const t0 = performance.now();
    const { data } = await api(opts.base, "/api/generate", {
      method: "POST",
      cookie,
      timeout: 125000,
      body: { selection: [], prompt: opts.prompt, provider: "nexus", model: "", key: "" },
    });
    if (!data.html) throw new Error(`Generation ${i + 1} returned no HTML`);
    if (data.server && String(data.server).trim()) {
      throw new Error("Generation returned a server action; this local benchmark only measures single-HTML apps");
    }
    if (!skillSource) skillSource = data;
    let launched = null;
    let ms;
    let participantMs = 0;
    try {
      launched = await launch(opts.base, cookie, data.html, data.title);
      participantMs = await submitOnce(opts.base, launched);
      ms = performance.now() - t0;
    } finally {
      if (launched) await closeApp(opts.base, cookie, launched.id);
    }
    generated.push({
      repeat: i + 1,
      ms: Math.round(ms),
      tokens: data.tokens ?? data.receipt?.tokens ?? null,
      promptTokens: data.promptTokens ?? data.receipt?.promptTokens ?? null,
      completionTokens: data.completionTokens ?? data.receipt?.completionTokens ?? null,
      costUsd: data.receipt?.costUsd ?? null,
      participantActions: 1,
      participantMs: Math.round(participantMs),
      attempts: Number.isInteger(data.attempts) ? data.attempts : data.attempts || 1,
      model: data.model || data.receipt?.model || "",
      htmlBytes: data.html.length,
      title: data.title || "",
    });
    console.log(`generated ${i + 1}/${opts.repeats}: ${(ms / 1000).toFixed(2)} s, ${generated.at(-1).tokens ?? "-"} tokens (${generated.at(-1).promptTokens ?? "-"} prompt, ${generated.at(-1).completionTokens ?? "-"} completion), $${(generated.at(-1).costUsd ?? 0).toFixed(6)}, 1 participant action ${participantMs.toFixed(0)} ms, attempts ${generated.at(-1).attempts}`);
  }

  // Save one generated app as a skill. Setup is recorded separately and is not
  // part of the reuse repeat timings.
  const skillSaveStart = performance.now();
  const { data: saved } = await api(opts.base, "/api/skills", {
    method: "POST",
    cookie,
    body: { title: "Beach cleanup sign-up", html: skillSource.html, server: "" },
  });
  const skillSaveMs = Math.round(performance.now() - skillSaveStart);

  // B. Reused as a saved skill: fetch the saved skill and launch it, repeated.
  const reused = [];
  try {
    for (let i = 0; i < opts.repeats; i++) {
      const t0 = performance.now();
      const { data: skill } = await api(opts.base, `/api/skills/${saved.id}`, { cookie });
      let launched = null;
      let ms;
      let participantMs = 0;
      try {
        launched = await launch(opts.base, cookie, skill.html, skill.title);
        participantMs = await submitOnce(opts.base, launched);
        ms = performance.now() - t0;
      } finally {
        if (launched) await closeApp(opts.base, cookie, launched.id);
      }
      reused.push({
        repeat: i + 1,
        ms: Math.round(ms),
        tokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        costUsd: 0,
        participantActions: 1,
        participantMs: Math.round(participantMs),
        htmlBytes: skill.html.length,
        title: skill.title || "",
      });
      console.log(`reused ${i + 1}/${opts.repeats}: ${(ms / 1000).toFixed(2)} s, 0 tokens, $0, 1 participant action ${participantMs.toFixed(0)} ms`);
    }
  } finally {
    try {
      await api(opts.base, `/api/skills/${saved.id}/remove`, { method: "POST", cookie, body: {} });
    } catch (e) {
      console.error(`warning: could not remove skill ${saved.id}: ${e.message || e}`);
    }
  }

  const summarize = (rows) => ({
    timeMs: stats(rows, "ms"),
    tokens: stats(rows, "tokens"),
    promptTokens: stats(rows, "promptTokens"),
    completionTokens: stats(rows, "completionTokens"),
    costUsd: stats(rows, "costUsd"),
    participantActions: stats(rows, "participantActions"),
    participantMs: stats(rows, "participantMs"),
  });
  const retried = generated.filter((r) => (Number(r.attempts) || 1) > 1).length;
  const models = [...new Set(generated.map((r) => r.model).filter(Boolean))];
  const doc = {
    script: "scripts/benchmark-reuse.mjs",
    name: opts.out.split("/").pop(),
    startedAt,
    finishedAt: new Date().toISOString(),
    method: {
      base: opts.base,
      repeats: opts.repeats,
      prompt: opts.prompt,
      timed: "Wall time measured in this script with performance.now() around the HTTP calls to the local server that produce a launched app link and one guest submission: POST /api/generate, POST /api/apps, POST /api/share/{token} for generated, GET /api/skills/{id}, POST /api/apps, POST /api/share/{token} for reused. Includes local HTTP and JSON overhead, not server-side time. participantMs is the time around the single POST /api/share/{token} call only; participantActions is 1 per run in both arms.",
      notTimed: "Closing each app after the timed window. Saving the skill once before the reuse repeats is recorded separately as skillSaveMs.",
      provider: "nexus",
    },
    skillSaveMs,
    generated: { summary: { ...summarize(generated), retried, models }, rows: generated },
    reused: { summary: summarize(reused), rows: reused },
  };
  mkdirSync(dirname(opts.out), { recursive: true });
  const tmp = opts.out + ".json.tmp";
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n");
  renameSync(tmp, opts.out + ".json");
  console.log(`Wrote ${opts.out}.json`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(2);
});
