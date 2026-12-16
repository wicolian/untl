import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeError } from '../src/bridge.js';
import { ConfigError, readConfig } from '../src/config.js';
import { BRIDGE_URL, KEY, bridgeWith } from './helpers.js';

test('bridge sends the exact /api/slack contract and returns the validated answer', async () => {
  const { bridge, calls } = bridgeWith(() => ({
    body: { message: 'Plan ready', requestId: 'Ev1', status: 'pending', title: 'Lunch sheet', deadline: 1_900_000_000_000, version: 0, extra: 'dropped' },
  }));
  const out = await bridge.call('plan', { team: 'T1', user: 'U1', channel: 'C1', requestId: 'Ev1', text: 'a lunch sheet' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, BRIDGE_URL);
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(calls[0].payload, { op: 'plan', team: 'T1', user: 'U1', channel: 'C1', requestId: 'Ev1', text: 'a lunch sheet' });
  assert.deepEqual(out, { message: 'Plan ready', requestId: 'Ev1', status: 'pending', title: 'Lunch sheet', deadline: 1_900_000_000_000, version: 0 });

  // Every field is always sent as a string, even when the caller has no text.
  await bridge.call('status', { team: 'T1', user: 'U1', channel: 'C1', requestId: 'Ev1' });
  assert.equal(calls[1].payload.text, '');
});

test('bridge never shows a pairing code or the key back to Slack', async () => {
  const code = 'PAIR-7731';
  const echo = bridgeWith(() => ({ body: { message: `Linked with ${code}`, requestId: 'r', status: 'linked' } }));
  const ok = await echo.bridge.call('link', { team: 'T', user: 'U', channel: 'C', requestId: 'r', text: code });
  assert.ok(!ok.message.includes(code));

  const bad = bridgeWith(() => ({ status: 400, body: { error: `code ${code} expired` } }));
  await assert.rejects(bad.bridge.call('link', { team: 'T', user: 'U', channel: 'C', requestId: 'r', text: code }), (err) => {
    assert.ok(err instanceof BridgeError);
    assert.ok(err.safeMessage.includes('expired'));
    assert.ok(!err.safeMessage.includes(code));
    return true;
  });

  const denied = bridgeWith(() => ({ status: 401, body: { error: `bad key ${KEY}` } }));
  await assert.rejects(denied.bridge.call('plan', { team: 'T', user: 'U', channel: 'C', requestId: 'r', text: 'x' }), (err) => {
    assert.equal(err.kind, 'rejected');
    assert.ok(!err.safeMessage.includes(KEY));
    return true;
  });
});

test('bridge turns a slow backend and an unknown status into safe errors', async () => {
  const slow = bridgeWith(
    (_payload, init) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    { timeouts: { status: 20 } },
  );
  await assert.rejects(slow.bridge.call('status', { team: 'T', user: 'U', channel: 'C', requestId: 'r' }), { kind: 'timeout' });

  const odd = bridgeWith(() => ({ body: { message: 'ok', requestId: 'r', status: 'deploying' } }));
  await assert.rejects(odd.bridge.call('status', { team: 'T', user: 'U', channel: 'C', requestId: 'r' }), { kind: 'invalid' });
});

test('config refuses to send the bridge key over plain http to another host', () => {
  assert.throws(() => readConfig({}), ConfigError);
  assert.equal(readConfig({ UNTL_SLACK_BRIDGE_KEY: 'k' }).bridgeUrl, BRIDGE_URL);
  assert.throws(() => readConfig({ UNTL_SLACK_BRIDGE_KEY: 'k', UNTL_BRIDGE_URL: 'http://untl.example.com/api/slack' }), ConfigError);
  assert.equal(readConfig({ UNTL_SLACK_BRIDGE_KEY: 'k', UNTL_BRIDGE_URL: 'https://untl.example.com/api/slack' }).bridgeUrl, 'https://untl.example.com/api/slack');
});
