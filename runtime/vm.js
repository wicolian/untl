'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { newQuickJSWASMModuleFromVariant, DefaultIntrinsics, Scope } = require('quickjs-emscripten-core');
const variant = require('@jitl/quickjs-wasmfile-release-sync').default;

// Compile this closure before guest code runs. Only a JSON string crosses back.
// In particular, never inspect a guest exception or invoke a guest getter in Node.
const bridge = `(() => {
  const { parse, stringify } = JSON;
  const { getPrototypeOf, prototype, hasOwn } = Object;
  const { isArray } = Array;
  const { isFinite } = Number;
  function check(key, value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || isFinite(value)) return value;
    if (typeof value === 'object' &&
        (isArray(value) || getPrototypeOf(value) === prototype || getPrototypeOf(value) === null)) return value;
    throw 0;
  }
  return (fn, args) => {
    const [input, state, data, links] = parse(args);
    const result = fn(input, state, data, links);
    if (!result || getPrototypeOf(result) !== prototype ||
        !hasOwn(result, 'state') || !hasOwn(result, 'output')) throw 0;
    const text = stringify({state: result.state, output: result.output}, check);
    if (text.length > 132000) throw 0;
    return text;
  };
})()`;

async function run() {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  return Scope.withScope(scope => {
    const runtime = scope.manage(module.newRuntime());
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(320 * 1024);

    const vm = scope.manage(runtime.newContext({
      // The syntax check recognizes async declarations. Actual calls run
      // synchronously with Promise disabled and reject non-JSON results.
      intrinsics: { ...DefaultIntrinsics, Date: false, Promise: workerData.args === null },
    }));
    const take = result => {
      if (result.error) {
        result.error.dispose();
        throw Error();
      }
      return scope.manage(result.value);
    };
    const evaluate = source => take(vm.evalCode(source, 'app.js', { type: 'global', strict: true }));
    const invoke = evaluate(bridge);
    const deadline = performance.now() + 300;
    runtime.setInterruptHandler(() => performance.now() >= deadline);
    const fn = evaluate(workerData.source + '\n;handle');
    if (workerData.args === null) {
      if (vm.typeof(fn) !== 'function' || runtime.hasPendingJob() || performance.now() >= deadline) throw Error();
      return 'ready';
    }
    const args = scope.manage(vm.newString(workerData.args));
    const result = take(vm.callFunction(invoke, vm.undefined, fn, args));
    if (runtime.hasPendingJob() || performance.now() >= deadline || vm.typeof(result) !== 'string') throw Error();
    return vm.getString(result);
  });
}

run().then(text => parentPort.postMessage(text), () => parentPort.postMessage(null));
