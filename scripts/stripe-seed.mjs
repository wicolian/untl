#!/usr/bin/env node
// Create the Untl products and prices in a Stripe TEST account.
// Idempotent: products use fixed IDs and prices use lookup keys, so a second
// run changes nothing. Old prices (the $29 Team and $199 Scale draft) are
// archived, never deleted. Reads UNTL_STRIPE_SECRET_KEY from the environment
// and refuses live keys. Prints the env lines the operator needs.
//
//   UNTL_STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-seed.mjs

const key = process.env.UNTL_STRIPE_SECRET_KEY || "";
if (!/^(sk|rk|rkcs)_test_[A-Za-z0-9_]+$/.test(key)) {
  console.error("Set UNTL_STRIPE_SECRET_KEY to a Stripe test key. Live keys are refused.");
  process.exit(1);
}
const api = (process.env.UNTL_STRIPE_API || "https://api.stripe.com").replace(/\/+$/, "");

// Keep in step with operator/billing.js PLANS and docs/unit-economics.md.
const PLANS = [
  {
    id: "design",
    product: "untl_design",
    name: "Untl Design partner",
    description:
      "Per workspace per month. 5 builders, 20 active apps, 500 external users. Price locked 12 months, case study in exchange.",
    prices: [
      { interval: "month", cents: 50000, lookup: "untl_design_monthly_usd_50000", env: "UNTL_STRIPE_PRICE_DESIGN" },
    ],
  },
  {
    id: "team",
    product: "untl_team",
    name: "Untl Team",
    description:
      "Per workspace. 10 builders, 50 active apps, 2,000 external users. Overage $25 per active app and $2 per external user a month.",
    prices: [
      { interval: "month", cents: 100000, lookup: "untl_team_monthly_usd_100000", env: "UNTL_STRIPE_PRICE_TEAM" },
      { interval: "year", cents: 1200000, lookup: "untl_team_yearly_usd_1200000", env: "UNTL_STRIPE_PRICE_TEAM_YEARLY" },
    ],
  },
];

// Products from the draft $29/$199 plans. Their prices and the Scale product
// are archived so checkout cannot land on them.
const RETIRED_PRODUCTS = ["untl_scale"];

async function stripe(method, path, form) {
  const res = await fetch(api + path, {
    method,
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

const lines = [];
const keep = new Map();
for (const plan of PLANS) {
  let product = await stripe("GET", "/v1/products/" + plan.product);
  if (product.status === 404) {
    product = await stripe("POST", "/v1/products", {
      id: plan.product,
      name: plan.name,
      description: plan.description,
      "metadata[plan]": plan.id,
    });
  } else if (product.ok && (product.json.name !== plan.name || product.json.description !== plan.description)) {
    product = await stripe("POST", "/v1/products/" + plan.product, {
      name: plan.name,
      description: plan.description,
      "metadata[plan]": plan.id,
    });
  }
  if (!product.ok) throw new Error(`product ${plan.product}: ${product.status} ${product.json?.error?.message}`);
  if (product.json.livemode !== false) throw new Error("Live account refused.");
  for (const price of plan.prices) {
    const found = await stripe("GET", "/v1/prices?active=true&lookup_keys[]=" + encodeURIComponent(price.lookup));
    if (!found.ok) throw new Error(`price lookup ${price.lookup}: ${found.status}`);
    let row = found.json.data?.[0];
    if (!row) {
      const made = await stripe("POST", "/v1/prices", {
        product: plan.product,
        currency: "usd",
        unit_amount: String(price.cents),
        "recurring[interval]": price.interval,
        lookup_key: price.lookup,
        "metadata[plan]": plan.id,
        "metadata[interval]": price.interval,
      });
      if (!made.ok) throw new Error(`price ${price.lookup}: ${made.status} ${made.json?.error?.message}`);
      row = made.json;
      console.error(`created ${price.lookup} -> ${row.id}`);
    } else {
      console.error(`kept ${price.lookup} -> ${row.id}`);
    }
    keep.set(row.id, price.lookup);
    lines.push(`${price.env}=${row.id}`);
  }
}

async function archivePrices(product) {
  const listed = await stripe("GET", "/v1/prices?active=true&limit=100&product=" + encodeURIComponent(product));
  if (!listed.ok) {
    if (listed.status === 404) return;
    throw new Error(`list prices for ${product}: ${listed.status}`);
  }
  for (const price of listed.json.data || []) {
    if (keep.has(price.id)) continue;
    const archived = await stripe("POST", "/v1/prices/" + encodeURIComponent(price.id), { active: "false" });
    if (!archived.ok) {
      throw new Error(`archive price ${price.id}: ${archived.status} ${archived.json?.error?.message}`);
    }
    console.error(`archived ${price.id} (${product}, ${price.unit_amount} ${price.currency} ${price.recurring?.interval || ""})`);
  }
}

for (const plan of PLANS) await archivePrices(plan.product);
for (const product of RETIRED_PRODUCTS) {
  await archivePrices(product);
  const found = await stripe("GET", "/v1/products/" + product);
  if (found.ok && found.json.active !== false) {
    const archived = await stripe("POST", "/v1/products/" + product, { active: "false" });
    if (!archived.ok) {
      throw new Error(`archive product ${product}: ${archived.status} ${archived.json?.error?.message}`);
    }
    console.error(`archived product ${product}`);
  }
}

console.log(lines.join("\n"));
