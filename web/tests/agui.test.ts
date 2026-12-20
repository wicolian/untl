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
