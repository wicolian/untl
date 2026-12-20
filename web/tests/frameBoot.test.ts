import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { documentFor } from "../src/frameBoot";

type Message = Record<string, unknown>;
type Listener = (event: unknown) => void;

// Run the real boot script from frameBoot.ts with small browser stand-ins.
function boot(
  check: boolean,
  server = false,
  previewTables?: { tables?: Record<string, unknown>; functions?: Record<string, { code?: string }> },
  identity?: {
    user?: { id: string; email: string; name?: string; role?: string };
    people?: { id: string; name: string; email: string; role: string }[];
  },
) {
  const listeners: Record<string, Listener[]> = {};
  const channels: FakePort[] = [];
  const timers: (() => void)[] = [];
  class FakePort {
    messages: Message[] = [];
    onmessage: ((event: { data: Message }) => void) | null = null;
    postMessage(message: Message) {
      this.messages.push(message);
    }
  }
  class FakeChannel {
    port1: FakePort;
    port2: Record<string, unknown>;
    constructor() {
      this.port1 = new FakePort();
      this.port2 = {};
      channels.push(this.port1);
    }
  }
  const window = {
    innerWidth: 390,
    addEventListener(type: string, fn: Listener) {
      (listeners[type] ??= []).push(fn);
    },
  };
  const document = {
    readyState: "complete",
    addEventListener() {},
    body: { innerText: "Hello", querySelectorAll: () => [] },
    documentElement: { scrollWidth: 390 },
  };
  const parent = { postMessage() {} };
  const context = vm.createContext({
    window,
    document,
    parent,
    MessageChannel: FakeChannel,
    MessagePort: FakePort,
    setTimeout: (fn: () => void) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout() {},
    TextEncoder,
  });
  const doc = documentFor(
    "<!doctype html><html><body>Hello</body></html>",
    { data: {}, links: [], state: {}, server, ...(previewTables ? { previewTables } : {}), ...(identity ?? {}) },
    check,
  );
  const script = doc.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, "boot script found");
  vm.runInContext(script[1], context);
  const port = channels[0];
  assert.ok(port, "frame port created");
  const fire = (type: string, event: unknown) => {
    for (const fn of listeners[type] ?? []) fn(event);
  };
  const flush = () => {
    for (let i = 0; i < 50 && timers.length; i++) timers.shift()!();
  };
  const untl = vm.runInContext("window.untl", context) as {
    save(next: Record<string, unknown>): Promise<unknown>;
    run(input: Record<string, unknown>): Promise<unknown>;
    tables?: {
      read(name: string): Promise<Record<string, unknown>[]>;
      call(fn: string, input: Record<string, unknown>): Promise<unknown>;
    };
  };
  return { port, fire, flush, untl, context };
}

test("a hidden preview reports a startup save without passing row data to repair", async () => {
  const frame = boot(true);
  const pending = frame.untl.save({ votes: [{ name: "private-row" }] });
  const request = frame.port.messages.find((m) => m.kind === "save");
  assert.ok(request);
  frame.port.onmessage?.({ data: { id: request.id } });
  await pending;
  frame.flush();
  const check = frame.port.messages.find((m) => m.check)?.check;
  assert.deepEqual(JSON.parse(JSON.stringify(check)), {
    ok: false,
    problem: "startupSave",
    message: "",
  });
});

test("a rejection outside the check posts nothing", () => {
  const frame = boot(false);
  frame.fire("unhandledrejection", { reason: new Error("outside") });
  frame.flush();
  assert.deepEqual(frame.port.messages, []);
});

test("a server action on startup would write after launch even if preview refuses it", async () => {
  const frame = boot(true, true);
  const pending = frame.untl.run({ action: "reset" });
  const request = frame.port.messages.find((m) => m.kind === "run");
  assert.ok(request);
  frame.port.onmessage?.({
    data: { id: request.id, error: "Launch to run this server action." },
  });
  await assert.rejects(pending);
  frame.flush();
  const check = frame.port.messages.find((m) => m.check)?.check;
  assert.equal((check as Message).problem, "startupSave");
});

test("an app rejection during the check is reported and a later one is ignored", () => {
  const frame = boot(true);
  frame.fire("unhandledrejection", { reason: new Error("app broke") });
  frame.flush();
  const error = frame.port.messages.find((m) => typeof m.error === "string");
  assert.ok(error);
  assert.equal(error.rejection, true);
  assert.equal(error.error, "app broke");
  const check = frame.port.messages.find((m) => m.check);
  assert.ok(check);
  const result = check.check as Record<string, unknown>;
  assert.equal(result.ok, false);
  assert.equal(result.problem, "rejection");
  assert.equal(result.message, "app broke");
  const count = frame.port.messages.length;
  frame.fire("unhandledrejection", { reason: new Error("too late") });
  frame.flush();
  assert.equal(frame.port.messages.length, count);
});

test("an untl.run refusal during the check is not reported", async () => {
  const frame = boot(true);
  const pending = frame.untl.run({ type: "noop" });
  const request = frame.port.messages.find((m) => m.kind === "run");
  assert.ok(request);
  assert.ok(Number.isInteger(request.id));
  const refused = pending.catch((e) => e);
  frame.port.onmessage?.({
    data: { id: request.id, error: "Launch to run this server action." },
  });
  const reason = await refused;
  assert.equal(typeof (reason as { message?: unknown }).message, "string");
  frame.fire("unhandledrejection", { reason });
  frame.flush();
  assert.equal(
    frame.port.messages.some((m) => typeof m.error === "string"),
    false,
  );
  const check = frame.port.messages.find((m) => m.check);
  assert.ok(check);
  assert.equal((check.check as { ok: unknown }).ok, true);
});

test("a draft preview runs its declared tables and sample loader in memory, not on the server", async () => {
  const frame = boot(false, false, {
    tables: { records: { columns: { account: { type: "text" } } } },
    functions: {
      load_sample: {
        code: "function (input, db) { db.insert('records', {account: 'Northwind'}); return {loaded: true}; }",
      },
    },
  });
  assert.ok(frame.untl.tables, "preview tables are available");
  const rows = await frame.untl.tables.read("records");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].account, "Northwind");
  // The sample loader ran once on open, so a second call adds a second row.
  const out = await frame.untl.tables.call("load_sample", {});
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { loaded: true });
  assert.equal((await frame.untl.tables.read("records")).length, 2);
  assert.equal(frame.port.messages.some((m) => m.kind === "table" || m.kind === "call"), false);
  const plain = boot(false);
  assert.equal(plain.untl.tables, undefined);
});

test("the frame may load scripts only from its own /vendor/ path, never the whole origin", () => {
  const g = globalThis as unknown as { location?: unknown };
  const before = g.location;
  g.location = { protocol: "https:", origin: "https://app.example" };
  try {
    const doc = documentFor("<!doctype html><html><body>Hi</body></html>", { data: {}, links: [], state: {}, server: false }, false);
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(doc)?.[1] ?? "";
    const scriptSrc = /script-src ([^;]*)/.exec(csp)?.[1].trim().split(/\s+/) ?? [];
    assert.deepEqual(scriptSrc, ["'unsafe-inline'", "https://app.example/vendor/"]);
    assert.match(csp, /connect-src 'none'/);
  } finally {
    g.location = before;
  }
});

test("a fallback scene loads only the pinned engine before its module and classic scripts", () => {
  const page = documentFor(`<script src="https://cdn.jsdelivr.net/npm/three@0.150.0/build/three.min.js"></script>
<script type="module">import * as T from "https://unpkg.com/three@0.160.0/build/three.module.js";
import {OrbitControls as Orbit} from 'three/addons/controls/OrbitControls.js';
window.scene = new T.Scene();</script>
<script>window.camera = new THREE.PerspectiveCamera()</script>
<script src="https://unpkg.com/unrelated"></script>`, {data:{},links:[],state:{},server:false}, true);
  assert.doesNotMatch(page, /unpkg\.com\/three|cdn\.jsdelivr/);
  assert.match(page, /unpkg\.com\/unrelated/);
  assert.match(page, /src="\/vendor\/three@[^"]+" integrity="sha384-[^"]+" crossorigin="anonymous"/);
  const scripts = [...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].slice(1);
  const context = vm.createContext({ __untlVendor: {
    three: { Scene: class {}, PerspectiveCamera: class {} },
    "three/addons/controls/OrbitControls.js": { OrbitControls: class {} },
  }});
  context.window = context;
  for (const [, source] of scripts) vm.runInContext(source, context);
  assert.ok(context.scene && context.camera);
});

test("a console-only renderer error fails the startup check without sharing its arguments", () => {
  const frame = boot(true);
  vm.runInContext('console.error("private scene data")', frame.context);
  frame.flush();
  const check = frame.port.messages.find((m) => m.check)?.check as { ok: boolean; problem: string };
  assert.equal(check.ok, false);
  assert.equal(check.problem, "error");
  assert.doesNotMatch(JSON.stringify(check), /private scene data/);
});

test("a workspace viewer gets their identity and the people who can open the app, and a public link gets neither", () => {
  const people = [
    { id: "a".repeat(64), name: "Owner", email: "owner@example.test", role: "owner" },
    { id: "b".repeat(64), name: "Ana", email: "ana@example.test", role: "builder" },
  ];
  const signedIn = boot(false, false, undefined, {
    user: { id: "b".repeat(64), email: "ana@example.test", name: "Ana", role: "builder" },
    people,
  });
  const untl = signedIn.untl as unknown as {
    user?: { id: string; email: string; name?: string; role?: string };
    people?: { id: string; name: string; email: string; role: string }[];
  };
  assert.deepEqual(JSON.parse(JSON.stringify(untl.user)), {
    id: "b".repeat(64),
    email: "ana@example.test",
    name: "Ana",
    role: "builder",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(untl.people)), people);
  const guest = boot(false);
  const open = guest.untl as unknown as { user?: unknown; people?: unknown };
  assert.equal(open.user, undefined, "a public link viewer has no user");
  assert.equal(open.people, undefined, "a public link viewer never sees the people list");
});

test("reloading an emptied preview preserves the deletion and continues the row sequence", async () => {
  const preview = {
    tables: { tasks: {} },
    functions: {
      load_sample: { code: "function (_, db) { db.insert('tasks', {name:'Example'}); }" },
      add: { code: "function (input, db) { return db.insert('tasks', input); }" },
    },
    // A saved empty table is distinct from a first visit.
    saved: { rows: { tasks: [] }, seq: 7 },
    persist: true,
  };
  const frame = boot(false, false, preview);
  const tables = frame.untl.tables!;
  assert.equal((await tables.read("tasks")).length, 0);
  const added = tables.call("add", { name: "Review" });
  const save = frame.port.messages.find(m => m.kind === "preview-save");
  assert.ok(save);
  frame.port.onmessage?.({ data: { kind: save.kind, id: save.id } });
  await added;
  const restored = { ...preview, saved: JSON.parse(String(save.bytes)) };
  const reopened = boot(false, false, restored);
  const rows = await reopened.untl.tables!.read("tasks");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Review");
  assert.equal(rows[0].id, "row_8");
});

test("a preview function gets the same ctx shape as the server, so ctx.user works", async () => {
  // The builder is told to record "who did this" with ctx.user.email; the
  // preview used to call functions without ctx, so every such add failed.
  const preview = {
    tables: { members: {} },
    functions: {
      add: { code: "function (input, db, ctx) { return db.insert('members', { name: input.name, added_by: ctx.user.email, role: ctx.user.role }); }" },
    },
  };
  const frame = boot(false, false, preview);
  const out = (await frame.untl.tables!.call("add", { name: "Ana" })) as Record<string, unknown>;
  assert.equal(out.name, "Ana");
  assert.equal(out.added_by, null, "no signed-in user in this frame");
  assert.equal(out.role, "owner", "the builder previews as the owner");
});
