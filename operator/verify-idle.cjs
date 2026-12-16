// Integration check for an isolated AWS Emulator stack. The shipped operator
// runs with real SQLite and DynamoDB. An in-process guest substitutes for
// Lambda's private invocation API and records whether Studio called it.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

test("hosted apps retire after an idle deadline, retry failures, and never restore an expired demo", async (t) => {
  const endpoint = new URL(process.env.AWS_ENDPOINT_URL_DYNAMODB);
  assert.equal(endpoint.hostname, "127.0.0.1");
  assert.equal(process.env.AWS_ACCESS_KEY_ID, "emulator");
  const fromBundle = createRequire(resolve("index.js"));
  const { DynamoDBClient, UpdateItemCommand, GetItemCommand, QueryCommand } =
    fromBundle("@aws-sdk/client-dynamodb");
  const db = new DynamoDBClient({ endpoint: endpoint.origin });
  const apps = new Map();
  let unavailable = true;
  const service = createServer(async (req, res) => {
    let bytes = "";
    for await (const part of req) bytes += part;
    const { op, app, id } = JSON.parse(bytes);
    res.setHeader("Content-Type", "application/json");
    if (op === "deploy") {
      apps.set(app.id, { ...app, closes: 0 });
      return res.end(JSON.stringify({ ok: true, result: { version: 0 } }));
    }
    const saved = apps.get(id);
    if (!saved || unavailable || op !== "close")
      return res.end(JSON.stringify({ ok: false, status: 503 }));
    saved.closes++;
    res.end(
      JSON.stringify({
        ok: true,
        result: {
          version: 1,
          state: { accepted: 42 },
          closedAt: saved.deadline,
        },
      }),
    );
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => service.close());
  process.env.AWS_ENDPOINT_URL_LAMBDA =
    "http://127.0.0.1:" + service.address().port;
  const { handler } = fromBundle("./index.js");
  const invoke = () => handler({ task: "untl.retire.v1" });
  const queries = async () =>
    (
      await db.send(
        new QueryCommand({
          TableName: process.env.UNTL_RETIREMENTS,
          KeyConditionExpression: "#bucket = :b",
          ExpressionAttributeNames: { "#bucket": "bucket" },
          ExpressionAttributeValues: { ":b": { S: "pending" } },
          ConsistentRead: true,
        }),
      )
    ).Items.filter((i) => apps.has(i.app.S));
  async function account(domainName) {
    let cookies = [];
    return async function send(path, body) {
      const r = await handler({
        requestContext: {
          domainName,
          http: { method: body ? "POST" : "GET", sourceIp: randomUUID() },
        },
        rawPath: "/api/" + path,
        cookies,
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : "",
        task: "untl.retire.v1",
      });
      if (r.cookies) cookies = r.cookies.map((c) => c.split(";")[0]);
      if (r.statusCode === 401) return null;
      assert.equal(r.statusCode, 200);
      return JSON.parse(r.body);
    };
  }
  const owner = await account("app.untl.fyi"),
    demo = await account("demo.untl.fyi");
  const email = randomUUID() + "@example.test";
  await owner("signup", { email, password: randomUUID(), name: "Test" });
  await demo("demo", {});
  const deadline = Date.now() + 5500;
  const definition = {
    title: "Finish",
    html: "<!doctype html><html></html>",
    deadline,
    selection: [],
  };
  const a = await owner("apps", definition),
    b = await demo("apps", definition);
  const jobs = await queries();
  assert.equal(jobs.length, 2);
  const demoKey = jobs.find((j) => j.app.S === b.id).scope;
  await db.send(
    new UpdateItemCommand({
      TableName: process.env.UNTL_WORKSPACES,
      Key: { id: demoKey },
      UpdateExpression: "SET purgeAt = :x",
      ExpressionAttributeValues: { ":x": { N: "1" } },
    }),
  );
  assert.equal((await invoke()).retired, 0);
  await delay(Math.max(0, deadline - Date.now() + 50));
  const failed = await invoke();
  assert.equal(failed.failed, 2);
  const retry = await queries();
  assert.equal(retry.length, 2);
  assert(retry.every((j) => Number(j.due.S.split(":")[0]) > deadline));
  unavailable = false;
  // Advance the dispatcher only. The native process still validates the
  // actual app deadline against system time.
  const now = Date.now;
  try {
    Date.now = () => now() + 125000;
    assert.equal((await invoke()).retired, 2);
    assert.equal((await invoke()).retired, 0);
  } finally {
    Date.now = now;
  }
  assert.equal((await queries()).length, 0);
  assert.equal(apps.get(a.id).closes, 1);
  assert.equal(apps.get(b.id).closes, 1);
  const archived = await owner("apps/" + a.id);
  assert.equal(archived.state.accepted, 42);
  assert.equal(archived.closedAt, deadline);
  assert.equal(apps.get(a.id).closes, 1);
  assert.equal(await demo("state"), null);
  const meta = (
    await db.send(
      new GetItemCommand({
        TableName: process.env.UNTL_WORKSPACES,
        Key: { id: demoKey },
      }),
    )
  ).Item;
  assert(!meta || meta.purgeAt.N === "1");
});
