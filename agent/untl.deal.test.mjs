import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { serve } from './untl.mjs';

async function exchange(messages, options) {
  const replies = [];
  await serve(
    Readable.from(messages.map((x) => JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n')),
    { write: (line) => replies.push(JSON.parse(line)) },
    options,
  );
  return replies;
}

test('deal mode alone exposes promote_spec, and it reads the agent spec route of one app', async (t) => {
  const previous = process.env;
  process.env = { ...previous, UNTL_AGENT_TOKEN: 'fixture-deal-token' };
  t.after(() => {
    process.env = previous;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    requests.push([request.method, new URL(url).pathname]);
    return Response.json({ id: 'a1', format: 'untl/spec-v1', manifest: {}, spec: '# POC' });
  });
  for (const options of [{}, { studio: true }, { code: true }, { inbox: true }]) {
    const other = await exchange([{ id: 1, method: 'tools/list' }], options);
    assert.ok(!other[0].result.tools.some((tool) => tool.name === 'untl_promote_spec'));
  }
  const deal = await exchange(
    [
      { id: 1, method: 'tools/list' },
      { id: 2, method: 'tools/call', params: { name: 'untl_promote_spec', arguments: { id: 'a1' } } },
      { id: 3, method: 'tools/call', params: { name: 'untl_promote_spec', arguments: {} } },
    ],
    { deal: true },
  );
  const names = deal[0].result.tools.map((tool) => tool.name);
  for (const name of ['untl_draft_read', 'untl_apps', 'untl_app_results', 'untl_promote_spec'])
    assert.ok(names.includes(name));
  for (const name of ['untl_pull', 'untl_push']) assert.ok(!names.includes(name));
  const spec = deal[0].result.tools.find((tool) => tool.name === 'untl_promote_spec');
  assert.equal(spec.annotations.readOnlyHint, true);
  assert.equal(deal[1].result.isError, undefined);
  assert.equal(deal[2].result.isError, true);
  assert.deepEqual(requests, [['GET', '/api/agent/apps/a1/spec']]);
});
