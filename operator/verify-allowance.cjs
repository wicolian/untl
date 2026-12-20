// Contract check for the durable hosted Nexus allowance. Runs the shipped
// operator against an isolated AWS Emulator stack: the demo allowance lives in
// DynamoDB, not process memory, and concurrent calls cannot overspend it.
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

test("hosted Nexus allowance is durable per demo workspace and per UTC day", async (t) => {
  // Pin the base demo limit so this check does not depend on the date.
  process.env.UNTL_DEMO_GENERATIONS = "5";
  t.after(() => delete process.env.UNTL_DEMO_GENERATIONS);
  const loopback = (name) => {
    const url = new URL(process.env[name] || "");
    assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
    assert.equal(url.protocol, "https:");
    return url;
  };
  const endpoint = loopback("AWS_ENDPOINT_URL_DYNAMODB");
  loopback("AWS_ENDPOINT_URL_SSM");
  const table = process.env.UNTL_WORKSPACES;
  assert.ok(table && process.env.UNTL_RETIREMENTS);
  const fromBundle = createRequire(resolve("index.js"));
  const {
    DynamoDBClient,
    DeleteItemCommand,
    GetItemCommand,
    PutItemCommand,
  } = fromBundle("@aws-sdk/client-dynamodb");
  const { SSMClient, PutParameterCommand, DeleteParameterCommand } =
    fromBundle("@aws-sdk/client-ssm");
  const db = new DynamoDBClient({ endpoint: endpoint.origin });
  const ssm = new SSMClient({
    endpoint: process.env.AWS_ENDPOINT_URL_SSM,
  });
  const key = "untl-nexus-" + randomUUID();
  const day = new Date().toISOString().slice(0, 10);
  const dayKey = { id: { S: "nexus:day:" + day } };
  const cleanupKeys = [];
  await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
  await ssm.send(
    new PutParameterCommand({
      Name: "/untl/nexus-key",
      Value: key,
      Type: "SecureString",
      Overwrite: true,
    }),
  );
  const logs = [];
  for (const level of ["log", "info", "warn", "error"]) {
    const original = console[level];
    console[level] = (...parts) => {
      logs.push(parts.join(" "));
      original.apply(console, parts);
    };
    t.after(() => {
      console[level] = original;
    });
  }
  t.after(async () => {
    await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
    for (const key of cleanupKeys)
      await db.send(new DeleteItemCommand({ TableName: table, Key: key }));
    await ssm
      .send(new DeleteParameterCommand({ Name: "/untl/nexus-key" }))
      .catch(() => {});
  });
  // Watch the Rust process environment without ever storing the key value.
  const childProcess = require("node:child_process");
  const calls = [];
  const originalExecFile = childProcess.execFile;
  childProcess.execFile = function (file, args, options, callback) {
    const env = options?.env || {};
    calls.push({
      hasKey: Object.hasOwn(env, "UNTL_FIREWORKS_KEY"),
      rightKey: env.UNTL_FIREWORKS_KEY === key,
      hosted: env.UNTL_NEXUS_HOSTED === "1",
    });
    return originalExecFile.call(this, file, args, options, callback);
  };
  t.after(() => {
    childProcess.execFile = originalExecFile;
  });
  let handler = fromBundle("./index.js").handler;
  const coldStart = () => {
    delete fromBundle.cache[resolve("index.js")];
    return fromBundle("./index.js").handler;
  };
  const counters = async () => {
    const item = (
      await db.send(
        new GetItemCommand({
          TableName: table,
          Key: dayKey,
          ConsistentRead: true,
        }),
      )
    ).Item;
    return Number(item?.attempts?.N || 0);
  };
  async function account(domainName) {
    let cookies = [];
    return async function send(path, body) {
      const response = await handler({
        requestContext: {
          domainName,
          http: { method: body ? "POST" : "GET", sourceIp: randomUUID() },
        },
        rawPath: "/api/" + path,
        cookies,
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : "",
      });
      if (response.cookies)
        cookies = response.cookies.map((c) => c.split(";")[0]);
      const text = response.body || "";
      assert.ok(!text.includes(key), "a response must never carry the key");
      return { status: response.statusCode, body: text ? JSON.parse(text) : {} };
    };
  }
  // An empty prompt stops in validation after the allowance is reserved, so
  // these calls exercise the durable counter without reaching a model.
  const attempt = (send, extra = {}) =>
    send("generate", {
      prompt: "",
      selection: [],
      provider: "nexus",
      model: "auto",
      key: "",
      ...extra,
    });
  const demoA = await account("demo.untl.fyi");
  assert.equal((await demoA("demo", {})).status, 200);
  assert.equal((await demoA("context")).body.enabled, true);
  // A non-model route tells the UI Nexus is available without the key.
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: true });
  for (let i = 1; i <= 5; i++) {
    const r = await attempt(demoA);
    assert.equal(r.status, 400, `generation ${i} should be attempted`);
    assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  }
  // A fresh cold start must still see the five used generations.
  handler = coldStart();
  const invoked = calls.length;
  const blocked = await attempt(demoA);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, "nexus_limit_workspace");
  assert.match(blocked.body.error, /5 Nexus Auto generations/);
  assert.equal(calls.length, invoked, "a limited request must not run");
  assert.equal(
    (
      await demoA("plan", {
        prompt: "",
        count: 1,
        now: "2026-12-17T10:00",
        weekday: "Thursday",
      })
    ).status,
    429,
  );
  assert.equal(calls.length, invoked);
  // The own-key path is not part of the Nexus allowance and gets no host key.
  assert.equal(
    (await attempt(demoA, { provider: "other", key: "own-key" })).status,
    400,
  );
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: true });
  // Another demo workspace still has its own allowance.
  const demoB = await account("demo.untl.fyi");
  assert.equal((await demoB("demo", {})).status, 200);
  assert.equal((await attempt(demoB)).status, 400);
  assert.equal(await counters(), 6);
  // Signed-up workspaces keep BYOK behaviour unless the operator opts in.
  const owner = await account("app.untl.fyi");
  const ownerEmail = randomUUID() + "@example.test";
  const accountKey = {
    id: {
      S:
        "nexus:account:account:" +
        createHash("sha256").update(ownerEmail).digest("hex") +
        ":" +
        day,
    },
  };
  cleanupKeys.push(accountKey);
  await owner("signup", {
    email: ownerEmail,
    password: randomUUID(),
    name: "Test",
  });
  assert.equal((await owner("context")).body.enabled, false);
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: false });
  // A valid request stops at the missing host key, before any model call.
  const disabled = await attempt(owner, { prompt: "Build a timer" });
  assert.equal(disabled.status, 400);
  assert.equal(
    disabled.body.error,
    "AI generation is disabled on this server.",
  );
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: false });
  assert.equal(await counters(), 6);
  process.env.UNTL_NEXUS_ACCOUNTS = "1";
  t.after(() => delete process.env.UNTL_NEXUS_ACCOUNTS);
  assert.equal((await owner("context")).body.enabled, true);
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: true });
  assert.equal((await attempt(owner)).status, 400);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  assert.equal(await counters(), 7);
  // A signed-up account gets 20 Nexus calls per UTC day when the flag is on.
  for (let i = 2; i <= 20; i++) {
    const r = await attempt(owner);
    assert.equal(r.status, 400, `account call ${i} should be attempted`);
    assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  }
  assert.equal(await counters(), 26);
  const accountItem = (
    await db.send(
      new GetItemCommand({
        TableName: table,
        Key: accountKey,
        ConsistentRead: true,
      }),
    )
  ).Item;
  assert.equal(accountItem?.attempts?.N, "20");
  assert.ok(
    Number(accountItem?.purgeAt?.N) > Math.floor(Date.now() / 1000) + 86400,
    "the account counter must expire after two days",
  );
  const beforeAccountBlocked = calls.length;
  const accountBlocked = await attempt(owner);
  assert.equal(accountBlocked.status, 429);
  assert.equal(accountBlocked.body.code, "nexus_limit_account");
  assert.match(accountBlocked.body.error, /20 Nexus Auto calls/);
  assert.equal(
    calls.length,
    beforeAccountBlocked,
    "a limited account request must not run",
  );
  assert.equal(await counters(), 26);
  // A fresh cold start must still see the account's used calls.
  handler = coldStart();
  const accountBlockedAgain = await attempt(owner);
  assert.equal(accountBlockedAgain.status, 429);
  assert.equal(accountBlockedAgain.body.code, "nexus_limit_account");
  assert.equal(calls.length, beforeAccountBlocked);
  assert.equal(await counters(), 26);
  // Another signed-up account has its own daily allowance.
  const other = await account("app.untl.fyi");
  const otherEmail = randomUUID() + "@example.test";
  cleanupKeys.push({
    id: {
      S:
        "nexus:account:account:" +
        createHash("sha256").update(otherEmail).digest("hex") +
        ":" +
        day,
    },
  });
  await other("signup", {
    email: otherEmail,
    password: randomUUID(),
    name: "Test",
  });
  assert.equal((await attempt(other)).status, 400);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  assert.equal(await counters(), 27);
  // The guide is a Nexus call too: it reserves a slot and gets the key.
  const beforeGuide = await counters();
  const guide = await demoB("guide", {
    question: "Plan a review",
    selection: [],
  });
  assert.equal(guide.status, 404);
  assert.equal(await counters(), beforeGuide + 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  // A results summary is a Nexus call too: it reserves a slot and gets the key.
  const beforeSummary = await counters();
  const summary = await demoB("apps/" + "0".repeat(64) + "/summary", {});
  assert.equal(summary.status, 404);
  assert.equal(await counters(), beforeSummary + 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  // A question about results is a Nexus call too: it reserves a slot and gets the key.
  const beforeQuestion = await counters();
  const question = await demoB("apps/" + "0".repeat(64) + "/question", {
    question: "Who has not voted?",
  });
  assert.equal(question.status, 404);
  assert.equal(await counters(), beforeQuestion + 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  // Plain search is not a model call and does not reserve a slot.
  const beforeSearch = await counters();
  const search = await demoB("search", { query: "tacos" });
  assert.equal(search.status, 200);
  assert.equal(await counters(), beforeSearch);
  assert.deepEqual(calls.at(-1), { hasKey: false, rightKey: false, hosted: true });
  // Asking about search results is a Nexus call too: it reserves a slot and gets the key.
  const beforeSearchAsk = await counters();
  const searchAsk = await demoB("search/ask", { query: "tacos" });
  assert.equal(searchAsk.status, 400);
  assert.equal(await counters(), beforeSearchAsk + 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  // At 299 calls, two simultaneous demo calls can only spend the last one.
  await db.send(
    new PutItemCommand({
      TableName: table,
      Item: { ...dayKey, attempts: { N: "299" }, purgeAt: { N: "9999999999" } },
    }),
  );
  const demoC = await account("demo.untl.fyi");
  assert.equal((await demoC("demo", {})).status, 200);
  const raced = await Promise.all([attempt(demoC), attempt(demoC)]);
  assert.deepEqual(
    raced.map((r) => r.status).sort(),
    [400, 429],
  );
  assert.equal(raced.find((r) => r.status === 429).body.code, "nexus_limit_day");
  assert.equal(await counters(), 300);
  const demoD = await account("demo.untl.fyi");
  assert.equal((await demoD("demo", {})).status, 200);
  const closed = await attempt(demoD);
  assert.equal(closed.status, 429);
  assert.equal(closed.body.code, "nexus_limit_day");
  assert.equal(await counters(), 300);
  assert.equal(process.env.UNTL_FIREWORKS_KEY, undefined);
  assert.ok(!logs.join("\n").includes(key), "logs must never carry the key");
  // A draft request claim left pending by a dead request is taken over after
  // 3 minutes by one conditional write, and only one retry wins.
  await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
  const demoE = await account("demo.untl.fyi");
  assert.equal((await demoE("demo", {})).status, 200);
  const issued = await demoE("agent", { drafts: true });
  assert.equal(issued.status, 200);
  const draftToken = issued.body.token;
  const grant = (
    await db.send(
      new GetItemCommand({
        TableName: table,
        Key: {
          id: {
            S:
              "agent:" +
              createHash("sha256").update(draftToken).digest("hex"),
          },
        },
        ConsistentRead: true,
      }),
    )
  ).Item;
  const draftScope = grant.scope.S;
  const requestId = "retry-" + randomUUID();
  const claimId =
    "draftreq:" +
    createHash("sha256").update(draftScope + ":" + requestId).digest("hex");
  const claimKey = { id: { S: claimId } };
  cleanupKeys.push(claimKey, {
    id: { S: "nexus:workspace:" + draftScope },
  });
  const draftCall = (sourceIp) =>
    handler({
      requestContext: {
        domainName: "demo.untl.fyi",
        http: { method: "POST", sourceIp },
      },
      rawPath: "/api/agent/apps",
      cookies: [],
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + draftToken,
      },
      body: JSON.stringify({ prompt: "", requestId }),
    });
  const seedClaim = (started) =>
    db.send(
      new PutItemCommand({
        TableName: table,
        Item: {
          ...claimKey,
          scope: { S: draftScope },
          state: { S: "pending" },
          started: { N: String(started) },
          purgeAt: { N: String(Math.floor(Date.now() / 1000) + 86400) },
        },
      }),
    );
  const nowSec = () => Math.floor(Date.now() / 1000);
  // A fresh pending claim refuses a duplicate before reserving allowance.
  await seedClaim(nowSec());
  const invokedBefore = calls.length;
  const fresh = await draftCall(randomUUID());
  assert.equal(fresh.statusCode, 409);
  assert.equal(calls.length, invokedBefore);
  assert.equal(await counters(), 0);
  // A pending claim older than 3 minutes is taken over and runs.
  await db.send(new DeleteItemCommand({ TableName: table, Key: claimKey }));
  await seedClaim(nowSec() - 181);
  const taken = await draftCall(randomUUID());
  assert.equal(taken.statusCode, 400);
  assert.equal(await counters(), 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  // Only one of two simultaneous retries takes over a stale pending claim.
  await db.send(new DeleteItemCommand({ TableName: table, Key: claimKey }));
  await seedClaim(nowSec() - 181);
  const beforeRace = await counters();
  const raceCalls = calls.length;
  const race = await Promise.all([
    draftCall(randomUUID()),
    draftCall(randomUUID()),
  ]);
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [400, 409]);
  assert.equal(await counters(), beforeRace + 1);
  assert.equal(calls.length, raceCalls + 1);
  assert.deepEqual(calls.at(-1), { hasKey: true, rightKey: true, hosted: true });
  assert.ok(!logs.join("\n").includes(key), "logs must never carry the key");
  // Fair admission: a workspace can hold only five Nexus builds at once, so
  // one busy workspace cannot block other workspaces. The sixth concurrent
  // build of the same workspace gets a clear busy message without running
  // Rust, the other workspace is not blocked, and a released slot serves the
  // next build.
  await db.send(new DeleteItemCommand({ TableName: table, Key: dayKey }));
  const demoF = await account("demo.untl.fyi");
  assert.equal((await demoF("demo", {})).status, 200);
  const demoG = await account("demo.untl.fyi");
  assert.equal((await demoG("demo", {})).status, 200);
  // The operator captures execFile when its module loads, so the hold gate is
  // installed first and a fresh cold start binds the operator to it.
  const { Writable } = require("node:stream");
  const prior = childProcess.execFile;
  const held = [];
  let holding = true;
  childProcess.execFile = function (file, args, options, callback) {
    if (holding) {
      const chunks = [];
      const stdin = new Writable({
        write(chunk, encoding, done) {
          chunks.push(chunk);
          done();
        },
      });
      held.push([this, file, args, options, callback, () => Buffer.concat(chunks)]);
      return { stdin, on() {}, kill() {} };
    }
    return prior.call(this, file, args, options, callback);
  };
  handler = coldStart();
  const beforeHold = calls.length;
  const shot = (send) =>
    attempt(send).then(
      (r) => r,
      (r) => r,
    );
  const shots = [
    shot(demoF),
    shot(demoF),
    shot(demoF),
    shot(demoF),
    shot(demoF),
    shot(demoF),
    shot(demoG),
  ];
  const settled = [];
  shots.forEach((p, i) => p.then((r) => (settled[i] = r)));
  await new Promise((r) => setTimeout(r, 600));
  // While the first five builds of the crowded workspace hold its slots, only
  // its own extra build is refused. The other workspace keeps building.
  const rejected = settled.filter(Boolean);
  assert.equal(rejected.length, 1, "only the crowded workspace's extra build is refused");
  assert.equal(rejected[0].status, 429);
  assert.equal(rejected[0].body.code, "nexus_limit_workspace_busy");
  assert.match(rejected[0].body.error, /already has 5 builds running/);
  assert.equal(calls.length, beforeHold, "a refused build must not run");
  holding = false;
  for (const [self, file, args, options, callback, payload] of held) {
    const child = prior.call(self, file, args, options, callback);
    child.stdin.on("error", () => {});
    child.stdin.end(payload());
  }
  const done = await Promise.all(shots);
  assert.deepEqual(
    done.map((r) => r.status).sort(),
    [400, 400, 400, 400, 400, 400, 429],
  );
  assert.equal(await counters(), 6, "only accepted builds are counted");
  // A released slot serves the next build of the other workspace.
  assert.equal((await attempt(demoG)).status, 400);
  assert.equal(await counters(), 7);
  childProcess.execFile = prior;
  // G has used two attempts. A refusal after validation must leave all
  // three remaining slots available, even after an operator cold start.
  childProcess.execFile = function (_file, _args, _options, callback) {
    const stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
    stdin.on("finish", () => callback(null, JSON.stringify({
      status: 400, body: JSON.stringify({ error: "Nexus Auto refused this request." }),
    })));
    return { stdin };
  };
  handler = coldStart();
  const refused = await attempt(demoG, { prompt: "Build a small scene" });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /Nexus Auto refused/);
  childProcess.execFile = prior;
  handler = coldStart();
  for (let i = 0; i < 3; i++) assert.equal((await attempt(demoG)).status, 400);
  assert.equal((await attempt(demoG)).body.code, "nexus_limit_workspace");
  assert.ok(!logs.join("\n").includes(key), "logs must never carry the key");
});
