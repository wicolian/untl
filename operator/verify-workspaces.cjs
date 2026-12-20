// Run from the operator bundle against isolated DynamoDB, SSM and S3 emulators.
// Stand in for the editor to control the bytes and interleave two real saves.
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { randomBytes, createHash } = require("node:crypto");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");

test("oversize workspace round-trips, losing save leaves only the winner, shrink returns to chunks", async (t) => {
  for (const service of ["DYNAMODB", "SSM", "S3"])
    assert.equal(new URL(process.env["AWS_ENDPOINT_URL_" + service]).hostname, "127.0.0.1");
  assert.equal(process.env.AWS_ACCESS_KEY_ID, "emulator");
  const bundle = createRequire(resolve("index.js"));
  const { DynamoDBClient, GetItemCommand } = bundle("@aws-sdk/client-dynamodb");
  const { S3Client, ListObjectsV2Command } = bundle("@aws-sdk/client-s3");
  const db = new DynamoDBClient({}), s3 = new S3Client({});
  const token = randomBytes(32).toString("hex");
  let scope, before, edit, interleave;
  t.mock.method(require("node:child_process"), "execFile", (_, args, { env }, done) => ({
    stdin: {
      on() {},
      async end() {
        scope = env.UNTL_WORKSPACE_SCOPE;
        const file = env.UNTL_DB;
        before = existsSync(file) ? readFileSync(file) : null;
        writeFileSync(file, edit);
        const run = interleave;
        interleave = null;
        if (run) {
          try { await run(); } catch (e) { return done(e); }
        }
        done(null, JSON.stringify({ status: 200, body: "{}", grants: [], cookie: "untl_session=" + token }));
      },
    },
  }));
  const { handler } = bundle("./index.js");
  const send = (path) => handler({
    requestContext: { domainName: "demo.untl.fyi", http: { method: "POST", sourceIp: token } },
    rawPath: "/api/" + path, body: "{}", headers: { "content-type": "application/json" },
    cookies: ["__Host-untl_session=" + token],
  });
  const head = async () => (await db.send(new GetItemCommand({
    TableName: process.env.UNTL_WORKSPACES, Key: { id: { S: scope } }, ConsistentRead: true,
  }))).Item;
  const objects = async () => (await s3.send(new ListObjectsV2Command({
    Bucket: process.env.UNTL_WORKSPACE_BUCKET, Prefix: "ws/" + createHash("sha256").update(scope).digest("hex") + "/",
  }))).Contents?.map(o => o.Key) || [];

  const first = randomBytes(3100000);
  edit = first;
  assert.equal((await send("demo")).statusCode, 200);
  const initial = await head();
  assert.equal(initial.parts.N, "0");
  assert.deepEqual(await objects(), [initial.blob.S]);
  const winner = randomBytes(3100000);
  edit = randomBytes(3100000);
  let loaded, winningResponse;
  interleave = async () => {
    loaded = before;
    edit = winner;
    winningResponse = await send("apps");
  };
  const loser = await send("apps");
  assert.ok(first.equals(loaded));
  assert.equal(winningResponse.statusCode, 200);
  assert.equal(loser.statusCode, 409);
  assert.deepEqual(await objects(), [(await head()).blob.S]);
  edit = Buffer.from("small");
  assert.equal((await send("apps")).statusCode, 200);
  assert.ok(winner.equals(before));
  assert.equal((await head()).parts.N, "1");
  assert.deepEqual(await objects(), []);

  // Highly compressible files can exceed the old raw limit in just one chunk.
  edit = Buffer.alloc(32000001);
  assert.equal((await send("apps")).statusCode, 200);
  const expiring = await head();
  assert.deepEqual(await objects(), [expiring.blob.S]);
  const expired = Number(expiring.purgeAt.N) * 1000 + 1;
  t.mock.method(Date, "now", () => expired);
  await handler({ task: "untl.retire.v1" });
  assert.deepEqual(await objects(), []);
});
