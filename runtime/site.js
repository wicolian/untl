'use strict';

// End-user sign-in on a connected custom host. The owner connects a hostname
// to a running link app (see the `site` control op in index.js). People who
// open that host sign in with their email and a one-time code and get a
// host-only session cookie bound to that app, that host and that connection.

const { createHash, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

const CODE_MS = 10 * 60 * 1000;
const CODE_TRIES = 5;
const SESSION_MS = 7 * 24 * 3600 * 1000;
const COOKIE = '__Host-untl_site';
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;
const TOKEN = /^[0-9a-f]{64}$/;
const CODE = /^[0-9]{6}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function domainName(value) {
  if (typeof value !== 'string' || value.length > 253) return null;
  const labels = value.split('.');
  return labels.length >= 2 && labels.every(label => LABEL.test(label)) &&
    /^[a-z]{2,}$/.test(labels[labels.length - 1]) ? value : null;
}

// A plain lowercase address. No display names, quotes, comments or IP hosts.
function emailOf(raw) {
  if (typeof raw !== 'string' || raw.length > 254) return null;
  const email = raw.trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at < 1 || !LOCAL.test(email.slice(0, at))) return null;
  return domainName(email.slice(at + 1)) ? email : null;
}

// Who may sign in: anyone, the listed emails, or one email domain.
function planOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.mode === 'open' && Object.keys(raw).length === 1) return { mode: 'open' };
  if (raw.mode === 'domain' && Object.keys(raw).length === 2) {
    const domain = domainName(typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '');
    return domain ? { mode: 'domain', domain } : null;
  }
  if (raw.mode === 'emails' && Object.keys(raw).length === 2 && Array.isArray(raw.emails) &&
      raw.emails.length >= 1 && raw.emails.length <= 200) {
    const emails = raw.emails.map(emailOf);
    if (emails.some(email => !email)) return null;
    return { mode: 'emails', emails: [...new Set(emails)] };
  }
  return null;
}

function allows(plan, email) {
  if (!plan || typeof email !== 'string') return false;
  if (plan.mode === 'open') return true;
  if (plan.mode === 'domain') return email.endsWith('@' + plan.domain);
  if (plan.mode === 'emails') return plan.emails.includes(email);
  return false;
}

const header = (event, name) => {
  const value = event.headers?.[name];
  return typeof value === 'string' ? value : undefined;
};

// Sign-in writes come only from a page on this exact host, as JSON. A form
// post or a request from another site has no matching Origin and is refused.
function sameOrigin(event, host) {
  const site = header(event, 'sec-fetch-site');
  return header(event, 'origin') === 'https://' + host &&
    (site === undefined || site === 'same-origin') &&
    /^application\/json(;|$)/i.test(header(event, 'content-type') || '');
}

function readCookie(event) {
  const parts = Array.isArray(event.cookies) ? event.cookies
    : String(header(event, 'cookie') || '').split(';');
  let found = null;
  for (const part of parts) {
    const text = String(part).trim();
    if (!text.startsWith(COOKIE + '=')) continue;
    // Two cookies with this name means one was planted: read none.
    if (found !== null) return null;
    found = text.slice(COOKIE.length + 1);
  }
  return found !== null && TOKEN.test(found) ? found : null;
}

const cookie = (value, age) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;

function codeHash(app, email, salt, code) {
  return sha256(`untl-site-code:${app}:${email}:${salt}:${code}`);
}
function sameHash(a, b) {
  const left = Buffer.from(String(a), 'hex'), right = Buffer.from(String(b), 'hex');
  return left.length === 32 && right.length === 32 && timingSafeEqual(left, right);
}

// `entry` is the live host entry { host, app, nonce, plan }.
function createSite({ store, clock, mail }) {
  const sourceOf = event => event.requestContext?.http?.sourceIp || 'unknown';
  const limited = async (bucket, limit, windowMs) => !(await store.siteRate(bucket, limit, windowMs, clock()));

  // The answer is the same whether or not the email may sign in, so the page
  // never tells a stranger who is on the list.
  async function start(event, entry, body) {
    const email = emailOf(body?.email);
    if (!email) return { status: 400, body: { error: 'Enter a valid email address.' } };
    if (await limited(`start-ip:${entry.host}:${sourceOf(event)}`, 30, 3600_000) ||
        await limited(`start-mail:${entry.app}:${email}`, 5, CODE_MS)) {
      return { status: 429, body: { error: 'Too many requests. Wait a few minutes, then try again.' } };
    }
    if (allows(entry.plan, email)) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const salt = randomBytes(16).toString('hex');
      await store.siteCodeSet(entry.app, email, salt, codeHash(entry.app, email, salt, code), clock() + CODE_MS);
      try {
        await mail({ host: entry.host, email, code });
      } catch {
        return { status: 503, body: { error: 'The email could not be sent. Try again in a moment.' } };
      }
    }
    return { status: 200, body: { sent: true } };
  }

  // Expired, used up, wrong and never requested all read the same.
  async function check(event, entry, body) {
    const email = emailOf(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!email || !CODE.test(code)) {
      return { status: 400, body: { error: 'Enter your email and the six-digit code.' } };
    }
    if (await limited(`check-ip:${entry.host}:${sourceOf(event)}`, 60, 3600_000)) {
      return { status: 429, body: { error: 'Too many requests. Wait a few minutes, then try again.' } };
    }
    const refused = { status: 400, body: { error: 'That code is not valid. Check it or ask for a new code.' } };
    const now = clock();
    const stored = await store.siteCodeTry(entry.app, email, CODE_TRIES, now);
    // The store spends the try atomically; check its answer here as well.
    if (!stored || !(stored.tries <= CODE_TRIES) || !(stored.expires > now) ||
        !sameHash(codeHash(entry.app, email, stored.salt, code), stored.hash)) return refused;
    if (!allows(entry.plan, email) || !(await store.siteCodeUse(entry.app, email, stored.hash))) return refused;
    const user = await store.siteUserEnsure(entry.app, email, now);
    const token = randomBytes(32).toString('hex');
    await store.siteSessionSet(sha256(token), {
      app: entry.app, host: entry.host, nonce: entry.nonce, user, email, expires: now + SESSION_MS,
    });
    return { status: 200, body: { user: { id: user, email } }, cookie: cookie(token, SESSION_MS / 1000) };
  }

  async function signOut(event) {
    const token = readCookie(event);
    if (token) await store.siteSessionDrop(sha256(token));
    return { status: 200, body: {}, cookie: cookie('', 0) };
  }

  // A session counts only on the app, host and connection it was made on,
  // and only while the owner still lets that email in.
  async function viewer(event, entry) {
    const token = readCookie(event);
    if (!token) return null;
    const session = await store.siteSessionGet(sha256(token));
    if (!session || session.app !== entry.app || session.host !== entry.host ||
        session.nonce !== entry.nonce || !(session.expires > clock()) || !allows(entry.plan, session.email)) {
      return null;
    }
    return { id: session.user, email: session.email };
  }

  return { start, check, signOut, viewer };
}

module.exports = {
  createSite, planOf, emailOf, allows, sameOrigin, readCookie, COOKIE, CODE_MS, CODE_TRIES, SESSION_MS,
};
