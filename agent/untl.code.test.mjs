import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { serve } from './untl.mjs';

async function exchange(messages, options) {
  const replies = [];
  await serve(
    Readable.from(
      messages.map((x) => JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n'),
    ),
    { write: (line) => replies.push(JSON.parse(line)) },
    options,
  );
  return replies;
}

test('code mode adds project pull and push to the studio tools, and studio mode does not', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    UNTL_AGENT_TOKEN: 'fixture-code-token',
    UNTL_OPERATOR_URL: 'https://operator.example',
  };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const path = new URL(url).pathname;
    requests.push([request.method, path, request.body ? JSON.parse(request.body) : undefined]);
    if (request.method === 'GET')
      return Response.json({ id: 'p1', version: 1, file: '<!doctype html></html>' });
    return Response.json({ id: 'p1', version: { n: 2 } });
  });
  const studio = await exchange([{ id: 1, method: 'tools/list' }], { studio: true });
  const studioNames = studio[0].result.tools.map((tool) => tool.name);
  assert.equal(studioNames.length, 10);
  assert.ok(!studioNames.includes('untl_pull'));
  assert.ok(!studioNames.includes('untl_push'));
  const code = await exchange(
    [
      { id: 1, method: 'tools/list' },
      { id: 2, method: 'tools/call', params: { name: 'untl_pull', arguments: { id: 'p1' } } },
      {
        id: 3,
        method: 'tools/call',
        params: {
          name: 'untl_push',
          arguments: { id: 'p1', file: '<!doctype html></html>', message: 'Add counter', name: 'Claude' },
        },
      },
    ],
    { code: true },
  );
  const codeNames = code[0].result.tools.map((tool) => tool.name);
  assert.equal(codeNames.length, 12);
  for (const name of [
    'untl_draft',
    'untl_draft_read',
    'untl_apps',
    'untl_app_results',
    'untl_pull',
    'untl_push',
  ])
    assert.ok(codeNames.includes(name));
  assert.equal(code[1].result.isError, undefined);
  assert.equal(code[2].result.isError, undefined);
  assert.deepEqual(
    requests.map(([method, path]) => [method, path]),
    [
      ['GET', '/api/agent/projects/p1'],
      ['POST', '/api/agent/projects/p1/push'],
    ],
  );
  assert.equal(requests[1][2].file, '<!doctype html></html>');
  assert.equal(requests[1][2].message, 'Add counter');
  assert.equal(requests[1][2].name, 'Claude');
});
