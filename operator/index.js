"use strict";
// One isolated SQLite workspace per account. Only committed snapshots survive a request.
const {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  DeleteItemCommand,
  TransactWriteItemsCommand,
  UpdateItemCommand,
} = require("@aws-sdk/client-dynamodb");
const { createHash, createHmac, randomBytes } = require("node:crypto");
const https = require("node:https");
const billing = require("./billing.js");
const voice = require("./voice.js");
const github = require("./github.js");
const domains = require("./domains.js");
const guestPull = require("./guestpull.js")({ readConnectorsKey: (...a) => readConnectorsKey(...a) });
const members = require("./members.js");
const sandbox = require("./sandbox.js");
const { gzipSync, gunzipSync } = require("node:zlib");
const { execFile } = require("node:child_process");
const { mkdtemp, writeFile, readFile, rm } = require("node:fs/promises");
const path = require("node:path");
const db = new DynamoDBClient({ maxAttempts: 2 }),
  TableName = process.env.UNTL_WORKSPACES;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const nonce = () => randomBytes(32).toString("hex");
const valid = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const key = (id) => ({ id: { S: id } });
const headers = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const error = (statusCode, message, code) => ({
  statusCode,
  headers,
  body: JSON.stringify(code ? { error: message, code } : { error: message }),
});
// The host Nexus key is read from SSM only when a workspace can use it and
// handed only to the Rust process environment. It is never an env var, a log
// line or state. Loading the SSM client lazily keeps it out of cold starts
// that do not need a host key.
const NEXUS_PARAMETER = "/untl/nexus-key";
// Demo workspaces get 5 Nexus Auto generations. During the Fireworks
// buildathon judging window (until 20 Jan 2027 UTC) judges may take many
// turns, so the limit is 50; the shared daily ceiling still applies.
// UNTL_DEMO_GENERATIONS (a positive whole number) overrides both.
const DEMO_GENERATIONS = 5;
const JUDGING_GENERATIONS = 50;
const JUDGING_UNTIL = Date.UTC(2027, 0, 20);
function demoGenerations(now = Date.now()) {
  const set = Number(process.env.UNTL_DEMO_GENERATIONS);
  if (Number.isInteger(set) && set > 0) return set;
  return now < JUDGING_UNTIL ? JUDGING_GENERATIONS : DEMO_GENERATIONS;
}
const DAILY_NEXUS_CALLS = 300;
const ACCOUNT_NEXUS_CALLS = 20;
// UNTL_DAILY_NEXUS_CALLS and UNTL_ACCOUNT_NEXUS_CALLS (positive whole numbers)
// raise the shared day cap and the per-account cap, for example while judges use
// the hosted demo. The spend ceiling still holds.
function capFromEnv(name, fallback) {
  const set = Number(process.env[name]);
  return Number.isInteger(set) && set > 0 ? set : fallback;
}
const dailyNexusCalls = () => capFromEnv("UNTL_DAILY_NEXUS_CALLS", DAILY_NEXUS_CALLS);
const accountNexusCalls = () => capFromEnv("UNTL_ACCOUNT_NEXUS_CALLS", ACCOUNT_NEXUS_CALLS);
let nexusKey;
function readNexusKey() {
  if (!nexusKey)
    nexusKey = Promise.resolve()
      .then(() => {
        const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");
        return new SSMClient({ maxAttempts: 2 }).send(
          new GetParameterCommand({
            Name: NEXUS_PARAMETER,
            WithDecryption: true,
          }),
        );
      })
      .then((r) => (r.Parameter?.Value || "").trim())
      .catch((e) => {
        console.error("Nexus key unavailable", e.name);
        nexusKey = undefined;
        return "";
      });
  return nexusKey;
}
// Warm the key on a Lambda cold start only. A local check that loads this
// file must never reach a real AWS account.
if (process.env.AWS_LAMBDA_FUNCTION_NAME) readNexusKey();
// The voice key is read from SSM only when a voice route or app view needs it.
const VOICE_PARAMETER = "/untl/voice-key";
let voiceKey;
let voiceRetry = 0;
function readVoiceKey() {
  // A missing key is remembered for five minutes, so no page waits for it again.
  if (Date.now() < voiceRetry) return Promise.resolve("");
  if (!voiceKey)
    voiceKey = Promise.resolve()
      .then(() => {
        const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");
        return new SSMClient({ maxAttempts: 2 }).send(
          new GetParameterCommand({
            Name: VOICE_PARAMETER,
            WithDecryption: true,
          }),
        );
      })
      .then((r) => (r.Parameter?.Value || "").trim())
      .catch((e) => {
        console.error("Voice key unavailable", e.name);
        voiceKey = undefined;
        voiceRetry = Date.now() + 300000;
        return "";
      });
  return voiceKey;
}
// The GitHub App (id, private key, client secret, webhook secret) is read from
// SSM only for a request that needs it and handed only to the Rust process
// environment. It is never a log line, a workspace record or a page value.
const GITHUB_PARAMETER = "/untl/github-app";
let githubCache;
let githubRetry = 0;
function readGithubApp() {
  if (Date.now() < githubRetry) return Promise.resolve("");
  if (!githubCache)
    githubCache = Promise.resolve()
      .then(() => {
        const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");
        return new SSMClient({ maxAttempts: 2 }).send(
          new GetParameterCommand({ Name: GITHUB_PARAMETER, WithDecryption: true }),
        );
      })
      .then((r) => {
        const text = (r.Parameter?.Value || "").trim();
        JSON.parse(text);
        return text;
      })
      .catch((e) => {
        console.error("GitHub app unavailable", e.name);
        githubCache = undefined;
        githubRetry = Date.now() + 300000;
        return "";
      });
  return githubCache;
}
// The key that seals workspace connection secrets (Postgres, HTTP APIs,
// Jira). Each request runs in a fresh folder, so the key cannot live next to
// the database: it is read from SSM for the routes that use connections and
// handed only to the Rust process environment, like the GitHub App. Without
// it, saving a connection is refused with a plain message and saved
// connections read as not connected.
const CONNECTORS_PARAMETER = "/untl/connectors-key";
let connectorsCache;
let connectorsRetry = 0;
function readConnectorsKey() {
  if (Date.now() < connectorsRetry) return Promise.resolve("");
  if (!connectorsCache)
    connectorsCache = Promise.resolve()
      .then(() => {
        const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");
        return new SSMClient({ maxAttempts: 2 }).send(
          new GetParameterCommand({ Name: CONNECTORS_PARAMETER, WithDecryption: true }),
        );
      })
      .then((r) => {
        const text = (r.Parameter?.Value || "").trim();
        if (!/^[0-9a-fA-F]{64}$/.test(text)) throw Object.assign(Error("bad key"), { name: "InvalidKey" });
        return text;
      })
      .catch((e) => {
        console.error("Connectors key unavailable", e.name);
        connectorsCache = undefined;
        connectorsRetry = Date.now() + 300000;
        return "";
      });
  return connectorsCache;
}
// Routes that read GitHub or post to it.
const usesGithub = (route) =>
  /^\/api\/(?:connections(?:\/|$)|hands\/|steps\/preview$|apps\/[0-9a-f]{64}(?:\/feeds\/sync|\/act)?$|apps$)/.test(route || "");
// Signed-up hosted workspaces bring their own key unless the operator opts in.
const hostNexusForAccounts = () => process.env.UNTL_NEXUS_ACCOUNTS === "1";
function usesHostNexus(method, route, body) {
  if (method !== "POST") return false;
  if (route === "/api/plan" || route === "/api/guide") return true;
  // Plan mode and the intent step call Nexus before a build.
  if (route === "/api/builder/plan" || route === "/api/builder/intent") return true;
  // Brand import cleans the extraction with Nexus before the review step.
  if (route === "/api/brand/import") return true;
  if (/^\/api\/apps\/[0-9a-f]{64}\/(summary|question)$/.test(route)) return true;
  if (route === "/api/steps/preview") return true;
  if (route === "/api/assist/preview") return true;
  if (route === "/api/search/ask") return true;
  if (route === "/api/agent/apps") return true;
  if (route === "/api/builds") return true;
  if (route === "/api/agui/run") return true;
  if (route === "/api/generate")
    return body.provider === "nexus" && !String(body.key || "").trim();
  return false;
}
// Reserve one Nexus call atomically: the per-workspace (demo only) or
// per-account (signed-up only) allowance and the shared UTC daily ceiling are
// counted in DynamoDB, never in memory.
async function reserveNexus(scope, demo, expires, reservation) {
  const day = new Date().toISOString().slice(0, 10);
  const midnight = Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)) + 1,
  );
  const now = Math.floor(Date.now() / 1000);
  const items = [];
  const labels = [];
  if (demo) {
    items.push(builds.reserveDemo(scope, reservation, expires || now + 86400, demoGenerations()));
    labels.push("workspace");
  } else {
    items.push({
      Update: {
        TableName,
        Key: key("nexus:account:" + scope + ":" + day),
        UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
        ConditionExpression:
          "attribute_not_exists(attempts) OR attempts < :limit",
        ExpressionAttributeValues: {
          ":one": { N: "1" },
          ":limit": { N: String(accountNexusCalls()) },
          ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
        },
      },
    });
    labels.push("account");
  }
  items.push({
    Update: {
      TableName,
      Key: key("nexus:day:" + day),
      UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
      ExpressionAttributeValues: {
        ":one": { N: "1" },
        ":limit": { N: String(dailyNexusCalls()) },
        ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
      },
    },
  });
  labels.push("day");
  // Many workspaces reserve in the same second (a build burst) and every
  // reservation touches the shared daily counter, so transactions conflict.
  // Retry with jittered exponential backoff, and when conflicts still persist
  // report one clear busy line instead of the generic concurrent-change text:
  // no reservation happened, so nothing was counted and nothing was lost.
  for (let attempt = 0; ; attempt++) {
    try {
      await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
      return null;
    } catch (e) {
      if (e.name === "TransactionCanceledException") {
        const reasons = e.CancellationReasons || [];
        const hit = labels.find(
          (label, i) => reasons[i]?.Code === "ConditionalCheckFailed" && label,
        );
        if (hit) return hit;
        if (reasons.some((r) => r?.Code === "TransactionConflict")) {
          if (attempt < 5) {
            const jitter = randomBytes(1)[0] % 40;
            await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + jitter));
            continue;
          }
          throw Object.assign(Error(), { name: "ReserveBusy" });
        }
      }
      throw e;
    }
  }
}
const ttl = (at) => (at ? { purgeAt: { N: String(at) } } : {});
// Fair admission between workspaces. Each hosted Nexus call also claims one
// of a few per-workspace build slots, so one busy workspace cannot hold every
// concurrent studio Lambda execution (20 reserved in infra/operator.tf) and
// block other workspaces. Five slots is generous for one workspace: a normal
// session runs one build at a time, a demo workspace has only 5 generations in
// total, and the cap leaves at least 15 studio slots for other workspaces. A
// slot is one conditional write with an expiry slightly under the Lambda
// timeout, so a crashed invocation frees its slot without a cleanup job. Each
// claim carries its own owner token, so a slow build that outlives its expiry
// can never delete the slot another build took over. Returns { id, owner } to
// release, or null when every slot of this workspace is busy.
const NEXUS_WORKSPACE_SLOTS = 5;
const NEXUS_SLOT_SECONDS = 115;
// A background app build may take as long as the function itself.
const BUILD_SLOT_SECONDS = 245;
async function claimBuildSlot(scope, seconds = NEXUS_SLOT_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const until = now + seconds;
  const owner = nonce();
  for (let slot = 0; slot < NEXUS_WORKSPACE_SLOTS; slot++) {
    const id = "nexus:slot:" + scope + ":" + slot;
    try {
      await db.send(
        new PutItemCommand({
          TableName,
          Item: {
            ...key(id),
            scope: { S: scope },
            owner: { S: owner },
            expires: { N: String(until) },
            purgeAt: { N: String(until + 86400) },
          },
          ConditionExpression: "attribute_not_exists(id) OR expires < :now",
          ExpressionAttributeValues: { ":now": { N: String(now) } },
        }),
      );
      return { id, owner };
    } catch (e) {
      if (e.name !== "ConditionalCheckFailedException") throw e;
    }
  }
  return null;
}
async function releaseBuildSlot(claim) {
  if (!claim) return;
  await db
    .send(
      new DeleteItemCommand({
        TableName,
        Key: key(claim.id),
        ConditionExpression: "#owner = :owner",
        ExpressionAttributeNames: { "#owner": "owner" },
        ExpressionAttributeValues: { ":owner": { S: claim.owner } },
      }),
    )
    .catch(() => {});
}
const draftRequestId = (method, route, body) =>
  method === "POST" &&
  route === "/api/agent/apps" &&
  typeof body.requestId === "string" &&
  /^[A-Za-z0-9_.-]{1,128}$/.test(body.requestId)
    ? body.requestId
    : "";
// One conditional write claims a draft request ID before any allowance is
// reserved. A simultaneous duplicate sees pending and stops; a later retry
// sees done and skips the reservation so Rust can return the existing draft.
// A pending claim older than three minutes is taken over by one retry whose
// conditional write checks the old start time.
async function claimDraftRequest(scope, requestId, expires) {
  const id = "draftreq:" + hash(scope + ":" + requestId);
  const until = expires || Math.floor(Date.now() / 1000) + 86400;
  const now = Math.floor(Date.now() / 1000);
  const stale = now - 180;
  const put = (condition, values, names) =>
    db.send(
      new PutItemCommand({
        TableName,
        Item: {
          ...key(id),
          scope: { S: scope },
          state: { S: "pending" },
          started: { N: String(now) },
          purgeAt: { N: String(until) },
        },
        ...(condition ? { ConditionExpression: condition } : {}),
        ...(values ? { ExpressionAttributeValues: values } : {}),
        ...(names ? { ExpressionAttributeNames: names } : {}),
      }),
    );
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await put("attribute_not_exists(id)");
      return { id, until, owned: true, replay: false, pending: false };
    } catch (e) {
      if (e.name !== "ConditionalCheckFailedException") throw e;
      const item = await get(id);
      if (!item) continue;
      if (item.state?.S === "done")
        return { id, until, owned: false, replay: true, pending: false };
      const started = Number(item.started?.N || 0);
      if (item.state?.S === "pending" && started > 0 && started <= stale) {
        try {
          await put(
            "attribute_exists(id) AND #state = :pending AND started = :old",
            { ":pending": { S: "pending" }, ":old": { N: String(started) } },
            { "#state": "state" },
          );
          return { id, until, owned: true, replay: false, pending: false };
        } catch (err) {
          if (err.name !== "ConditionalCheckFailedException") throw err;
        }
      }
      return { id, until, owned: false, replay: false, pending: true };
    }
  }
  return { id, until, owned: false, replay: false, pending: true };
}
async function get(id) {
  const r = await db.send(
    new GetItemCommand({ TableName, Key: key(id), ConsistentRead: true }),
  );
  if (r.Item?.purgeAt && Number(r.Item.purgeAt.N) <= Date.now() / 1000) return;
  return r.Item;
}
// Billing state lives beside workspace records in the same table. The setting
// is off unless UNTL_BILLING=1, so the hosted site is unchanged by default.
const billingStore = {
  async getBilling(scope) {
    return billing.decodeBilling(await get(billing.billingId(scope)));
  },
  async putBilling(scope, fields) {
    const item = {
      ...key(billing.billingId(scope)),
      scope: { S: scope },
      plan: { S: fields.plan || "free" },
      updated: { N: String(Math.floor(Date.now() / 1000)) },
    };
    if (Number.isInteger(fields.spendLimitCents))
      item.spendLimitCents = { N: String(fields.spendLimitCents) };
    if (typeof fields.stripeCustomerId === "string")
      item.stripeCustomerId = { S: fields.stripeCustomerId };
    if (typeof fields.subscriptionId === "string")
      item.subscriptionId = { S: fields.subscriptionId };
    if (typeof fields.endedSubscriptionId === "string")
      item.endedSubscriptionId = { S: fields.endedSubscriptionId };
    if (Number.isInteger(fields.pilotStartedAt))
      item.pilotStartedAt = { N: String(fields.pilotStartedAt) };
    await db.send(new PutItemCommand({ TableName, Item: item }));
  },
  // Sets only the plan and Stripe fields a webhook names: a spend limit the
  // owner set a moment ago is never written back over.
  async updatePlan(scope, fields) {
    const names = { "#scope": "scope", "#updated": "updated" };
    const values = {
      ":scope": { S: scope },
      ":now": { N: String(Math.floor(Date.now() / 1000)) },
    };
    const sets = ["#scope = :scope", "#updated = :now"];
    const add = (field, value) => {
      names["#" + field] = field;
      values[":" + field] = value;
      sets.push(`#${field} = :${field}`);
    };
    if (typeof fields.plan === "string") add("plan", { S: fields.plan });
    if (typeof fields.stripeCustomerId === "string") add("stripeCustomerId", { S: fields.stripeCustomerId });
    if (typeof fields.subscriptionId === "string") add("subscriptionId", { S: fields.subscriptionId });
    if (typeof fields.endedSubscriptionId === "string") add("endedSubscriptionId", { S: fields.endedSubscriptionId });
    if (Number.isInteger(fields.pilotStartedAt)) add("pilotStartedAt", { N: String(fields.pilotStartedAt) });
    await db.send(
      new UpdateItemCommand({
        TableName,
        Key: key(billing.billingId(scope)),
        UpdateExpression: "SET " + sets.join(", "),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
  },
  // Sets only the spend limit: the plan and Stripe ids on the row stay as
  // they are, even if a webhook changed them a moment ago.
  async setSpendLimit(scope, cents) {
    await db.send(
      new UpdateItemCommand({
        TableName,
        Key: key(billing.billingId(scope)),
        UpdateExpression: "SET spendLimitCents = :cents, #scope = :scope, #updated = :now",
        ExpressionAttributeNames: { "#scope": "scope", "#updated": "updated" },
        ExpressionAttributeValues: {
          ":cents": { N: String(cents) },
          ":scope": { S: scope },
          ":now": { N: String(Math.floor(Date.now() / 1000)) },
        },
      }),
    );
  },
  async startPilot(scope, now) {
    try {
      await db.send(
        new UpdateItemCommand({
          TableName,
          Key: key(billing.billingId(scope)),
          UpdateExpression: "SET pilotStartedAt = :now, plan = if_not_exists(plan, :free), #s = :scope",
          ConditionExpression: "attribute_not_exists(pilotStartedAt) AND (attribute_not_exists(plan) OR plan = :free)",
          ExpressionAttributeNames: { "#s": "scope" },
          ExpressionAttributeValues: { ":now": { N: String(now) }, ":free": { S: "free" }, ":scope": { S: scope } },
        }),
      );
    } catch (e) {
      if (e.name !== "ConditionalCheckFailedException") throw e;
    }
  },
  async getUsage(scope, month) {
    return billing.decodeUsage(await get(billing.usageId(scope, month)));
  },
  // The workspace month row and the account-wide day row move in one
  // transaction, so a refusal by either counts nothing.
  async addUsage(
    scope,
    month,
    { callCostCents, callLimit, spendLimitCents, day, dailyLimitCents },
  ) {
    if (callLimit <= 0) return "plan";
    if (spendLimitCents < callCostCents) return "spend";
    const daily = typeof day === "string" && Number.isInteger(dailyLimitCents);
    if (daily && dailyLimitCents < callCostCents) return "day";
    const id = billing.usageId(scope, month);
    const purgeAt = Math.floor(
      Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 2) / 1000,
    );
    const items = [
      {
        Update: {
          TableName,
          Key: key(id),
          UpdateExpression: "SET purgeAt = :ttl ADD calls :one, spendCents :cost",
          ConditionExpression:
            "attribute_not_exists(calls) OR (calls < :callLimit AND spendCents <= :spendMax)",
          ExpressionAttributeValues: {
            ":ttl": { N: String(purgeAt) },
            ":one": { N: "1" },
            ":cost": { N: String(callCostCents) },
            ":callLimit": { N: String(callLimit) },
            ":spendMax": { N: String(spendLimitCents - callCostCents) },
          },
        },
      },
    ];
    if (daily) {
      const dayEnd = Math.floor(Date.parse(day + "T00:00:00Z") / 1000) + 3 * 86400;
      items.push({
        Update: {
          TableName,
          Key: key(billing.dailyId(day)),
          UpdateExpression: "SET purgeAt = :ttl ADD spendCents :cost",
          ConditionExpression:
            "attribute_not_exists(spendCents) OR spendCents <= :dayMax",
          ExpressionAttributeValues: {
            ":ttl": { N: String(dayEnd) },
            ":cost": { N: String(callCostCents) },
            ":dayMax": { N: String(dailyLimitCents - callCostCents) },
          },
        },
      });
    }
    for (let attempt = 0; ; attempt++) {
    try {
      await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
      return "ok";
    } catch (e) {
      if (e.name !== "TransactionCanceledException") throw e;
      const reasons = (e.CancellationReasons || []).map((r) => r?.Code);
      // Many workspaces share the day row; retry a conflict a few times.
      if (!reasons.includes("ConditionalCheckFailed")) {
        if (attempt < 3 && reasons.includes("TransactionConflict")) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1) + Math.random() * 25));
          continue;
        }
        throw e;
      }
      if (reasons[0] !== "ConditionalCheckFailed" && reasons[1] === "ConditionalCheckFailed")
        return "day";
      const usage = await get(id);
      const spend = Number(usage?.spendCents?.N || 0) + callCostCents;
      return spend > spendLimitCents ? "spend" : "plan";
    }
    }
  },
};
async function limit(bucket, amount, seconds) {
  const window = Math.floor(Date.now() / 1000 / seconds);
  try {
    await db.send(
      new UpdateItemCommand({
        TableName,
        Key: key("rate:" + bucket + ":" + window),
        UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
        ConditionExpression:
          "attribute_not_exists(attempts) OR attempts < :limit",
        ExpressionAttributeValues: {
          ":one": { N: "1" },
          ":limit": { N: String(amount) },
          ":ttl": { N: String((window + 2) * seconds) },
        },
      }),
    );
    return true;
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return false;
    throw e;
  }
}
const queue = process.env.UNTL_RETIREMENTS;
const blobs = require("./workspace-blobs.js")({ db, queue, get, hash });
async function load(scope) {
  const meta = await get(scope);
  if (!meta) return {};
  if (meta.blob) return { meta, bytes: await blobs.read(scope, meta) };
  const parts = await Promise.all(
    Array.from({ length: Number(meta.parts.N) }, (_, i) =>
      get(scope + ":" + i),
    ),
  );
  if (parts.some((p) => !p || p.rev.S !== meta.rev.S))
    throw Object.assign(Error(), { name: "ConcurrentChange" });
  return {
    meta,
    bytes: gunzipSync(Buffer.concat(parts.map((p) => p.payload.B)), {
      maxOutputLength: 32000000,
    }),
  };
}
async function save(
  scope,
  prior,
  bytes,
  expiry,
  lookups,
  retirement,
  archive,
  agentDrafts = false,
  draftDone = null,
) {
  if (bytes.length > blobs.MAX_BYTES || lookups.length > 85) return false;
  const packed = gzipSync(bytes, { level: 3 }),
    rev = { S: nonce() },
    chunks = [];
  const spill = bytes.length > 32000000 || packed.length > 9 * 340000;
  if (!spill) {
    for (let i = 0; i < packed.length; i += 340000)
      chunks.push(packed.subarray(i, i + 340000));
  }
  const put = (id, fields, condition = {}) => ({
    Put: {
      TableName,
      Item: { ...key(id), ...ttl(expiry), ...fields },
      ...condition,
    },
  });
  const changes = [
    put(
      scope,
      spill
        ? { rev, parts: { N: "0" }, blob: { S: blobs.key(scope, rev) }, size: { N: String(bytes.length) } }
        : { rev, parts: { N: String(chunks.length) } },
      prior
        ? {
            ConditionExpression: "rev = :prev",
            ExpressionAttributeValues: { ":prev": prior.rev },
          }
        : { ConditionExpression: "attribute_not_exists(id)" },
    ),
  ];
  chunks.forEach((p, i) =>
    changes.push(put(scope + ":" + i, { rev, payload: { B: p } })),
  );
  for (let i = chunks.length; i < Number(prior?.parts.N || 0); i++)
    changes.push({ Delete: { TableName, Key: key(scope + ":" + i) } });
  for (const id of new Set(lookups)) {
    const until = id.startsWith("product:")
      ? Math.floor(Date.now() / 1000) + 90 * 86400
      : id.startsWith("agent:")
        ? Math.floor(Date.now() / 1000) + 86400
        : id.startsWith("sid:")
          ? Math.floor(Date.now() / 1000) + 604800
          : id.startsWith("pair:")
            ? Math.floor(Date.now() / 1000) + 600
            : 0;
    changes.push(
      put(id, {
        scope: { S: scope },
        ...(id.startsWith("agent:") ? { drafts: { BOOL: agentDrafts } } : {}),
        ...ttl(expiry || until),
      }),
    );
  }
  if (draftDone)
    changes.push(
      put(draftDone.id, {
        scope: { S: scope },
        state: { S: "done" },
        purgeAt: { N: String(draftDone.until) },
      }),
    );
  // No successful launch can lose its cleanup job between two independent writes.
  if (retirement) {
    const job = queueItem(scope, retirement.id, retirement.deadline);
    changes.push({ Put: { TableName: queue, Item: job } });
  }
  if (archive) {
    const job = queueItem(
      scope,
      archive.id,
      archive.deadline,
      archive.deadline,
      true,
    );
    changes.push({ Put: { TableName: queue, Item: job } });
  }
  if (spill || prior?.blob) {
    await blobs.commit(scope, prior, packed, changes);
  } else {
    await db.send(new TransactWriteItemsCommand({ TransactItems: changes }));
  }
  return true;
}
function invoke(dir, request, mode = "--invoke", nexus = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      ...(request.host === "app.untl.fyi"
        ? {
            UNTL_SLACK_BRIDGE_KEY: nonce(),
            UNTL_SLACK_CONNECTED: "1",
            UNTL_SLACK_PRIVATE_USER: request.pilot?.user || "private",
            ...(request.pilot
              ? {
                  UNTL_SLACK_INVOKE: "1",
                  UNTL_SLACK_TEAM: request.pilot.team,
                  UNTL_SLACK_CHANNEL: request.pilot.channel,
                }
              : {}),
          }
        : {}),
      UNTL_DB: path.join(dir, "account.db"),
      UNTL_LICENSE_FILE: path.join(dir, "operator.license"),
    };
    if (nexus.key) env.UNTL_FIREWORKS_KEY = nexus.key;
    else delete env.UNTL_FIREWORKS_KEY;
    if (nexus.hosted) env.UNTL_NEXUS_HOSTED = "1";
    else delete env.UNTL_NEXUS_HOSTED;
    if (nexus.expires) env.UNTL_DEMO_EXPIRY_MS = String(nexus.expires * 1000);
    else delete env.UNTL_DEMO_EXPIRY_MS;
    if (nexus.scope) env.UNTL_WORKSPACE_SCOPE = nexus.scope;
    else delete env.UNTL_WORKSPACE_SCOPE;
    if (nexus.voice) env.UNTL_VOICE_AVAILABLE = "1";
    else delete env.UNTL_VOICE_AVAILABLE;
    if (nexus.prepare) env.UNTL_BUILD_PREPARE = "1";
    else delete env.UNTL_BUILD_PREPARE;
    if (nexus.github) env.UNTL_GITHUB_APP = nexus.github;
    else delete env.UNTL_GITHUB_APP;
    if (nexus.mobbinClient) env.UNTL_MOBBIN_PUBLIC_CLIENT = nexus.mobbinClient;
    else delete env.UNTL_MOBBIN_PUBLIC_CLIENT;
    if (nexus.connectors) env.UNTL_CONNECTORS_KEY = nexus.connectors;
    else delete env.UNTL_CONNECTORS_KEY;
    if (nexus.plan) env.UNTL_PLAN = nexus.plan;
    else delete env.UNTL_PLAN;
    if (nexus.sandbox) env.UNTL_SANDBOX = "1";
    else delete env.UNTL_SANDBOX;
    delete env.UNTL_GITHUB_TOKEN;
    const child = execFile(
      path.join(__dirname, "untl"),
      [mode],
      {
        cwd: dir,
        env,
        maxBuffer: 5 * 1024 * 1024,
        timeout: 119000,
      },
      (e, out, stderr) => {
        for (const line of (stderr || "").split("\n")) {
          if (/^Nexus HTTP [0-9]{3} (context|quota|access|policy|other)$/.test(line)) console.warn(line);
          // One fixed-field JSON line per Mobbin lookup (src/oauth/mobbin.rs
          // log_line): status, time, error kind, card count. No token, no prompt.
          else if (/^Mobbin search \{[\x20-\x7e]{1,600}\}$/.test(line)) console.log(line);
        }
        if (e) return reject(Error("Operator invocation failed"));
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(Error("Invalid operator response"));
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify(request));
  });
}
// Move the drafts an anonymous sandbox visitor built into the account they
// just created in the same browser. The sandbox and the new account live in
// separate workspace databases, so the Rust binary copies the rows.
async function adoptWorkspace(dir, fromScope) {
  const { bytes } = await load(fromScope);
  if (!bytes) return;
  const sandboxDb = path.join(dir, "sandbox.db");
  await writeFile(sandboxDb, bytes, { mode: 0o600 });
  await new Promise((resolve, reject) => {
    const child = execFile(
      path.join(__dirname, "untl"),
      ["--adopt"],
      {
        cwd: dir,
        env: {
          ...process.env,
          UNTL_DB: path.join(dir, "account.db"),
          UNTL_SANDBOX_DB: sandboxDb,
          UNTL_LICENSE_FILE: path.join(dir, "operator.license"),
        },
        maxBuffer: 5 * 1024 * 1024,
        timeout: 20000,
      },
      (e, out) => {
        if (e) return reject(Error("Could not move the draft to the new account"));
        try {
          const reply = JSON.parse(out);
          if (!reply || reply.ok !== true) throw Error("bad reply");
          resolve();
        } catch {
          reject(Error("Could not move the draft to the new account"));
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end("{}");
  });
}

// Push the current "Made with Untl" footer flag to every live hosted app of
// a workspace after its plan changes. The Rust binary lists the apps and the
// runtime updates them; a failure never fails the billing change, and the
// next release or plan change sends it again.
async function pushFooter(scope, plan) {
  try {
    const [{ bytes }, license] = await Promise.all([load(scope), get("operator-license")]);
    if (!bytes || !license?.value?.S) return;
    const dir = await mkdtemp("/tmp/untl-footer-");
    try {
      await writeFile(path.join(dir, "account.db"), bytes, { mode: 0o600 });
      await writeFile(path.join(dir, "operator.license"), license.value.S, { mode: 0o600 });
      await new Promise((resolve) => {
        const child = execFile(
          path.join(__dirname, "untl"),
          ["--footer"],
          {
            cwd: dir,
            env: {
              ...process.env,
              UNTL_DB: path.join(dir, "account.db"),
              UNTL_LICENSE_FILE: path.join(dir, "operator.license"),
              UNTL_PLAN: plan,
            },
            maxBuffer: 5 * 1024 * 1024,
            timeout: 20000,
          },
          () => resolve(),
        );
        child.stdin.on("error", () => resolve());
        child.stdin.end("{}");
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn("Footer update failed", e?.name || "Error");
  }
}

// Invoke the guest runtime Lambda for live record and step control. Uses a
// signed HTTPS request so the operator bundle needs no extra SDK package.
async function invokeRuntime(payload, functionName = "untl-runtime-v1", queued = false) {
  const { defaultProvider } = require("@aws-sdk/credential-provider-node");
  const credentials = await defaultProvider()();
  const region = process.env.AWS_REGION || "us-east-1";
  const host = "lambda." + region + ".amazonaws.com";
  const path = "/2015-03-31/functions/" + functionName + "/invocations";
  const body = Buffer.from(JSON.stringify(payload));
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const headers = { "content-type": "application/json", host, "x-amz-date": amzDate };
  // Lambda queues the call and answers 202 at once, without a result.
  if (queued) headers["x-amz-invocation-type"] = "Event";
  if (credentials.sessionToken) headers["x-amz-security-token"] = credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => name + ":" + String(headers[name]).trim() + "\n").join("");
  const signedHeaders = names.join(";");
  const payloadHash = createHash("sha256").update(body).digest("hex");
  const canonical = "POST\n" + path + "\n\n" + canonicalHeaders + "\n" + signedHeaders + "\n" + payloadHash;
  const scope = date + "/" + region + "/lambda/aws4_request";
  const toSign = "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" +
    createHash("sha256").update(canonical).digest("hex");
  const mac = (key, data) => createHmac("sha256", key).update(data).digest();
  const signing = mac(mac(mac(mac("AWS4" + credentials.secretAccessKey, date), region), "lambda"), "aws4_request");
  const signature = createHmac("sha256", signing).update(toSign).digest("hex");
  headers.authorization = "AWS4-HMAC-SHA256 Credential=" + credentials.accessKeyId + "/" + scope +
    ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
  return new Promise((resolve, reject) => {
    const request = https.request({ host, path, method: "POST", headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        if (queued) return response.statusCode === 202 ? resolve({ queued: true }) : reject(Error("Not queued"));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(Error("Invalid runtime response"));
        }
      });
    });
    request.setTimeout(12000, () => request.destroy(Error("Runtime timed out")));
    request.on("error", reject);
    request.end(body);
  });
}
const builds = require("./builds.js")({
  db, TableName, key, get, load, save, readNexusKey, releaseBuildSlot, nonce, hash,
  bin: path.join(__dirname, "untl"),
  invokeSelf: (payload) =>
    invokeRuntime(payload, process.env.AWS_LAMBDA_FUNCTION_NAME, true),
});
const aguiRuns = require("./agui.js")({
  db, TableName, key, get, builds, nonce, hash,
});
// Steps share this function with the studio. Keep most of it free. This runs
// before a step starts, so a busy moment never marks a record as failed.
async function stepBurst() {
  const burst = Math.floor(Date.now() / 10000);
  try {
    await db.send(new UpdateItemCommand({
      TableName, Key: key("stepburst:" + burst),
      UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
      ExpressionAttributeValues: {
        ":one": { N: "1" }, ":limit": { N: "40" },
        ":ttl": { N: String(burst * 10 + 60) },
      },
    }));
    return true;
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return false;
    throw e;
  }
}
async function reserveStep(mark, demo) {
  const day = new Date().toISOString().slice(0, 10);
  const midnight = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + 1);
  const items = [], labels = [];
  if (valid(mark)) {
    items.push({
      Update: {
        TableName, Key: key("stepws:" + mark + ":" + day),
        UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
        ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
        ExpressionAttributeValues: {
          ":one": { N: "1" }, ":limit": { N: String(demo ? 100 : 400) },
          ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
        },
      },
    });
    labels.push("workspace");
  }
  items.push({
    Update: {
      TableName, Key: key("stepday:" + day),
      UpdateExpression: "SET purgeAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :limit",
      ExpressionAttributeValues: {
        ":one": { N: "1" }, ":limit": { N: "1500" },
        ":ttl": { N: String(Math.floor(midnight / 1000) + 2 * 86400) },
      },
    },
  });
  labels.push("day");
  for (let attempt = 0; ; attempt++) {
    try {
      await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
      return null;
    } catch (e) {
      if (e.name === "TransactionCanceledException") {
        const reasons = e.CancellationReasons || [];
        const hit = labels.find((label, i) => reasons[i]?.Code === "ConditionalCheckFailed" && label);
        if (hit) return hit;
        if (attempt < 3 && reasons.some((r) => r?.Code === "TransactionConflict")) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
      }
      throw e;
    }
  }
}
function runStepBinary(step, steps, kind, input, tools) {
  return Promise.all([readNexusKey(), tools ? readGithubApp() : ""]).then(([nexusKey, github]) => {
    if (!nexusKey) return { ok: false, error: "AI steps are not available right now." };
    return new Promise((resolve) => {
      const env = { ...process.env, UNTL_FIREWORKS_KEY: nexusKey };
      delete env.UNTL_GITHUB_TOKEN;
      if (github) env.UNTL_GITHUB_APP = github;
      const child = execFile(path.join(__dirname, "untl"), ["--step"], {
        cwd: "/tmp", env, maxBuffer: 1024 * 1024, timeout: 27000,
      }, (e, out) => {
        if (e) return resolve({ ok: false, error: "Nexus could not run this step. Try again in a moment." });
        try { resolve(JSON.parse(out)); }
        catch { resolve({ ok: false, error: "Nexus could not run this step. Try again in a moment." }); }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ steps: steps || [step], step: step.name, kind, input,
        ...(tools ? { tools } : {}) }));
    });
  });
}
async function stepRoute(event, host) {
  if (event.headers?.origin && event.headers.origin !== "https://" + host)
    return error(403, "Use this address.");
  if (!event.headers?.origin && event.headers?.["sec-fetch-site"] && !["none", "same-origin"].includes(event.headers["sec-fetch-site"]))
    return error(403, "Use this address.");
  if (!/^application\/json(?:;|$)/i.test(event.headers?.["content-type"] || ""))
    return error(415, "Send JSON.");
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64").toString()
    : event.body || "";
  if (Buffer.byteLength(raw) > 200000) return error(413, "Request is too large.");
  let body;
  try { body = JSON.parse(raw); } catch { return error(400, "Invalid JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((k) => !["step", "id"].includes(k)) ||
      typeof body.step !== "string" || !body.step ||
      (body.id !== undefined && body.id !== null && typeof body.id !== "string"))
    return error(400, "Invalid request.");
  const token = event.rawPath.slice("/api/steps/".length);
  return runStep(token, body.step, body.id ?? null);
}
// One AI step on the guest runtime: begin, allowance, model, end. The page
// route and the webhook task share it, so both count against the same limits.
async function runStep(token, stepName, recordId) {
  const body = { step: stepName, id: recordId };
  let begin;
  try {
    if (!(await stepBurst()))
      return error(429, "AI steps are busy. Try again in a few seconds.", "live_rate");
    begin = await invokeRuntime({ op: "step-begin", token, step: body.step, id: body.id ?? null });
  } catch {
    return error(503, "Could not start this step. Try again in a moment.");
  }
  if (!begin?.ok) return error(begin?.status || 400, begin?.error || "Could not start this step.");
  const info = begin.result;
  const endFailure = (errorMessage) => invokeRuntime({
    op: "step-end", appId: info.appId, kind: info.kind, step: info.step.name,
    recordId: info.recordId ?? null, mark: info.mark ?? null, ok: false, error: errorMessage,
    model: "", tokens: 0, ms: 0, cost: 0, forV: info.forV ?? null, count: info.count || 0, report: null,
  }).catch(() => {});
  let blocked;
  try {
    blocked = await reserveStep(info.workspace, info.demo);
  } catch {
    await endFailure("AI steps are not available right now.");
    return error(503, "AI steps are not available right now.");
  }
  if (blocked) {
    await endFailure("AI steps are not available right now.");
    if (blocked === "day")
      return error(429, "AI steps have reached today's site limit. Try again tomorrow.");
    return error(429, info.demo
      ? "This demo has used its AI steps for today."
      : "You have used today's AI steps. Try again tomorrow.");
  }
  // A step with read tools gets its record and the owner's tool settings from
  // the runtime. They go to the Rust process only.
  const tools = info.record && info.hands ? { record: info.record, hands: info.hands } : null;
  const reply = await runStepBinary(info.step, info.steps, info.kind, info.input, tools);
  const ok = reply.ok === true;
  const errorMessage = ok ? null : (reply.error || "The AI reply did not match the required fields.");
  const report = ok ? { output: reply.output, at: Date.now(), count: info.count || 0 } : null;
  let end;
  try {
    end = await invokeRuntime({
      op: "step-end", appId: info.appId, kind: info.kind, step: info.step.name,
      recordId: info.recordId ?? null, mark: info.mark ?? null, ok,
      output: ok ? reply.output : null, error: errorMessage,
      model: reply.model || "", tokens: reply.tokens || 0, ms: reply.ms || 0,
      cost: reply.cost || 0, forV: info.forV ?? null, count: info.count || 0, report,
      ...(ok && typeof reply.head === "string" ? { head: reply.head } : {}),
    });
  } catch {
    await endFailure("AI steps are not available right now.");
    return error(503, "Could not save this step result. Try again in a moment.");
  }
  if (!end?.ok) return error(end?.status || 500, end?.error || "Could not save this step result.");
  if (info.kind === "all") {
    if (!ok) return error(400, errorMessage);
    return { statusCode: 200, headers, body: JSON.stringify({ report }) };
  }
  return { statusCode: 200, headers, body: JSON.stringify({ record: end.result?.record ?? null }) };
}
function runAssistBinary(info) {
  return readNexusKey().then((nexusKey) => {
    if (!nexusKey) return { ok: false, error: "The assistant is not available right now." };
    return new Promise((resolve) => {
      const env = { ...process.env, UNTL_FIREWORKS_KEY: nexusKey };
      const child = execFile(path.join(__dirname, "untl"), ["--assist"], {
        cwd: "/tmp", env, maxBuffer: 1024 * 1024, timeout: 27000,
      }, (e, out) => {
        if (e) return resolve({ ok: false, error: "The assistant could not answer. Try again in a moment." });
        try { resolve(JSON.parse(out)); }
        catch { resolve({ ok: false, error: "The assistant could not answer. Try again in a moment." }); }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({
        title: info.title || "", assistant: info.assistant, steps: info.steps || [],
        records: info.records || [], fields: info.fields || [], total: info.total || 0,
        truncated: info.truncated === true, answers: info.answers ?? null,
        tables: info.tables || [], links: info.links || [],
        question: info.question, turns: info.turns || [],
      }));
    });
  });
}
async function assistRoute(event, host) {
  if (event.headers?.origin && event.headers.origin !== "https://" + host)
    return error(403, "Use this address.");
  if (!event.headers?.origin && event.headers?.["sec-fetch-site"] && !["none", "same-origin"].includes(event.headers["sec-fetch-site"]))
    return error(403, "Use this address.");
  if (!/^application\/json(?:;|$)/i.test(event.headers?.["content-type"] || ""))
    return error(415, "Send JSON.");
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64").toString()
    : event.body || "";
  if (Buffer.byteLength(raw) > 200000) return error(413, "Request is too large.");
  let body;
  try { body = JSON.parse(raw); } catch { return error(400, "Invalid JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((k) => !["question", "turns"].includes(k)) ||
      typeof body.question !== "string" || !body.question.trim() ||
      [...body.question.trim()].length > 500)
    return error(400, "Ask a question of 1 to 500 characters.");
  const turns = body.turns === undefined ? [] : body.turns;
  if (!Array.isArray(turns) || turns.length > 6 ||
      turns.some((t) => !t || typeof t !== "object" || Array.isArray(t) ||
        Object.keys(t).some((k) => !["role", "text"].includes(k)) ||
        !["person", "assistant"].includes(t.role) ||
        typeof t.text !== "string" || [...t.text].length > 600))
    return error(400, "Turns must be up to 6 earlier messages with a role and text.");
  const token = event.rawPath.slice("/api/assist/".length);
  let begin;
  try {
    if (!(await stepBurst()))
      return error(429, "The assistant is busy. Try again in a few seconds.", "live_rate");
    begin = await invokeRuntime({ op: "assist-begin", token, question: body.question, turns });
  } catch {
    return error(503, "Could not start the assistant. Try again in a moment.");
  }
  if (!begin?.ok) return error(begin?.status || 400, begin?.error || "Could not start the assistant.");
  const info = begin.result;
  const endFailure = (errorMessage) => invokeRuntime({
    op: "assist-end", appId: info.appId, ok: false, error: errorMessage,
    model: "", tokens: 0, ms: 0, cost: 0,
  }).catch(() => {});
  let blocked;
  try {
    blocked = await reserveStep(info.workspace, info.demo);
  } catch {
    await endFailure("The assistant is not available right now.");
    return error(503, "The assistant is not available right now.");
  }
  if (blocked) {
    await endFailure("The assistant is not available right now.");
    if (blocked === "day")
      return error(429, "The assistant has reached today's site limit. Try again tomorrow.");
    return error(429, info.demo
      ? "This demo has used its AI steps for today."
      : "You have used today's AI steps. Try again tomorrow.");
  }
  const reply = await runAssistBinary(info);
  const ok = reply.ok === true;
  const errorMessage = ok ? null : (reply.error || "The assistant could not answer. Try again in a moment.");
  let end;
  try {
    end = await invokeRuntime({
      op: "assist-end", appId: info.appId, ok,
      answer: ok ? reply.answer : null, sources: ok ? reply.sources || [] : [],
      actions: ok ? reply.actions || [] : [], error: errorMessage,
      model: reply.model || "", tokens: reply.tokens || 0, ms: reply.ms || 0, cost: reply.cost || 0,
    });
  } catch {
    await endFailure("The assistant is not available right now.");
    return error(503, "Could not save this answer. Try again in a moment.");
  }
  if (!end?.ok) return error(end?.status || 500, end?.error || "Could not save this answer.");
  if (!ok) return error(400, errorMessage);
  return { statusCode: 200, headers, body: JSON.stringify({
    answer: reply.answer, sources: reply.sources || [], actions: reply.actions || [],
    receipt: { model: reply.model || "", tokens: reply.tokens || 0, ms: reply.ms || 0 },
  }) };
}
async function voiceRoute(event, host) {
  return voice.handle(event, host, {
    readKey: readVoiceKey,
    reserve: (mark, demo, now) =>
      voice.reserveVoice(db, TableName, TransactWriteItemsCommand, mark, demo, now),
    transcribe: (key, bytes, type) => voice.transcribe(key, bytes, type),
    begin: (token) => invokeRuntime({ op: "voice-begin", token }),
    owner: async (session) => {
      if (!valid(session)) return null;
      const sid = await get("sid:" + hash(session));
      const scope = sid?.scope.S;
      const prefix = host === "demo.untl.fyi" ? "demo:" : "account:";
      const sandboxHere = host === "app.untl.fyi" && scope?.startsWith("demo:");
      if (!scope?.startsWith(prefix) && !sandboxHere) return null;
      // A viewer of a shared workspace changes nothing, so spends no voice.
      if (sid?.member?.BOOL === true && sid?.role?.S === "viewer") return null;
      const { meta } = await load(scope);
      if (!meta) return null;
      return { mark: hash(scope), demo: scope.startsWith("demo:") };
    },
    now: () => Date.now(),
  });
}
// An owner's own subdomain: Rust checks and records, then the operator adds
// the certificate and the API Gateway mapping.
const DOMAIN_ROUTE = /^\/api\/apps\/[0-9a-f]{64}\/domain$/;

const minuteKey = (ms) => String(ms).padStart(16, "0");
function queueItem(scope, id, deadline, at = deadline, archive = false) {
  if (!queue || !valid(id) || !Number.isSafeInteger(deadline))
    throw Error("Invalid closeout");
  return {
    bucket: { S: "pending" },
    due: { S: minuteKey(at) + ":" + id + (archive ? ":archive" : "") },
    ...(archive ? { archive: { BOOL: true } } : {}),
    scope: { S: scope },
    app: { S: id },
    deadline: { N: String(deadline) },
  };
}
async function finish(job, license) {
  const scope = job.scope.S,
    id = job.app.S,
    deadline = Number(job.deadline.N);
  if (
    !/^(?:account|demo):[a-f0-9]{64}$/.test(scope) ||
    !valid(id) ||
    deadline > Date.now()
  )
    throw Error("Invalid queued job");
  const { meta, bytes } = await load(scope);
  const discard = !meta && scope.startsWith("demo:");
  if (!meta && !discard) throw Error("Unknown owner");
  const dir = await mkdtemp("/tmp/untl-retire-");
  try {
    await writeFile(path.join(dir, "operator.license"), license, {
      mode: 0o600,
    });
    if (bytes)
      await writeFile(path.join(dir, "account.db"), bytes, { mode: 0o600 });
    const closed = await invoke(
      dir,
      { id, deadline, discard, archive: job.archive?.BOOL === true },
      "--retire",
    );
    if (!closed.retired) throw Error("Retirement failed");
    if (!discard) {
      const changed = await readFile(path.join(dir, "account.db"));
      if (
        !bytes.equals(changed) &&
        !(await save(
          scope,
          meta,
          changed,
          Number(meta.purgeAt?.N || 0),
          [],
          null,
          closed.archive,
        ))
      )
        throw Error("Archive exceeds workspace size");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function sweep(context) {
  // Read only due entries. Any overlapping sweeps are safe: closing an
  // already closed app is idempotent and workspace saves compare revisions.
  const response = await db.send(
    new QueryCommand({
      TableName: queue,
      ConsistentRead: true,
      Limit: 32,
      KeyConditionExpression: "#bucket = :pending AND #due <= :now",
      ExpressionAttributeNames: { "#bucket": "bucket", "#due": "due" },
      ExpressionAttributeValues: {
        ":pending": { S: "pending" },
        ":now": { S: minuteKey(Date.now()) + ":~" },
      },
    }),
  );
  let retired = 0,
    failed = 0;
  const jobs = response.Items || [];
  if (jobs.length === 0) return { retired, failed };
  const license = (await get("operator-license"))?.value?.S;
  if (!license) throw Error("Operator unavailable");
  for (const job of jobs) {
    if (context?.getRemainingTimeInMillis?.() < 30000) break;
    const removal = {
      TableName: queue,
      Key: { bucket: job.bucket, due: job.due },
    };
    try {
      await finish(job, license);
      await db.send(new DeleteItemCommand(removal));
      retired++;
    } catch {
      // Move a failed job behind newer work. Never delete it without a retry.
      failed++;
      const replacement = queueItem(
        job.scope.S,
        job.app.S,
        Number(job.deadline.N),
        Date.now() + 120000,
        job.archive?.BOOL === true,
      );
      try {
        await db.send(
          new TransactWriteItemsCommand({
            TransactItems: [
              {
                Delete: {
                  ...removal,
                  ConditionExpression: "attribute_exists(due)",
                },
              },
              { Put: { TableName: queue, Item: replacement } },
            ],
          }),
        );
      } catch {
        /* Another worker completed it, or the original job is still pending. */
      }
    }
  }
  console.info("Untl idle closeout", JSON.stringify({ retired, failed }));
  return { retired, failed };
}

// GitHub calls this when a pull request or issue changes. The signature is
// checked here, the answer comes at once, and the work runs in a second,
// queued call of this Lambda.
async function hookRoute(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64")
    : Buffer.from(event.body || "");
  if (raw.length > 4000000) return error(413, "Request is too large.");
  const text = await readGithubApp();
  if (!text) return error(503, "GitHub is not set up.");
  const hook = github.readHook(raw, event.headers, JSON.parse(text).webhook_secret);
  if (hook.status === 401) return error(401, "Bad signature.");
  if (hook.status === 400) return error(400, "Invalid JSON.");
  const accepted = { statusCode: 202, headers, body: JSON.stringify({ ok: true }) };
  if (!hook.target) return accepted;
  const { installation, repo } = hook.target;
  const scope = (await get("gh:" + installation))?.scope?.S;
  if (!scope?.startsWith("account:")) return accepted;
  try {
    await invokeRuntime({ task: "untl.hands.v1", scope, installation, repo },
      process.env.AWS_LAMBDA_FUNCTION_NAME, true);
  } catch (e) {
    console.error("Hands task not queued", e.name);
    return error(503, "Try again.");
  }
  return accepted;
}
// The queued webhook work: sync the apps that watch the repository, run their
// automatic steps through the same step route as a page, then the automatic
// actions the owner allowed. Each post is guarded by its write key.
async function handsTask(event, context) {
  const { scope, installation, repo } = event;
  if (!github.validTask(event)) throw Error("Invalid hands task");
  const license = (await get("operator-license"))?.value?.S;
  const githubApp = await readGithubApp();
  if (!license || !githubApp) throw Error("Operator unavailable");
  const inWorkspace = async (request, keep) => {
    const { meta, bytes } = await load(scope);
    if (!meta) return null;
    const dir = await mkdtemp("/tmp/untl-hands-");
    try {
      await writeFile(path.join(dir, "operator.license"), license, { mode: 0o600 });
      if (bytes) await writeFile(path.join(dir, "account.db"), bytes, { mode: 0o600 });
      const connectors = await readConnectorsKey();
      const reply = await invoke(dir, request, "--hands", { github: githubApp, scope, connectors });
      const changed = await readFile(path.join(dir, "account.db"));
      if (keep && !bytes?.equals(changed))
        await save(scope, meta, changed, Number(meta.purgeAt?.N || 0), [], null, null);
      return reply;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const plan = await inWorkspace({ installation, repo }, true);
  const act = [];
  let steps = 0;
  for (const app of plan?.apps || []) {
    for (const record of app.run || []) {
      for (const step of app.steps || []) {
        if (context?.getRemainingTimeInMillis?.() < 35000) break;
        const result = await runStep(app.token, step, record);
        steps++;
        if (result.statusCode !== 200) break;
      }
      for (const action of app.actions || []) act.push({ app: app.app, action, record });
    }
  }
  const done = act.length ? await inWorkspace({ act }, false) : null;
  console.info("Untl hands task", JSON.stringify({ apps: plan?.apps?.length || 0, steps, actions: done?.done?.length || 0 }));
  return { ok: true };
}
async function route(event) {
  // Direct, IAM-authorized pilot traffic is never selected from an HTTP body.
  const pilot = !Object.hasOwn(event, "requestContext") && event.privateSlack;
  if (pilot) {
    if (
      !["link", "plan", "approve", "prepare", "status", "close"].includes(
        pilot.op,
      ) ||
      ![pilot.team, pilot.channel, pilot.user].every(
        (x) => typeof x === "string" && /^[A-Z0-9]+$/.test(x),
      ) ||
      !(
        pilot.channel.startsWith("D") ||
        (pilot.channel.startsWith("C") && event.ownerChannel === pilot.channel)
      )
    )
      return error(403, "Private requests only.");
    event = {
      requestContext: { domainName: "app.untl.fyi", http: { method: "POST" } },
      rawPath: "/api/slack",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(pilot),
    };
  }
  const ctx = event?.requestContext,
    host = ctx?.domainName,
    method = ctx?.http?.method,
    route = event.rawPath;
  if (method === "POST" && route === "/api/github/hook" && host === "app.untl.fyi")
    return hookRoute(event);
  if (method === "POST" && /^\/api\/steps\/[0-9a-f]{64}$/.test(route || "") &&
      ["run.untl.fyi", "app.untl.fyi", "demo.untl.fyi"].includes(host)) {
    return stepRoute(event, host);
  }
  if (method === "POST" && /^\/api\/assist\/[0-9a-f]{64}$/.test(route || "") &&
      ["run.untl.fyi", "app.untl.fyi", "demo.untl.fyi"].includes(host)) {
    return assistRoute(event, host);
  }
  if (method === "POST" && /^\/api\/voice(?:\/[0-9a-f]{64})?$/.test(route || "") &&
      ["run.untl.fyi", "app.untl.fyi", "demo.untl.fyi"].includes(host)) {
    return voiceRoute(event, host);
  }
  const demo = host === "demo.untl.fyi";
  if (!demo && host !== "app.untl.fyi") return error(404, "Unknown workspace.");
  if (
    !["POST", "GET"].includes(method) ||
    !/^\/api\/(?:[a-zA-Z0-9/_-]+|projects\/[a-zA-Z0-9_-]+\/repo\.bundle)$/.test(route) ||
    (route.startsWith("/api/slack") &&
      !pilot &&
      (demo || !["/api/slack/pair", "/api/slack/unlink"].includes(route)))
  )
    return error(404, "Unknown route.");
  // GitHub sends the person back here after an install: a top-level GET from
  // github.com. The Rust handler checks the one-time state against the session.
  const githubReturn = method === "GET" && route === "/api/connections/github/callback";
  const mobbinReturn = method === "GET" && route === "/api/oauth/mobbin/callback";
  const oauthReturn = githubReturn || mobbinReturn;
  // Log what a refused browser sent (no IP, no cookies), so a wrong refusal can be traced.
  const refuse = (why) => {
    console.log("Untl refused origin", JSON.stringify({ why, host, route, method,
      origin: event.headers?.origin ?? null, site: event.headers?.["sec-fetch-site"] ?? null,
      mode: event.headers?.["sec-fetch-mode"] ?? null, agent: String(event.headers?.["user-agent"] || "").slice(0, 160) }));
    return error(403, "Use your workspace address.");
  };
  // WebKit (every iPhone browser) sends `Origin: null` on same-origin calls
  // under our no-referrer policy. Sec-Fetch-Site is set by the browser and no
  // page can forge it, so "null" plus "same-origin" is still a same-site call.
  const nullSameOrigin = event.headers?.origin === "null" && event.headers?.["sec-fetch-site"] === "same-origin";
  if (!oauthReturn && event.headers?.origin && event.headers.origin !== "https://" + host && !nullSameOrigin)
    return refuse("origin");
  // An exact Origin match is the stronger proof of a same-site call; some phone
  // browsers send a wrong Sec-Fetch-Site on same-origin calls. Check it only
  // when there is no Origin header.
  if (
    !oauthReturn &&
    !event.headers?.origin &&
    event.headers?.["sec-fetch-site"] &&
    !["none", "same-origin"].includes(event.headers["sec-fetch-site"])
  )
    return refuse("site");
  if (
    method === "POST" &&
    !/^application\/json(?:;|$)/i.test(event.headers?.["content-type"] || "")
  )
    return error(415, "Send JSON.");
  const source = hash(ctx.http.sourceIp || "local");
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64").toString()
    : event.body || "";
  if (Buffer.byteLength(raw) > 4000000)
    return error(413, "Request is too large.");
  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return error(400, "Invalid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return error(400, "Invalid request.");
  const cookies = (event.cookies || []).join("; ").split(/; */);
  const read = (name) =>
    cookies.find((x) => x.startsWith(name + "="))?.slice(name.length + 1);
  const session = read("__Host-untl_session");
  const agent = event.headers?.authorization?.match(
    /^Bearer (untl_[a-f0-9]{64})$/,
  )?.[1];
  if (
    agent &&
    !/^\/api\/(?:standins|agent\/apps|agent\/drafts|agent\/projects)(?:\/|$)/.test(route)
  )
    return error(403, "Stand-in or agent draft access only.");
  if (
    !agent &&
    /^\/api\/agent\/(?:apps|drafts|projects)(?:\/|$)/.test(route)
  )
    return error(401, "Agent token required.");
  const product = event.headers?.authorization?.match(
    /^Bearer (untlview_[a-f0-9]{64})$/,
  )?.[1];
  if (product && route !== "/api/products/sync")
    return error(403, "Product sync access only.");
  const prefix = demo ? "demo:" : "account:";
  const start = route === "/api/demo" && demo && method === "POST";
  const signup = route === "/api/signup" && method === "POST";
  const login = route === "/api/login" && method === "POST";
  const tryStart = sandbox.tryStart(host, method, route);
  const guest = route.match(/^\/api\/guest\/([0-9a-f]{64})$/);
  // Hosted team workspaces (members.js): an invite link reaches the shared
  // scope it was made in; the workspace list and switch are answered here.
  const invited = demo ? null : route.match(members.INVITE);
  const hostedSpaces = !demo && method === "GET" && route === "/api/workspaces";
  const hostedSwitch = !demo && method === "POST" && route === "/api/workspaces/switch";
  const mstore = members.dynamoStore(db, TableName, key, { GetItemCommand, PutItemCommand, DeleteItemCommand, UpdateItemCommand });
  let sessionRecord = null,
    inviteInfo = null,
    memberEmail = "",
    joinOwn = "",
    attaching = null,
    adoptFrom = null;
  let scope,
    expires = 0;
  const binding = pilot ? "bot:" + hash(pilot.team + ":" + pilot.user) : "";
  if (pilot) {
    const target =
      pilot.op === "link" ? "pair:" + hash(pilot.text.trim()) : binding;
    scope = (await get(target))?.scope.S;
    if (!scope?.startsWith("account:"))
      return error(404, "Connect Slack first.");
  } else if (product) {
    scope = (await get("product:" + hash(product)))?.scope.S;
    if (!scope?.startsWith(prefix))
      return error(401, "Invalid or expired product token.");
  } else if (agent) {
    const grant = await get("agent:" + hash(agent));
    scope = grant?.scope.S;
    if (!scope?.startsWith(prefix))
      return error(401, "Invalid or expired agent token.");
    if (
      /^\/api\/agent\/(?:apps|drafts|projects)(?:\/|$)/.test(route) &&
      grant?.drafts?.BOOL !== true
    )
      return error(
        403,
        "This agent token cannot draft apps. Create a token with app drafting turned on in Studio.",
      );
  } else if (start || signup || login || tryStart) {
    if (demo !== start && !tryStart) return error(403, "Use the correct account type.");
    if (!(await limit(source + ":auth", 30, 600)))
      return error(429, "Too many requests. Try again in a few minutes.");
    if (tryStart) {
      // A visitor trying the builder: strict limits per address and globally.
      if (!(await limit(source + ":try", sandbox.IP_LIMIT, sandbox.IP_WINDOW_SECONDS)))
        return error(
          429,
          "You have reached the limit of free previews for now. Create an account to keep building.",
          "sandbox_rate_ip",
        );
      if (!(await limit("try", sandbox.GLOBAL_LIMIT, sandbox.GLOBAL_WINDOW_SECONDS)))
        return error(
          429,
          "Free previews are at capacity today. Create an account to keep building.",
          "sandbox_rate_global",
        );
      scope = "demo:" + nonce();
      expires = Math.floor(Date.now() / 1000) + sandbox.TTL_SECONDS;
      body = {
        name: "Guest",
        email: nonce().slice(0, 20) + "@demo.invalid",
        password: nonce(),
      };
    } else if (start) {
      if (!(await limit("demo", 500, 86400)))
        return error(429, "The daily demo limit has been reached.");
      scope = prefix + nonce();
      expires = Math.floor(Date.now() / 1000) + 86400;
      body = {
        name: "Guest",
        email: nonce().slice(0, 20) + "@demo.invalid",
        password: nonce(),
      };
    } else {
      if (typeof body.email !== "string") return error(400, "Enter an email.");
      // Signing up from the anonymous sandbox in the same browser keeps the
      // draft: the sandbox session names the workspace to move it from.
      if (signup && !demo) {
        const sid = valid(session) ? await get("sid:" + hash(session)) : null;
        if (sandbox.adoptable(host, sid)) adoptFrom = sid.scope.S;
      }
      scope = prefix + hash(body.email.trim().toLowerCase());
    }
  } else if (guest) {
    scope = (await get("link:" + hash(guest[1])))?.scope.S;
    if (!scope?.startsWith(prefix)) return error(410, "This link has closed.");
  } else if (invited && (invited[2] ? method === "POST" : method === "GET")) {
    inviteInfo = await members.inviteTarget(mstore, invited[1]);
    if (!invited[2]) {
      if (!inviteInfo) return error(410, "This invite link has closed.");
    } else {
      if (!valid(session)) return error(401, "Sign in to continue.");
      const sid = await get("sid:" + hash(session));
      sessionRecord = { scope: sid?.scope.S, own: sid?.own?.S, member: sid?.member?.BOOL === true };
      const checked = members.acceptCheck(sessionRecord, inviteInfo);
      if (checked.refuse) return error(...checked.refuse);
      joinOwn = checked.own;
      memberEmail = inviteInfo.email;
    }
    scope = inviteInfo.scope;
  } else {
    // A GitHub install started on github.com comes back with no Untl session:
    // send the person to Studio with a plain message, not a JSON error.
    const signin = () => mobbinReturn
      ? { statusCode: 303, headers: { location: "/?oauth=mobbin&result=signin#settings/data", "cache-control": "no-store" }, body: "" }
      : githubReturn
      ? { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
          body: '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/?github=signin"><title>GitHub</title><a href="/?github=signin">Back to Untl</a>' }
      : error(401, "Sign in to continue.");
    if (!valid(session)) return signin();
    const sid = await get("sid:" + hash(session));
    scope = sid?.scope.S;
    const sandboxHere = host === "app.untl.fyi" && sandbox.isSandboxScope(scope);
    if (!scope?.startsWith(prefix) && !sandboxHere) return signin();
    sessionRecord = { scope, own: sid?.own?.S, member: sid?.member?.BOOL === true, role: sid?.role?.S };
    if (sandboxHere && (hostedSpaces || hostedSwitch))
      return error(404, "Unknown route.");
    if (hostedSpaces)
      return { statusCode: 200, headers, body: JSON.stringify({ workspaces: await members.listWorkspaces(mstore, sessionRecord) }) };
    if (hostedSwitch) {
      const target = await members.switchTarget(mstore, sessionRecord, body.workspace);
      if (!target) return error(404, "This workspace was not found.");
      if (target.kind === "own") {
        await members.switchOwn(mstore, session, target.scope);
        const workspaces = await members.listWorkspaces(mstore, { ...sessionRecord, scope: target.scope });
        return { statusCode: 200, headers, body: JSON.stringify({ workspaces }) };
      }
      // The shared database makes a session row for this member; then the
      // session is mapped to it below.
      attaching = target;
      scope = target.scope;
      memberEmail = target.email;
    }
  }
  const sandboxScope = !demo && sandbox.isSandboxScope(scope);
  if (sandboxScope && !tryStart) {
    const refused = sandbox.blocked(method, route);
    if (refused) return error(403, refused.message, refused.code);
  }
  const build = builds.ROUTE.exec(route);
  if (build && !guest && !agent && !product) {
    if (method !== (build[2] ? "POST" : "GET")) return error(404, "Unknown route.");
    const reply = await builds.show(build[1], scope, session, !!build[2]);
    if (!reply) return error(404, "This build was not found.");
    return { statusCode: 200, headers, body: JSON.stringify(reply) };
  }
  const aguiRunRoute = aguiRuns.RUN_ROUTE.exec(route);
  if (aguiRunRoute && !guest && !agent && !product) {
    const stopping = aguiRunRoute[2] === "/cancel";
    if (aguiRunRoute[2] !== (stopping ? "/cancel" : "/events")) return error(404, "Unknown route.");
    if (method !== (stopping ? "POST" : "GET")) return error(404, "Unknown route.");
    if (sessionRecord?.role === "viewer")
      return error(403, "Your role in this workspace cannot do this. Ask a workspace owner.", "ROLE_FORBIDDEN");
    const reply = await aguiRuns.show(
      aguiRunRoute[1], scope, session, stopping, event.rawQueryString || "",
    );
    if (!reply) return error(404, "This run was not found.");
    return { statusCode: 200, headers, body: JSON.stringify(reply) };
  }
  const { meta, bytes } = await load(scope);
  if (!meta && !start && !signup && !tryStart)
    return error(
      guest ? 410 : 401,
      guest ? "This link has closed." : "Sign in to continue.",
    );
  if (meta && (start || signup))
    return error(409, "This email is already registered.");
  if (!demo && route.startsWith("/api/billing") && members.memberSession(sessionRecord))
    return error(403, "Billing is managed by the person who created this workspace.", "ROLE_FORBIDDEN");
  if (!demo && route.startsWith("/api/billing")) {
    if (!billing.enabled()) return error(404, "Unknown route.");
    const out = await billing.route({
      method,
      route,
      body,
      scope,
      store: billingStore,
      query: event.rawQueryString || "",
      meter: (appId) => billing.meterFromSnapshot(bytes, appId, Date.now()),
    });
    if (out.status >= 400) return error(out.status, out.body.error, out.body.code);
    if (route === "/api/billing/confirm" && typeof out.body?.plan === "string")
      await pushFooter(scope, out.body.plan);
    return { statusCode: out.status, headers, body: JSON.stringify(out.body) };
  }
  if ((demo || sandboxScope) && !start && !tryStart && meta)
    expires = Number(meta.purgeAt.N);
  if (
    (demo || sandboxScope) &&
    (route === "/api/apps" || /^\/api\/apps\/[a-f0-9]{64}\/deadline$/.test(route)) &&
    Number(body.deadline) > expires * 1000
  )
    body.deadline = expires * 1000;
  const license = await get("operator-license");
  if (!license?.value)
    return error(503, "Workspace service is not configured.");
  let nexusKey = "";
  let nexusAllowed = false;
  if (demo || sandboxScope || hostNexusForAccounts()) nexusKey = await readNexusKey();
  const requestId = draftRequestId(method, route, body);
  let draftClaim = null;
  if (requestId) {
    draftClaim = await claimDraftRequest(scope, requestId, expires);
    if (draftClaim.pending)
      return error(
        409,
        "A draft with this request ID is still being created. Try again shortly.",
      );
  }
  const aguiRun = route === "/api/agui/run" && method === "POST";
  let buildSlot = null;
  // Drop a pending draft claim when the request is refused before running, so
  // a retry with the same request ID is not told it is still being created.
  const releaseDraftClaim = async () => {
    if (draftClaim?.owned)
      await db
        .send(new DeleteItemCommand({ TableName, Key: key(draftClaim.id) }))
        .catch(() => {});
  };
  if (nexusKey && usesHostNexus(method, route, body) && !draftClaim?.replay) {
    buildSlot = await claimBuildSlot(
      scope,
      route === "/api/builds" || aguiRun ? BUILD_SLOT_SECONDS : undefined,
    );
    if (!buildSlot) {
      await releaseDraftClaim();
      return error(
        429,
        `This workspace already has ${NEXUS_WORKSPACE_SLOTS} builds running. Wait for one to finish, then try again.`,
        "nexus_limit_workspace_busy",
      );
    }
    let blocked;
    try {
      // Check the workspace plan before touching shared daily counters, so an
      // over-quota workspace cannot exhaust the ceiling for other workspaces.
      if (!demo && !sandboxScope && billing.enabled()) {
        blocked = await billing.reserve({
          scope,
          store: billingStore,
          build: route === "/api/builds" || aguiRun,
        });
      }
      if (!blocked) blocked = await reserveNexus(scope, demo || sandboxScope, expires, buildSlot.owner);
    } catch (e) {
      await releaseBuildSlot(buildSlot);
      await releaseDraftClaim();
      throw e;
    }
    if (blocked) {
      await releaseBuildSlot(buildSlot);
      await releaseDraftClaim();
    }
    if (blocked === "billing_plan")
      return error(
        429,
        "This workspace reached its monthly plan quota. Change plan or wait for the next month.",
        "billing_limit_plan",
      );
    if (blocked === "billing_spend")
      return error(
        429,
        "This workspace reached its monthly spend limit. Raise the limit or wait for the next month.",
        "billing_limit_spend",
      );
    if (blocked === "billing_pilot")
      return error(
        429,
        "Your 14-day Pilot has ended, so AI builds are paused. Templates and saved skills still work. Choose a plan in Settings to keep building.",
        "billing_limit_pilot",
      );
    if (blocked === "billing_day")
      return error(
        429,
        "AI builds have reached today's spend ceiling on this server. Templates and saved skills still work. Try again tomorrow.",
        "billing_limit_day",
      );
    if (blocked === "workspace")
      return error(
        429,
        `This demo has used its ${demoGenerations()} Nexus Auto generations. Start from a saved skill or template, or add your own model key.`,
        "nexus_limit_workspace",
      );
    if (blocked === "account")
      return error(
        429,
        `You have used today's ${accountNexusCalls()} Nexus Auto calls. Start from a saved skill or template, or add your own model key.`,
        "nexus_limit_account",
      );
    if (blocked === "day")
      return error(
        429,
        "Nexus Auto has reached its daily limit on this server. Start from a saved skill or template, or add your own model key.",
        "nexus_limit_day",
      );
    nexusAllowed = true;
  }
  const building = (route === "/api/builds" && method === "POST") || aguiRun;
  if (building && !nexusAllowed)
    return error(400, "AI generation is disabled on this server.");
  // Hosted team records, after the shared database has saved the change.
  let lastRoster = null;
  const afterMembers = async (out) => {
    let reply = null;
    try { reply = JSON.parse(out.body); } catch { reply = null; }
    if (!reply) return;
    const current = { session, record: sessionRecord };
    if (method === "POST" && route === "/api/members/invite" && typeof reply.token === "string") {
      await members.recordInvite(mstore, { token: reply.token, scope, email: reply.email, expires: reply.expires });
      let emailed = false;
      if (await limit("invite-mail:" + hash(scope), 20, 86400)) {
        try {
          emailed = await members.sendInvite(members.inviteEmail({ to: reply.email, url: "https://" + host + reply.link,
            workspace: reply.workspace, brand: reply.brand, role: reply.role }));
        } catch (e) {
          console.warn("Untl invite email failed", e?.name);
        }
      }
      out.body = JSON.stringify({ ...reply, emailed });
    }
    if (invited?.[2] && joinOwn)
      await members.recordJoin(mstore, { session, scope, own: joinOwn, email: memberEmail, role: reply.role,
        name: reply.workspace?.name, token: invited[1] });
    if (attaching) {
      await members.mapSession(mstore, { session, scope, own: sessionRecord.own || sessionRecord.scope,
        email: attaching.email, role: reply.role || attaching.role, name: reply.workspace?.name || attaching.name });
      const workspaces = await members.listWorkspaces(mstore, { ...sessionRecord, scope });
      out.body = JSON.stringify({ workspaces });
    }
    if (lastRoster) await members.applyRoster(mstore, scope, lastRoster, current, reply.workspace?.name);
  };
  let dir = null;
  let claimSettled = !draftClaim?.owned;
  // The request owns this reservation until a successful save or handoff.
  // Empty generation prompts are validation attempts, not started runs.
  let refund = nexusAllowed && (demo || sandboxScope) &&
    !(route === "/api/generate" && !String(body.prompt || "").trim());
  try {
    dir = await mkdtemp("/tmp/untl-request-");
    await writeFile(path.join(dir, "operator.license"), license.value.S, {
      mode: 0o600,
    });
    if (bytes)
      await writeFile(path.join(dir, "account.db"), bytes, { mode: 0o600 });
    let voiceOn = false;
    if (
      (method === "GET" &&
        (route === "/api/context" || /^\/api\/apps\/[0-9a-f]{64}$/.test(route))) ||
      (method === "POST" &&
        (route === "/api/apps" || /^\/api\/apps\/[0-9a-f]{64}\/close$/.test(route)))
    )
      voiceOn = !!(await readVoiceKey());
    const githubApp = usesGithub(route) ? await readGithubApp() : "";
    // Every route gets the connections key: sources, datasets, context, map and
    // app routes all read or seal connection secrets, and a route list kept by
    // hand went stale (Settings > Data said connections were not set up).
    const connectorsKey = await readConnectorsKey();
    // Only DCR's public client id is shared across workspaces on this origin.
    const registering = method === "POST" && route === "/api/oauth/mobbin/start";
    const registrationKey = "mobbin:client:" + host;
    const mobbinClient = registering ? (await get(registrationKey))?.clientId?.S : undefined;
    const query = oauthReturn ? String(event.rawQueryString || "").slice(0, 2000) : "";
    // The workspace plan decides whether end-user pages carry the "Made with
    // Untl" footer. Billing off means every workspace is on Pilot (free).
    let plan = "free";
    if (billing.enabled() && !demo && !(typeof scope === "string" && scope.startsWith("demo:"))) {
      const row = await billingStore.getBilling(scope);
      plan = row?.plan || "free";
    }
    const response = await invoke(
      dir,
      {
        method,
        pilot: pilot || null,
        agent: product || agent,
        path: attaching ? "/api/workspaces/attach" : start || tryStart ? "/api/signup" : route + (query ? "?" + query : ""),
        host,
        cookie: valid(session) && !guest ? "untl_session=" + session : "",
        body: attaching ? "{}" : method === "POST" ? JSON.stringify(body) : "",
        // Verified above: the session's own account is this email's account.
        member: memberEmail || null,
      },
      "--invoke",
      {
        // A build gets the key later, in its own invocation.
        key: nexusAllowed && !building ? nexusKey : "",
        prepare: building,
        expires: demo || sandboxScope ? expires : 0,
        hosted: !!nexusKey,
        scope,
        voice: voiceOn,
        github: githubApp,
        connectors: connectorsKey,
        mobbinClient,
        plan,
        sandbox: sandboxScope,
      },
    );
    lastRoster = response.roster || null;
    if (adoptFrom && response.status < 400) {
      // The account exists now. A draft that cannot move must not block the
      // sign-up: the account is saved without it.
      try {
        await adoptWorkspace(dir, adoptFrom);
      } catch (e) {
        console.warn("Untl sandbox draft not moved", JSON.stringify({ error: e?.name || "Error" }));
      }
      adoptFrom = null;
    }
    const changed = await readFile(path.join(dir, "account.db"));
    const out = { statusCode: response.status,
      headers: response.html ? { ...headers, "content-type": "text/html; charset=utf-8" } : headers,
      body: response.body };
    if (response.status >= 400) {
      // Plan mode searches Mobbin beside the plan model call. When the plan
      // fails after the Mobbin token was refreshed, the rotated refresh token
      // must still be kept, or the workspace's grant stops working.
      if (route === "/api/builder/plan" && meta && !bytes?.equals(changed))
        await save(scope, meta, changed, expires, []).catch(() => {});
      return out;
    }
    if ((demo || sandboxScope) && expires)
      out.headers = { ...out.headers, "x-untl-demo-expiry": String(expires * 1000) };
    if (registering && !mobbinClient) {
      const clientId = new URL(JSON.parse(response.body).url).searchParams.get("client_id");
      if (clientId) await db.send(new PutItemCommand({
        TableName, Item: { ...key(registrationKey), clientId: { S: clientId } },
        ConditionExpression: "attribute_not_exists(id)",
      })).catch((e) => { if (e.name !== "ConditionalCheckFailedException") throw e; });
    }
    // A build normally leaves the workspace untouched, but a rotated OAuth
    // refresh token must be durable before the background job is dispatched.
    if (building && !bytes?.equals(changed) && !(await save(scope, meta, changed, expires, [])))
      return error(413, "Workspace limit reached. Remove unused sources and try again.");
    if (method === "POST" && DOMAIN_ROUTE.test(route)) {
      // Rust and the runtime have checked and recorded the host. The AWS
      // part runs here, and the workspace database is saved below as usual.
      let site = null;
      try { site = JSON.parse(response.body)?.site; } catch { site = null; }
      if (site && typeof site.host === "string" && /^[a-z0-9.-]{4,245}$/.test(site.host)) {
        let view;
        try {
          view = await domains.finish(site, { scope, store: domains.dynamoStore(db, TableName, key),
            aws: domains.sdk(), apiId: process.env.UNTL_API_ID || "" });
        } catch (failure) {
          console.warn("Untl site domain step failed", JSON.stringify({ host: site.host, error: failure?.name }));
          view = site.removed ? site : { ...site, status: "error",
            message: "AWS could not finish this step. Select Check again in a minute." };
        }
        out.body = JSON.stringify({ site: view });
      }
    }
    if (aguiRun) {
      let checked = null;
      try {
        checked = JSON.parse(response.body);
      } catch {
        checked = null;
      }
      if (!checked || checked.agui !== true) {
        return error(500, "Could not start this run. Please try again.");
      }
      const started = await aguiRuns.start({
        scope,
        session,
        prepared: JSON.stringify(checked.prepared),
        interrupt: checked.interrupt || null,
        keyCancelled: !!checked.keyCancelled,
        threadId: checked.threadId || checked.snapshot?.snapshot?.threadId || "new",
        snapshot: checked.snapshot || null,
        slot: buildSlot,
        expires,
      });
      if (started.state === "running") {
        refund = false;
        buildSlot = null;
      }
      return { ...out, body: JSON.stringify(started) };
    }
    if (building) {
      const started = await builds.start({
        scope,
        session,
        prepared: response.body,
        slot: buildSlot,
        expires,
      });
      if (started.state === "running") {
        refund = false;
        buildSlot = null;
      }
      return { ...out, body: JSON.stringify(started) };
    }
    const lookups = response.grants.map((token) => "link:" + hash(token));
    if (
      method === "POST" &&
      /^\/api\/products(?:\/[a-f0-9]{64}\/rotate)?$/.test(route)
    )
      lookups.push("product:" + hash(JSON.parse(response.body).token));
    if (route === "/api/agent" && method === "POST")
      lookups.push("agent:" + hash(JSON.parse(response.body).token));
    if (route === "/api/slack/pair")
      lookups.push("pair:" + hash(JSON.parse(response.body).code));
    if (pilot?.op === "link") lookups.push(binding);
    // Signed GitHub webhooks find this workspace by installation id.
    for (const id of response.github || [])
      if (Number.isSafeInteger(id)) lookups.push("gh:" + id);
    if (response.cookie) {
      const token = response.cookie.split(";")[0].split("=")[1];
      if (valid(token)) lookups.push("sid:" + hash(token));
      out.cookies = [
        response.cookie
          .replace(/^untl_session=/, "__Host-untl_session=")
          .replace("Max-Age=604800", demo || sandboxScope ? "Max-Age=86400" : "Max-Age=604800"),
      ];
    }
    if (
      !bytes?.equals(changed) &&
      !(await save(
        scope,
        meta,
        changed,
        expires,
        lookups,
        response.retirement,
        response.archive,
        route === "/api/agent" &&
          method === "POST" &&
          JSON.parse(response.body).drafts === true,
        draftClaim?.owned
          ? { id: draftClaim.id, until: draftClaim.until }
          : null,
      ))
    )
      return error(
        413,
        "Workspace limit reached. Export existing results and remove unused sources.",
      );
    if (draftClaim?.owned && bytes?.equals(changed))
      await db.send(
        new PutItemCommand({
          TableName,
          Item: {
            ...key(draftClaim.id),
            scope: { S: scope },
            state: { S: "done" },
            purgeAt: { N: String(draftClaim.until) },
          },
        }),
      );
    // Planning still needs a free slot and counts toward the host's daily
    // ceiling. Return the demo reservation so approval can use that slot.
    if (!["/api/builder/intent", "/api/builder/plan", "/api/plan"].includes(route))
      refund = false;
    claimSettled = true;
    if (!demo && !sandboxScope) await afterMembers(out);
    return out;
  } finally {
    if (refund) await builds.refundDemo(scope, buildSlot.owner);
    if (!claimSettled) await releaseDraftClaim();
    await releaseBuildSlot(buildSlot);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
// Project edits touch nothing outside the workspace, so a race with another
// workspace write can be retried on a fresh copy. Reads are retried too: a
// page load fires several GETs at once and any one that saves the snapshot
// makes the others see a newer revision.
function workspaceRetry(event) {
  const method = event?.requestContext?.http?.method;
  const path = event?.rawPath;
  if (typeof path !== "string") return false;
  if (method === "GET" && /^\/api\//.test(path)) return true;
  if (method !== "POST") return false;
  return /^\/api\/projects(?:\/[^/]+\/(?:versions|restore|import))?$/.test(
    path,
  );
}
exports.handler = async (event, context) => {
  // The guest-pull function (infra/guestpull.tf) runs this package for one
  // task only and refuses everything else, web requests included.
  if (process.env.UNTL_ONLY_TASK) {
    if (!Object.hasOwn(event, "requestContext") && event.task === process.env.UNTL_ONLY_TASK && event.task === guestPull.TASK)
      return guestPull.work(event);
    return { ok: false, error: "This function only reads prospect sources." };
  }
  // The guest runtime asks for one prospect source read (operator/guestpull.js).
  if (!Object.hasOwn(event, "requestContext") && event.task === guestPull.TASK)
    return guestPull.work(event);
  if (
    !Object.hasOwn(event, "requestContext") &&
    event.task === "untl.retire.v1"
  ) {
    const result = await sweep(context);
    await blobs.sweep(context);
    return result;
  }
  if (!Object.hasOwn(event, "requestContext") && event.task === builds.TASK)
    return builds.work(event.id, context);
  if (!Object.hasOwn(event, "requestContext") && event.task === "untl.hands.v1")
    return handsTask(event, context);
  if (
    event?.requestContext?.http?.method === "POST" &&
    event.rawPath === "/api/billing/webhook"
  ) {
    if (!billing.enabled()) return error(404, "Unknown route.");
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString()
      : event.body || "";
    const out = await billing.webhook({
      rawBody,
      signature: event.headers?.["stripe-signature"],
      store: billingStore,
    });
    if (out.status >= 400) return error(out.status, out.body.error);
    if (typeof out.body?.plan === "string") {
      let scope;
      try { scope = JSON.parse(rawBody)?.data?.object?.metadata?.scope; } catch { scope = undefined; }
      if (typeof scope === "string" && scope) await pushFooter(scope, out.body.plan);
    }
    return {
      statusCode: out.status,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(out.body),
    };
  }
  const tries = workspaceRetry(event) ? 3 : 1;
  for (let attempt = 0; ; attempt++) {
    try {
      return await route(event);
    } catch (e) {
      const concurrent =
        e.name === "ConcurrentChange" ||
        e.name === "TransactionCanceledException";
      if (concurrent && attempt + 1 < tries) {
        await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1)));
        continue;
      }
      if (concurrent)
        return error(409, "Another change just landed. Reload and try again.");
      if (e.name === "ReserveBusy")
        return error(
          429,
          "The server is busy with other builds right now. Try again in a moment.",
          "busy",
        );
      console.error("Operator failed", e.name);
      return error(503, "Workspace temporarily unavailable. Try again.");
    }
  }
};
