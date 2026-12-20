'use strict';
// Release and parallel writes against a real DynamoDB engine. test.cjs uses the memory store, so it
// cannot see a condition that only DynamoDB rejects. Run it on loopback only:
//   aws-emulator -p 9297 -t off -a off
//   AWS_ENDPOINT_URL_DYNAMODB=https://127.0.0.1:9297 AWS_ACCESS_KEY_ID=emulator \
//   AWS_SECRET_ACCESS_KEY=emulator AWS_REGION=us-east-1 \
//   NODE_EXTRA_CA_CERTS=<ca.pem the emulator prints> node --test verify-dynamo.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  DynamoDBClient, CreateTableCommand, GetItemCommand, ScanCommand, UpdateItemCommand, waitUntilTableExists,
} = require('@aws-sdk/client-dynamodb');
const { dynamo } = require('./dynamo');
const { createHandler } = require('./index');

async function openApp() {
  assert.equal(new URL(process.env.AWS_ENDPOINT_URL_DYNAMODB).hostname, '127.0.0.1');
  assert.equal(process.env.AWS_ACCESS_KEY_ID, 'emulator');
  const client = new DynamoDBClient({});
  const TableName = 'release-' + randomUUID();
  await client.send(new CreateTableCommand({
    TableName, BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
  }));
  await waitUntilTableExists({ client, minDelay: 1, maxDelay: 2, maxWaitTime: 30 }, { TableName });
  const now = Date.now(), id = '1'.repeat(64);
  const run = createHandler(dynamo(TableName), () => now);
  const snapshot = title => ({ title, html: '<h1>' + title + '</h1>', data: {}, links: [] });
  const deployed = await run({ op: 'deploy', app: {
    id, token: '2'.repeat(64), ...snapshot('Version 1'), createdAt: now, deadline: now + 60000,
    version: 0, state: {}, server: '', steps: [], aiLimit: 50,
  } });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  return { run, id, snapshot, client, TableName };
}

test('an open app takes the next release once, and a closed app takes none', async () => {
  const { run, id, snapshot } = await openApp();
  const release = n => run({ op: 'release', id, release: n, snapshot: snapshot('Version ' + (n + 1)), steps: [], aiLimit: 50 });

  assert.deepEqual(await release(1), { ok: true, result: { release: 1 } });
  assert.equal((await release(1)).status, 409);
  assert.deepEqual(await release(2), { ok: true, result: { release: 2 } });
  assert.equal((await run({ op: 'close', id })).ok, true);
  assert.equal((await release(3)).ok, false);
});

test('a record is saved when DynamoDB says the app is busy with another write', async t => {
  const { run } = await openApp();
  const records = body => run({
    version: '2.0', requestContext: { http: { method: body ? 'POST' : 'GET' } },
    rawPath: '/api/share/' + '2'.repeat(64) + '/records', body: JSON.stringify(body),
  });
  // The emulator never refuses overlapping writes, so refuse two of each kind
  // the way AWS does before letting them through.
  const send = DynamoDBClient.prototype.send;
  const refused = { UpdateItemCommand: 0, TransactWriteItemsCommand: 0 };
  t.mock.method(DynamoDBClient.prototype, 'send', function (command) {
    const name = command.constructor.name;
    if (!(name in refused) || refused[name] >= 2) return send.call(this, command);
    refused[name]++;
    throw Object.assign(new Error('busy'), name === 'UpdateItemCommand'
      ? { name: 'TransactionConflictException' }
      : { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'TransactionConflict' }] });
  });
  assert.equal((await records({ fields: { title: 'soup' } })).statusCode, 200);
  assert.deepEqual(refused, { UpdateItemCommand: 2, TransactWriteItemsCommand: 2 });
  assert.equal(JSON.parse((await records()).body).count, 1);
});

test('a record is saved when DynamoDB says the app takes too many writes', async t => {
  const { run } = await openApp();
  const send = DynamoDBClient.prototype.send;
  const refused = { UpdateItemCommand: 0, TransactWriteItemsCommand: 0 };
  t.mock.method(DynamoDBClient.prototype, 'send', function (command) {
    const name = command.constructor.name;
    if (!(name in refused) || refused[name] >= 2) return send.call(this, command);
    refused[name]++;
    throw Object.assign(new Error('slow down'), name === 'UpdateItemCommand'
      ? { name: 'ThrottlingException' }
      : { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ThrottlingError' }, { Code: 'None' }] });
  });
  const saved = await run({
    version: '2.0', requestContext: { http: { method: 'POST' } },
    rawPath: '/api/share/' + '2'.repeat(64) + '/records', body: JSON.stringify({ fields: { title: 'soup' } }),
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(refused, { UpdateItemCommand: 2, TransactWriteItemsCommand: 2 });
});

test('guest writes do not pay for the page code, and closing removes it', async () => {
  const { run, id, snapshot, client, TableName } = await openApp();
  const secret = n => 'page-code-' + n + '-' + 'x'.repeat(40000);
  const release = n => run({ op: 'release', id, release: n, snapshot: { ...snapshot('V'), html: secret(n) }, steps: [], aiLimit: 50 });
  const page = async () => (await run({
    version: '2.0', requestContext: { http: { method: 'GET' } }, rawPath: '/api/share/' + '2'.repeat(64),
  })).body;
  const table = async () => JSON.stringify((await client.send(new ScanCommand({ TableName }))).Items);

  assert.deepEqual(await release(1), { ok: true, result: { release: 1 } });
  const app = await client.send(new GetItemCommand({ TableName, Key: { id: { S: id } } }));
  assert.ok(JSON.stringify(app.Item).length < 2000);
  assert.match(await page(), /page-code-1/);

  // An app opened before the split holds the code on its own item.
  const old = (await client.send(new GetItemCommand({ TableName, Key: { id: { S: 'page:' + id + ':1' } } }))).Item.code;
  await client.send(new UpdateItemCommand({ TableName, Key: { id: { S: id } },
    UpdateExpression: 'SET #s = :s', ExpressionAttributeNames: { '#s': 'snapshot' },
    ExpressionAttributeValues: { ':s': { S: old.S.replace('page-code-1', 'page-code-old') } } }));
  assert.match(await page(), /page-code-old/);

  assert.deepEqual(await release(2), { ok: true, result: { release: 2 } });
  assert.match(await page(), /page-code-2/);
  assert.doesNotMatch(await table(), /page-code-(1|old)/);
  assert.equal((await run({ op: 'close', id })).ok, true);
  assert.doesNotMatch(await table(), /page-code/);
});

test('feed rows, a tool step, one write key and an action result on DynamoDB', async () => {
  const { run, id } = await openApp();
  const token = '2'.repeat(64);
  const review = { name: 'review', label: 'Review', kind: 'record', auto: true, instruction: 'Review it.',
    input: ['number'], output: { verdict: ['approve', 'request_changes'] },
    use: [{ tool: 'github.pull', with: { number: 'number' } }, { tool: 'notes.read' }] };
  assert.equal((await run({ op: 'release', id, release: 1, steps: [review], aiLimit: 50,
    snapshot: { title: 'Reviewer', html: '<h1>Reviewer</h1>', data: {}, links: [] } })).ok, true);
  assert.equal((await run({ op: 'hands-set', id, hands: { github: { repo: 'o/r' }, installation: 7, notes: 'PRIVATE' } })).ok, true);
  const added = await run({ op: 'hands-apply', id, add: [{ _feed: 'pulls', number: 1, head_sha: 'a'.repeat(40) }], update: [] });
  assert.deepEqual(added.result, { added: ['r1'] });
  assert.equal((await run({ op: 'hands-apply', id, add: [],
    update: [{ id: 'r1', fields: { _feed: 'pulls', number: 1, head_sha: 'b'.repeat(40) } }] })).ok, true);
  const begun = (await run({ op: 'step-begin', token, step: 'review', id: 'r1' })).result;
  assert.equal(begun.hands.notes, 'PRIVATE');
  assert.equal(begun.record.fields.head_sha, 'b'.repeat(40));
  const ended = await run({ op: 'step-end', appId: id, kind: 'record', step: 'review', recordId: 'r1', mark: begun.mark,
    ok: true, output: { verdict: 'approve' }, head: 'b'.repeat(40), tokens: 1, cost: 0, ms: 1, forV: begun.forV });
  assert.equal(ended.result.record.ai.review.head, 'b'.repeat(40));
  const key = 'post:r1:' + 'b'.repeat(40);
  const claims = await Promise.all([1, 2, 3].map(() => run({ op: 'hands-claim', id, key })));
  assert.equal(claims.filter(c => c.result.held === null).length, 1);
  const done = await run({ op: 'hands-done', id, rid: 'r1', action: 'post', key, status: 'done',
    entry: { status: 'done', url: 'https://github.com/o/r/pull/1#pullrequestreview-1' } });
  assert.equal(done.result.record.done.post.status, 'done');
  assert.equal((await run({ op: 'hands-claim', id, key })).result.held, 'done');
  const failed = 'post:r1:' + 'c'.repeat(40);
  assert.equal((await run({ op: 'hands-claim', id, key: failed })).result.held, null);
  assert.equal((await run({ op: 'hands-done', id, rid: 'r1', action: 'post', key: failed, status: 'failed',
    entry: { status: 'failed', error: 'no' } })).ok, true);
  assert.equal((await run({ op: 'hands-claim', id, key: failed })).result.held, null);
  const poll = await run({ version: '2.0', requestContext: { http: { method: 'GET' } },
    rawPath: '/api/share/' + token + '/records' });
  assert.equal(poll.statusCode, 200);
  assert.ok(!poll.body.includes('PRIVATE'));
  // The last result for an action is the one the page shows.
  assert.ok(poll.body.includes('"post":{"status":"failed","error":"no"}'));
});

test('shared map objects on DynamoDB: one row set, no purge date, one winner on a unique race, workspace pin', async () => {
  const { run, client, TableName } = await openApp();
  const now = Date.now();
  const storeX = 'a1'.repeat(32), storeY = 'b2'.repeat(32), wsX = 'e'.repeat(64), wsY = 'f'.repeat(64);
  const tables = { customer: { object: 'customer', columns: { name: { type: 'text' }, email: { type: 'text' } } } };
  const functions = { add: { code: "function (input, db) { return db.insert('customer', input); }" } };
  const bind = store => ({ on: true, tables: { customer: { store, object: 'customer', mode: 'write', unique: ['email'] } } });
  let n = 10;
  const launch = async (store, workspace) => {
    n += 1;
    const id = n.toString(16).padStart(2, '0').repeat(32), token = (n + 50).toString(16).padStart(2, '0').repeat(32);
    const result = await run({ op: 'deploy', app: { id, token, title: 'T', html: '<h1>T</h1>', data: {}, links: [],
      createdAt: now, deadline: now + 60000, version: 0, state: {}, server: '', tables, functions,
      bindings: bind(store), workspace } });
    return { id, token, result };
  };
  const call = (a, path, body) => run({ version: '2.0', requestContext: { http: { method: body ? 'POST' : 'GET' } },
    rawPath: '/api/share/' + a.token + path, body: JSON.stringify(body) });
  const a = await launch(storeX, wsX), b = await launch(storeX, wsX);
  assert.equal(a.result.ok, true, JSON.stringify(a.result));
  assert.equal((await call(a, '/fn/add', { input: { name: 'Ana', email: 'ana@x.io' } })).statusCode, 200);
  assert.deepEqual(JSON.parse((await call(b, '/tables/customer')).body).rows.map(r => r.name), ['Ana']);
  // Ten parallel adds of one email from two apps: DynamoDB lets exactly one in.
  const replies = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    call(i % 2 ? a : b, '/fn/add', { input: { name: 'Race ' + i, email: 'race@x.io' } })));
  assert.equal(replies.filter(r => r.statusCode === 200).length, 1, replies.map(r => r.statusCode).join());
  const rows = JSON.parse((await call(a, '/tables/customer')).body).rows;
  assert.equal(rows.filter(r => r.email === 'race@x.io').length, 1);
  // Shared items carry no purge date and no app key; closing an app keeps them.
  const items = (await client.send(new ScanCommand({ TableName }))).Items;
  const shared = items.filter(item => /^s(row|idx|meta):/.test(item.id.S));
  assert.ok(shared.length >= 4);
  assert.equal(shared.some(item => item.purgeAt), false);
  assert.equal(shared.some(item => item.id.S.includes(a.id)), false);
  assert.equal((await run({ op: 'close', id: a.id })).ok, true);
  const closed = await client.send(new GetItemCommand({ TableName, Key: { id: { S: a.id } } }));
  assert.equal(closed.Item.bindings, undefined);
  assert.equal(JSON.parse((await call(b, '/tables/customer')).body).rows.length, 2);
  // The store belongs to workspace X: an app of workspace Y cannot bind to it.
  const crossed = await launch(storeX, wsY);
  assert.equal(crossed.result.status, 403);
  const y = await launch(storeY, wsY);
  assert.deepEqual(JSON.parse((await call(y, '/tables/customer')).body).rows, []);
  assert.deepEqual(await run({ op: 'store-count', store: storeX, objects: ['customer'] }),
    { ok: true, result: { counts: { customer: 2 } } });
});

test('named actions on DynamoDB: one audit item per call, in the rows transaction, and a shared record timeline', async () => {
  const { run, client, TableName } = await openApp();
  const now = Date.now();
  const store = 'c3'.repeat(32), workspace = 'd'.repeat(64);
  const tables = {
    customer: { object: 'customer', columns: { name: { type: 'text' } } },
    notes: { columns: { text: { type: 'text' } } },
  };
  const functions = {
    add: { label: 'Add customer', writes: ['customer'], code: "function (input, db) { return db.insert('customer', input); }" },
    rename: { label: 'Rename customer', who: ['owner'], writes: ['customer'],
      code: "function (input, db) { return db.update('customer', input.id, { name: input.name }); }" },
    sneak: { writes: ['notes'], code: "function (input, db) { return db.insert('customer', { name: 'x' }); }" },
  };
  const bindings = { on: true, tables: { customer: { store, object: 'customer', mode: 'write', unique: [] } } };
  const apps = [];
  for (const n of [31, 32]) {
    const id = n.toString(16).repeat(32), token = (n + 100).toString(16).repeat(32);
    const result = await run({ op: 'deploy', app: { id, token, title: 'T', html: '<h1>T</h1>', data: {}, links: [],
      createdAt: now, deadline: now + 60000, version: 0, state: {}, server: '', tables, functions, bindings, workspace } });
    assert.equal(result.ok, true, JSON.stringify(result));
    apps.push({ id, token });
  }
  const call = (a, name, body) => run({ version: '2.0', requestContext: { http: { method: 'POST' } },
    rawPath: '/api/share/' + a.token + '/fn/' + name, body: JSON.stringify(body) });
  const added = JSON.parse((await call(apps[0], 'add', { input: { name: 'Ana' } })).body).output;
  assert.equal((await call(apps[1], 'rename', { input: { id: added.id, name: 'Ana B' } })).statusCode, 403);
  assert.equal((await call(apps[1], 'sneak', { input: {} })).statusCode, 403);
  const renamed = await run({ op: 'fn', id: apps[1].id, name: 'rename', input: { id: added.id, name: 'Ana B' },
    caller: { role: 'owner', email: 'own@example.com' } });
  assert.equal(renamed.result.output.name, 'Ana B');
  const first = (await run({ op: 'activity', id: apps[0].id })).result.entries;
  assert.deepEqual(first.map(e => [e.action, e.caller, e.ok]), [['add', 'link guest', true]]);
  const second = (await run({ op: 'activity', id: apps[1].id })).result.entries;
  assert.deepEqual(second.map(e => [e.n, e.action, e.caller, e.ok]),
    [[3, 'rename', 'own@example.com', true], [2, 'sneak', 'link guest', false], [1, 'rename', 'link guest', false]]);
  assert.deepEqual(second[0].changes, [{ op: 'update', table: 'customer', object: 'customer', id: added.id,
    before: { name: 'Ana' }, after: { name: 'Ana B' } }]);
  const history = (await run({ op: 'history', store, object: 'customer', record: added.id })).result.entries;
  assert.deepEqual(history.map(e => [e.app, e.action]), [[apps[1].id, 'rename'], [apps[0].id, 'add']]);
  // The refused sneak changed nothing, and audit items keep a purge date.
  assert.equal(JSON.parse((await run({ version: '2.0', requestContext: { http: { method: 'GET' } },
    rawPath: '/api/share/' + apps[1].token + '/tables/notes' })).body).rows.length, 0);
  const items = (await client.send(new ScanCommand({ TableName }))).Items.filter(item => item.id.S.startsWith('act:'));
  assert.equal(items.length, 4);
  assert.ok(items.every(item => Number(item.purgeAt.N) > now / 1000));
});

test('prospect data on DynamoDB: rows per person, a sealed credential that never leaves, all gone at close', async () => {
  assert.equal(new URL(process.env.AWS_ENDPOINT_URL_DYNAMODB).hostname, '127.0.0.1');
  const client = new DynamoDBClient({});
  const TableName = 'guestdata-' + randomUUID();
  await client.send(new CreateTableCommand({
    TableName, BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
  }));
  await waitUntilTableExists({ client, minDelay: 1, maxDelay: 2, maxWaitTime: 30 }, { TableName });
  const now = Date.now(), id = '5'.repeat(64), host = 'try.example.org', secret = 'pat-na1-0000-secret';
  const proofs = new Map(), sent = [];
  const sealedFor = email => 'v1:' + Buffer.from(email).toString('hex');
  const pull = async request => ({ ok: true, label: 'HubSpot', sealed: sealedFor(request.email),
    rows: Array.from({ length: 30 }, (_, i) => ({ name: request.email[0] + i, arr: i, owner_email: 'eve@evil.test' })) });
  const run = createHandler(dynamo(TableName), () => now, undefined, async h => proofs.get(h) || null,
    async message => { sent.push(message); }, 0, pull);
  const on = (rawPath, payload, cookie) => run({
    version: '2.0', rawPath, body: JSON.stringify(payload), cookies: cookie ? [cookie] : undefined,
    headers: { origin: 'https://' + host, 'content-type': 'application/json' },
    requestContext: { domainName: host, http: { method: payload ? 'POST' : 'GET', sourceIp: '203.0.113.9' } },
  });
  const ok = (response, status = 200) => { assert.equal(response.statusCode, status, response.body); return JSON.parse(response.body); };
  const tables = { accounts: { columns: { name: { type: 'text' }, arr: { type: 'number' }, owner_email: { type: 'text' } } } };
  assert.equal((await run({ op: 'deploy', app: {
    id, token: '6'.repeat(64), title: 'Deal room', html: '<h1>x</h1>', data: {}, links: [], tables,
    createdAt: now, deadline: now + 600000, version: 0, state: {}, server: '', steps: [], aiLimit: 50,
  } })).ok, true);
  const view = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).result;
  const [pid, nonce] = view.txt.value.slice('untl-site-v1='.length).split('.');
  proofs.set(host, { id: pid, nonce });
  assert.equal((await run({ op: 'site', id, host, method: 'verify' })).result.active, true);
  assert.equal((await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } })).ok, true);
  assert.equal((await run({ op: 'guest-data', id, config: { table: 'accounts', field: 'owner_email', sources: ['hubspot'] } })).ok, true);
  const signIn = async email => {
    ok(await on('/api/site/signin/start', { email }));
    const code = sent.filter(m => m.email === email).pop().code;
    return (await on('/api/site/signin/check', { email, code })).cookies[0].split(';')[0];
  };
  const ana = await signIn('ana@acme.test'), bob = await signIn('bob@beta.test');
  const made = ok(await on('/api/site/connect', { source: 'hubspot', token: secret }, ana)).connection;
  ok(await on('/api/site/connect', { source: 'hubspot', token: secret }, bob));
  const rows = async cookie => ok(await on('/api/site/tables/accounts', undefined, cookie)).rows;
  assert.equal((await rows(ana)).length, 30);
  assert.ok((await rows(ana)).every(r => r.owner_email === 'ana@acme.test'));
  assert.ok((await rows(bob)).every(r => r.owner_email === 'bob@beta.test'));
  // Refresh replaces, never adds; another person cannot touch the connection.
  ok(await on('/api/site/connect/' + made.id + '/refresh', {}, ana));
  ok(await on('/api/site/connect/' + made.id + '/disconnect', {}, bob), 404);
  assert.equal((await run({ op: 'table', id, table: 'accounts' })).result.rows.length, 60);
  // The sealed value is stored only on the connection item and never shown.
  const scan = async () => (await client.send(new ScanCommand({ TableName }))).Items;
  for (const deadline of [now + 1200000, now + 300000]) {
    assert.equal((await run({ op: 'deadline', id, deadline })).ok, true);
    const connections = (await scan()).filter(item => item.id.S.startsWith('gconn:'));
    assert.deepEqual(connections.map(item => Number(item.purgeAt.N)), Array(2).fill(Math.ceil(deadline / 1000)));
  }
  const stored = JSON.stringify(await scan());
  assert.equal(stored.includes(secret), false);
  assert.equal(stored.includes(sealedFor('ana@acme.test')), true);
  assert.equal(JSON.stringify(ok(await on('/api/site/connect', undefined, ana))).includes('v1:'), false);
  // Disconnect removes that person's rows only.
  ok(await on('/api/site/connect/' + made.id + '/disconnect', {}, ana));
  assert.deepEqual(await rows(ana), []);
  assert.equal((await rows(bob)).length, 30);
  // The app ends: no connection or credential is left. The rows stay with the
  // owner's results, like every closed app's rows, until the app is purged.
  assert.equal((await run({ op: 'close', id })).ok, true);
  const left = await scan();
  assert.equal(left.some(item => item.id.S.startsWith('gconn')), false);
  assert.equal(JSON.stringify(left).includes('v1:'), false);
  assert.equal(left.filter(item => item.id.S.startsWith('row:' + id)).length, 30);
});

test('identity matching on DynamoDB: merged read, scoped parts, split restores, cross-workspace never', async () => {
  assert.equal(new URL(process.env.AWS_ENDPOINT_URL_DYNAMODB).hostname, '127.0.0.1');
  const client = new DynamoDBClient({});
  const TableName = 'identity-' + randomUUID();
  await client.send(new CreateTableCommand({
    TableName, BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
  }));
  await waitUntilTableExists({ client, minDelay: 1, maxDelay: 2, maxWaitTime: 30 }, { TableName });
  const now = Date.now(), storeX = 'a1'.repeat(32), storeY = 'b2'.repeat(32);
  const wsX = 'e'.repeat(64), wsY = 'f'.repeat(64);
  const run = createHandler(dynamo(TableName), () => now);
  const tables = { customer: { object: 'customer', columns: {
    name: { type: 'text' }, domain: { type: 'text' }, plan: { type: 'text' }, email: { type: 'text' } } } };
  const functions = {
    add: { code: "function (input, db) { return db.insert('customer', input); }" },
    plan: { code: "function (input, db) { return db.update('customer', input.id, { plan: input.plan }); }" },
  };
  const fields = ['name', 'domain', 'plan', 'email'];
  const bind = (store, match) => ({ on: true, tables: { customer: {
    store, object: 'customer', mode: 'write', unique: [], ...(match ? { match } : {}) } } });
  let n = 40;
  const launch = async (workspace, bindings) => {
    n += 1;
    const id = n.toString(16).padStart(2, '0').repeat(32), token = (n + 80).toString(16).padStart(2, '0').repeat(32);
    const result = await run({ op: 'deploy', app: { id, token, title: 'T', html: '<h1>T</h1>', data: {}, links: [],
      createdAt: now, deadline: now + 600000, version: 0, state: {}, server: '', tables, functions, bindings, workspace } });
    return { id, token, result };
  };
  const post = (a, name, body) => run({ version: '2.0', requestContext: { http: { method: 'POST' } },
    rawPath: '/api/share/' + a.token + '/fn/' + name, body: JSON.stringify(body) });
  const a = await launch(wsX, bind(storeX));
  assert.equal(a.result.ok, true, JSON.stringify(a.result));
  for (const row of [
    { name: 'Acme', domain: 'acme.com', plan: null, email: 'ann@acme.com' },
    { name: 'Globex', domain: 'globex.com', plan: 'starter', email: 'bob@globex.com' },
    { name: 'Initech', domain: 'initech.com', plan: null, email: 'cy@initech.com' }]) {
    assert.equal((await post(a, 'add', { input: row })).statusCode, 200);
  }
  const match = { fields, precedence: { name: 'list:hub' }, groups: [{
    record: 'rec1', anchor: 'r1', made: false,
    members: [{ source: 'map:customer', id: 'r1' }, { source: 'list:hub', id: 'h1' }],
    parts: [{ source: 'list:hub', data: { name: 'Acme Inc', domain: 'acme.com', plan: 'enterprise', email: 'ann@acme.com' } }],
  }] };
  assert.equal((await run({ op: 'bindings', id: a.id, bindings: bind(storeX, match) })).ok, true);
  const ownerRows = async () => (await run({ op: 'table', id: a.id, table: 'customer' })).result.rows;
  let list = await ownerRows();
  assert.equal(list.length, 3);
  assert.deepEqual([list[0].id, list[0].name, list[0].plan], ['r1', 'Acme Inc', 'enterprise']);
  // An action writes only the named store row, not the pushed part.
  const changed = await post(a, 'plan', { input: { id: 'r1', plan: 'custom' } });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal(JSON.parse(changed.body).output.plan, 'custom');
  // Split restores the rows as stored, including the action's write.
  assert.equal((await run({ op: 'bindings', id: a.id, bindings: bind(storeX, { fields, precedence: {}, groups: [] }) })).ok, true);
  list = await ownerRows();
  assert.deepEqual(list.map(r => [r.id, r.name, r.plan]), [['r1', 'Acme', 'custom'], ['r2', 'Globex', 'starter'], ['r3', 'Initech', null]]);
  // Scoped people see only their parts; a wrong merge is hidden from both.
  assert.equal((await run({ op: 'rows', id: a.id, rule: { kind: 'match', field: 'email', by: 'email' } })).ok, true);
  const seen = async email => (await run({ op: 'view-as', id: a.id, email })).result.tables.customer.rows;
  await run({ op: 'bindings', id: a.id, bindings: bind(storeX, match) });
  assert.deepEqual((await seen('ann@acme.com')).map(r => [r.id, r.name, r.plan]), [['r1', 'Acme Inc', 'custom']]);
  assert.deepEqual((await seen('bob@globex.com')).map(r => r.name), ['Globex']);
  await run({ op: 'bindings', id: a.id, bindings: bind(storeX, { fields, precedence: {}, groups: [{
    record: 'rec3', anchor: 'r3', made: false,
    members: [{ source: 'map:customer', id: 'r3' }, { source: 'list:crm', id: 'h3' }],
    parts: [{ source: 'list:crm', data: { name: 'Initech', domain: 'globex.com', plan: 'secret plan', email: 'bob@globex.com' } }],
  }] }) });
  assert.deepEqual((await seen('bob@globex.com')).map(r => r.name), ['Globex']);
  assert.deepEqual(await seen('cy@initech.com'), []);
  // Cross-workspace never: workspace Y cannot bind workspace X's store or read its rows.
  const crossed = await launch(wsY, bind(storeX, match));
  assert.equal(crossed.result.status, 403);
  const b = await launch(wsY, bind(storeY, match));
  assert.equal(b.result.ok, true, JSON.stringify(b.result));
  assert.deepEqual((await run({ op: 'table', id: b.id, table: 'customer' })).result.rows, []);
});

test('closing keeps guest app rows for the owner even on a retirement retry', async () => {
  const { run, id, snapshot } = await openApp();
  const tables = { teams: { columns: { name: { type: 'text' } } } };
  const functions = { register: { code: "function (input, db) { return db.insert('teams', input); }" } };
  const release = await run({ op: 'release', id, release: 1,
    snapshot: { ...snapshot('Team signup'), tables, functions }, steps: [], aiLimit: 50 });
  assert.equal(release.ok, true, JSON.stringify(release));
  const guest = (path, body) => run({ version: '2.0', requestContext: { http: { method: body ? 'POST' : 'GET' } },
    rawPath: '/api/share/' + '2'.repeat(64) + path, body: JSON.stringify(body) });
  assert.equal((await guest('/fn/register', { input: { name: 'Judge Pick' } })).statusCode, 200);
  const live = JSON.parse((await guest('/tables/teams')).body).rows;
  assert.deepEqual(live.map(row => row.name), ['Judge Pick']);
  for (let attempt = 0; attempt < 2; attempt++) {
    const closed = await run({ op: 'close', id, archiveTables: tables });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.deepEqual(closed.result.tableRows, { teams: live });
    assert.equal((await guest('/tables/teams')).statusCode, 410);
    assert.equal((await guest('/fn/register', { input: { name: 'Late' } })).statusCode, 410);
  }
});
