import assert from "node:assert/strict";
import test from "node:test";
import { runAguiToEnd } from "../src/editor/agui";

test("a dropped hosted poll resumes at the last cursor without resubmitting the build", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const paths: string[] = [];
  globalThis.fetch = async (path) => {
    paths.push(String(path));
    switch (paths.length) {
      case 1: return Response.json({ runId: "hosted", cursor: 0 });
      case 2: return Response.json({ next: 1, events: [{ type: "RUN_STARTED" }] });
      case 3: throw new TypeError("connection reset");
      default: return Response.json({ next: 2, done: true, events: [{ type: "RUN_FINISHED" }] });
    }
  };
  const { result } = await runAguiToEnd(
    { threadId: "new", runId: "client", protocolVersion: "1.0", messages: [] },
    new AbortController().signal, () => {},
  );
  assert.equal(result.kind, "success");
  assert.deepEqual(paths, ["/api/agui/run", ...[0,1,1].map(n => "/api/agui/runs/hosted/events?after=" + n)]);
});

test("resuming a passing preview uses the saved cursor and ignores unrelated URLs", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const reads: string[] = [];
  globalThis.fetch = async path => {
    reads.push(String(path));
    return Response.json({ next: 10, done: true, events: [
      { type: "STATE_DELTA", delta: [{ op: "add", path: "/previewUrl", value: "/api/state" }] },
      { type: "STATE_DELTA", delta: [{ op: "add", path: "/previewUrl", value: "events?preview=8" }] },
      { type: "RUN_FINISHED" },
    ] });
  };
  const previews: (string | undefined)[] = [];
  await runAguiToEnd(
    { threadId: "new", runId: "unused", protocolVersion: "1.0", messages: [] },
    new AbortController().signal, steps => previews.push(steps.at(-1)?.previewUrl),
    { resume: { runId: "hosted", after: 7, steps: [
      { id: 3, kind: "build", text: "Build passed", state: "ok", ms: 123, previewUrl: "events?preview=3" },
    ] }, checkpoint: () => {} },
  );
  assert.deepEqual(reads, ["/api/agui/runs/hosted/events?after=7"]);
  assert.deepEqual(previews, ["/api/agui/runs/hosted/events?preview=3", "/api/agui/runs/hosted/events?preview=8"]);
});
