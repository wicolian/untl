// Local checks for the background build runner (builds.js): a build that
// produced nothing gives its demo generation back, a saved build keeps it, and
// a signed-up workspace's daily counter is never touched. No AWS, no network:
// the DynamoDB client is replaced with a recorder and the Rust binary with a
// small script.
// Run: node --test operator/verify-builds.cjs
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, writeFileSync, chmodSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { gzipSync } = require("node:zlib");

class Command {
  constructor(input) {
    this.input = input;
    this.name = this.constructor.name;
  }
}
class UpdateItemCommand extends Command {}
class PutItemCommand extends Command {}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@aws-sdk/client-dynamodb")
    return { UpdateItemCommand, PutItemCommand };
  return originalLoad.call(this, request, parent, isMain);
};
const makeBuilds = require("./builds.js");
Module._load = originalLoad;

const dir = mkdtempSync(path.join(tmpdir(), "builds-"));
const bin = path.join(dir, "untl");
writeFileSync(
  bin,
  `#!${process.execPath}
const arg = process.argv[2];
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  if (arg === "--build") {
    if (process.env.FAKE_RESULT === "preview") {
      console.log(JSON.stringify({ preview: { id: 5, html: "<p>First bundle</p>" } }));
      console.log(JSON.stringify({ steps: [{ id: 5, kind: "build", state: "ok" }] }));
    }
    const outcome = process.env.FAKE_RESULT === "ok" ? { result: { project: "p", version: { n: 1 } } } : { error: "Nexus Auto refused this request. Nothing was changed. Try again in a moment." };
    if (process.env.FAKE_RESULT === "ok") {
      console.log(JSON.stringify({ ending: { ok: true, cancelled: false, message: "", file: "<p>x</p>", calls: [], builds: 1 } }));
    } else {
      console.log(JSON.stringify({ ending: { ok: false, cancelled: false, message: outcome.error, file: "", calls: [], builds: 0 } }));
    }
    return;
  }
  console.log(JSON.stringify(process.env.FAKE_RESULT === "ok" ? { result: { project: "p", version: { n: 1 } } } : { error: "Nexus Auto refused this request. Nothing was changed. Try again in a moment." }));
});
`,
);
chmodSync(bin, 0o755);

async function runBuild(scope, result) {
  const sent = [];
  const rows = new Map();
  const build = "b".repeat(64);
  const job = JSON.stringify({ owner: 1, project: null, prompt: "hi", packages: {}, files: {} });
  rows.set("operator-license", { value: { S: "license" } });
  rows.set("build:" + build + ":job", {
    scope: { S: scope },
    payload: { B: gzipSync(Buffer.from(job)) },
    slot: { S: "null" },
    expires: { N: "0" },
  });
  const db = {
    async send(command) {
      sent.push(command);
      if (result === "lostProgress" && command.input.ExpressionAttributeValues?.[":state"]?.S === "failed")
        throw Error("Lost progress write");
      if (result === "preview")
        return { Attributes: { aguiThreadId: { S: "new" }, purgeAt: { N: "123456" } } };
      return { Attributes: {} };
    },
  };
  const builds = makeBuilds({
    db,
    TableName: "workspaces",
    key: (id) => ({ id: { S: id } }),
    get: async (id) => rows.get(id),
    load: async () => ({ meta: { purgeAt: { N: "0" } }, bytes: Buffer.from("x") }),
    save: async () => true,
    readNexusKey: async () => "key",
    releaseBuildSlot: async () => {},
    invokeSelf: async () => {},
    nonce: () => "c".repeat(64),
    hash: (value) => value,
    bin,
  });
  process.env.FAKE_RESULT = result;
  await builds.work(build, { getRemainingTimeInMillis: () => 60000 });
  delete process.env.FAKE_RESULT;
  const refund = sent.filter(
    (command) =>
      command.name === "UpdateItemCommand" &&
      command.input.Key?.id?.S === "nexus:workspace:" + scope &&
      /ADD attempts :minus/.test(command.input.UpdateExpression || ""),
  );
  const state = sent.find((command) => command.input.Key?.id?.S === "build:" + build && command.input.ExpressionAttributeValues?.[":state"]);
  return { refund, state, sent };
}

test("a demo build that produced nothing gives its generation back", async () => {
  const { refund } = await runBuild("demo:" + "a".repeat(64), "failed");
  assert.equal(refund.length, 1, "one refund for the demo workspace");
  assert.deepEqual(refund[0].input.ExpressionAttributeValues, {
    ":minus": { N: "-1" },
    ":zero": { N: "0" },
  });
});

test("a saved build keeps its generation and a signed-up workspace is never refunded", async () => {
  const demo = "demo:" + "d".repeat(64);
  assert.equal((await runBuild(demo, "ok")).refund.length, 0);
  const account = "account:" + "e".repeat(64);
  assert.equal((await runBuild(account, "failed")).refund.length, 0);
});

test("a refusal gives back only its own credit even when the failure write is lost", async () => {
  const { refund } = await runBuild("demo:" + "f".repeat(64), "lostProgress");
  assert.equal(refund.length, 1);
});

// A small in-memory DynamoDB item that applies the SET / ADD / REMOVE update
// and AND / OR condition shapes the demo counter uses, so the shipped
// reservation and refund expressions run against one shared workspace item.
function counterTable() {
  const items = new Map();
  const nameOf = (input, token) => input.ExpressionAttributeNames?.[token] || token;
  const valueOf = (input, token) => Number(input.ExpressionAttributeValues[token].N);
  const holds = (input, item, condition) =>
    !condition ||
    condition.split(" OR ").some((any) =>
      any.split(" AND ").every((term) => {
        term = term.trim();
        let m = /^attribute_exists\((\S+)\)$/.exec(term);
        if (m) return item[nameOf(input, m[1])] !== undefined;
        m = /^attribute_not_exists\((\S+)\)$/.exec(term);
        if (m) return item[nameOf(input, m[1])] === undefined;
        m = /^(\S+) ([<>]) (:\w+)$/.exec(term);
        if (!m) throw Error("Unsupported condition: " + term);
        const have = item[nameOf(input, m[1])];
        if (have === undefined) return false;
        return m[2] === "<" ? have < valueOf(input, m[3]) : have > valueOf(input, m[3]);
      }),
    );
  function apply(input) {
    const id = input.Key.id.S;
    const item = { ...(items.get(id) || {}) };
    if (!holds(input, item, input.ConditionExpression)) {
      const e = Error("The conditional request failed");
      e.name = "ConditionalCheckFailedException";
      throw e;
    }
    for (const [, verb, body] of input.UpdateExpression.matchAll(/(SET|ADD|REMOVE)\s+(.*?)(?=\s+(?:SET|ADD|REMOVE)\s|$)/g)) {
      for (const part of body.split(",").map((p) => p.trim())) {
        if (verb === "SET") {
          const [name, value] = part.split(/\s*=\s*/);
          item[nameOf(input, name)] = valueOf(input, value);
        } else if (verb === "ADD") {
          const [name, value] = part.split(/\s+/);
          item[nameOf(input, name)] = (item[nameOf(input, name)] || 0) + valueOf(input, value);
        } else {
          delete item[nameOf(input, part)];
        }
      }
    }
    items.set(id, item);
  }
  return { items, apply, db: { async send(command) { apply(command.input); return {}; } } };
}

test("a plan or another run reserved in between never takes a failed build's refund", async () => {
  const table = counterTable();
  const builds = makeBuilds({
    db: table.db,
    TableName: "workspaces",
    key: (id) => ({ id: { S: id } }),
    get: async () => null,
    load: async () => null,
    save: async () => true,
    readNexusKey: async () => "key",
    releaseBuildSlot: async () => {},
    invokeSelf: async () => {},
    nonce: () => "c".repeat(64),
    hash: (value) => value,
    bin,
  });
  const scope = "demo:" + "9".repeat(64);
  const counter = () => table.items.get("nexus:workspace:" + scope);
  const reserve = (run) => table.apply(builds.reserveDemo(scope, run, 4102444800, 5).Update);
  // Build A starts, then Plan mode (B) reserves while A is still running.
  reserve("build-a");
  reserve("plan-b");
  assert.equal(counter().attempts, 2);
  // Build A fails: its own credit comes back, the plan's charge stays.
  await builds.refundDemo(scope, "build-a");
  assert.equal(counter().attempts, 1);
  assert.equal(counter()["run_build-a"], undefined);
  assert.equal(counter()["run_plan-b"], 1);
  // A second refund for the same run (expire after work) changes nothing.
  await builds.refundDemo(scope, "build-a");
  assert.equal(counter().attempts, 1);
  // Two runs that both fail each get their own credit back, in any order.
  reserve("build-c");
  reserve("build-d");
  assert.equal(counter().attempts, 3);
  await builds.refundDemo(scope, "build-d");
  await builds.refundDemo(scope, "build-c");
  assert.equal(counter().attempts, 1);
  // The cap still holds: five reservations at most.
  for (const run of ["e", "f", "g", "h"]) reserve("build-" + run);
  assert.equal(counter().attempts, 5);
  assert.throws(() => reserve("build-i"), { name: "ConditionalCheckFailedException" });
});

test("a passing bundle is stored separately and expires with the job", async () => {
  const { sent } = await runBuild("account:local", "preview");
  const stored = sent.find(c => c.input.Item?.id.S.endsWith(":preview")).input.Item;
  assert.equal(stored.purgeAt.N, "123456");
  assert.equal(require("node:zlib").gunzipSync(stored.html.B).toString(), "<p>First bundle</p>");
  const progress = sent.find(c => c.input.ExpressionAttributeValues?.[":steps"]).input.ExpressionAttributeValues;
  assert.equal(progress[":previewStep"].N, "5");
  assert.deepEqual(JSON.parse(progress[":steps"].S), [{ id: 5, kind: "build", state: "ok" }]);
});
