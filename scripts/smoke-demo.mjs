#!/usr/bin/env node
// Demo smoke test: runs the judge path against an Untl server through the HTTP API.
// Usage: node scripts/smoke-demo.mjs [base-url]   (default https://demo.untl.fyi)
// Uses one Nexus Auto generation on the target server. No dependencies.

const base = (process.argv[2] || "https://demo.untl.fyi").replace(/\/+$/, "");
const PROMPT =
  "Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal.";
let cookie = "";

function elapsed(started) {
  return ((Date.now() - started) / 1000).toFixed(2) + " s";
}

function detail(error) {
  if (!(error instanceof Error)) return String(error);
  const code = error.cause && typeof error.cause.code === "string" ? ` (${error.cause.code})` : "";
  return error.message + code;
}

async function step(label, fn) {
  const started = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${label} · ${elapsed(started)}${note ? " · " + note : ""}`);
  } catch (error) {
    console.log(`FAIL ${label} · ${elapsed(started)} · ${detail(error)}`);
    process.exit(1);
  }
}

async function call(url, { method = "GET", body, headers = {}, timeout = 30000 } = {}) {
  const sameOrigin = new URL(url).origin === new URL(base).origin;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(cookie && sameOrigin ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new Error(`request failed: ${detail(error)}`);
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON, for example the participant HTML page.
  }
  return { status: response.status, data, text, headers: response.headers };
}

function expect(response, status, what) {
  if (response.status !== status) {
    const reason =
      (response.data && typeof response.data.error === "string" && response.data.error) ||
      response.text.replace(/\s+/g, " ").slice(0, 120) ||
      "no body";
    throw new Error(`${what} returned ${response.status}, expected ${status}: ${reason}`);
  }
  return response.data;
}

let draft;
let app;
let token;
let participantOrigin;

await step("Start demo workspace", async () => {
  const response = await call(base + "/api/demo", { method: "POST", body: {} });
  const state = expect(response, 200, "POST /api/demo");
  if (!state || typeof state !== "object") throw new Error("unexpected response");
  const cookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const session = cookies.find((value) => /untl_session=/.test(value));
  if (!session) throw new Error("no session cookie returned");
  cookie = session.split(";")[0];
  return "";
});

await step("Generate with Nexus Auto", async () => {
  const response = await call(base + "/api/generate", {
    method: "POST",
    timeout: 110000,
    body: {
      prompt: PROMPT,
      components: false,
      previous: "",
      previousServer: "",
      selection: [],
      repair: false,
      provider: "nexus",
      model: "",
      key: "",
    },
  });
  const data = expect(response, 200, "POST /api/generate");
  if (typeof data.title !== "string" || !data.title.trim()) throw new Error("missing title");
  if (typeof data.html !== "string" || !/^<!doctype html/i.test(data.html.trim()))
    throw new Error("missing html document");
  const receipt = data.receipt;
  if (!receipt || typeof receipt !== "object") throw new Error("missing receipt");
  const fields = [
    "source",
    "provider",
    "kind",
    "requested",
    "model",
    "promptTokens",
    "completionTokens",
    "tokens",
    "ms",
    "ultrafast",
    "at",
  ];
  for (const field of fields)
    if (!(field in receipt)) throw new Error(`receipt missing ${field}`);
  if (receipt.source !== "nexus") throw new Error(`receipt source is ${receipt.source}`);
  if (receipt.provider !== "nexus") throw new Error(`receipt provider is ${receipt.provider}`);
  if (receipt.kind !== "app") throw new Error(`receipt kind is ${receipt.kind}`);
  if (receipt.requested !== "auto") throw new Error(`receipt requested is ${receipt.requested}`);
  if (typeof receipt.model !== "string" || !receipt.model.trim())
    throw new Error("receipt model is empty");
  for (const field of ["promptTokens", "completionTokens", "tokens", "ms", "at"]) {
    if (!Number.isInteger(receipt[field]) || receipt[field] < 0)
      throw new Error(`receipt ${field} is not a count`);
  }
  if (receipt.tokens <= 0) throw new Error("receipt tokens is zero");
  if (typeof receipt.ultrafast !== "boolean") throw new Error("receipt ultrafast is not boolean");
  if ("costUsd" in receipt) {
    const cost = receipt.costUsd;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0)
      throw new Error("receipt costUsd is invalid");
  }
  draft = data;
  const cost =
    typeof receipt.costUsd === "number"
      ? `, ${receipt.costUsd > 0 ? "$" + receipt.costUsd.toPrecision(6) : "$0.00"}`
      : "";
  return `${receipt.model}, ${receipt.tokens} tokens${cost}`;
});

await step("Launch with an end time", async () => {
  const deadline = Date.now() + 15 * 60 * 1000;
  const response = await call(base + "/api/apps", {
    method: "POST",
    body: {
      title: draft.title,
      html: draft.html,
      server: draft.server || "",
      selection: [],
      deadline,
    },
  });
  const data = expect(response, 200, "POST /api/apps");
  if (typeof data.id !== "string" || !data.id) throw new Error("missing app id");
  if (typeof data.token !== "string" || !data.token) throw new Error("missing participant token");
  if (data.deadline !== deadline) throw new Error("end time was not saved");
  app = data;
  token = data.token;
  participantOrigin = (data.guestOrigin || base).replace(/\/+$/, "");
  return `ends ${new Date(data.deadline).toISOString()}`;
});

await step("Submit once as a participant", async () => {
  const link = `${participantOrigin}/api/share/${token}`;
  const current = expect(await call(link), 200, "GET participant app");
  if (current.closedAt) throw new Error("app is already closed");
  const before = current.version;
  let after;
  if (current.serverEnabled) {
    const response = await call(link + "/action", {
      method: "POST",
      body: { input: { goal: "Write for 15 minutes" }, version: before },
    });
    after = expect(response, 200, "POST participant action");
  } else {
    const response = await call(link, {
      method: "POST",
      body: { state: { ...(current.state || {}), goal: "Write for 15 minutes" }, version: before },
    });
    after = expect(response, 200, "POST participant save");
  }
  if (!Number.isInteger(after.version) || after.version <= before)
    throw new Error("saved version did not advance");
  const saved = expect(await call(link), 200, "GET participant app after submit");
  if (saved.version !== after.version) throw new Error("saved version was not returned");
  if (!saved.serverEnabled && saved.state && saved.state.goal !== "Write for 15 minutes")
    throw new Error("saved state was not returned");
  return `version ${before} to ${after.version}`;
});

await step("Close the app", async () => {
  const response = await call(`${base}/api/apps/${app.id}/close`, {
    method: "POST",
    body: {},
  });
  const data = expect(response, 200, "POST /api/apps/{id}/close");
  if (!data.closedAt) throw new Error("app was not marked closed");
  return "";
});

await step("Participant link says closed", async () => {
  const api = await call(`${participantOrigin}/api/share/${token}`);
  if (api.status !== 410)
    throw new Error(`participant API returned ${api.status}, expected 410`);
  const message =
    (api.data && typeof api.data.error === "string" && api.data.error) || api.text;
  if (!/closed/i.test(message)) throw new Error(`participant API does not say closed: ${message}`);
  const page = await call(`${participantOrigin}/a/${token}`, {
    headers: { Accept: "text/html" },
  });
  if (participantOrigin !== base) {
    if (page.status !== 410)
      throw new Error(`participant link returned ${page.status}, expected 410`);
    if (!/closed/i.test(page.text))
      throw new Error("participant link page does not say closed");
  } else if (![200, 410].includes(page.status)) {
    throw new Error(`participant link returned ${page.status}`);
  }
  return "";
});

console.log("Demo smoke test passed.");
