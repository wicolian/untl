"use strict";
// Hosted plans, metering and the AI spend ceiling. Off unless UNTL_BILLING=1
// is set on the operator, so self-hosted operators and tests are unchanged.
// Checkout runs in Stripe TEST mode only: live keys and livemode responses are
// refused. Prices and the cost math are set from docs/unit-economics.md.
//
// Untl never meters AI builds or credits. A workspace is metered on active
// apps (published and not ended) and external users (distinct signed-in end
// users a month). The AI spend ceiling is a safety control, not a price, and
// is reported separately.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Overage rates: per extra active app and per extra external user a month.
// Retool charges $8 per external user (up to 250 users); $2 is a quarter of
// that. $25 per active app is half of the smallest plan's per-app value.
const OVERAGE = Object.freeze({ activeAppCents: 2500, externalUserCents: 200 });

// Plan ids are stable in Stripe metadata and stored billing rows.
const PLANS = Object.freeze({
  free: Object.freeze({
    name: "Pilot",
    priceCents: 0,
    trialDays: 14,
    builders: 1,
    activeApps: 3,
    externalUsers: 10,
    spendLimitCents: 100,
    features: Object.freeze([
      "Free for 14 days",
      "Unlimited members, 3 active POCs",
      "Demo dataset",
    ]),
  }),
  design: Object.freeze({
    name: "Design partner",
    priceCents: 50000,
    lockMonths: 12,
    builders: 5,
    activeApps: 20,
    externalUsers: 500,
    overage: OVERAGE,
    spendLimitCents: 10000,
    features: Object.freeze([
      "Unlimited members, 20 active apps",
      "500 external users a month",
      "Price locked for 12 months",
      "Case study in exchange",
    ]),
  }),
  team: Object.freeze({
    name: "Team",
    priceCents: 100000,
    yearlyCents: 1200000,
    builders: 10,
    activeApps: 50,
    externalUsers: 2000,
    overage: OVERAGE,
    spendLimitCents: 20000,
    features: Object.freeze([
      "Unlimited members, 50 active apps",
      "2,000 external users a month",
      "$25 per extra active app, $2 per extra external user",
    ]),
  }),
  enterprise: Object.freeze({
    name: "Enterprise",
    priceCents: 0,
    fromYearlyCents: 3000000,
    contactOnly: true,
    builders: null,
    activeApps: null,
    externalUsers: null,
    spendLimitCents: 50000,
    features: Object.freeze([
      "From $30,000 a year",
      "SSO and audit export",
      "Self-host licence",
      "Support terms",
    ]),
  }),
});
const CALL_COST_CENTS = 1;
// A background build runs several model calls (plan, pages, fixes), so it
// spends this many call units of the ceiling while it counts as one call.
const BUILD_UNITS = 5;
const MAX_SPEND_LIMIT_CENTS = 1_000_000;
// Account-wide ceiling: host-paid AI spend across every workspace in one UTC
// day. It protects the operator's model bill from a burst of paid workspaces.
const DAILY_SPEND_CENTS = 5000;
// Calls are counted for the spend meter only. There is no monthly build quota.
const NO_CALL_QUOTA = 1_000_000_000;
const DAY_MS = 86_400_000;
// Stripe test secret keys, restricted test keys and claimable-sandbox keys.
const TEST_KEY = /^(sk|rk|rkcs)_test_[A-Za-z0-9_]+$/;
const WEBHOOK_TOLERANCE_SECONDS = 300;

function enabled(env = process.env) {
  return env.UNTL_BILLING === "1";
}

function monthKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 7);
}

function costPerCall(env = process.env) {
  const value = Number(env.UNTL_BILLING_CALL_CENTS ?? CALL_COST_CENTS);
  return Number.isInteger(value) && value >= 0 && value <= 1000 ? value : CALL_COST_CENTS;
}

function buildUnits(env = process.env) {
  const value = Number(env.UNTL_BILLING_BUILD_UNITS ?? BUILD_UNITS);
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : BUILD_UNITS;
}

function dailySpendLimit(env = process.env) {
  const value = Number(env.UNTL_BILLING_DAILY_CENTS ?? DAILY_SPEND_CENTS);
  return Number.isInteger(value) && value >= 0 && value <= 100_000_000 ? value : DAILY_SPEND_CENTS;
}

function dayKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

function dailyId(day) {
  return "billing_day:" + day;
}

function priceIdFor(planName, env = process.env, interval = "month") {
  const base = "UNTL_STRIPE_PRICE_" + planName.toUpperCase();
  const value = (interval === "year" ? env[base + "_YEARLY"] : env[base]) || "";
  return /^price_[A-Za-z0-9_]+$/.test(value) ? value : "";
}

function billingId(scope) {
  return "billing:" + scope;
}

function usageId(scope, month) {
  return "billing_usage:" + scope + ":" + month;
}

// DynamoDB items arrive as attribute maps. Decode them before any limit math.
function decodeBilling(item) {
  if (!item) return undefined;
  const spend = Number(item.spendLimitCents?.N);
  const pilot = Number(item.pilotStartedAt?.N);
  return {
    plan: item.plan?.S,
    spendLimitCents: Number.isInteger(spend) ? spend : undefined,
    stripeCustomerId: item.stripeCustomerId?.S,
    subscriptionId: item.subscriptionId?.S,
    ...(item.endedSubscriptionId?.S ? { endedSubscriptionId: item.endedSubscriptionId.S } : {}),
    ...(Number.isInteger(pilot) ? { pilotStartedAt: pilot } : {}),
  };
}

function decodeUsage(item) {
  if (!item) return undefined;
  return {
    calls: Number(item.calls?.N || 0),
    spendCents: Number(item.spendCents?.N || 0),
  };
}

function planOf(item) {
  const name = item?.plan;
  return Object.hasOwn(PLANS, name) ? name : "free";
}

function planLimits(plan) {
  return {
    builders: plan.builders,
    activeApps: plan.activeApps,
    externalUsers: plan.externalUsers,
    overage: plan.overage || null,
    priceCents: plan.priceCents,
    ...(plan.yearlyCents ? { yearlyCents: plan.yearlyCents } : {}),
    ...(plan.fromYearlyCents ? { fromYearlyCents: plan.fromYearlyCents } : {}),
    ...(plan.contactOnly ? { contactOnly: true } : {}),
    ...(plan.lockMonths ? { lockMonths: plan.lockMonths } : {}),
  };
}

function limitsFor(item, env = process.env) {
  const plan = PLANS[planOf(item)];
  const stored = Number(item?.spendLimitCents);
  // An owner may lower the AI spend ceiling, never raise it past the plan's.
  const spendLimitCents =
    Number.isInteger(stored) && stored >= 0 && stored <= MAX_SPEND_LIMIT_CENTS
      ? Math.min(stored, plan.spendLimitCents)
      : plan.spendLimitCents;
  return {
    plan: planOf(item),
    name: plan.name,
    ...planLimits(plan),
    trialDays: plan.trialDays || 0,
    spendLimitCents,
    callCostCents: costPerCall(env),
  };
}

// Extra active apps and external users beyond the plan, and their price.
function overageFor(limits, counts) {
  const rates = limits.overage || { activeAppCents: 0, externalUserCents: 0 };
  const activeApps =
    limits.activeApps === null ? 0 : Math.max(0, (counts.activeApps || 0) - limits.activeApps);
  const externalUsers =
    limits.externalUsers === null
      ? 0
      : Math.max(0, (counts.externalUsers || 0) - limits.externalUsers);
  const activeAppCents = activeApps * rates.activeAppCents;
  const externalUserCents = externalUsers * rates.externalUserCents;
  return {
    activeApps,
    externalUsers,
    activeAppCents,
    externalUserCents,
    monthlyCents: activeAppCents + externalUserCents,
  };
}

function countsOf(meter) {
  const value = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
  return {
    builders: value(meter?.builders),
    activeApps: value(meter?.activeApps),
    externalUsers: value(meter?.externalUsers),
  };
}

// Pilot ends trialDays after its first AI build. Paid plans never end here.
function pilotEndsAt(item) {
  if (planOf(item) !== "free") return undefined;
  const started = Number(item?.pilotStartedAt);
  if (!Number.isInteger(started) || started <= 0) return undefined;
  return started + PLANS.free.trialDays * DAY_MS;
}

function state({ billing, usage, month, env = process.env, now = Date.now(), counts }) {
  const limits = limitsFor(billing, env);
  const calls = Number(usage?.calls || 0);
  const spendCents = Number(usage?.spendCents || 0);
  const metered = countsOf(counts);
  return {
    enabled: true,
    month: month || monthKey(now),
    plans: Object.entries(PLANS).map(([id, p]) => ({ id, ...p })),
    current: limits,
    usage: {
      calls,
      spendCents,
      spendLeftCents: Math.max(0, limits.spendLimitCents - spendCents),
      ...metered,
      overage: overageFor(limits, metered),
    },
    pilotEndsAt: pilotEndsAt(billing),
    dailySpendLimitCents: dailySpendLimit(env),
    portal: Boolean(billing?.stripeCustomerId),
    stripeMode: TEST_KEY.test(env.UNTL_STRIPE_SECRET_KEY || "")
      ? "test"
      : "unconfigured",
  };
}

// Read a workspace's metering from the SQLite snapshot the operator already
// loaded. Active apps are published and not ended. External users are distinct
// signed-in end users (site_users.email) seen in the UTC month. Builders are
// the owner plus members with the builder role. `appId` also returns the app's
// own contribution: whether it is already active and how many outside users
// its access plan or sign-in list invites.
function meterFromSnapshot(bytes, appId, now = Date.now()) {
  const empty = { builders: 1, activeApps: 0, externalUsers: 0 };
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return appId ? { ...empty, app: null } : empty;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "untl-meter-"));
  const file = path.join(dir, "account.db");
  let db;
  try {
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(file, { readOnly: true });
    const one = (sql, params = []) => {
      try {
        const row = db.prepare(sql).get(...params);
        const value = row ? Object.values(row)[0] : 0;
        return Number.isInteger(Number(value)) ? Number(value) : 0;
      } catch {
        return 0;
      }
    };
    const monthStart = Date.UTC(
      Number(monthKey(now).slice(0, 4)),
      Number(monthKey(now).slice(5, 7)) - 1,
      1,
    );
    const builders = 1 + one("SELECT count(*) AS n FROM members WHERE role = 'builder'");
    const activeApps = one(
      "SELECT count(*) AS n FROM custom_apps WHERE closed IS NULL AND deadline > ?",
      [now],
    );
    const externalUsers = one(
      "SELECT count(DISTINCT email) AS n FROM site_users WHERE last >= ?",
      [monthStart],
    );
    const meter = { builders, activeApps, externalUsers };
    if (!appId) return meter;
    let app = null;
    try {
      const row = db
        .prepare("SELECT id, closed, deadline, snapshot FROM custom_apps WHERE id = ?")
        .get(String(appId));
      if (row) {
        const active = row.closed === null && Number(row.deadline) > now;
        let invited = 0;
        try {
          const snapshot = JSON.parse(row.snapshot || "{}");
          const assignments = snapshot?.accessPlan?.assignments;
          if (Array.isArray(assignments)) invited = Math.max(invited, assignments.length);
        } catch {}
        try {
          const domain = db
            .prepare("SELECT sign_in FROM site_domains WHERE app = ?")
            .get(String(appId));
          const plan = domain ? JSON.parse(domain.sign_in || "{}") : null;
          if (plan?.mode === "emails" && Array.isArray(plan.emails)) {
            invited = Math.max(invited, plan.emails.length);
          }
        } catch {}
        app = {
          id: row.id,
          active,
          addsActiveApps: active ? 0 : 1,
          invitedExternalUsers: invited,
        };
      }
    } catch {}
    return { ...meter, app };
  } finally {
    try {
      db?.close();
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function meterReader(meter, store, scope) {
  if (typeof meter === "function") return (appId) => meter(appId);
  if (store && typeof store.meter === "function") return (appId) => store.meter(scope, appId);
  return null;
}

async function stripeCall(fetchImpl, env, method, path, form) {
  const key = env.UNTL_STRIPE_SECRET_KEY || "";
  if (!TEST_KEY.test(key)) {
    return { error: [503, "Paid checkout needs a Stripe test key on this server."] };
  }
  const base = (env.UNTL_STRIPE_API || "https://api.stripe.com").replace(/\/+$/, "");
  let response;
  try {
    response = await fetchImpl(base + path, {
      method,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { error: [502, "Stripe test mode did not answer. Try again."] };
  }
  if (!response.ok) {
    return { error: [502, "Stripe test mode refused the request. Check the test key."] };
  }
  const json = await response.json().catch(() => null);
  if (!json || typeof json !== "object") {
    return { error: [502, "Stripe test mode returned an invalid answer."] };
  }
  return { json };
}

function sessionUrl(url) {
  return typeof url === "string" && /^https?:\/\/[^\s]+$/.test(url) ? url : "";
}

function payable(planName) {
  return (
    typeof planName === "string" &&
    Object.hasOwn(PLANS, planName) &&
    PLANS[planName].priceCents > 0 &&
    !PLANS[planName].contactOnly
  );
}

async function route({
  method,
  route,
  query = "",
  body,
  scope,
  store,
  env = process.env,
  fetchImpl = fetch,
  now = Date.now(),
  meter,
}) {
  const reply = (status, payload) => ({ status, body: payload });
  const readMeter = meterReader(meter, store, scope);
  if (method === "GET" && route === "/api/billing") {
    const month = monthKey(now);
    const billing = await store.getBilling(scope);
    const usage = await store.getUsage(scope, month);
    const counts = readMeter ? await readMeter() : undefined;
    return reply(200, state({ billing, usage, month, env, now, counts }));
  }
  if (method === "GET" && route === "/api/billing/impact") {
    const appId = new URLSearchParams(query || "").get("app") || body?.app;
    if (typeof appId !== "string" || !appId) {
      return reply(400, { error: "Add ?app=<id> to see the price impact." });
    }
    if (!readMeter) {
      return reply(503, { error: "Usage metering is not configured on this server." });
    }
    const billing = await store.getBilling(scope);
    const limits = limitsFor(billing, env);
    const metered = await readMeter(appId);
    if (!metered || (metered.app !== undefined && metered.app === null)) {
      return reply(404, { error: "This app was not found." });
    }
    const current = countsOf(metered);
    const app = metered.app || { id: appId, active: false, addsActiveApps: 1, invitedExternalUsers: 0 };
    const after = {
      builders: current.builders,
      activeApps: current.activeApps + (app.addsActiveApps ? 1 : 0),
      externalUsers: current.externalUsers + (app.invitedExternalUsers || 0),
    };
    const overage = overageFor(limits, after);
    return reply(200, {
      plan: limits.plan,
      planName: limits.name,
      month: monthKey(now),
      app: {
        id: app.id,
        active: Boolean(app.active),
        addsActiveApps: app.addsActiveApps ? 1 : 0,
        invitedExternalUsers: app.invitedExternalUsers || 0,
      },
      current,
      after,
      included: {
        builders: limits.builders,
        activeApps: limits.activeApps,
        externalUsers: limits.externalUsers,
      },
      overage,
      priceCents: limits.priceCents,
      projectedMonthlyCents: limits.priceCents + overage.monthlyCents,
    });
  }
  if (method === "POST" && route === "/api/billing/checkout") {
    const planName = body.plan;
    if (!payable(planName)) {
      return reply(400, { error: "Choose a paid plan: design or team. Enterprise is a conversation: talk to us." });
    }
    const interval = body.interval === undefined ? "month" : body.interval;
    if (interval !== "month" && interval !== "year") {
      return reply(400, { error: "Choose monthly or yearly billing." });
    }
    const plan = PLANS[planName];
    const amount = interval === "year" ? plan.yearlyCents : plan.priceCents;
    if (!Number.isInteger(amount) || amount <= 0) {
      return reply(400, { error: "That plan is billed monthly only." });
    }
    const appUrl = (env.UNTL_APP_URL || "https://app.untl.fyi").replace(/\/+$/, "");
    // A seeded Stripe price (scripts/stripe-seed.mjs) is used when its ID is
    // set; otherwise the same amount is sent inline.
    const priceId = priceIdFor(planName, env, interval);
    const line = priceId
      ? { "line_items[0][price]": priceId }
      : {
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": String(amount),
          "line_items[0][price_data][recurring][interval]": interval,
          "line_items[0][price_data][product_data][name]": "Untl " + plan.name,
        };
    const current = await store.getBilling(scope);
    const result = await stripeCall(fetchImpl, env, "POST", "/v1/checkout/sessions", {
      mode: "subscription",
      success_url: appUrl + "/#settings/plan?session={CHECKOUT_SESSION_ID}",
      cancel_url: appUrl + "/#settings/plan",
      "line_items[0][quantity]": "1",
      ...line,
      ...(current?.stripeCustomerId ? { customer: current.stripeCustomerId } : {}),
      "metadata[scope]": scope,
      "metadata[plan]": planName,
      "metadata[interval]": interval,
      "subscription_data[metadata][scope]": scope,
      "subscription_data[metadata][plan]": planName,
      "subscription_data[metadata][interval]": interval,
    });
    if (result.error) return reply(result.error[0], { error: result.error[1] });
    const session = result.json;
    if (
      typeof session.id !== "string" ||
      !session.id ||
      !sessionUrl(session.url) ||
      session.mode !== "subscription" ||
      session.livemode !== false
    ) {
      return reply(502, { error: "Stripe did not return a test-mode subscription checkout." });
    }
    return reply(200, { sessionId: session.id, url: session.url, mode: "test" });
  }
  if (method === "POST" && route === "/api/billing/confirm") {
    const sessionId = body.sessionId;
    if (typeof sessionId !== "string" || !/^cs_(test|live)_[A-Za-z0-9_]+$/.test(sessionId)) {
      return reply(400, { error: "Send a checkout session ID from Stripe test mode." });
    }
    if (sessionId.startsWith("cs_live_")) {
      return reply(400, { error: "Live checkout sessions are refused. Use Stripe test mode." });
    }
    const result = await stripeCall(
      fetchImpl,
      env,
      "GET",
      "/v1/checkout/sessions/" + encodeURIComponent(sessionId),
    );
    if (result.error) return reply(result.error[0], { error: result.error[1] });
    const session = result.json;
    const planName = session.metadata?.plan;
    if (
      session.id !== sessionId ||
      session.livemode !== false ||
      session.mode !== "subscription" ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      session.metadata?.scope !== scope ||
      !payable(planName)
    ) {
      return reply(409, { error: "This test checkout is not complete for this workspace." });
    }
    // A completed session stays "complete" after the subscription ends, so
    // the subscription itself must still be live.
    if (typeof session.subscription !== "string") {
      return reply(409, { error: "This test checkout has no subscription." });
    }
    const sub = await stripeCall(
      fetchImpl,
      env,
      "GET",
      "/v1/subscriptions/" + encodeURIComponent(session.subscription),
    );
    if (sub.error) return reply(sub.error[0], { error: sub.error[1] });
    if (!["active", "trialing"].includes(sub.json?.status)) {
      return reply(409, { error: "This subscription is no longer active. Start a new checkout." });
    }
    const current = await store.getBilling(scope);
    await store.putBilling(scope, {
      plan: planName,
      spendLimitCents: PLANS[planName].spendLimitCents,
      stripeCustomerId: typeof session.customer === "string" ? session.customer : current?.stripeCustomerId,
      subscriptionId: typeof session.subscription === "string" ? session.subscription : current?.subscriptionId,
    });
    return reply(200, {
      plan: planName,
      spendLimitCents: PLANS[planName].spendLimitCents,
    });
  }
  if (method === "POST" && route === "/api/billing/portal") {
    const current = await store.getBilling(scope);
    if (!current?.stripeCustomerId) {
      return reply(409, { error: "This workspace has no paid plan to manage yet." });
    }
    const appUrl = (env.UNTL_APP_URL || "https://app.untl.fyi").replace(/\/+$/, "");
    const result = await stripeCall(fetchImpl, env, "POST", "/v1/billing_portal/sessions", {
      customer: current.stripeCustomerId,
      return_url: appUrl + "/#settings/plan",
    });
    if (result.error) return reply(result.error[0], { error: result.error[1] });
    if (!sessionUrl(result.json.url) || result.json.livemode !== false) {
      return reply(502, { error: "Stripe did not return a test-mode billing portal." });
    }
    return reply(200, { url: result.json.url });
  }
  if (method === "POST" && route === "/api/billing/limits") {
    const value = body.spendLimitCents;
    if (!Number.isInteger(value) || value < 0 || value > MAX_SPEND_LIMIT_CENTS) {
      return reply(400, {
        error: `Choose a monthly spend limit from 0 to ${MAX_SPEND_LIMIT_CENTS} cents.`,
      });
    }
    const current = await store.getBilling(scope);
    const ceiling = PLANS[planOf(current)].spendLimitCents;
    if (value > ceiling) {
      return reply(400, {
        error: `Your plan allows a monthly spend limit up to ${ceiling} cents.`,
      });
    }
    // Change only the limit, so a plan change from a webhook at the same
    // moment is never written back over.
    if (typeof store.setSpendLimit === "function") {
      await store.setSpendLimit(scope, value);
    } else {
      await store.putBilling(scope, { ...current, plan: planOf(current), spendLimitCents: value });
    }
    return reply(200, { spendLimitCents: value });
  }
  return reply(404, { error: "Unknown route." });
}

// Count one reserved Nexus call against the workspace's monthly AI spend
// ceiling and the account-wide daily spend ceiling, all in one atomic store
// write. Returns null when allowed, or the limit that stopped it. Called
// before every host-paid model call. AI builds and credits are not a plan
// quota: only the spend ceiling stops a runaway loop.
async function reserve({ scope, store, env = process.env, now = Date.now(), build = false }) {
  const month = monthKey(now);
  const billing = await store.getBilling(scope);
  const ends = pilotEndsAt(billing);
  if (ends !== undefined && now >= ends) return "billing_pilot";
  const limits = limitsFor(billing, env);
  const outcome = await store.addUsage(scope, month, {
    callCostCents: limits.callCostCents * (build ? buildUnits(env) : 1),
    callLimit: NO_CALL_QUOTA,
    spendLimitCents: limits.spendLimitCents,
    day: dayKey(now),
    dailyLimitCents: dailySpendLimit(env),
  });
  if (outcome === "ok") {
    if (planOf(billing) === "free" && !billing?.pilotStartedAt) {
      // Conditional write: a checkout that lands in between keeps its plan.
      if (store.startPilot) await store.startPilot(scope, now);
      else await store.putBilling(scope, { ...billing, plan: "free", pilotStartedAt: now });
    }
    return null;
  }
  if (outcome === "day") return "billing_day";
  return outcome === "spend" ? "billing_spend" : "billing_plan";
}

// Stripe-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">. Any v1 entry may
// match (Stripe sends more than one while a secret rotates).
function verifySignature(rawBody, header, secret, now = Date.now()) {
  if (typeof header !== "string" || !secret) return false;
  let t = "";
  const sigs = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v || "";
    if (k === "v1" && /^[a-f0-9]{64}$/.test(v || "")) sigs.push(v);
  }
  if (!/^\d+$/.test(t) || sigs.length === 0) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(t)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const expected = crypto.createHmac("sha256", secret).update(t + "." + rawBody).digest();
  return sigs.some((hex) => {
    const got = Buffer.from(hex, "hex");
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

// A webhook writes only the plan and Stripe fields it changes, never the
// whole row: a spend limit the owner lowered a moment ago stays as it is.
// The effective limit is always capped by the plan (limitsFor).
async function writePlan(store, scope, current, fields) {
  if (typeof store.updatePlan === "function") return store.updatePlan(scope, fields);
  return store.putBilling(scope, { ...(current || {}), ...fields });
}

// Stripe webhook. Needs no session: the signature is the only trust. Sets the
// workspace plan from a completed test checkout and drops it back to Pilot
// when the subscription ends.
async function webhook({ rawBody, signature, store, env = process.env, now = Date.now(), fetchImpl = fetch }) {
  const secret = env.UNTL_STRIPE_WEBHOOK_SECRET || "";
  if (!/^whsec_[A-Za-z0-9_]+$/.test(secret)) {
    return { status: 503, body: { error: "Stripe webhooks are not configured on this server." } };
  }
  if (!verifySignature(rawBody, signature, secret, now)) {
    return { status: 400, body: { error: "Stripe signature check failed." } };
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "Invalid event." } };
  }
  if (!event || event.livemode !== false) {
    return { status: 400, body: { error: "Live events are refused. Use Stripe test mode." } };
  }
  const object = event.data?.object || {};
  const scope = object.metadata?.scope;
  const planName = object.metadata?.plan;
  if (typeof scope !== "string" || !scope) return { status: 200, body: { received: true } };
  const current = await store.getBilling(scope);
  if (event.type === "checkout.session.completed") {
    if (
      object.mode !== "subscription" ||
      object.payment_status !== "paid" ||
      !payable(planName)
    ) {
      return { status: 200, body: { received: true } };
    }
    // A late or replayed event for a subscription that already ended never
    // brings the paid plan back.
    const subscription = typeof object.subscription === "string" ? object.subscription : null;
    if (subscription && subscription === current?.endedSubscriptionId) {
      return { status: 200, body: { received: true } };
    }
    // With a key, ask Stripe that the subscription is still live.
    if (TEST_KEY.test(env.UNTL_STRIPE_SECRET_KEY || "")) {
      if (!subscription) return { status: 200, body: { received: true } };
      const sub = await stripeCall(fetchImpl, env, "GET", "/v1/subscriptions/" + encodeURIComponent(subscription));
      if (sub.error) return { status: 503, body: { error: "Could not check the subscription. Stripe will retry." } };
      if (!["active", "trialing"].includes(sub.json?.status)) {
        return { status: 200, body: { received: true } };
      }
    }
    await writePlan(store, scope, current, {
      plan: planName,
      ...(typeof object.customer === "string" ? { stripeCustomerId: object.customer } : {}),
      ...(typeof object.subscription === "string" ? { subscriptionId: object.subscription } : {}),
    });
    return { status: 200, body: { received: true, plan: planName } };
  }
  // A plan change in the Stripe portal moves the subscription to another
  // seeded price; follow it while the subscription is live.
  if (
    event.type === "customer.subscription.updated" &&
    ["active", "trialing"].includes(object.status) &&
    current &&
    object.id === current.subscriptionId
  ) {
    const priceId = object.items?.data?.[0]?.price?.id;
    const next = Object.keys(PLANS).find(
      (id) =>
        payable(id) &&
        priceId &&
        (priceIdFor(id, env, "month") === priceId || priceIdFor(id, env, "year") === priceId),
    );
    if (next && next !== current.plan) {
      await writePlan(store, scope, current, { plan: next });
      return { status: 200, body: { received: true, plan: next } };
    }
    return { status: 200, body: { received: true } };
  }
  const ended =
    event.type === "customer.subscription.deleted" ||
    (event.type === "customer.subscription.updated" &&
      ["canceled", "unpaid", "incomplete_expired"].includes(object.status));
  if (ended && current && object.id === current.subscriptionId) {
    await writePlan(store, scope, current, {
      plan: "free",
      endedSubscriptionId: current.subscriptionId,
      ...(current.pilotStartedAt ? {} : { pilotStartedAt: now }),
    });
    return { status: 200, body: { received: true, plan: "free" } };
  }
  return { status: 200, body: { received: true } };
}

module.exports = {
  PLANS,
  OVERAGE,
  enabled,
  monthKey,
  dayKey,
  dailyId,
  dailySpendLimit,
  buildUnits,
  pilotEndsAt,
  priceIdFor,
  verifySignature,
  webhook,
  costPerCall,
  limitsFor,
  overageFor,
  meterFromSnapshot,
  billingId,
  usageId,
  decodeBilling,
  decodeUsage,
  state,
  route,
  reserve,
};
