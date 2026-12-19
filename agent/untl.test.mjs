import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { serve, watch } from './untl.mjs';

async function exchange(messages, options) {
  const replies = [];
  await serve(
    Readable.from(
      messages.map((x) => JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n'),
    ),
    {
      write: (line) => replies.push(JSON.parse(line)),
    },
    options,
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

test('studio mode adds app drafting tools without launch or admin tools', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_AGENT_TOKEN: 'fixture-draft-token',
    UNTL_OPERATOR_URL: 'https://operator.example',
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const path = new URL(url).pathname;
    requests.push([request.method, path, request.body ? JSON.parse(request.body) : undefined]);
    if (request.method === 'POST') return Response.json({ id: 'd1', title: 'Timer' });
    if (path === '/api/agent/apps') return Response.json({ items: [] });
    if (path.startsWith('/api/agent/drafts/'))
      return Response.json({ id: 'd1', title: 'Timer', html: '<!doctype html></html>' });
    return Response.json({ id: 'a1', state: { votes: [] } });
  });
  const dataset = 'a'.repeat(64);
  const replies = await exchange(
    [
      { id: 1, method: 'tools/list' },
      call(2, 'draft', {
        prompt: 'Build a writing timer',
        selection: [{ id: dataset, fields: ['title'] }],
      }),
      call(3, 'draft_read', { id: 'd1' }),
      call(4, 'apps', {}),
      call(5, 'app_results', { id: 'a1' }),
      call(6, 'draft', { prompt: 'x'.repeat(4001) }),
      call(7, 'draft', {
        prompt: 'Build a timer',
        selection: Array.from({ length: 9 }, () => ({ id: dataset, fields: ['title'] })),
      }),
      call(8, 'draft', {
        prompt: 'Build a timer',
        selection: [{ id: dataset, fields: ['title'], extra: true }],
      }),
      call(9, 'draft', { prompt: 'Build a timer', launch: true }),
    ],
    { studio: true },
  );
  const names = replies[0].result.tools.map((tool) => tool.name);
  assert.equal(names.length, 10);
  for (const name of ['untl_draft', 'untl_draft_read', 'untl_apps', 'untl_app_results'])
    assert.ok(names.includes(name));
  for (const name of ['untl_launch', 'untl_close', 'untl_delete', 'untl_share'])
    assert.ok(!names.includes(name));
  assert.equal(replies[1].result.isError, undefined);
  assert.deepEqual(
    requests.map(([method, path]) => [method, path]),
    [
      ['POST', '/api/agent/apps'],
      ['GET', '/api/agent/drafts/d1'],
      ['GET', '/api/agent/apps'],
      ['GET', '/api/agent/apps/a1/results'],
    ],
  );
  const firstDraft = requests[0][2];
  assert.equal(firstDraft.prompt, 'Build a writing timer');
  assert.deepEqual(firstDraft.selection, [{ id: dataset, fields: ['title'] }]);
  assert.match(
    firstDraft.requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  for (const [method, , body] of requests) {
    if (method === 'POST') assert.equal(body.selection.length <= 8, true);
  }
  for (const reply of replies.slice(5)) assert.equal(reply.result.isError, true);
  assert.equal(JSON.stringify(replies).includes('fixture-draft-token'), false);
  const plain = await exchange([{ id: 1, method: 'tools/list' }]);
  assert.equal(plain[0].result.tools.length, 6);
  const journal = await exchange([{ id: 1, method: 'tools/list' }], { journal: true });
  const journalNames = journal[0].result.tools.map((tool) => tool.name);
  assert.ok(!journalNames.includes('untl_draft'));
  assert.ok(journalNames.includes('untl_checkpoint'));
});

test('draft calls send one request id in the body', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_AGENT_TOKEN: 'fixture-request-token',
    UNTL_OPERATOR_URL: 'https://operator.example',
  };
  t.after(() => {
    process.env = previous;
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    calls.push({
      path: new URL(url).pathname,
      body: JSON.parse(request.body),
      headerId: request.headers['X-Untl-Request-Id'],
    });
    return Response.json({ id: 'd1', title: 'Timer' });
  });
  const replies = await exchange(
    [
      call(1, 'draft', { prompt: 'Build a timer' }),
      call(2, 'draft', { prompt: 'Build a timer', requestId: 'retry-123' }),
      call(3, 'draft', { prompt: 'Build a timer', requestId: 'bad id!' }),
    ],
    { studio: true },
  );
  assert.equal(replies[0].result.isError, undefined);
  assert.equal(replies[1].result.isError, undefined);
  assert.equal(replies[2].result.isError, true);
  assert.equal(calls.length, 2);
  assert.match(
    calls[0].body.requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.equal(calls[1].body.requestId, 'retry-123');
  for (const request of calls) {
    assert.equal(request.path, '/api/agent/apps');
    assert.equal(request.body.prompt, 'Build a timer');
    assert.equal(request.headerId, undefined);
  }
});
test('a job exposes only its phase and exports a recipe without private data', async (t) => {
  const token = 'untl_job_' + 'a'.repeat(64);
  const previous = process.env;
  process.env = { ...previous, UNTL_JOB_TOKEN: token, UNTL_OPERATOR_URL: 'http://127.0.0.1:4317' };
  t.after(() => { process.env = previous; });
  const state = {
    id: 'private-id', allowResults: false, draft: '<html>private-source</html>',
    secret: token, rows: [{ name: 'private-name' }], dataset: 'private-data',
    link: 'https://example.test/a/personal-link',
  };
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:4317/api/job');
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    return Response.json(state);
  });
  const list = { id: 1, method: 'tools/list' };
  delete process.env.UNTL_OPERATOR_URL;
  const [missingOrigin] = await exchange([list], {job:true});
  assert.match(missingOrigin.error.message, /UNTL_OPERATOR_URL/);
  assert.equal(global.fetch.mock.callCount(), 0);
  process.env.UNTL_OPERATOR_URL = 'http://127.0.0.1:4317';
  const [before, exported, denied] = await exchange([list, call(2, 'job_export', {}), call(3, 'job_results', {})], {job:true});
  assert.deepEqual(before.result.tools.map(t=>t.name), ['untl_job_plan','untl_job_preview','untl_job_request_approval','untl_job_export']);
  assert.deepEqual(JSON.parse(exported.result.content[0].text), {
    format:'untl/job-v1',steps:['plan','preview','request_approval','owner_launch','request_stop','owner_stop'],
  });
  assert.equal(denied.error.code, -32602);
  state.launch = { id: 'private-run' };
  const [active] = await exchange([list], {job:true});
  assert.deepEqual(active.result.tools.map(t=>t.name), ['untl_job_plan','untl_job_stop','untl_job_export']);
  state.allowResults = true;
  state.stop = { id: 'private-run' };
  const [closed] = await exchange([list], {job:true});
  assert.deepEqual(closed.result.tools.map(t=>t.name), ['untl_job_plan','untl_job_results','untl_job_export']);
});

test('watch passes the event and claim to the command only through the environment', async (t) => {
  const key = 'synthetic-watch-token';
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_OPERATOR_URL: 'http://127.0.0.1:4317',
    UNTL_AGENT_TOKEN: key,
  };
  t.after(() => {
    process.env = previous;
  });
  let calls = 0;
  const requests = [];
  t.mock.method(global, 'fetch', async (url, request) => {
    calls++;
    requests.push([url, JSON.parse(request.body)]);
    if (calls === 1)
      return Response.json({
        id: 's1',
        eventId: 'ev-' + key,
        claimId: 'claim-secret-1',
        expiresAt: Date.now() + 60000,
      });
    return Response.json({ id: 's1', idle: true, retryAfterMs: 60000 });
  });
  const controller = new AbortController();
  const started = [];
  const lines = [];
  const code = await watch('s1', ['worker.sh', 'arg1'], {
    signal: controller.signal,
    log: (line) => lines.push(line),
    spawn: (file, args, options) => {
      started.push([file, args, options]);
      const listeners = {};
      controller.abort();
      setImmediate(() => listeners.exit?.(0, null));
      return {
        on: (event, fn) => {
          listeners[event] = fn;
        },
        kill: () => {},
      };
    },
  });
  assert.equal(code, 0);
  assert.equal(started.length, 1);
  assert.equal(started[0][0], 'worker.sh');
  assert.deepEqual(started[0][1], ['arg1']);
  assert.equal(started[0][2].shell, false);
  assert.match(started[0][2].env.UNTL_EVENT_ID, /^ev-/);
  assert.equal(started[0][2].env.UNTL_EVENT_ID.includes(key), false);
  assert.equal(started[0][2].env.UNTL_CLAIM_ID, 'claim-secret-1');
  assert.equal(requests[0][0], 'http://127.0.0.1:4317/api/standins/s1/next');
  assert.deepEqual(requests[0][1], { worker: 'watch' });
  assert.equal(lines.join('\n').includes(key), false);
  assert.equal(lines.join('\n').includes('claim-secret-1'), false);
});

test('map mode exposes the four map and action tools and sends only schema fields', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_AGENT_TOKEN: 'fixture-map-token',
    UNTL_OPERATOR_URL: 'https://operator.example',
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const path = new URL(url).pathname;
    requests.push([request.method, path, request.body ? JSON.parse(request.body) : undefined]);
    if (path === '/api/agent/map/describe')
      return Response.json({ objects: [], links: [], sentences: ['Accounts has id.'] });
    if (path === '/api/agent/map/query')
      return Response.json({ object: 'map/accounts', rows: [{ id: 'r1' }], count: 1 });
    if (path === '/api/agent/actions') return Response.json({ items: [] });
    if (path === '/api/agent/actions/call') {
      const body = JSON.parse(request.body);
      if (body.action.startsWith('b'.repeat(64)))
        return Response.json({ error: 'This agent token is not allowed to call this action.' }, { status: 403 });
      return Response.json({ id: 'c1', pending: true, confirm: 'Run it?' });
    }
    if (path === '/api/agent/map/describe' && request.headers.Authorization !== 'Bearer fixture-map-token')
      return Response.json({ error: 'no' }, { status: 401 });
    return Response.json({ error: 'This agent token is not allowed to call this action.' }, { status: 403 });
  });
  const mapCall = (id, name, args) => ({
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const replies = await exchange(
    [
      { id: 1, method: 'tools/list' },
      mapCall(2, 'untl.map.describe', {}),
      mapCall(3, 'untl.map.query', { object: 'map/accounts', where: { tier: 'gold' }, limit: 10 }),
      mapCall(4, 'untl.actions.list', {}),
      mapCall(5, 'untl.actions.call', { action: 'a'.repeat(64) + '/refund', input: { id: 'r1' }, reason: 'Ticket 42' }),
      mapCall(6, 'untl.map.query', { object: 'map/accounts', extra: true }),
      mapCall(7, 'untl.actions.call', { action: 'bad action', input: {} }),
      mapCall(8, 'untl.actions.call', { action: 'b'.repeat(64) + '/delete', input: {} }),
    ],
    { map: true },
  );
  assert.deepEqual(
    replies[0].result.tools.map((tool) => tool.name),
    ['untl.map.describe', 'untl.map.query', 'untl.actions.list', 'untl.actions.call'],
  );
  assert.equal(replies[1].result.isError, undefined);
  assert.equal(replies[2].result.isError, undefined);
  assert.equal(replies[3].result.isError, undefined);
  assert.equal(replies[4].result.isError, undefined);
  assert.deepEqual(
    requests.map(([method, path]) => [method, path]),
    [
      ['GET', '/api/agent/map/describe'],
      ['POST', '/api/agent/map/query'],
      ['GET', '/api/agent/actions'],
      ['POST', '/api/agent/actions/call'],
      ['POST', '/api/agent/actions/call'],
    ],
  );
  assert.deepEqual(requests[1][2], { object: 'map/accounts', where: { tier: 'gold' }, limit: 10 });
  assert.deepEqual(requests[3][2], {
    action: 'a'.repeat(64) + '/refund',
    input: { id: 'r1' },
    reason: 'Ticket 42',
  });
  // The refused action keeps the server's plain message.
  assert.equal(replies[7].result.isError, true);
  assert.match(replies[7].result.content[0].text, /not allowed to call this action/);
  // Schema violations never reach the network.
  for (const reply of [replies[5], replies[6]]) assert.equal(reply.result.isError, true);
  assert.equal(JSON.stringify(replies).includes('fixture-map-token'), false);
  const plain = await exchange([{ id: 1, method: 'tools/list' }]);
  assert.equal(plain[0].result.tools.length, 6);
  assert.ok(!plain[0].result.tools.some((tool) => tool.name === 'untl.map.describe'));
});
