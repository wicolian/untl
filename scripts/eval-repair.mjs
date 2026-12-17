#!/usr/bin/env node
// Measure Fix with Nexus on broken generated apps against a LOCAL Untl server.
//
// Each case in scripts/eval-repair-cases.json names a stored generated app and
// one deterministic break. The script first launches the original and the
// broken app to prove the original passes the checks and the break fails its
// target check, then sends the broken app to POST /api/generate with repair
// true (the same request the Fix with Nexus button sends), launches the
// repaired draft and checks it at 390 px wide with agent-browser.
//
// Usage:
//   node scripts/eval-repair.mjs --base http://127.0.0.1:4421 \
//     --out docs/eval/repair-before [--cases scripts/eval-repair-cases.json]
//     [--only c01,c02] [--set first12] [--session untl-nx-scores]
//     [--validate-only] [--force]
//
// The server needs UNTL_FIREWORKS_KEY (host Nexus key) and UNTL_PLAN_LIMIT high
// enough for the run. Never pass the key here or write it to a file.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  DATASETS,
  agent,
  agentJson,
  api,
  checkApp,
  norm,
  signup,
} from "./eval-generator.mjs";

export const REPAIR_CHECKS_VERSION = 2;
export const REPAIR_CHECKS = {
  working:
    "All five generator checks pass on the repaired app: no JS error, main action works, state saved, state restored after reload, no sideways overflow at 390 px.",
  keptFeatures:
    "Every feature marker listed for the case (visible headings, controls and labels from the original app, plus attached data row values where the app uses a dataset) is still shown by the repaired app after reload.",
  targetFixed:
    "The check the break was built to fail now passes: the named generator check, or the saved state matches the original app's saved state for the same input (ids and timestamps ignored), or the expected text is shown.",
};
const STANDARD = ["jsError", "mainAction", "stateSaved", "stateRestored", "overflow"];
const VOLATILE =
  /^(id|.*Id|.*_id|ts|at|when|createdAt|updatedAt|rev|version|nonce|token|uid|uuid|timestamp|savedAt|time)$/;

const nowIso = () => new Date().toISOString();
const median = (a) =>
  a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;

function parseArgs(argv) {
  const opts = {
    base: "http://127.0.0.1:4421",
    out: "docs/eval/repair",
    cases: "scripts/eval-repair-cases.json",
    only: "",
    set: "",
    session: "untl-nx-scores",
    validateOnly: false,
    force: false,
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
    else if (a === "--cases") opts.cases = next();
    else if (a === "--only") opts.only = next();
    else if (a === "--set") opts.set = next();
    else if (a === "--session") opts.session = next();
    else if (a === "--validate-only") opts.validateOnly = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/eval-repair.mjs --base URL --out PATH [--cases FILE] [--only c01,c02] [--set first12] [--session NAME] [--validate-only] [--force]",
      );
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

function loadCases(opts) {
  const raw = JSON.parse(readFileSync(opts.cases, "utf8"));
  let list = raw.cases || raw;
  if (opts.set) list = list.filter((c) => c.set === opts.set);
  if (opts.only) {
    const want = new Set(opts.only.split(",").map((s) => s.trim()).filter(Boolean));
    list = list.filter((c) => want.has(c.id));
  }
  return list;
}

function sourceHtml(cache, file, appId) {
  if (!cache.has(file)) {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    const map = new Map();
    for (const r of doc.results || []) if (r.html) map.set(r.id, r.html);
    cache.set(file, map);
  }
  const html = cache.get(file).get(appId);
  if (!html) throw new Error(`No stored HTML for ${appId} in ${file}`);
  return html;
}

function applyBreak(html, transforms, caseId) {
  let out = html;
  for (const t of transforms || []) {
    const count = out.split(t.find).length - 1;
    if (count !== 1) {
      throw new Error(`${caseId}: break snippet occurs ${count} times, expected once`);
    }
    out = out.replace(t.find, () => t.replace);
  }
  if (out === html) throw new Error(`${caseId}: break changed nothing`);
  return out;
}

function sameValue(a, b) {
  if (typeof a === "number" && typeof b === "number") {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
}

export function sameIgnoringVolatile(a, b, path = "") {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return sameValue(a, b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => sameIgnoringVolatile(v, b[i], `${path}[${i}]`));
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (VOLATILE.test(k)) continue;
    if (!sameIgnoringVolatile(a[k], b[k], `${path}.${k}`)) return false;
  }
  return true;
}

function textOf(res) {
  return norm(`${res.afterText || ""} ${res.restoredText || ""}`).toLowerCase();
}

function featuresKept(res, features) {
  const text = norm(res.restoredText || "").toLowerCase();
  const missing = (features || []).filter((f) => !text.includes(norm(f).toLowerCase()));
  return { ok: missing.length === 0, missing };
}

const BROWSER_FAIL =
  /could not open app|CDP |app frame did not appear|browser check failed|Session with given id|agent-browser .* failed|outcome_unknown/;

function isBrowserFailure(checks) {
  const details = Object.values(checks || {}).map((c) => c.detail || "");
  return (
    details.length > 0 &&
    details.every((d) => !d || d === "ok" || BROWSER_FAIL.test(d)) &&
    details.some((d) => BROWSER_FAIL.test(d))
  );
}

function targetPasses(res, target, baseline) {
  if (!res || !res.checks) return { ok: false, detail: "not run" };
  if (target.kind === "check") {
    const c = res.checks[target.name];
    return { ok: !!c && c.ok === true, detail: c ? c.detail || "" : "missing check" };
  }
  if (target.kind === "savedMatchesOriginal") {
    const ok =
      res.finalState != null &&
      baseline.finalState != null &&
      sameIgnoringVolatile(res.finalState, baseline.finalState);
    return {
      ok,
      detail: ok ? "" : "saved state differs from the original app for the same input",
    };
  }
  if (target.kind === "textContains") {
    const ok = textOf(res).includes(norm(target.value).toLowerCase());
    return { ok, detail: ok ? "" : `page does not show "${target.value}"` };
  }
  throw new Error(`Unknown target kind ${target.kind}`);
}

function summarize(checks) {
  return Object.fromEntries(
    Object.entries(checks || {}).map(([k, v]) => [k, { ok: !!v.ok, detail: v.detail || "" }]),
  );
}

async function ensureDataset(base, cookie, name) {
  const ds = DATASETS[name];
  if (!ds) throw new Error(`Unknown dataset ${name}`);
  const { data } = await api(base, "/api/datasets", {
    method: "POST",
    cookie,
    body: { name, provider: "csv", description: ds.description, fields: ds.fields, rows: ds.rows },
  });
  return { id: data.id, fields: ds.fields };
}

async function launchAndCheck(opts, cookie, id, html, selection) {
  const { data } = await api(opts.base, "/api/apps", {
    method: "POST",
    cookie,
    body: {
      title: `Repair eval ${id}`,
      html,
      selection,
      deadline: Date.now() + 7 * 86400000,
      server: "",
    },
  });
  const url = `${opts.base}/a/${data.token}`;
  try {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        agent(opts.session, ["close"]);
        let opened = null;
        for (let openTry = 0; openTry < 3; openTry++) {
          opened = agent(opts.session, ["open", "about:blank"]);
          if (opened.ok) break;
          await new Promise((r) => setTimeout(r, 1000));
        }
        if (!opened.ok) throw new Error((opened.stderr || opened.stdout).trim().slice(0, 120));
        const cdpUrl = agentJson(opts.session, ["get", "cdp-url"]).data?.cdpUrl;
        if (!cdpUrl) throw new Error("could not read the agent-browser CDP address");
        const checked = await checkApp(opts, { id }, { token: data.token, url }, cdpUrl);
        if (attempt === 0 && isBrowserFailure(checked.checks)) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        return {
          checks: summarize(checked.checks),
          notes: checked.notes || [],
          finalState: checked.finalState ?? null,
          afterText: checked.afterText || "",
          restoredText: checked.restoredText || "",
        };
      } catch (e) {
        lastError = e;
        const msg = String(e.message || e);
        if (attempt === 0 && /Invalid response|EOF while parsing|CDP|agent-browser .* failed|Session with given id/.test(msg)) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        throw e;
      }
    }
    throw lastError;
  } finally {
    try {
      await api(opts.base, `/api/apps/${data.id}/close`, { method: "POST", cookie, body: {} });
    } catch {
      /* local cleanup only */
    }
    agent(opts.session, ["close"]);
  }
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

const cell = (s) => String(s || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const short = (s, n = 70) => {
  const t = norm(s);
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const mark = (ok, detail = "") => (ok ? "ok" : `FAIL${detail ? ": " + cell(detail) : ""}`);

function renderMarkdown(doc) {
  const lines = [];
  lines.push(`# Repair evaluation: ${doc.name || "run"}`);
  lines.push("");
  lines.push(
    `Method: ${doc.results.length} stored generated apps each broken once (${doc.method.casesFile}), launched and opened at 390 px wide with agent-browser. Before repairing, the original and the broken app are both checked. The broken app is then sent to POST /api/generate with repair true and the fault text below, through a local Untl server with Nexus Auto. The repaired draft is launched and checked the same way.`,
  );
  lines.push("");
  lines.push(`Checks (version ${doc.checksVersion}):`);
  for (const [k, v] of Object.entries(doc.checks)) lines.push(`- \`${k}\`: ${v}`);
  lines.push("");
  lines.push(
    `Summary: ${doc.summary.passed} of ${doc.summary.cases} repaired apps passed all three checks (working ${doc.summary.working}, features kept ${doc.summary.keptFeatures}, target fixed ${doc.summary.targetFixed}). Baseline originals passed all five checks in ${doc.summary.baselineOk}; breaks failed their target in ${doc.summary.brokenOk}. Repair time median ${(doc.summary.timeMs.median / 1000).toFixed(1)} s (max ${(doc.summary.timeMs.max / 1000).toFixed(1)} s), tokens total ${doc.summary.tokensTotal} over ${doc.summary.tokensReported} of ${doc.summary.cases} cases, cost total ${doc.summary.costUsd == null ? "n/a" : "$" + doc.summary.costUsd.toFixed(6)} over ${doc.summary.costReported} of ${doc.summary.cases} cases.`,
  );
  lines.push("");
  lines.push(
    "| ID | Set | App | Break | Fault | Baseline ok | Broken fails target | Working | Features kept | Target fixed | Pass | Repair (s) | Tokens | Cost (USD) | Note |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of doc.results) {
    const notes = [];
    if (r.error) notes.push(r.error);
    if (r.baseline && !r.baseline.ok) notes.push("baseline: " + r.baseline.failures.join(","));
    if (r.broken && !r.broken.failsTarget) notes.push("break did not fail target");
    if (r.featuresMissing && r.featuresMissing.length)
      notes.push("missing: " + r.featuresMissing.join(", "));
    if (r.targetDetail) notes.push(r.targetDetail);
    if (r.repairHtmlLength) notes.push(`repaired html ${r.repairHtmlLength} bytes`);
    lines.push(
      `| ${cell(r.id)} | ${cell(r.set)} | ${cell(r.app)} | ${cell(r.break)} | ${cell(short(r.fault, 60))} | ${r.baseline ? mark(r.baseline.ok, r.baseline.failures.join(",")) : "not run"} | ${r.broken ? (r.broken.failsTarget ? "yes" : "no") : "not run"} | ${r.repaired ? mark(r.repaired.working, r.repaired.workingDetail) : "not run"} | ${r.repaired ? mark(r.repaired.keptFeatures, (r.featuresMissing || []).join(", ")) : "not run"} | ${r.repaired ? mark(r.repaired.targetFixed, r.targetDetail) : "not run"} | ${r.pass ? "PASS" : "FAIL"} | ${r.repairMs == null ? "n/a" : (r.repairMs / 1000).toFixed(1)} | ${r.tokens ?? "n/a"} | ${r.costUsd == null ? "n/a" : "$" + r.costUsd.toFixed(6)} | ${cell(short(notes.join("; "), 110))} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const allCases = loadCases({ ...opts, set: "", only: "" });
  const cases = loadCases(opts);
  if (!cases.length) throw new Error("No cases selected");
  if (opts.validateOnly) opts.out = opts.out + ".validate";
  const cookie = await signup(opts.base);
  const htmlCache = new Map();
  const datasets = new Map();

  let doc = null;
  if (existsSync(opts.out + ".json") && !opts.validateOnly) {
    try {
      doc = JSON.parse(readFileSync(opts.out + ".json", "utf8"));
    } catch {
      doc = null;
    }
  }
  if (!doc || doc.checksVersion !== REPAIR_CHECKS_VERSION) {
    doc = {
      script: "scripts/eval-repair.mjs",
      name: opts.out.split("/").pop(),
      checksVersion: REPAIR_CHECKS_VERSION,
      checks: REPAIR_CHECKS,
      method: {
        base: opts.base,
        viewport: "390x844",
        session: opts.session,
        provider: "nexus",
        casesFile: opts.cases,
        validateOnly: opts.validateOnly,
      },
      startedAt: nowIso(),
      updatedAt: nowIso(),
      results: [],
    };
  }
  const done = new Map(doc.results.map((r) => [r.id, r]));

  const save = () => {
    doc.results = allCases.map((c) => done.get(c.id)).filter(Boolean);
    const results = doc.results;
    const times = results.filter((r) => r.repairMs > 0).map((r) => r.repairMs).sort((a, b) => a - b);
    const tokens = results.filter((r) => typeof r.tokens === "number").map((r) => r.tokens);
    const costs = results.filter((r) => typeof r.costUsd === "number").map((r) => r.costUsd);
    doc.summary = {
      cases: results.length,
      passed: results.filter((r) => r.pass).length,
      working: results.filter((r) => r.repaired?.working).length,
      keptFeatures: results.filter((r) => r.repaired?.keptFeatures).length,
      targetFixed: results.filter((r) => r.repaired?.targetFixed).length,
      baselineOk: results.filter((r) => r.baseline?.ok).length,
      brokenOk: results.filter((r) => r.broken?.failsTarget).length,
      timeMs: { median: median(times), max: times.length ? times[times.length - 1] : null },
      tokensTotal: tokens.reduce((a, b) => a + b, 0),
      tokensReported: tokens.length,
      costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
      costReported: costs.length,
    };
    doc.updatedAt = nowIso();
    writeOutputs(opts.out, doc);
  };

  const sameCase = (old, c) =>
    old &&
    old.app === c.app &&
    old.set === c.set &&
    old.break === c.break &&
    (!old.source || old.source === c.source) &&
    JSON.stringify(old.transforms) === JSON.stringify(c.transforms) &&
    old.fault === c.fault &&
    JSON.stringify(old.target) === JSON.stringify(c.target) &&
    JSON.stringify(old.features) === JSON.stringify(c.features) &&
    (old.dataset || "") === (c.dataset || "");
  let index = 0;
  for (const c of cases) {
    index++;
    if (!opts.force && !opts.validateOnly && done.get(c.id)?.repaired && sameCase(done.get(c.id), c)) {
      console.log(`[${index}/${cases.length}] ${c.id} already has a repair result, skipping`);
      continue;
    }
    const result = {
      id: c.id,
      set: c.set,
      app: c.app,
      break: c.break,
      fault: c.fault,
      transforms: c.transforms,
      target: c.target,
      features: c.features,
      dataset: c.dataset || "",
      baseline: null,
      broken: null,
      repaired: null,
      repairMs: null,
      tokens: null,
      costUsd: null,
      error: null,
      featuresMissing: [],
      targetDetail: "",
      pass: false,
      at: nowIso(),
    };
    try {
      const original = sourceHtml(htmlCache, c.source, c.app);
      const brokenHtml = applyBreak(original, c.transforms, c.id);
      let selection = [];
      if (c.dataset) {
        if (!datasets.has(c.dataset)) datasets.set(c.dataset, await ensureDataset(opts.base, cookie, c.dataset));
        const ds = datasets.get(c.dataset);
        selection = [{ id: ds.id, fields: ds.fields }];
      }

      // 1. Baseline original: must pass every generator check and show every feature marker.
      const baseline = await launchAndCheck(opts, cookie, `${c.id}-original`, original, selection);
      const baselineFailures = STANDARD.filter((k) => !baseline.checks[k]?.ok);
      const baseFeatures = featuresKept(baseline, c.features);
      if (!baseFeatures.ok) baselineFailures.push("features: " + baseFeatures.missing.join(","));
      result.baseline = { ok: baselineFailures.length === 0, failures: baselineFailures };
      result.baselineState = baseline.finalState;

      // 2. Broken app: must fail its target check.
      const broken = await launchAndCheck(opts, cookie, `${c.id}-broken`, brokenHtml, selection);
      const brokenBrowserFailure = isBrowserFailure(broken.checks);
      const brokenTarget = brokenBrowserFailure
        ? { ok: false, detail: "browser check failed, not a valid break result" }
        : targetPasses(broken, c.target, baseline);
      result.broken = {
        failsTarget: !brokenBrowserFailure && !brokenTarget.ok,
        targetDetail: brokenTarget.detail,
        browserFailure: brokenBrowserFailure,
        checks: Object.fromEntries(STANDARD.map((k) => [k, broken.checks[k]?.ok])),
      };
      if (opts.validateOnly) {
        console.log(
          `[${index}/${cases.length}] ${c.id} ${c.app} baseline ${result.baseline.ok ? "ok" : "FAIL " + baselineFailures.join(",")} broken fails target: ${result.broken.failsTarget ? "yes" : "NO"}`,
        );
        done.set(c.id, result);
        save();
        continue;
      }

      // 3. Repair through the same request Fix with Nexus sends.
      const started = Date.now();
      let data;
      try {
        ({ data } = await api(opts.base, "/api/generate", {
          method: "POST",
          cookie,
          timeout: 125000,
          body: {
            selection: [],
            prompt: c.fault,
            previous: brokenHtml,
            repair: true,
            provider: "nexus",
            model: "",
            key: "",
          },
        }));
      } catch (e) {
        result.repairMs = Date.now() - started;
        result.error = e.message || String(e);
        throw new Error(`repair request failed: ${result.error}`);
      }
      result.repairMs = Date.now() - started;
      result.tokens = data.tokens ?? data.receipt?.tokens ?? null;
      result.costUsd = data.receipt?.costUsd ?? null;
      result.repairHtmlLength = (data.html || "").length;
      result.repairedHtml = data.html || "";
      if (!data.html) throw new Error("repair returned no HTML");

      // 4. Check the repaired app.
      const repaired = await launchAndCheck(opts, cookie, `${c.id}-repaired`, data.html, selection);
      const workingFailures = STANDARD.filter((k) => !repaired.checks[k]?.ok);
      const features = featuresKept(repaired, c.features);
      const target = targetPasses(repaired, c.target, baseline);
      result.featuresMissing = features.missing;
      result.targetDetail = target.detail;
      result.repaired = {
        working: workingFailures.length === 0,
        workingDetail: workingFailures
          .map((k) => `${k}${repaired.checks[k]?.detail ? " (" + repaired.checks[k].detail + ")" : ""}`)
          .join(", "),
        keptFeatures: features.ok,
        targetFixed: target.ok,
        checks: repaired.checks,
        finalState: repaired.finalState,
      };
      result.pass =
        result.baseline.ok &&
        result.broken.failsTarget &&
        result.repaired.working &&
        result.repaired.keptFeatures &&
        result.repaired.targetFixed;
      done.set(c.id, result);
      save();
      console.log(
        `[${index}/${cases.length}] ${c.id} ${c.app} ${result.pass ? "PASS" : "FAIL"} working=${result.repaired.working} features=${result.repaired.keptFeatures} target=${result.repaired.targetFixed} ${(result.repairMs / 1000).toFixed(1)}s ${result.tokens ?? "-"} tokens`,
      );
    } catch (e) {
      result.error = result.error || e.message || String(e);
      result.pass = false;
      done.set(c.id, result);
      save();
      console.log(`[${index}/${cases.length}] ${c.id} ${c.app} ERROR ${result.error.slice(0, 100)}`);
    }
  }

  // Remove the local datasets created for this run.
  for (const [name, ds] of datasets) {
    try {
      await api(opts.base, `/api/datasets/${ds.id}/remove`, { method: "POST", cookie, body: {} });
    } catch {
      /* local cleanup only */
    }
    void name;
  }
  save();
  const s = doc.summary;
  console.log(
    `Done: ${s.passed}/${s.cases} passed (working ${s.working}, features kept ${s.keptFeatures}, target fixed ${s.targetFixed}). Wrote ${opts.out}.json and ${opts.out}.md`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(2);
  });
}
