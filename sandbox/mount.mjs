// Exercise the same module we pack for the browser. The DOM, timers, bridge and
// application all live inside a disposable WASM heap. No Node objects, host
// callbacks, module loader, workspace data or network reach the application.
import { parentPort, workerData } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-wasmfile-release-sync";

const dom = readFileSync(new URL(import.meta.resolve("linkedom/worker")), "utf8");
const setup = `
{
  const win = parseHTML('<html><head></head><body><div id="root"></div></body></html>');
  win.document.title = ${JSON.stringify(workerData.title ?? "Untl app")};
  const noop = () => {};
  const rows = [];
  // The guest receives only values. IDs and cloned JSON stay in this mount.
  const ids = ${JSON.stringify(Array.from({ length: 128 }, () => randomUUID()))};
  let nextId = 0;
  Object.assign(globalThis, {
    window: win, self: win, document: win.document, navigator: {userAgent:"Untl"},
    crypto: {randomUUID: () => ids[nextId++ % ids.length]},
    structuredClone: value => value === undefined ? undefined : JSON.parse(JSON.stringify(value)),
    Node, NodeFilter, ShadowRoot, Element, HTMLElement, HTMLInputElement, HTMLFormElement,
    HTMLButtonElement, HTMLSelectElement, HTMLTextAreaElement, SVGElement, Event: win.Event,
    DocumentFragment: function(){ return win.document.createDocumentFragment() },
    CustomEvent, MutationObserver: win.MutationObserver,
    addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win),
    console: {log:noop, warn:noop, error:noop, info:noop, debug:noop},
    matchMedia: query => ({matches:query.includes("prefers-reduced-motion"), addListener:noop, removeListener:noop, addEventListener:noop, removeEventListener:noop}),
    getComputedStyle: el => el.style,
    innerWidth:1440, innerHeight:900, devicePixelRatio:1,
    ResizeObserver: class {observe(){} unobserve(){} disconnect(){}},
    IntersectionObserver: class {observe(){} unobserve(){} disconnect(){}},
    untl: {state:{}, data:{}, links:[], server:false, save:async v => v,
      tables:{read:async () => [], call:async () => null},
      records:{all:rows, ready:Promise.resolve(rows), onChange:()=>noop, reports:{}}},
  });
  HTMLElement.prototype.scrollIntoView = noop;
  Element.prototype.animate = () => ({cancel:noop, finish:noop, finished:Promise.resolve()});
  const root = win.document.getElementById("root");
  let now = 0, seq = 0, failure = "";
  // Advance time only between tasks. React uses performance.now to yield.
  const queue = new Map();
  const schedule = (fn, ms, repeat) => {
    const id = ++seq;
    queue.set(id, {fn, at:now + (+ms || 0), repeat});
    return id;
  };
  Object.assign(globalThis, {
    reportError: e => {failure ||= String(e || "Uncaught error").slice(0,300)},
    performance: {now: () => now},
    setTimeout: (fn, ms, ...args) => schedule(() => fn(...args), ms),
    setInterval: (fn, ms, ...args) => schedule(() => fn(...args), ms, +ms || 1),
    requestAnimationFrame: fn => schedule(() => fn(now), 16),
    clearTimeout: id => queue.delete(id), clearInterval: id => queue.delete(id),
    cancelAnimationFrame: id => queue.delete(id),
    queueMicrotask: fn => Promise.resolve().then(fn).catch(reportError),
    tick: until => {
      let key, next;
      for (const [id,t] of queue) if (t.at <= until && (!next || t.at < next.at)) {key=id; next=t}
      if (!next || failure) {now=until; return false}
      now = Math.max(now, next.at);
      if (next.repeat) next.at += next.repeat;
      else queue.delete(key);
      next.fn();
      return true;
    },
    tryAction: () => {
      const buttons = [...root.querySelectorAll("button:not([disabled])")];
      const button = buttons.find(b => b.matches('[data-variant="default"], .bg-primary')) || buttons[0];
      button?.click();
    },
    problem: () => failure || (root.textContent.trim() ||
      root.querySelector("canvas,svg,img,video,input,textarea,button,[role=progressbar]") ? "" : "The app rendered an empty root.")
  });
}
`;

async function mount(js, vendors) {
  const start = performance.now();
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(48 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const expired = () => performance.now() - start > 2200;
  runtime.setInterruptHandler(expired);
  const vm = runtime.newContext();
  function evaluate(source, module = false) {
    const handle = vm.unwrapResult(vm.evalCode(source, "preview.js", {type:module ? "module" : "global"}));
    try {
      if (!module) return vm.dump(handle);
      const state = vm.getPromiseState(handle);
      if (state.type === "rejected") vm.unwrapResult({error:state.error});
      if (state.type === "fulfilled" && state.value !== handle) state.value.dispose();
    } finally {
      handle.dispose();
    }
  }
  function settle(until) {
    for (let i = 0; i < 500 && !expired(); i++) {
      const count = vm.unwrapResult(runtime.executePendingJobs(100));
      if (count === 100) continue;
      if (!evaluate("tick(" + until + ")")) return;
    }
    throw Error("The app did not settle.");
  }
  try {
    evaluate(`
      class Formatter {format(v) {return String(v)} resolvedOptions(){return {locale:"en-US",timeZone:"UTC"}}}
      globalThis.Intl = {NumberFormat:Formatter,DateTimeFormat:Formatter,RelativeTimeFormat:Formatter};
      globalThis.atob = text => {
        let bits = 0, value = 0, result = "";
        for (const c of text) {
          const digit = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(c);
          if (digit < 0) continue;
          value = value << 6 | digit;
          bits += 6;
          if (bits >= 8) result += String.fromCharCode(value >> (bits -= 8) & 255);
        }
        return result;
      }; void 0`);
    evaluate(dom + setup, true);
    for (const vendor of vendors) evaluate(vendor + "\n;void 0");
    evaluate(js, true);
    settle(1000);
    if (!evaluate("problem()")) evaluate("tryAction();void 0");
    settle(2000);
    return String(evaluate("problem()")).slice(0, 300);
  } catch (e) {
    return String(e?.message || e).slice(0, 300);
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

// Leave missing browser facilities to the real frame. Asking the model
// to replace a working feature because this DOM lacks it wastes a turn.
const problem = await mount(workerData.js, workerData.vendors);
const needsBrowser = /Error creating WebGL context|WebGL 2 is not available/i.test(problem)
  || /'(URL|URLSearchParams|FormData|FileReader|TextEncoder|TextDecoder|DOMMatrix|Path2D|Image|Audio|PointerEvent)' is not defined/.test(problem);
parentPort.postMessage(needsBrowser ? { unavailable: "Needs browser check: " + problem } : { problem });
