import { createBridge } from '../src/bridge.js';

export const BRIDGE_URL = 'http://127.0.0.1:4317/api/slack';
export const KEY = 'test-bridge-key-0123456789';

/**
 * Fake fetch for the Untl bridge. `answer(payload)` returns {status, body} or a Promise of it.
 * Every request is recorded with its URL, headers and parsed JSON body.
 */
export function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, payload });
    const out = await answer(payload, init);
    return new Response(JSON.stringify(out.body ?? null), {
      status: out.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

export function bridgeWith(answer, extra = {}) {
  const fake = fakeFetch(answer);
  return { bridge: createBridge({ bridgeUrl: BRIDGE_URL, bridgeKey: KEY, fetchImpl: fake.fetchImpl, ...extra }), calls: fake.calls };
}

/** Records every Slack-facing call in order: ack, respond, and Web API methods. */
export function slackRecorder() {
  const log = [];
  let ts = 1000;
  return {
    log,
    ack: async (arg) => void log.push({ kind: 'ack', arg }),
    respond: async (arg) => void log.push({ kind: 'respond', arg }),
    client: {
      chat: {
        postMessage: async (arg) => {
          log.push({ kind: 'postMessage', arg });
          return { ok: true, ts: `${++ts}.000100` };
        },
        update: async (arg) => void log.push({ kind: 'update', arg }),
        postEphemeral: async (arg) => void log.push({ kind: 'postEphemeral', arg }),
      },
    },
  };
}

export const quietLogger = { info() {}, warn() {}, error() {} };

/** Deferred promise, to hold the bridge open while asserting what Slack already saw. */
export function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** Synthetic block_actions body for a click on a card button. */
export function clickBody(userId, teamId = 'T0001') {
  return { type: 'block_actions', user: { id: userId, team_id: teamId }, team: { id: teamId } };
}
