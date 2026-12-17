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
