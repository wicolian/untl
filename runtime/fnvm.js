'use strict';

// QuickJS sandbox for app server functions. Each call gets a fresh runtime
// with a 16 MiB heap, 320 KiB stack and a short execution deadline. The guest
// code sees only a small synchronous `db` object that forwards to the host.
const { newQuickJSWASMModuleFromVariant, DefaultIntrinsics, Scope } = require('quickjs-emscripten-core');
const variant = require('@jitl/quickjs-wasmfile-release-sync').default;

const LIMITS = Object.freeze({
  heapBytes: 16 * 1024 * 1024,
  stackBytes: 320 * 1024,
  deadlineMs: 500,
  outputBytes: 64_000,
});

let loaded;
function load() {
  if (!loaded) loaded = newQuickJSWASMModuleFromVariant(variant);
  return loaded;
}

// Evaluated before guest code so it captures the real JSON functions.
const SHIM = `(function () {
  const host = globalThis.__host;
  globalThis.__host = undefined;
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  const call = (op, args) => {
    const reply = parse(host(op, stringify(args)));
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  };
  return {
    get: (table, id) => call('get', [table, id]),
    list: (table, options) => call('list', [table, options === undefined ? {} : options]),
    insert: (table, values) => call('insert', [table, values]),
    update: (table, id, values) => call('update', [table, id, values]),
    delete: (table, id) => call('delete', [table, id]),
  };
})()`;

const DRIVER = `(function (fn, input, db, ctx) {
  const stringify = JSON.stringify;
  let value;
  try {
    value = fn(input, db, ctx);
  } catch (e) {
    let message = 'The function failed.';
    try {
      if (e && typeof e.message === 'string' && e.message) message = e.message;
      else if (typeof e === 'string' && e) message = e;
    } catch {}
    message = message.slice(0, 300);
    return stringify({ ok: false, kind: 'user', error: message });
  }
  let text;
  try {
    text = stringify(value === undefined ? null : value);
  } catch (e) {
    return stringify({ ok: false, kind: 'internal', error: 'The function returned a value that is not plain JSON.' });
  }
  if (typeof text !== 'string') return stringify({ ok: false, kind: 'internal', error: 'The function returned an invalid result.' });
  if (text.length > ${LIMITS.outputBytes}) return stringify({ ok: false, kind: 'internal', error: 'The function returned too much data.' });
  return stringify({ ok: true, json: text });
})`;

function setup(scope, module, host) {
  const runtime = scope.manage(module.newRuntime());
  runtime.setMemoryLimit(LIMITS.heapBytes);
  runtime.setMaxStackSize(LIMITS.stackBytes);
  const vm = scope.manage(runtime.newContext({
    intrinsics: { ...DefaultIntrinsics, Date: false, Promise: false },
  }));
  const deadline = performance.now() + LIMITS.deadlineMs;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  const take = result => {
    if (result.error) {
      result.error.dispose();
      throw Error('QuickJS error');
    }
    return scope.manage(result.value);
  };
  const evaluate = source => take(vm.evalCode(source, 'function.js', { type: 'global', strict: true }));
  if (host) {
    const hostFn = scope.manage(vm.newFunction('__host', (opHandle, argsHandle) => {
      const op = vm.getString(opHandle);
      const args = vm.getString(argsHandle);
      let reply;
      try {
        reply = host(op, args);
      } catch {
        reply = JSON.stringify({ ok: false, error: 'Invalid database request.' });
      }
      return vm.newString(typeof reply === 'string' ? reply : '{"ok":false,"error":"Invalid database request."}');
    }));
    vm.setProp(vm.global, '__host', hostFn);
  }
  return { runtime, vm, deadline, evaluate };
}

// The caller as the server resolved it, frozen so the function cannot change it.
// Never taken from input: ctx.user is who the server says called.
function ctxLiteral(ctx) {
  const value = ctx && typeof ctx === 'object' ? ctx : {};
  const user = value.user && typeof value.user === 'object' ? value.user : {};
  const app = value.app && typeof value.app === 'object' ? value.app : {};
  const plain = {
    user: { email: typeof user.email === 'string' ? user.email : null, role: typeof user.role === 'string' ? user.role : 'guest' },
    app: { id: typeof app.id === 'string' ? app.id : null },
    action: typeof value.action === 'string' ? value.action : null,
    reason: typeof value.reason === 'string' ? value.reason : null,
  };
  return JSON.stringify(JSON.stringify(plain)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

async function runFunction({ code, input, host, ctx }) {
  const module = await load();
  return Scope.withScope(scope => {
    const { runtime, vm, deadline, evaluate } = setup(scope, module, host);
    let fn;
    try {
      fn = evaluate('(' + code + ')');
    } catch {
      return { ok: false, kind: 'internal', error: 'The function is not valid JavaScript.' };
    }
    if (vm.typeof(fn) !== 'function') {
      return { ok: false, kind: 'internal', error: 'The function must be a function (input, db).' };
    }
    let db;
    try {
      db = evaluate(SHIM);
      if (vm.typeof(db) !== 'object') throw Error();
    } catch {
      return { ok: false, kind: 'internal', error: 'Could not start the database API.' };
    }
    const driver = evaluate(DRIVER);
    const json = JSON.stringify(input);
    const literal = JSON.stringify(json).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    let inputHandle;
    try {
      inputHandle = evaluate('JSON.parse(' + literal + ')');
    } catch {
      return { ok: false, kind: 'internal', error: 'Invalid function input.' };
    }
    let ctxHandle;
    try {
      ctxHandle = evaluate('(function (o) { Object.freeze(o.user); Object.freeze(o.app); return Object.freeze(o); })(JSON.parse(' +
        ctxLiteral(ctx) + '))');
    } catch {
      return { ok: false, kind: 'internal', error: 'Could not start the function.' };
    }
    const result = vm.callFunction(driver, vm.undefined, fn, inputHandle, db, ctxHandle);
    if (result.error) {
      result.error.dispose();
      return {
        ok: false,
        kind: 'internal',
        error: performance.now() >= deadline ? 'The function ran too long.' : 'The function failed.',
      };
    }
    const text = scope.manage(result.value);
    if (runtime.hasPendingJob() || performance.now() >= deadline || vm.typeof(text) !== 'string') {
      return { ok: false, kind: 'internal', error: 'The function ran too long.' };
    }
    let reply;
    try {
      reply = JSON.parse(vm.getString(text));
    } catch {
      return { ok: false, kind: 'internal', error: 'The function failed.' };
    }
    if (reply && reply.ok === true && typeof reply.json === 'string') {
      try {
        return { ok: true, value: JSON.parse(reply.json) };
      } catch {
        return { ok: false, kind: 'internal', error: 'The function returned an invalid result.' };
      }
    }
    return {
      ok: false,
      kind: reply && reply.kind === 'user' ? 'user' : 'internal',
      error: reply && typeof reply.error === 'string' ? reply.error : 'The function failed.',
    };
  });
}

async function preflight(codes) {
  const module = await load();
  for (const code of codes) {
    const problem = await Scope.withScope(scope => {
      const { vm, evaluate } = setup(scope, module, null);
      let fn;
      try {
        fn = evaluate('(' + code + ')');
      } catch (error) {
        return error && typeof error.message === 'string' && error.message
          ? error.message.slice(0, 300)
          : 'It is not valid JavaScript.';
      }
      if (vm.typeof(fn) !== 'function') return 'It must be a function (input, db) { ... }.';
      return null;
    });
    if (problem) return { ok: false, error: problem };
  }
  return { ok: true };
}

module.exports = { runFunction, preflight, LIMITS };
