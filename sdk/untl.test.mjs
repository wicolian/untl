import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { sync } from './untl.mjs';

const feedback = {
  id: 'delivery-1',
  appId: 'trial',
  appTitle: 'Sales trial',
  table: 'notes',
  rows: [{ id: 'deal-1', note: 'Call tomorrow' }],
  approvedAt: 1780000000000,
};

async function operator(t, reply) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    reply(request, JSON.parse(body), response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const source = {
  token: 'synthetic',
  fields: ['id', 'stage'],
  read: () => [{ id: 'deal-1', stage: 'demo', private: 'omit' }],
};
const result = { version: 1, updatedAt: 1780000000001, feedback: [feedback] };

test('sends only the selected snapshot and acknowledges after a successful write', async (t) => {
  const events = [];
  const origin = await operator(t, (request, body, response) => {
    assert.equal(request.url, '/api/products/sync');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer synthetic');
    assert.equal(request.headers.cookie, undefined);
    events.push(body);
    response.end(JSON.stringify(body.acknowledged.length ? { ...result, feedback: [] } : result));
  });
  const config = { ...source, origin };
  await assert.rejects(
    sync({
      ...config,
      writeFeedback() {
        throw Error('offline');
      },
    }),
    /offline/,
  );
  await sync({ ...config, writeFeedback: (delivery) => events.push(delivery) });
  const snapshot = {
    revision: events[0].revision,
    rows: [{ id: 'deal-1', stage: 'demo' }],
    acknowledged: [],
  };
  assert.match(snapshot.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(events, [
    snapshot,
    snapshot,
    feedback,
    { ...snapshot, acknowledged: ['delivery-1'] },
  ]);
});

test('invalid snapshots and insecure origins fail before any request, redirects are refused', async (t) => {
  let calls = 0;
  const origin = await operator(t, (_, body, response) => {
    calls++;
    response.writeHead(307, { Location: origin + '/elsewhere' }).end();
  });
  const config = { ...source, origin, writeFeedback() {} };
  for (const invalid of ['http://example.com', 'https://me:pw@example.com', origin + '/path']) {
    await assert.rejects(sync({ ...config, origin: invalid }), /origin/);
  }
  for (const rows of [
    [{ id: 1 }],
    [{ id: 1, stage: {} }],
    Array(501).fill({ id: 1, stage: 'trial' }),
  ]) {
    await assert.rejects(sync({ ...config, read: () => rows }), /field|row/);
  }
  assert.equal(calls, 0);
  await assert.rejects(sync(config));
  assert.equal(calls, 1);
});

test('an invalid approval prevents delivery of the whole batch', async (t) => {
  const origin = await operator(t, (_, body, response) => {
    response.end(
      JSON.stringify({
        ...result,
        feedback: [feedback, { ...feedback, id: 'second', approvedAt: null }],
      }),
    );
  });
  let writes = 0;
  await assert.rejects(
    sync({
      ...source,
      origin,
      writeFeedback() {
        writes++;
      },
    }),
    /feedback/,
  );
  assert.equal(writes, 0);
});

test('a partial batch acknowledges only the committed prefix', async (t) => {
  const receipts = [];
  const origin = await operator(t, (_, body, response) => {
    receipts.push(body.acknowledged);
    const next = { ...feedback, id: 'delivery-2' };
    response.end(
      JSON.stringify({ ...result, feedback: body.acknowledged.length ? [next] : [feedback, next] }),
    );
  });
  await assert.rejects(
    sync({
      ...source,
      origin,
      async writeFeedback(item) {
        if (item.id === 'delivery-2') throw Error('failed second commit');
      },
    }),
    /failed second commit/,
  );
  assert.deepEqual(receipts, [[], ['delivery-1']]);
});

test('answers a live request with the allowed query, row budget and measured run time', async (t) => {
  const bodies = [];
  let queried = null;
  const origin = await operator(t, (_, body, response) => {
    bodies.push(body);
    if (body.live?.length) {
      response.end(JSON.stringify({ version: 2, updatedAt: 1780000000002, feedback: [] }));
    } else {
      response.end(
        JSON.stringify({
          ...result,
          feedback: [],
          live: [
            {
              id: 'req-1',
              query: 'Sales opportunities',
              params: { stage: 'demo' },
              rowBudget: 1,
              deadline: 1780000009999,
            },
          ],
        }),
      );
    }
  });
  const out = await sync({
    ...source,
    origin,
    writeFeedback() {},
    query: async (name, params, opts) => {
      queried = { name, params, opts };
      return [
        { id: 'deal-1', stage: 'demo', extra: 'drop' },
        { id: 'deal-2', stage: 'demo' },
      ];
    },
  });
  assert.deepEqual(queried, {
    name: 'Sales opportunities',
    params: { stage: 'demo' },
    opts: { rowBudget: 1 },
  });
  assert.deepEqual(
    bodies[1].live.map((item) => ({ id: item.id, rows: item.rows })),
    [{ id: 'req-1', rows: [{ id: 'deal-1', stage: 'demo' }] }],
  );
  assert.equal(typeof bodies[1].live[0].durationMs, 'number');
  assert.equal(out.liveAnswered, 1);
});
