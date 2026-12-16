'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { dynamo } = require('./dynamo');
const { reduce, preflight } = require('./sandbox');

const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const epoch = value => Number.isSafeInteger(value) && value >= 0;
const grantKey = token => 'grant:' + createHash('sha256').update(token).digest('hex');
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "frame-src about:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
};

class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function check(valid, status = 400, message = 'Invalid request.') {
  if (!valid) throw new Failure(status, message);
}
function active(app, grant, now) {
  check(app && app.grant === grant && app.closedAt === null && app.deadline > now,
    410, 'This app has closed.');
}
function json(statusCode, value) {
  return { statusCode, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(value) };
}

// Reject numeric overflow and bound nesting before serialization in the host.
function validate(value, depth = 0) {
  check(depth <= 100 && (typeof value !== 'number' || Number.isFinite(value)));
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) validate(child, depth + 1);
  }
}
function encodeState(state, snapshot) {
  check(object(state), 400, 'State must be an object.');
  validate(state);
  const text = JSON.stringify(state);
  check(Buffer.byteLength(text) <= 64_000, 413, 'State exceeds 64 KB.');
  // Reserve space for both keys, attribute names, version, timestamps and TTL.
  check(Buffer.byteLength(text) + Buffer.byteLength(snapshot) + 512 <= 350_000,
    413, 'App exceeds 350 KB.');
  return text;
}
function deployment(app, now) {
  check(object(app) && hex(app.id) && hex(app.token) && app.id !== app.token &&
    typeof app.title === 'string' && typeof app.html === 'string' &&
    object(app.data) && Object.values(app.data).every(Array.isArray) && Array.isArray(app.links) &&
    epoch(app.createdAt) && epoch(app.deadline) && app.deadline > Math.max(now, app.createdAt) &&
    app.version === 0 && typeof app.server === 'string');
  const { id, title, html, createdAt, deadline, data, links, server } = app;
  validate({ data, links });
  const snapshot = JSON.stringify({ title, html, createdAt, data, links, server });
  return { id, deadline, grant: grantKey(app.token), snapshot,
    state: encodeState(app.state, snapshot), closedAt: null, version: 0 };
}

function requestBody(event, field) {
  check(typeof event.body === 'string');
  check(event.body.length <= 180_000, 413, 'Request too large.');
  const bytes = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
  check(bytes.length <= 132_000, 413, 'Request too large.');
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Failure(400, 'Invalid JSON.');
  }
  check(object(body) && Object.keys(body).length === 2 && object(body[field]) && epoch(body.version));
  validate(body);
  return body;
}

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp',
};
const asset = /^\/(?:mark\.svg|assets\/[\w-]+\.(?:js|css|svg|png|webp)|fonts\/(?:[\w-]+\.woff2?|OFL\.txt))$/;
async function serve(root, file) {
  let bytes;
  try {
    bytes = await readFile(path.join(root, file));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Failure(404, 'File not found.');
    throw error;
  }
  const html = file === '/index.html';
  return {
    statusCode: 200,
    headers: { ...headers, 'content-type': types[path.extname(file)] },
    isBase64Encoded: !html, body: bytes.toString(html ? 'utf8' : 'base64'),
  };
}

function createHandler(store, clock = Date.now, root = path.join(__dirname, 'static')) {
  async function control(event) {
    check(object(event));
    if (event.op === 'deploy') {
      const app = deployment(event.app, clock());
      if (event.app.server) {
        try {
          await preflight(event.app.server);
        } catch {
          throw new Failure(422, 'The server action must define a valid handle function.');
        }
        check(app.deadline > clock(), 410, 'This app has closed.');
      }
      check(await store.create(app), 409, 'App or grant already exists.');
      return { id: app.id, version: 0 };
    }
    check((event.op === 'read' || event.op === 'close') && hex(event.id));
    let app = await store.read(event.id);
    check(app, 404, 'App not found.');
    if (event.op === 'close' && app.closedAt === null) {
      app = await store.close(app.id, Math.min(clock(), app.deadline));
    }
    const { state, version, closedAt, deadline } = app;
    return { state: JSON.parse(state), version, closedAt, deadline };
  }

  async function guest(event) {
    const method = event.requestContext?.http?.method;
    const route = event.rawPath;
    check(event.version === '2.0' && typeof method === 'string' && typeof route === 'string');
    if (asset.test(route)) {
      check(method === 'GET', 405, 'Method not allowed.');
      return serve(root, route);
    }
    // Only the owner frame's versioned writes use the guest API on the Studio hosts.
    if (['app.untl.fyi', 'demo.untl.fyi'].includes(event.requestContext.domainName) &&
        !(method === 'POST' && route.startsWith('/api/share/'))) {
      check(method === 'GET' && (route === '/' || route === '/index.html' || /^\/g\/[0-9a-f]{64}$/.test(route)), 404, 'Route not found.');
      return serve(root, '/index.html');
    }
    if (route === '/' && method === 'GET' && event.requestContext.domainName === 'run.untl.fyi') {
      return { statusCode: 302, headers: { ...headers, location: 'https://untl.fyi/' }, body: '' };
    }
    const match = /^\/(a|api\/share)\/([^/]+)(?:\/(status|action))?$/.exec(route);
    check(match && !(match[1] === 'a' && match[3]), 404, 'Route not found.');
    const [, prefix, token, subpath] = match;
    const page = prefix === 'a';
    const action = subpath === 'action';
    check((method === 'GET' && !action) || (method === 'POST' && !page && subpath !== 'status'),
      405, 'Method not allowed.');
    check(hex(token), 410, 'This app has closed.');
    const grant = grantKey(token);
    const id = await store.resolve(grant);
    const app = id && await store.read(id);
    active(app, grant, clock());
    if (page) {
      const response = await serve(root, '/index.html');
      active(app, grant, clock());
      return response;
    }
    if (subpath === 'status') return json(200, { closed: false, version: app.version });

    const { title, html, createdAt, data, links, server } = JSON.parse(app.snapshot);
    const current = JSON.parse(app.state);
    if (method === 'GET') {
      return json(200, { id, title, html, createdAt, data, links, state: current, deadline: app.deadline,
        version: app.version, closedAt: null, serverEnabled: !!server });
    }

    check(action || !server, 403, 'Use an action to update this app.');
    const body = requestBody(event, action ? 'input' : 'state');
    check(body.version === app.version, 409, 'Another viewer saved changes. Reload before editing.');
    let state = body.state, output;
    if (action) {
      // One-time proofs are hashed at the runtime boundary. The reducer never receives the raw code.
      if (Object.hasOwn(body.input, '_untlProof')) {
        const code=body.input._untlProof;
        check(typeof code==='string' && /^[a-f0-9]{32}$/.test(code),400,'Use a 32-character cancellation code.');
        body.input._untlProof=createHash('sha256').update(id+':'+code).digest('hex');
      }
      check(await store.allowAction(grant, clock()), 429, 'Too many actions. Try again shortly.');
      try {
        ({ state, output } = await reduce(server, body.input, current, data, links));
        validate(output);
      } catch {
        throw new Failure(422, 'The app could not complete this action.');
      }
    }
    const text = encodeState(state, app.snapshot);
    const now = clock();
    active(app, grant, now);
    if (!await store.save(app, text, now)) {
      active(await store.read(id), grant, clock());
      throw new Failure(409, 'Another viewer saved changes. Reload before editing.');
    }
    active(app, grant, clock());
    const version = app.version + 1;
    return json(200, action ? { state, version, output } : { version });
  }

  return async event => {
    // Never route an HTTP envelope (including a malformed one) to IAM control.
    const http = object(event) && Object.hasOwn(event, 'requestContext');
    try {
      if (http) return await guest(event);
      return { ok: true, result: await control(event) };
    } catch (error) {
      const { status, message } = error instanceof Failure ? error : new Failure(500, 'Service unavailable.');
      if (http && status === 410 && event.rawPath?.startsWith('/a/') &&
          event.headers?.accept?.includes('text/html')) {
        return { statusCode: 410, headers: { ...headers, 'content-type': types['.html'] },
          body: `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Link closed · Untl</title>
<style>
:root{color-scheme:light dark;font:16px/1.55 system-ui}
body{margin:0;display:grid;min-height:100svh;place-items:center}
main{max-width:24rem;padding:2rem}
h1{font-size:2rem;letter-spacing:-.045em;line-height:1.1;margin:2rem 0 1rem}
p{opacity:.76}
</style>
<main><strong>Untl</strong><h1>This link has closed.</h1>
<p>You can close this tab. If you still need access, ask the organizer for a new link.</p></main></html>` };
      }
      return http ? json(status, { error: message }) : { ok: false, status, error: message };
    }
  };
}

exports.createHandler = createHandler;
exports.handler = createHandler(dynamo(process.env.UNTL_TABLE));
