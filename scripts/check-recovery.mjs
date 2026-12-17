#!/usr/bin/env node
// Local recovery check for the self-hosted operator. It proves, on loopback
// only and without touching any hosted server:
//   1. fresh install from a clean clone, following docs/run-locally.md
//   2. signed start: a tampered license stops startup, a valid one starts
//   3. health checks: GET /api/health and GET /
//   4. data flow: sign up, save an app, guest link reads and writes
//   5. guest link revoked while the operator is down stays revoked
//   6. database backup and restore keep sessions, apps and state
//   7. spent allowance on the hosted operator handler against a throwaway
//      local AWS Emulator (5 demo calls reserved and counted, then 429)
//   8. rollback to the previous build with the same data, then forward again
//
// Needs: node 22, git, npm, cargo (Rust edition 2024),
// aws-emulator on PATH, and a signed operator license in UNTL_LICENSE_FILE.
// Set UNTL_PREVIOUS_REF to the build to roll back to (default HEAD~1).
// Set CARGO_TARGET_DIR to reuse one build folder between runs.
//
// Usage: UNTL_LICENSE_FILE=/path/to/operator.license node scripts/check-recovery.mjs

import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { get as httpsGet } from "node:https";
import { open, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const here = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(here, "..");
if (!process.env.UNTL_LICENSE_FILE) fail("set UNTL_LICENSE_FILE to an operator license file");
const licenseFile = resolve(process.env.UNTL_LICENSE_FILE);
const previousRef = process.env.UNTL_PREVIOUS_REF || "HEAD~1";
const targetDir = process.env.CARGO_TARGET_DIR
  ? resolve(process.env.CARGO_TARGET_DIR)
  : null;

function fail(message) {
  console.error("check-recovery: " + message);
  process.exit(1);
}
function expect(ok, message) {
  if (!ok) throw Error(message);
}
function run(cmd, args, cwd, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error((r.stdout || "").slice(-1500));
    console.error((r.stderr || "").slice(-1500));
    throw Error(`${cmd} ${args.join(" ")} failed in ${cwd}`);
  }
  return r.stdout;
}
const git = (args, cwd) => run("git", args, cwd).trim();
const seconds = (ms) => (ms / 1000).toFixed(2) + "s";

const tmp = await mkdtemp(join(tmpdir(), "untl-recovery-"));
// The operator currently running, if any, so an early exit never leaves an
// orphan holding the database and port.
let running = null;
process.on("exit", () => {
  try {
    if (running) running.kill("SIGKILL");
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => process.exit(signal === "SIGINT" ? 130 : 143));
}

// Phase A: fresh install from a clean clone, following docs/run-locally.md.
const app = join(tmp, "app");
const headSha = git(["rev-parse", "HEAD"], checkout);
const installStart = performance.now();
git(["clone", "--quiet", "--no-hardlinks", checkout, app], tmp);
git(["checkout", "--quiet", headSha], app);
let buildEnv = { ...process.env };
if (targetDir) buildEnv.CARGO_TARGET_DIR = targetDir;
const webStart = performance.now();
run("npm", ["ci", "--no-audit", "--no-fund"], join(app, "web"), buildEnv);
run("npm", ["run", "build"], join(app, "web"), buildEnv);
const webMs = performance.now() - webStart;
run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], join(app, "runtime"), buildEnv);
const cargoStart = performance.now();
run("cargo", ["build", "--locked"], app, buildEnv);
const cargoMs = performance.now() - cargoStart;
const binPath = join(targetDir || join(app, "target"), "debug", "untl");
const currentBin = join(tmp, "untl-current");
await copyFile(binPath, currentBin);
// Previous build for the rollback check.
const prevSha = git(["rev-parse", previousRef], app);
const prevStart = performance.now();
git(["checkout", "--quiet", prevSha], app);
run("cargo", ["build", "--locked"], app, buildEnv);
const prevMs = performance.now() - prevStart;
const prevBin = join(tmp, "untl-prev");
await copyFile(binPath, prevBin);
git(["checkout", "--quiet", headSha], app);
const installMs = performance.now() - installStart;
console.log(
  `fresh install from clean clone (${headSha.slice(0, 7)}): web npm ci + build ${seconds(webMs)}, ` +
    `cargo build ${seconds(cargoMs)}, previous build ${prevSha.slice(0, 7)} ${seconds(prevMs)}, total ${seconds(installMs)}`,
);

// Phase B: recovery checks, loopback only.
const recoveryStart = performance.now();
const checks = [];
const check = (name, detail) => {
  checks.push({ name, detail });
  console.log(`ok ${name}: ${detail}`);
};

async function freePort() {
  return new Promise((ok, no) => {
    const s = createHttpServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
}

function spawnOperator(bin, db, port, license) {
  const logFile = join(tmp, "operator-" + port + ".log");
  return open(logFile, "w").then((log) => {
    const child = spawn(bin, [], {
      cwd: app,
      env: {
        ...process.env,
        UNTL_ADDR: `127.0.0.1:${port}`,
        UNTL_DB: db,
        UNTL_LICENSE_FILE: license,
        UNTL_FIREWORKS_KEY: "",
      },
      stdio: ["ignore", log.fd, log.fd],
    });
    child.logFile = logFile;
    child.logFd = log;
    running = child;
    return child;
  });
}
async function stopOperator(child) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) {
    if (running === child) running = null;
    child.logFd.close().catch(() => {});
    return;
  }
  child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((ok) => child.once("exit", () => ok(true))),
    delay(4000).then(() => false),
  ]);
  if (!exited) {
    child.kill("SIGKILL");
    await Promise.race([
      new Promise((ok) => child.once("exit", ok)),
      delay(1000),
    ]);
  }
  if (running === child) running = null;
  child.logFd.close().catch(() => {});
}
// Wait until the operator answers. The current build answers GET /api/health
// with {"ok":true}; a previous build without that route is up when GET /
// serves the web app, so the rollback check can wait for either.
async function waitUp(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.status === 200) {
        const body = await r.json();
        if (body.ok === true) return "health";
      }
      const page = await fetch(`http://127.0.0.1:${port}/`);
      if (page.status === 200 && /<html/i.test(await page.text())) return "page";
    } catch {}
    await delay(50);
  }
  return false;
}
function client(port) {
  let cookie = "";
  return async function send(path, body, method) {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    let parsed = null;
    const text = await r.text();
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: r.status, body: parsed, text };
  };
}

const port = await freePort();
const db = join(tmp, "state.sqlite3");
const licenseText = (await readFile(licenseFile, "utf8")).trim();

// 1. Signed start: a tampered license stops startup before opening the database.
{
  const lines = licenseText.split("\n");
  lines[0] = lines[0] + " ";
  const bad = join(tmp, "tampered.license");
  await writeFile(bad, lines.join("\n"), { mode: 0o600 });
  const badDb = join(tmp, "should-not-exist.sqlite3");
  const child = await spawnOperator(currentBin, badDb, port, bad);
  const code = await Promise.race([
    new Promise((ok) => child.once("exit", (c) => ok(c))),
    delay(5000).then(() => "timeout"),
  ]);
  if (code === "timeout") await stopOperator(child);
  expect(code !== 0 && code !== "timeout", "a tampered license must stop startup");
  expect(!existsSync(badDb), "a refused license must not open or create the database");
  const up = await waitUp(port, 500);
  expect(!up, "a tampered license must not start a listener");
  check("signed start", "tampered license exits with " + code + ", no database, no listener");
}

// Valid license starts the server and answers health checks.
let operator = await spawnOperator(currentBin, db, port, licenseFile);
expect((await waitUp(port)) === "health", "operator did not start with a valid license");
{
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  const body = await health.json();
  expect(health.status === 200 && body.ok === true, "GET /api/health must return ok");
  const page = await fetch(`http://127.0.0.1:${port}/`);
  const html = await page.text();
  expect(page.status === 200 && /<html/i.test(html), "GET / must serve the web app");
  check("health checks", "GET /api/health returns 200 ok, GET / serves the web app");
}

// 2. Data: sign up, save a dataset and two apps, use one guest link.
const owner = client(port);
const email = `recovery-${randomUUID()}@example.test`;
let appA, appB;
{
  const signup = await owner("/api/signup", {
    email,
    password: randomUUID(),
    name: "Recovery",
  });
  expect(signup.status === 200, "signup failed: " + signup.status);
  const dataset = await owner("/api/datasets", {
    provider: "json",
    name: "work",
    fields: ["area", "notes"],
    rows: [{ area: "Design", notes: "Only for management" }],
  });
  expect(dataset.status === 200, "dataset failed: " + dataset.status);
  const launch = (title) =>
    owner("/api/apps", {
      selection: [{ id: dataset.body.id, fields: ["area"] }],
      deadline: Date.now() + 3600 * 1000,
      html: `<!doctype html><html><title>${title}</title><body></body></html>\n`,
      title,
    });
  const a = await launch("Staffing");
  expect(a.status === 200 && a.body.token, "launch A failed: " + a.status);
  const b = await launch("Open app");
  expect(b.status === 200 && b.body.token, "launch B failed: " + b.status);
  const guest = client(port);
  const read = await guest(`/api/share/${a.body.token}`);
  expect(read.status === 200 && read.body.data.work[0].area === "Design", "guest read failed");
  const write = await guest(`/api/share/${a.body.token}`, { version: 0, state: { seats: 5 } });
  expect(write.status === 200 && write.body.version === 1, "guest write failed");
  appA = a.body;
  appB = b.body;
  check("data flow", "owner saved two apps and one dataset; guest read and wrote app A");
}
const guest = client(port);

// 3. Guest link revoked while the operator is down stays revoked.
{
  const close = await owner(`/api/apps/${appA.id}/close`, {});
  expect(close.status === 200, "close failed: " + close.status);
  expect((await guest(`/api/share/${appA.token}`)).status === 410, "closed link must be 410");
  await stopOperator(operator);
  let down = false;
  try {
    await fetch(`http://127.0.0.1:${port}/api/health`);
  } catch {
    down = true;
  }
  expect(down, "operator must be unreachable while down");
  operator = await spawnOperator(currentBin, db, port, licenseFile);
  expect((await waitUp(port)) === "health", "operator did not restart");
  expect((await guest(`/api/share/${appA.token}`)).status === 410, "revoked link came back after downtime");
  const kept = await owner(`/api/apps/${appA.id}`);
  expect(kept.status === 200 && kept.body.state?.seats === 5, "saved state lost across downtime");
  check("revocation while down", "closed guest link stays 410 after the operator restarts; saved state kept");
}

// 4. Database backup and restore keep sessions, apps and state.
{
  await stopOperator(operator);
  const backup = join(tmp, "backup.sqlite3");
  await copyFile(db, backup);
  const size = (await readFile(backup)).length;
  expect(size > 0, "backup file is empty");
  await rm(db);
  await copyFile(backup, db);
  operator = await spawnOperator(currentBin, db, port, licenseFile);
  expect((await waitUp(port)) === "health", "operator did not start from the restored database");
  const a = await owner(`/api/apps/${appA.id}`);
  expect(a.status === 200 && a.body.state?.seats === 5, "restored database lost app A state");
  expect((await guest(`/api/share/${appA.token}`)).status === 410, "restored database reopened a revoked link");
  const b = await guest(`/api/share/${appB.token}`);
  expect(b.status === 200 && b.body.data.work[0].area === "Design", "restored database lost open app B");
  check("backup and restore", `copied the database (${size} bytes), restored it, session and both apps intact`);
}

// 5. Spent allowance on the hosted operator handler against a local emulator.
{
  const emuProbe = spawnSync("aws-emulator", ["--version"], { encoding: "utf8" });
  expect(!emuProbe.error && emuProbe.status === 0, "aws-emulator is not on PATH");
  const emuPort = await freePort();
  const emuHome = join(tmp, "emu-home");
  await mkdir(emuHome, { recursive: true });
  const emuLog = join(tmp, "emulator.log");
  const emuOut = await open(emuLog, "w");
  const emulator = spawn(
    "aws-emulator",
    ["-p", String(emuPort), "-t", "off", "--idle-timeout", "120"],
    { env: { ...process.env, HOME: emuHome }, stdio: ["ignore", emuOut.fd, emuOut.fd] },
  );
  try {
    const health = () =>
      new Promise((ok) => {
        const req = httpsGet(
          { host: "127.0.0.1", port: emuPort, path: "/__admin/health", rejectUnauthorized: false, timeout: 500 },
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
    expect(up, "local emulator did not start");
    const home = join(emuHome, ".aws", "emulator", String(emuPort));
    const creds = await readFile(join(home, "emulator_credentials"), "utf8");
    const field = (name) =>
      creds
        .split("\n")
        .find((line) => line.trim().startsWith(name))
        ?.split("=")
        .slice(1)
        .join("=")
        .trim();
    const bundle = join(tmp, "op");
    await mkdir(bundle, { recursive: true });
    await copyFile(join(app, "operator/index.js"), join(bundle, "index.js"));
    await copyFile(currentBin, join(bundle, "untl"));
    await symlink(join(app, "runtime/node_modules"), join(bundle, "node_modules"));
    const endpoint = `https://127.0.0.1:${emuPort}`;
    const script = join(tmp, "allowance.cjs");
    await writeFile(
      script,
      `"use strict";
const { createRequire } = require("node:module");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const req = createRequire(path.join(process.env.UNTL_BUNDLE, "index.js"));
const { DynamoDBClient, CreateTableCommand, DescribeTableCommand, GetItemCommand, PutItemCommand } = req("@aws-sdk/client-dynamodb");
const { SSMClient, PutParameterCommand } = req("@aws-sdk/client-ssm");
const db = new DynamoDBClient({ endpoint: process.env.AWS_ENDPOINT_URL_DYNAMODB });
const table = process.env.UNTL_WORKSPACES;
const day = new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (const name of [table, process.env.UNTL_RETIREMENTS]) {
    await db.send(new CreateTableCommand({ TableName: name, BillingMode: "PAY_PER_REQUEST", KeySchema: [{ AttributeName: "id", KeyType: "HASH" }], AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }] }));
    for (let i = 0; i < 100; i++) {
      const d = await db.send(new DescribeTableCommand({ TableName: name }));
      if (d.Table && d.Table.TableStatus === "ACTIVE") break;
      await sleep(100);
    }
  }
  const license = require("node:fs").readFileSync(process.env.UNTL_LICENSE_PATH, "utf8").trim();
  await db.send(new PutItemCommand({ TableName: table, Item: { id: { S: "operator-license" }, value: { S: license } } }));
  const ssm = new SSMClient({ endpoint: process.env.AWS_ENDPOINT_URL_SSM });
  await ssm.send(new PutParameterCommand({ Name: "/untl/nexus-key", Value: "recovery-fake-" + randomUUID(), Type: "SecureString", Overwrite: true }));
  const { handler } = req("./index.js");
  let cookies = [];
  const send = async (route, body) => {
    const r = await handler({ requestContext: { domainName: "demo.untl.fyi", http: { method: body ? "POST" : "GET", sourceIp: randomUUID() } }, rawPath: "/api/" + route, cookies, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : "" });
    if (r.cookies) cookies = r.cookies.map((c) => c.split(";")[0]);
    return { status: r.statusCode, body: JSON.parse(r.body || "{}") };
  };
  await send("demo", {});
  const results = [];
  for (let i = 0; i < 6; i++) results.push(await send("generate", { prompt: "", selection: [], provider: "nexus", model: "auto", key: "" }));
  const item = (await db.send(new GetItemCommand({ TableName: table, Key: { id: { S: "nexus:day:" + day } }, ConsistentRead: true }))).Item;
  process.stdout.write(JSON.stringify({ results, counter: Number(item && item.attempts && item.attempts.N || 0) }));
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    const r = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: join(home, "ca.pem"),
        AWS_CA_BUNDLE: join(home, "ca.pem"),
        AWS_SHARED_CREDENTIALS_FILE: join(home, "emulator_credentials"),
        AWS_CONFIG_FILE: join(home, "config"),
        AWS_REGION: "us-east-1",
        AWS_ENDPOINT_URL: endpoint,
        AWS_ENDPOINT_URL_DYNAMODB: endpoint,
        AWS_ENDPOINT_URL_SSM: endpoint,
        AWS_ACCESS_KEY_ID: field("aws_access_key_id") || "emulator",
        AWS_SECRET_ACCESS_KEY: field("aws_secret_access_key") || "emulator",
        UNTL_WORKSPACES: "untl-recovery-check",
        UNTL_RETIREMENTS: "untl-recovery-check-retire",
        UNTL_GUEST_ORIGIN: "https://run.untl.fyi",
        UNTL_BUNDLE: bundle,
        UNTL_LICENSE_PATH: licenseFile,
      },
    });
    if (r.status !== 0) {
      console.error(r.stderr || r.stdout);
      throw Error("spent allowance check failed");
    }
    const out = JSON.parse(r.stdout);
    const first = out.results.slice(0, 5);
    const sixth = out.results[5];
    // An empty prompt stops at validation after the allowance slot was
    // reserved, so these calls exercise the counter without any model call.
    expect(
      first.every(
        (x) =>
          x.status === 400 &&
          /(Use a request of up to|A prompt of 1 to 1200 characters)/.test(x.body?.error || ""),
      ),
      "first five calls must reserve and reach validation: " + JSON.stringify(first),
    );
    expect(sixth.status === 429 && sixth.body.code === "nexus_limit_workspace", "sixth call must be refused by the workspace allowance");
    expect(/5 Nexus Auto generations/.test(sixth.body.error), "sixth call must explain the limit");
    expect(out.counter === 5, "day counter must be exactly 5, got " + out.counter);
    check("spent allowance", "5 demo calls reserved and counted, sixth returned 429 nexus_limit_workspace: " + JSON.stringify(sixth.body.error));
  } finally {
    emulator.kill("SIGTERM");
    await delay(100);
    if (emulator.exitCode === null) emulator.kill("SIGKILL");
    emuOut.close().catch(() => {});
  }
}

// 6. Rollback to the previous build with the same data, then forward again.
{
  await stopOperator(operator);
  operator = await spawnOperator(prevBin, db, port, licenseFile);
  expect(await waitUp(port), "previous build did not start on the same database");
  const a = await owner(`/api/apps/${appA.id}`);
  expect(a.status === 200 && a.body.state?.seats === 5, "previous build lost app A state");
  expect((await guest(`/api/share/${appA.token}`)).status === 410, "previous build reopened a revoked link");
  const b = await guest(`/api/share/${appB.token}`);
  expect(b.status === 200 && b.body.data.work[0].area === "Design", "previous build lost open app B");
  await stopOperator(operator);
  operator = await spawnOperator(currentBin, db, port, licenseFile);
  expect((await waitUp(port)) === "health", "current build did not start after rollback");
  const back = await owner(`/api/apps/${appA.id}`);
  expect(back.status === 200 && back.body.state?.seats === 5, "current build lost app A state after rollback");
  check("rollback", `build ${prevSha.slice(0, 7)} served the same database, then ${headSha.slice(0, 7)} took over again`);
}
await stopOperator(operator);
const recoveryMs = performance.now() - recoveryStart;
console.log(`\n${checks.length} recovery checks passed in ${seconds(recoveryMs)} after the build`);
process.exit(0);
