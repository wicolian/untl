// The HTTP sandbox service (server.mjs) used when self-hosting without Lambda. The build itself is
// covered by contract.test.mjs; here a stand-in runner checks the HTTP shape, the queue and limits.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createSandboxServer } from "../server.mjs";

async function serve(run) {
  const server = createSandboxServer({ run });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

test("POST /build answers with the runner's contract reply", async () => {
  const { base, close } = await serve(async (request) => ({ ok: true, command: request.command, exitCode: 0, durationMs: 1, diagnostics: [], log: Object.keys(request.files).join(","), html: "<!doctype html>", bytes: 15 }));
  try {
    const res = await fetch(`${base}/build`, { method: "POST", body: JSON.stringify({ files: { "src/App.tsx": "x" }, command: "build" }) });
    assert.equal(res.status, 200);
    const reply = await res.json();
    assert.equal(reply.ok, true);
    assert.equal(reply.log, "src/App.tsx");
    assert.equal((await (await fetch(`${base}/health`)).json()).ok, true);
    assert.equal((await fetch(`${base}/other`)).status, 404);
    assert.equal((await fetch(`${base}/build`)).status, 405);
  } finally {
    await close();
  }
});

test("a body over the limit is refused with exit code 2, a runner crash is exit code 3", async () => {
  const { base, close } = await serve(async () => {
    throw new Error("boom");
  });
  try {
    const big = await (await fetch(`${base}/build`, { method: "POST", body: "x".repeat(7 * 1024 * 1024) })).json();
    assert.equal(big.exitCode, 2);
    const crashed = await (await fetch(`${base}/build`, { method: "POST", body: JSON.stringify({ files: {}, command: "build" }) })).json();
    assert.equal(crashed.exitCode, 3);
    assert.equal(crashed.ok, false);
  } finally {
    await close();
  }
});

test("builds run one at a time by default", async () => {
  let active = 0;
  let most = 0;
  const { base, close } = await serve(async (request) => {
    active += 1;
    most = Math.max(most, active);
    await new Promise((r) => setTimeout(r, 50));
    active -= 1;
    return { ok: true, command: request.command, exitCode: 0, durationMs: 50, diagnostics: [], log: "" };
  });
  try {
    const calls = Array.from({ length: 3 }, () => fetch(`${base}/build`, { method: "POST", body: JSON.stringify({ files: {}, command: "typecheck" }) }).then((r) => r.json()));
    const replies = await Promise.all(calls);
    assert.ok(replies.every((r) => r.ok));
    assert.equal(most, 1);
  } finally {
    await close();
  }
});

test("a caller that gives up while queued is dropped and its build never runs", { timeout: 5000 }, async () => {
  let calls = 0;
  let finishFirst;
  const { base, close } = await serve(async (request) => {
    calls += 1;
    if (calls === 1) await new Promise((r) => (finishFirst = r));
    return { ok: true, command: request.command, exitCode: 0, durationMs: 1, diagnostics: [], log: "" };
  });
  try {
    const body = JSON.stringify({ files: {}, command: "build" });
    const first = fetch(`${base}/build`, { method: "POST", body }).then((r) => r.json());
    while (calls === 0) await new Promise((r) => setTimeout(r, 5));
    const gaveUp = new AbortController();
    const second = fetch(`${base}/build`, { method: "POST", body, signal: gaveUp.signal }).catch(() => "aborted");
    while ((await (await fetch(`${base}/health`)).json()).waiting === 0) await new Promise((r) => setTimeout(r, 5));
    gaveUp.abort();
    await second;
    while ((await (await fetch(`${base}/health`)).json()).waiting !== 0) await new Promise((r) => setTimeout(r, 5));
    finishFirst();
    assert.equal((await first).ok, true);
    const third = await (await fetch(`${base}/build`, { method: "POST", body })).json();
    assert.equal(third.ok, true);
    assert.equal(calls, 2);
  } finally {
    await close();
  }
});
