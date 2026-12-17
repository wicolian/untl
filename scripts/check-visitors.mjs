#!/usr/bin/env node
// N visitors open the site in the same second. Each loads the page, then its first files together, like a browser.
// Usage: node scripts/check-visitors.mjs --base URL [--visitors 1,3,5,10]
// Node built-ins only. Makes no model calls and creates no workspace.

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const base = option("--base", "https://demo.untl.fyi").replace(/\/+$/, "");
const counts = option("--visitors", "1,3,5,10")
  .split(",")
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
if (!counts.length) {
  console.error("Usage: node scripts/check-visitors.mjs --base URL [--visitors 1,3,5,10]");
  process.exit(2);
}

async function get(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { "accept-encoding": "gzip, br" },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.text();
    return { status: res.status, ms: Date.now() - started, body };
  } catch {
    return { status: "error", ms: Date.now() - started, body: "" };
  }
}

const pageUrl = base + "/";
const page = await get(pageUrl);
if (page.status !== 200) {
  console.log(`page ${pageUrl} answered ${page.status}`);
  process.exit(1);
}

// Same-origin files named in src or href of tags a browser loads with the page.
const origin = new URL(base).origin;
const files = [];
for (const tag of page.body.matchAll(/<(?:script|link|img|source|video|audio|iframe)\b[^>]*>/gi)) {
  const attr = tag[0].match(/\b(?:src|href)\s*=\s*["']([^"']+)["']/i);
  if (!attr) continue;
  let url;
  try {
    url = new URL(attr[1], pageUrl);
  } catch {
    continue;
  }
  if (url.origin !== origin || !/^https?:$/.test(url.protocol)) continue;
  if (!files.includes(url.href)) files.push(url.href);
}
console.log(`page ${pageUrl} and ${files.length} files: ${files.map((f) => new URL(f).pathname).join(" ") || "none"}`);

const visit = async () => {
  const first = await get(pageUrl);
  const rest = await Promise.all(files.map((f) => get(f)));
  return [first, ...rest];
};

let failed = false;
for (const [index, n] of counts.entries()) {
  const pages = await Promise.all(Array.from({ length: n }, visit));
  const flat = pages.flat();
  const by = {};
  for (const r of flat) by[r.status] = (by[r.status] || 0) + 1;
  const broken = pages.filter((v) => v.some((r) => r.status !== 200)).length;
  const ms = flat.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    `${n} visitors: ${broken} broken pages | answers ${JSON.stringify(by)} | median ${ms[ms.length >> 1]} ms, worst ${ms.at(-1)} ms`,
  );
  if (broken) failed = true;
  if (index < counts.length - 1) await new Promise((r) => setTimeout(r, 6000));
}
process.exit(failed ? 1 : 0);
