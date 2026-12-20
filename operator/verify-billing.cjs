"use strict";
// Local checks for plan tiers, spend controls and Stripe test-mode checkout.
// Uses an in-memory store and a loopback fake Stripe server. No live key, no
// real charge, no external network.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const billing = require("./billing.js");

function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async getBilling(scope) {
      const v = rows.get(billing.billingId(scope));
      return v ? { ...v } : undefined;
    },
    async putBilling(scope, fields) {
      rows.set(billing.billingId(scope), { ...fields });
    },
    async getUsage(scope, month) {
      return rows.get(billing.usageId(scope, month));
    },
    async addUsage(scope, month, { callCostCents, callLimit, spendLimitCents, day, dailyLimitCents }) {
      if (callLimit <= 0) return "plan";
      if (spendLimitCents < callCostCents) return "spend";
      const id = billing.usageId(scope, month);
      const cur = rows.get(id) || { calls: 0, spendCents: 0 };
      if (cur.calls >= callLimit) return "plan";
      if (cur.spendCents > spendLimitCents - callCostCents) return "spend";
      // Same all-or-nothing rule as the DynamoDB transaction in index.js.
      const dayId = day === undefined ? undefined : billing.dailyId(day);
      const today = dayId ? rows.get(dayId) || { spendCents: 0 } : undefined;
      if (today && today.spendCents > dailyLimitCents - callCostCents) return "day";
      rows.set(id, { calls: cur.calls + 1, spendCents: cur.spendCents + callCostCents });
      if (today) rows.set(dayId, { spendCents: today.spendCents + callCostCents });
      return "ok";
    },
  };
}

async function fakeStripe(t, options = {}) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const auth = req.headers.authorization;
    if (options.requireKey && auth !== "Bearer " + options.requireKey) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    seen.push({ method: req.method, url: req.url, body, auth });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
      const form = new URLSearchParams(body);
      res.end(
        JSON.stringify({
          id: "cs_test_fake1",
          url: "https://checkout.stripe.test/c/pay/cs_test_fake1",
          mode: "subscription",
          livemode: options.livemode === true,
          metadata: { scope: form.get("metadata[scope]"), plan: form.get("metadata[plan]") },
          customer: "cus_test_fake",
          subscription: "sub_test_fake",
        }),
      );
      return;
    }
    if (req.method === "GET" && req.url === "/v1/checkout/sessions/cs_test_fake1") {
      res.end(
        JSON.stringify({
          id: "cs_test_fake1",
          livemode: false,
          status: options.status || "complete",
          mode: "subscription",
          payment_status: options.paymentStatus || "paid",
          metadata: { scope: options.scope || "account:alpha", plan: options.plan || "team" },
          customer: "cus_test_fake",
          subscription: "sub_test_fake",
        }),
      );
      return;
    }
    if (req.method === "GET" && req.url === "/v1/subscriptions/sub_test_fake") {
      res.end(JSON.stringify({ id: "sub_test_fake", status: options.subscriptionStatus || "active" }));
      return;
    }
    res.end(JSON.stringify({}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { api: `http://127.0.0.1:${server.address().port}`, seen };
}

const envFor = (api, key = "sk_test_local_fake") => ({
  UNTL_BILLING: "1",
  UNTL_STRIPE_SECRET_KEY: key,
  UNTL_STRIPE_API: api,
});

test("billing routes stay off until the setting is enabled", () => {
  assert.equal(billing.enabled({}), false);
  assert.equal(billing.enabled({ UNTL_BILLING: "0" }), false);
  assert.equal(billing.enabled({ UNTL_BILLING: "1" }), true);
  assert.deepEqual(Object.keys(billing.PLANS), ["free", "design", "team", "enterprise"]);
});

test("plan tiers, quotas and spend limits are reported per workspace month", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const now = Date.UTC(2026, 11, 17, 12);
  const first = await billing.route({
    method: "GET",
    route: "/api/billing",
    body: {},
    scope: "account:a",
    store,
    env,
    now,
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.current.plan, "free");
  assert.equal(first.body.current.builders, 1);
  assert.equal(first.body.current.activeApps, 3);
  assert.equal(first.body.current.externalUsers, 10);
  assert.equal(first.body.stripeMode, "unconfigured");
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  const second = await billing.route({
    method: "GET",
    route: "/api/billing",
    body: {},
    scope: "account:a",
    store,
    env,
    now,
  });
  assert.equal(second.body.usage.calls, 1);
  assert.equal(second.body.usage.spendCents, 1);
  // Another workspace has its own usage.
  const other = await billing.route({
    method: "GET",
    route: "/api/billing",
    body: {},
    scope: "account:b",
    store,
    env,
    now,
  });
  assert.equal(other.body.usage.calls, 0);
  // Next month starts fresh.
  const nextMonth = await billing.route({
    method: "GET",
    route: "/api/billing",
    body: {},
    scope: "account:a",
    store,
    env,
    now: Date.UTC(2027, 0, 2, 12),
  });
  assert.equal(nextMonth.body.usage.calls, 0);
});

test("spend limit stops usage and owner can raise it within bounds", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const now = Date.UTC(2026, 11, 17, 12);
  let out = await billing.route({
    method: "POST",
    route: "/api/billing/limits",
    body: { spendLimitCents: 3 },
    scope: "account:a",
    store,
    env,
    now,
  });
  assert.equal(out.status, 200);
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  assert.equal(
    await billing.reserve({ scope: "account:a", store, env, now }),
    "billing_spend",
  );
  out = await billing.route({
    method: "POST",
    route: "/api/billing/limits",
    body: { spendLimitCents: -1 },
    scope: "account:a",
    store,
    env,
    now,
  });
  assert.equal(out.status, 400);
  out = await billing.route({
    method: "POST",
    route: "/api/billing/limits",
    body: { spendLimitCents: 1000001 },
    scope: "account:a",
    store,
    env,
    now,
  });
  assert.equal(out.status, 400);
});

test("AI builds are not a plan quota: only the spend ceiling stops them", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const now = Date.UTC(2026, 11, 17, 12);
  await store.putBilling("account:q", { plan: "team", spendLimitCents: 1000000 });
  let allowed = 0;
  for (let i = 0; i < 505; i++) {
    if ((await billing.reserve({ scope: "account:q", store, env, now })) === null) allowed++;
  }
  assert.equal(allowed, 505);
});

test("checkout uses Stripe test mode only and refuses live keys or live sessions", async (t) => {
  const { api, seen } = await fakeStripe(t, { requireKey: "sk_test_local_fake" });
  const store = memoryStore();
  const base = {
    method: "POST",
    route: "/api/billing/checkout",
    body: { plan: "team" },
    scope: "account:alpha",
    store,
  };
  // No key and a live key are both refused before any network call.
  let out = await billing.route({ ...base, env: { UNTL_BILLING: "1", UNTL_STRIPE_API: api } });
  assert.equal(out.status, 503);
  out = await billing.route({
    ...base,
    env: { UNTL_BILLING: "1", UNTL_STRIPE_API: api, UNTL_STRIPE_SECRET_KEY: "sk_live_real" },
  });
  assert.equal(out.status, 503);
  assert.equal(seen.length, 0);
  // Free plan cannot check out.
  out = await billing.route({ ...base, body: { plan: "free" }, env: envFor(api) });
  assert.equal(out.status, 400);
  // Test key reaches the fake Stripe with monthly price data and returns a test URL.
  out = await billing.route({ ...base, env: envFor(api) });
  assert.equal(out.status, 200);
  assert.equal(out.body.mode, "test");
  assert.match(out.body.sessionId, /^cs_test_/);
  const sent = new URLSearchParams(seen[0].body);
  assert.equal(sent.get("mode"), "subscription");
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "100000");
  assert.equal(sent.get("line_items[0][price_data][recurring][interval]"), "month");
  assert.equal(sent.get("metadata[scope]"), "account:alpha");
  // A livemode response is refused even with a test-looking key.
  const live = await fakeStripe(t, { livemode: true });
  out = await billing.route({ ...base, env: envFor(live.api) });
  assert.equal(out.status, 502);
});

test("DynamoDB attribute maps decode to plain plan and usage values", () => {
  assert.deepEqual(
    billing.decodeBilling({
      plan: { S: "team" },
      spendLimitCents: { N: "2000" },
      stripeCustomerId: { S: "cus_1" },
    }),
    { plan: "team", spendLimitCents: 2000, stripeCustomerId: "cus_1", subscriptionId: undefined },
  );
  assert.deepEqual(billing.decodeUsage({ calls: { N: "7" }, spendCents: { N: "7" } }), {
    calls: 7,
    spendCents: 7,
  });
  assert.equal(billing.decodeBilling(undefined), undefined);
});

test("confirm applies a completed test session only to its own workspace", async (t) => {
  const { api } = await fakeStripe(t, { scope: "account:alpha", plan: "design" });
  const store = memoryStore();
  const env = envFor(api);
  const confirm = (scope, sessionId) =>
    billing.route({
      method: "POST",
      route: "/api/billing/confirm",
      body: { sessionId },
      scope,
      store,
      env,
    });
  assert.equal((await confirm("account:alpha", "cs_live_real")).status, 400);
  assert.equal((await confirm("account:beta", "cs_test_fake1")).status, 409);
  const ok = await confirm("account:alpha", "cs_test_fake1");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.plan, "design");
  assert.equal((await store.getBilling("account:alpha")).plan, "design");
  assert.equal(await store.getBilling("account:beta"), undefined);
  const unfinished = await fakeStripe(t, { status: "open" });
  const pending = await billing.route({
    method: "POST",
    route: "/api/billing/confirm",
    body: { sessionId: "cs_test_fake1" },
    scope: "account:alpha",
    store,
    env: envFor(unfinished.api),
  });
  assert.equal(pending.status, 409);
  const unpaid = await fakeStripe(t, { paymentStatus: "unpaid" });
  const unpaidResult = await billing.route({
    method: "POST",
    route: "/api/billing/confirm",
    body: { sessionId: "cs_test_fake1" },
    scope: "account:alpha",
    store,
    env: envFor(unpaid.api),
  });
  assert.equal(unpaidResult.status, 409);
});

test("confirm refuses a completed session whose subscription was cancelled", async (t) => {
  const { api } = await fakeStripe(t, { scope: "account:alpha", plan: "team", subscriptionStatus: "canceled" });
  const store = memoryStore();
  const replay = await billing.route({
    method: "POST",
    route: "/api/billing/confirm",
    body: { sessionId: "cs_test_fake1" },
    scope: "account:alpha",
    store,
    env: envFor(api),
  });
  assert.equal(replay.status, 409);
  assert.equal(await store.getBilling("account:alpha"), undefined);
});

test("account-wide daily spend ceiling stops AI builds across every workspace", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1", UNTL_BILLING_DAILY_CENTS: "3" };
  const now = Date.UTC(2026, 11, 17, 12);
  for (const scope of ["account:a", "account:b", "account:c"]) {
    await store.putBilling(scope, { plan: "team", spendLimitCents: 2900 });
  }
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  assert.equal(await billing.reserve({ scope: "account:b", store, env, now }), null);
  assert.equal(await billing.reserve({ scope: "account:a", store, env, now }), null);
  // Each workspace is well under its own monthly limits, but the day is spent.
  assert.equal(await billing.reserve({ scope: "account:c", store, env, now }), "billing_day");
  // A refusal counts nothing against the workspace month.
  assert.equal((await store.getUsage("account:c", billing.monthKey(now)))?.calls ?? 0, 0);
  // The next UTC day starts fresh.
  assert.equal(
    await billing.reserve({ scope: "account:c", store, env, now: now + 86_400_000 }),
    null,
  );
});

test("Pilot pauses AI builds 14 days after its first build, paid plans do not", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const start = Date.UTC(2026, 11, 1, 12);
  assert.equal(await billing.reserve({ scope: "account:p", store, env, now: start }), null);
  const day13 = start + 13 * 86_400_000;
  assert.equal(await billing.reserve({ scope: "account:p", store, env, now: day13 }), null);
  const day14 = start + 14 * 86_400_000;
  assert.equal(await billing.reserve({ scope: "account:p", store, env, now: day14 }), "billing_pilot");
  const shown = await billing.route({
    method: "GET", route: "/api/billing", body: {}, scope: "account:p", store, env, now: day14,
  });
  assert.equal(shown.body.current.name, "Pilot");
  assert.equal(shown.body.pilotEndsAt, day14);
  await store.putBilling("account:p", { ...(await store.getBilling("account:p")), plan: "team" });
  assert.equal(await billing.reserve({ scope: "account:p", store, env, now: day14 }), null);
});

function signed(payload, secret, t) {
  const crypto = require("node:crypto");
  const body = JSON.stringify(payload);
  const v1 = crypto.createHmac("sha256", secret).update(t + "." + body).digest("hex");
  return { body, header: `t=${t},v1=${v1}` };
}

test("webhook sets the plan only for a correctly signed test event", async () => {
  const store = memoryStore();
  const secret = "whsec_local_fake";
  const env = { UNTL_BILLING: "1", UNTL_STRIPE_WEBHOOK_SECRET: secret };
  const now = Date.UTC(2026, 11, 17, 12);
  const t = Math.floor(now / 1000);
  const event = {
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        mode: "subscription",
        payment_status: "paid",
        customer: "cus_test_1",
        subscription: "sub_test_1",
        metadata: { scope: "account:w", plan: "team" },
      },
    },
  };
  const good = signed(event, secret, t);
  const call = (rawBody, signature, at = now) =>
    billing.webhook({ rawBody, signature, store, env, now: at });
  // Wrong secret, tampered body, and a replay outside 5 minutes are refused.
  assert.equal((await call(good.body, signed(event, "whsec_other", t).header)).status, 400);
  assert.equal((await call(good.body.replace("team", "scale"), good.header)).status, 400);
  assert.equal((await call(good.body, good.header, now + 301_000)).status, 400);
  assert.equal(await store.getBilling("account:w"), undefined);
  // Live events are refused even when signed.
  const live = signed({ ...event, livemode: true }, secret, t);
  assert.equal((await call(live.body, live.header)).status, 400);
  // No secret on the server: webhooks are off.
  const off = await billing.webhook({
    rawBody: good.body, signature: good.header, store, env: { UNTL_BILLING: "1" }, now,
  });
  assert.equal(off.status, 503);
  const ok = await call(good.body, good.header);
  assert.equal(ok.status, 200);
  const row = await store.getBilling("account:w");
  assert.equal(row.plan, "team");
  assert.equal(row.stripeCustomerId, "cus_test_1");
  // A portal switch to the seeded Design partner price moves the plan.
  const switched = signed(
    {
      type: "customer.subscription.updated",
      livemode: false,
      data: {
        object: {
          id: "sub_test_1",
          status: "active",
          items: { data: [{ price: { id: "price_test_design" } }] },
          metadata: { scope: "account:w", plan: "team" },
        },
      },
    },
    secret,
    t,
  );
  const withPrices = { ...env, UNTL_STRIPE_PRICE_DESIGN: "price_test_design" };
  const moved = await billing.webhook({
    rawBody: switched.body, signature: switched.header, store, env: withPrices, now,
  });
  assert.equal(moved.body.plan, "design");
  assert.equal((await store.getBilling("account:w")).plan, "design");
  // The subscription ending drops the workspace back to Pilot.
  const ended = signed(
    {
      type: "customer.subscription.deleted",
      livemode: false,
      data: { object: { id: "sub_test_1", metadata: { scope: "account:w", plan: "team" } } },
    },
    secret,
    t,
  );
  assert.equal((await call(ended.body, ended.header)).status, 200);
  assert.equal((await store.getBilling("account:w")).plan, "free");
});

test("checkout uses the seeded Stripe price and the portal needs a paid customer", async (t) => {
  const { api, seen } = await fakeStripe(t);
  const store = memoryStore();
  const env = { ...envFor(api), UNTL_STRIPE_PRICE_TEAM: "price_test_team" };
  const out = await billing.route({
    method: "POST", route: "/api/billing/checkout", body: { plan: "team" }, scope: "account:s", store, env,
  });
  assert.equal(out.status, 200);
  const sent = new URLSearchParams(seen[0].body);
  assert.equal(sent.get("line_items[0][price]"), "price_test_team");
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), null);
  assert.equal(sent.get("subscription_data[metadata][scope]"), "account:s");
  const portal = await billing.route({
    method: "POST", route: "/api/billing/portal", body: {}, scope: "account:s", store, env,
  });
  assert.equal(portal.status, 409);
  // A claimable-sandbox key counts as a test key.
  const state = await billing.route({
    method: "GET", route: "/api/billing", body: {}, scope: "account:s", store,
    env: { UNTL_BILLING: "1", UNTL_STRIPE_SECRET_KEY: "rkcs_test_abc" },
  });
  assert.equal(state.body.stripeMode, "test");
});

test("yearly Team checkout, Design partner checkout and Enterprise talk-to-us only", async (t) => {
  const { api, seen } = await fakeStripe(t);
  const store = memoryStore();
  const env = envFor(api);
  const out = await billing.route({
    method: "POST", route: "/api/billing/checkout",
    body: { plan: "team", interval: "year" }, scope: "account:y", store, env,
  });
  assert.equal(out.status, 200);
  let sent = new URLSearchParams(seen[0].body);
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "1200000");
  assert.equal(sent.get("line_items[0][price_data][recurring][interval]"), "year");
  const design = await billing.route({
    method: "POST", route: "/api/billing/checkout",
    body: { plan: "design" }, scope: "account:y", store, env,
  });
  assert.equal(design.status, 200);
  sent = new URLSearchParams(seen[1].body);
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "50000");
  assert.equal(sent.get("metadata[plan]"), "design");
  // Design partner is monthly only; Enterprise has no checkout.
  const designYear = await billing.route({
    method: "POST", route: "/api/billing/checkout",
    body: { plan: "design", interval: "year" }, scope: "account:y", store, env,
  });
  assert.equal(designYear.status, 400);
  const enterprise = await billing.route({
    method: "POST", route: "/api/billing/checkout",
    body: { plan: "enterprise" }, scope: "account:y", store, env,
  });
  assert.equal(enterprise.status, 400);
  assert.equal(seen.length, 2);
});

test("impact shows what publishing an app adds against the plan", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  await store.putBilling("account:i", { plan: "team", spendLimitCents: 1000000 });
  const meter = (appId) =>
    appId === "app1"
      ? {
          builders: 3,
          activeApps: 50,
          externalUsers: 1990,
          app: { id: "app1", active: false, addsActiveApps: 1, invitedExternalUsers: 20 },
        }
      : appId === "app2"
        ? {
            builders: 3,
            activeApps: 50,
            externalUsers: 1990,
            app: { id: "app2", active: true, addsActiveApps: 0, invitedExternalUsers: 5 },
          }
        : { builders: 3, activeApps: 50, externalUsers: 1990, app: null };
  const call = (query) =>
    billing.route({
      method: "GET", route: "/api/billing/impact", query, body: {},
      scope: "account:i", store, env, meter,
    });
  const out = await call("app=app1");
  assert.equal(out.status, 200);
  assert.equal(out.body.planName, "Team");
  assert.equal(out.body.app.addsActiveApps, 1);
  assert.equal(out.body.app.invitedExternalUsers, 20);
  assert.equal(out.body.after.activeApps, 51);
  assert.equal(out.body.after.externalUsers, 2010);
  assert.equal(out.body.overage.activeApps, 1);
  assert.equal(out.body.overage.externalUsers, 10);
  assert.equal(out.body.overage.monthlyCents, 2500 + 2000);
  assert.equal(out.body.projectedMonthlyCents, 100000 + 4500);
  // An app that is already active adds no active app.
  const active = await call("app=app2");
  assert.equal(active.body.app.addsActiveApps, 0);
  assert.equal(active.body.after.activeApps, 50);
  assert.equal(active.body.overage.activeApps, 0);
  // Scoping: another workspace is on Pilot and does not see this usage.
  const other = await billing.route({
    method: "GET", route: "/api/billing/impact", query: "app=app1", body: {},
    scope: "account:other", store, env, meter,
  });
  assert.equal(other.body.plan, "free");
  assert.equal(other.body.included.activeApps, 3);
  assert.equal((await call("")).status, 400);
  assert.equal((await call("app=nope")).status, 404);
});

test("snapshot metering counts active apps and distinct external users this month", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { DatabaseSync } = require("node:sqlite");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "untl-meter-test-"));
  const file = path.join(dir, "account.db");
  const now = Date.UTC(2026, 11, 17, 12);
  const monthStart = Date.UTC(2026, 11, 1);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE custom_apps (id TEXT PRIMARY KEY, closed INTEGER, deadline INTEGER, snapshot TEXT NOT NULL);
    CREATE TABLE site_users (app TEXT, email TEXT, first INTEGER, last INTEGER);
    CREATE TABLE site_domains (app TEXT, sign_in TEXT);
    CREATE TABLE members (workspace INTEGER, user INTEGER, role TEXT);
  `);
  const insertApp = db.prepare("INSERT INTO custom_apps VALUES (?,?,?,?)");
  insertApp.run("app1", null, now + 1000, JSON.stringify({ accessPlan: { assignments: [{}, {}] } }));
  insertApp.run("app2", null, now - 1000, "{}");
  insertApp.run("app3", now - 500, now + 500, "{}");
  const insertUser = db.prepare("INSERT INTO site_users VALUES (?,?,?,?)");
  insertUser.run("app1", "a@example.test", now - 1000, now - 100);
  insertUser.run("app2", "a@example.test", monthStart, now);
  insertUser.run("app1", "b@example.test", monthStart + 10, now - 50);
  insertUser.run("app1", "old@example.test", monthStart - 100000, monthStart - 1);
  db.prepare("INSERT INTO site_domains VALUES (?,?)").run(
    "app1",
    JSON.stringify({ mode: "emails", emails: ["p@example.test", "q@example.test", "r@example.test"] }),
  );
  db.prepare("INSERT INTO members VALUES (?,?,?)").run(1, 2, "builder");
  db.prepare("INSERT INTO members VALUES (?,?,?)").run(1, 3, "viewer");
  db.close();
  const bytes = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true, force: true });
  const all = billing.meterFromSnapshot(bytes, undefined, now);
  assert.deepEqual(all, { builders: 2, activeApps: 1, externalUsers: 2 });
  const app1 = billing.meterFromSnapshot(bytes, "app1", now);
  assert.deepEqual(app1.app, {
    id: "app1", active: true, addsActiveApps: 0, invitedExternalUsers: 3,
  });
  const app2 = billing.meterFromSnapshot(bytes, "app2", now);
  assert.equal(app2.app.active, false);
  assert.equal(app2.app.addsActiveApps, 1);
  assert.equal(billing.meterFromSnapshot(bytes, "missing", now).app, null);
});

test("a background build spends five call units of the ceiling but one AI build", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const now = Date.UTC(2026, 11, 17, 12);
  await store.putBilling("account:b5", { plan: "team", spendLimitCents: 9 });
  assert.equal(await billing.reserve({ scope: "account:b5", store, env, now, build: true }), null);
  const usage = await store.getUsage("account:b5", billing.monthKey(now));
  assert.deepEqual(usage, { calls: 1, spendCents: 5 });
  // 5 of 9 cents spent: a second build would pass the ceiling, a quick call still fits.
  assert.equal(await billing.reserve({ scope: "account:b5", store, env, now, build: true }), "billing_spend");
  assert.equal(await billing.reserve({ scope: "account:b5", store, env, now }), null);
});

test("a stored spend limit never lifts the ceiling past the plan's", async () => {
  const store = memoryStore();
  const env = { UNTL_BILLING: "1" };
  const now = Date.UTC(2026, 11, 17, 12);
  // A row written before the plan ceiling, or by hand, asks for $10,000 on Pilot.
  await store.putBilling("account:c", { plan: "free", spendLimitCents: 1000000 });
  assert.equal(billing.limitsFor(await store.getBilling("account:c"), env).spendLimitCents, 100);
  // The owner may lower the limit, but not raise it past the plan.
  const route = (spendLimitCents) =>
    billing.route({ method: "POST", route: "/api/billing/limits", body: { spendLimitCents }, scope: "account:c", store, env, now });
  assert.equal((await route(101)).status, 400);
  assert.equal((await route(50)).status, 200);
  assert.equal(billing.limitsFor(await store.getBilling("account:c"), env).spendLimitCents, 50);
});

test("a checkout event for a subscription that is no longer live never sets a paid plan", async (t) => {
  const secret = "whsec_local_fake";
  const now = Date.UTC(2026, 11, 17, 12);
  const t0 = Math.floor(now / 1000);
  const completed = signed(
    {
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          mode: "subscription",
          payment_status: "paid",
          customer: "cus_test_fake",
          subscription: "sub_test_fake",
          metadata: { scope: "account:late", plan: "team" },
        },
      },
    },
    secret,
    t0,
  );
  // Stripe says the subscription was canceled: the event is received, the plan stays.
  const { api } = await fakeStripe(t, { subscriptionStatus: "canceled" });
  const store = memoryStore();
  const env = { ...envFor(api), UNTL_STRIPE_WEBHOOK_SECRET: secret };
  const out = await billing.webhook({ rawBody: completed.body, signature: completed.header, store, env, now });
  assert.equal(out.status, 200);
  assert.equal(await store.getBilling("account:late"), undefined);
  // Without a key, a replay of the checkout after the subscription ended is refused too.
  const offline = { UNTL_BILLING: "1", UNTL_STRIPE_WEBHOOK_SECRET: secret };
  await store.putBilling("account:late", { plan: "team", subscriptionId: "sub_test_fake" });
  const ended = signed(
    {
      type: "customer.subscription.deleted",
      livemode: false,
      data: { object: { id: "sub_test_fake", metadata: { scope: "account:late", plan: "team" } } },
    },
    secret,
    t0,
  );
  await billing.webhook({ rawBody: ended.body, signature: ended.header, store, env: offline, now });
  assert.equal((await store.getBilling("account:late")).plan, "free");
  await billing.webhook({ rawBody: completed.body, signature: completed.header, store, env: offline, now });
  assert.equal((await store.getBilling("account:late")).plan, "free");
});

test("a webhook plan change never writes back over a spend limit the owner just lowered", async () => {
  const base = memoryStore();
  const secret = "whsec_local_fake";
  const env = { UNTL_BILLING: "1", UNTL_STRIPE_WEBHOOK_SECRET: secret, UNTL_STRIPE_PRICE_DESIGN: "price_test_design" };
  const now = Date.UTC(2026, 11, 17, 12);
  await base.putBilling("account:r", { plan: "team", spendLimitCents: 20000, subscriptionId: "sub_r" });
  // The owner lowers the limit while the webhook is between its read and its write.
  let raced = false;
  const store = {
    ...base,
    async getBilling(scope) {
      const row = await base.getBilling(scope);
      if (!raced) {
        raced = true;
        await billing.route({ method: "POST", route: "/api/billing/limits", body: { spendLimitCents: 500 }, scope, store: base, env, now });
      }
      return row;
    },
    async updatePlan(scope, fields) {
      const row = await base.getBilling(scope);
      await base.putBilling(scope, { ...row, ...fields });
    },
  };
  const switched = signed(
    {
      type: "customer.subscription.updated",
      livemode: false,
      data: {
        object: {
          id: "sub_r",
          status: "active",
          items: { data: [{ price: { id: "price_test_design" } }] },
          metadata: { scope: "account:r", plan: "team" },
        },
      },
    },
    secret,
    Math.floor(now / 1000),
  );
  const out = await billing.webhook({ rawBody: switched.body, signature: switched.header, store, env, now });
  assert.equal(out.body.plan, "design");
  const row = await base.getBilling("account:r");
  assert.equal(row.plan, "design");
  assert.equal(billing.limitsFor(row, env).spendLimitCents, 500);
});
