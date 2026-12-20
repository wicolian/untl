#!/usr/bin/env node
// Runs app builds through the real hosted operator against a throwaway local
// AWS Emulator: start, poll, save, change, stop, and who may read a build.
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
    const reply = await handler({
      requestContext: { domainName: host, http: { method: body ? "POST" : "GET", sourceIp: ip } },
      rawPath: "/api/" + path,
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

const ann = person();
const ben = person();
assert.equal((await ann("demo", {})).status, 200);
assert.equal((await ben("demo", {})).status, 200);

let from = performance.now();
const first = await ann("builds", { prompt: "A poll to choose where our team eats lunch on Friday" });
assert.equal(first.status, 200, JSON.stringify(first.body));
ok(`a build starts in ${Math.round(performance.now() - from)} ms, under the 30 s web limit`);
const id = first.body.id;
assert.equal((await ben("builds/" + id)).status, 404);
assert.equal((await ben(`builds/${id}/cancel`, {})).status, 404);
assert.equal((await person()("builds/" + id)).status, 401);
ok("another workspace and a signed-out person cannot read or stop it");
let seen = 0;
const built = await follow(ann, id, (b) => (seen = Math.max(seen, b.steps.filter((s) => s.state !== "run").length && b.state === "running" ? b.steps.length : seen)));
assert.equal(built.state, "done", JSON.stringify(built));
assert.ok(seen > 0, "steps showed before the end");
assert.equal(built.result.onePage, false);
ok(`built in ${((performance.now() - from) / 1000).toFixed(1)} s with ${built.steps.length} steps, ${built.result.calls.length} replies`);
await handler(jobs[0].event, {});
const { project } = built.result;
const saved = await ann(`projects/${project}`);
assert.equal(saved.body.versions.length, 1);
ok("the same background call delivered twice saves one version");

from = performance.now();
const second = await ann("builds", { prompt: "Add a short note box to each vote", project });
// Another tab saves something while the build runs: both must survive.
const other = await ann("projects", { file: (await ann(`projects/${project}/versions/1`)).body.file, message: "Copy" });
assert.equal(other.status, 200, JSON.stringify(other.body));
const changed = await follow(ann, second.body.id);
assert.equal(changed.state, "done", JSON.stringify(changed));
assert.equal(changed.result.version.n, 2);
assert.equal((await ann("projects")).body.projects.length, 2);
ok(`a change continues the same project in ${((performance.now() - from) / 1000).toFixed(1)} s and keeps what another tab saved`);

const third = await ann("builds", { prompt: "Add a chart of the votes", project });
await delay(1500);
assert.equal((await ann(`builds/${third.body.id}/cancel`, {})).status, 200);
const stopped = await follow(ann, third.body.id);
assert.equal(stopped.state, "cancelled", JSON.stringify(stopped));
assert.equal((await ann(`projects/${project}`)).body.versions.length, 2);
ok("stop ends the build and saves nothing");

await Promise.all(jobs.map((j) => j.run));
const rows = (await db.send(new aws.ScanCommand({ TableName: "untl-check" }))).Items;
assert.ok(!JSON.stringify(rows, (_, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v)).includes(secret));
assert.equal(rows.filter((r) => r.id.S.startsWith("nexus:slot:")).length, 0);
assert.equal(Number(rows.find((r) => r.id.S.startsWith("nexus:day:")).attempts.N), 3);
ok("the key is in no row, every build slot is free again, and three builds counted as three");
