'use strict';

const { randomBytes } = require('node:crypto');
const { Resolver } = require('node:dns/promises');
const { canonicalOrigin } = require('./embed');

const APP_ID = /^[0-9a-f]{64}$/;
const NONCE = /^[0-9a-f]{32}$/;
const PREFIX = 'untl-site-v1=';
const DNS_TIMEOUT = 1400;
const DNS_TRIES = 2;
const RUNNER = 'https://run.untl.fyi';
const TLD = /^[a-z]{2,}$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function hostname(origin) {
  const canonical = canonicalOrigin(origin);
  if (!canonical) return null;
  const host = canonical.slice('https://'.length);
  if (host.length > 245) return null;
  const labels = host.split('.');
  if (labels.length < 3 || labels.some(label => !LABEL.test(label))) return null;
  if (!TLD.test(labels[labels.length - 1])) return null;
  if (/(^|\.)execute-api\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return null;
  if (host === 'untl.fyi' || host.endsWith('.untl.fyi')) {
    return host === 'review.untl.fyi' ? host : null;
  }
  return host;
}

function fresh() {
  return { nonce: randomBytes(16).toString('hex'), active: false };
}

function parse(records) {
  if (!Array.isArray(records)) return null;
  const joined = records.map(parts => (Array.isArray(parts) ? parts.join('') : parts));
  const candidates = joined.filter(text => typeof text === 'string' && text.startsWith(PREFIX));
  if (candidates.length !== 1) return null;
  const value = candidates[0].slice(PREFIX.length);
  if (value.length !== 97) return null;
  const [id, nonce] = value.split('.');
  if (!APP_ID.test(id) || !NONCE.test(nonce)) return null;
  return { id, nonce };
}

class DnsUnavailable extends Error {}

async function lookup(host, ResolverClass = Resolver) {
  if (typeof host !== 'string' || hostname(`https://${host}`) !== host) return null;
  const name = `_untl.${host}`;

  const transient = new Set(['ETIMEOUT', 'ESERVFAIL', 'EREFUSED', 'ECONNREFUSED']);
  const nullish = new Set(['ENODATA', 'ENOTFOUND']);

  for (let attempt = 0; attempt < DNS_TRIES; attempt += 1) {
    const resolver = new ResolverClass({ timeout: DNS_TIMEOUT, tries: 1 });
    try {
      const records = await resolver.resolveTxt(name);
      return parse(records);
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (nullish.has(code)) return null;
      if (transient.has(code) && attempt + 1 < DNS_TRIES) {
        await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
        continue;
      }
      throw new DnsUnavailable();
    } finally {
      resolver.cancel();
    }
  }

  throw new DnsUnavailable();
}

function matches(app, proof, now) {
  if (!app || typeof app !== 'object' || !proof || typeof proof !== 'object') return false;
  if (typeof app.id !== 'string' || !APP_ID.test(app.id) || app.id !== proof.id) return false;
  if (typeof proof.nonce !== 'string' || !NONCE.test(proof.nonce)) return false;
  if (typeof app.grant !== 'string' || !app.grant.startsWith('private:')) return false;
  if (!Number.isSafeInteger(now) || app.closedAt !== null) return false;
  if (!Number.isSafeInteger(app.deadline) || app.deadline <= now) return false;
  let state;
  try {
    state = JSON.parse(app.state);
  } catch {
    return false;
  }
  if (!state || typeof state !== 'object') return false;
  const domain = state.domain;
  if (!domain || typeof domain !== 'object' || domain.active !== true) return false;
  if (typeof domain.nonce !== 'string' || domain.nonce !== proof.nonce) return false;

  return true;
}

function unavailable(transient = false) {
  const message = transient
    ? "We could not verify this address. Refresh the page to try again."
    : "The address may be disconnected or the app may have closed. Ask the organizer for your current link.";
  return {
    statusCode: transient ? 503 : 410,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'x-content-type-options': 'nosniff',
    },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Site unavailable · Untl</title><style>
:root{color-scheme:light dark}body{font:16px/1.55 system-ui;margin:0;display:grid;min-height:100dvh;place-items:center}
main{max-width:27rem;padding:26px}strong{font-size:18px;letter-spacing:-.04em}
h1{font-size:clamp(25px,5vw,34px);letter-spacing:-.045em;line-height:1.16;margin:28px 0 12px}
p{margin:0;opacity:.78}</style></head><body><main><strong>Untl</strong>
<h1>This site is unavailable</h1><p>${message}</p></main></body></html>`,
  };
}

function page(id) {
  if (typeof id !== 'string' || !APP_ID.test(id)) throw new TypeError('invalid app id');
  const nonce = randomBytes(16).toString('base64');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Untl</title>
<style nonce="${nonce}">
html,body{margin:0;padding:0;height:100%;background:#fff}
body{overflow:hidden}
untl-app{display:block;width:100%;--untl-height:100dvh;height:100dvh;border:0}
</style>
</head>
<body>
<untl-app app-id="${id}"></untl-app>
<script nonce="${nonce}" src="${RUNNER}/untl.js"></script>
</body>
</html>
`;
  return {
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(Buffer.byteLength(html)),
      'content-security-policy': [
        "default-src 'none'",
        "script-src 'nonce-" + nonce + "' " + RUNNER,
        `frame-src ${RUNNER}`,
        `style-src 'nonce-${nonce}'`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        "connect-src 'none'",
        "img-src 'none'",
        "font-src 'none'",
        "object-src 'none'",
      ].join('; '),
      'cache-control': 'no-store, no-cache, must-revalidate, private',
      pragma: 'no-cache',
      expires: '0',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    },
    body: html,
  };
}

module.exports = { hostname, fresh, lookup, matches, parse, page, unavailable, DnsUnavailable };
