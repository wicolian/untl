#!/usr/bin/env node
// Run read-only post-build checks against a local Untl server.
// Usage:
//   UNTL_COOKIE=... node scripts/checks.mjs draft.json [--mode parallel|single] [--escalate]
//   node scripts/checks.mjs --benchmark http://127.0.0.1:4424
// Benchmark uses five synthetic apps, at most 10 model calls, loopback only.
import { readFile } from 'node:fs/promises';

function loopback(origin) {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw Error('Use a loopback http origin only.');
  return url.origin;
}

async function post(origin, path, body, cookie) {
  const response = await fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const out = await response.json().catch(() => null);
  if (!response.ok) throw Error(out?.error || `HTTP ${response.status}`);
  return { out, response };
}

const synthetic = [
  {
    html: '<!doctype html><html><head><title>Lunch poll</title></head><body><button id="vote">Vote</button><p id="out"></p><script>window.untl.save({place: document.getElementById("vote").textContent})</script></body></html>',
    server: 'function handle(input, state, data) { return { state, output: { ok: true } }; }',
    fields: ['id', 'place', 'stage', 'note'],
    rows: [{ id: 'p1', place: 'A', stage: 'open', note: 'synthetic' }],
    state: { votes: [] },
  },
  {
    html: '<!doctype html><html><head><title>Seat booking</title></head><body><form><button>Book</button></form><script>window.untl.save({seats: 2})</script></body></html>',
    server: 'function handle(input, state, data) { return { state, output: { ok: true } }; }',
    fields: ['id', 'session', 'seats', 'room'],
    rows: [{ id: 's1', session: 'A', seats: 2, room: 'R1' }],
    state: { bookings: [] },
  },
  {
    html: '<!doctype html><html><head><title>Checklist</title></head><body><button id="done">Done</button><script>window.untl.save({done: true})</script></body></html>',
    server: 'function handle(input, state, data) { return { state, output: { ok: true } }; }',
    fields: ['id', 'task', 'owner_role', 'status'],
    rows: [{ id: 't1', task: 'Pack', owner_role: 'staff', status: 'open' }],
    state: { tasks: [] },
  },
  {
    html: '<!doctype html><html><head><title>Feedback</title></head><body><button id="send">Send</button><script>window.untl.save({rating: 5})</script></body></html>',
    server: 'function handle(input, state, data) { return { state, output: { ok: true } }; }',
    fields: ['id', 'rating', 'comment', 'team'],
    rows: [{ id: 'f1', rating: 5, comment: 'ok', team: 'A' }],
    state: { feedback: [] },
  },
  {
    html: '<!doctype html><html><head><title>Tracker</title></head><body><form><button>Add</button></form><script>window.untl.action({id: "1"})</script></body></html>',
    server: 'function handle(input, state, data) { return { state, output: { ok: true } }; }',
    fields: ['id', 'item', 'site', 'count'],
    rows: [{ id: 'i1', item: 'Mugs', site: 'Chennai', count: 3 }],
    state: { counts: [] },
  },
];

async function benchmark(origin) {
  origin = loopback(origin);
  const email = `checks${Date.now()}@example.test`;
  const signup = await fetch(origin + '/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Check bench', email, password: 'test-password' }),
  });
  if (!signup.ok) throw Error('Signup failed: ' + signup.status);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  let calls = 0;
  const rows = [];
  for (const [index, draft] of synthetic.entries()) {
    const run = async (mode) => {
      if (calls >= 10) throw Error('Reached the 10-call benchmark limit.');
      const before = Date.now();
      const { out } = await post(origin, '/api/checks', { ...draft, mode, escalate: true }, cookie);
      const wall = Date.now() - before;
      if (out.escalationError || out.totals.modelCalls !== 1)
        throw Error(
          `App ${index + 1} ${mode} did not complete one model call: ${out.escalationError || 'modelCalls=' + out.totals.modelCalls}`,
        );
      calls += out.totals.modelCalls;
      if (calls > 10) throw Error('Reached the 10-call benchmark limit.');
      return { wall, ...out.totals };
    };
    const parallel = await run('parallel');
    const single = await run('single');
    rows.push({ app: index + 1, parallel, single });
  }
  const fmt = (n) => n == null ? 'n/a' : Number(n).toFixed(4);
  console.log('| App | Parallel ms | Single ms | Parallel tokens | Single tokens | Parallel cost USD | Single cost USD |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    console.log(`| ${r.app} | ${r.parallel.wall} | ${r.single.wall} | ${r.parallel.tokens} | ${r.single.tokens} | ${fmt(r.parallel.costUsd)} | ${fmt(r.single.costUsd)} |`);
  }
  const sum = (k, mode) => rows.reduce((a, r) => a + (r[mode][k] || 0), 0);
  console.log(`| Total | ${sum('wall', 'parallel')} | ${sum('wall', 'single')} | ${sum('tokens', 'parallel')} | ${sum('tokens', 'single')} | ${fmt(sum('costUsd', 'parallel'))} | ${fmt(sum('costUsd', 'single'))} |`);
  console.log(`\nModel calls: ${calls}. Server time ms total: parallel ${sum('ms', 'parallel')}, single ${sum('ms', 'single')}.`);
}

async function main(args) {
  if (args.includes('--benchmark')) {
    const at = args.indexOf('--benchmark');
    return benchmark(args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : 'http://127.0.0.1:4424');
  }
  let mode = 'parallel';
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--mode') {
      mode = args[++i];
      if (!['parallel', 'single'].includes(mode)) throw Error('Use --mode parallel or --mode single.');
    } else if (args[i] === '--escalate') continue;
    else if (args[i].startsWith('--')) throw Error('Unknown option: ' + args[i]);
    else rest.push(args[i]);
  }
  const file = rest[0];
  if (!file) throw Error('Pass a draft JSON file or --benchmark <loopback origin>.');
  const origin = loopback(process.env.UNTL_OPERATOR_URL || 'http://127.0.0.1:4424');
  const cookie = process.env.UNTL_COOKIE;
  if (!cookie) throw Error('Set UNTL_COOKIE to a signed-in workspace session cookie.');
  const draft = JSON.parse(await readFile(file, 'utf8'));
  const { out } = await post(origin, '/api/checks', { ...draft, mode, escalate: args.includes('--escalate') }, cookie);
  console.log(JSON.stringify(out, null, 2));
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
