'use strict';

// Worker thread for hosted app functions: the thread receives the app's table
// rows, runs the function in QuickJS through fnvm and returns the new rows.
// It holds no storage credentials, app metadata or network access.
const { parentPort, workerData } = require('node:worker_threads');
const fnvm = require('./fnvm');
const tables = require('./tables');

async function main() {
  if (Array.isArray(workerData.preflight)) {
    parentPort.postMessage(await fnvm.preflight(workerData.preflight));
    return;
  }
  const engine = new tables.Engine(workerData.schema, workerData.rows, workerData.seq, workerData.bound, workerData.writes,
    workerData.scope);
  // A map object refusal keeps its 403 when the function lets it end the call.
  let refused = null, missing = null;
  const host = (op, argsText) => {
    let args;
    try {
      args = JSON.parse(argsText);
    } catch {
      return JSON.stringify({ ok: false, error: 'Invalid database request.' });
    }
    try {
      const value = engine.apply(op, args);
      return JSON.stringify({ ok: true, value });
    } catch (error) {
      const message = error && typeof error.message === 'string' && error.message
        ? error.message.slice(0, 300)
        : 'Invalid database request.';
      if (Number(error?.status) === 403 && !refused) refused = message;
      if (Number(error?.status) === 404 && !missing) missing = message;
      return JSON.stringify({ ok: false, error: message });
    }
  };
  const result = await fnvm.runFunction({ code: workerData.code, input: workerData.input, host, ctx: workerData.ctx });
  if (result.ok) {
    parentPort.postMessage({ ok: true, value: result.value, rows: engine.rows, seq: engine.seq, seqs: engine.seqs,
      changes: engine.changes });
  } else {
    parentPort.postMessage(refused && result.kind === 'user' && result.error === refused
      ? { ok: false, kind: 'refused', error: refused }
      : missing && result.kind === 'user' && result.error === missing
        ? { ok: false, kind: 'missing', error: missing }
        : { ok: false, kind: result.kind, error: result.error });
  }
}

main().catch(() => {
  parentPort.postMessage({ ok: false, kind: 'internal', error: 'The function failed.' });
});
