#!/usr/bin/env node
// Burst check for hosted Studio: N people press Generate in the same second,
// each in their own demo workspace, plus a fair-admission check where one
// crowded workspace competes with five other workspaces. The real hosted operator handler runs
// against a throwaway local AWS Emulator, and a local fake model server
// answers each Generate after about 4 seconds.
//
// The packaged Rust operator binary is still used for every route that does
// not call a model (sign up, session, workspace reads). Only the Nexus
// /api/generate call is answered by a small stand-in that forwards the prompt
// to the fake model server, so no real model call is made.
//
// Needs: node 22, aws-emulator on PATH, an operator license file
// (UNTL_LICENSE_FILE), runtime/node_modules (npm ci in runtime/) and the
// built operator binary (UNTL_OPERATOR_BIN, default
// target/aarch64-unknown-linux-musl/debug/untl).
//
// Usage: UNTL_LICENSE_FILE=/path/to/license node scripts/check-builders.mjs

import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { get as httpsGet } from "node:https";
import { chmod, copyFile, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const here = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(here, "..");
const script = fileURLToPath(import.meta.url);
const BURSTS = [1, 5, 10, 20, 30];
const MODEL_DELAY_MS = 4000;

function fail(message) {
  console.error("check-builders: " + message);
  process.exit(1);
}

if (!process.env.UNTL_LICENSE_FILE)
  fail("set UNTL_LICENSE_FILE to an operator license file");
if (!existsSync(join(checkout, "runtime/node_modules/@aws-sdk/client-dynamodb")))
  fail("run npm ci in runtime/ first (runtime/node_modules is missing)");

const realBin = resolve(
  process.env.UNTL_OPERATOR_BIN ||
    join(checkout, "target/aarch64-unknown-linux-musl/debug/untl"),
);
if (!existsSync(realBin))
  fail(
    "operator binary not found at " +
      realBin +
      " (build it with cargo build --locked --target aarch64-unknown-linux-musl or set UNTL_OPERATOR_BIN)",
  );

// Stage 1: start a throwaway AWS Emulator on a free port, then re-run this
// script with the emulator CA and endpoints in the environment (Node reads
// NODE_EXTRA_CA_CERTS only at startup).
if (!process.env.UNTL_CHECK_STAGE) {
  const probe = spawnSync("aws-emulator", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0)
    fail("aws-emulator is not on PATH");
  const tmp = await mkdtemp(join(tmpdir(), "untl-builders-"));
  const port = await new Promise((ok, no) => {
    const s = createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
  const emuLog = join(tmp, "emulator.log");
  const logFile = await open(emuLog, "w");
  const emulator = spawn(
    "aws-emulator",
    ["-p", String(port), "-t", "off", "--idle-timeout", "300"],
    { env: { ...process.env, HOME: tmp }, stdio: ["ignore", logFile.fd, logFile.fd] },
  );
  const cleanup = async () => {
    emulator.kill("SIGTERM");
    await delay(100);
    if (emulator.exitCode === null) emulator.kill("SIGKILL");
    logFile.close().catch(() => {});
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  };
  // Also clean up when the script exits early or is interrupted.
  process.on("exit", () => {
    try {
      emulator.kill("SIGKILL");
    } catch {}
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {}
  });
  const health = () =>
    new Promise((ok) => {
      const req = httpsGet(
        { host: "127.0.0.1", port, path: "/__admin/health", rejectUnauthorized: false, timeout: 500 },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => ok(res.statusCode === 200 && body.includes("ok")));
        },
      );
      req.on("error", () => ok(false));
      req.on("timeout", () => {
        req.destroy();
        ok(false);
      });
    });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    up = await health();
    if (!up) await delay(250);
  }
  if (!up) {
    console.error(await readFile(emuLog, "utf8").catch(() => ""));
    await cleanup();
    fail("aws-emulator did not start");
  }
  const home = join(tmp, ".aws", "emulator", String(port));
  const creds = await readFile(join(home, "emulator_credentials"), "utf8");
  const field = (name) =>
    creds
      .split("\n")
      .find((line) => line.trim().startsWith(name))
      ?.split("=")
      .slice(1)
      .join("=")
      .trim();
  const endpoint = `https://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const drop of ["AWS_PROFILE", "AWS_SESSION_TOKEN", "AWS_DEFAULT_REGION"])
    delete env[drop];
  Object.assign(env, {
    UNTL_CHECK_STAGE: "run",
    UNTL_CHECK_TMP: tmp,
    NODE_EXTRA_CA_CERTS: join(home, "ca.pem"),
    AWS_CA_BUNDLE: join(home, "ca.pem"),
    AWS_SHARED_CREDENTIALS_FILE: join(home, "emulator_credentials"),
    AWS_CONFIG_FILE: join(home, "config"),
    AWS_REGION: "us-east-1",
    AWS_PAGER: "",
    AWS_ENDPOINT_URL: endpoint,
    AWS_ENDPOINT_URL_DYNAMODB: endpoint,
    AWS_ENDPOINT_URL_SSM: endpoint,
    AWS_ENDPOINT_URL_LAMBDA: endpoint,
    AWS_ACCESS_KEY_ID: field("aws_access_key_id") || "emulator",
    AWS_SECRET_ACCESS_KEY: field("aws_secret_access_key") || "emulator",
    UNTL_WORKSPACES: "untl-builders-check",
    UNTL_RETIREMENTS: "untl-builders-check-retire",
    UNTL_GUEST_ORIGIN: "https://run.untl.fyi",
    UNTL_OPERATOR_BIN: realBin,
  });
  const child = spawn(process.execPath, [script, ...process.argv.slice(2)], {
    env,
    stdio: "inherit",
  });
  const code = await new Promise((ok) => child.on("exit", (c, sig) => ok(sig ? 1 : c ?? 1)));
  await cleanup();
  process.exit(code);
}

// Stage 2: run the operator against the emulator and measure each burst.
const tmp = process.env.UNTL_CHECK_TMP;
const bundle = join(tmp, "op");
await mkdir(bundle, { recursive: true });
await copyFile(join(checkout, "operator/index.js"), join(bundle, "index.js"));
await symlink(join(checkout, "runtime/node_modules"), join(bundle, "node_modules"));

const wrapper = `#!/usr/bin/env node
"use strict";
// Stand-in for the packaged Rust operator binary. Nexus Generate requests are
// sent to the local fake model server; every other request goes to the real
// operator binary unchanged.
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", async () => {
  let request = null;
  try { request = raw ? JSON.parse(raw) : null; } catch {}
  let body = null;
  try { body = request && request.body ? JSON.parse(request.body) : null; } catch {}
  if (
    args[0] === "--invoke" &&
    request &&
    request.path === "/api/generate" &&
    body &&
    body.provider === "nexus"
  ) {
    try {
      const reply = await fetch(process.env.UNTL_CHECK_MODEL_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "auto", prompt: body.prompt, messages: [{ role: "user", content: body.prompt }] }),
      });
      if (!reply.ok) throw Error("model server " + reply.status);
      const data = await reply.json();
      const html = data.choices[0].message.content;
      const title = (html.split("<title>")[1] || "").split("</title>")[0] || "Untitled app";
      const receipt = {
        source: "nexus",
        provider: "nexus",
        kind: "app",
        requested: "auto",
        model: data.model,
        tokens: data.usage.total_tokens,
        ms: data.ms,
        at: new Date().toISOString(),
      };
      const out = {
        html,
        server: "",
        title,
        tokens: receipt.tokens,
        model: data.model,
        receipt,
        attempts: 1,
      };
      process.stdout.write(JSON.stringify({ status: 200, body: JSON.stringify(out), grants: [] }));
    } catch (e) {
      process.stderr.write(String(e && e.message));
      process.exit(1);
    }
    return;
  }
  const child = spawn(process.env.UNTL_OPERATOR_BIN, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.on("error", () => process.exit(1));
  child.on("exit", (code, signal) => process.exit(signal ? 1 : code || 0));
  child.stdin.end(raw);
});
`;
await writeFile(join(bundle, "untl"), wrapper);
await chmod(join(bundle, "untl"), 0o755);

const fromBundle = createRequire(join(bundle, "index.js"));
const {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
} = fromBundle("@aws-sdk/client-dynamodb");
const { SSMClient, PutParameterCommand } = fromBundle("@aws-sdk/client-ssm");
const db = new DynamoDBClient({ endpoint: process.env.AWS_ENDPOINT_URL_DYNAMODB });
const ssm = new SSMClient({ endpoint: process.env.AWS_ENDPOINT_URL_SSM });
const table = process.env.UNTL_WORKSPACES;

async function createTable(name) {
  await db.send(
    new CreateTableCommand({
      TableName: name,
      BillingMode: "PAY_PER_REQUEST",
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
    }),
  );
  for (let i = 0; i < 100; i++) {
    const d = await db.send(new DescribeTableCommand({ TableName: name }));
    if (d.Table?.TableStatus === "ACTIVE") return;
    await delay(100);
  }
  throw Error("table did not become active: " + name);
}
await createTable(table);
await createTable(process.env.UNTL_RETIREMENTS);
const license = (await readFile(process.env.UNTL_LICENSE_FILE, "utf8")).trim();
await db.send(
  new PutItemCommand({
    TableName: table,
    Item: { id: { S: "operator-license" }, value: { S: license } },
  }),
);
const fakeKey = "untl-builders-" + randomUUID();
await ssm.send(
  new PutParameterCommand({
    Name: "/untl/nexus-key",
    Value: fakeKey,
    Type: "SecureString",
    Overwrite: true,
  }),
);

// Fake model server: records every prompt it receives and answers after about
// 4 seconds. Runs on loopback only.
const model = { records: [], inFlight: 0, maxInFlight: 0 };
const modelServer = createServer(async (req, res) => {
  let bytes = "";
  for await (const part of req) bytes += part;
  let input = {};
  try {
    input = JSON.parse(bytes);
  } catch {}
  model.records.push({ prompt: input.prompt, at: Date.now() });
  model.inFlight++;
  model.maxInFlight = Math.max(model.maxInFlight, model.inFlight);
  const started = Date.now();
  await delay(MODEL_DELAY_MS);
  model.inFlight--;
  const html =
    "<!doctype html><html><head><title>Builder checklist</title></head><body><h1>" +
    String(input.prompt || "").replace(/[<>&]/g, "") +
    "</h1></body></html>";
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model: "fake-ultrafast",
      ms: Date.now() - started,
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: html } }],
      usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
    }),
  );
});
await new Promise((ok) => modelServer.listen(0, "127.0.0.1", ok));
process.env.UNTL_CHECK_MODEL_URL =
  "http://127.0.0.1:" + modelServer.address().port + "/chat/completions";

const { handler } = fromBundle("./index.js");
const day = new Date().toISOString().slice(0, 10);
const dayKey = { id: { S: "nexus:day:" + day } };
const dayCounter = async () => {
  const item = (
    await db.send(
      new GetItemCommand({ TableName: table, Key: dayKey, ConsistentRead: true }),
    )
  ).Item;
  return Number(item?.attempts?.N || 0);
};

// Read the operator's own constants so the expectations follow the code.
const operatorSource = await readFile(join(checkout, "operator/index.js"), "utf8");
const WORKSPACE_SLOTS = Number(
  (operatorSource.match(/NEXUS_WORKSPACE_SLOTS = (\d+)/) || [])[1],
);
if (!Number.isInteger(WORKSPACE_SLOTS) || WORKSPACE_SLOTS < 1)
  fail("could not read NEXUS_WORKSPACE_SLOTS from operator/index.js");

// A clear busy reply is the operator's own 429 busy codes with a plain
// message. Anything else that is not 200, including the generic 409
// "Another change just landed" text, is an unexpected failure.
const isBusy = (r) =>
  r.status === 429 &&
  ["busy", "nexus_limit_workspace_busy"].includes(r.code) &&
  r.error.length > 0;

function account(domain = "demo.untl.fyi") {
  let cookies = [];
  return async function send(path, body) {
    const response = await handler({
      requestContext: {
        domainName: domain,
        http: { method: body ? "POST" : "GET", sourceIp: randomUUID() },
      },
      rawPath: "/api/" + path,
      cookies,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : "",
    });
    if (response.cookies) cookies = response.cookies.map((c) => c.split(";")[0]);
    const text = response.body || "";
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {}
    return { status: response.statusCode, body: parsed };
  };
}

const rows = [];
let broken = 0;
for (const n of BURSTS) {
  await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
  const builders = Array.from({ length: n }, () => account());
  const started = await Promise.all(builders.map((b) => b("demo", {})));
  if (started.some((r) => r.status !== 200)) {
    console.error("could not start demo workspaces", started.filter((r) => r.status !== 200));
    process.exit(1);
  }
  model.records = [];
  model.maxInFlight = 0;
  const prompt = (i) => `Build a checklist app for builder ${n}-${i}`;
  const begin = performance.now();
  const results = await Promise.all(
    builders.map(async (b, i) => {
      const t = performance.now();
      const r = await b("generate", {
        prompt: prompt(i),
        selection: [],
        provider: "nexus",
        model: "",
        key: "",
      });
      return { i, status: r.status, error: r.body?.error || "", code: r.body?.code || "", ms: performance.now() - t };
    }),
  );
  const wall = performance.now() - begin;
  const counter = await dayCounter();
  const finished = results.filter((r) => r.status === 200);
  const busy = results.filter(isBusy);
  const other = results.filter((r) => r.status !== 200 && !busy.includes(r));
  const delivered = new Map();
  for (const rec of model.records) delivered.set(rec.prompt, (delivered.get(rec.prompt) || 0) + 1);
  const lost = finished.filter((r) => delivered.get(prompt(r.i)) !== 1);
  const duplicate = [...delivered.entries()].filter(([, c]) => c > 1);
  // Only a request that got past the reservation can be counted: finished
  // calls plus failures that happened after reserving (a 5xx or a prompt that
  // reached the model). A pre-reservation refusal never increments the counter.
  const afterReserve = other.filter((r) => r.status >= 500 || delivered.has(prompt(r.i)));
  const expected = finished.length + afterReserve.length;
  const messages = [...new Set(busy.map((r) => `${r.status} ${r.code ? r.code + ": " : ""}${r.error}`))];
  const slowest = Math.max(...results.map((r) => r.ms));
  // A burst is exact when the daily counter equals the reservations that
  // really happened (finished plus any request that failed after reserving),
  // every finished prompt reached the model exactly once, and no request
  // failed after reserving its slot (a spent slot with a lost prompt).
  const exact =
    counter === expected &&
    lost.length === 0 &&
    duplicate.length === 0 &&
    model.records.length === finished.length;
  if (!exact || other.length > 0) broken++;
  rows.push({ n, finished: finished.length, busy: busy.length, other: other.length, slowest, wall, counter, expected, modelCalls: model.records.length, maxInFlight: model.maxInFlight, messages, exact, lost: lost.length, duplicate: duplicate.length });
  console.log(
    `N=${String(n).padStart(2)} finished=${finished.length} busy=${busy.length} other=${other.length} ` +
      `slowest=${(slowest / 1000).toFixed(2)}s wall=${(wall / 1000).toFixed(2)}s ` +
      `day_counter=${counter} expected=${expected} model_calls=${model.records.length} ` +
      `max_in_flight=${model.maxInFlight} exact=${exact ? "yes" : "NO"}` +
      (messages.length ? ` busy_messages=${JSON.stringify(messages)}` : ""),
  );
  for (const r of other) console.log(`  unexpected: ${r.status} ${r.error}`);
}

// Fair admission between workspaces: one crowded signed-up workspace presses
// Generate many times in the same second while five demo workspaces each press
// once. The crowded workspace can only hold its own concurrent build slots, so
// its extra presses get one clear busy message and are not counted, and the
// other workspaces are not blocked by it. A follow-up press proves the slot is
// free again once a build finishes.
{
  await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
  process.env.UNTL_NEXUS_ACCOUNTS = "1";
  const CROWDED_PRESSES = Math.max(10, WORKSPACE_SLOTS + 5);
  const OTHERS = 5;
  const crowded = account("app.untl.fyi");
  const others = Array.from({ length: OTHERS }, () => account());
  const signedUp = await crowded("signup", {
    email: `builder-${randomUUID()}@example.test`,
    password: randomUUID(),
    name: "Builder",
  });
  if (signedUp.status !== 200) fail("could not start the crowded account workspace");
  const started = await Promise.all(others.map((o) => o("demo", {})));
  if (started.some((r) => r.status !== 200))
    fail("could not start the other workspaces");
  model.records = [];
  const press = (send, tag) => {
    const t = performance.now();
    return send("generate", {
      prompt: `Build a checklist app for ${tag}`,
      selection: [],
      provider: "nexus",
      model: "",
      key: "",
    }).then((r) => ({
      status: r.status,
      error: r.body?.error || "",
      code: r.body?.code || "",
      ms: performance.now() - t,
    }));
  };
  const begin = performance.now();
  const all = await Promise.all([
    ...Array.from({ length: CROWDED_PRESSES }, (_, i) => press(crowded, `crowded press ${i}`)),
    ...others.map((o, i) => press(o, `other builder ${i}`)),
  ]);
  const wall = performance.now() - begin;
  const crowdedResults = all.slice(0, CROWDED_PRESSES);
  const otherResults = all.slice(CROWDED_PRESSES);
  const counter = await dayCounter();
  const crowdedFinished = crowdedResults.filter((r) => r.status === 200);
  const crowdedBusy = crowdedResults.filter(
    (r) => r.code === "nexus_limit_workspace_busy" && r.error.length > 0,
  );
  const crowdedOther = crowdedResults.filter(
    (r) => r.status !== 200 && !crowdedBusy.includes(r),
  );
  const otherFinished = otherResults.filter((r) => r.status === 200);
  const otherSlowest = Math.max(...otherResults.map((r) => r.ms));
  const crowdedSlowest = Math.max(...crowdedResults.map((r) => r.ms));
  const modelCalls = model.records.length;
  const followUp = await press(crowded, "crowded follow-up");
  const followCounter = await dayCounter();
  const fair =
    crowdedFinished.length === WORKSPACE_SLOTS &&
    crowdedBusy.length === CROWDED_PRESSES - WORKSPACE_SLOTS &&
    crowdedOther.length === 0 &&
    otherFinished.length === OTHERS &&
    counter === WORKSPACE_SLOTS + OTHERS &&
    modelCalls === counter &&
    followUp.status === 200 &&
    followCounter === counter + 1;
  if (!fair) broken++;
  const busyMessage = crowdedBusy[0]?.error || "";
  console.log(
    `fair: crowded workspace ${crowdedFinished.length}/${CROWDED_PRESSES} finished, ` +
      `${crowdedBusy.length} busy (nexus_limit_workspace_busy), other workspaces ${otherFinished.length}/${OTHERS} finished, ` +
      `slowest crowded ${(crowdedSlowest / 1000).toFixed(2)}s other ${(otherSlowest / 1000).toFixed(2)}s, ` +
      `day counter ${counter} of ${WORKSPACE_SLOTS + OTHERS}, follow-up press ${followUp.status === 200 ? "finished" : followUp.status}, ` +
      `exact=${fair ? "yes" : "NO"}${busyMessage ? ` busy_message=${JSON.stringify(busyMessage)}` : ""}`,
  );
  rows.push({
    n: `${CROWDED_PRESSES} crowded + ${OTHERS} others`,
    finished: crowdedFinished.length + otherFinished.length,
    busy: crowdedBusy.length,
    other: crowdedOther.length + (OTHERS - otherFinished.length),
    slowest: Math.max(crowdedSlowest, otherSlowest),
    wall,
    counter,
    expected: WORKSPACE_SLOTS + OTHERS,
    modelCalls,
    maxInFlight: model.maxInFlight,
    messages: busyMessage ? [busyMessage] : [],
    exact: fair,
    lost: 0,
    duplicate: 0,
  });
  for (const r of crowdedOther) console.log(`  unexpected (crowded): ${r.status} ${r.error}`);
}
modelServer.close();
console.log("\n| at once | finished | busy | other | slowest | day counter | exact |");
console.log("|---|---|---|---|---|---|---|");
for (const r of rows)
  console.log(
    `| ${r.n} | ${r.finished} | ${r.busy} | ${r.other} | ${(r.slowest / 1000).toFixed(2)} s | ${r.counter} of ${r.expected} | ${r.exact ? "yes" : "NO"} |`,
  );
if (broken) {
  console.error(`\n${broken} burst(s) had a lost, double or unexpected count`);
  process.exit(1);
}
console.log("\nall bursts and the fair admission check exact: no lost or double counts, every prompt reached the model once");
process.exit(0);
