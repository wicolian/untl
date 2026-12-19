// Local server bridge: runs one app server function in QuickJS and forwards
// its db calls to the parent process over stdin and stdout, one JSON line each.
// The parent owns storage and the transaction; this process owns no data.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fnvm = require('./fnvm.js');

function readLine() {
  const bytes = [];
  const one = Buffer.alloc(1);
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, one, 0, 1, null);
    } catch (error) {
      if (error && error.code === 'EAGAIN') continue;
      return null;
    }
    if (n === 0) return bytes.length ? Buffer.concat(bytes).toString('utf8') : null;
    if (one[0] === 10) return Buffer.concat(bytes).toString('utf8');
    bytes.push(Buffer.from(one));
  }
}

function writeLine(value) {
  fs.writeSync(1, JSON.stringify(value) + '\n');
}

function host(op, argsText) {
  let args;
  try {
    args = JSON.parse(argsText);
  } catch {
    return JSON.stringify({ ok: false, error: 'Invalid database request.' });
  }
  writeLine({ op, args });
  const line = readLine();
  if (line === null) return JSON.stringify({ ok: false, error: 'The server stopped.' });
  return line;
}

async function main() {
  const first = readLine();
  if (!first) return;
  const request = JSON.parse(first);
  if (Array.isArray(request.preflight)) {
    try {
      writeLine(await fnvm.preflight(request.preflight));
    } catch {
      writeLine({ ok: false, error: 'The QuickJS sandbox failed.' });
    }
    return;
  }
  try {
    const result = await fnvm.runFunction({ code: request.code, input: request.input, host, ctx: request.ctx });
    writeLine({ done: true, ...result });
  } catch {
    writeLine({ done: true, ok: false, kind: 'internal', error: 'The function failed.' });
  }
}

main().catch(() => {
  try {
    writeLine({ done: true, ok: false, kind: 'internal', error: 'The function failed.' });
  } catch {}
});
