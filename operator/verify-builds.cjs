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
