'use strict';
// The one call this runtime makes to the studio function: read a prospect's
// source (operator/guestpull.js). A signed Lambda Invoke over HTTPS, the same
// shape the operator uses to call this runtime, so no extra SDK package ships.
// The credentials are the function's own, from the Lambda environment.
const { createHash, createHmac } = require('node:crypto');
const https = require('node:https');

const TASK = 'untl.guestpull.v1';

function signedInvoke(functionName, payload, env = process.env) {
  const region = env.AWS_REGION || 'us-east-1';
  const host = 'lambda.' + region + '.amazonaws.com';
  const path = '/2015-03-31/functions/' + encodeURIComponent(functionName) + '/invocations';
  const body = Buffer.from(JSON.stringify(payload));
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const headers = { 'content-type': 'application/json', host, 'x-amz-date': amzDate };
  if (env.AWS_SESSION_TOKEN) headers['x-amz-security-token'] = env.AWS_SESSION_TOKEN;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map(name => name + ':' + String(headers[name]).trim() + '\n').join('');
  const signedHeaders = names.join(';');
  const payloadHash = createHash('sha256').update(body).digest('hex');
  const canonical = 'POST\n' + path + '\n\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + payloadHash;
  const scope = date + '/' + region + '/lambda/aws4_request';
  const toSign = 'AWS4-HMAC-SHA256\n' + amzDate + '\n' + scope + '\n' + createHash('sha256').update(canonical).digest('hex');
  const mac = (k, data) => createHmac('sha256', k).update(data).digest();
  const signing = mac(mac(mac(mac('AWS4' + env.AWS_SECRET_ACCESS_KEY, date), region), 'lambda'), 'aws4_request');
  headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + env.AWS_ACCESS_KEY_ID + '/' + scope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + createHmac('sha256', signing).update(toSign).digest('hex');
  return new Promise((resolve, reject) => {
    const request = https.request({ host, path, method: 'POST', headers, timeout: 8000 }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) request.destroy(Error('too large'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (response.statusCode !== 200 || response.headers['x-amz-function-error']) return reject(Error('invoke failed'));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Error('invoke failed')); }
      });
    });
    request.on('timeout', () => request.destroy(Error('timeout')));
    request.on('error', reject);
    request.end(body);
  });
}

// The default reader for createHandler: the studio function named by
// UNTL_STUDIO_FUNCTION. Without it, connecting is not available here.
async function pull(request) {
  const name = process.env.UNTL_STUDIO_FUNCTION;
  if (!name || !process.env.AWS_ACCESS_KEY_ID) {
    return { ok: false, status: 503, error: 'Connecting your own data is not available on this server yet.' };
  }
  try {
    return await signedInvoke(name, { task: TASK, request });
  } catch {
    return { ok: false, status: 502, error: 'The source could not be read. Try again in a moment.' };
  }
}

module.exports = { pull, signedInvoke, TASK };
