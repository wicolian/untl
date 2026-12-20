#!/usr/bin/env node
// Runs AG-UI builds through the real hosted operator against a throwaway local
// AWS Emulator: start, cursor events, who may read a run, interrupt and resume.
// The second Lambda invocation is played by this script. Builds use live Nexus
// and the local build sandbox, so it needs a key and costs a few cents.
//
// Needs: node 22, aws-emulator on PATH, UNTL_LICENSE_FILE, UNTL_FIREWORKS_KEY,
// UNTL_OPERATOR_BIN, runtime/node_modules and sandbox/template/node_modules.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import https from "node:https";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), "..");
for (const name of ["UNTL_LICENSE_FILE", "UNTL_FIREWORKS_KEY", "UNTL_OPERATOR_BIN"])
  if (!process.env[name]) throw Error("Set " + name);

if (!process.env.UNTL_CHECK_TMP) {
  // Stage 1: the emulator. Node reads its certificate only when it starts.
  const tmp = mkdtempSync(join(tmpdir(), "untl-hosted-build-"));
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((ok) => probe.once("listening", ok));
  const { port } = probe.address();
  await new Promise((ok) => probe.close(ok));
  const emulator = spawn("aws-emulator", ["-p", String(port), "-t", "off", "--idle-timeout", "600"], {
    env: { PATH: process.env.PATH, HOME: tmp },
    stdio: "ignore",
  });
  const home = join(tmp, ".aws", "emulator", String(port));
  for (let i = 0; i < 80 && !existsSync(join(home, "ca.pem")); i++) await delay(250);
  await delay(1000);
  const field = (name) =>
    readFileSync(join(home, "emulator_credentials"), "utf8").match(new RegExp(name + "\\s*=\\s*(\\S+)", "i"))?.[1];
  const endpoint = "https://127.0.0.1:" + port;
  const env = { ...process.env };
  for (const name of ["AWS_PROFILE", "AWS_SESSION_TOKEN"]) delete env[name];
  const child = spawn(process.execPath, [script], {
    stdio: "inherit",
    env: {
      ...env,
      UNTL_CHECK_TMP: tmp,
      NODE_EXTRA_CA_CERTS: join(home, "ca.pem"),
      AWS_REGION: "us-east-1",
      AWS_ENDPOINT_URL_DYNAMODB: endpoint,
      AWS_ENDPOINT_URL_SSM: endpoint,
      AWS_ACCESS_KEY_ID: field("aws_access_key_id") || "emulator",
      AWS_SECRET_ACCESS_KEY: field("aws_secret_access_key") || "emulator",
      AWS_LAMBDA_FUNCTION_NAME: "untl-studio-v1",
      UNTL_WORKSPACES: "untl-check",
      UNTL_RETIREMENTS: "untl-check-retire",
      UNTL_GUEST_ORIGIN: "https://run.untl.fyi",
      UNTL_SANDBOX_CLI: join(root, "sandbox/cli.mjs"),
    },
  });
  const code = await new Promise((ok) => child.on("exit", (c) => ok(c ?? 1)));
  emulator.kill("SIGKILL");
  rmSync(tmp, { recursive: true, force: true });
  process.exit(code);
}

const bundle = join(process.env.UNTL_CHECK_TMP, "op");
mkdirSync(bundle, { recursive: true });
for (const file of [
  "index.js", "billing.js", "builds.js", "voice.js", "agui.js",
  "github.js", "domains.js", "guestpull.js", "members.js",
])
  copyFileSync(join(root, "operator", file), join(bundle, file));
copyFileSync(process.env.UNTL_OPERATOR_BIN, join(bundle, "untl"));
symlinkSync(join(root, "runtime/node_modules"), join(bundle, "node_modules"));
const fromBundle = createRequire(join(bundle, "index.js"));
const aws = fromBundle("@aws-sdk/client-dynamodb");
const { SSMClient, PutParameterCommand } = fromBundle("@aws-sdk/client-ssm");
const db = new aws.DynamoDBClient({});
for (const TableName of ["untl-check", "untl-check-retire"]) {
  await db.send(
    new aws.CreateTableCommand({
      TableName,
      BillingMode: "PAY_PER_REQUEST",
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
    }),
  );
  await aws.waitUntilTableExists({ client: db, maxWaitTime: 20, minDelay: 1, maxDelay: 1 }, { TableName });
}
await db.send(
  new aws.PutItemCommand({
    TableName: "untl-check",
    Item: { id: { S: "operator-license" }, value: { S: readFileSync(process.env.UNTL_LICENSE_FILE, "utf8").trim() } },
  }),
);
const secret = process.env.UNTL_FIREWORKS_KEY;
await new SSMClient({}).send(
  new PutParameterCommand({ Name: "/untl/nexus-key", Value: secret, Type: "SecureString", Overwrite: true }),
);
// The operator must get the key from SSM, not from this shell.
delete process.env.UNTL_FIREWORKS_KEY;

// Stand in for Lambda: accept the background call and run it here.
const jobs = [];
const real = https.request;
https.request = (options, done) => {
  if (!String(options?.host).startsWith("lambda.")) return real(options, done);
  const request = new EventEmitter();
  request.setTimeout = () => {};
  request.end = (body) => {
    assert.equal(options.headers["x-amz-invocation-type"], "Event");
    assert.match(options.path, /\/functions\/untl-studio-v1\/invocations$/);
    const event = JSON.parse(body);
    jobs.push({ event, run: handler(event, { getRemainingTimeInMillis: () => 230000 }) });
    const response = new EventEmitter();
    response.statusCode = 202;
    done(response);
    setImmediate(() => response.emit("end"));
  };
  return request;
};
syncBuiltinESMExports();
const { handler } = fromBundle("./index.js");

let address = 1;
function person(host = "demo.untl.fyi") {
  let cookies = [];
  const ip = "10.0.0." + address++;
  return async (path, body) => {
    const [rawPath, rawQueryString = ""] = ("/api/" + path).split("?");
    const reply = await handler({
      requestContext: { domainName: host, http: { method: body ? "POST" : "GET", sourceIp: ip } },
      rawPath,
      rawQueryString,
      headers: { "content-type": "application/json", origin: "https://" + host },
      cookies,
      body: body ? JSON.stringify(body) : "",
    }, {});
    if (reply.cookies) cookies = reply.cookies.map((c) => c.split(";")[0]);
    return { status: reply.statusCode, body: JSON.parse(reply.body), bytes: reply.body.length };
  };
}
async function follow(call, id, each = () => {}) {
  for (const from = Date.now(); Date.now() - from < 240000; await delay(400)) {
    const { status, body } = await call("builds/" + id);
    assert.equal(status, 200);
    each(body);
    if (body.state !== "running") return body;
  }
  throw Error("The build never ended");
}
const ok = (text) => console.log("ok  " + text);


async function pollAgui(call, id) {
  let after = 0;
  const events = [];
  for (const from = Date.now(); Date.now() - from < 240000; await delay(400)) {
    const { status, body } = await call(`agui/runs/${id}/events?after=${after}`);
    assert.equal(status, 200, JSON.stringify(body));
    events.push(...body.events);
    after = body.next;
    if (body.done) return { events, state: body.state };
  }
  throw Error("The AG-UI run never ended");
}

const ann = person();
const ben = person();
assert.equal((await ann("demo", {})).status, 200);
assert.equal((await ben("demo", {})).status, 200);

const input = {
  threadId: "new",
  runId: "12345678-1234-4234-8234-123456789012",
  protocolVersion: "1.0",
  messages: [{ id: "m1", role: "user", content: "A poll to choose where our team eats lunch on Friday" }],
  state: { selection: [], checked: true },
};
const started = await ann("agui/run", input);
assert.equal(started.status, 200, JSON.stringify(started.body));
assert.match(started.body.runId, /^[0-9a-f]{64}$/);
assert.equal(started.body.state, "running");
ok("a hosted AG-UI run starts and returns a cursor endpoint");

assert.equal((await ben(`agui/runs/${started.body.runId}/events?after=0`)).status, 404);
assert.equal((await ben(`agui/runs/${started.body.runId}/cancel`, {})).status, 404);
assert.equal((await person()(`agui/runs/${started.body.runId}/events?after=0`)).status, 401);
ok("another workspace cannot read or stop the run, and a signed-out caller gets 401");

const run = await pollAgui(ann, started.body.runId);
assert.equal(run.state, "done");
assert.equal(run.events[0].type, "RUN_STARTED");
assert.equal(run.events[0].runId, started.body.runId);
assert.equal(run.events[1].type, "STATE_SNAPSHOT");
const last = run.events[run.events.length - 1];
assert.equal(last.type, "RUN_FINISHED");
assert.equal(last.outcome.type, "success");
assert.ok(last.result.version.n >= 1);
assert.ok(run.events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "build"));
assert.ok(run.events.some((e) => e.type === "TOOL_CALL_RESULT"));
assert.ok(run.events.some((e) => e.type === "TEXT_MESSAGE_CONTENT"));
ok(`the hosted cursor delivered ${run.events.length} AG-UI events for one build`);

// Paging with after returns only the newer events.
const tailPage = await ann(`agui/runs/${started.body.runId}/events?after=${run.events.length - 1}`);
assert.equal(tailPage.body.events.length, 1);
assert.equal(tailPage.body.events[0].type, "RUN_FINISHED");
assert.equal(tailPage.body.next, run.events.length);

// An interrupt pauses the run; resuming with the answer starts the build.
const asked = await ann("agui/run", {
  threadId: "new",
  runId: "22345678-1234-4234-8234-123456789012",
  protocolVersion: "1.0",
  messages: [{ id: "m1", role: "user", content: "Build a dashboard of our deals" }],
  state: { selection: [] },
});
assert.equal(asked.status, 200, JSON.stringify(asked.body));
const paused = await pollAgui(ann, asked.body.runId);
assert.equal(paused.state, "interrupted");
const interrupt = paused.events[paused.events.length - 1].outcome.interrupts[0];
assert.equal(interrupt.id, "data");
assert.equal(interrupt.reason, "ask_data");
ok("a hosted AG-UI run pauses on an interrupt and keeps its events for the cursor");

const snapshot = paused.events[1].snapshot;
const resumed = await ann("agui/run", {
  threadId: "new",
  runId: "32345678-1234-4234-8234-123456789012",
  protocolVersion: "1.0",
  messages: [{ id: "m1", role: "user", content: "Build a dashboard of our deals" }],
  state: snapshot,
  resume: [{ interruptId: "data", status: "resolved", payload: { kind: "data", via: "skip" } }],
});
assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
assert.notEqual(resumed.body.runId, asked.body.runId);
const built = await pollAgui(ann, resumed.body.runId);
assert.equal(built.state, "done");
assert.equal(built.events[built.events.length - 1].outcome.type, "success");
ok("the resumed hosted run builds and finishes with the saved version");

await Promise.all(jobs.map((j) => j.run));
console.log("ok  all hosted AG-UI checks passed");
