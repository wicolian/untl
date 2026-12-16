'use strict';

const { Worker } = require('node:worker_threads');

const countRows = `function handle(input, state, data) {
  return { state, output: { count: Object.values(data).reduce((n, rows) => n + rows.length, 0) } };
}`;

// A separate thread also bounds time spent in non-interruptible VM operations.
// The thread receives no environment, app metadata or storage credentials.
async function runWorker(source, args) {
  const worker = new Worker(require.resolve('./vm.js'), {
    workerData: { source, args },
    env: {}, execArgv: [], stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(()=>{ console.warn('sandbox worker deadline'); reject() }, 3500);
      worker.once('message', resolve);
      worker.once('error', () => {console.warn('sandbox worker startup failure');reject()});
      worker.once('exit', () => reject());
    });
    if (typeof result !== 'string' || Buffer.byteLength(result) > 132_000) throw Error();
    if (args === null && result === 'ready') return;
    const value = JSON.parse(result);
    if (!value || !Object.hasOwn(value, 'state') || !Object.hasOwn(value, 'output')) throw Error();
    return value;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

function reduce(server, input, state, data, links) {
  return runWorker(server || countRows, JSON.stringify([input, state, data, links]));
}

function preflight(server) {
  return runWorker(server, null);
}

module.exports = { reduce, preflight };
