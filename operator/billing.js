"use strict";
// Hosted plan tiers, monthly compute quotas and spend controls. Off unless
// UNTL_BILLING=1 is set on the operator. Checkout runs in Stripe TEST mode
// only: live keys and livemode responses are refused. Example tiers for the
// test flow, not published prices.

const PLANS = Object.freeze({
  free: Object.freeze({
    name: "Free",
    priceCents: 0,
    monthlyCalls: 50,
    spendLimitCents: 100,
  }),
  team: Object.freeze({
    name: "Team",
    priceCents: 2900,
    monthlyCalls: 500,
    spendLimitCents: 2900,
  }),
  scale: Object.freeze({
    name: "Scale",
    priceCents: 9900,
    monthlyCalls: 3000,
    spendLimitCents: 9900,
  }),
});
const CALL_COST_CENTS = 1;
const MAX_SPEND_LIMIT_CENTS = 1_000_000;
const TEST_KEY = /^sk_test_[A-Za-z0-9_]+$/;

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
  return {
    plan: item.plan?.S,
    spendLimitCents: Number.isInteger(spend) ? spend : undefined,
    stripeCustomerId: item.stripeCustomerId?.S,
    subscriptionId: item.subscriptionId?.S,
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
    const result = await stripeCall(fetchImpl, env, "POST", "/v1/checkout/sessions", {
      mode: "subscription",
      success_url: appUrl + "/#billing?session={CHECKOUT_SESSION_ID}",
      cancel_url: appUrl + "/#billing",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(plan.priceCents),
      "line_items[0][price_data][recurring][interval]": "month",
      "line_items[0][price_data][product_data][name]": "Untl " + plan.name,
      "metadata[scope]": scope,
      "metadata[plan]": planName,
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

// Count one reserved Nexus call against the month's plan quota and spend
// limit. Returns null when allowed, or the limit that stopped it.
async function reserve({ scope, store, env = process.env, now = Date.now() }) {
  const month = monthKey(now);
  const billing = await store.getBilling(scope);
  const limits = limitsFor(billing, env);
  const outcome = await store.addUsage(scope, month, {
    callCostCents: limits.callCostCents,
    callLimit: limits.monthlyCalls,
    spendLimitCents: limits.spendLimitCents,
  });
  if (outcome === "ok") return null;
  return outcome === "spend" ? "billing_spend" : "billing_plan";
}

module.exports = {
  PLANS,
  enabled,
  monthKey,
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
