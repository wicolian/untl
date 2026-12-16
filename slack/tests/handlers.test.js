import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTIONS, encodeRef } from '../src/blocks.js';
import { createHandlers } from '../src/handlers.js';
import { bridgeWith, clickBody, deferred, quietLogger, slackRecorder } from './helpers.js';

const OPEN = { team: null, channel: null };

function handlersWith(answer, config = OPEN) {
  const { bridge, calls } = bridgeWith(answer);
  let n = 0;
  const handlers = createHandlers({ config, bridge, logger: quietLogger, newId: () => `id${++n}` });
  return { handlers, calls };
}

function slash(text, extra = {}) {
  return { command: '/untl', text, team_id: 'T0001', user_id: 'U_REQ', channel_id: 'C_ROOM', trigger_id: 'trg', response_url: 'https://hooks.invalid/x', ...extra };
}

function buttons(payload) {
  return payload.blocks.filter((b) => b.type === 'actions').flatMap((b) => b.elements);
}

test('/untl link acknowledges before the bridge answers and never repeats the code', async () => {
  const gate = deferred();
  const { handlers, calls } = handlersWith(async (p) => {
    await gate.promise;
    return { body: { message: `Linked to your Untl workspace (${p.text})`, requestId: p.requestId, status: 'linked' } };
  });
  const s = slackRecorder();
  const run = handlers.onCommand({ command: slash('link  PAIR-7731 '), ack: s.ack, respond: s.respond });

  await new Promise((r) => setImmediate(r));
  assert.equal(s.log[0]?.kind, 'ack', 'ack must go out while the bridge is still working');
  assert.equal(s.log[0].arg.response_type, 'ephemeral');
  assert.equal(calls[0].payload.op, 'link');
  assert.equal(calls[0].payload.text, 'PAIR-7731');

  gate.resolve();
  await run;
  const last = s.log.at(-1);
  assert.equal(last.kind, 'respond');
  assert.equal(last.arg.response_type, 'ephemeral');
  assert.ok(!JSON.stringify(s.log).includes('PAIR-7731'));
});

test('/untl request shows a private plan card; each slash request gets its own requestId', async () => {
  const { handlers, calls } = handlersWith((p) => ({ body: { message: 'Collects names and dishes.', requestId: p.requestId, status: 'pending', title: 'Lunch sheet' } }));
  const s = slackRecorder();
  await handlers.onCommand({ command: slash('  a lunch sign-up sheet  '), ack: s.ack, respond: s.respond });
  await handlers.onCommand({ command: slash('a seating plan'), ack: s.ack, respond: s.respond });

  assert.deepEqual(calls.map((c) => c.payload.op), ['plan', 'plan']);
  assert.equal(calls[0].payload.text, 'a lunch sign-up sheet');
  assert.notEqual(calls[0].payload.requestId, calls[1].payload.requestId);

  const card = s.log.find((e) => e.kind === 'respond').arg;
  assert.equal(card.response_type, 'ephemeral');
  assert.deepEqual(buttons(card).map((b) => b.action_id), [ACTIONS.approve, ACTIONS.close]);
});

test('only the requester can approve; approval shows progress, then the live card, then shares the link in the thread', async () => {
  const gate = deferred();
  const { handlers, calls } = handlersWith(async (p) => {
    if (p.op === 'approve') await gate.promise;
    return { body: { message: 'Ready for guests.', requestId: p.requestId, status: 'live', title: 'Lunch sheet', url: 'https://run.example/a/abc', deadline: 1_900_000_000_000, version: 1 } };
  });
  const ref = { requestId: 'Ev77', requester: 'U_REQ', channel: 'C_ROOM', threadTs: '111.222', origin: 'mention', title: 'Lunch sheet' };
  const action = { action_id: ACTIONS.approve, value: encodeRef(ref) };

  const other = slackRecorder();
  await handlers.onApprove({ ack: other.ack, body: clickBody('U_OTHER'), action, respond: other.respond, client: other.client });
  assert.equal(calls.length, 0, 'a non-requester click must not reach the backend');
  assert.equal(other.log[1].arg.replace_original, false);
  assert.match(other.log[1].arg.text, /Only <@U_REQ>/);

  const s = slackRecorder();
  const run = handlers.onApprove({ ack: s.ack, body: clickBody('U_REQ'), action, respond: s.respond, client: s.client });
  await new Promise((r) => setImmediate(r));
  assert.equal(s.log[0].kind, 'ack');
  assert.equal(s.log[1].kind, 'respond');
  assert.match(s.log[1].arg.text, /building/i, 'progress shows before the slow approve returns');

  // A second click while building does not start a second deploy.
  const again = slackRecorder();
  await handlers.onApprove({ ack: again.ack, body: clickBody('U_REQ'), action, respond: again.respond, client: again.client });

  gate.resolve();
  await run;
  assert.deepEqual(calls.map((c) => [c.payload.op, c.payload.requestId, c.payload.user]), [['approve', 'Ev77', 'U_REQ']]);

  const live = s.log.filter((e) => e.kind === 'respond').at(-1).arg;
  assert.equal(live.replace_original, true);
  assert.equal(buttons(live).find((b) => b.action_id === ACTIONS.open).url, 'https://run.example/a/abc');

  const share = s.log.find((e) => e.kind === 'postMessage').arg;
  assert.equal(share.channel, 'C_ROOM');
  assert.equal(share.thread_ts, '111.222');
  assert.match(share.text, /https:\/\/run\.example\/a\/abc/);
});

test('a retried app_mention event is planned once, in the thread it came from', async () => {
  const { handlers, calls } = handlersWith((p) => ({ body: { message: 'Plan.', requestId: p.requestId, status: 'pending', title: 'Planner' } }));
  const event = { type: 'app_mention', user: 'U_REQ', text: '<@UBOT> create a seating planner', channel: 'C_ROOM', ts: '200.1', thread_ts: '100.1' };
  const body = { event_id: 'Ev42', team_id: 'T0001', event };
  const s = slackRecorder();
  await handlers.onMention({ event, body, client: s.client });
  await handlers.onMention({ event, body, client: s.client });

  assert.deepEqual(calls.map((c) => [c.payload.op, c.payload.requestId, c.payload.text]), [['plan', 'Ev42', 'a seating planner']]);
  assert.equal(s.log[0].kind, 'postMessage');
  assert.equal(s.log[0].arg.thread_ts, '100.1');
  assert.equal(s.log[1].kind, 'update');
  assert.equal(s.log[1].arg.ts, '1001.000100', 'the planning reply is replaced by the card');
});

test('workspace and channel limits refuse privately and never call the backend', async () => {
  const { handlers, calls } = handlersWith(() => ({ body: { message: 'x', requestId: 'x', status: 'pending' } }), { team: 'T0001', channel: 'C_OK' });
  const s = slackRecorder();
  await handlers.onCommand({ command: slash('a planner', { channel_id: 'C_OTHER' }), ack: s.ack, respond: s.respond });
  await handlers.onCommand({ command: slash('link PAIR-1', { team_id: 'T9999', channel_id: 'C_OK' }), ack: s.ack, respond: s.respond });
  const event = { user: 'U_REQ', text: '<@UBOT> create x', channel: 'C_OTHER', ts: '1.1' };
  await handlers.onMention({ event, body: { event_id: 'Ev9', team_id: 'T0001', event }, client: s.client });

  assert.equal(calls.length, 0);
  assert.deepEqual(s.log.map((e) => e.kind), ['ack', 'ack', 'postEphemeral']);
  assert.equal(s.log[0].arg.response_type, 'ephemeral');
  assert.ok(!JSON.stringify(s.log).includes('PAIR-1'));
});

test('private pilot keeps an approved link in the requester’s ephemeral card across a Bolt restart', async () => {
  const {createReceiver} = await import('./bolt-receiver.js');
  const {bridge,calls}=bridgeWith(p=>({body:{
    requestId:p.requestId, title:'Poll', message:'Ready', status:p.op==='plan'?'pending':'live',
    ...(p.op==='plan'?{}:{url:'https://run.example/a/test'})
  }}));
  const opts = {config:{team:'TSYNTH',channel:'DSELF',privateUser:'UOWNER'},bridge,user:'UOWNER'};
  const first=createReceiver(opts);
  await first.command('poll', 'UOTHER');
  await first.command('poll','UOWNER','CROOM');
  await first.mention('Ev1','create public poll');
  assert.equal(calls.length,0);
  assert.equal(first.links.length,0);
  await first.command('poll');
  const approve=buttons(first.messages.at(-1)).find(b=>b.action_id===ACTIONS.approve);
  const next=createReceiver(opts);
  await next.click(approve,'UOTHER');
  await next.click(approve,'UOWNER','CROOM');
  assert.deepEqual(calls.map(c=>c.payload.op),['plan']);
  await next.click(approve);
  assert.deepEqual(calls.map(c=>c.payload.op),['plan','approve']);
  const result=next.messages.at(-1);
  assert.equal(result.response_type,'ephemeral');
  assert.equal(buttons(result).find(b=>b.action_id===ACTIONS.open).url,'https://run.example/a/test');
  assert.equal(next.links.length,0);
});

test('an owner can approve a private channel card only in its original room, even after a restart', async () => {
  const {createReceiver} = await import('./bolt-receiver.js');
  const {bridge,calls}=bridgeWith(p=>({body:{
    requestId:p.requestId, title:'Room poll', message:'Ready', status:p.op==='plan'?'pending':'live',
    ...(p.op==='plan'?{}:{url:'https://run.example/a/room'})
  }}));
  const { readConfig } = await import('../src/config.js');
  const config = readConfig({
    UNTL_SLACK_BRIDGE_KEY:'test', UNTL_SLACK_TEAM:'TSYNTH', UNTL_SLACK_PRIVATE_USER:'UOWNER',
    UNTL_SLACK_CHANNEL:'DSELF', UNTL_SLACK_PILOT_CHANNEL:'CROOM'
  });
  const opts = {config,bridge,user:'UOWNER'};
  const first=createReceiver(opts);
  await first.command('poll','UOTHER','CROOM');
  await first.command('poll','UOWNER','COTHER');
  await first.command('poll','UOWNER','CROOM');
  assert.deepEqual(calls.map(c=>c.payload.op),['plan']);
  assert.equal(calls[0].payload.channel,'CROOM');
  const approve=buttons(first.messages.at(-1)).find(b=>b.action_id===ACTIONS.approve);
  const next=createReceiver(opts);
  await next.click(approve,'UOTHER','CROOM');
  await next.click(approve,'UOWNER','DSELF');
  assert.deepEqual(calls.map(c=>c.payload.op),['plan'],'wrong actor and wrong room clicks must not reach the backend');
  await next.click(approve,'UOWNER','CROOM');
  assert.deepEqual(calls.map(c=>c.payload.op),['plan','approve']);
  assert.equal(calls[1].payload.channel,'CROOM');
  const result=next.messages.at(-1);
  assert.equal(result.response_type,'ephemeral');
  assert.equal(buttons(result).find(b=>b.action_id===ACTIONS.open).url,'https://run.example/a/room');
  assert.equal(next.links.length,0);
  await next.command('poll','UOWNER','DSELF');
  assert.equal(calls.at(-1).payload.channel,'DSELF');
});
