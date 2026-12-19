'use strict';

// Embed with your users: verifies the short-lived token a vendor's backend
// mints for its signed-in user (docs/embed-auth.md). HS256 uses the app's
// embed secret; RS256 uses the vendor's JWKS. The claims and signature rules
// match src/embed_token.rs so the hosted runtime and the own server agree.
const { createHmac, createPublicKey, createVerify, timingSafeEqual } = require('node:crypto');

const MAX_LIFETIME = 3600;
const SKEW = 60;
const MAX_TOKEN_BYTES = 16_384;
const INVALID = 'This sign-in token is not valid.';

function b64urlDecode(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_TOKEN_BYTES || text.includes('=')) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.length ? bytes : null;
}

function verifyHs256(secret, input, signature) {
  if (typeof secret !== 'string' || !secret || signature.length !== 32) return false;
  const expected = createHmac('sha256', secret).update(input).digest();
  return timingSafeEqual(expected, signature);
}

function rsaKey(jwk) {
  if (!jwk || jwk.kty !== 'RSA') return null;
  if (jwk.use !== undefined && jwk.use !== 'sig') return null;
  if (jwk.alg !== undefined && jwk.alg !== 'RS256') return null;
  if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return null;
  try {
    return createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
  } catch {
    return null;
  }
}

function verifyRs256(jwks, kid, input, signature) {
  if (!jwks || !Array.isArray(jwks.keys)) return false;
  const candidates = jwks.keys.filter(key =>
    (kid === undefined || kid === key.kid) && rsaKey(key));
  if (kid === undefined && candidates.length !== 1) return false;
  for (const key of candidates) {
    const publicKey = rsaKey(key);
    if (!publicKey) continue;
    try {
      if (createVerify('RSA-SHA256').update(input).verify(publicKey, signature)) return true;
    } catch {
      // Try the next key.
    }
  }
  return false;
}

function shortText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function validEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || /[\s\u0000-\u001f\u007f]/.test(email)) return null;
  const at = email.indexOf('@');
  if (at <= 0 || email.indexOf('@', at + 1) !== -1) return null;
  const domain = email.slice(at + 1);
  if (!domain.includes('.')) return null;
  return email;
}

function checkClaims(claims, app, nowSecs) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
  const aud = claims.aud;
  const audOk = typeof aud === 'string' ? aud === app
    : Array.isArray(aud) ? aud.some(v => v === app) : false;
  if (!audOk) return null;
  if (!Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)) return null;
  const { iat, exp } = claims;
  if (exp <= nowSecs) return null;
  if (exp <= iat || exp - iat > MAX_LIFETIME) return null;
  if (iat > nowSecs + SKEW) return null;
  if (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSecs + SKEW)) return null;
  const sub = shortText(claims.sub, 255);
  const email = validEmail(claims.email);
  const jti = shortText(claims.jti, 200);
  if (!sub || !email || !jti) return null;
  let company = null;
  for (const key of ['company', 'tenant']) {
    const value = shortText(claims[key], 200);
    if (value) { company = value; break; }
  }
  return { sub, email, company, jti, exp };
}

// mode: 'hs256' or 'rs256'. jwks: the vendor's JWKS for rs256.
// Returns the verified person or null; throws only for a misconfigured caller.
function verifyToken(mode, secret, jwks, token, app, nowSecs) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_BYTES) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headPart, bodyPart, sigPart] = parts;
  const headerBytes = b64urlDecode(headPart);
  const signature = b64urlDecode(sigPart);
  if (!headerBytes || !signature) return null;
  let header;
  try { header = JSON.parse(headerBytes.toString('utf8')); } catch { return null; }
  if (!header || typeof header !== 'object' || Array.isArray(header)) return null;
  if (header.crit !== undefined) return null;
  const expected = mode === 'hs256' ? 'HS256' : mode === 'rs256' ? 'RS256' : null;
  if (!expected || header.alg !== expected) return null;
  const input = headPart + '.' + bodyPart;
  const signed = mode === 'hs256'
    ? verifyHs256(secret, input, signature)
    : verifyRs256(jwks, typeof header.kid === 'string' ? header.kid : undefined, input, signature);
  if (!signed) return null;
  const payloadBytes = b64urlDecode(bodyPart);
  if (!payloadBytes) return null;
  let claims;
  try { claims = JSON.parse(payloadBytes.toString('utf8')); } catch { return null; }
  return checkClaims(claims, app, nowSecs);
}

function parseConfig(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const epoch = Number.isSafeInteger(value.epoch) ? value.epoch : 0;
  if (value.mode === 'hs256' && typeof value.secret === 'string' && value.secret) {
    return { mode: 'hs256', secret: value.secret, epoch };
  }
  if (value.mode === 'rs256' && typeof value.jwksUrl === 'string' && value.jwksUrl) {
    return { mode: 'rs256', jwksUrl: value.jwksUrl, epoch };
  }
  return null;
}

// An address the key fetch may never reach: loopback, private, link-local,
// carrier-grade NAT, unspecified, multicast and cloud metadata.
function blockedIp(ip) {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const low = ip.toLowerCase();
  return low === '::' || low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe8') ||
    low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb') || low.startsWith('ff');
}

// Resolve every address, refuse the fetch if any is blocked, and connect to
// exactly the address that was checked. https only, no redirects, 256 KB cap.
function fetchJwks(url) {
  const https = require('node:https');
  const dns = require('node:dns');
  let parsed;
  try { parsed = new URL(url); } catch { return Promise.reject(new Error('jwks')); }
  if (parsed.protocol !== 'https:') return Promise.reject(new Error('jwks'));
  const bare = parsed.hostname.replace(/^\[|\]$/g, '');
  // Node skips the lookup for an IP literal, so check it here.
  if (require('node:net').isIP(bare) && blockedIp(bare)) return Promise.reject(new Error('jwks blocked'));
  return new Promise((resolve, reject) => {
    const lookup = (host, opts, cb) => {
      dns.lookup(host, { all: true }, (err, addrs) => {
        if (err || !addrs.length) return cb(err || new Error('jwks'));
        if (addrs.some((a) => blockedIp(a.address))) return cb(new Error('jwks blocked'));
        if (opts && opts.all) return cb(null, addrs);
        cb(null, addrs[0].address, addrs[0].family);
      });
    };
    const req = https.get(parsed, { lookup, timeout: 5000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('jwks')); }
      let size = 0; const chunks = [];
      res.on('data', (c) => { size += c.length; if (size > 262144) { req.destroy(); reject(new Error('jwks')); } else chunks.push(c); });
      res.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || !Array.isArray(body.keys)) return reject(new Error('jwks'));
          resolve(body);
        } catch { reject(new Error('jwks')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('jwks')));
    req.on('error', () => reject(new Error('jwks')));
  });
}

module.exports = { verifyToken, checkClaims, parseConfig, fetchJwks, blockedIp, INVALID };
