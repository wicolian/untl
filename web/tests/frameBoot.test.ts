import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { documentFor } from "../src/frameBoot";

type Message = Record<string, unknown>;
type Listener = (event: unknown) => void;

// Run the real boot script from frameBoot.ts with small browser stand-ins.
function boot(check: boolean, server = false) {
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
    { data: {}, links: [], state: {}, server },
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
  };
  return { port, fire, flush, untl };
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
