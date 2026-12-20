'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { dynamo } = require('./dynamo');
const { rehearse } = require('./rehearse');
const lease = require('./embed');
const embedToken = require('./embed_token');
const stock = require('./stock');
const domain = require('./domain');
const { reduce, preflight } = require('./sandbox');
const live = require('./live');
const { guestHtml } = require('./appfile');
const tablesLib = require('./tables');
const siteLib = require('./site');
const brandLib = require('./brand');
const guestdata = require('./guestdata');
const studio = require('./studio');

const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const identity = value => hex(value) && value === value.toLowerCase();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const epoch = value => Number.isSafeInteger(value) && value >= 0;
// A connected site host: a dedicated public subdomain, never an Untl name.
const siteHost = host => typeof host === 'string' && domain.hostname('https://' + host) === host &&
  host !== 'untl.fyi' && !host.endsWith('.untl.fyi');
// The signed-in person on a connected host is set here, never by the caller:
// a `_untlUser` key in any guest input is removed.
function withUser(input, user) {
  if (!Object.hasOwn(input, '_untlUser') && !user) return input;
  const { _untlUser, ...rest } = input;
  return user ? { ...rest, _untlUser: { id: user.id, email: user.email } } : rest;
}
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
// An app that chose sign-in (an import whose review picked it) never answers an
// anonymous share-link call: only its own-domain sign-in opens it. Same answer
// as a closed link, so the link tells a guest nothing more.
function linkOpen(app) {
  check(!app.requireSignIn, 410, 'This app has closed.');
}
function json(statusCode, value, cookie) {
  return { statusCode, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
    ...(cookie ? { cookies: [cookie] } : {}), body: JSON.stringify(value) };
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
function assignedDeployment(app, now) {
  check(Array.isArray(app.assignments) && app.assignments.length > 0 &&
    !Object.keys(app.data).length && !app.links.length && object(app.state) && !Object.keys(app.state).length);
  const members = new Set(), projections = {}, assignments = [];
  for (const slot of app.assignments) {
    check(object(slot));
    const { id, member, label, deadline, data, links } = slot;
    check(identity(id) && identity(member) && !members.has(member) && !Object.hasOwn(projections, id) &&
      typeof label === 'string' && label.trim() && epoch(deadline) &&
      deadline > Math.max(now, app.createdAt) && deadline <= app.deadline &&
      object(data) && Object.values(data).every(Array.isArray) && Array.isArray(links));
    members.add(member);
    projections[id] = { data, links };
    assignments.push({ id, member, label, deadline, state: {}, revoked: false, version: 0,
      ...(app.embedOrigin ? {epoch:0} : {}) });
  }
  validate(projections);
  return { projections, state: { assignments, history: [] } };
}

function deployment(app, now) {
  check(object(app) && hex(app.id) && hex(app.token) && app.id !== app.token &&
    typeof app.title === 'string' && typeof app.html === 'string' &&
    object(app.data) && Object.values(app.data).every(Array.isArray) && Array.isArray(app.links) &&
    epoch(app.createdAt) && epoch(app.deadline) && app.deadline > Math.max(now, app.createdAt) &&
    app.version === 0 && typeof app.server === 'string');
  const { id, title, html, createdAt, deadline, data, links, server } = app;
  validate({ data, links });
  let tableDecl, functionDecl;
  if (app.tables !== undefined && app.tables !== null) {
    tablesLib.parseSchema(app.tables);
    tableDecl = app.tables;
  }
  if (app.functions !== undefined && app.functions !== null) {
    tablesLib.parseFunctions(app.functions);
    functionDecl = app.functions;
  }
  // Shared map objects: the operator sends which tables use which object of the
  // workspace store, and how far each may go. Stored as checked text; anything
  // that later stops fitting the tables refuses those tables (fail closed).
  let bindings;
  if (app.bindings !== undefined && app.bindings !== null) {
    bindings = tablesLib.parseBindings(app.bindings, tablesLib.parseSchema(app.tables));
  }
  if (app.html.startsWith(stock.prefix)) app = structuredClone(app);
  const counting = stock.prepare(app, check);
  const assigned = Object.hasOwn(app, 'assignments') ? assignedDeployment(app, now) : null;
  if (counting) stock.reconcile(id, assigned.state, assigned.projections, now);
  if (Object.hasOwn(app, 'embedOrigin')) check(assigned && lease.canonicalOrigin(app.embedOrigin));
  if (app.customDomain) {
    check(app.customDomain === true && assigned && domain.hostname(app.embedOrigin));
    assigned.state.domain = domain.fresh();
  }
  // The workspace brand comes with the deploy and is checked again here.
  let brand;
  if (app.brand !== undefined && app.brand !== null) {
    brand = brandLib.parse(app.brand);
    check(brand, 400, 'Invalid brand.');
  }
  // The workspace plan decides the "Made with Untl" footer on end-user pages.
  if (app.madeWith !== undefined) check(typeof app.madeWith === 'boolean', 400, 'Invalid madeWith.');
  const madeWith = app.madeWith;
  const shareModeValue = app.shareWith === 'workspace' || app.shareWith === 'owner' ? app.shareWith : null;
  check(app.demoStory === undefined || app.demoStory === true, 400, 'Invalid demo setting.');
  const snapshot = JSON.stringify({ title, html: guestHtml(html), createdAt, data, links, server, counting:counting||undefined, ...(brand ? { brand } : {}), customDomain: app.customDomain, embedOrigin: app.embedOrigin, projections: assigned?.projections, ...(tableDecl ? { tables: tableDecl } : {}), ...(functionDecl ? { functions: functionDecl } : {}), ...(shareModeValue ? { shareWith: shareModeValue } : {}), ...(app.demoStory === true ? { demoStory: true } : {}) });
  if (counting) {
    // Refuse jobs whose completed ledger could not fit, before opening access.
    const full = structuredClone(assigned.state);
    for (const slot of full.assignments) {
      slot.state.counts = assigned.projections[slot.id].data.Inventory.map(({id}) =>
        ({id, count:99999999, recount:99999999, mismatch:true}));
    }
    stock.reconcile(id, full, assigned.projections, app.deadline);
    encodeState(full, snapshot);
  }
  let steps = [], aiLimit = live.LIMITS.aiDefault, workspace, demo;
  if (app.steps !== undefined) {
    steps = live.validateSteps(app.steps);
  }
  let assistant = null, embed = null;
  if (app.assistant !== undefined) assistant = live.validateAssistant(app.assistant);
  if (app.embed !== undefined) embed = live.validateEmbed(app.embed, true);
  check(app.voice === undefined || typeof app.voice === 'boolean', 400, 'Invalid voice setting.');
  if ((assistant || embed) && assigned) {
    throw new Failure(400, 'The assistant and embed sites are only available for link apps.');
  }
  // Steps and the assistant share one allowance, so either one needs the limits.
  const usesAi = steps.length > 0 || !!assistant;
  if (usesAi) {
    const raw = app.aiLimit === undefined ? live.LIMITS.aiDefault : app.aiLimit;
    check(live.LIMITS.aiLimits.includes(raw), 400, 'Choose an AI step limit of 50, 200 or 1000.');
    aiLimit = app.demo === true ? Math.min(raw, 60) : raw;
  }
  if (app.workspace !== undefined) check(hex(app.workspace), 400);
  if (app.workspace !== undefined) {
    workspace = app.workspace;
    demo = app.demo === true;
  }
  if (bindings && Object.keys(bindings.tables).length) check(!!workspace, 400, tablesLib.NO_WORKSPACE);
  // Sign-in and the row rule come with the deploy, so a link guest is refused
  // and rows are scoped from the first call.
  check(app.requireSignIn === undefined || app.requireSignIn === true, 400, 'Invalid sign-in setting.');
  // Workspace sharing: the app opens only for a signed-in member (or owner)
  // session minted by the operator. It is a plain link app, never an assigned,
  // embedded, AI or sign-in-gated one.
  const shareWith = shareModeValue;
  check(app.shareWith === undefined || shareWith, 400, 'Invalid sharing setting.');
  check(!shareWith || (!assigned && !assistant && !embed && steps.length === 0 &&
    !app.customDomain && !app.embedOrigin && !app.requireSignIn), 400,
    'Workspace sharing works for link apps only.');
  let rowRule;
  if (app.rowRule !== undefined && app.rowRule !== null) {
    check(object(app.rowRule), 400, 'Invalid rule.');
    const parsed = tablesLib.parseRule(app.rowRule);
    check(parsed && parsed.kind !== 'broken', 400, 'Invalid rule.');
    rowRule = JSON.stringify(app.rowRule);
    check(rowRule.length <= 60000, 413, 'The rule is too large.');
  }
  // The contact objects the workspace's company rules read: no outside caller
  // may write them through this app.
  let lockedContacts;
  if (app.lockedContacts !== undefined && app.lockedContacts !== null) {
    check(lockedList(app.lockedContacts), 400, 'Invalid contact lock.');
    if (app.lockedContacts.length) lockedContacts = JSON.stringify(app.lockedContacts);
  }
  // Private grants can never match the public grant: digest, even with the original token.
  const grant = (assigned ? 'private:' : '') + grantKey(app.token);
  return { id, deadline, grant, snapshot,
    state: encodeState(assigned ? assigned.state : app.state, snapshot), closedAt: null, version: 0,
    ...(usesAi ? { steps, aiLimit } : {}),
    ...(workspace !== undefined ? { workspace, demo } : {}),
    ...(assistant ? { assistant } : {}), ...(embed ? { embed } : {}),
    ...(app.voice === true ? { voice: true } : {}),
    ...(typeof madeWith === 'boolean' ? { madeWith } : {}),
    ...(app.requireSignIn === true ? { requireSignIn: true } : {}),
    ...(rowRule ? { rowRule } : {}),
    ...(lockedContacts ? { lockedContacts } : {}),
    ...(bindings && Object.keys(bindings.tables).length ? { bindings: JSON.stringify(bindings) } : {}) };
}

// The footer flag lives on the app so a plan change can update it without a
// release. Apps deployed before the split keep it in their snapshot.
function footerOf(app, snapshot) {
  if (typeof app?.madeWith === 'boolean') return app.madeWith;
  return snapshot?.madeWith;
}

// A list of contact object names: at most 50 valid map object names.
function lockedList(value) {
  return Array.isArray(value) && value.length <= 50 &&
    value.every(v => tablesLib.parseLocked([v]).length === 1);
}

// The store an app's saved bindings name; '' when they cannot be read, which
// matches no store. An app never moves to another store: a new store means a
// request for another workspace.
function storedStore(app) {
  try {
    const first = Object.values(JSON.parse(app.bindings).tables || {})[0];
    return first && tablesLib.storeId(first.store) ? first.store : '';
  } catch {
    return '';
  }
}
// A field can become unique only while no two records of the object share a
// value in it; otherwise every later edit of those records would be refused.
async function noDuplicates(store, text) {
  if (!text) return;
  const bindings = JSON.parse(text);
  for (const binding of Object.values(bindings.tables)) {
    if (!binding.unique.length) continue;
    const rows = await store.sharedRows(binding.store, binding.object);
    for (const field of binding.unique) {
      const seen = new Set();
      for (const row of rows) {
        const value = row.data?.[field];
        if (value === null || value === undefined) continue;
        const key = JSON.stringify(value);
        if (seen.has(key)) {
          throw new Failure(400, `Some ${binding.object} records share the same ${field}. Make them different before marking ${field} unique.`);
        }
        seen.add(key);
      }
    }
  }
}
function pinnedBindings(app, value, schema) {
  const bindings = tablesLib.parseBindings(value, schema);
  const store = tablesLib.bindingStore(bindings);
  const before = typeof app.bindings === 'string' && app.bindings ? storedStore(app) : null;
  check(!store || before === null || store === before, 409, 'This app belongs to another workspace store.');
  return Object.keys(bindings.tables).length ? JSON.stringify(bindings) : null;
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
  return validateBody(body, field);
}
function liveBody(event) {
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
  check(object(body) && Object.keys(body).length === 1 && Object.hasOwn(body, 'fields') && object(body.fields),
    400, 'Invalid request.');
  return body;
}

// An action call: the input, plus a reason and a confirm mark when the action
// asks for them. The caller is never read from here.
function actionBody(event) {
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
  check(object(body) && Object.hasOwn(body, 'input') && object(body.input) &&
    Object.keys(body).every(k => ['input', 'reason', 'confirmed'].includes(k)) &&
    (body.reason === undefined || typeof body.reason === 'string') &&
    (body.confirmed === undefined || typeof body.confirmed === 'boolean'),
  400, 'Send an object with input, and reason or confirmed when the action asks for them.');
  tablesLib.validateInput(body.input);
  return body;
}


function validateBody(body, field) {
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
const asset = /^\/(?:mark\.svg|assets\/[\w.-]+\.(?:js|css|svg|png|webp)|fonts\/(?:[\w-]+\.woff2?|OFL\.txt))$/;
const VENDOR_FILE = /^[a-zA-Z0-9._@-]+@[0-9A-Za-z.+_-]+-[0-9a-f]{64}\.js$/;
async function serveVendor(route, method, root) {
  if (!route.startsWith('/vendor/')) return null;
  check(method === 'GET', 405, 'Method not allowed.');
  const file = route.slice('/vendor/'.length);
  check(VENDOR_FILE.test(file), 404, 'File not found.');
  const vendorDir = process.env.UNTL_VENDOR_DIR || path.join(root, 'vendor');
  let bytes;
  try {
    bytes = await readFile(path.join(vendorDir, file));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Failure(404, 'File not found.');
    throw error;
  }
  return {
    statusCode: 200,
    headers: { ...headers, 'cache-control': 'public, max-age=31536000, immutable',
      'content-type': types['.js'], 'access-control-allow-origin': '*' },
    isBase64Encoded: true,
    body: bytes.toString('base64'),
  };
}
const compressible = new Set(['.js', '.css', '.svg', '.html', '.txt']);
function acceptedEncoding(header) {
  let br = 0, gzip = 0;
  for (const part of String(header || '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';');
    let q = 1;
    for (const param of params) {
      const match = /^\s*q=([\d.]+)\s*$/.exec(param);
      if (match) q = Number(match[1]);
    }
    if (name.trim() === 'br') br = q;
    else if (name.trim() === 'gzip') gzip = q;
  }
  if (br > 0) return 'br';
  if (gzip > 0) return 'gzip';
  return '';
}
async function serve(root, file, accept = '') {
  const ext = path.extname(file);
  const canCompress = compressible.has(ext);
  let encoding = canCompress ? acceptedEncoding(accept) : '';
  let bytes;
  if (encoding) {
    try {
      bytes = await readFile(path.join(root, file + (encoding === 'br' ? '.br' : '.gz')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      encoding = '';
    }
  }
  if (!encoding) {
    try {
      bytes = await readFile(path.join(root, file));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Failure(404, 'File not found.');
      throw error;
    }
  }
  const html = file === '/index.html';
  const cache = file.startsWith('/assets/')
    ? 'public, max-age=31536000, immutable'
    : file.startsWith('/fonts/')
      ? 'public, max-age=86400'
      : 'no-store';
  const responseHeaders = {
    ...headers, 'cache-control': cache, 'content-type': types[ext],
    ...(canCompress ? { vary: 'accept-encoding' } : {}),
    ...(encoding ? { 'content-encoding': encoding } : {}),
  };
  const text = !encoding && html;
  return {
    statusCode: 200,
    headers: responseHeaders,
    isBase64Encoded: !text,
    body: bytes.toString(text ? 'utf8' : 'base64'),
  };
}

function ownerResult(app, withSaves = false) {
  const { state, version, closedAt, deadline } = app;
  return { state: JSON.parse(state), version, closedAt, deadline,
    ...(app.release ? { release: Number(app.release) } : {}),
    ...(withSaves && app.firstSave ? { firstSave: app.firstSave } : {}),
    ...(withSaves && app.lastSave ? { lastSave: app.lastSave } : {}) };
}

function privateState(app, now) {
  check(app && app.closedAt === null && app.deadline > now, 410, 'This app has closed.');
  check(app.grant.startsWith('private:'), 403, 'No assignment for this account.');
  return JSON.parse(app.state);
}

function assignment(app, member, now) {
  const archive = privateState(app, now);
  const slot = archive.assignments.find(s => s.member === member && !s.revoked);
  if (!slot) {
    const known = archive.assignments.some(s => s.member === member) || archive.history.some(s => s.member === member);
    throw known ? new Failure(410, 'This assignment has ended.') : new Failure(403, 'No assignment for this account.');
  }
  check(slot.deadline > now, 410, 'This assignment has ended.');
  return { slot, archive };
}

const conflict = 'Another viewer saved changes. Reload before editing.';

// Local development prints the code instead of sending it. Nothing else does.
function defaultMail(message) {
  if (process.env.UNTL_SITE_PRINT === '1' && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
    console.log(`Untl site ${message.host}: sign-in code for ${message.email} is ${message.code}`);
    return Promise.resolve();
  }
  return require('./ses').sendCode(message);
}
defaultMail.notice = message => require('./ses').sendNotice(message);
defaultMail.ready = () => (process.env.UNTL_SITE_PRINT === '1' && !process.env.AWS_LAMBDA_FUNCTION_NAME) ||
  require('./ses').ready();

function createHandler(store, clock = Date.now, root = path.join(__dirname, 'static'), lookup = domain.lookup,
  mail = defaultMail, pad = siteLib.START_PAD_MS, pull = studio.pull) {
  const people = siteLib.createSite({ store, clock, mail, pad });
// The share mode stored with the deploy: null for anyone with the link,
// "workspace" for members after sign-in, "owner" for workspace owners only.
function shareMode(app) {
  try {
    const value = JSON.parse(app.snapshot).shareWith;
    return value === 'workspace' || value === 'owner' ? value : null;
  } catch {
    return null;
  }
}
// The seeded story apps whose public link offers the sample people, in demo
// workspaces only. The demo flag comes with the workspace scope and the story
// marker with the deploy; both must hold.
const DEMO_STORY_TITLES = new Set(['Northwind: usage dashboard', 'Globex: approval flow']);
const DEMO_STORY_PEOPLE = ['ana@northwind.example', 'ben@globex.example'];
function demoStory(app) {
  if (!app || app.demo !== true) return false;
  try {
    const snap = JSON.parse(app.snapshot);
    return snap.demoStory === true && DEMO_STORY_TITLES.has(snap.title);
  } catch {
    return false;
  }
}

// The public link and the private operator mint against the same app budget.
async function mintDemoSession(app, email, now) {
  await store.liveRate('demo_identity', app.id, 10, now, 'Please wait a moment before trying again.');
  const token = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(token).digest('hex');
  const hour = 3600_000;
  const expires = Math.min(now + hour, app.deadline);
  await store.embedSessionPut(app.id, digest, { kind: 'demo', email, demo: true }, expires, now);
  await store.appendActivity({ at: now, app: app.id, action: 'demo_identity', kind: 'open',
    caller: 'Demo: ' + email, role: 'demo', text: 'Opened the app', changes: [], ok: true }, now, hour);
  return { token, email, demo: true, expires };
}

// A share-link call is a plain link viewer unless it carries a valid embed
// session (docs/embed-auth.md) or a workspace viewer session minted by the
// operator for an app shared with the workspace.
async function shareViewer(app, event, now) {
  const auth = event.headers?.authorization || event.headers?.Authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return 'link';
  const raw = auth.slice(7).trim();
  const digest = createHash('sha256').update(raw).digest('hex');
  const session = await store.embedSessionGet(app.id, digest, now);
  if (!session) {
    check(!shareMode(app), 401, 'Sign in to open this app.');
    check(false, 401, 'Your embed session has ended. Reload the app.');
  }
  if (session.kind === 'workspace') {
    check(shareMode(app) && typeof session.email === 'string' && typeof session.id === 'string' &&
      ['owner', 'builder', 'viewer'].includes(session.role), 401, 'Sign in to open this app.');
    return { email: session.email, name: typeof session.name === 'string' ? session.name : '',
      id: session.id, role: session.role, workspace: true };
  }
  if (session.kind === 'demo') {
    check(!shareMode(app) && demoStory(app) && DEMO_STORY_PEOPLE.includes(session.email), 401,
      'Your demo session has ended. Reload the app.');
    return { email: session.email, demo: true };
  }
  check(!shareMode(app), 401, 'Sign in to open this app.');
  const config = embedToken.parseConfig(app.embedAuth);
  check(session && config && config.epoch === session.epoch, 401,
    'Your embed session has ended. Reload the app.');
  return { email: session.email, company: session.company || undefined };
}

// Every share-link route of a workspace-shared app goes through this: a
// missing or wrong session is refused before any data or row is read.
async function shareAccess(app, event, now) {
  const viewer = await shareViewer(app, event, now);
  if (shareMode(app) && !(object(viewer) && viewer.workspace === true)) {
    throw new Failure(401, 'Sign in to open this app.');
  }
  return viewer;
}
  const verifying = new Map();
  async function siteProof(host) {
    // Cache only simultaneous requests. Never reuse a settled DNS answer.
    if (verifying.has(host)) return verifying.get(host);
    const pending = (async () => {
      const proof = await lookup(host);
      if (proof) return proof;
      // A temporary empty TXT response on an already verified host.
      await new Promise(resolve => setTimeout(resolve, 100));
      return lookup(host);
    })();
    verifying.set(host, pending);
    try { return await pending; }
    finally { verifying.delete(host); }
  }

  async function proofFor(host, resolve = lookup) {
    try {
      return await resolve(host);
    } catch (error) {
      if (!(error instanceof domain.DnsUnavailable)) throw error;
      throw new Failure(503, 'Could not verify this address. Reconnect and check the current result.');
    }
  }

  async function requireHost(app, snapshot) {
    if (!snapshot.customDomain) return;
    const host = domain.hostname(snapshot.embedOrigin);
    check(host && JSON.parse(app.state).domain?.active, 410, 'This address is disconnected.');
    check(domain.matches(app, await proofFor(host), clock()), 410, 'This address is disconnected.');
  }

  async function configure(app, event) {
    const archive = privateState(app, clock());
    const snapshot = JSON.parse(app.snapshot);
    const host = domain.hostname(snapshot.embedOrigin);
    check(host && snapshot.customDomain && archive.domain, 400);
    check(event.nonce === archive.domain.nonce, 409, conflict);
    if (event.method === 'verify') {
      const proof = await proofFor(host);
      check(proof && proof.id === app.id && proof.nonce === event.nonce, 422, 'DNS verification is pending.');
      if (archive.domain.active) return { active: true };
      archive.domain.active = true;
    } else {
      check(event.method === 'detach');
      archive.domain = domain.fresh();
      // Re-attaching must never restore a previous signed-in frame.
      for (const slot of archive.assignments) slot.epoch++;
    }
    const state = encodeState(archive, app.snapshot);
    check(await store.save(app, state, clock(), false, false), 409, conflict);
    return { active: archive.domain.active };
  }

  async function site(host, known) {
    let proof = known;
    if (proof === undefined) {
      try { proof = await lookup(host); }
      catch (error) {
        if (error instanceof domain.DnsUnavailable) return domain.unavailable(true);
        throw error;
      }
    }
    const app = proof && await store.read(proof.id);
    if (!domain.matches(app, proof, clock())) return domain.unavailable();
    const snapshot = JSON.parse(app.snapshot);
    if (!snapshot.customDomain || domain.hostname(snapshot.embedOrigin) !== host) return domain.unavailable();
    return domain.page(app.id);
  }

  const taken = 'This address is connected to another app. Its owner must disconnect it first.';
  function siteView(entry) {
    return { host: entry.host, active: entry.active, plan: entry.plan,
      txt: { name: '_untl.' + entry.host, value: 'untl-site-v1=' + entry.app + '.' + entry.nonce } };
  }
  const liveApp = app => !!app && app.closedAt === null && app.deadline > clock();
  const pendingUntil = () => Math.ceil(clock() / 1000) + 3 * 86400;

  // The owner side of a connected host, called by the operator only. Studio
  // has already checked that the caller owns this app.
  async function siteOp(event) {
    check(hex(event.id) && siteHost(event.host) &&
      ['attach', 'signin', 'verify', 'status', 'detach'].includes(event.method), 400, 'Invalid request.');
    const host = event.host;
    const entry = await store.siteHostGet(host);
    if (event.method === 'detach') {
      // Removing the entry stops the host at once: no page, no API, no session.
      // `released` tells the operator whether this app really held the host.
      const released = !!entry && entry.app === event.id;
      if (released) await store.siteHostDrop(host, event.id);
      return { removed: true, released };
    }
    const app = await store.read(event.id);
    check(liveApp(app), 410, 'This app has closed.');
    check(!app.grant.startsWith('private:'), 400, 'Apps for chosen people use their reviewed address.');
    if (event.method === 'attach') {
      const plan = siteLib.planOf(event.plan);
      check(plan, 400, 'Choose who can sign in.');
      if (entry && entry.app === event.id) {
        const next = { ...entry, plan };
        check(await store.siteHostPut(next, entry, next.active ? undefined : pendingUntil()), 409, conflict);
        return siteView(next);
      }
      // DNS decides who holds a name. While the TXT record names another live
      // app (a connected site or an assigned app's reviewed address), the
      // host is taken. A holder whose record is gone from DNS, or a claim
      // nobody proved, cannot block the real domain owner.
      const proof = await proofFor(host);
      if (proof && proof.id !== event.id) check(!liveApp(await store.read(proof.id)), 409, taken);
      // When DNS already names this app, keep that value, so a claim made in
      // between by someone else does not force a DNS change.
      const nonce = proof && proof.id === event.id && /^[0-9a-f]{32}$/.test(proof.nonce)
        ? proof.nonce : randomBytes(16).toString('hex');
      const next = { host, app: event.id, nonce, conn: randomBytes(16).toString('hex'), plan, active: false,
        created: clock() };
      check(await store.siteHostPut(next, entry, pendingUntil()), 409, taken);
      return siteView(next);
    }
    check(entry && entry.app === event.id, 404, 'This address is not connected to this app.');
    if (event.method === 'signin') {
      const plan = siteLib.planOf(event.plan);
      check(plan, 400, 'Choose who can sign in.');
      const next = { ...entry, plan };
      check(await store.siteHostPut(next, entry, next.active ? undefined : pendingUntil()), 409, conflict);
      return siteView(next);
    }
    if (event.method === 'verify' && !entry.active) {
      const proof = await proofFor(host);
      if (proof && proof.id === entry.app && proof.nonce === entry.nonce) {
        const next = { ...entry, active: true };
        check(await store.siteHostPut(next, entry), 409, conflict);
        await syncGuestHost(app, host);
        return siteView(next);
      }
    }
    if (event.method === 'verify' && entry.active) await syncGuestHost(app, host);
    return siteView(entry);
  }

  // Update only the setting that we read. A concurrent disable must win.
  async function syncGuestHost(app, host) {
    const config = guestdata.parseConfig(app.guestData);
    if (!config || config.host === host) return;
    const text = guestdata.checkConfig({ ...config, host });
    check(await store.setGuestData(app, text, clock(), app.guestData), 409,
      'The data setting changed. Check the address again.');
  }

  function siteBody(event) {
    check(typeof event.body === 'string' && event.body.length <= 180_000, 413, 'Request too large.');
    const bytes = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    check(bytes.length <= 132_000, 413, 'Request too large.');
    let body;
    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Failure(400, 'Invalid JSON.');
    }
    check(object(body), 400, 'Invalid request.');
    return body;
  }
  const reply = result => json(result.status, result.body, result.cookie);

  // Prospect data (docs/bring-your-data.md): the signed-in person connects
  // their own source into the table the owner allowed. The address proved who
  // they are; the rows always carry that email in the rule field.
  // A plain share link has no verified person, so it cannot connect data. When
  // the owner allows it and the app's own address is live, the link names that
  // address so the person can sign in there.
  async function guestSignInAt(app, tables) {
    if (!app.guestData) return null;
    const target = guestdata.liveTarget(app, tablesLib.parseSchema(tables));
    if (!target || !target.host) return null;
    const entry = await store.siteHostGet(target.host);
    return entry && entry.app === app.id && entry.active ? 'https://' + target.host : null;
  }
  async function guestConnect(app, snapshot, user, method, route, connectMatch, event) {
    const schema = tablesLib.parseSchema(snapshot.tables);
    const target = guestdata.liveTarget(app, schema);
    const email = user.email;
    if (route === '/api/site/connect' && method === 'GET') {
      if (!target) return { enabled: false, sources: [], connections: [] };
      const list = await store.guestList(app.id, email);
      return { enabled: true, table: target.table, sources: target.sources, connections: list.map(guestdata.view) };
    }
    check(method === 'POST', 405, 'Method not allowed.');
    const now = clock();
    const list = await store.guestList(app.id, email);
    if (connectMatch && connectMatch[2] === 'disconnect') {
      check(list.some(c => c.cid === connectMatch[1]), 404, 'Record not found.');
      const gone = await store.guestDrop(app, schema, email, connectMatch[1], now);
      check(gone, 404, 'Record not found.');
      await store.guestEvent(app.id, guestdata.eventOf('disconnected', email, gone.source, 0, now));
      return { removed: true };
    }
    check(target, 403, 'The app owner has not allowed connecting your own data.');
    let source, existing, request;
    if (connectMatch) {
      existing = list.find(c => c.cid === connectMatch[1]);
      check(existing, 404, 'Record not found.');
      source = existing.source;
      check(existing.sealed !== '', 400, 'Upload the file again to update CSV data.');
    } else {
      const body = siteBody(event);
      source = body.source;
      check(guestdata.SOURCES.includes(source), 400, 'Choose CSV, JSON, Google Sheets, Postgres, MySQL or HubSpot.');
      existing = list.find(c => c.source === source);
      check(existing || list.length < guestdata.MAX_CONNECTIONS, 429,
        'You have connected 8 sources. Disconnect one to add another.');
      const { source: _drop, ...rest } = body;
      request = rest;
    }
    check(target.sources.includes(source), 403,
      `The app owner has not allowed ${guestdata.TITLES[source]} as a source. Choose one of the allowed sources.`);
    check(await store.siteRate('gpull:' + app.id + ':' + email, 30, 3600_000, now), 429,
      'Too many connects and refreshes. Wait a while and try again.');
    const reply = await pull({
      op: connectMatch ? 'refresh' : 'connect', app: app.id, email, source,
      ...(connectMatch ? { sealed: existing.sealed } : { body: request }),
      tables: snapshot.tables, table: target.table, field: target.field,
    });
    check(reply && reply.ok === true, Number(reply?.status) || 502,
      typeof reply?.error === 'string' ? reply.error : 'The source could not be read. Try again in a moment.');
    const data = guestdata.cleanRows(target.spec, target.field, email, reply.rows);
    const kind = connectMatch ? 'refreshed' : 'connected';
    const conn = await store.guestReplace(app, schema, target.table, email, source, {
      cid: existing?.cid || randomBytes(16).toString('hex'),
      label: guestdata.cleanLabel(reply.label, source), sealed: guestdata.cleanSealed(reply.sealed),
    }, data, kind, clock());
    await store.guestEvent(app.id, guestdata.eventOf(kind, email, source, data.length, clock()));
    return { connection: guestdata.view(conn) };
  }

  // Everything a connected host serves: its page and assets, sign-in, and the
  // app API for signed-in people. Any other path on the host is a 404, so the
  // owner API and other apps are never reachable from it.
  async function siteServe(entry, event, method, route) {
    const host = entry.host;
    const accept = event.headers?.['accept-encoding'] || '';
    const matches = proof => !!proof && proof.id === entry.app && proof.nonce === entry.nonce;
    if (route === '/' || route === '/index.html') {
      check(method === 'GET', 405, 'Method not allowed.');
      let proof;
      try { proof = await siteProof(host); }
      catch (error) {
        if (error instanceof domain.DnsUnavailable) return domain.unavailable(true);
        throw error;
      }
      // The TXT record moved on (to an assigned app, say): that flow decides.
      if (!matches(proof)) return { fallback: proof };
      const siteApp = await store.read(entry.app);
      if (!liveApp(siteApp)) return domain.unavailable();
      const response = await serve(root, '/index.html');
      const siteSnap = JSON.parse(siteApp.snapshot);
      response.body = brandLib.inject(
        response.body.replace('</head>', '<meta name="untl-site" content="1"></head>'),
        siteSnap.brand, footerOf(siteApp, siteSnap));
      return response;
    }
    if (asset.test(route)) {
      check(method === 'GET', 405, 'Method not allowed.');
      return serve(root, route, accept);
    }
    const siteVendor = await serveVendor(route, method, root);
    if (siteVendor) return siteVendor;
    const tableMatch = /^\/api\/site\/(tables|fn)\/([a-z][a-z0-9_]*)$/.exec(route);
    const connectMatch = /^\/api\/site\/connect\/([0-9a-f]{32})\/(refresh|disconnect)$/.exec(route);
    const known = ['/api/site/me', '/api/site/signin/start', '/api/site/signin/check', '/api/site/signout',
      '/api/site/app', '/api/site/app/status', '/api/site/app/action', '/api/site/connect'];
    check(known.includes(route) || tableMatch || connectMatch, 404, 'Route not found.');
    // Every API call checks DNS again: once the TXT record stops naming this
    // app and connection, the host stops answering for it.
    check(matches(await proofFor(host, siteProof)), 404, 'Route not found.');
    if (method === 'POST') check(siteLib.sameOrigin(event, host), 403, 'Open this page from its own address.');
    else check(method === 'GET', 405, 'Method not allowed.');
    const app = await store.read(entry.app);
    check(liveApp(app), 410, 'This app has closed.');
    const snapshot = JSON.parse(app.snapshot);
    if (route === '/api/site/me') {
      check(method === 'GET', 405, 'Method not allowed.');
      return json(200, { title: snapshot.title, user: await people.viewer(event, entry),
        ...(entry.plan.mode === 'domain' ? { domain: entry.plan.domain } : {}) });
    }
    if (route === '/api/site/signin/start') {
      return reply(await people.start(event, entry, siteBody(event), brandLib.fromName(snapshot.brand)));
    }
    if (route === '/api/site/signin/check') return reply(await people.check(event, entry, siteBody(event)));
    if (route === '/api/site/signout') return reply(await people.signOut(event));
    const user = await people.viewer(event, entry);
    check(user, 401, 'Sign in to continue.');
    const grant = app.grant + ':site:' + user.id;
    if (route === '/api/site/connect' || connectMatch) {
      return json(200, await guestConnect(app, snapshot, user, method, route, connectMatch, event));
    }
    if (tableMatch) {
      const [, kind, name] = tableMatch;
      check(kind === 'tables' ? method === 'GET' : method === 'POST', 405, 'Method not allowed.');
      const schema = tablesLib.parseSchema(snapshot.tables);
      // Every table call on a site runs as the signed-in person: the app's row rule applies.
      const viewer = { email: user.email };
      if (kind === 'tables') return json(200, { rows: await store.tableList(app, schema, name, clock(), viewer) });
      const body = actionBody(event);
      const input = withUser(body.input, user);
      const functions = tablesLib.parseFunctions(snapshot.functions);
      // A signed-in end user: the address proved who they are.
      const caller = { role: 'user', email: user.email };
      return json(200, { output: await store.tableFn(app, schema, functions, name, input, false, clock(),
        { caller, reason: body.reason, confirmed: body.confirmed, viewer }) });
    }
    const { title, html, createdAt, data, links, server } = snapshot;
    const current = JSON.parse(app.state);
    if (route === '/api/site/app/status') {
      check(method === 'GET', 405, 'Method not allowed.');
      return json(200, { closed: false, version: app.version, deadline: app.deadline,
        ...(app.release ? { release: app.release } : {}) });
    }
    if (method === 'GET') {
      check(route === '/api/site/app', 405, 'Method not allowed.');
      return json(200, { id: app.id, title, html, createdAt, data, links, state: current, deadline: app.deadline,
        version: app.version, closedAt: null, serverEnabled: !!server, user,
        ...(snapshot.tables ? { tables: true } : {}),
        ...(app.release ? { release: app.release } : {}) });
    }
    const action = route === '/api/site/app/action';
    check(action || !server, 403, 'Use an action to update this app.');
    const body = requestBody(event, action ? 'input' : 'state');
    check(body.version === app.version, 409, conflict);
    const { state, output } = await update(app.id, grant, server, body, current, data, links, false, user);
    const text = encodeState(state, app.snapshot);
    const now = clock();
    check(liveApp(app), 410, 'This app has closed.');
    if (!await store.save(app, text, now)) {
      check(liveApp(await store.read(app.id)), 410, 'This app has closed.');
      throw new Failure(409, conflict);
    }
    const version = app.version + 1;
    return json(200, action ? { state, version, output } : { version });
  }

  async function control(event) {
    check(object(event));
    if (event.op === 'notify') {
      check(typeof event.to === 'string' && /^[^\s@<>]+@[^\s@<>]+$/.test(event.to) &&
        typeof event.subject === 'string' && event.subject.length >= 3 && event.subject.length <= 200 &&
        typeof event.text === 'string' && event.text.length >= 1 && event.text.length <= 10_000,
        400, 'Invalid notice.');
      const notice = mail.notice || (message => require('./ses').sendNotice(message));
      return notice({ to: event.to, subject: event.subject, text: event.text });
    }
    if (event.op === 'rehearse') {
      return rehearse(event, { check, Failure, deployment, preflight, update, encodeState, clock });
    }
    if (event.op === 'step-begin') {
      check(hex(event.token) && typeof event.step === 'string' &&
        (event.id === undefined || event.id === null || typeof event.id === 'string'), 400, 'Invalid step request.');
      const grant = grantKey(event.token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      linkOpen(app);
      const mark = randomBytes(16).toString('hex');
      const begun = await store.liveStepBegin(app, event.step, event.id ?? null, clock(), mark);
      // A step with read tools gets the record and the owner's private settings.
      // They go to the operator only, never to a guest.
      if (begun.kind === 'record' && Array.isArray(begun.step.use) && begun.step.use.length) {
        const page = await store.livePage(app.id, live.pageOf(live.seqOf(begun.recordId)));
        const record = page?.records?.[begun.recordId];
        let hands = {};
        try { hands = JSON.parse(await store.handsGet(app.id) || '{}'); } catch { hands = {}; }
        return { ...begun, record: { fields: record?.fields || {}, ai: record?.ai || {} }, hands };
      }
      return begun;
    }
    if (event.op === 'hands-set') {
      check(hex(event.id) && object(event.hands), 400, 'Invalid request.');
      const text = JSON.stringify(event.hands);
      check(text.length <= 300000, 413, 'The app settings are too large.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      await store.handsSet(app.id, text);
      return { saved: true };
    }
    if (event.op === 'hands-apply') {
      // Feed rows from GitHub, written as records. Called by the operator only.
      check(hex(event.id) && Array.isArray(event.add) && Array.isArray(event.update) &&
        event.add.length + event.update.length <= 120, 400, 'Invalid request.');
      const app = await store.read(event.id);
      active(app, app?.grant, clock());
      for (const change of event.update) {
        check(object(change) && typeof change.id === 'string' && object(change.fields), 400, 'Invalid request.');
        await store.liveUpdate(app, change.id, live.validateFields(change.fields), clock());
      }
      const added = [];
      for (const fields of event.add) {
        const valid = live.validateFields(fields);
        added.push((await store.liveAdd(app, valid, live.fieldBytes(valid), clock())).id);
      }
      return { added };
    }
    if (event.op === 'hands-claim') {
      check(hex(event.id) && typeof event.key === 'string' && event.key.length <= 200, 400, 'Invalid request.');
      const app = await store.read(event.id);
      active(app, app?.grant, clock());
      return { held: await store.handsClaim(app.id, event.key, clock()) };
    }
    if (event.op === 'hands-done') {
      check(hex(event.id) && typeof event.rid === 'string' && typeof event.action === 'string' &&
        typeof event.key === 'string' && event.key.length <= 200 && object(event.entry) &&
        ['running', 'done', 'failed', 'unknown'].includes(event.status), 400, 'Invalid request.');
      const app = await store.read(event.id);
      active(app, app?.grant, clock());
      return { record: await store.liveDone(app, event.rid, event.action, event.entry, event.status, event.key, clock()) };
    }
    if (event.op === 'step-end') {
      check(hex(event.appId) && typeof event.step === 'string', 400, 'Invalid step result.');
      return store.liveStepEnd({ ...event, now: clock() });
    }
    if (event.op === 'records') {
      check(hex(event.id), 400, 'Invalid request.');
      return store.liveRecords(event.id, event.rev);
    }
    if (event.op === 'table') {
      check(hex(event.id) && typeof event.table === 'string', 400, 'Invalid request.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const snapshot = JSON.parse(app.snapshot);
      const schema = tablesLib.parseSchema(snapshot.tables);
      const rows = await store.tableList(app, schema, event.table, clock(), 'owner');
      return { rows };
    }
    if (event.op === 'fn') {
      check(hex(event.id) && typeof event.name === 'string' && object(event.input), 400, 'Invalid request.');
      // The operator resolved the Studio session; an older operator sends no caller and means the owner.
      check(event.caller === undefined || (object(event.caller) && ['owner', 'builder', 'viewer'].includes(event.caller.role) &&
        (event.caller.email === undefined || event.caller.email === null || typeof event.caller.email === 'string')),
      400, 'Invalid request.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const snapshot = JSON.parse(app.snapshot);
      const schema = tablesLib.parseSchema(snapshot.tables);
      const functions = tablesLib.parseFunctions(snapshot.functions);
      check((event.reason === undefined || typeof event.reason === 'string') &&
        (event.confirmed === undefined || typeof event.confirmed === 'boolean'), 400, 'Invalid request.');
      const caller = event.caller || { role: 'owner', email: null };
      const output = await store.tableFn(app, schema, functions, event.name, event.input, true, clock(),
        { caller, reason: event.reason, confirmed: event.confirmed, viewer: 'owner' });
      return { output };
    }
    if (event.op === 'activity') {
      // Studio reads an app's action log; guests have no route to it.
      check(hex(event.id), 400, 'Invalid request.');
      const app = await store.read(event.id);
      check(app, 404, 'App not found.');
      return { entries: await store.activity(app.id, 100) };
    }
    if (event.op === 'history') {
      check(tablesLib.storeId(event.store) && typeof event.object === 'string' && tablesLib.validName(event.object) &&
        typeof event.record === 'string' && /^r\d{1,12}$/.test(event.record), 400, 'Invalid request.');
      return { entries: await store.recordHistory(event.store, event.object, event.record, 100) };
    }
    if (event.op === 'embed-auth') {
      // The owner set, rotated or turned off embed sign-in (docs/embed-auth.md).
      check(hex(event.id) && (event.config === null || object(event.config)), 400, 'Invalid embed setting.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const text = event.config ? JSON.stringify(event.config) : '';
      check(text.length <= 4096, 413, 'The embed setting is too large.');
      check(await store.setEmbedAuth(app, text, clock()), 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'embed-origins') {
      // The owner changed which sites may frame the app (embed.origins).
      check(hex(event.id) && (event.origins === null || Array.isArray(event.origins)), 400, 'Invalid embed sites.');
      const embed = event.origins && event.origins.length
        ? live.validateEmbed({ origins: event.origins }, true) : null;
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      check(await store.setEmbedOrigins(app, embed, clock()), 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'rows') {
      // The owner set or cleared the app's row rule (docs/row-scoping.md).
      check(hex(event.id) && (event.rule === null || object(event.rule)), 400, 'Invalid rule.');
      const parsed = tablesLib.parseRule(event.rule);
      check(!parsed || parsed.kind !== 'broken', 400, 'Invalid rule.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const text = event.rule ? JSON.stringify(event.rule) : '';
      check(text.length <= 60000, 413, 'The rule is too large.');
      check(event.locked === undefined || lockedList(event.locked), 400, 'Invalid contact lock.');
      const locked = event.locked === undefined ? undefined : event.locked.length ? JSON.stringify(event.locked) : '';
      check(await store.setRowRule(app, text, clock(), locked), 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'guest-data') {
      // The owner allowed or stopped prospect data for this app (docs/bring-your-data.md).
      check(hex(event.id) && (event.config === null || object(event.config)), 400, 'Invalid setting.');
      const text = guestdata.checkConfig(event.config);
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      check(await store.setGuestData(app, text, clock()), 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'guest-events') {
      check(hex(event.id), 400, 'Invalid request.');
      return { events: await store.guestEvents(event.id) };
    }
    if (event.op === 'view-as') {
      // Exactly the rows one person would get, for the owner's Access sheet.
      check(hex(event.id) && typeof event.email === 'string' && event.email.includes('@') &&
        event.email.length <= 254, 400, 'Invalid request.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const schema = tablesLib.parseSchema(JSON.parse(app.snapshot).tables);
      const viewer = { email: event.email.toLowerCase() };
      const out = {};
      for (const name of Object.keys(schema.tables)) {
        try {
          out[name] = { rows: await store.tableList(app, schema, name, clock(), viewer) };
        } catch (error) {
          if (!(error instanceof Failure) && !Number(error?.status)) throw error;
          out[name] = { rows: [], error: error.message };
        }
      }
      const at = clock();
      await store.appendActivity({ at, app: app.id, action: 'view_as', kind: 'access',
        caller: 'View as ' + viewer.email, text: 'Checked visible rows', changes: [], ok: true }, at);
      return { tables: out };
    }
    if (event.op === 'release') {
      check(hex(event.id) && Number.isInteger(event.release) && event.release > 0 &&
        object(event.snapshot) && typeof event.snapshot.title === 'string' &&
        typeof event.snapshot.html === 'string', 400, 'Invalid release.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const snapshot = JSON.parse(app.snapshot);
      check(!snapshot.accessPlan, 409, 'Close this app and launch the new version.');
      const oldServer = typeof snapshot.server === 'string' ? snapshot.server : '';
      const newServer = typeof event.snapshot.server === 'string' ? event.snapshot.server : '';
      check(oldServer === newServer, 409, 'Close this app and launch the new version.');
      check(event.release === (Number(app.release) || 0) + 1, 409, 'This app was updated already. Reload.');
      let tables = snapshot.tables, functions = snapshot.functions;
      if (event.snapshot.tables !== undefined) {
        if (event.snapshot.tables === null) tables = undefined;
        else { tablesLib.parseSchema(event.snapshot.tables); tables = event.snapshot.tables; }
      }
      if (event.snapshot.functions !== undefined) {
        if (event.snapshot.functions === null) functions = undefined;
        else {
          const parsed = tablesLib.parseFunctions(event.snapshot.functions);
          try { await tablesLib.preflightFunctions(parsed); }
          catch (error) { throw new Failure(422, error.message || 'A server function is not valid JavaScript.'); }
          functions = event.snapshot.functions;
        }
      }
      check(event.madeWith === undefined || typeof event.madeWith === 'boolean', 400, 'Invalid madeWith.');
      let steps = [], assistant = null, embed = null;
      if (event.steps !== undefined) steps = live.validateSteps(event.steps);
      if (event.assistant !== undefined && event.assistant !== null) assistant = live.validateAssistant(event.assistant);
      if (event.embed !== undefined && event.embed !== null) embed = live.validateEmbed(event.embed, true);
      let aiLimit = live.LIMITS.aiDefault;
      let workspace = app.workspace;
      if (event.workspace !== undefined) {
        check(hex(event.workspace), 400);
        workspace = event.workspace;
      }
      let demo = app.demo === true;
      if (event.demo !== undefined) {
        check(typeof event.demo === 'boolean', 400);
        demo = demo || event.demo;
      }
      const usesAi = steps.length > 0 || !!assistant;
      if (usesAi) {
        const raw = event.aiLimit === undefined ? live.LIMITS.aiDefault : event.aiLimit;
        check(live.LIMITS.aiLimits.includes(raw), 400, 'Choose an AI step limit of 50, 200 or 1000.');
        aiLimit = demo ? Math.min(raw, 60) : raw;
      }
      const next = { ...snapshot, title: event.snapshot.title, html: guestHtml(event.snapshot.html), server: newServer };
      if (tables === undefined) delete next.tables; else next.tables = tables;
      if (functions === undefined) delete next.functions; else next.functions = functions;
      if (event.snapshot.theme !== undefined && event.snapshot.theme !== null) next.theme = event.snapshot.theme;
      else delete next.theme;
      delete next.verification;
      delete next.assistant;
      delete next.embed;
      const text = JSON.stringify(next);
      encodeState(JSON.parse(app.state), text);
      // undefined keeps the saved bindings (checked again on every call against
      // the new tables); null drops them; an object replaces them.
      let bindings;
      if (event.bindings === null) bindings = null;
      else if (event.bindings !== undefined) bindings = pinnedBindings(app, event.bindings, tablesLib.parseSchema(tables));
      if (bindings) check(!!workspace, 400, tablesLib.NO_WORKSPACE);
      await noDuplicates(store, bindings);
      const updated = await store.release(app, text, steps, aiLimit, assistant, embed, event.release, clock(),
        usesAi ? { workspace, demo } : undefined,
        bindings === undefined ? undefined : { text: bindings, owner: workspace || '' },
        typeof event.madeWith === 'boolean' ? event.madeWith : undefined);
      check(updated, 409, 'This app was updated already. Reload.');
      return { release: event.release };
    }
    if (event.op === 'assist-begin') {
      check(hex(event.token), 400, 'Invalid request.');
      const question = live.validateQuestion(event.question);
      const turns = live.validateTurns(event.turns);
      const grant = grantKey(event.token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      linkOpen(app);
      return store.liveAssistBegin(app, question, turns, clock());
    }
    if (event.op === 'assist-end') {
      check(hex(event.appId), 400, 'Invalid assistant result.');
      return store.liveAssistEnd({ ...event, now: clock() });
    }
    if (event.op === 'voice-begin') {
      check(hex(event.token), 400, 'Invalid request.');
      const grant = grantKey(event.token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      linkOpen(app);
      return { appId: app.id, workspace: app.workspace || null, demo: app.demo === true };
    }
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
      if (event.app.functions !== undefined && event.app.functions !== null) {
        try {
          await tablesLib.preflightFunctions(tablesLib.parseFunctions(event.app.functions));
        } catch (error) {
          throw new Failure(422, error.message || 'A server function is not valid JavaScript.');
        }
        check(app.deadline > clock(), 410, 'This app has closed.');
      }
      await noDuplicates(store, app.bindings);
      check(await store.create(app), 409, 'App or grant already exists.');
      return { id: app.id, version: 0 };
    }
    if (event.op === 'deadline') {
      check(hex(event.id) && epoch(event.deadline), 400, 'Invalid end time.');
      const app = await store.read(event.id);
      check(app, 404, 'App not found.');
      const now = clock();
      check(app.closedAt === null && app.deadline > now, 410, 'This app has closed.');
      check(event.deadline > now, 400, 'Choose an end time in the future.');
      check(event.deadline <= now + 365 * 86400000, 400, 'Choose an end time within 365 days.');
      let snapshot = {};
      try { snapshot = JSON.parse(app.snapshot) || {}; } catch { snapshot = {}; }
      if (snapshot.accessPlan) {
        let archive = {};
        try { archive = JSON.parse(app.state) || {}; } catch { archive = {}; }
        const latest = (archive.assignments || []).reduce((end, slot) =>
          !slot.revoked && Number.isSafeInteger(slot.deadline) ? Math.max(end, slot.deadline) : end, 0);
        check(event.deadline >= latest, 400, "Choose an end time after every person's access ends.");
      }
      const updated = await store.deadline(app, event.deadline, now);
      check(updated, 409, 'This app was updated already. Reload.');
      return ownerResult(await store.read(app.id), event.withSaves === true);
    }
    if (event.op === 'bindings') {
      // The owner changed an access level or the workspace switch.
      check(hex(event.id) && object(event.bindings), 400, 'Invalid bindings.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      const schema = tablesLib.parseSchema(JSON.parse(app.snapshot).tables);
      const text = pinnedBindings(app, event.bindings, schema);
      if (text) check(!!app.workspace, 400, tablesLib.NO_WORKSPACE);
      await noDuplicates(store, text);
      const updated = await store.setBindings(app, text, app.workspace || '', clock());
      check(updated, 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'made-with') {
      // A plan change updates the footer flag on an app already published.
      check(hex(event.id) && typeof event.madeWith === 'boolean', 400, 'Invalid madeWith.');
      const app = await store.read(event.id);
      check(app && app.closedAt === null && app.deadline > clock(), 410, 'This app has closed.');
      check(await store.setMadeWith(app, event.madeWith, clock()), 409, 'This app was updated already. Reload.');
      return { ok: true };
    }
    if (event.op === 'store-count') {
      check(tablesLib.storeId(event.store) && Array.isArray(event.objects) && event.objects.length <= 64 &&
        event.objects.every(name => typeof name === 'string' && tablesLib.validName(name)), 400, 'Invalid request.');
      return { counts: await store.storeCounts(event.store, [...new Set(event.objects)]) };
    }
    if (event.op === 'site') return siteOp(event);
    if (event.op === 'demo-identity') {
      // A sample person on a seeded story app's public link, minted only by
      // the private operator for a live demo workspace app.
      check(hex(event.id) && typeof event.email === 'string' && DEMO_STORY_PEOPLE.includes(event.email),
        400, 'Invalid demo person.');
      const app = await store.read(event.id);
      const now = clock();
      active(app, app?.grant, now);
      linkOpen(app);
      check(demoStory(app) && !shareMode(app), 404, 'Not found.');
      return mintDemoSession(app, event.email, now);
    }
    if (event.op === 'viewer') {
      // A workspace viewer session, minted only by the private operator after
      // it verified the member's session and role for this workspace.
      check(hex(event.id) && identity(event.member) &&
        ['owner', 'builder', 'viewer'].includes(event.role), 400, 'Invalid viewer.');
      const email = typeof event.email === 'string' ? event.email.trim().toLowerCase() : '';
      check(email.length > 0 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
        !/[\s\u0000-\u001f\u007f]/.test(email), 400, 'Invalid viewer.');
      const name = typeof event.name === 'string' ? event.name.trim().slice(0, 200) : '';
      const app = await store.read(event.id);
      active(app, app?.grant, clock());
      check(shareMode(app), 400, 'This app is not shared with the workspace.');
      const token = randomBytes(32).toString('hex');
      const digest = createHash('sha256').update(token).digest('hex');
      const now = clock();
      const expires = now + 300_000;
      await store.embedSessionPut(app.id, digest,
        { kind: 'workspace', email, name, id: event.member, role: event.role }, expires, now);
      return { token, expires };
    }
    check(['read', 'close', 'participant', 'access', 'domain', 'purge'].includes(event.op) && hex(event.id));
    if (event.op === 'participant') {
      check(identity(event.member) && ['read', 'status', 'save', 'action', 'embed'].includes(event.method));
      if (event.method === 'read' || event.method === 'status') check(event.body == null);
    }
    let app = await store.read(event.id);
    if (event.op === 'purge') {
      check(epoch(event.deadline) && epoch(event.version));
      if (!app) return { purged: true }; // Recovery TTL already elapsed.
      check(app.closedAt !== null && app.deadline === event.deadline && app.version === event.version,409,conflict);
      await store.purge(app);
      return { purged: true };
    }
    check(app, 404, 'App not found.');
    if (event.op === 'participant') return participate(app, event);
    if (event.op === 'domain') return configure(app, event);
    if (event.op === 'access') return access(app, event);
    if (event.op === 'close' && app.closedAt === null) {
      app = await store.close(app.id, Math.min(clock(), app.deadline));
    }
    // An ended app keeps no prospect credentials, whether it closed now or before.
    if (event.op === 'close' && app.closedAt !== null) await store.guestPurge(app.id);
    const result = ownerResult(app, event.withSaves === true);
    // Only the private owner invocation supplies the saved schema. Close
    // removes page code and bindings, so this works on a retry too. Never
    // copy shared objects into an app archive or follow a supplied binding.
    if (app.closedAt !== null && event.archiveTables) {
      const schema = tablesLib.parseSchema(event.archiveTables);
      const rows = {};
      for (const [name, table] of Object.entries(schema.tables)) {
        if (!table.object) rows[name] = await store.tableList(app, schema, name, clock(), 'owner');
      }
      result.tableRows = rows;
    }
    return result;
  }

  async function access(app, event) {
    const { member, deadline, version } = event;
    check(identity(event.slot) && (member === null || identity(member)) && epoch(version) &&
      epoch(deadline) && deadline <= app.deadline);
    const now = clock();
    const archive = privateState(app, now);
    check(version === app.version, 409, conflict);
    const slot = archive.assignments.find(s => s.id === event.slot);
    check(slot, 404, 'Assignment not found.');
    if (member === null) {
      slot.revoked = true;
    } else {
      check(deadline > now);
      check(!archive.assignments.some(s => s !== slot && !s.revoked && s.member === member),
        409, 'This account already has an assignment.');
      if (member !== slot.member) {
        archive.history.push({ ...slot, revoked: true });
        slot.state = {};
        slot.member = member;
      }
      // Forms carry only a member and a version. A move must invalidate every
      // previous form for this member, including ones from a different slot.
      for (const prior of [...archive.assignments, ...archive.history]) {
        if (prior.member === member) slot.version = Math.max(slot.version, prior.version);
      }
      slot.revoked = false;
      slot.deadline = deadline;
    }
    if (Number.isSafeInteger(slot.epoch)) slot.epoch++;
    slot.version++;
    const snapshot = JSON.parse(app.snapshot);
    if(snapshot.counting) stock.reconcile(app.id,archive,snapshot.projections,now);
    const state = encodeState(archive, app.snapshot);
    const commitTime = clock();
    check(slot.revoked || slot.deadline > commitTime, 410, 'This assignment has ended.');
    if (!await store.save(app, state, commitTime, false, false)) {
      privateState(await store.read(app.id), clock());
      throw new Failure(409, conflict);
    }
    return ownerResult({ ...app, state, version: version + 1 });
  }

  async function participate(app, { member, method, body }) {
    const { slot } = assignment(app, member, clock());
    if (method === 'status') return { closed: false, version: slot.version };
    const { projections, title, html, createdAt, server, embedOrigin, counting } = JSON.parse(app.snapshot);
    if (method === 'embed') {
      await requireHost(app, JSON.parse(app.snapshot));
      check(embedOrigin && body?.origin === embedOrigin && body?.version === slot.version, 403, 'Confirm this embed again.');
      const ticket = lease.issue(app, slot, clock());
      check(ticket, 410, 'Access ended.');
      return { ticket };
    }
    const { data, links } = projections[slot.id];
    if (method === 'read') return { ...(embedOrigin ? { embedOrigin } : {}), id: app.id, title, html, createdAt, data: counting ? stock.visible(data) : data, links, state: slot.state,
      deadline: slot.deadline, version: slot.version, closedAt: null, serverEnabled: !!server };

    const action = method === 'action';
    check(action || !server, 403, 'Use an action to update this app.');
    validateBody(body, action ? 'input' : 'state');
    check(Buffer.byteLength(JSON.stringify(body)) <= 132_000, 413, 'Request too large.');
    check(body.version === slot.version, 409, conflict);
    const result = await update(app.id, app.grant + ':' + member, server, body, slot.state, data, links);
    check(object(result.state), 400, 'State must be an object.');
    if (counting && result.output?.ok !== true) {
      return {state:slot.state,output:result.output,version:slot.version};
    }

    // Another slot may have committed while the reducer ran. Merge only this
    // result into the latest archive, never rerun code or cross a slot change.
    for (let attempt = 0; attempt < 5; attempt++) {
      const { slot: current, archive } = assignment(app, member, clock());
      check(current.id === slot.id && current.version === slot.version, 409, conflict);
      current.state = result.state;
      current.version++;
      const now = clock();
      const finished = counting && stock.reconcile(app.id, archive, projections, now);
      const state = encodeState(archive, app.snapshot);
      check(current.deadline > now, 410, 'This assignment has ended.');
      if (await store.save(app, state, now, finished)) {
        if (finished) return {...result,version:current.version,completed:true};
        check(current.deadline > clock(), 410, 'This assignment has ended.');
        return action ? { ...result, version: current.version } : { version: current.version };
      }
      app = await store.read(app.id);
    }
    assignment(app, member, clock());
    throw new Failure(409, conflict);
  }

  async function update(id, grant, server, body, current, data, links, preview = false, user = null) {
    let state = body.state, output;
    if (body.input) {
      // One-time proofs are hashed at the runtime boundary. The reducer never receives the raw code.
      let input = withUser(body.input, user);
      if (Object.hasOwn(input, '_untlProof')) {
        const code = input._untlProof;
        check(typeof code === 'string' && /^[a-f0-9]{32}$/.test(code), 400, 'Use a 32-character cancellation code.');
        input = { ...input, _untlProof: createHash('sha256').update(id + ':' + code).digest('hex') };
      }
      if (!preview) check(await store.allowAction(grant, clock()), 429, 'Too many actions. Try again shortly.');
      try {
        ({ state, output } = await reduce(server, input, current, data, links));
        validate(output);
      } catch {
        throw new Failure(422, 'The app could not complete this action.');
      }
    }
    return { state, output };
  }

  async function guest(event) {
    const method = event.requestContext?.http?.method;
    const route = event.rawPath;
    check(event.version === '2.0' && typeof method === 'string' && typeof route === 'string');
    const host = event.requestContext.domainName;
    if (host && !['app.untl.fyi','demo.untl.fyi','run.untl.fyi'].includes(host) &&
        !/^[a-z0-9-]+[.]execute-api[.][a-z0-9-]+[.]amazonaws[.]com$/.test(host)) {
      // A connected site answers only once its owner proved the TXT record.
      // A pending claim never hides an assigned app's reviewed address.
      const entry = siteHost(host) && await store.siteHostGet(host);
      if (entry?.active) {
        const served = await siteServe(entry, event, method, route);
        if (served.fallback === undefined) return served;
        return site(host, served.fallback);
      }
      check(method === 'GET' && route === '/' && domain.hostname('https://' + host) === host, 404);
      return site(host);
    }
    const accept = event.headers?.['accept-encoding'] || event.headers?.['Accept-Encoding'] || '';
    if (asset.test(route)) {
      check(method === 'GET', 405, 'Method not allowed.');
      return serve(root, route, accept);
    }
    // A missing or malformed asset is always a 404, never the app shell.
    const vendor = await serveVendor(route, method, root);
    if (vendor) return vendor;
    if (route.startsWith('/assets/') || route.startsWith('/fonts/')) {
      check(method === 'GET', 405, 'Method not allowed.');
      throw new Failure(404, 'File not found.');
    }
    if (route === '/untl.js') {
      check(method === 'GET',405);
      return serve(root,route,accept);
    }
    if (route === '/embed.js') {
      check(method === 'GET',405);
      const response = await serve(root,route,accept);
      response.headers['cache-control'] = 'public, max-age=3600';
      return response;
    }
    const embedded = /^\/embed\/([0-9a-f]{64})(?:\/(read|status|save|action))?$/.exec(route);
    if (embedded) {
      check(event.requestContext.domainName === 'run.untl.fyi',404);
      const [, appId, operation] = embedded;
      const app = await store.read(appId);
      privateState(app,clock());
      const snapshot = JSON.parse(app.snapshot);
      await requireHost(app, snapshot);
      const origin = lease.canonicalOrigin(snapshot.embedOrigin);
      check(origin,403,'Embedding is disabled.');
      if (!operation) {
        check(method === 'GET',405);
        const response = await serve(root,'/index.html');
        const html = response.body;
        response.isBase64Encoded = true;
        response.body = Buffer.from(brandLib.inject(html.replace('</head>',
          '<meta name="untl-parent" content="' + origin + '"></head>'), snapshot.brand, footerOf(app, snapshot))).toString('base64');
        response.headers['content-security-policy'] = headers['content-security-policy'].replace("frame-ancestors 'none'", 'frame-ancestors ' + origin);
        return response;
      }
      check(method==='POST' && event.headers?.origin==='https://run.untl.fyi',403);
      const auth = event.headers?.authorization;
      const member = typeof auth === 'string' && auth.startsWith('Bearer ') &&
        lease.verify(app, auth.slice(7), clock());
      check(member, 410, 'Connect again to continue.');
      const body = operation === 'save' || operation === 'action' ?
        requestBody(event, operation === 'save' ? 'state' : 'input') : null;
      return json(200, await participate(app, {member, method:operation, body}));
    }
    // The hosted gateway routes /a/ here, including on the Studio hosts.
    // Keep the guest page and all subsequent calls on the guest origin.
    if (host === 'demo.untl.fyi' && method === 'GET' && /^\/a\/[0-9a-f]{64}$/.test(route)) {
      const grant = grantKey(route.slice(3));
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      check(demoStory(app) && !shareMode(app) && !app.requireSignIn, 404, 'Route not found.');
      active(app, grant, clock());
      return { statusCode: 302, headers: { ...headers, location: 'https://run.untl.fyi' + route }, body: '' };
    }
    // Only the owner frame uses the guest API on the Studio hosts: its versioned
    // writes, and reading the live records it shows.
    if (['app.untl.fyi', 'demo.untl.fyi'].includes(event.requestContext.domainName) &&
        !(method === 'POST' && route.startsWith('/api/share/')) &&
        !(method === 'GET' && /^\/api\/share\/[0-9a-f]{64}\/records$/.test(route))) {
      check(method === 'GET' && (route === '/' || route === '/index.html' || /^\/g\/[0-9a-f]{64}$/.test(route)), 404, 'Route not found.');
      return serve(root, '/index.html', accept);
    }
    if (route === '/' && method === 'GET' && event.requestContext.domainName === 'run.untl.fyi') {
      return { statusCode: 302, headers: { ...headers, location: 'https://untl.fyi/' }, body: '' };
    }
    const embedSession = /^\/api\/share\/([0-9a-f]{64})\/embed\/session$/.exec(route);
    if (embedSession) {
      check(method === 'POST', 405, 'Method not allowed.');
      const token = embedSession[1];
      const grant = grantKey(token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      const config = embedToken.parseConfig(app.embedAuth);
      check(config, 403, 'Embed sign-in is turned off for this app.');
      let payload = {};
      try { payload = event.body ? JSON.parse(event.body) : {}; } catch { check(false, 400, 'Invalid request.'); }
      const auth = event.headers?.authorization || event.headers?.Authorization;
      const jwt = (object(payload) && typeof payload.token === 'string' && payload.token) ||
        (typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
      check(jwt, 400, 'Send the sign-in token.');
      let jwks = null;
      if (config.mode === 'rs256') {
        try { jwks = await embedToken.fetchJwks(config.jwksUrl); }
        catch { throw new Failure(400, 'Could not reach your key address. Try again in a moment.'); }
      }
      const now = clock();
      const verified = embedToken.verifyToken(config.mode, config.secret, jwks, jwt, app.id, Math.floor(now / 1000));
      check(verified, 401, embedToken.INVALID);
      check(await store.embedReplay(app.id, verified.jti, verified.exp, now), 401,
        'This sign-in token was already used.');
      const session = randomBytes(32).toString('hex');
      const digest = createHash('sha256').update(session).digest('hex');
      const expires = Math.min(verified.exp * 1000, now + 3600_000);
      await store.embedSessionPut(app.id, digest, {
        email: verified.email, company: verified.company || '', sub: verified.sub, epoch: config.epoch,
      }, expires, now);
      return json(200, { session, email: verified.email, company: verified.company, expires });
    }
    const demoIdentity = /^\/api\/share\/([0-9a-f]{64})\/demo-identity$/.exec(route);
    if (demoIdentity) {
      check(method === 'POST', 405, 'Method not allowed.');
      const grant = grantKey(demoIdentity[1]);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      const now = clock();
      active(app, grant, now);
      linkOpen(app);
      check(demoStory(app) && !shareMode(app), 404, 'Not found.');
      let body = {};
      try { body = event.body ? JSON.parse(event.body) : {}; } catch { check(false, 400, 'Invalid request.'); }
      check(object(body) && Object.keys(body).length === 1 && typeof body.email === 'string' &&
        DEMO_STORY_PEOPLE.includes(body.email), 400, 'Choose one of the sample people.');
      const { token: session, ...person } = await mintDemoSession(app, body.email, now);
      return json(200, { session, ...person });
    }
    const tableMatch = /^\/api\/share\/([0-9a-f]{64})\/(tables|fn)\/([a-z][a-z0-9_]*)$/.exec(route);
    if (tableMatch) {
      const [, token, kind, name] = tableMatch;
      check(kind === 'tables' ? method === 'GET' : method === 'POST', 405, 'Method not allowed.');
      const grant = grantKey(token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      linkOpen(app);
      const snapshot = JSON.parse(app.snapshot);
      const schema = tablesLib.parseSchema(snapshot.tables);
      const viewer = await shareAccess(app, event, clock());
      if (kind === 'tables') {
        return json(200, { rows: await store.tableList(app, schema, name, clock(), viewer) });
      }
      const body = actionBody(event);
      const who = object(viewer) && viewer.workspace
        ? { id: viewer.id, email: viewer.email } : null;
      const input = withUser(body.input, who);
      const functions = tablesLib.parseFunctions(snapshot.functions);
      const caller = object(viewer) && viewer.workspace
        ? { role: viewer.role, email: viewer.email }
        : object(viewer) && viewer.demo ? { role: 'user', email: viewer.email }
        : { role: 'guest', email: null };
      const output = await store.tableFn(app, schema, functions, name, input, false, clock(),
        { caller, reason: body.reason, confirmed: body.confirmed, viewer });
      return json(200, { output });
    }
    const liveMatch = /^\/api\/share\/([0-9a-f]{64})\/records(?:\/([^/]+))?$/.exec(route);
    if (liveMatch) {
      const [, token, recordId] = liveMatch;
      check((method === 'GET' && recordId === undefined) ||
        (method === 'POST' && (recordId === undefined || /^r\d+$/.test(recordId))), 405, 'Method not allowed.');
      const grant = grantKey(token);
      const id = await store.resolve(grant);
      const app = id && await store.read(id);
      active(app, grant, clock());
      linkOpen(app);
      await shareAccess(app, event, clock());
      if (method === 'GET') {
        const known = live.parseKnown(new URLSearchParams(event.rawQueryString || '').get('known') || '');
        const head = await store.liveHead(id) || live.emptyHead();
        const pageKeys = Object.keys(head.pageRevs || {}).map(Number).sort((a, b) => a - b);
        const pages = {};
        let more = false, returned = 0;
        for (const page of pageKeys) {
          const rev = Number(head.pageRevs[page] || 0);
          if (known[page] === rev) continue;
          if (returned >= live.LIMITS.maxPages) { more = true; break; }
          const data = await store.livePage(id, page);
          const records = data ? Object.values(data.records)
            .sort((a, b) => live.seqOf(a.id) - live.seqOf(b.id)) : [];
          pages[page] = { rev, records };
          returned++;
        }
        return json(200, { rev: head.rev, count: head.count ?? head.seq, limit: live.LIMITS.records, more, pages,
          steps: live.stepsSummary(app.steps || []),
          ai: { used: head.used, limit: app.aiLimit || live.LIMITS.aiDefault },
          reports: head.reports || {} });
      }
      const body = liveBody(event);
      const fields = live.validateFields(body.fields);
      const size = live.fieldBytes(fields);
      if (recordId === undefined) {
        const record = await store.liveAdd(app, fields, size, clock());
        return json(200, { record });
      }
      const record = await store.liveUpdate(app, recordId, fields, clock());
      return json(200, { record });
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
    linkOpen(app);
    const viewer = await shareAccess(app, event, clock());
    const viewerOut = object(viewer) && viewer.workspace
      ? { id: viewer.id, name: viewer.name, email: viewer.email, role: viewer.role } : null;
    if (page) {
      const snap = JSON.parse(app.snapshot);
      const brand = snap.brand;
      const madeWith = footerOf(app, snap);
      // A branded or footer-flagged page is rewritten, so it is served uncompressed.
      const response = await serve(root, '/index.html', brand || typeof madeWith === 'boolean' ? '' : accept);
      if (brand || typeof madeWith === 'boolean') response.body = brandLib.inject(response.body, brand, madeWith);
      active(app, grant, clock());
      const origins = app.embed && Array.isArray(app.embed.origins) ? app.embed.origins : [];
      if (origins.length) {
        response.headers['content-security-policy'] = headers['content-security-policy']
          .replace("frame-ancestors 'none'", 'frame-ancestors ' + origins.join(' '));
      }
      return response;
    }
    if (subpath === 'status') {
      const withDeadline = new URLSearchParams(event.rawQueryString || '').has('deadline');
      return json(200, { closed: false, version: app.version,
        ...(withDeadline ? { deadline: app.deadline } : {}),
        ...(app.release ? { release: app.release } : {}) });
    }

    const { title, html, createdAt, data, links, server, tables } = JSON.parse(app.snapshot);
    const current = JSON.parse(app.state);
    if (method === 'GET') {
      const signInAt = await guestSignInAt(app, tables);
      return json(200, { id, title, html, createdAt, data, links, state: current, deadline: app.deadline,
        ...(signInAt ? { signInAt } : {}),
        ...(app.rowRule ? { rowsScoped: true } : {}),
        version: app.version, closedAt: null, serverEnabled: !!server,
        ...(app.release ? { release: app.release } : {}),
        ...(app.assistant ? { assistant: live.assistantPublic(app.assistant) } : {}),
        ...(app.voice ? { voice: true } : {}),
        ...(viewerOut ? { viewer: viewerOut } : {}),
        ...(demoStory(app) ? { demoIdentity: { people: DEMO_STORY_PEOPLE } } : {}),
        ...(object(viewer) && viewer.demo ? { demoSignedIn: viewer.email } : {}) });
    }

    check(action || !server, 403, 'Use an action to update this app.');
    const body = requestBody(event, action ? 'input' : 'state');
    check(body.version === app.version, 409, conflict);
    const who = viewerOut ? { id: viewerOut.id, email: viewerOut.email } : null;
    const { state, output } = await update(id, grant, server, body, current, data, links, false, who);
    const text = encodeState(state, app.snapshot);
    const now = clock();
    active(app, grant, now);
    if (!await store.save(app, text, now)) {
      active(await store.read(id), grant, clock());
      throw new Failure(409, conflict);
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
      // Names only: a message or a stack can hold what a guest typed.
      if (!(error instanceof Failure) && !Number.isInteger(error?.status)) {
        console.error('unexpected', error?.name, (error?.CancellationReasons || []).map(r => r?.Code).join(','));
      }
      const { status, message } = error instanceof Failure ? error
        : Number.isInteger(error?.status) ? new Failure(error.status, error.message || 'Invalid request.')
        : new Failure(500, 'Service unavailable.');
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
      if (http) return json(status, { error: message });
      if (event?.op === 'participant' || event?.op === 'access') return { ok: false, status, error: message, message };
      return { ok: false, status, error: message };
    }
  };
}

exports.createHandler = createHandler;
exports.handler = createHandler(dynamo(process.env.UNTL_TABLE));
