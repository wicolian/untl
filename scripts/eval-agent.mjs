#!/usr/bin/env node
// Same prompts, two builders: the one-page generator (/api/generate) and the
// project builder (/api/builds). Each app is launched on a local server and
// used as a guest in a real browser: it has to load without an error, save
// what the guest did on the server, still show it after a reload, fit a phone,
// and have no button that does nothing.
//
// Usage: node scripts/eval-agent.mjs --out DIR [--base http://127.0.0.1:4441]
//        [--builder old|agent|both] [--ids a1,a3]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATASETS, agent, agentJson, api, browserErrors, parseSnapshot, signup } from "./eval-generator.mjs";

const arg = (name, fallback = "") => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const base = arg("base", "http://127.0.0.1:4441");
const out = arg("out");
const ids = arg("ids").split(",").filter(Boolean);
const which = arg("builder", "both");
if (!out) throw Error("Give --out DIR");
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw Error("Use a local server.");
mkdirSync(out, { recursive: true });
process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS = "0";
const session = arg("session", "untl-eval-agent");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { prompts } = JSON.parse(readFileSync(new URL("./eval-agent-prompts.json", import.meta.url), "utf8"));
const cookie = await signup(base);
const call = async (path, body, timeout = 130000) =>
  (await api(base, path, { cookie, timeout, ...(body ? { method: "POST", body } : {}) })).data;

async function build(builder, prompt, selection) {
  const from = Date.now();
  if (builder === "old") {
    const made = await call("/api/generate", { prompt, selection, provider: "nexus", model: "", key: "" });
    return {
      file: made.file, html: made.html, title: made.title, steps: made.steps ?? [], ms: Date.now() - from,
      replies: made.attempts || 1, builds: 0, tokens: made.receipt.tokens, cost: made.receipt.costUsd,
      needs: made.needs ?? [], cannot: made.cannot ?? [],
    };
  }
  const { id } = await call("/api/builds", { prompt, selection });
  for (;;) {
    await wait(400);
    const now = await call("/api/builds/" + id);
    if (now.state === "running") continue;
    if (now.state !== "done") throw Error(now.error);
    const r = now.result;
    const saved = await call(`/api/projects/${r.project}/versions/${r.version.n}`);
    return {
      file: saved.file, html: saved.file, title: r.title, ms: Date.now() - from, replies: r.calls.length,
      builds: r.builds, tokens: r.receipt.tokens, cost: r.receipt.costUsd, needs: r.needs, cannot: r.cannot,
      onePage: r.onePage, log: now.steps, source: saved.source?.files,
    };
  }
}

const SKIP = /(close|cancel|delete|remove|clear|reset|filter|search|sort|all\b|sign out|dismiss|undo|back|date picker|previous|copy|mark|return)/i;
const GO = /(save|submit|vote|book|confirm|add|create|send|borrow|check ?out|sign|join|start|next|finish|post|report|review|new|log|play|reserve|lend)/i;
const value = (c, n) => {
  const name = c.name.toLowerCase();
  if (/mail/.test(name)) return "asha@example.test";
  if (/phone|mobile/.test(name)) return "07700900123";
  if (/value|amount|price|quantity|number|units|how many/.test(name) || c.role === "spinbutton") return "3";
  if (/diff/.test(name)) return "- if (seats > 8) reject()\n+ if (seats > 80) reject()";
  if (/name|member|who|contact|your/.test(name)) return "Asha Rao";
  return "Evaluation note " + n;
};
const look = () => parseSnapshot(agentJson(session, ["snapshot", "-i"]).data.snapshot || "");
const page = () => String(agentJson(session, ["snapshot"]).data.snapshot || "").replace(/ref=e\d+/g, "").replace(/ends? (in )?[^"\n]*/gi, "");

async function stored(token) {
  const records = await (await fetch(`${base}/api/share/${token}/records`)).json().catch(() => ({}));
  const share = await (await fetch(`${base}/api/share/${token}`)).json().catch(() => ({}));
  const rows = Object.values(records.pages ?? {}).flatMap((p) => p.records ?? []);
  return { count: records.count ?? rows.length, state: JSON.stringify(share.state ?? {}), rows };
}

// Use the app like a hurried guest: fill what is empty, press the main button.
async function use(token) {
  const pressed = {};
  const before = await stored(token);
  const typed = new Set();
  for (let round = 0; round < 30; round++) {
    let controls = look();
    for (const [n, c] of controls.entries()) {
      if (!["textbox", "spinbutton"].includes(c.role) || c.disabled) continue;
      if (/month|day\b|year|search|filter|limit/i.test(c.name) || /: \S/.test(c.rest)) continue;
      const text = value(c, n);
      if (agent(session, ["fill", "@" + c.ref, text]).ok) typed.add(text);
    }
    const box = controls.find((c) => c.role === "combobox" && !c.disabled && /: (choose|select|pick)|: *$|^ \[[^:]*$/i.test(c.rest));
    if (box && !(pressed["box " + box.name] > 1)) {
      pressed["box " + box.name] = (pressed["box " + box.name] ?? 0) + 1;
      agent(session, ["click", "@" + box.ref]);
      await wait(300);
      const option = look().find((c) => c.role === "option" && !c.disabled);
      if (option) agent(session, ["click", "@" + option.ref]);
      await wait(300);
    }
    controls = look();
    const open = controls.filter((c) => ["button", "radio"].includes(c.role) && !c.disabled && !SKIP.test(c.name));
    // Later buttons first: a dialog's own button comes after the page behind it.
    const best = open
      .map((c, i) => ({ c, score: (GO.test(c.name) ? 10 : 0) - 6 * (pressed[c.name] ?? 0) + i / 100 }))
      .sort((a, b) => b.score - a.score)[0]?.c;
    if (!best) break;
    pressed[best.name] = (pressed[best.name] ?? 0) + 1;
    agent(session, ["click", "@" + best.ref]);
    await wait(900);
    const now = await stored(token);
    if (now.count > before.count || now.state !== before.state)
      return { saved: true, how: Object.keys(pressed).join(" > ").slice(0, 160), typed: [...typed], now };
  }
  return { saved: false, how: Object.keys(pressed).join(" > ").slice(0, 160), typed: [...typed], now: await stored(token) };
}

// Press each button once on a fresh page. One that changes nothing is listed.
async function idle(url) {
  const dead = [];
  agent(session, ["open", url]);
  await wait(1500);
  const names = [...new Set(look().filter((c) => c.role === "button" && !c.disabled && c.name).map((c) => c.name))].slice(0, 12);
  for (const name of names) {
    agent(session, ["reload"]);
    await wait(1200);
    const c = look().find((x) => x.role === "button" && x.name === name && !x.disabled);
    if (!c) continue;
    const before = page();
    agent(session, ["click", "@" + c.ref]);
    await wait(700);
    if (page() === before) dead.push(name);
  }
  return dead;
}

const datasets = {};
for (const prompt of prompts) {
  if (ids.length && !ids.includes(prompt.id)) continue;
  let selection = [];
  if (prompt.dataset) {
    const d = DATASETS[prompt.dataset];
    datasets[prompt.dataset] ??= (
      await call("/api/datasets", { name: prompt.dataset, provider: "csv", description: d.description, fields: d.fields, rows: d.rows })
    ).id;
    selection = [{ id: datasets[prompt.dataset], fields: d.fields }];
  }
  for (const builder of which === "both" ? ["old", "agent"] : [which]) {
    const key = `${prompt.id}-${builder}`;
    const row = { id: prompt.id, name: prompt.name, builder };
    try {
      const { file, html, log, source, ...made } = await build(builder, prompt.prompt, selection);
      Object.assign(row, made, { built: true, bytes: file.length });
      writeFileSync(join(out, key + ".html"), file);
      if (source) writeFileSync(join(out, key + ".json"), JSON.stringify({ source, log }, null, 1));
      const app = await call("/api/apps", { title: made.title, html: "", file, selection, deadline: Date.now() + 86400e3 });
      const url = (row.url = `${base}/a/${app.token}`);
      agent(session, ["set", "viewport", "1280", "900"]);
      agent(session, ["errors", "--clear"]);
      agent(session, ["open", url]);
      await wait(2500);
      agent(session, ["screenshot", join(out, key + "-load.png")]);
      row.renders = look().length > 1;
      const fresh = page();
      const used = await use(app.token);
      Object.assign(row, { saved: used.saved, how: used.how, records: used.now.count });
      // An AI step runs inside the request that started it: let it end first.
      await wait(6000);
      agent(session, ["reload"]);
      await wait(2500);
      const text = page();
      row.kept = used.saved && (text !== fresh || used.typed.some((t) => text.includes(t)));
      agent(session, ["screenshot", join(out, key + "-used.png")]);
      row.idle = await idle(url);
      row.errors = browserErrors(session);
      // Studio shows an error inside the app frame as one line above it.
      const shown = page().match(/App error[^"\n]*/i);
      if (shown) row.errors.push(shown[0]);
      agent(session, ["set", "viewport", "390", "844"]);
      agent(session, ["open", url]);
      await wait(2000);
      agent(session, ["screenshot", join(out, key + "-phone.png")]);
    } catch (e) {
      row.error = e.message;
    }
    writeFileSync(join(out, key + "-result.json"), JSON.stringify(row, null, 1));
    console.log(key, JSON.stringify({ ...row, url: undefined, id: undefined, builder: undefined }));
  }
}
agent(session, ["close"]);
