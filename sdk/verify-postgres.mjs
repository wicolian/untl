// Offline acceptance check. Only the disposable cluster receives SQL.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), 'untl-pg-'));
const socket = join(directory, 'socket');
const env = {
  PATH: process.env.PATH,
  PGUSER: 'postgres',
  PGDATABASE: 'postgres',
  PGHOST: socket,
  PGPORT: '5432',
};
const sql = async (query) =>
  (await run('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1', '-c', query], { env })).stdout.trim();
const requests = [];
const feedback = {
  id: 'sales-1',
  appId: 'app-1',
  appTitle: 'Sales review',
  table: 'notes',
  rows: [{ id: 'deal-1', note: "O'Brien\nFresh quote for €20" }],
  approvedAt: 1780000000000,
};
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  if (requests.length === 2) {
    res.writeHead(503).end();
    return;
  }
  res.end(
    JSON.stringify({
      version: 1,
      updatedAt: 1780000000001,
      feedback: request.acknowledged.length ? [] : [feedback],
    }),
  );
});

let container;
try {
  // Only the mounted child is writable by the container. Its parent stays private.
  await mkdir(socket);
  await chmod(socket, 0o733);
  container = (
    await run('docker', [
      'run',
      '-d',
      '--rm',
      '--pull=never',
      '--network=none',
      '--user=postgres',
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '-v',
      socket + ':/var/run/postgresql',
      'postgres:16',
      '-c',
      'listen_addresses=',
    ])
  ).stdout.trim();
  for (let i = 0; ; i++) {
    try {
      if ((await sql("SELECT current_setting('listen_addresses')")) === '') {
        const logs = await run('docker', ['logs', container]);
        if (logs.stdout.includes('init process complete')) break;
      }
    } catch {}
    if (i === 100) throw Error('Temporary PostgreSQL fixture failed to start.');
    await sleep(100);
  }
  await sql(await readFile(new URL('./setup.sql', import.meta.url), 'utf8'));
  await sql(`
    CREATE ROLE untl_sync LOGIN;
    CREATE SCHEMA sales;
    CREATE TABLE sales.deals (id text, company text, stage text, internal text);
    INSERT INTO sales.deals VALUES ('deal-1','Example','trial','private');
    CREATE VIEW sales.opportunities AS SELECT * FROM sales.deals;
    GRANT USAGE ON SCHEMA sales, untl TO untl_sync;
    GRANT SELECT (id, company, stage) ON sales.opportunities TO untl_sync;
    GRANT INSERT (delivery_id, payload), SELECT (delivery_id) ON untl.feedback TO untl_sync;
  `);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const script = fileURLToPath(new URL('./untl.mjs', import.meta.url));
  const client = {
    ...env,
    PGUSER: 'untl_sync',
    UNTL_OPERATOR_URL: 'http://127.0.0.1:' + server.address().port,
    UNTL_PRODUCT_TOKEN: 'synthetic',
    UNTL_VIEW: 'sales.opportunities',
    UNTL_FIELDS: 'id,company,stage',
  };
  const cli = (view = client.UNTL_VIEW) =>
    run(process.execPath, [script, 'once'], {
      env: { ...client, UNTL_VIEW: view },
    });
  await sql('GRANT SELECT (id, company, stage) ON sales.deals TO untl_sync');
  await assert.rejects(cli('sales.deals'), /must be a view/);
  assert.equal(requests.length, 0);
  await sql('REVOKE SELECT (id, company, stage) ON sales.deals FROM untl_sync');
  await assert.rejects(cli(), /HTTP 503/);
  await cli();
  assert.deepEqual(
    requests.map((r) => r.acknowledged),
    [[], ['sales-1'], [], ['sales-1']],
  );
  assert.deepEqual(requests[0].rows, [{ id: 'deal-1', company: 'Example', stage: 'trial' }]);
  assert.deepEqual(JSON.parse(await sql('SELECT json_agg(payload) FROM untl.feedback')), [
    feedback,
  ]);
  await sql('DELETE FROM sales.deals');
  await cli();
  assert.deepEqual(requests[4].rows, []);
  assert.notEqual(requests[4].revision, requests[0].revision);
  const worker = spawn(process.execPath, [script, 'watch'], {
    env: { ...client, UNTL_INTERVAL_SECONDS: '1' },
    timeout: 10000,
  });
  const counts = [];
  try {
    for await (const line of createInterface({ input: worker.stdout })) {
      counts.push(JSON.parse(line).rows);
      if (counts.length === 2) break;
      await sql("INSERT INTO sales.deals VALUES ('deal-2', 'Demo', 'won', 'private')");
    }
    assert.deepEqual(counts, [0, 1]);
    assert.deepEqual(requests.at(-1).rows, [{ id: 'deal-2', company: 'Demo', stage: 'won' }]);
  } finally {
    worker.kill();
  }
  console.log(
    'PASS: PostgreSQL projection, delivery replay, one inbox row, empty refresh and watch.',
  );
} finally {
  server.close();
  if (container) await run('docker', ['rm', '-f', container]);
  await rm(directory, { recursive: true, force: true });
}
