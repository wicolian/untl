'use strict';
// Release against a real DynamoDB engine. test.cjs uses the memory store, so it
// cannot see a condition that only DynamoDB rejects. Run it on loopback only:
//   aws-emulator -p 9297 -t off -a off
//   AWS_ENDPOINT_URL_DYNAMODB=https://127.0.0.1:9297 AWS_ACCESS_KEY_ID=emulator \
//   AWS_SECRET_ACCESS_KEY=emulator AWS_REGION=us-east-1 \
//   NODE_EXTRA_CA_CERTS=<ca.pem the emulator prints> node --test verify-dynamo.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DynamoDBClient, CreateTableCommand, waitUntilTableExists } = require('@aws-sdk/client-dynamodb');
const { dynamo } = require('./dynamo');
const { createHandler } = require('./index');

test('an open app takes the next release once, and a closed app takes none', async () => {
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
  const release = n => run({ op: 'release', id, release: n, snapshot: snapshot('Version ' + (n + 1)), steps: [], aiLimit: 50 });
  const deployed = await run({ op: 'deploy', app: {
    id, token: '2'.repeat(64), ...snapshot('Version 1'), createdAt: now, deadline: now + 60000,
    version: 0, state: {}, server: '', steps: [], aiLimit: 50,
  } });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));

  assert.deepEqual(await release(1), { ok: true, result: { release: 1 } });
  assert.equal((await release(1)).status, 409);
  assert.deepEqual(await release(2), { ok: true, result: { release: 2 } });
  assert.equal((await run({ op: 'close', id })).ok, true);
  assert.equal((await release(3)).ok, false);
});
