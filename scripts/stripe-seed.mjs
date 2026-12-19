#!/usr/bin/env node
// Create the Untl products and monthly prices in a Stripe TEST account.
// Idempotent: products use fixed IDs and prices use lookup keys, so a second
// run changes nothing. Reads UNTL_STRIPE_SECRET_KEY from the environment and
// refuses live keys. Prints the env lines the operator needs.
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
    id: "team",
    product: "untl_team",
    name: "Untl Team",
    description: "Per workspace per month. 500 AI builds, own subdomain, embeds, shared objects.",
    cents: 2900,
  },
  {
    id: "scale",
    product: "untl_scale",
    name: "Untl Scale",
    description: "Per workspace per month. 2,000 AI builds, self-host license, SSO coming.",
    cents: 19900,
  },
];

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
for (const plan of PLANS) {
  let product = await stripe("GET", "/v1/products/" + plan.product);
  if (product.status === 404) {
    product = await stripe("POST", "/v1/products", {
      id: plan.product,
      name: plan.name,
      description: plan.description,
      "metadata[plan]": plan.id,
    });
  }
  if (!product.ok) throw new Error(`product ${plan.product}: ${product.status} ${product.json?.error?.message}`);
  if (product.json.livemode !== false) throw new Error("Live account refused.");
  const lookup = `untl_${plan.id}_monthly_usd_${plan.cents}`;
  const found = await stripe("GET", "/v1/prices?active=true&lookup_keys[]=" + encodeURIComponent(lookup));
  if (!found.ok) throw new Error(`price lookup ${lookup}: ${found.status}`);
  let price = found.json.data?.[0];
  if (!price) {
    const made = await stripe("POST", "/v1/prices", {
      product: plan.product,
      currency: "usd",
      unit_amount: String(plan.cents),
      "recurring[interval]": "month",
      lookup_key: lookup,
      "metadata[plan]": plan.id,
    });
    if (!made.ok) throw new Error(`price ${lookup}: ${made.status} ${made.json?.error?.message}`);
    price = made.json;
    console.error(`created ${lookup} -> ${price.id}`);
  } else {
    console.error(`kept ${lookup} -> ${price.id}`);
  }
  lines.push(`UNTL_STRIPE_PRICE_${plan.id.toUpperCase()}=${price.id}`);
}
console.log(lines.join("\n"));
