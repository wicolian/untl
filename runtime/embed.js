'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const DOMAIN = 'untl:embed:v1';
const TEN_MINUTES = 600_000;
const MAX_SLOTS = 20;
const hostPattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

function canonicalOrigin(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /\s/.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '' && url.pathname !== '/') return null;
  const { protocol, hostname, port, origin } = url;
  if (value !== origin || !hostPattern.test(hostname) || hostname.length > 253 ||
      hostname.split('.').some(label => label.length > 63)) return null;
  if (protocol === 'https:' && hostname.includes('.') && !/^[0-9.]+$/.test(hostname)) return origin;
  return null;
}

function b64url(buffer) {
  return buffer.toString('base64url');
}

function mac(grant, appId, member, slotId, slotEpoch, nonce, expiry) {
  return createHmac('sha256', grant).update(
    `${DOMAIN}|${appId}|${member}|${slotId}|${slotEpoch}|${nonce}|${expiry}`).digest('base64url');
}

function issue(app, slot, now) {
  if (!app || typeof app.grant !== 'string' || !app.grant.startsWith('private:') ||
      typeof app.id !== 'string' || !slot || typeof slot.id !== 'string' ||
      typeof slot.member !== 'string' || !Number.isSafeInteger(slot.epoch) ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(app.deadline) ||
      !Number.isSafeInteger(slot.deadline)) return null;
  const expiry = Math.min(app.deadline, slot.deadline, now + TEN_MINUTES);
  const nonce = b64url(randomBytes(16));
  const digest = mac(app.grant, app.id, slot.member, slot.id, slot.epoch, nonce, expiry);
  return `v1.${expiry}.${nonce}.${digest}`;
}

function verify(app, ticket, now) {
  if (!app || typeof app.grant !== 'string' || !app.grant.startsWith('private:') ||
      typeof app.id !== 'string' || typeof ticket !== 'string' ||
      !Number.isSafeInteger(now) || app.closedAt !== null) return null;
  if (ticket.length > 110 || app.deadline <= now) return null;
  const parts = ticket.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  if (!/^[0-9]{1,16}$/.test(parts[1])) return null;
  const expiry = Number(parts[1]);
  if (!Number.isSafeInteger(expiry) || expiry <= now || !/^[A-Za-z0-9_-]{16,64}$/.test(parts[2]) ||
      !/^[A-Za-z0-9_-]{43}$/.test(parts[3])) return null;
  const nonce = parts[2], expected = Buffer.from(parts[3], 'utf8');
  let archive;
  try {
    archive = JSON.parse(app.state);
  } catch {
    return null;
  }
  if (!archive || !Array.isArray(archive.assignments)) return null;
  let checked = 0;
  for (const slot of archive.assignments) {
    if (!slot || slot.revoked || !Number.isSafeInteger(slot.deadline) || slot.deadline <= now ||
        !Number.isSafeInteger(slot.epoch) || typeof slot.member !== 'string' || typeof slot.id !== 'string') continue;
    if (++checked > MAX_SLOTS) return null;
    const digest = Buffer.from(mac(app.grant, app.id, slot.member, slot.id, slot.epoch, nonce, expiry), 'utf8');
    if (digest.length === expected.length && timingSafeEqual(digest, expected)) return slot.member;
  }
  return null;
}

module.exports = { canonicalOrigin, issue, verify };
