"use strict";
// Hosted plans, monthly AI build quotas and spend ceilings. Off unless
// UNTL_BILLING=1 is set on the operator, so self-hosted operators and tests
// are unchanged. Checkout runs in Stripe TEST mode only: live keys and
// livemode responses are refused. Prices are set from docs/unit-economics.md.

const crypto = require("node:crypto");

// One "AI build" is one host-paid Nexus call (guided plan, guide, app
// generation or background build). The plan id `free` is shown as Pilot.
const PLANS = Object.freeze({
  free: Object.freeze({
    name: "Pilot",
    priceCents: 0,
    monthlyCalls: 50,
    spendLimitCents: 100,
    trialDays: 14,
    features: Object.freeze([
      "14 days, 50 AI builds",
      "Business map, templates and skills",
      "Published apps on untl.fyi links",
    ]),
  }),
  team: Object.freeze({
    name: "Team",
    priceCents: 2900,
    monthlyCalls: 500,
    spendLimitCents: 1000,
    trialDays: 0,
    features: Object.freeze([
      "500 AI builds a month per workspace",
      "Own subdomain and embeds",
      "Shared objects across apps",
    ]),
  }),
  scale: Object.freeze({
    name: "Scale",
    priceCents: 19900,
    monthlyCalls: 2000,
    spendLimitCents: 4000,
    trialDays: 0,
    features: Object.freeze([
      "2,000 AI builds a month per workspace",
      "Self-host license",
      "SSO (coming)",
    ]),
  }),
});
const CALL_COST_CENTS = 1;
// A background build runs several model calls (plan, pages, fixes), so it
// spends this many call units of the ceiling while it counts as one AI build.
const BUILD_UNITS = 5;
const MAX_SPEND_LIMIT_CENTS = 1_000_000;
// Account-wide ceiling: host-paid AI spend across every workspace in one UTC
// day. It protects the operator's model bill from a burst of paid workspaces.
const DAILY_SPEND_CENTS = 5000;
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

function priceIdFor(planName, env = process.env) {
  const value = env["UNTL_STRIPE_PRICE_" + planName.toUpperCase()] || "";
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

function limitsFor(item, env = process.env) {
  const plan = PLANS[planOf(item)];
  const stored = Number(item?.spendLimitCents);
  const spendLimitCents =
    Number.isInteger(stored) && stored >= 0 && stored <= MAX_SPEND_LIMIT_CENTS
      ? stored
      : plan.spendLimitCents;
  return {
    plan: planOf(item),
    name: plan.name,
    priceCents: plan.priceCents,
    monthlyCalls: plan.monthlyCalls,
    spendLimitCents,
    callCostCents: costPerCall(env),
  };
}

// Pilot ends trialDays after its first AI build. Paid plans never end here.
function pilotEndsAt(item) {
  if (planOf(item) !== "free") return undefined;
  const started = Number(item?.pilotStartedAt);
  if (!Number.isInteger(started) || started <= 0) return undefined;
  return started + PLANS.free.trialDays * DAY_MS;
}

function state({ billing, usage, month, env = process.env, now = Date.now() }) {
  const limits = limitsFor(billing, env);
  const calls = Number(usage?.calls || 0);
  const spendCents = Number(usage?.spendCents || 0);
  return {
    enabled: true,
    month: month || monthKey(now),
    plans: Object.entries(PLANS).map(([id, p]) => ({ id, ...p })),
    current: limits,
    usage: {
      calls,
      callsLeft: Math.max(0, limits.monthlyCalls - calls),
      spendCents,
      spendLeftCents: Math.max(0, limits.spendLimitCents - spendCents),
    },
    pilotEndsAt: pilotEndsAt(billing),
    dailySpendLimitCents: dailySpendLimit(env),
    portal: Boolean(billing?.stripeCustomerId),
    stripeMode: TEST_KEY.test(env.UNTL_STRIPE_SECRET_KEY || "")
      ? "test"
      : "unconfigured",
  };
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

async function route({ method, route, body, scope, store, env = process.env, fetchImpl = fetch, now = Date.now() }) {
  const reply = (status, payload) => ({ status, body: payload });
  if (method === "GET" && route === "/api/billing") {
    const month = monthKey(now);
    const billing = await store.getBilling(scope);
    const usage = await store.getUsage(scope, month);
    return reply(200, state({ billing, usage, month, env, now }));
  }
  if (method === "POST" && route === "/api/billing/checkout") {
    const planName = body.plan;
    if (typeof planName !== "string" || !Object.hasOwn(PLANS, planName) || PLANS[planName].priceCents <= 0) {
      return reply(400, { error: "Choose a paid plan: team or scale." });
    }
    const plan = PLANS[planName];
    const appUrl = (env.UNTL_APP_URL || "https://app.untl.fyi").replace(/\/+$/, "");
    // A seeded Stripe price (scripts/stripe-seed.mjs) is used when its ID is
    // set; otherwise the same amount is sent inline.
    const priceId = priceIdFor(planName, env);
    const line = priceId
      ? { "line_items[0][price]": priceId }
      : {
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": String(plan.priceCents),
          "line_items[0][price_data][recurring][interval]": "month",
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
      "subscription_data[metadata][scope]": scope,
      "subscription_data[metadata][plan]": planName,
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
      typeof planName !== "string" ||
      !Object.hasOwn(PLANS, planName) ||
      PLANS[planName].priceCents <= 0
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
    await store.putBilling(scope, {
      ...current,
      plan: planOf(current),
      spendLimitCents: value,
    });
    return reply(200, { spendLimitCents: value });
  }
  return reply(404, { error: "Unknown route." });
}

// Count one reserved Nexus call against the month's plan quota, the
// workspace's monthly spend ceiling and the account-wide daily spend ceiling,
// all in one atomic store write. Returns null when allowed, or the limit that
// stopped it. Called before every host-paid model call.
async function reserve({ scope, store, env = process.env, now = Date.now(), build = false }) {
  const month = monthKey(now);
  const billing = await store.getBilling(scope);
  const ends = pilotEndsAt(billing);
  if (ends !== undefined && now >= ends) return "billing_pilot";
  const limits = limitsFor(billing, env);
  const outcome = await store.addUsage(scope, month, {
    callCostCents: limits.callCostCents * (build ? buildUnits(env) : 1),
    callLimit: limits.monthlyCalls,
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

// Stripe webhook. Needs no session: the signature is the only trust. Sets the
// workspace plan from a completed test checkout and drops it back to Pilot
// when the subscription ends.
async function webhook({ rawBody, signature, store, env = process.env, now = Date.now() }) {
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
      typeof planName !== "string" ||
      !Object.hasOwn(PLANS, planName) ||
      PLANS[planName].priceCents <= 0
    ) {
      return { status: 200, body: { received: true } };
    }
    await store.putBilling(scope, {
      ...current,
      plan: planName,
      spendLimitCents: PLANS[planName].spendLimitCents,
      stripeCustomerId: typeof object.customer === "string" ? object.customer : current?.stripeCustomerId,
      subscriptionId: typeof object.subscription === "string" ? object.subscription : current?.subscriptionId,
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
      (id) => PLANS[id].priceCents > 0 && priceId && priceIdFor(id, env) === priceId,
    );
    if (next && next !== current.plan) {
      await store.putBilling(scope, {
        ...current,
        plan: next,
        spendLimitCents: PLANS[next].spendLimitCents,
      });
      return { status: 200, body: { received: true, plan: next } };
    }
    return { status: 200, body: { received: true } };
  }
  const ended =
    event.type === "customer.subscription.deleted" ||
    (event.type === "customer.subscription.updated" &&
      ["canceled", "unpaid", "incomplete_expired"].includes(object.status));
  if (ended && current && object.id === current.subscriptionId) {
    await store.putBilling(scope, {
      ...current,
      plan: "free",
      spendLimitCents: PLANS.free.spendLimitCents,
      pilotStartedAt: current.pilotStartedAt || now,
    });
    return { status: 200, body: { received: true, plan: "free" } };
  }
  return { status: 200, body: { received: true } };
}

module.exports = {
  PLANS,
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
  billingId,
  usageId,
  decodeBilling,
  decodeUsage,
  state,
  route,
  reserve,
};
