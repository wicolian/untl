import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { serve } from './untl.mjs';

async function exchange(messages) {
  const replies = [];
  await serve(
    Readable.from(
      messages.map((x) => JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n'),
    ),
    {
      write: (line) => replies.push(JSON.parse(line)),
    },
  );
  return replies;
}
const call = (id, action, args) => ({
  id,
  method: 'tools/call',
  params: { name: 'untl_' + action, arguments: args },
});

test('the stdio contract routes stand-in calls without forwarding credentials to an untrusted URL or a tool result', async (t) => {
  const key = 'synthetic-local-test';
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_OPERATOR_URL: 'https://operator.example',
    UNTL_AGENT_TOKEN: key,
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    requests.push([url, request]);
    return Response.json(
      request.method === 'GET' ? { items: [] } : { id: 's1', name: key },
    );
  });
  const event = {
    eventId: 'run-1',
    summary: 'Review',
    outcome: 'Done',
    costMicros: 10,
    inputTokens: 15,
    outputTokens: 0,
    matched: false,
  };
  const replies = await exchange([
    { id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { method: 'notifications/initialized' },
    { id: 1, method: 'tools/list' },
    call(2, 'create', {
      name: 'Cover',
      gap: 'Review',
      slot: 'reviews',
      goal: 0,
      deadline: Date.now() + 3600000,
    }),
    call(3, 'record', { id: 's1', ...event }),
    call(4, 'events', { id: 's1' }),
    call(5, 'retire', { id: 's1' }),
    call(6, 'restart', { id: 's1', deadline: Date.now() + 7200000 }),
    call(7, 'list', {}),
    call(8, 'events', { id: '../session' }),
  ]);
  assert.equal(replies.length, 9);
  assert.equal(replies[1].result.tools.length, 6);
  assert.equal(replies[8].result.isError, true);
  assert.equal(JSON.stringify(replies).includes(key), false);
  assert.deepEqual(
    requests.map(([u, r]) => [r.method, new URL(u).pathname]),
    [
      ['POST', '/api/standins'],
      ['POST', '/api/standins/s1/events'],
      ['GET', '/api/standins/s1/events'],
      ['POST', '/api/standins/s1/retire'],
      ['POST', '/api/standins/s1/restart'],
      ['GET', '/api/standins'],
    ],
  );
  assert.deepEqual(JSON.parse(requests[1][1].body), event);
  for (const [url, request] of requests) {
    assert.equal(new URL(url).origin, 'https://operator.example');
    assert.equal(request.headers.Authorization, 'Bearer ' + key);
    assert.equal(request.redirect, 'error');
    assert.equal(request.body?.includes(key) ?? false, false);
  }
  process.env.UNTL_OPERATOR_URL = 'http://outside.example';
  const [bad] = await exchange([call(1, 'list', {})]);
  assert.equal(bad.result.isError, true);
  assert.equal(requests.length, 6);
});

test('coordinated clients send claim receipts separately from the recorded outcome', async (t) => {
  const before = process.env;
  process.env = {
    ...before,
    UNTL_AGENT_TOKEN: 'synthetic',
    UNTL_OPERATOR_URL: 'https://operator.example',
  };
  t.after(() => {
    process.env = before;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([
      new URL(url).pathname,
      options.body ? JSON.parse(options.body) : undefined,
    ]);
    return Response.json(
      options.method === 'GET' ? { items: [] } : { id: 's1' },
    );
  });
  const event = {
    eventId: 'pr-4',
    summary: 'Read patch',
    outcome: 'Checked',
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
  };
  const messages = [
    { id: 1, method: 'tools/list' },
    call(2, 'enqueue', {
      id: 's1',
      eventId: 'pr-4',
      instruction: 'Read patch',
    }),
    call(3, 'inbox', { id: 's1' }),
    call(4, 'claim', { id: 's1', eventId: 'pr-4', worker: 'A' }),
    call(5, 'complete', { id: 's1', claimId: 'lease', ...event }),
    call(6, 'complete', { id: 's1', ...event }),
  ];
  const result = [];
  await serve(
    Readable.from(
      messages.map((m) => JSON.stringify({ ...m, jsonrpc: '2.0' }) + '\n'),
    ),
    { write: (s) => result.push(JSON.parse(s)) },
    { inbox: true },
  );
  assert(result[0].result.tools.some((t) => t.name === 'untl_claim'));
  assert.deepEqual(
    requests.map((r) => r[0]),
    ['inbox', 'inbox', 'claim', 'complete'].map((p) => '/api/standins/s1/' + p),
  );
  assert.deepEqual(requests[3][1], { claimId: 'lease', event });
  assert.equal(result.at(-1).result.isError, true);
});

test('journal tools require explicit opt-in and preserve exact attempt and sequence on the wire', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_AGENT_TOKEN: 'fixture-agent-token',
    UNTL_OPERATOR_URL: 'https://example.test',
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    requests.push([new URL(url).pathname, JSON.parse(req.body)]);
    return Response.json({ id: 'r1', phase: 'verify' });
  });
  const candidate = {
    id: 'r1',
    eventId: 'job',
    claimId: 'claim',
    sequence: 1,
    kind: 'plan',
    digest: 'a'.repeat(64),
  };
  const lines = [
    call(1, 'checkpoint', candidate),
    call(2, 'checkpoint', { ...candidate, kind: 'sheet_receipt' }),
    call(3, 'resume', { id: 'r1', eventId: 'job' }),
  ];
  const normal = await exchange(lines);
  assert.ok(normal.every((reply) => reply.error));
  const replies = [];
  await serve(
    Readable.from(
      lines.map((v) => JSON.stringify({ jsonrpc: '2.0', ...v }) + '\n'),
    ),
    { write: (line) => replies.push(JSON.parse(line)) },
    { journal: true },
  );
  assert.equal(replies[1].result.isError, true);
  assert.deepEqual(requests, [
    [
      '/api/standins/r1/checkpoint',
      {
        eventId: 'job',
        claimId: 'claim',
        sequence: 1,
        fact: { kind: 'plan', digest: candidate.digest },
      },
    ],
    ['/api/standins/r1/resume', { eventId: 'job' }],
  ]);
});
