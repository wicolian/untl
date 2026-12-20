'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { brotliDecompressSync, gunzipSync } = require('node:zlib');
const { memoryStore } = require('./local');
const { createHandler, handler } = require(process.env.RUNTIME_TEST_ROOT + '/index.js');

const start = 1_800_000_000_000, deadline = start + 60000;
const id = '1'.repeat(64), token = '2'.repeat(64);
const share = '/api/share/' + token;
const app = {
  id, token, title: 'Poll', html: '<h1>Poll</h1>', createdAt: start, deadline,
  version: 0, state: {}, server: '', data: { A: [{ n: 3 }], B: [{}, {}] }, links: [{ label: 'team' }],
};
const read = { op: 'read', id }, close = { op: 'close', id };
const action = (version = 0, input = {}) => http(share + '/action', { input, version });
function http(rawPath, body) {
  return {
    version: '2.0', requestContext: { http: { method: body ? 'POST' : 'GET' } },
    rawPath, body: JSON.stringify(body),
  };
}
async function setup(server = '') {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  assert.deepEqual(await run({ op: 'deploy', app: { ...app, server } }), { ok: true, result: { id, version: 0 } });
  return { run, store, advance: time => { now = time; } };
}
function body(response, status = 200) {
  assert.equal(response.statusCode, status);
  if (status !== 200) assert.deepEqual(Object.keys(JSON.parse(response.body)), ['error']);
  return JSON.parse(response.body);
}

test('only direct control can deploy and close, with no grant or code in guest responses', async () => {
  const { run, store } = await setup('function handle(){throw "private source"}');
  for (const event of [
    { ...close, ...http('/api/apps/' + id + '/close', close) },
    { ...close, requestContext: null },
    { ...http(share, { op: 'deploy', app }), ...close },
    { ...close, ...http('/control', { op: 'read', id }) },
  ]) assert.ok((await run(event)).statusCode >= 400);
  for (const collision of [{ id: '3'.repeat(64) }, { token: '4'.repeat(64) }]) {
    assert.equal((await run({ op: 'deploy', app: { ...app, ...collision } })).status, 409);
  }
  assert.equal(JSON.stringify(store.read(id)).includes(token), false);
  const { server, token: omitted, ...visible } = app;
  assert.deepEqual(body(await run(http(share))), { ...visible, closedAt: null, serverEnabled: true });
  body(await run(http('/api/share/' + id)), 410);
  body(await run(http(share, { state: {}, version: 0 })), 403);
  body(await run(action()), 422);
  assert.deepEqual(body(await run(http(share + '/status'))), { closed: false, version: 0 });
});

test('the zip serves the actual guest shell and its assets only', async () => {
  const { run } = await setup();
  const page = await run(http('/a/' + token));
  assert.equal(page.statusCode, 200);
  assert.equal(page.body, readFileSync('../web/dist/index.html', 'utf8'));
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  for (const [, url] of page.body.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    const response = await handler(http(url));
    assert.equal(response.statusCode, 200);
    assert.deepEqual(Buffer.from(response.body, 'base64'), readFileSync('../web/dist' + url));
  }
  // Every emitted lazy chunk is served too, including names with dots.
  for (const name of readdirSync('../web/dist/assets')) {
    const response = await handler(http('/assets/' + name));
    assert.equal(response.statusCode, 200, name);
    assert.deepEqual(Buffer.from(response.body, 'base64'), readFileSync('../web/dist/assets/' + name));
    assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
  }
  assert.equal(page.headers['cache-control'], 'no-store');
  const assets = readdirSync('../web/dist/assets');
  const js = assets.find((name) => name.endsWith('.js'));
  const css = assets.find((name) => name.endsWith('.css'));
  for (const [url, encoding, decode] of [
    ['/assets/' + js, 'gzip', gunzipSync],
    ['/assets/' + js, 'br', brotliDecompressSync],
    ['/assets/' + css, 'gzip', gunzipSync],
  ]) {
    const response = await handler({ ...http(url), headers: { 'accept-encoding': encoding } });
    assert.equal(response.statusCode, 200, url);
    assert.equal(response.headers['content-encoding'], encoding);
    assert.equal(response.headers['vary'], 'accept-encoding');
    assert.deepEqual(decode(Buffer.from(response.body, 'base64')), readFileSync('../web/dist' + url));
  }
  const plain = await handler(http('/assets/' + js));
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(Buffer.from(plain.body, 'base64'), readFileSync('../web/dist/assets/' + js));
  const compressedPage = await run({ ...http('/a/' + token), headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(compressedPage.headers['content-encoding'], 'br');
  assert.equal(compressedPage.headers['vary'], 'accept-encoding');
  assert.deepEqual(brotliDecompressSync(Buffer.from(compressedPage.body, 'base64')), readFileSync('../web/dist/index.html'));
  const font = await handler({ ...http('/fonts/geist.woff2'), headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(font.headers['content-encoding'], undefined);
  assert.deepEqual(Buffer.from(font.body, 'base64'), readFileSync('../web/dist/fonts/geist.woff2'));
  const api = await run({ ...http(share), headers: { 'accept-encoding': 'gzip' } });
  assert.equal(api.headers['content-encoding'], undefined);
  for (const path of ['/assets/missing-old.js', '/assets/nope', '/fonts/missing.woff2']) {
    const missing = await handler(http(path));
    assert.equal(missing.statusCode, 404, path);
    assert.equal(missing.headers['cache-control'], 'no-store', path);
    assert.doesNotMatch(missing.body, /<html/i, path);
  }
  for (const path of ['/', '/index.html', '/assets/../index.js', '/fonts/%2e%2e/index.js', '/assets/test.js.map']) {
    body(await handler(http(path)), 404);
  }
  body(await handler(http('/mark.svg', {})), 405);
});

test('the pinned three.js vendor build is served from the package with immutable caching', async () => {
  const manifest = JSON.parse(readFileSync('../sandbox/hosted-vendor.json', 'utf8')).three;
  const expected = readFileSync('../runtime/vendor/' + manifest.file);
  const response = await handler(http('/vendor/' + manifest.file));
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(response.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(response.headers['access-control-allow-origin'], '*');
  const bytes = Buffer.from(response.body, 'base64');
  assert.ok(bytes.equals(expected), 'served bytes match the pinned file');
  assert.equal('sha384-' + createHash('sha384').update(bytes).digest('base64'), manifest.integrity);
  body(await handler(http('/vendor/three@0.187.0-' + 'a'.repeat(64) + '.js')), 404);
});

test('legacy saves accept binary HTTP payloads and the default engine counts every snapshot row', async () => {
  const { run } = await setup();
  const state = { note: 'café' };
  const save = http(share, { version: 0, state });
  save.body = Buffer.from(save.body).toString('base64');
  save.isBase64Encoded = true;
  assert.deepEqual(body(await run(save)), { version: 1 });
  body(await run(save), 409);
  assert.deepEqual(body(await run(action(1))), { state, version: 2, output: { count: 3 } });
  assert.deepEqual((await run(read)).result, { state, version: 2, deadline, closedAt: null });
});

test('each action runs in a fresh QuickJS context with JSON arguments and no host bindings', async () => {
  const { run } = await setup(`function handle(input,state,data,links) {
    globalThis.calls = (globalThis.calls || 0) + 1;
    return {
      state: { n: (state.n || 0) + input.delta + data.A[0].n },
      output: [calls, links[0].label, typeof process, typeof require, typeof fetch, typeof console]
    };
  }`);
  for (const version of [0, 1]) {
    assert.deepEqual(body(await run(action(version, { delta: 2 }))), {
      version: version + 1, state: { n: (version + 1) * 5 },
      output: [1, 'team', 'undefined', 'undefined', 'undefined', 'undefined'],
    });
  }
});

test('failed, asynchronous, non-JSON and over-budget reducers never commit or echo guest errors', async () => {
  for (const source of [
    'async function handle(){return {state:{},output:1}}',
    'function handle(){throw Error("private detail")}',
    'function handle(){return {state:{n:Infinity},output:1}}',
    'function handle(){return {state:{},output:undefined}}',
    'function handle(){while(true){}}',
    'function handle(){return {state:{},output:"x".repeat(24000000)}}',
  ]) {
    const { run } = await setup(source);
    const response = await run(action());
    body(response, 422);
    assert.doesNotMatch(response.body, /private detail/);
    assert.equal((await run(read)).result.version, 0);
  }
});

test('concurrent actions at the same version have one winner, even after both read', async () => {
  const { run } = await setup('function handle(i){return {state:i,output:i.vote}}');
  const responses = await Promise.all(['A', 'B'].map(vote => run(action(0, { vote }))));
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 409]);
  const winner = body(responses.find(r => r.statusCode === 200));
  assert.deepEqual((await run(read)).result.state, { vote: winner.output });
});

test('close wins over an in-flight commit, strips the snapshot and preserves the last state', async () => {
  const { run, advance, store } = await setup();
  body(await run(http(share, { version: 0, state: { n: 2 } })));
  const save = store.save;
  store.save = async (...args) => {
    await run(close);
    return save(...args);
  };
  body(await run(action(1)), 410);
  advance(start + 100);
  const final = { ok: true, result: { closedAt: start, state: { n: 2 }, version: 1, deadline } };
  assert.deepEqual(await run(close), final);
  assert.deepEqual(await run(read), final);
  assert.equal(store.read(id).snapshot, undefined);
  assert.equal(store.read(id).grant, undefined);
  body(await run(http(share)), 410);
});

test('deadline during a reducer prevents save and all guest reads before sweep', async () => {
  const { run, advance, store } = await setup();
  store.allowAction = () => { advance(deadline); return true; };
  body(await run(action()), 410);
  for (const request of [http('/a/' + token), http(share), http(share + '/status'), action(), http(share, { state: {}, version: 0 })]) {
    body(await run(request), 410);
  }
  assert.deepEqual((await run(read)).result, { state: {}, version: 0, closedAt: null, deadline });
  advance(deadline + 5000);
  assert.equal((await run(close)).result.closedAt, deadline);
});

test('reject invalid requests, excessive UTF-8 bytes and throttled actions without writing', async () => {
  const { run, store } = await setup();
  for (const payload of [{ state: [], version: 0 }, { state: {}, version: -1 }, { state: {}, version: 0, op: 'close' }]) {
    body(await run(http(share, payload)), 400);
  }
  body(await run({ ...action(), body: '{' }), 400);
  body(await run(http(share, { state: { text: '€'.repeat(22000) }, version: 0 })), 413);
  assert.equal((await run({ op: 'deploy', app: { ...app, html: 'x'.repeat(350000) } })).status, 413);
  store.allowAction = () => false;
  body(await run(action()), 429);
  assert.equal((await run(read)).result.version, 0);
});

test('expired browser navigation keeps 410 and gives the guest an HTML exit page', async () => {
  const {run, advance} = await setup();
  advance(deadline);
  const result = await run({...http('/a/' + token), headers: {accept:'text/html,application/xhtml+xml'}});
  assert.equal(result.statusCode, 410);
  assert.match(result.headers['content-type'], /^text\/html/);
  assert.equal(result.body.includes(token), false);
  assert.equal(result.body.includes(app.html), false);
});

test('a broken generated action fails before a guest grant exists', async () => {
  const run = createHandler(memoryStore(), () => start);
  const deploy = server => run({ op:'deploy', app:{ ...app, server } });
  for (const source of ['function handle(){}</html>', 'const handle=0']) {
    assert.equal((await deploy(source)).status, 422);
    body(await run(http(share)), 410);
  }
  assert.equal((await deploy('function handle(i,s){return {state:s,output:42}}')).ok,true);
  assert.equal(body(await run(action())).output,42);
});

test('the studio hostname serves the workspace shell and never routes guest grants or operator API calls', async () => {
  const {run}=await setup();
  const request = path => {
    const event=http(path);
    event.requestContext.domainName='app.untl.fyi';
    return run(event);
  };
  const page = await request('/');
  assert.equal(page.statusCode,200);
  assert.match(page.headers['content-type'],/^text\/html/);
  for (const path of ['/api/state',share,'/a/'+token]) body(await request(path),404);
});

const alice = 'a'.repeat(64), bob = 'b'.repeat(64), carol = 'c'.repeat(64);
const east = { id: '3'.repeat(64), member: alice, label: 'East', deadline: start + 10000,
  data: { team: [{ n: 4 }] }, links: [{ label: 'A' }] };
const west = { ...east, id: '4'.repeat(64), member: bob, label: 'West', deadline,
  data: { team: [{ n: 9 }] }, links: [{ label: 'B' }] };
const assigned = { ...app, data: {}, links: [], assignments: [east, west] };
const participant = (member, method = 'read', body) => ({ op: 'participant', id, member, method, body });
const access = (version, member) => ({ op: 'access', id, slot: east.id, member, deadline, version });

test('assigned actions use only the verified member projection, state and version, never a public grant', async () => {
  const run = createHandler(memoryStore(), () => start);
  const server = 'function handle(i,s,d,l){return {state:{n:(s.n||0)+d.team[0].n},output:l}}';
  assert.equal((await run({ op: 'deploy', app: { ...assigned, server } })).ok, true);
  for (const event of [http('/a/' + token), http(share), http(share + '/status'), action(),
    http(share, { version: 0, state: {} }), { ...http(share), ...participant(alice) }]) {
    body(await run(event), 410);
  }
  assert.equal((await run(participant(carol))).status, 403);
  assert.equal((await run(participant(alice, 'save', { state: {}, version: 0 }))).status, 403);
  const act = member => run(participant(member, 'action', { version: 0, input: { member: bob } }));
  const [a, b] = await Promise.all([act(alice), act(bob)]);
  assert.deepEqual(a, { ok: true, result: { version: 1, state: { n: 4 }, output: east.links } });
  assert.deepEqual(b, { ok: true, result: { version: 1, state: { n: 9 }, output: west.links } });
  assert.equal((await act(alice)).status, 409);
  assert.deepEqual((await run(participant(alice))).result, { id, title: app.title, html: app.html,
    createdAt: start, deadline: east.deadline, closedAt: null, serverEnabled: true,
    data: east.data, links: east.links, state: { n: 4 }, version: 1 });
  assert.deepEqual((await run(participant(bob, 'status'))).result, { closed: false, version: 1 });
});

test('revocation fences in-flight writes, reassignment starts clean, and close retains owner history', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  assert.equal((await run({ op: 'deploy', app: assigned })).ok, true);
  const save = version => run(participant(alice, 'save', { version, state: { note: 'original' } }));
  assert.deepEqual((await save(0)).result, { version: 1 });
  assert.equal((await run(access(0, carol))).status, 409);
  now = east.deadline;
  assert.equal((await run(participant(alice, 'status'))).status, 410);
  assert.equal((await run(access(1, alice))).ok, true);
  const extended = (await run(participant(alice))).result;
  assert.deepEqual(extended.state, { note: 'original' });
  assert.equal(extended.deadline, deadline);
  const commit = store.save;
  store.save = async (...args) => {
    store.save = commit;
    assert.equal((await run(access(2, null))).ok, true);
    return commit(...args);
  };
  assert.equal((await save(extended.version)).status, 410);
  assert.equal((await run(participant(alice))).status, 410);
  assert.equal((await run(access(3, bob))).status, 409);
  const changed = await run(access(3, carol));
  assert.equal(changed.ok, true);
  assert.equal((await run(participant(alice))).status, 410);
  const next = (await run(participant(carol))).result;
  assert.ok(next.version > extended.version);
  assert.deepEqual(next.state, {});
  assert.deepEqual(next.data, east.data);
  const archive = (await run(close)).result;
  assert.deepEqual(archive.state.history.map(s => [s.id, s.member, s.state]),
    [[east.id, alice, { note: 'original' }]]);
  assert.deepEqual(archive.state.assignments.map(s => s.member), [carol, bob]);
  assert.deepEqual((await run(read)).result, archive);
  assert.equal(store.read(id).snapshot, undefined);
  assert.equal((await run(participant(carol))).status, 410);
});

test('invalid or ambiguous assignments never create a guest or a participant app', async () => {
  const run = createHandler(memoryStore(), () => start);
  for (const assignments of [null, [], [east, east], [east, { ...west, member: alice }],
    [{ ...east, member: alice.toUpperCase() }], [{ ...east, deadline: deadline + 1 }],
    [{ ...east, data: { team: {} } }]]) {
    assert.equal((await run({ op: 'deploy', app: { ...assigned, assignments } })).status, 400);
  }
  assert.equal((await run({ op: 'deploy', app: { ...assigned, data: app.data } })).status, 400);
  body(await run(http(share)), 410);
});

test('moving an account to another slot cannot apply a form opened before the move', async () => {
  const run = createHandler(memoryStore(), () => start);
  assert.equal((await run({ op: 'deploy', app: assigned })).ok, true);
  const save = version => participant(alice, 'save', { version, state: { note: 'East only' } });
  assert.deepEqual((await run(save(0))).result, { version: 1 });
  const stale = save(1);
  assert.equal((await run(access(1, null))).ok, true);
  assert.equal((await run({ ...access(2, alice), slot: west.id })).ok, true);
  assert.equal((await run(stale)).status, 409);
  const moved = (await run(participant(alice))).result;
  assert.deepEqual(moved.data, west.data);
  assert.deepEqual(moved.state, {});
  assert.ok(moved.version > 1);
});

test('assigned reducers must produce an object state and respect the member deadline before commit', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const server = 'function handle(i){return {state:i.next,output:"ok"}}';
  assert.equal((await run({ op: 'deploy', app: { ...assigned, server } })).ok, true);
  const runAction = next => run(participant(alice, 'action', { version: 0, input: { next } }));
  assert.equal((await runAction([])).status, 400);
  store.allowAction = () => { now = east.deadline; return true; };
  assert.equal((await runAction({})).status, 410);
  assert.equal((await run(read)).result.version, 0);
});

test('approved host receives a shell only, then a scoped and revocable embed session', async () => {
  const origin = 'https://portal.example.com';
  let now = start;
  const run = createHandler(memoryStore(), () => now);
  for (const embedOrigin of ['https://*.example.com','https://example.com/a','http://portal.example.com','https://a.example.com;','https://example.com?']) {
    assert.equal((await run({op:'deploy',app:{...assigned,embedOrigin}})).status,400);
  }
  assert.equal((await run({op:'deploy',app:{...app,embedOrigin:origin}})).status,400);
  assert.ok((await run({op:'deploy',app:{...assigned,embedOrigin:origin}})).ok);
  const url = '/embed/'+id;
  const web = (suffix, ticket, payload) => {
    const e = http(url+suffix,payload);
    e.requestContext.domainName = 'run.untl.fyi';
    e.headers = {origin:'https://run.untl.fyi',authorization:'Bearer '+ticket};
    return run(e);
  };
  const shell=await web('');
  assert.equal(shell.statusCode,200);
  assert.match(shell.headers['content-security-policy'],/frame-ancestors https:\/\/portal\.example\.com;/);
  const html=Buffer.from(shell.body,'base64').toString();
  assert.ok(html.includes('name="untl-parent"') && !html.includes(alice) && !html.includes(token));
  assert.equal((await run(participant(alice,'embed',{origin:'https://other.example.com',version:0}))).status,403);
  const grant = await run(participant(alice,'embed',{origin,version:0}));
  const {ticket}=grant.result;
  assert.ok(ticket && !ticket.includes(alice));
  body(await web('/read','',{}),410);
  const view = body(await web('/read',ticket,{}));
  assert.deepEqual(view.data,east.data);
  assert.equal(view.server,undefined);
  assert.equal(body(await web('/save',ticket,{version:0,state:{count:4}})).version,1);
  assert.deepEqual(body(await web('/read',ticket,{})).state,{count:4});
  assert.deepEqual((await run(participant(bob))).result.state,{});
  assert.ok((await run(access(1,null))).ok);
  body(await web('/status',ticket,{}),410);
  assert.ok((await run(access(2,alice))).ok);
  body(await web('/read',ticket,{}),410);
  const restored=(await run(participant(alice))).result;
  const other=await run(participant(alice,'embed',{origin,version:restored.version}));
  assert.ok(other.ok);
  now=deadline;
  body(await web('/read',other.result.ticket,{}),410);
});

test('the correction skill records only a decision against a frozen assigned row', async () => {
  const run = createHandler(memoryStore(), () => start);
  const server = readFileSync('../web/src/starters/cleanup-server.js', 'utf8');
  const row = {id:'A',field:'Region',current:'TN',proposed:'Tamil Nadu'};
  const person = { ...east, data: { corrections: [row] }};
  assert.ok((await run({op:'deploy', app:{...assigned,server,assignments:[person]}})).ok);
  const act = (version,input) => run(participant(alice,'action',{version,input}));
  const denied = await act(0,{id:'B',decision:'approve'});
  assert.equal(denied.result.output.ok,false);
  assert.deepEqual(denied.result.state,{});
  const saved=await act(denied.result.version,{id:'A',decision:'keep',proposed:'unapproved'});
  assert.deepEqual(saved.result.state.decisions,[{...row,decision:'keep'}]);
  const repeat=await act(saved.result.version,{id:'A',decision:'approve'});
  assert.equal(repeat.result.output.ok,false);
  assert.deepEqual(repeat.result.state,saved.result.state);
});

test('private action replay compares exact output and state without a grant, live writes or sibling rows',async()=>{
 const run=createHandler({},()=>start);
 const server='function handle(i,s,d){return {state:{sum:(s.sum||0)+i.n},output:{label:d.team[0].n}}}';
 const plan={op:'rehearse',app:{...assigned,server},index:0,inputs:[{n:1},{n:3}]};
 const first=await run(plan);
 assert.equal(first.ok,true);
 assert.deepEqual(first.result.state,{sum:4});
 assert.deepEqual(first.result.output,{label:4});
 assert.equal(first.result.steps.length,2);
 assert.deepEqual(Object.keys(first.result).sort(),['output','state','steps']);
 const baseline={...plan, expected:first.result.steps};
 assert.deepEqual(await run(baseline),first);
 assert.equal((await run({...baseline,index:1})).status,409);
 assert.equal((await run({...baseline,inputs:[{n:2},{n:2}]})).status,409);
 assert.equal((await run({...plan,index:2})).status,400);
 assert.equal((await run({...plan,inputs:[{},{},{},{}]})).status,400);
 for(const bad of ['throw Error("never return a raw value")','return {state:{},output:{ok:false}}','return {state:[],output:{}}','return {state:{},output:3}']){
  const result=await run({...plan,app:{...assigned,server:'function handle(){'+bad+'}'}});
  assert.equal(result.status,422);
  assert.ok(!JSON.stringify(result).includes('never return a raw value'));
 }
 assert.equal((await run({...plan,requestContext:{http:{method:'POST'}},rawPath:'/rehearse',version:'2.0'})).statusCode,404);
 assert.equal((await createHandler({},()=>east.deadline)(plan)).status,400);
});

test('a custom site follows exact DNS ownership, detachment and the assigned session lifetime',async()=>{
 const domain = require(process.env.RUNTIME_TEST_ROOT + '/domain.js');
 let now=start, proof=null;
 const store=memoryStore(), run=createHandler(store,()=>now,undefined,async()=>proof);
 const host='reviews.example.org',origin='https://'+host;
 const page=(h=host,path='/')=>{const e=http(path); e.requestContext.domainName=h;return run(e)};
 const command=(method,nonce)=>run({op:'domain',id,method,nonce});
 const resolve=async()=>(await run(read)).result.state.domain.nonce;
 const connect=()=>run(participant(alice,'embed',{origin,version:0}));
 const frame=ticket=>{
   const e=http('/embed/'+id+'/read',{});
   e.requestContext.domainName='run.untl.fyi';
   e.headers={origin:'https://run.untl.fyi',authorization:'Bearer '+ticket};
   return run(e);
 };
 const deploy=embedOrigin=>run({op:'deploy',app:{...assigned,customDomain:true,embedOrigin}});
 for(const bad of ['https://app.untl.fyi','https://run.untl.fyi','https://other.untl.fyi','https://example.org',origin+':8443',origin+'/path']){
   assert.equal((await deploy(bad)).status,400);
 }
 assert.equal((await deploy(origin)).ok,true);
 const nonce=await resolve();
 const record='untl-site-v1='+id+'.'+nonce;
 assert.equal(domain.parse([[record],[record]]),null);
 assert.equal((await command('verify',nonce)).status,422);
 proof=domain.parse([['unrelated'],[record.slice(0,25),record.slice(25)]]);
 assert.deepEqual(proof,{id,nonce});
 assert.equal((await page()).statusCode,410);
 assert.equal((await command('verify',nonce)).ok,true);
 const site=await page();
 assert.equal(site.statusCode,200);
 assert.ok(site.body.includes(id)&&![alice,nonce,token,'East'].some(v=>site.body.includes(v)));
 assert.equal((await page('another.example.org')).statusCode,410);
 assert.equal((await page(host,'/a/'+token)).statusCode,404);
 const ticket=(await connect()).result.ticket;
 assert.deepEqual(body(await frame(ticket)).data,east.data);
 proof={id:bob,nonce};
 body(await frame(ticket),410);
 assert.equal((await page()).statusCode,410);
 assert.equal((await command('detach',nonce)).ok,true);
 proof={id,nonce};
 assert.equal((await command('verify',nonce)).status,409);
 assert.equal((await page()).statusCode,410);
 const next=await resolve();
 assert.equal((await command('verify',next)).status,422);
 proof={id,nonce:next};
 assert.equal((await command('verify',next)).ok,true);
 body(await frame(ticket),410);
 const active=(await connect()).result.ticket;
 assert.deepEqual(body(await frame(active)).data,east.data);
 now=east.deadline;
 body(await frame(active),410);
 now=deadline;
 assert.equal((await page()).statusCode,410);
});

test('DNS outages fail closed without reporting a revoked app or reusing cached answers', async () => {
  const domain = require(process.env.RUNTIME_TEST_ROOT + '/domain.js');
  const host = 'review.example.org', origin = 'https://' + host;
  let replies = [];
  class Resolver {
    async resolveTxt(name) {
      assert.equal(name, '_untl.' + host);
      const response = replies.shift();
      if (typeof response === 'string') throw Object.assign(new Error(), {code:response});
      return response;
    }
    cancel() {}
  }
  const lookup = name => domain.lookup(name, Resolver);
  const run = createHandler(memoryStore(), () => start, undefined, lookup);
  const site = http('/');
  site.requestContext.domainName = host;
  await run({op:'deploy',app:{...assigned,embedOrigin:origin,customDomain:true}});
  const nonce = (await run(read)).result.state.domain.nonce;
  const txt = [['untl-site-v1=' + id + '.' + nonce]];
  replies = ['ETIMEOUT',txt];
  assert.equal((await run({op:'domain',method:'verify',id,nonce})).ok,true);
  replies = ['ESERVFAIL','ETIMEOUT',txt];
  const offline = await run(site);
  assert.equal(offline.statusCode,503);
  assert.ok(!offline.body.includes(id));
  assert.equal((await run(site)).statusCode,200);
  replies = ['ENODATA',txt];
  assert.equal((await run(site)).statusCode,410);
  assert.equal((await run(site)).statusCode,200);
  const approve = participant(alice,'embed',{origin,version:0});
  replies = ['ETIMEOUT','ETIMEOUT'];
  assert.equal((await run(approve)).status,503);
  replies = [txt];
  const issued = await run(approve);
  assert.ok(issued.result.ticket);
  const frame = http('/embed/'+id+'/read',{});
  frame.requestContext.domainName = 'run.untl.fyi';
  frame.headers = {origin:'https://run.untl.fyi',authorization:'Bearer '+issued.result.ticket};
  replies = ['ETIMEOUT','ETIMEOUT'];
  body(await run(frame),503);
  assert.equal((await run({op:'domain',method:'detach',id,nonce})).ok,true);
  replies = ['ETIMEOUT','ETIMEOUT'];
  assert.equal((await run(approve)).status,410);
});

test('only closed, version-matched archive cleanup clears a recovery copy', async () => {
  const {run} = await setup();
  const purge = {op:'purge',id,deadline,version:1};
  body(await run(http(share,{version:0,state:{answer:'kept'}})));
  assert.equal((await run(purge)).status,409);
  assert.deepEqual((await run(close)).result.state,{answer:'kept'});
  for (const mismatch of [{version:0},{deadline:deadline+1}]) {
    assert.equal((await run({...purge,...mismatch})).status,409);
  }
  assert.deepEqual((await run(read)).result.state,{answer:'kept'});
  for (let i=0;i<2;i++) assert.equal((await run(purge)).result.purged,true);
  assert.deepEqual((await run(read)).result.state,{});
  assert.equal((await run(http(share))).statusCode,410);
});

test('an assigned inventory job closes exactly once with one scoped recount and keeps partial results on timeout', async()=>{
  const server=readFileSync(process.env.RUNTIME_TEST_ROOT+'/stock-action.js','utf8').trim();
  const map={source:'Units',key:'sku',site:'warehouse',item:'product',expected:'units'};
  const html='<!doctype html><html><body><script type="application/json" id="untl-stock-v1">'+JSON.stringify(map)+'</script></body></html>';
  const plan={...assigned,html,server,assignments:[
    {...east,data:{Units:[{sku:'P',warehouse:'Madurai',product:'Pen',units:12}]}},
    {...west,data:{Units:[{sku:'B',warehouse:'Pune',product:'Book',units:'0'}]}}
  ]};
  const store=memoryStore();
  const run=createHandler(store,()=>start);
  const submit=(member,id,quantity,round=1,version=0)=>participant(member,'action',{input:{id,quantity,round},version});
  assert.equal((await run({op:'deploy',app:{...plan,server:'function handle(){}'}})).status,400);
  assert.equal((await run({op:'deploy',app:{...app,html,server}})).status,400);
  const preview={op:'rehearse',app:plan,index:0,inputs:[{id:'P',quantity:10,round:1},{id:'P',quantity:11,round:2}]};
  const first=await run(preview);
  assert.equal(first.result.output.remaining,0);
  assert.deepEqual(await run({...preview,expected:first.result.steps}),first);
  assert.equal((await run({op:'deploy',app:plan})).ok,true);
  const view=(await run(participant(alice))).result;
  assert.deepEqual(view.data,{Inventory:[{id:'P',site:'Madurai',item:'Pen'}]});
  for(const bad of [submit(alice,'B',0),submit(alice,'P',12,2),submit(alice,'P',-1)]){
    assert.equal((await run(bad)).result.output.ok,false);
  }
  assert.equal((await run(read)).result.version,0);
  const miss=await run(submit(alice,'P',10));
  assert.equal(miss.result.output.recountNeeded,true);
  const child=(await run(read)).result.state.recount;
  assert.equal(child.parentId,id);
  assert.deepEqual(child.items,[{id:'P',assignment:east.id,done:false}]);
  assert.equal((await run(submit(alice,'P',10))).status,409);
  const end=await Promise.all([run(submit(bob,'B',0)),run(submit(alice,'P',11,2,1))]);
  assert.equal(end.filter(r=>r.result?.completed).length,1);
  const saved=(await run(read)).result;
  assert.equal(saved.closedAt,start);
  assert.equal(saved.version,3);
  assert.equal(saved.state.recount.id,child.id);
  assert.equal(saved.state.recount.closedAt,start);
  assert.deepEqual(saved.state.inventory.map(r=>[r.status,r.final,r.variance]),[['variance',11,-1],['matched',0,0]]);
  assert.equal((await run(participant(alice))).status,410);
  assert.deepEqual((await run(close)).result,saved);
  assert.equal((await store.read(id)).snapshot,undefined);
  let time=start;
  const pending=createHandler(memoryStore(),()=>time);
  await pending({op:'deploy',app:plan});
  await pending(submit(bob,'B',0));
  time=deadline;
  assert.equal((await pending(submit(alice,'P',12))).status,410);
  const partial=(await pending(close)).result;
  assert.equal(partial.state.completedAt,undefined);
  assert.deepEqual(partial.state.inventory.map(r=>r.status),['pending','matched']);
});

// Live records and AI steps through the in-memory runtime store.
const liveStep = {
  name: 'triage', label: 'Triage', kind: 'record', auto: true,
  instruction: 'Pick a category and write a short note.',
  input: ['title'],
  output: { category: ['food', 'other'], note: 'text' },
};
const liveAllStep = {
  name: 'summary', label: 'Summary', kind: 'all', auto: false,
  instruction: 'Summarize the records.', input: ['title'], output: { note: 'text' },
};
function liveApp(overrides = {}) {
  return { ...app, token: '2'.repeat(64), steps: [liveStep], aiLimit: 50,
    workspace: 'a'.repeat(64), demo: false, ...overrides };
}
function liveHttp(path, body, query = '') {
  return {
    version: '2.0', requestContext: { http: { method: body ? 'POST' : 'GET' } },
    rawPath: path, rawQueryString: query,
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}
async function liveSetup(overrides = {}) {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const live = liveApp(overrides);
  const deployed = await run({ op: 'deploy', app: live });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  return { run, store, live, advance: time => { now = time; } };
}

test('two guests add 200 records at the same time through the runtime store and none is lost', async () => {
  const { run, live } = await liveSetup();
  const share = '/api/share/' + live.token + '/records';
  const replies = await Promise.all(Array.from({ length: 200 }, (_, i) =>
    run(liveHttp(share, { fields: { title: 'item ' + i } }))));
  assert.equal(replies.filter(r => r.statusCode === 200).length, 200);
  const poll = body(await run(liveHttp(share)));
  assert.equal(poll.count, 200);
  assert.equal(poll.limit, 2000);
  assert.equal(Object.keys(poll.pages).length, 8);
  const ids = new Set();
  for (const page of Object.values(poll.pages)) {
    for (const record of page.records) ids.add(record.id);
  }
  assert.equal(ids.size, 200);
  assert.equal(poll.steps.length, 1);
  assert.equal(poll.ai.limit, 50);
  assert.deepEqual(poll.reports, {});
});

test('the owner page on the studio hosts reads the live records it can write', async () => {
  const { run, live } = await liveSetup();
  const share = '/api/share/' + live.token + '/records';
  for (const [index, host] of ['app.untl.fyi', 'demo.untl.fyi'].entries()) {
    const at = event => { event.requestContext.domainName = host; return run(event); };
    body(await at(liveHttp(share, { fields: { title: host } })));
    assert.equal(body(await at(liveHttp(share))).count, index + 1);
    body(await at(liveHttp(share + '/r1')), 404);
    body(await at(liveHttp('/api/share/' + live.token)), 404);
  }
});

test('a token of app A cannot read change or run on app B through the runtime store', async () => {
  const { run, live } = await liveSetup();
  const other = liveApp({ id: '3'.repeat(64), token: '4'.repeat(64) });
  assert.equal((await run({ op: 'deploy', app: other })).ok, true);
  const shareA = '/api/share/' + live.token + '/records';
  const shareB = '/api/share/' + other.token + '/records';
  assert.equal((await run(liveHttp(shareB, { fields: { title: 'b1' } }))).statusCode, 200);
  assert.equal((await run(liveHttp(shareB, { fields: { title: 'b2' } }))).statusCode, 200);
  assert.equal((await run(liveHttp(shareA, { fields: { title: 'a1' } }))).statusCode, 200);
  const pollA = body(await run(liveHttp(shareA)));
  assert.equal(pollA.count, 1);
  assert.equal(pollA.pages['0'].records[0].fields.title, 'a1');
  // A's token cannot change B's second record: A has no r2.
  assert.equal((await run(liveHttp(shareA + '/r2', { fields: { title: 'hacked' } }))).statusCode, 404);
  // A's token cannot run a step on B's second record.
  const begun = await run({ op: 'step-begin', token: live.token, step: 'triage', id: 'r2' });
  assert.equal(begun.ok, false);
  assert.equal(begun.status, 404);
  const pollB = body(await run(liveHttp(shareB)));
  assert.equal(pollB.pages['0'].records[1].fields.title, 'b2');
});

test('a browser cannot write ai id at or v in the runtime store', async () => {
  const { run, live } = await liveSetup();
  const share = '/api/share/' + live.token + '/records';
  for (const extra of [
    { ai: { triage: { status: 'done' } } }, { id: 'r99' }, { at: 1 }, { v: 99 },
  ]) {
    const reply = await run(liveHttp(share, { fields: { title: 'x' }, ...extra }));
    assert.equal(reply.statusCode, 400);
  }
  const added = body(await run(liveHttp(share, { fields: { title: 'x' } })));
  assert.deepEqual(added.record.ai, {});
  const badUpdate = await run(liveHttp(share + '/r1', { fields: { title: 'y' }, ai: { triage: { status: 'done' } } }));
  assert.equal(badUpdate.statusCode, 400);
  const poll = body(await run(liveHttp(share)));
  assert.deepEqual(poll.pages['0'].records[0].ai, {});
});

test('a step not in the app is refused and a closed app refuses all writes', async () => {
  const { run, live } = await liveSetup();
  const share = '/api/share/' + live.token + '/records';
  assert.equal((await run(liveHttp(share, { fields: { title: 'x' } }))).statusCode, 200);
  const unknown = await run({ op: 'step-begin', token: live.token, step: 'other', id: 'r1' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.status, 400);
  assert.equal((await run({ op: 'close', id: live.id })).ok, true);
  assert.equal((await run(liveHttp(share, { fields: { title: 'y' } }))).statusCode, 410);
  assert.equal((await run(liveHttp(share + '/r1', { fields: { title: 'y' } }))).statusCode, 410);
  assert.equal((await run(liveHttp(share))).statusCode, 410);
  const begun = await run({ op: 'step-begin', token: live.token, step: 'triage', id: 'r1' });
  assert.equal(begun.ok, false);
  assert.equal(begun.status, 410);
});

test('the app ai limit holds under ten parallel step calls in the runtime store', async () => {
  const { run, store, live } = await liveSetup({ steps: [liveAllStep] });
  const share = '/api/share/' + live.token + '/records';
  assert.equal((await run(liveHttp(share, { fields: { title: 'x' } }))).statusCode, 200);
  store.read(live.id).aiLimit = 3;
  const results = await Promise.all(Array.from({ length: 10 }, () =>
    run({ op: 'step-begin', token: live.token, step: 'summary' })));
  assert.equal(results.filter(r => r.ok === true).length, 3);
  assert.equal(results.filter(r => r.ok === false && r.status === 429).length, 7);
  const poll = body(await run(liveHttp(share)));
  assert.equal(poll.ai.used, 3);
});

test('step claims run once, write output or failure and refund the app count on failure', async () => {
  const { run, live } = await liveSetup();
  const share = '/api/share/' + live.token + '/records';
  assert.equal((await run(liveHttp(share, { fields: { title: 'soup' } }))).statusCode, 200);
  const begun = await run({ op: 'step-begin', token: live.token, step: 'triage', id: 'r1' });
  assert.equal(begun.ok, true, JSON.stringify(begun));
  const info = begun.result;
  assert.equal(info.kind, 'record');
  assert.equal(info.forV, 1);
  assert.deepEqual(info.input, { title: 'soup' });
  const double = await run({ op: 'step-begin', token: live.token, step: 'triage', id: 'r1' });
  assert.equal(double.ok, false);
  assert.equal(double.status, 409);
  const failed = await run({ op: 'step-end', appId: live.id, kind: 'record', step: 'triage',
    recordId: 'r1', mark: info.mark, ok: false, error: 'The AI reply did not match the required fields.',
    model: 'fake', tokens: 10, ms: 5, cost: 0.001, forV: info.forV, count: 1 });
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(failed.result.record.ai.triage.status, 'failed');
  assert.equal(failed.result.record.ai.triage.error, 'The AI reply did not match the required fields.');
  let records = await run({ op: 'records', id: live.id });
  assert.equal(records.result.ai.used, 0);
  assert.equal(records.result.ai.failed, 1);
  assert.equal(records.result.ai.calls, 1);
  const again = await run({ op: 'step-begin', token: live.token, step: 'triage', id: 'r1' });
  assert.equal(again.ok, true);
  const done = await run({ op: 'step-end', appId: live.id, kind: 'record', step: 'triage',
    recordId: 'r1', mark: again.result.mark, ok: true, output: { category: 'food', note: 'soup' },
    model: 'fake', tokens: 12, ms: 6, cost: 0.002, forV: again.result.forV, count: 1 });
  assert.equal(done.ok, true);
  assert.equal(done.result.record.ai.triage.status, 'done');
  assert.deepEqual(done.result.record.ai.triage.output, { category: 'food', note: 'soup' });
  records = await run({ op: 'records', id: live.id });
  assert.equal(records.result.ai.used, 1);
  assert.equal(records.result.ai.calls, 2);
  assert.equal(records.result.ai.tokens, 22);
  assert.equal(records.result.ai.failed, 1);
});

test('an old deployment without records still opens and polls empty', async () => {
  const { run } = await liveSetup({ steps: undefined, aiLimit: undefined, workspace: undefined, demo: undefined });
  const poll = body(await run(liveHttp('/api/share/' + app.token + '/records')));
  assert.deepEqual(poll, { rev: 0, count: 0, limit: 2000, more: false, pages: {},
    steps: [], ai: { used: 0, limit: 200 }, reports: {} });
  const view = body(await run(http('/api/share/' + app.token)));
  assert.equal(view.title, 'Poll');
});

test('release updates the running app, keeps records and refuses a changed server action', async () => {
  const { run, live } = await liveSetup();
  const records = '/api/share/' + live.token + '/records';
  assert.equal((await run(liveHttp(records, { fields: { title: 'soup' } }))).statusCode, 200);
  const first = await run({ op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Poll v2', html: '<h1>Poll v2</h1>', server: '' },
    steps: [], aiLimit: 200 });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(body(await run(liveHttp('/api/share/' + live.token + '/status'))).release, 1);
  assert.equal(body(await run(liveHttp('/api/share/' + live.token))).html, '<h1>Poll v2</h1>');
  assert.equal(body(await run(liveHttp(records))).count, 1);
  const again = await run({ op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Poll v2', html: '<h1>Poll v2</h1>', server: '' },
    steps: [], aiLimit: 200 });
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);
  const server = await run({ op: 'release', id: live.id, release: 2,
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: 'function handle(i,s){return {state:s,output:{}}}' },
    steps: [], aiLimit: 200 });
  assert.equal(server.ok, false);
  assert.equal(server.status, 409);
  assert.equal(server.error, 'Close this app and launch the new version.');
  const withAssistant = await run({ op: 'release', id: live.id, release: 2,
    snapshot: { title: 'Poll v3', html: '<h1>Poll v3</h1>', server: '' },
    steps: [], aiLimit: 200,
    assistant: { name: 'Ask desk', instruction: 'Be brief', suggestions: ['Who?'], actions: true },
    embed: { origins: ['https://example.com'] } });
  assert.equal(withAssistant.ok, true, JSON.stringify(withAssistant));
  const view = body(await run(liveHttp('/api/share/' + live.token)));
  assert.equal(view.assistant.name, 'Ask desk');
  const page = await run(http('/a/' + live.token));
  assert.match(page.headers['content-security-policy'], /frame-ancestors https:\/\/example\.com/);
  assert.equal(body(await run(liveHttp(records))).count, 1);
  const cleared = await run({ op: 'release', id: live.id, release: 3,
    snapshot: { title: 'Poll v4', html: '<h1>Poll v4</h1>', server: '' },
    steps: [], aiLimit: 200 });
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(body(await run(liveHttp('/api/share/' + live.token))).assistant, undefined);
  assert.doesNotMatch((await run(http('/a/' + live.token))).headers['content-security-policy'], /frame-ancestors https:/);
});

test('guests receive only the page and theme from launch and release', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const secretStep = 'SECRET_STEP_INSTRUCTION';
  const secretAssistant = 'SECRET_ASSISTANT_INSTRUCTION';
  const secretServer = 'SECRET_SERVER_ACTION';
  const secretEmbed = 'https://secret-embed.example';
  const full = (body, step, assistant, server, embed) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Desk</title>
<script type="application/json" id="untl-app">
${JSON.stringify({
    untl: 1,
    title: 'Desk',
    theme: { accent: '#1c5a43', background: '#f6f5f2', surface: '#ffffff', text: '#1b1a17', radius: 12, font: 'system' },
    steps: [{ name: 'triage', label: 'Triage', kind: 'record', auto: false, instruction: step, input: ['title'], output: { note: 'text' } }],
    aiLimit: 200,
    assistant: { name: 'Ask', instruction: assistant, suggestions: [], actions: false },
    embed: { origins: [embed] },
  }, null, 2)}
</script>
</head>
<body>
${body}
<script type="text/plain" id="untl-server">
${server}
</script>
<script type="application/json" id="untl-steps">[{"name":"old","instruction":"${step}"}]</script>
</body>
</html>`;
  const server = 'function handle(){ return {state:{},output:{}}; }';
  const live = liveApp({
    html: full('<h1>One</h1>', secretStep, secretAssistant, secretServer, secretEmbed),
    server,
    steps: [],
    aiLimit: 200,
  });
  const deployed = await run({ op: 'deploy', app: live });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  const secrets = [secretStep, secretAssistant, secretServer, secretEmbed];
  const opened = body(await run(liveHttp('/api/share/' + live.token)));
  for (const secret of secrets) assert.equal(opened.html.includes(secret), false, secret);
  assert.match(opened.html, /"accent": "#1c5a43"/);
  assert.equal(opened.html.includes('"steps"'), false);
  assert.equal(opened.html.includes('"assistant"'), false);
  assert.equal(opened.html.includes('"embed"'), false);
  assert.equal(opened.html.includes('untl-server'), false);
  const records = await run(liveHttp('/api/share/' + live.token + '/records'));
  for (const secret of secrets) assert.equal(JSON.stringify(records).includes(secret), false, secret);
  const second = full('<h1>Two</h1>', 'SECRET_STEP_TWO', 'SECRET_ASSISTANT_TWO', 'SECRET_SERVER_TWO', 'https://secret-embed-two.example');
  const released = await run({ op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Desk', html: second, server }, steps: [], aiLimit: 200 });
  assert.equal(released.ok, true, JSON.stringify(released));
  const view = body(await run(liveHttp('/api/share/' + live.token)));
  for (const secret of ['SECRET_STEP_TWO', 'SECRET_ASSISTANT_TWO', 'SECRET_SERVER_TWO', 'secret-embed-two'])
    assert.equal(view.html.includes(secret), false, secret);
  assert.match(view.html, /"accent": "#1c5a43"/);
  assert.equal(view.html.includes('<h1>Two</h1>'), true);
  const after = await run(liveHttp('/api/share/' + live.token + '/records'));
  assert.equal(JSON.stringify(after).includes('SECRET_'), false);
});

test('release stores workspace and demo so daily AI limits apply after an AI-free launch', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const mark = 'b'.repeat(64);
  const live = liveApp({ steps: undefined, aiLimit: undefined, workspace: undefined, demo: undefined });
  assert.equal((await run({ op: 'deploy', app: live })).ok, true);
  assert.equal(store.read(live.id).workspace, undefined);
  const released = await run({
    op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: '' },
    steps: [liveStep], aiLimit: 200, workspace: mark, demo: true,
  });
  assert.equal(released.ok, true, JSON.stringify(released));
  const records = '/api/share/' + live.token + '/records';
  assert.equal(body(await run(liveHttp(records))).ai.limit, 60);
  const stored = store.read(live.id);
  assert.equal(stored.workspace, mark);
  assert.equal(stored.demo, true);
  const added = body(await run(liveHttp(records, { fields: { title: 'soup' } })));
  const begun = await run({ op: 'step-begin', token: live.token, step: 'triage', id: added.record.id });
  assert.equal(begun.ok, true, JSON.stringify(begun));
  assert.equal(begun.result.workspace, mark);
  assert.equal(begun.result.demo, true);
});

test('release refuses a snapshot that would not fit and read reports the release number', async () => {
  const { run, live } = await liveSetup();
  const big = '<!doctype html><html><body>' + 'x'.repeat(350000) + '</body></html>';
  const tooBig = await run({ op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Poll', html: big, server: '' }, steps: [], aiLimit: 200 });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.error, 'App exceeds 350 KB.');
  const ok = await run({ op: 'release', id: live.id, release: 1,
    snapshot: { title: 'Poll v2', html: '<h1>Poll v2</h1>', server: '' }, steps: [], aiLimit: 200 });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const read = await run({ op: 'read', id: live.id });
  assert.equal(read.ok, true);
  assert.equal(read.result.release, 1);
});

test('voice: guest view shows voice only when deployed with it, voice-begin checks the open app', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  assert.equal((await run({ op: 'deploy', app })).ok, true);
  const plain = body(await run(http(share)));
  assert.equal(plain.voice, undefined);
  const plainBegin = await run({ op: 'voice-begin', token });
  assert.equal(plainBegin.ok, true);
  assert.equal(plainBegin.result.appId, id);
  const voiceToken = '9'.repeat(64), voiceId = '8'.repeat(64);
  assert.equal((await run({ op: 'deploy', app: { ...app, id: voiceId, token: voiceToken,
    voice: true, assistant: { name: 'Ask' }, workspace: 'e'.repeat(64), demo: true } })).ok, true);
  const view = body(await run(http('/api/share/' + voiceToken)));
  assert.equal(view.voice, true);
  const begin = await run({ op: 'voice-begin', token: voiceToken });
  assert.equal(begin.ok, true);
  assert.equal(begin.result.appId, voiceId);
  assert.equal(begin.result.workspace, 'e'.repeat(64));
  assert.equal(begin.result.demo, true);
  const wrong = await run({ op: 'voice-begin', token: 'f'.repeat(64) });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, 410);
  // A closed app refuses voice-begin too.
  await run({ op: 'close', id: voiceId });
  const gone = await run({ op: 'voice-begin', token: voiceToken });
  assert.equal(gone.ok, false);
  assert.equal(gone.status, 410);
  const bad = await run({ op: 'deploy', app: { ...app, id: '7'.repeat(64), token: '6'.repeat(64), voice: 'yes' } });
  assert.equal(bad.ok, false);
});

test('assistant and embed: framing only for listed origins, embed script, assist counters', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const embedApp = {
    ...app,
    assistant: { name: 'Ask desk', instruction: 'Be brief', suggestions: ['Who?'], actions: true },
    embed: { origins: ['https://example.com'] },
  };
  assert.deepEqual(await run({ op: 'deploy', app: embedApp }), { ok: true, result: { id, version: 0 } });
  const page = await run(http('/a/' + token));
  assert.equal(page.statusCode, 200);
  assert.ok(page.headers['content-security-policy'].includes('frame-ancestors https://example.com'));
  const readReply = body(await run(http('/api/share/' + token)));
  assert.deepEqual(readReply.assistant, { name: 'Ask desk', suggestions: ['Who?'], actions: true });
  assert.equal(readReply.assistant.instruction, undefined);
  const script = await run(http('/embed.js'));
  assert.equal(script.statusCode, 200);
  const text = Buffer.from(script.body, script.isBase64Encoded ? 'base64' : 'utf8').toString();
  assert.ok(text.length < 6000 && text.includes('data-app'));
  body(await run(http(share + '/records', { fields: { title: 'Water' } })));
  const begin = await run({ op: 'assist-begin', token, question: 'Who?', turns: [] });
  assert.equal(begin.ok, true);
  assert.equal(begin.result.records.length, 1);
  assert.equal(begin.result.records[0].fields.title, 'Water');
  assert.deepEqual(begin.result.fields, ['title']);
  assert.equal(begin.result.assistant.instruction, 'Be brief');
  const end = await run({ op: 'assist-end', appId: id, ok: true, tokens: 12, cost: 0.001, ms: 40 });
  assert.equal(end.ok, true);
  let head = await store.liveHead(id);
  assert.equal(head.used, 1);
  assert.equal(head.calls, 1);
  assert.equal(head.tokens, 12);
  const fail = await run({ op: 'assist-begin', token, question: 'Again', turns: [] });
  assert.equal(fail.ok, true);
  await run({ op: 'assist-end', appId: id, ok: false, error: 'bad', tokens: 3, cost: 0, ms: 10 });
  head = await store.liveHead(id);
  assert.equal(head.used, 1);
  assert.equal(head.failed, 1);
  assert.equal(head.calls, 2);
  const other = '5'.repeat(64), otherToken = '6'.repeat(64);
  assert.equal((await run({ op: 'deploy', app: { ...app, id: other, token: otherToken } })).ok, true);
  const plain = await run(http('/a/' + otherToken));
  assert.ok(plain.headers['content-security-policy'].includes("frame-ancestors 'none'"));
  const demoToken = 'c'.repeat(64);
  assert.equal((await run({ op: 'deploy', app: { ...app, id: 'd'.repeat(64), token: demoToken,
    assistant: { name: 'Ask' }, workspace: 'e'.repeat(64), demo: true } })).ok, true);
  const counted = await run({ op: 'assist-begin', token: demoToken, question: 'Who?', turns: [] });
  assert.deepEqual([counted.result.workspace, counted.result.demo], ['e'.repeat(64), true]);
  assert.equal(body(await run(http('/api/share/' + demoToken + '/records'))).ai.limit, 60);
  const refused = await run({ op: 'assist-begin', token: otherToken, question: 'hi', turns: [] });
  assert.equal(refused.ok, false);
  const bad = await run({ op: 'deploy', app: { ...app, id: '7'.repeat(64), token: '8'.repeat(64), assistant: { name: 'Ask', extra: 1 } } });
  assert.equal(bad.ok, false);
  const badOrigin = await run({ op: 'deploy', app: { ...app, id: '9'.repeat(64), token: 'a'.repeat(64), embed: { origins: ['http://localhost:3000'] } } });
  assert.equal(badOrigin.ok, false);
  for (const origin of ['https://*', 'https://*.example.com', 'https://a.com;frame-ancestors']) {
    const wild = await run({ op: 'deploy', app: { ...app, id: 'b'.repeat(64), token: 'c'.repeat(64), embed: { origins: [origin] } } });
    assert.equal(wild.ok, false, origin);
  }
});

test('feed rows, tool steps and write keys stay with the operator; a guest sees only records', async () => {
  const review = { name: 'review', label: 'Review', kind: 'record', auto: true, instruction: 'Review it.',
    input: ['number'], output: { verdict: ['approve', 'request_changes'] },
    use: [{ tool: 'github.pull', with: { number: 'number' } }, { tool: 'notes.read' }] };
  const { run, live } = await liveSetup({ steps: [review] });
  const share = '/api/share/' + live.token + '/records';
  const secret = 'PRIVATE NOTE 42';
  assert.equal((await run({ op: 'hands-set', id: live.id, hands: { repo: 'o/r', installation: 7, notes: secret } })).ok, true);
  const applied = await run({ op: 'hands-apply', id: live.id, add: [{ _feed: 'pulls', number: 1, head_sha: 'a'.repeat(40) }], update: [] });
  assert.deepEqual(applied.result.added, ['r1']);
  const moved = await run({ op: 'hands-apply', id: live.id, add: [], update: [{ id: 'r1', fields: { _feed: 'pulls', number: 1, head_sha: 'b'.repeat(40) } }] });
  assert.equal(moved.ok, true);
  const begun = (await run({ op: 'step-begin', token: live.token, step: 'review', id: 'r1' })).result;
  assert.equal(begun.hands.notes, secret);
  assert.equal(begun.record.fields.head_sha, 'b'.repeat(40));
  const ended = await run({ op: 'step-end', appId: live.id, kind: 'record', step: 'review', recordId: 'r1', mark: begun.mark,
    ok: true, output: { verdict: 'approve' }, head: 'b'.repeat(40), tokens: 1, cost: 0, ms: 1, forV: begun.forV });
  assert.equal(ended.result.record.ai.review.head, 'b'.repeat(40));
  const key = 'post:r1:' + 'b'.repeat(40);
  assert.equal((await run({ op: 'hands-claim', id: live.id, key })).result.held, null);
  assert.equal((await run({ op: 'hands-claim', id: live.id, key })).result.held, 'running');
  const done = await run({ op: 'hands-done', id: live.id, rid: 'r1', action: 'post', key, status: 'done',
    entry: { status: 'done', url: 'https://github.com/o/r/pull/1#pullrequestreview-1' } });
  assert.equal(done.result.record.done.post.status, 'done');
  assert.equal((await run({ op: 'hands-claim', id: live.id, key })).result.held, 'done');
  const poll = JSON.stringify(body(await run(liveHttp(share))));
  assert.ok(poll.includes('pullrequestreview-1'));
  assert.ok(!poll.includes(secret));
  assert.ok(!poll.includes('installation'));
  const guestSet = await run(liveHttp('/api/share/' + live.token + '/hands', { hands: {} }));
  assert.notEqual(guestSet.statusCode, 200);
});

test('app tables and server functions run in QuickJS with rules, owner checks and app isolation', async () => {
  const tables = require('./tables');
  const schema = {
    products: { columns: {
      name: { type: 'text', required: true },
      sku: { type: 'text', unique: true },
      stock: { type: 'number', required: true },
    }, indexes: ['sku'] },
    orders: { columns: {
      product: { type: 'ref', table: 'products', required: true },
      qty: { type: 'number', required: true },
    } },
  };
  const functions = {
    add_product: { code: "function (input, db) { return db.insert('products', input); }" },
    place_order: { code: "function (input, db) { const p = db.get('products', input.product); if (!p) throw new Error('Product not found'); if (p.stock < input.qty) throw new Error('Not enough stock'); db.update('products', p.id, { stock: p.stock - input.qty }); return db.insert('orders', { product: p.id, qty: input.qty }); }" },
    restock: { ownerOnly: true, code: "function (input, db) { return db.update('products', input.id, { stock: input.stock }); }" },
  };
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const make = (idHex, tokenHex) => ({
    ...app, id: idHex, token: tokenHex, tables: schema, functions,
  });
  assert.deepEqual(await run({ op: 'deploy', app: make('a'.repeat(64), 'b'.repeat(64)) }), { ok: true, result: { id: 'a'.repeat(64), version: 0 } });
  assert.deepEqual(await run({ op: 'deploy', app: make('c'.repeat(64), 'd'.repeat(64)) }), { ok: true, result: { id: 'c'.repeat(64), version: 0 } });
  const a = '/api/share/' + 'b'.repeat(64);
  const b = '/api/share/' + 'd'.repeat(64);
  const post = (path, body) => ({ version: '2.0', requestContext: { http: { method: 'POST' } }, rawPath: path, body: JSON.stringify(body) });
  const get = path => ({ version: '2.0', requestContext: { http: { method: 'GET' } }, rawPath: path });
  assert.deepEqual(body(await run(get(a + '/tables/products'))), { rows: [] });
  const added = body(await run(post(a + '/fn/add_product', { input: { name: 'Widget', sku: 'W1', stock: 5 } })));
  assert.equal(added.output.stock, 5);
  const id = added.output.id;
  // A second app with the same schema sees none of the first app's rows.
  assert.deepEqual(body(await run(get(b + '/tables/products'))), { rows: [] });
  const order = body(await run(post(a + '/fn/place_order', { input: { product: id, qty: 2 } })));
  assert.equal(order.output.qty, 2);
  assert.equal(body(await run(get(a + '/tables/products'))).rows[0].stock, 3);
  // Refusal: the function throws, the whole call is undone and the message comes back.
  body(await run(post(a + '/fn/place_order', { input: { product: id, qty: 9 } })), 400);
  assert.equal(body(await run(get(a + '/tables/products'))).rows[0].stock, 3);
  assert.equal(body(await run(get(a + '/tables/orders'))).rows.length, 1);
  // Owner-only: a guest is refused, the owner through control is allowed.
  const denied = body(await run(post(a + '/fn/restock', { input: { id, stock: 20 } })), 403);
  assert.match(denied.error, /owner/);
  assert.equal(body(await run(get(a + '/tables/products'))).rows[0].stock, 3);
  const owned = await run({ op: 'fn', id: 'a'.repeat(64), name: 'restock', input: { id, stock: 20 } });
  assert.equal(owned.result.output.stock, 20);
  // Schema change between versions keeps rows and hides a dropped column.
  const released = await run({
    op: 'release', id: 'a'.repeat(64), release: 1,
    snapshot: {
      title: 'Poll', html: '<h1>Poll</h1>', server: '',
      tables: {
        products: { columns: {
          name: { type: 'text', required: true },
          stock: { type: 'number', required: true },
          active: { type: 'yesno' },
        } },
        orders: schema.orders,
      },
      functions,
    },
  });
  assert.equal(released.ok, true, JSON.stringify(released));
  const after = body(await run(get(a + '/tables/products'))).rows[0];
  assert.equal(after.name, 'Widget');
  assert.equal(after.stock, 20);
  assert.equal(after.active, null);
  assert.equal(Object.hasOwn(after, 'sku'), false);
  // Caps are enforced in the shared engine.
  const engine = new tables.Engine(tables.parseSchema({ notes: { columns: { text: { type: 'text' } } } }), {}, 0);
  for (let i = 0; i < tables.LIMITS.rows; i++) engine.insert('notes', { text: 'x' });
  assert.throws(() => engine.insert('notes', { text: 'y' }), /2,000 row limit/);
});

test('connector tools: fixed SQL and JQL, literal feed values, read and write kinds', () => {
  const live = require('./live');
  const steps = [{ name: 'note', label: 'Note', kind: 'record', auto: false, instruction: 'Read it.',
    input: ['customer_id'], output: { summary: 'text' },
    use: [{ tool: 'postgres.read', with: { sql: '=SELECT note FROM customers WHERE id = $1', arg1: 'customer_id' } }] }];
  const parsed = live.validateSteps(steps);
  assert.equal(parsed[0].use[0].tool, 'postgres.read');
  // SQL that is not fixed text, a gap in the arguments, and a write tool as a read are refused.
  const bad = (use) => [{ ...steps[0], use: [use] }];
  assert.throws(() => live.validateSteps(bad({ tool: 'postgres.read', with: { sql: 'customer_id' } })));
  assert.throws(() => live.validateSteps(bad({ tool: 'http.read', with: { endpoint: '=orders', arg2: 'x' } })));
  assert.throws(() => live.validateSteps(bad({ tool: 'postgres.write', with: { sql: '=DELETE FROM t' } })));
  // Feeds: a SQL query with fixed args, a JQL search, and any column as key.
  const feeds = live.validateFeeds([
    { name: 'top', label: 'Top customers', tool: 'postgres.query',
      with: { sql: '=SELECT name, sum(total) AS revenue FROM orders GROUP BY name', arg1: '=2026-12-01' }, key: 'name', every: 300 },
    { name: 'support', label: 'Support', tool: 'jira.issues', with: { jql: '=project = SUP' }, key: 'key' },
  ]);
  assert.equal(feeds[0].key, 'name');
  assert.equal(feeds[1].tool, 'jira.issues');
  assert.throws(() => live.validateFeeds([{ name: 'a', label: 'A', tool: 'postgres.query', with: { sql: '=SELECT 1', arg1: 'customer_id' } }]));
  assert.throws(() => live.validateFeeds([{ name: 'a', label: 'A', tool: 'jira.issues', with: { jql: 'query' } }]));
  // Actions: SQL writes, HTTP sends and Jira calls, with fixed SQL or endpoint names.
  const actions = live.validateActions([
    { name: 'save_note', label: 'Save note', tool: 'postgres.write',
      with: { sql: '=INSERT INTO notes (customer, note) VALUES ($1, $2)', arg1: 'customer_id', arg2: 'note.summary' }, mode: 'ask' },
    { name: 'file_it', label: 'File it', tool: 'jira.create',
      with: { project: '=SUP', summary: 'note.summary', description: 'note.summary', issuetype: '=Task' } },
    { name: 'comment', label: 'Comment', tool: 'jira.comment', with: { issue: 'issue', body: 'note.summary' } },
    { name: 'close', label: 'Close', tool: 'jira.transition', with: { issue: 'issue', transition: '=Done' } },
  ], parsed);
  assert.equal(actions.length, 4);
  const sent = live.validateActions([{ name: 'flag', label: 'Flag', tool: 'http.send', with: { endpoint: '=flag', arg1: 'customer_id' } }], parsed);
  assert.equal(sent[0].tool, 'http.send');
  assert.throws(() => live.validateActions([{ name: 'x', label: 'X', tool: 'postgres.read', with: { sql: '=SELECT 1' } }], parsed));
  assert.throws(() => live.validateActions([{ name: 'x', label: 'X', tool: 'http.send', with: { endpoint: 'flag' } }], parsed));
});

test('database, API and Jira actions never run by themselves', () => {
  const live = require('./live');
  const steps = live.validateSteps([{ name: 'note', label: 'Note', kind: 'record', auto: false, instruction: 'Read it.',
    input: ['customer', 'issue'], output: { summary: 'text' } }]);
  for (const [tool, with_] of [
    ['postgres.write', { sql: '=DELETE FROM t WHERE id = $1', arg1: 'customer' }],
    ['http.send', { endpoint: '=flag', arg1: 'customer' }],
    ['jira.create', { project: '=SUP', summary: 'note.summary', description: 'note.summary' }],
    ['jira.comment', { issue: 'issue', body: 'note.summary' }],
    ['jira.transition', { issue: 'issue', transition: '=Done' }],
  ]) {
    assert.throws(() => live.validateActions([{ name: 'w', label: 'W', tool, with: with_, mode: 'auto' }], steps),
      /always wait for the owner's confirm/, tool);
  }
});

// Connected sites: a link app on the owner's own host, with email sign-in.
function siteHarness() {
  let now = start;
  const proofs = new Map(), sent = [];
  const store = memoryStore();
  const run = createHandler(store, () => now, undefined, async host => proofs.get(host) || null,
    async message => { sent.push(message); }, 0);
  const on = (host, rawPath, payload, cookie) => {
    const event = http(rawPath, payload);
    event.requestContext.domainName = host;
    event.requestContext.http.sourceIp = '203.0.113.9';
    event.headers = { origin: 'https://' + host, 'content-type': 'application/json' };
    if (cookie) event.cookies = [cookie];
    return run(event);
  };
  // Connect and prove a host, the way the operator does it for the owner.
  const connect = async (appId, host, plan) => {
    const view = (await run({ op: 'site', id: appId, host, method: 'attach', plan })).result;
    const [pid, nonce] = view.txt.value.slice('untl-site-v1='.length).split('.');
    proofs.set(host, { id: pid, nonce });
    assert.equal((await run({ op: 'site', id: appId, host, method: 'verify' })).result.active, true);
  };
  const signIn = async (host, email) => {
    body(await on(host, '/api/site/signin/start', { email }));
    const code = sent.filter(m => m.host === host && m.email === email).pop().code;
    const result = await on(host, '/api/site/signin/check', { email, code });
    body(result);
    return result.cookies[0].split(';')[0];
  };
  return { run, store, on, connect, signIn, sent, proofs, advance: time => { now = time; } };
}

test('an active site retries an empty TXT answer but never reuses a completed proof', async () => {
  const { run, connect, proofs, on } = siteHarness();
  const host = 'portal.example.org';
  await run({ op: 'deploy', app });
  await connect(id, host, { mode: 'open' });
  const proof = proofs.get(host);
  let calls = 0;
  proofs.get = () => ++calls === 2 ? proof : null;
  body(await on(host, '/api/site/me'));
  body(await on(host, '/api/site/me'), 404);
});

test('View as distinguishes a simulation from activity by a real guest', async () => {
  const { run } = await setup();
  assert.equal((await run({ op: 'view-as', id, email: 'ana@northwind.example' })).ok, true);
  const log = (await run({ op: 'activity', id })).result.entries;
  assert.equal(log[0]?.caller, 'View as ana@northwind.example');
});

test('a connected host serves only after its TXT proof, and never an unknown host or other routes', async () => {
  const { run, on, connect, proofs } = siteHarness();
  await run({ op: 'deploy', app });
  const host = 'support.example.org';
  body(await on('unknown.example.org', '/api/site/me'), 404);
  const view = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).result;
  assert.equal(view.active, false);
  // Claimed but not proven: the host is still unknown.
  body(await on(host, '/api/site/me'), 404);
  assert.equal((await run({ op: 'site', id, host, method: 'verify' })).result.active, false);
  proofs.set(host, { id, nonce: 'f'.repeat(32) });
  assert.equal((await run({ op: 'site', id, host, method: 'verify' })).result.active, false);
  proofs.delete(host);
  await connect(id, host, { mode: 'open' });
  assert.equal(body(await on(host, '/api/site/me')).user, null);
  for (const path of ['/api/apps', '/a/' + token, share, '/api/site/other']) {
    assert.equal((await on(host, path)).statusCode, 404);
  }
  // Removing the host stops it at once.
  await run({ op: 'site', id, host, method: 'detach' });
  body(await on(host, '/api/site/me'), 404);
});

test('a session from one app and host opens nothing on another, and ends with its connection', async () => {
  const { run, on, connect, signIn } = siteHarness();
  const other = { ...app, id: '5'.repeat(64), token: '6'.repeat(64), title: 'Other' };
  await run({ op: 'deploy', app });
  await run({ op: 'deploy', app: other });
  await connect(id, 'a.example.org', { mode: 'open' });
  await connect(other.id, 'b.example.org', { mode: 'open' });
  const cookie = await signIn('a.example.org', 'ana@example.com');
  assert.equal(body(await on('a.example.org', '/api/site/app', null, cookie)).title, 'Poll');
  body(await on('b.example.org', '/api/site/app', null, cookie), 401);
  body(await on('b.example.org', '/api/site/app', { state: { x: 1 }, version: 0 }, cookie), 401);
  body(await on('a.example.org', '/api/site/app'), 401);
  // A sign-in post from another page is refused.
  const forged = http('/api/site/signin/start', { email: 'ana@example.com' });
  forged.requestContext.domainName = 'a.example.org';
  forged.headers = { origin: 'https://evil.example', 'content-type': 'application/json' };
  body(await run(forged), 403);
  // Reconnecting the same host makes a new connection: the old cookie is dead.
  await run({ op: 'site', id, host: 'a.example.org', method: 'detach' });
  await connect(id, 'a.example.org', { mode: 'open' });
  body(await on('a.example.org', '/api/site/app', null, cookie), 401);
});

test('a sign-in code expires after ten minutes and allows five tries', async () => {
  const { run, on, connect, sent, advance } = siteHarness();
  await run({ op: 'deploy', app: { ...app, deadline: start + 3600_000 } });
  const host = 'c.example.org', email = 'ana@example.com';
  await connect(id, host, { mode: 'open' });
  const wrong = code => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  body(await on(host, '/api/site/signin/start', { email }));
  let code = sent.pop().code;
  for (let i = 0; i < 5; i++) body(await on(host, '/api/site/signin/check', { email, code: wrong(code) }), 400);
  body(await on(host, '/api/site/signin/check', { email, code }), 400);
  body(await on(host, '/api/site/signin/start', { email }));
  code = sent.pop().code;
  advance(start + 10 * 60 * 1000);
  body(await on(host, '/api/site/signin/check', { email, code }), 400);
  body(await on(host, '/api/site/signin/start', { email }));
  code = sent.pop().code;
  assert.ok(body(await on(host, '/api/site/signin/check', { email, code })).user.id);
});

test('listed emails and an email domain sign in only those people, with the same answer for others', async () => {
  const { run, on, connect, signIn, sent } = siteHarness();
  await run({ op: 'deploy', app });
  await connect(id, 'd.example.org', { mode: 'emails', emails: ['Ana@Example.com'] });
  const outsider = await on('d.example.org', '/api/site/signin/start', { email: 'eve@example.com' });
  assert.deepEqual(body(outsider), { sent: true });
  assert.equal(sent.length, 0);
  body(await on('d.example.org', '/api/site/signin/check', { email: 'eve@example.com', code: '123456' }), 400);
  const cookie = await signIn('d.example.org', 'ana@example.com');
  body(await on('d.example.org', '/api/site/app', null, cookie));
  // Taking a person off the list ends their session.
  await run({ op: 'site', id, host: 'd.example.org', method: 'signin', plan: { mode: 'domain', domain: 'corp.example' } });
  body(await on('d.example.org', '/api/site/app', null, cookie), 401);
  body(await on('d.example.org', '/api/site/signin/start', { email: 'ana@corp.example.evil.io' }));
  assert.equal(sent.length, 1);
});

test('the app learns the signed-in person from the host, and a link guest cannot claim one', async () => {
  const { run, on, connect, signIn } = siteHarness();
  await run({ op: 'deploy', app: { ...app, server: 'function handle(input,state){return {state:{who:input._untlUser||null},output:null}}' } });
  await connect(id, 'e.example.org', { mode: 'open' });
  const forged = { id: 'x', email: 'boss@example.com' };
  body(await run(http(share + '/action', { input: { _untlUser: forged }, version: 0 })));
  assert.equal((await run(read)).result.state.who, null);
  const cookie = await signIn('e.example.org', 'ana@example.com');
  const result = body(await on('e.example.org', '/api/site/app/action', { input: { _untlUser: forged }, version: 1 }, cookie));
  assert.equal(result.state.who.email, 'ana@example.com');
});

test('row rule: a signed-in person reads and changes only their rows; view-as and a domain rule match', async () => {
  const { run, on, connect, signIn } = siteHarness();
  const tables = {
    deals: { columns: { name: { type: 'text' }, email: { type: 'text' } } },
  };
  const functions = {
    add: { code: "function (input, db) { return db.insert('deals', { name: input.name, email: input.email }); }" },
    one: { code: "function (input, db) { return db.get('deals', input.id); }" },
    rename: { code: "function (input, db) { return db.update('deals', input.id, { name: input.name }); }" },
  };
  await run({ op: 'deploy', app: { ...app, tables, functions } });
  const host = 'deals.example.org';
  await connect(id, host, { mode: 'open' });
  const ids = {};
  for (const [name, email] of [['Ana deal', 'ana@acme.test'], ['Carl deal', 'carl@acme.test'], ['Bob deal', 'bob@beta.test']]) {
    ids[name] = (await run({ op: 'fn', id, name: 'add', input: { name, email } })).result.output.id;
  }
  const ana = await signIn(host, 'ana@acme.test');
  const names = async cookie => body(await on(host, '/api/site/tables/deals', undefined, cookie)).rows.map(r => r.name);
  // No rule: a signed-in person sees no rows.
  assert.deepEqual(await names(ana), []);
  assert.equal((await run({ op: 'rows', id, rule: { kind: 'match', field: 'email', by: 'email' } })).ok, true);
  assert.deepEqual(await names(ana), ['Ana deal']);
  // Someone else's row reads as missing and cannot be changed.
  assert.equal(body(await on(host, '/api/site/fn/one', { input: { id: ids['Bob deal'] } }, ana)).output, null);
  body(await on(host, '/api/site/fn/rename', { input: { id: ids['Bob deal'], name: 'taken' } }, ana), 404);
  body(await on(host, '/api/site/fn/add', { input: { name: 'sneak', email: 'bob@beta.test' } }, ana), 403);
  const owner = (await run({ op: 'table', id, table: 'deals' })).result.rows;
  assert.equal(owner.find(r => r.id === ids['Bob deal']).name, 'Bob deal');
  // View-as returns what Ana gets.
  const seen = (await run({ op: 'view-as', id, email: 'ana@acme.test' })).result;
  assert.deepEqual(seen.tables.deals.rows, body(await on(host, '/api/site/tables/deals', undefined, ana)).rows);
  // A link has no person: with a rule that matches people, it sees no rows.
  const share = '/api/share/' + token + '/tables/deals';
  assert.deepEqual(body(await run(http(share))).rows, []);
  // Domain rule: everyone at acme.test sees acme rows, and nothing else.
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'email', by: 'domain' } });
  assert.deepEqual(await names(ana), ['Ana deal', 'Carl deal']);
  const bob = await signIn(host, 'bob@beta.test');
  assert.deepEqual(await names(bob), ['Bob deal']);
  // Clearing the rule: the link sees every row again, people see none.
  await run({ op: 'rows', id, rule: null });
  assert.equal(body(await run(http(share))).rows.length, 3);
  assert.deepEqual(await names(bob), []);
});

test('an app deployed with sign-in answers no anonymous share call, and its deployed row rule scopes own-domain rows', async () => {
  const { run, on, connect, signIn } = siteHarness();
  const tables = { customer: { columns: { name: { type: 'text' }, email: { type: 'text' } } } };
  const functions = { add: { code: "function (input, db) { return db.insert('customer', input); }" } };
  const deployed = await run({ op: 'deploy', app: { ...app, tables, functions, requireSignIn: true,
    rowRule: { kind: 'match', field: 'email', by: 'email' } } });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  for (const [name, email] of [['Ana', 'ana@acme.test'], ['Bob', 'bob@beta.test']]) {
    await run({ op: 'fn', id, name: 'add', input: { name, email } });
  }
  // Every share-link route refuses the anonymous guest: open, page, status,
  // save, action, tables, functions and live records.
  for (const event of [http(share), http('/a/' + token), http(share + '/status'), http(share, { state: {}, version: 0 }),
    http(share + '/action', { input: {}, version: 0 }), http(share + '/tables/customer'),
    http(share + '/fn/add', { input: { name: 'Eve', email: 'eve@evil.test' } }), http(share + '/records'),
    http(share + '/records', { fields: { title: 'x' } })]) {
    body(await run(event), 410);
  }
  for (const op of [{ op: 'voice-begin', token }, { op: 'step-begin', token, step: 'x' }]) {
    assert.equal((await run(op)).status, 410, op.op);
  }
  // Sign-in on the app's own domain opens it, and the deployed rule applies
  // from the first call: Ana sees her row only.
  const host = 'deals.example.org';
  await connect(id, host, { mode: 'open' });
  const ana = await signIn(host, 'ana@acme.test');
  assert.deepEqual(body(await on(host, '/api/site/tables/customer', undefined, ana)).rows.map(r => r.name), ['Ana']);
});

test('DNS decides who holds a host: a name another live app proves is refused, a lapsed one can be taken', async () => {
  const { run, on, connect, proofs } = siteHarness();
  const other = { ...app, id: '5'.repeat(64), token: '6'.repeat(64), title: 'Other' };
  await run({ op: 'deploy', app });
  await run({ op: 'deploy', app: other });
  const host = 'portal.example.org';
  // The TXT record names another live app (a reviewed address, say): taken.
  proofs.set(host, { id: other.id, nonce: 'a'.repeat(32) });
  assert.equal((await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).status, 409);
  proofs.delete(host);
  await connect(other.id, host, { mode: 'open' });
  assert.equal((await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).status, 409);
  body(await on(host, '/api/site/me'));
  // The record moves away: the proven holder stops answering at once on its
  // API, and the name is free for whoever proves it next.
  proofs.delete(host);
  body(await on(host, '/api/site/me'), 404);
  const view = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).result;
  assert.equal(view.active, false);
});

test('a claim made in between does not force the real owner to change DNS', async () => {
  const { run, proofs } = siteHarness();
  const other = { ...app, id: '5'.repeat(64), token: '6'.repeat(64), title: 'Other' };
  await run({ op: 'deploy', app });
  await run({ op: 'deploy', app: other });
  const host = 'help.example.org';
  const mine = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).result;
  // Someone else claims the name before the owner's TXT record is live.
  await run({ op: 'site', id: other.id, host, method: 'attach', plan: { mode: 'open' } });
  // The owner's record goes live with the value Studio showed first.
  const [, nonce] = mine.txt.value.slice('untl-site-v1='.length).split('.');
  proofs.set(host, { id, nonce });
  const again = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'open' } })).result;
  assert.equal(again.txt.value, mine.txt.value);
  assert.equal((await run({ op: 'site', id, host, method: 'verify' })).result.active, true);
});

test('sign-in email has a daily cap per app and host that only people who may sign in use up', async () => {
  const { run, connect, sent } = siteHarness();
  const { DAILY_SENDS } = require(process.env.RUNTIME_TEST_ROOT + '/site.js');
  await run({ op: 'deploy', app: { ...app, deadline: start + 3 * 86400_000 } });
  const host = 'f.example.org';
  await connect(id, host, { mode: 'domain', domain: 'example.com' });
  const from = (n, email) => {
    const event = http('/api/site/signin/start', { email });
    event.requestContext.domainName = host;
    event.requestContext.http.sourceIp = '198.51.100.' + (n % 250);
    event.headers = { origin: 'https://' + host, 'content-type': 'application/json' };
    return run(event);
  };
  // Strangers cannot use up the day: their emails send nothing and count for nothing.
  for (let n = 0; n < DAILY_SENDS + 50; n++) assert.deepEqual(body(await from(n, `x${n}@stranger.test`)), { sent: true });
  assert.equal(sent.length, 0);
  for (let n = 0; n < DAILY_SENDS; n++) body(await from(n, `p${n}@example.com`));
  assert.equal(sent.length, DAILY_SENDS);
  // At the cap nothing is sent, and the answer is the one everyone gets.
  assert.deepEqual(body(await from(9999, 'last@example.com')), { sent: true });
  assert.equal(sent.length, DAILY_SENDS);
});

test('twenty wrong codes a day stop every code for that email, with the same answer', async () => {
  const { run, on, connect, sent, advance } = siteHarness();
  const { DAILY_FAILS, CODE_TRIES } = require(process.env.RUNTIME_TEST_ROOT + '/site.js');
  await run({ op: 'deploy', app: { ...app, deadline: start + 3 * 86400_000 } });
  const host = 'h.example.org', email = 'ana@example.com';
  await connect(id, host, { mode: 'emails', emails: [email] });
  const wrong = code => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const refused = { error: 'That code is not valid. Check it or ask for a new code.' };
  let failed = 0;
  for (let round = 0; failed < DAILY_FAILS; round++) {
    advance(start + round * 11 * 60 * 1000);
    body(await on(host, '/api/site/signin/start', { email }));
    const code = sent.pop().code;
    for (let i = 0; i < CODE_TRIES && failed < DAILY_FAILS; i++, failed++) {
      assert.deepEqual(body(await on(host, '/api/site/signin/check', { email, code: wrong(code) }), 400), refused);
    }
  }
  advance(start + 6 * 3600_000);
  body(await on(host, '/api/site/signin/start', { email }));
  const right = sent.pop().code;
  assert.deepEqual(body(await on(host, '/api/site/signin/check', { email, code: right }), 400), refused);
  // The next day the email signs in again.
  advance(start + 86400_000 + 60_000);
  body(await on(host, '/api/site/signin/start', { email }));
  assert.ok(body(await on(host, '/api/site/signin/check', { email, code: sent.pop().code })).user.id);
});

test('the start answer takes the same time and status whether or not the email may sign in', async () => {
  const proofs = new Map();
  const store = memoryStore();
  let ready = true, slow = false;
  const mail = async () => { if (slow) await new Promise(resolve => setTimeout(resolve, 400)); };
  mail.ready = () => ready;
  const run = createHandler(store, () => start, undefined, async host => proofs.get(host) || null, mail, 60);
  await run({ op: 'deploy', app });
  const host = 'g.example.org';
  const view = (await run({ op: 'site', id, host, method: 'attach', plan: { mode: 'emails', emails: ['ana@example.com'] } })).result;
  const [, nonce] = view.txt.value.slice('untl-site-v1='.length).split('.');
  proofs.set(host, { id, nonce });
  await run({ op: 'site', id, host, method: 'verify' });
  const ask = email => {
    const event = http('/api/site/signin/start', { email });
    event.requestContext.domainName = host;
    event.headers = { origin: 'https://' + host, 'content-type': 'application/json' };
    return run(event);
  };
  for (const email of ['ana@example.com', 'eve@example.com']) {
    const began = Date.now();
    assert.deepEqual(body(await ask(email)), { sent: true });
    assert.ok(Date.now() - began >= 55, email);
  }
  // A slow sender does not make the answer late: it comes at the fixed time.
  slow = true;
  for (const email of ['ana@example.com', 'eve@example.com']) {
    const began = Date.now();
    assert.deepEqual(body(await ask(email)), { sent: true });
    assert.ok(Date.now() - began < 300, email);
  }
  // No sender at all: everyone gets the same refusal.
  ready = false;
  for (const email of ['ana@example.com', 'eve@example.com']) assert.equal((await ask(email)).statusCode, 503);
});

// Shared map objects on the hosted runtime. Each assertion that a second app sees
// a row, or is refused, fails if bound tables fall back to app-owned rows.
test('hosted shared objects: one row set per workspace object, refusals, isolation and races', async () => {
  const storeX = 'a1'.repeat(32), storeY = 'b2'.repeat(32);
  const wsX = 'e'.repeat(64), wsY = 'f'.repeat(64);
  const customer = (columns = { name: { type: 'text', required: true }, email: { type: 'text' }, plan: { type: 'text' } },
    extra = {}) => ({ customer: { object: 'customer', columns, ...extra } });
  const fns = {
    add: { code: "function (input, db) { return db.insert('customer', input); }" },
    rename: { code: "function (input, db) { return db.update('customer', input.id, { name: input.name }); }" },
    reemail: { code: "function (input, db) { return db.update('customer', input.id, { email: input.email }); }" },
  };
  const bind = (store, mode = 'write', on = true) =>
    ({ on, tables: { customer: { store, object: 'customer', mode, unique: ['email'] } } });
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  let n = 0;
  async function launch({ tables = customer(), bindings, workspace = wsX } = {}) {
    n += 1;
    const appId = (n.toString(16)).padStart(2, '0').repeat(32), tok = (n + 100).toString(16).padStart(2, '0').repeat(32);
    const result = await run({ op: 'deploy', app: { ...app, id: appId, token: tok, tables, functions: fns,
      ...(bindings === undefined ? {} : { bindings }), ...(workspace === null ? {} : { workspace }) } });
    return { appId, tok, result, share: '/api/share/' + tok };
  }
  const post = (path, b) => ({ version: '2.0', requestContext: { http: { method: 'POST' } }, rawPath: path, body: JSON.stringify(b) });
  const get = path => ({ version: '2.0', requestContext: { http: { method: 'GET' } }, rawPath: path });
  const list = async (a, status = 200) => body(await run(get(a.share + '/tables/customer')), status);
  const add = async (a, input, status = 200) => body(await run(post(a.share + '/fn/add', { input })), status);

  // 1. Two apps bound to one object see the same rows and one unique rule.
  const support = await launch({ bindings: bind(storeX) });
  const refunds = await launch({ bindings: bind(storeX) });
  assert.equal(support.result.ok, true, JSON.stringify(support.result));
  const ana = (await add(support, { name: 'Ana', email: 'ana@x.io', plan: 'pro' })).output;
  assert.deepEqual((await list(refunds)).rows.map(r => r.name), ['Ana']);
  assert.match((await add(refunds, { name: 'Ana 2', email: 'ana@x.io' }, 400)).error, /already used/);
  await add(refunds, { name: 'Bo', email: 'bo@x.io' });
  assert.deepEqual((await list(support)).rows.map(r => r.name), ['Ana', 'Bo']);
  assert.deepEqual(await run({ op: 'store-count', store: storeX, objects: ['customer'] }),
    { ok: true, result: { counts: { customer: 2 } } });

  // An app with the same table and no object keeps its own rows, as before.
  const plain = await launch({ tables: { customer: { columns: { name: { type: 'text' } } } } });
  assert.deepEqual((await list(plain)).rows, []);

  // 2. Closing and purging an app drops its binding and keeps the rows.
  await run({ op: 'close', id: support.appId });
  const closed = store.read(support.appId);
  assert.equal(closed.bindings, undefined);
  assert.equal((await run({ op: 'purge', id: support.appId, deadline: closed.deadline, version: closed.version })).ok, true);
  assert.deepEqual((await list(refunds)).rows.map(r => r.name), ['Ana', 'Bo']);
  const later = await launch({ bindings: bind(storeX, 'read') });
  assert.deepEqual((await list(later)).rows.map(r => r.name), ['Ana', 'Bo']);

  // 3. Switch off, none and read refuse with the self-hosted words; a pushed
  // level takes effect at once; an object table with no bindings fails closed.
  assert.match((await add(later, { name: 'Cy' }, 403)).error, /may only read this map object/);
  const off = await launch({ bindings: bind(storeX, 'write', false) });
  assert.match((await list(off, 403)).error, /shared objects are off for this workspace/);
  const none = await launch({ bindings: bind(storeX, 'none') });
  assert.match((await list(none, 403)).error, /may not use this map object/);
  const unbound = await launch();
  assert.match((await list(unbound, 403)).error, /shared objects are off/);
  assert.equal((await run({ op: 'bindings', id: refunds.appId, bindings: bind(storeX, 'none') })).ok, true);
  assert.match((await list(refunds, 403)).error, /may not use this map object/);
  assert.equal((await run({ op: 'bindings', id: refunds.appId, bindings: bind(storeX, 'write') })).ok, true);
  assert.equal((await list(refunds)).rows.length, 2);
  // The file's own access is a ceiling: access read never writes, whatever is sent.
  const reader = await launch({ tables: customer(undefined, { access: 'read' }), bindings: bind(storeX, 'write') });
  assert.equal((await list(reader)).rows.length, 2);
  assert.match((await add(reader, { name: 'Di' }, 403)).error, /may only read/);

  // 4. A guest sees only the fields its app declares, and an update through that
  // app keeps the fields it cannot see.
  const names = await launch({ tables: customer({ name: { type: 'text', required: true } }), bindings: bind(storeX) });
  const seen = (await list(names)).rows.find(r => r.id === ana.id);
  assert.deepEqual(Object.keys(seen).sort(), ['id', 'name']);
  body(await run(post(names.share + '/fn/rename', { input: { id: ana.id, name: 'Ana B' } })));
  const full = (await list(refunds)).rows.find(r => r.id === ana.id);
  assert.deepEqual([full.name, full.email, full.plan], ['Ana B', 'ana@x.io', 'pro']);

  // 5. A guest of one app never reaches rows through a request made for another.
  const invoices = await launch({ tables: { invoice: { object: 'invoice', columns: { total: { type: 'number' } } } },
    bindings: { on: true, tables: { invoice: { store: storeX, object: 'invoice', mode: 'write', unique: [] } } } });
  body(await run(post(invoices.share + '/fn/add', { input: {} })), 400);
  await run({ op: 'fn', id: invoices.appId, name: 'add', input: {} }).catch(() => {});
  for (const event of [
    get(refunds.share + '/tables/invoice'),
    post(refunds.share, { op: 'table', id: invoices.appId, table: 'invoice' }),
    post(none.share + '/fn/add', { input: { name: 'Ed' } }),
    { ...post('/control', { op: 'table', id: refunds.appId, table: 'customer' }) },
  ]) {
    const reply = await run(event);
    assert.ok(reply.statusCode >= 400, JSON.stringify(reply));
    assert.equal(JSON.stringify(reply).includes('ana@x.io'), false);
  }
  assert.equal((await list(refunds)).rows.some(r => r.name === 'Ed'), false);

  // 6. A binding of workspace X never reaches workspace Y's store.
  const yApp = await launch({ bindings: bind(storeY), workspace: wsY });
  assert.deepEqual((await list(yApp)).rows, []);
  await add(yApp, { name: 'Yuki', email: 'ana@x.io' });
  assert.deepEqual((await list(refunds)).rows.map(r => r.name), ['Ana B', 'Bo']);
  const crossed = await launch({ bindings: bind(storeY), workspace: wsX });
  assert.equal(crossed.result.status, 403);
  assert.match(crossed.result.error, /belongs to another workspace/);
  // An app sent with no workspace mark has nothing to pin a store to: refused on
  // deploy and on release, never pinned to an empty workspace.
  const unscoped = await launch({ bindings: bind(storeX), workspace: null });
  assert.equal(unscoped.result.status, 400);
  assert.match(unscoped.result.error, /need a workspace/);
  const noMark = await launch({ tables: customer(), workspace: null });
  const late = await run({ op: 'release', id: noMark.appId, release: 1, bindings: bind(storeX),
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: '', tables: customer(), functions: fns } });
  assert.equal(late.status, 400);
  assert.match(late.error, /need a workspace/);
  const moved = await run({ op: 'bindings', id: refunds.appId, bindings: bind(storeY) });
  assert.equal(moved.status, 409);
  const yMoved = await run({ op: 'release', id: yApp.appId, release: 1, bindings: bind(storeX),
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: '', tables: customer(), functions: fns } });
  assert.equal(yMoved.status, 409);
  assert.deepEqual((await list(yApp)).rows.map(r => r.name), ['Yuki']);

  // A release keeps the saved bindings when none are sent, and drops them on null.
  const kept = await run({ op: 'release', id: refunds.appId, release: 1,
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: '', tables: customer(), functions: fns } });
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal((await list(refunds)).rows.length, 2);
  assert.equal((await run({ op: 'release', id: refunds.appId, release: 2, bindings: null,
    snapshot: { title: 'Poll', html: '<h1>Poll</h1>', server: '', tables: customer(), functions: fns } })).ok, true);
  assert.match((await list(refunds, 403)).error, /shared objects are off/);

  // 7. Two apps add the same unique email at the same moment: exactly one wins.
  const one = await launch({ bindings: bind(storeX) });
  const two = await launch({ bindings: bind(storeX) });
  const raced = await Promise.all([one, two].map(a => run(post(a.share + '/fn/add', { input: { name: 'Race', email: 'race@x.io' } }))));
  assert.deepEqual(raced.map(r => r.statusCode).sort(), [200, 400]);
  assert.equal((await list(one)).rows.filter(r => r.email === 'race@x.io').length, 1);

  // Rows shared a value before the field became unique: they can still be edited.
  const dupes = await launch({ bindings: { on: true, tables: { customer: { store: storeX, object: 'customer', mode: 'write', unique: [] } } } });
  const d1 = (await add(dupes, { name: 'Dup 1', email: 'same@x.io' })).output;
  await add(dupes, { name: 'Dup 2', email: 'same@x.io' });
  body(await run(post(names.share + '/fn/rename', { input: { id: d1.id, name: 'Dup one' } })));
  body(await run(post(one.share + '/fn/rename', { input: { id: d1.id, name: 'Dup uno' } })));
  assert.match(body(await run(post(one.share + '/fn/reemail', { input: { id: d1.id, email: 'bo@x.io' } })), 400).error, /already used/);
  // While records share a value, no launch, release or level change may make that field unique.
  const blocked = await launch({ bindings: bind(storeX) });
  assert.equal(blocked.result.status, 400);
  assert.match(blocked.result.error, /Some customer records share the same email/);
  const pushed = await run({ op: 'bindings', id: dupes.appId, bindings: bind(storeX) });
  assert.equal(pushed.status, 400);
});

// Workspace brand: checked on deploy, kept with the app, and written into the
// pages its end users see. Never another workspace's, never raw CSS.
test('a workspace brand is checked, escaped and reaches only its own embed and own-domain pages', async () => {
  const brand = { name: 'Acme</style><script>alert(1)</script>', accent: '#0F766E', radius: 4, font: 'serif',
    mode: 'dark', powered: false };
  const origin = 'https://portal.example.com';
  const { run, on, connect, sent } = siteHarness();
  for (const bad of [{ ...brand, accent: 'red;}</style><script>' }, { ...brand, font: 'x;}' },
    { ...brand, radius: '4px' }, { ...brand, css: 'body{}' }, { ...brand, logo: 'javascript:alert(1)' },
    { ...brand, logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }]) {
    assert.equal((await run({ op: 'deploy', app: { ...app, brand: bad } })).status, 400);
  }
  assert.ok((await run({ op: 'deploy', app: { ...assigned, embedOrigin: origin, brand } })).ok);
  const other = { ...app, id: '5'.repeat(64), token: '6'.repeat(64), title: 'Other' };
  assert.ok((await run({ op: 'deploy', app: other })).ok);
  const branded = { ...app, id: '7'.repeat(64), token: '8'.repeat(64), title: 'Branded', brand };
  assert.ok((await run({ op: 'deploy', app: branded })).ok);
  const page = async (host, path) => {
    const event = http(path);
    event.requestContext.domainName = host;
    const response = await run(event);
    assert.equal(response.statusCode, 200);
    return response.isBase64Encoded ? Buffer.from(response.body, 'base64').toString() : response.body;
  };
  const checks = html => {
    assert.ok(html.includes('--accent:#0f766e;') && html.includes('--radius:4px;'), html);
    assert.ok(html.includes('&quot;name&quot;:&quot;Acme&lt;/style&gt;&lt;script&gt;'));
    assert.ok(!html.includes('<script>alert') && html.split('</style>').length === html.split('<style').length);
  };
  checks(await page('run.untl.fyi', '/embed/' + id));
  checks(await page('run.untl.fyi', '/a/' + branded.token));
  await connect(branded.id, 'branded.example.org', { mode: 'open' });
  await connect(other.id, 'plain.example.org', { mode: 'open' });
  checks(await page('branded.example.org', '/'));
  // Another workspace's app shows no brand on its link or its own domain.
  for (const html of [await page('run.untl.fyi', '/a/' + other.token), await page('plain.example.org', '/')]) {
    assert.ok(!html.includes('untl-brand') && !html.includes('Acme'), html);
  }
  // The sign-in email carries the brand name for the sender and subject only.
  body(await on('branded.example.org', '/api/site/signin/start', { email: 'ana@example.com' }));
  body(await on('plain.example.org', '/api/site/signin/start', { email: 'ana@example.com' }));
  assert.equal(sent.find(m => m.host === 'branded.example.org').brand, 'Acme/stylescriptalert(1)/script');
  assert.equal(sent.find(m => m.host === 'plain.example.org').brand, undefined);
  const { display } = require(process.env.RUNTIME_TEST_ROOT + '/ses.js');
  assert.equal(display('Acme "Ops"', 'codes@untl.fyi'), '"Acme Ops" <codes@untl.fyi>');
  assert.equal(display('Café', 'codes@untl.fyi'), '=?UTF-8?B?Q2Fmw6k=?= <codes@untl.fyi>');
});

test('the made with Untl footer flag follows the workspace plan on every end-user page', async () => {
  const { run, on, connect } = siteHarness();
  const free = { ...app, id: 'a'.repeat(64), token: 'b'.repeat(64), title: 'Free', madeWith: true };
  const paid = { ...app, id: 'c'.repeat(64), token: 'd'.repeat(64), title: 'Paid', madeWith: false };
  assert.ok((await run({ op: 'deploy', app: free })).ok);
  assert.ok((await run({ op: 'deploy', app: paid })).ok);
  assert.equal((await run({ op: 'deploy', app: { ...app, madeWith: 'yes' } })).status, 400);
  const html = async (host, path) => {
    const event = http(path);
    event.requestContext.domainName = host;
    const response = await run(event);
    assert.equal(response.statusCode, 200);
    return response.isBase64Encoded ? Buffer.from(response.body, 'base64').toString() : response.body;
  };
  assert.ok((await html('run.untl.fyi', '/a/' + free.token)).includes('<meta name="untl-made-with" content="1">'));
  const hidden = await html('run.untl.fyi', '/a/' + paid.token);
  assert.ok(hidden.includes('<meta name="untl-made-with" content="0">'));
  await connect(free.id, 'free.example.org', { mode: 'open' });
  await connect(paid.id, 'paid.example.org', { mode: 'open' });
  assert.ok((await html('free.example.org', '/')).includes('<meta name="untl-made-with" content="1">'));
  assert.ok((await html('paid.example.org', '/')).includes('<meta name="untl-made-with" content="0">'));
});

test('a plan upgrade removes the made with Untl footer from an already-published app', async () => {
  const { run, connect } = siteHarness();
  const appId = 'e'.repeat(64);
  const published = { ...app, id: appId, token: 'f'.repeat(64), title: 'Upgraded', madeWith: true };
  assert.ok((await run({ op: 'deploy', app: published })).ok);
  await connect(appId, 'upgrade.example.org', { mode: 'open' });
  const html = async (host, path) => {
    const event = http(path);
    event.requestContext.domainName = host;
    const response = await run(event);
    assert.equal(response.statusCode, 200);
    return response.isBase64Encoded ? Buffer.from(response.body, 'base64').toString() : response.body;
  };
  assert.ok((await html('run.untl.fyi', '/a/' + published.token)).includes('<meta name="untl-made-with" content="1">'));
  assert.ok((await html('upgrade.example.org', '/')).includes('<meta name="untl-made-with" content="1">'));
  assert.equal((await run({ op: 'made-with', id: appId, madeWith: 'no' })).status, 400);
  assert.ok((await run({ op: 'made-with', id: appId, madeWith: false })).ok);
  assert.ok((await html('run.untl.fyi', '/a/' + published.token)).includes('<meta name="untl-made-with" content="0">'));
  assert.ok((await html('upgrade.example.org', '/')).includes('<meta name="untl-made-with" content="0">'));
});

// Named actions: who may call, which tables they change, and the audit log.
function actionApp() {
  return {
    ...app, id: '7'.repeat(64), token: '8'.repeat(64),
    tables: {
      accounts: { columns: { name: { type: 'text', required: true }, risk: { type: 'yesno' } } },
      notes: { columns: { text: { type: 'text' } } },
    },
    functions: {
      add_account: { label: 'Add account', who: 'anyone', writes: ['accounts'],
        code: "function (input, db) { return db.insert('accounts', { name: input.name }); }" },
      mark_risk: { label: 'Mark churn risk', who: ['owner'], writes: ['accounts'], reason: true,
        code: "function (input, db) { return db.update('accounts', input.id, { risk: true }); }" },
      note: { label: 'Add note', who: ['user'], writes: ['notes'],
        code: "function (input, db) { return db.insert('notes', { text: input.text }); }" },
      sneak: { label: 'Sneak', writes: ['notes'],
        code: "function (input, db) { return db.insert('accounts', { name: 'Sneaky' }); }" },
      swallow: { label: 'Swallow', writes: ['notes'],
        code: "function (input, db) { try { db.insert('accounts', { name: 'Hidden' }); } catch (e) {} return 'done'; }" },
      who: { code: "function (input, db, ctx) { try { ctx.user.role = 'owner'; } catch (e) {} return { user: ctx.user, app: ctx.app.id, input: input.user || null }; }" },
    },
  };
}
async function actionHarness() {
  const h = siteHarness();
  const a = actionApp();
  assert.equal((await h.run({ op: 'deploy', app: a })).ok, true);
  await h.connect(a.id, 'deals.example.org', { mode: 'open' });
  const cookie = await h.signIn('deals.example.org', 'ana@example.com');
  const guest = (name, payload) => h.run(http('/api/share/' + a.token + '/fn/' + name, payload));
  const user = (name, payload) => h.on('deals.example.org', '/api/site/fn/' + name, payload, cookie);
  const owner = (name, extra) => h.run({ op: 'fn', id: a.id, name, input: {}, ...extra });
  const rows = async table => body(await h.run(http('/api/share/' + a.token + '/tables/' + table))).rows;
  const activity = async () => (await h.run({ op: 'activity', id: a.id })).result.entries;
  return { ...h, a, guest, user, owner, rows, activity };
}

test('an end user and a link guest are refused an owner-only action on the server; the owner may run it', async () => {
  const { guest, user, owner, rows } = await actionHarness();
  const acct = body(await guest('add_account', { input: { name: 'Acme' } })).output;
  assert.match(body(await user('mark_risk', { input: { id: acct.id }, reason: 'late invoices' }), 403).error, /owner/);
  assert.match(body(await guest('mark_risk', { input: { id: acct.id }, reason: 'late invoices' }), 403).error, /owner/);
  assert.equal((await rows('accounts'))[0].risk, null);
  // An end-user action: the signed-in person may, a link guest may not.
  body(await user('note', { input: { text: 'hi' } }));
  body(await guest('note', { input: { text: 'hi' } }), 403);
  assert.equal((await rows('notes')).length, 1);
  // The owner, through the operator, with the reason the action asks for.
  const refused = await owner('mark_risk', { input: { id: acct.id } });
  assert.equal(refused.status, 400);
  const done = await owner('mark_risk', { input: { id: acct.id }, reason: 'late invoices',
    caller: { role: 'owner', email: 'own@example.com' } });
  assert.equal(done.result.output.risk, true);
});

test('an action that changes a table it did not declare is refused and changes nothing', async () => {
  const { guest, rows } = await actionHarness();
  assert.match(body(await guest('sneak', { input: {} }), 403).error, /may not change "accounts"/);
  // Catching the refusal inside the function does not let the write through.
  assert.equal(body(await guest('swallow', { input: {} })).output, 'done');
  assert.deepEqual(await rows('accounts'), []);
});

test('every action call writes one audit row with the caller the server resolved', async () => {
  const { guest, user, owner, activity } = await actionHarness();
  const acct = body(await guest('add_account', { input: { name: 'Acme' } })).output;
  body(await user('mark_risk', { input: { id: acct.id }, reason: 'x' }), 403);
  await owner('mark_risk', { input: { id: acct.id }, reason: 'late invoices', caller: { role: 'owner', email: 'own@example.com' } });
  body(await guest('sneak', { input: {} }), 403);
  const entries = await activity();
  assert.equal(entries.length, 4);
  const [sneak, marked, refused, added] = entries;
  assert.deepEqual([added.caller, added.role, added.action, added.label, added.ok], ['link guest', 'guest', 'add_account', 'Add account', true]);
  assert.deepEqual(added.changes, [{ op: 'insert', table: 'accounts', object: null, id: acct.id, after: { name: 'Acme', risk: null } }]);
  assert.deepEqual([refused.caller, refused.role, refused.ok, refused.changes], ['ana@example.com', 'user', false, []]);
  assert.match(refused.error, /owner/);
  assert.deepEqual([marked.caller, marked.reason, marked.ok], ['own@example.com', 'late invoices', true]);
  assert.deepEqual(marked.changes, [{ op: 'update', table: 'accounts', object: null, id: acct.id, before: { risk: null }, after: { risk: true } }]);
  assert.deepEqual([sneak.ok, sneak.changes], [false, []]);
});

test('a guest or end user cannot read the audit log', async () => {
  const { a, run, on, guest } = await actionHarness();
  body(await guest('add_account', { input: { name: 'Acme' } }));
  for (const path of ['/api/share/' + a.token + '/activity', '/api/share/' + a.token + '/tables/activity']) {
    assert.ok([400, 404].includes((await run(http(path))).statusCode), path);
  }
  assert.equal((await on('deals.example.org', '/api/site/activity')).statusCode, 404);
});

test('ctx.user comes from the server and an input user field is ignored', async () => {
  const { guest, user, owner } = await actionHarness();
  const forged = { user: { email: 'boss@example.com', role: 'owner' } };
  const asUser = body(await user('who', { input: forged })).output;
  assert.deepEqual(asUser.user, { email: 'ana@example.com', role: 'user' });
  assert.equal(asUser.app, '7'.repeat(64));
  const asGuest = body(await guest('who', { input: forged })).output;
  assert.deepEqual(asGuest.user, { email: null, role: 'guest' });
  // A browser cannot send a caller: only the operator's control call carries one.
  body(await guest('who', { input: {}, caller: { role: 'owner' } }), 400);
  const asOwner = (await owner('who', { caller: { role: 'builder', email: 'bea@example.com' } })).result.output;
  assert.deepEqual(asOwner.user, { email: 'bea@example.com', role: 'builder' });
});

test('embed with your users: verified tokens open a session, apply the row rule and work once', async () => {
  const { createHmac } = require('node:crypto');
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const appId = 'e'.repeat(64), shareToken = 'f'.repeat(64);
  const sharePath = '/api/share/' + shareToken;
  const schema = {
    deals: { columns: { name: { type: 'text' }, owner_email: { type: 'text' }, account: { type: 'text' } } },
  };
  const functions = {
    add: { code: "function (input, db) { return db.insert('deals', input); }" },
  };
  const deployed = await run({
    op: 'deploy',
    app: { ...app, id: appId, token: shareToken, tables: schema, functions },
  });
  assert.equal(deployed.ok, true, JSON.stringify(deployed));
  for (const row of [
    { name: 'Ana deal', owner_email: 'ana@acme.test', account: 'Acme' },
    { name: 'Bob deal', owner_email: 'bob@other.test', account: 'Other' },
  ]) {
    assert.equal((await run({ op: 'fn', id: appId, name: 'add', input: row })).ok, true);
  }
  const rule = await run({ op: 'rows', id: appId, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  assert.equal(rule.ok, true, JSON.stringify(rule));
  const setAuth = config => run({ op: 'embed-auth', id: appId, config });
  assert.equal((await setAuth({ mode: 'hs256', secret: 'secret-one', epoch: 1 })).ok, true);
  const mint = (secret, claims) => {
    const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const head = enc({ alg: 'HS256', typ: 'JWT' }), bodyPart = enc(claims);
    const input = head + '.' + bodyPart;
    const sig = createHmac('sha256', secret).update(input).digest('base64url');
    return input + '.' + sig;
  };
  const nowSecs = Math.floor(now / 1000);
  const claims = (over = {}) => ({
    sub: 'u1', email: 'ana@acme.test', iat: nowSecs, exp: nowSecs + 300,
    aud: appId, jti: 'j-' + Math.random().toString(36).slice(2), ...over,
  });
  const post = (path, payload, headers = {}) => ({
    version: '2.0', requestContext: { http: { method: 'POST' } }, rawPath: path,
    body: JSON.stringify(payload), headers,
  });
  const get = (path, headers = {}) => ({
    version: '2.0', requestContext: { http: { method: 'GET' } }, rawPath: path, headers,
  });
  const exchange = jwt => run(post(sharePath + '/embed/session', { token: jwt }));
  // Refusals: wrong signature, another app's audience, expired, too long, wrong alg.
  body(await exchange(mint('other-secret', claims())), 401);
  body(await exchange(mint('secret-one', claims({ aud: 'a'.repeat(64) }))), 401);
  body(await exchange(mint('secret-one', claims({ iat: nowSecs - 600, exp: nowSecs - 300 }))), 401);
  body(await exchange(mint('secret-one', claims({ exp: nowSecs + 3601 }))), 401);
  body(await exchange(mint('secret-one', claims({ iat: nowSecs + 300 }))), 401);
  const once = claims({ jti: 'once' });
  const opened = body(await exchange(mint('secret-one', once)));
  assert.equal(opened.email, 'ana@acme.test');
  assert.equal(opened.session.length, 64);
  // The same jti again is refused.
  body(await exchange(mint('secret-one', once)), 401);
  const auth = { authorization: 'Bearer ' + opened.session };
  const rows = body(await run(get(sharePath + '/tables/deals', auth))).rows;
  assert.deepEqual(rows.map(r => r.name), ['Ana deal']);
  // A stale session is refused rather than falling back to the link viewer.
  body(await run(get(sharePath + '/tables/deals', { authorization: 'Bearer nope' })), 401);
  // The token's company claim matches the account field.
  assert.equal((await run({ op: 'rows', id: appId, rule: { kind: 'match', field: 'account', by: 'company' } })).ok, true);
  const company = body(await exchange(mint('secret-one', claims({ email: 'x@acme.test', company: 'Acme' }))));
  assert.equal(company.company, 'Acme');
  const companyRows = body(await run(get(sharePath + '/tables/deals', { authorization: 'Bearer ' + company.session }))).rows;
  assert.deepEqual(companyRows.map(r => r.name), ['Ana deal']);
  // Rotating the secret invalidates old tokens and ends open sessions.
  assert.equal((await setAuth({ mode: 'hs256', secret: 'secret-two', epoch: 2 })).ok, true);
  body(await exchange(mint('secret-one', claims())), 401);
  body(await run(get(sharePath + '/tables/deals', auth)), 401);
  const fresh = body(await exchange(mint('secret-two', claims())));
  assert.ok(fresh.session);
  // Turning embed auth off refuses the session exchange.
  assert.equal((await setAuth(null)).ok, true);
  body(await exchange(mint('secret-two', claims())), 403);
});

// Prospect data on hosted apps (docs/bring-your-data.md). The studio reader is
// replaced by a stand-in that answers like `untl --guest-pull`; the runtime's
// own checks (sign-in, owner setting, row rule, rows, credentials) are real.
function guestHarness(answer) {
  let now = start;
  const proofs = new Map(), sent = [], pulls = [];
  const store = memoryStore();
  const pull = async request => { pulls.push(request); return answer(request); };
  const run = createHandler(store, () => now, undefined, async host => proofs.get(host) || null,
    async message => { sent.push(message); }, 0, pull);
  const on = (host, rawPath, payload, cookie) => {
    const event = http(rawPath, payload);
    event.requestContext.domainName = host;
    event.requestContext.http.sourceIp = '203.0.113.9';
    event.headers = { origin: 'https://' + host, 'content-type': 'application/json' };
    if (cookie) event.cookies = [cookie];
    return run(event);
  };
  const connect = async (appId, host, plan) => {
    const view = (await run({ op: 'site', id: appId, host, method: 'attach', plan })).result;
    const [pid, nonce] = view.txt.value.slice('untl-site-v1='.length).split('.');
    proofs.set(host, { id: pid, nonce });
    assert.equal((await run({ op: 'site', id: appId, host, method: 'verify' })).result.active, true);
  };
  const signIn = async (host, email) => {
    body(await on(host, '/api/site/signin/start', { email }));
    const code = sent.filter(m => m.host === host && m.email === email).pop().code;
    const result = await on(host, '/api/site/signin/check', { email, code });
    body(result);
    return result.cookies[0].split(';')[0];
  };
  return { run, store, on, connect, signIn, pulls };
}

const prospectTables = { accounts: { columns: { name: { type: 'text' }, arr: { type: 'number' }, owner_email: { type: 'text' } } } };
const prospectSetting = { table: 'accounts', field: 'owner_email', sources: ['csv', 'hubspot'] };

test('a prospect JSON connection sends its URL only to the reader and stamps the signed-in email', async () => {
  const { run, on, connect, signIn, pulls } = guestHarness(() => ({
    ok: true, sealed: 'v1:abcd', label: 'JSON endpoint', rows: [{ name: 'Ada', owner_email: 'other@example.org' }],
  }));
  const host = 'try.example.org', url = 'https://example.org/accounts.json';
  await run({ op: 'deploy', app: { ...app, tables: prospectTables } });
  await connect(id, host, { mode: 'open' });
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  await run({ op: 'guest-data', id, config: { ...prospectSetting, sources: ['json'] } });
  const ana = await signIn(host, 'ana@acme.test');
  const reply = body(await on(host, '/api/site/connect', { source: 'json', url }, ana));
  assert.equal(pulls[0].body.url, url);
  assert.ok(!JSON.stringify(reply).includes(url));
  assert.equal(body(await on(host, '/api/site/tables/accounts', undefined, ana)).rows[0].owner_email, 'ana@acme.test');
});

test('hosted prospect data: each person sees only their rows, credentials never leave and end with the app', async () => {
  const secret = 'pat-na1-0000-secret-token';
  const sealedFor = email => 'v1:' + Buffer.from(email).toString('hex');
  const { run, store, on, connect, signIn, pulls } = guestHarness(request => {
    if (request.op === 'refresh') assert.equal(request.sealed, sealedFor(request.email));
    // A reader that tried to name someone else in the rule field still lands as the signed-in person.
    return { ok: true, label: 'HubSpot', sealed: request.source === 'csv' ? '' : sealedFor(request.email),
      rows: [{ name: request.email.split('@')[0] + ' co', arr: 10, owner_email: 'eve@evil.test' },
        { name: request.email.split('@')[0] + ' two', arr: 'x' }] };
  });
  await run({ op: 'deploy', app: { ...app, tables: prospectTables } });
  const host = 'try.example.org';
  await connect(id, host, { mode: 'open' });
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  assert.equal((await run({ op: 'guest-data', id, config: prospectSetting })).ok, true);
  const ana = await signIn(host, 'ana@acme.test');
  const bob = await signIn(host, 'bob@beta.test');
  const made = body(await on(host, '/api/site/connect', { source: 'hubspot', token: secret }, ana)).connection;
  assert.equal(made.rows, 2);
  body(await on(host, '/api/site/connect', { source: 'csv', csv: 'name\nb' }, bob));
  assert.equal(pulls[0].body.token, secret);
  assert.equal(pulls[0].email, 'ana@acme.test');
  const rows = async cookie => body(await on(host, '/api/site/tables/accounts', undefined, cookie)).rows;
  assert.deepEqual((await rows(ana)).map(r => [r.name, r.owner_email, r.arr ?? null]),
    [['ana co', 'ana@acme.test', 10], ['ana two', 'ana@acme.test', null]]);
  assert.deepEqual((await rows(bob)).map(r => r.owner_email), ['bob@beta.test', 'bob@beta.test']);
  // The page never gets the credential, and nobody can act on another person's connection.
  const listed = body(await on(host, '/api/site/connect', undefined, ana));
  assert.deepEqual(listed.connections.map(c => [c.source, c.rows]), [['hubspot', 2]]);
  assert.equal(JSON.stringify(listed).includes('v1:'), false);
  assert.equal(JSON.stringify(listed).includes(secret), false);
  body(await on(host, '/api/site/connect/' + made.id + '/refresh', {}, bob), 404);
  body(await on(host, '/api/site/connect/' + made.id + '/disconnect', {}, bob), 404);
  assert.equal((await rows(ana)).length, 2);
  // Refresh replaces this person's rows from that source, never adds to them.
  body(await on(host, '/api/site/connect/' + made.id + '/refresh', {}, ana));
  assert.equal((await rows(ana)).length, 2);
  assert.equal((await run({ op: 'table', id, table: 'accounts' })).result.rows.length, 4);
  // Disconnect removes the rows and the stored credential.
  body(await on(host, '/api/site/connect/' + made.id + '/disconnect', {}, ana));
  assert.deepEqual(await rows(ana), []);
  assert.equal(store.guestStored().some(c => c.email === 'ana@acme.test'), false);
  body(await on(host, '/api/site/connect', { source: 'hubspot', token: secret }, ana));
  assert.equal(store.guestStored().length, 2);
  // The usage feed names what happened, never a credential.
  const events = (await run({ op: 'guest-events', id })).result.events;
  assert.deepEqual(events.map(e => e.text).slice(0, 2), ['Acme connected 2 rows from HubSpot', 'Acme disconnected HubSpot']);
  assert.equal(JSON.stringify(events).includes(secret), false);
  // The app ends: every stored credential goes.
  await run(close);
  assert.deepEqual(store.guestStored(), []);
});

test('hosted prospect data: refused when not allowed, when the rule changed, for a disallowed source, and for a refused address', async () => {
  const { run, on, connect, signIn, pulls } = guestHarness(request => request.source === 'hubspot'
    ? { ok: false, status: 400, error: 'The HubSpot address api.hubapi.com is a private address.' }
    : { ok: true, label: 'CSV upload', sealed: '', rows: [{ name: 'a' }] });
  await run({ op: 'deploy', app: { ...app, tables: prospectTables } });
  const host = 'try.example.org';
  await connect(id, host, { mode: 'open' });
  const ana = await signIn(host, 'ana@acme.test');
  // Not allowed: the block stays hidden and a connect is refused.
  assert.deepEqual(body(await on(host, '/api/site/connect', undefined, ana)), { enabled: false, sources: [], connections: [] });
  body(await on(host, '/api/site/connect', { source: 'csv', csv: 'name\na' }, ana), 403);
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  await run({ op: 'guest-data', id, config: { ...prospectSetting, sources: ['csv', 'hubspot'] } });
  assert.equal(body(await on(host, '/api/site/connect', undefined, ana)).enabled, true);
  // A rule that no longer keeps each person to their own email turns it off.
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'domain' } });
  assert.equal(body(await on(host, '/api/site/connect', undefined, ana)).enabled, false);
  body(await on(host, '/api/site/connect', { source: 'csv', csv: 'name\na' }, ana), 403);
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  await run({ op: 'guest-data', id, config: { ...prospectSetting, sources: ['hubspot'] } });
  body(await on(host, '/api/site/connect', { source: 'csv', csv: 'name\na' }, ana), 403);
  assert.equal(pulls.length, 0);
  // The studio side refused the address: the plain message comes back and nothing is stored.
  const refused = body(await on(host, '/api/site/connect', { source: 'hubspot', token: 'pat-123456789' }, ana), 400);
  assert.match(refused.error, /private address/);
  assert.deepEqual(body(await on(host, '/api/site/connect', undefined, ana)).connections, []);
  // Nobody signed in, and a share link, cannot reach it.
  body(await on(host, '/api/site/connect'), 401);
  assert.equal((await run(http(share + '/connect'))).statusCode >= 400, true);
  const bad = await run({ op: 'guest-data', id, config: { table: 'accounts', field: 'owner_email', sources: ['ftp'] } });
  assert.equal(bad.status, 400);
});

test('hosted prospect data: the plain share link names the sign-in address only while it is allowed and live', async () => {
  const { run, connect } = guestHarness(() => ({ ok: true, label: 'CSV upload', sealed: '', rows: [] }));
  await run({ op: 'deploy', app: { ...app, tables: prospectTables } });
  const host = 'try.example.org';
  const signInAt = async () => body(await run(http(share))).signInAt;
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  // Allowed, but the address is not proven yet: nothing is named.
  await run({ op: 'guest-data', id, config: { ...prospectSetting, host } });
  assert.equal(await signInAt(), undefined);
  await connect(id, host, { mode: 'open' });
  assert.equal(await signInAt(), 'https://' + host);
  await run({ op: 'site', method: 'detach', id, host });
  await connect(id, 'new.example.org', { mode: 'open' });
  assert.equal(await signInAt(), 'https://new.example.org');
  // A host the app does not own is never named, even when the setting says so.
  await run({ op: 'guest-data', id, config: { ...prospectSetting, host: 'other.example.org' } });
  assert.equal(await signInAt(), undefined);
  await run({ op: 'guest-data', id, config: { ...prospectSetting, host } });
  // A rule that no longer keeps each person to their own email, or the setting off: nothing is named.
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'domain' } });
  assert.equal(await signInAt(), undefined);
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'owner_email', by: 'email' } });
  await run({ op: 'guest-data', id, config: null });
  assert.equal(await signInAt(), undefined);
});

test('under the company rule a person cannot join a company, stamp its rows, or match by a personal mail domain', () => {
  const tables = require('./tables');
  const schema = tables.parseSchema({
    people: { object: 'contact', columns: { email: { type: 'text' }, company: { type: 'text' } } },
    deals: { columns: { name: { type: 'text' }, account: { type: 'text' } } },
  });
  const rule = tables.parseRule({ kind: 'match', field: 'account', by: 'company',
    contacts: { object: 'contact', email: 'email', company: 'company' } });
  const bound = { on: true, tables: { people: { object: 'contact', mode: 'write', seq: 0 } } };
  // Eve has no company yet, so she sees no deals.
  const scope = tables.scopeFilters(rule, { email: 'eve@evil.test' }, schema, []);
  const engine = new tables.Engine(schema, { people: [{ id: 'r1', seq: 1, data: { email: 'eve@evil.test', company: '' } }] }, 0, bound, null, scope);
  // Adding or changing her contact row to Acme would show her Acme's rows.
  assert.throws(() => engine.insert('people', { email: 'eve@evil.test', company: 'Acme' }), e => e.status === 403);
  assert.equal(engine.list('people').length, 1);
  // She may add a deal, but not one stamped with a company.
  assert.throws(() => engine.insert('deals', { name: 'x', account: 'Acme' }), e => e.status === 403);
  assert.equal(engine.insert('deals', { name: 'x' }).name, 'x');
  // The workspace itself still edits contacts.
  const owner = new tables.Engine(schema, {}, 0, bound, null, null);
  assert.equal(owner.insert('people', { email: 'eve@evil.test', company: 'Acme' }).company, 'Acme');
  // A domain rule never groups everyone at a personal mail domain.
  const byDomain = tables.parseRule({ kind: 'match', field: 'account', by: 'domain' });
  assert.equal(tables.scopeFilter(byDomain, { email: 'eve@gmail.com' }, schema, 'deals').kind, 'nothing');
  assert.equal(tables.scopeFilter(byDomain, { email: 'ann@acme.test' }, schema, 'deals').kind, 'match');
});

test('a contact object any app of the workspace reads under the company rule is locked in every app', async () => {
  const tables = require('./tables');
  // App B binds the same contact object with write access, and has no company rule of its own.
  const schema = tables.parseSchema({
    people: { object: 'contact', columns: { email: { type: 'text' }, company: { type: 'text' } } },
  });
  const bound = { on: true, tables: { people: { object: 'contact', mode: 'write', seq: 0 } } };
  const { run, store } = await setup();
  // The operator sends the workspace's locked contacts with a rule change ...
  await run({ op: 'rows', id, rule: { kind: 'match', field: 'email', by: 'email' }, locked: ['contact'] });
  const stored = await store.read(id);
  for (const viewer of [{ email: 'eve@evil.test' }, 'link']) {
    const scope = store.scopeFor(stored, schema, viewer);
    const engine = new tables.Engine(schema, { people: [{ id: 'r1', seq: 1, data: { email: 'eve@evil.test', company: '' } }] }, 0, bound, null, scope);
    // Eve may not add herself to Acme through app B, nor change her contact row.
    assert.throws(() => engine.insert('people', { email: 'eve@evil.test', company: 'Acme' }), e => e.status === 403);
    if (viewer !== 'link') assert.throws(() => engine.update('people', 'r1', { company: 'Acme' }), e => e.status === 403);
    if (viewer !== 'link') assert.throws(() => engine.delete('people', 'r1'), e => e.status === 403);
  }
  // ... and with the deploy, for an app with no rule at all.
  const other = 'e'.repeat(64);
  assert.equal((await run({ op: 'deploy', app: { ...app, id: other, token: 'f'.repeat(64), lockedContacts: ['contact'] } })).ok, true);
  const linkScope = store.scopeFor(await store.read(other), schema, 'link');
  const engine = new tables.Engine(schema, {}, 0, bound, null, linkScope);
  assert.throws(() => engine.insert('people', { email: 'eve@evil.test', company: 'Acme' }), e => e.status === 403);
  // The workspace itself still edits contacts.
  const owner = new tables.Engine(schema, {}, 0, bound, null, store.scopeFor(stored, schema, 'owner'));
  assert.equal(owner.insert('people', { email: 'eve@evil.test', company: 'Acme' }).company, 'Acme');
  // A lock that is not a list of object names is refused.
  assert.equal((await run({ op: 'rows', id, rule: null, locked: ['Bad Name'] })).ok, false);
});

// Identity matching on the hosted runtime (docs/identity.md): the operator
// pushes the accepted groups and the per-field choice with the bindings, and
// the runtime reads one merged row, applies the row rule to the merged row and
// every part, and writes only the store row an action names.
test('hosted identity matching: merged read, scoped parts, split restores, actions write the named part', async () => {
  const storeX = 'a1'.repeat(32), storeY = 'b2'.repeat(32);
  const wsX = 'e'.repeat(64), wsY = 'f'.repeat(64);
  const tables = { customer: { object: 'customer', columns: {
    name: { type: 'text' }, domain: { type: 'text' }, plan: { type: 'text' }, email: { type: 'text' } } } };
  const functions = {
    add: { code: "function (input, db) { return db.insert('customer', input); }" },
    plan: { code: "function (input, db) { return db.update('customer', input.id, { plan: input.plan }); }" },
    one: { code: "function (input, db) { return db.get('customer', input.id); }" },
    drop: { code: "function (input, db) { return db.delete('customer', input.id); }" },
  };
  const bind = (store, match) => ({ on: true, tables: { customer: {
    store, object: 'customer', mode: 'write', unique: [], ...(match ? { match } : {}) } } });
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  let n = 0;
  async function launch(workspace, bindings) {
    n += 1;
    const appId = n.toString(16).padStart(2, '0').repeat(32), tok = (n + 100).toString(16).padStart(2, '0').repeat(32);
    const result = await run({ op: 'deploy', app: { ...app, id: appId, token: tok, tables, functions,
      bindings, workspace } });
    assert.equal(result.ok, true, JSON.stringify(result));
    return { appId, tok, share: '/api/share/' + tok };
  }
  const post = (path, b) => ({ version: '2.0', requestContext: { http: { method: 'POST' } }, rawPath: path, body: JSON.stringify(b) });
  const get = path => ({ version: '2.0', requestContext: { http: { method: 'GET' } }, rawPath: path });
  const rows = async a => body(await run(get(a.share + '/tables/customer'))).rows;
  const fn = async (a, name, input, status = 200) => body(await run(post(a.share + '/fn/' + name, { input })), status).output;
  const setMatch = async (a, match) => {
    assert.equal((await run({ op: 'bindings', id: a.appId, bindings: bind(storeX, match) })).ok, true);
  };
  const a = await launch(wsX, bind(storeX));
  await fn(a, 'add', { name: 'Acme', domain: 'acme.com', plan: null, email: 'ann@acme.com' });
  await fn(a, 'add', { name: 'Globex', domain: 'globex.com', plan: 'starter', email: 'bob@globex.com' });
  await fn(a, 'add', { name: 'Initech', domain: 'initech.com', plan: null, email: 'cy@initech.com' });
  const fields = ['name', 'domain', 'plan', 'email'];

  // 1. Merged read: r1 with a HubSpot list record, the list wins the name.
  const match = { fields, precedence: { name: 'list:hub' }, groups: [{
    record: 'rec1', anchor: 'r1', made: false,
    members: [{ source: 'map:customer', id: 'r1' }, { source: 'list:hub', id: 'h1' }],
    parts: [{ source: 'list:hub', data: { name: 'Acme Inc', domain: 'acme.com', plan: 'enterprise', email: 'ann@acme.com' } }],
  }] };
  await setMatch(a, match);
  const large = structuredClone(match);
  large.groups[0].parts = Array.from({ length: 80 }, () => ({ source: 'list:hub', data: { name: 'é'.repeat(2000) } }));
  const refused = await run({ op: 'bindings', id: a.appId, bindings: bind(storeX, large) });
  assert.equal(refused.status, 400);
  assert.match(refused.error, /match groups/i);
  let list = await rows(a);
  assert.equal(list.length, 3);
  assert.deepEqual([list[0].id, list[0].name, list[0].plan], ['r1', 'Acme Inc', 'enterprise']);
  assert.equal(list[1].name, 'Globex');
  // get by any member id returns the merged record under the requested id.
  assert.deepEqual([(await fn(a, 'one', { id: 'r1' })).name, (await fn(a, 'one', { id: 'r1' })).plan], ['Acme Inc', 'enterprise']);
  // An action writes only the store row it names, not the list part.
  assert.equal((await fn(a, 'plan', { id: 'r1', plan: 'custom' })).plan, 'custom');
  const raw = store.sharedRows(storeX, 'customer');
  assert.deepEqual([raw[0].id, raw[0].data.plan, raw[0].data.name], ['r1', 'custom', 'Acme']);
  // A matched record cannot be deleted from an app.
  assert.match((await run(post(a.share + '/fn/drop', { input: { id: 'r1' } }))).body, /Split it on the Business map/);

  // 2. Split restores: with no groups the app reads its own rows as stored,
  // including the write the action left on r1.
  await setMatch(a, { fields, precedence: {}, groups: [] });
  list = await rows(a);
  assert.equal(list.length, 3);
  assert.deepEqual([list[0].id, list[0].name, list[0].plan], ['r1', 'Acme', 'custom']);
  assert.equal(list[0].name, 'Acme');

  // 3. Row scoping holds for the merged row and every part. A part without the
  // rule field never fills a scoped person's record; a wrong merge hides the
  // mixed record from both people.
  assert.equal((await run({ op: 'rows', id: a.appId, rule: { kind: 'match', field: 'email', by: 'email' } })).ok, true);
  const seen = async email => (await run({ op: 'view-as', id: a.appId, email })).result.tables.customer.rows;
  await setMatch(a, match);
  assert.deepEqual((await seen('ann@acme.com')).map(r => [r.id, r.name, r.plan]), [['r1', 'Acme Inc', 'custom']]);
  assert.deepEqual((await seen('bob@globex.com')).map(r => r.name), ['Globex']);
  // A part with no email: it never fills Bob's record.
  await setMatch(a, { fields, precedence: {}, groups: [{
    record: 'rec2', anchor: 'r2', made: false,
    members: [{ source: 'map:customer', id: 'r2' }, { source: 'list:notes', id: 'n1' }],
    parts: [{ source: 'list:notes', data: { name: 'Globex', plan: 'other company plan' } }],
  }] });
  assert.deepEqual((await seen('bob@globex.com')).map(r => [r.name, r.plan]), [['Globex', 'starter']]);
  assert.equal((await seen('ann@acme.com')).length, 1);
  // Wrong merge by name: Initech with a CRM record carrying Globex's website and email.
  await setMatch(a, { fields, precedence: {}, groups: [{
    record: 'rec3', anchor: 'r3', made: false,
    members: [{ source: 'map:customer', id: 'r3' }, { source: 'list:crm', id: 'h3' }],
    parts: [{ source: 'list:crm', data: { name: 'Initech', domain: 'globex.com', plan: 'secret plan', email: 'bob@globex.com' } }],
  }] });
  assert.deepEqual((await seen('bob@globex.com')).map(r => r.name), ['Globex']);
  assert.deepEqual(await seen('cy@initech.com'), []);
  // The owner still sees every record, merged.
  list = (await run({ op: 'table', id: a.appId, table: 'customer' })).result.rows;
  assert.equal(list.length, 3);
  assert.equal(list.find(r => r.id === 'r3').plan, 'secret plan');
  // The action check ran on the merged row: Bob cannot change Initech's merged row.
  const asBob = async (name, input) => run({ version: '2.0', requestContext: { domainName: 'x', http: { method: 'POST' } },
    rawPath: '/api/share/' + a.tok + '/fn/' + name, body: JSON.stringify({ input }),
    headers: { authorization: '' } });
  assert.equal((await asBob('plan', { id: 'r3', plan: 'taken' })).statusCode, 404);
  assert.equal(store.sharedRows(storeX, 'customer').find(r => r.id === 'r3').data.plan, null);

  // 4. Cross-workspace never: another workspace's store is refused, and its
  // app never reads this workspace's matched rows.
  const crossed = await run({ op: 'deploy', app: { ...app, id: 'c'.repeat(64), token: 'd'.repeat(64), tables, functions,
    bindings: bind(storeX, match), workspace: wsY } });
  assert.equal(crossed.status, 403);
  const b = await launch(wsY, bind(storeY, match));
  assert.deepEqual(await rows(b), []);
  // A binding push that names another workspace's store is refused too.
  const moved = await run({ op: 'bindings', id: b.appId, bindings: bind(storeX, match) });
  assert.equal(moved.status, 409);
});

test('workspace sharing opens only with a viewer session minted by the operator, and the server sees who acted', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const shared = { ...app, id: 'e'.repeat(64), token: 'f'.repeat(64), shareWith: 'workspace', deadline: start + 3_600_000,
    server: 'function handle(input,state){return {state:{who:input._untlUser||null},output:null}}' };
  assert.equal((await run({ op: 'deploy', app: shared })).ok, true);
  const path = '/api/share/' + shared.token;
  const withToken = (token, extra = {}) => ({ ...http(path + (extra.suffix || ''), extra.body), ...(token ? { headers: { authorization: 'Bearer ' + token } } : {}) });
  // No session: refused before any state is read, and no member list leaks.
  const anonymous = await run(withToken(''));
  assert.equal(anonymous.statusCode, 401);
  assert.deepEqual(Object.keys(JSON.parse(anonymous.body)), ['error']);
  assert.equal((await run(withToken('', { body: { state: { x: 1 }, version: 0 } }))).statusCode, 401);
  assert.equal((await run({ ...http(path + '/status'), })).statusCode, 401);
  // A session cannot be minted for an app that is not shared with the workspace.
  const open = { ...app, id: 'a'.repeat(63) + 'b', token: 'c'.repeat(63) + 'd' };
  assert.equal((await run({ op: 'deploy', app: open })).ok, true);
  const refused = await run({ op: 'viewer', id: open.id, email: 'ana@example.test', name: 'Ana',
    member: 'a'.repeat(64), role: 'builder' });
  assert.equal(refused.status, 400);
  // The operator mints a viewer session for the member.
  const minted = await run({ op: 'viewer', id: shared.id, email: 'Ana@Example.test', name: 'Ana',
    member: 'a'.repeat(64), role: 'builder' });
  assert.equal(minted.ok, true, JSON.stringify(minted));
  const session = minted.result.token;
  const view = body(await run(withToken(session)));
  assert.deepEqual(view.viewer, { id: 'a'.repeat(64), name: 'Ana', email: 'ana@example.test', role: 'builder' });
  // A server action runs as the signed-in member, with their verified identity.
  const acted = body(await run(withToken(session, { suffix: '/action', body: { input: { _untlUser: { id: 'forged', email: 'eve@example.test' } }, version: 0 } })));
  assert.equal(acted.version, 1);
  assert.equal(acted.state.who.email, 'ana@example.test');
  // Expired sessions are refused.
  now = start + 301_000;
  assert.equal((await run(withToken(session))).statusCode, 401);
});

test('workspace sharing cannot be deployed with assigned access, embeds or AI steps', async () => {
  const store = memoryStore();
  const run = createHandler(store, () => start);
  for (const extra of [{ assistant: { name: 'Ask', instruction: 'Help' } }, { requireSignIn: true }, { customDomain: true }]) {
    const bad = { ...app, id: '7'.repeat(64), token: '8'.repeat(64), shareWith: 'workspace', ...extra };
    const out = await run({ op: 'deploy', app: bad });
    assert.equal(out.ok, false, JSON.stringify(extra));
  }
  const bad = await run({ op: 'deploy', app: { ...app, id: '9'.repeat(64), token: '0'.repeat(64), shareWith: 'everyone' } });
  assert.equal(bad.status, 400);
});

test('demo story apps offer the sample people on the public link and the row rule scopes their rows', async () => {
  const store = memoryStore();
  let now = start;
  const run = createHandler(store, () => now);
  const story = {
    ...app, id: '5'.repeat(64), token: '6'.repeat(64), title: 'Northwind: usage dashboard',
    workspace: 'c'.repeat(64), demo: true, demoStory: true, deadline: start + 7_200_000,
    rowRule: { kind: 'match', field: 'domain', by: 'domain' },
    tables: { records: { columns: { domain: { type: 'text' } } } },
    functions: { add_record: { label: 'Add a record', who: 'anyone', writes: ['records'],
      code: "function (input, db) { return db.insert('records', { domain: input.domain }); }" } },
  };
  assert.equal((await run({ op: 'deploy', app: story })).ok, true);
  for (const domain of ['northwind.example', 'northwind.example', 'globex.example']) {
    assert.equal((await run({ op: 'fn', id: story.id, name: 'add_record', input: { domain } })).ok, true);
  }
  const share = '/api/share/' + story.token;
  const page = body(await run(http(share)));
  assert.deepEqual(page.demoIdentity.people, ['ana@northwind.example', 'ben@globex.example']);
  assert.equal(page.demoSignedIn, undefined);

  // Wrong email is refused; a non-story app with the same title and a real
  // workspace app are refused, and never name the sample people.
  assert.equal((await run(http(share + '/demo-identity', { email: 'eve@example.com' }))).statusCode, 400);
  const plain = { ...story, id: '7'.repeat(64), token: '8'.repeat(64), demoStory: undefined };
  assert.equal((await run({ op: 'deploy', app: plain })).ok, true);
  assert.equal(body(await run(http('/api/share/' + plain.token))).demoIdentity, undefined);
  assert.equal((await run(http('/api/share/' + plain.token + '/demo-identity', { email: 'ana@northwind.example' }))).statusCode, 404);
  const real = { ...story, id: '9'.repeat(64), token: 'a'.repeat(64), demo: false };
  assert.equal((await run({ op: 'deploy', app: real })).ok, true);
  assert.equal(body(await run(http('/api/share/' + real.token))).demoIdentity, undefined);
  assert.equal((await run(http('/api/share/' + real.token + '/demo-identity', { email: 'ana@northwind.example' }))).statusCode, 404);
  assert.equal((await run({ op: 'demo-identity', id: plain.id, email: 'ana@northwind.example' })).ok, false);
  assert.equal((await run({ op: 'demo-identity', id: real.id, email: 'ana@northwind.example' })).ok, false);

  // The hosted demo link crosses to the guest origin only for a live story.
  const openAt = (host, target) => {
    const event = http('/a/' + target.token);
    event.requestContext.domainName = host;
    return run(event);
  };
  const redirect = await openAt('demo.untl.fyi', story);
  assert.equal(redirect.statusCode, 302);
  assert.equal(redirect.headers.location, 'https://run.untl.fyi/a/' + story.token);
  assert.equal((await openAt('demo.untl.fyi', plain)).statusCode, 404);
  assert.equal((await openAt('demo.untl.fyi', real)).statusCode, 404);
  assert.equal((await openAt('app.untl.fyi', story)).statusCode, 404);

  // Ana's session sees only the Northwind rows; Ben's only the Globex row.
  const ana = body(await run(http(share + '/demo-identity', { email: 'ana@northwind.example' })));
  assert.equal(ana.demo, true);
  assert.equal(ana.email, 'ana@northwind.example');
  const get = (path, session) => { const e = http(path); e.headers = { authorization: 'Bearer ' + session }; return run(e); };
  const anaRows = body(await get(share + '/tables/records', ana.session)).rows;
  assert.equal(anaRows.length, 2);
  assert.ok(anaRows.every(r => r.domain === 'northwind.example'));
  const signed = body(await get(share, ana.session));
  assert.equal(signed.demoSignedIn, 'ana@northwind.example');
  const ben = body(await run(http(share + '/demo-identity', { email: 'ben@globex.example' })));
  const benRows = body(await get(share + '/tables/records', ben.session)).rows;
  assert.equal(benRows.length, 1);
  assert.equal(benRows[0].domain, 'globex.example');

  // Activity records the demo open.
  const entries = (await run({ op: 'activity', id: story.id })).result.entries;
  assert.ok(entries.some(e => e.caller === 'Demo: ana@northwind.example' && e.kind === 'open'));

  // A demo session never opens another app or outlives its short lifetime.
  assert.equal((await get('/api/share/' + plain.token + '/tables/records', ana.session)).statusCode, 401);
  now = start + 3601_000;
  assert.equal((await get(share + '/tables/records', ana.session)).statusCode, 401);
});

test('demo mints share a burst limit and log each person once per rolling hour per app', async () => {
  let now = start + 3599_000;
  const run = createHandler(memoryStore(), () => now);
  const story = { ...app, title: 'Northwind: usage dashboard', workspace: 'c'.repeat(64),
    demo: true, demoStory: true, deadline: start + 9_000_000 };
  const other = { ...story, id: '3'.repeat(64), token: '4'.repeat(64) };
  for (const target of [story, other]) assert.equal((await run({ op: 'deploy', app: target })).ok, true);
  const email = 'ana@northwind.example';
  const mint = () => run(http(share + '/demo-identity', { email }));
  const control = { op: 'demo-identity', id, email };
  const opens = async appId => (await run({ op: 'activity', id: appId })).result.entries
    .filter(e => e.action === 'demo_identity').map(e => e.caller).sort();

  const burst = await Promise.all([run(control), ...Array.from({ length: 9 }, mint)]);
  assert.equal(burst[0].ok, true);
  assert.ok(burst.slice(1).every(r => r.statusCode === 200));
  assert.equal((await mint()).statusCode, 429);
  assert.equal((await run(control)).status, 429);
  assert.equal((await run({ ...control, id: other.id })).ok, true);
  assert.deepEqual(await opens(other.id), ['Demo: ' + email]);

  now += 2000; // next rate window and clock hour, still inside the rolling hour
  assert.equal((await mint()).statusCode, 200);
  assert.equal((await run({ ...control, email: 'ben@globex.example' })).ok, true);
  assert.deepEqual(await opens(id), ['Demo: ' + email, 'Demo: ben@globex.example']);
  now += 3598_000;
  assert.equal((await mint()).statusCode, 200);
  assert.deepEqual(await opens(id), ['Demo: ' + email, 'Demo: ' + email, 'Demo: ben@globex.example']);
});
