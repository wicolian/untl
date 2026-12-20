#!/usr/bin/env node
// The build sandbox as a small HTTP service, for self-hosting without Lambda (docs/self-host.md).
// It runs the same runSandbox the Lambda runs and answers with the same contract (docs/sandbox.md).
//
//   node sandbox/server.mjs            listens on 0.0.0.0:8080
//   POST /build   body: { files, command }   reply: the contract response, always HTTP 200
//   GET  /health  {"ok":true}
//
// Run it in its own container with no network egress, no secrets in its environment, a read-only
// root filesystem and a tmpfs for /tmp: each build gets a fresh folder there and it is removed after.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { runSandbox } from "./run.mjs";

const listen = process.env.UNTL_SANDBOX_LISTEN || "0.0.0.0:8080";
const concurrency = Math.max(1, Number(process.env.UNTL_SANDBOX_CONCURRENCY) || 1);
const queueMax = Math.max(0, Number(process.env.UNTL_SANDBOX_QUEUE) || 8);
const timeoutMs = Math.max(5_000, Number(process.env.UNTL_SANDBOX_TIMEOUT_MS) || 55_000);
// 2 MB of source is the request limit; JSON escaping can grow it, so allow some room.
const BODY_MAX = 6 * 1024 * 1024;

let running = 0;
const waiting = [];

// A caller that gives up (the server waits about 60 s) closes its connection. Its place in the
// queue is dropped then, so builds nobody will read do not hold the sandbox for later callers.
function slot(res) {
  if (running < concurrency) {
    running += 1;
    return Promise.resolve(true);
  }
  if (waiting.length >= queueMax) return null;
  return new Promise((resolve) => {
    const waiter = { resolve };
    waiting.push(waiter);
    res.on("close", () => {
      const at = waiting.indexOf(waiter);
      if (at !== -1) {
        waiting.splice(at, 1);
        resolve(false);
      }
    });
  });
}

function release() {
  const next = waiting.shift();
  if (next) next.resolve(true);
  else running -= 1;
}

function failure(command, error) {
  return { ok: false, command, exitCode: 3, durationMs: 0, diagnostics: [], log: "", error };
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  // Read to the end even past the limit, so the caller gets the refusal instead of a reset.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= BODY_MAX) chunks.push(chunk);
  }
  return size > BODY_MAX ? null : Buffer.concat(chunks).toString("utf8");
}

export function createSandboxServer(options = {}) {
  const run = options.run || runSandbox;
  return createServer(async (req, res) => {
    const path = (req.url || "/").split("?")[0];
    if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, running, waiting: waiting.length });
    if (path !== "/build") return send(res, 404, { ok: false, error: "Not found." });
    if (req.method !== "POST") return send(res, 405, { ok: false, error: "Use POST." });

    const text = await readBody(req).catch(() => null);
    if (text === null) return send(res, 200, { ...failure("", "The request is larger than the sandbox accepts."), exitCode: 2 });
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      request = null;
    }
    const command = typeof request?.command === "string" ? request.command : "";
    const turn = slot(res);
    if (!turn) return send(res, 200, failure(command, "The build sandbox is busy. Try again in a moment."));
    if (!(await turn)) return; // the caller left while queued; it never held a slot
    if (res.destroyed) {
      release();
      return;
    }
    const started = Date.now();
    let reply;
    try {
      // The calling server serves /vendor/ files only when it says so here.
      reply = await run(request, { timeoutMs, vendor: process.env.UNTL_SANDBOX_VENDOR === "1" });
    } catch {
      reply = failure(command, "The sandbox failed before it could finish. Try again.");
    } finally {
      release();
    }
    // Same log line as the Lambda handler: command, outcome, time and size, never content or paths.
    console.log(JSON.stringify({ command, ok: reply.ok, exitCode: reply.exitCode, ms: Date.now() - started, bytes: reply.bytes ?? 0 }));
    send(res, 200, reply);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = listen.lastIndexOf(":");
  const host = listen.slice(0, at) || "0.0.0.0";
  const port = Number(listen.slice(at + 1));
  const server = createSandboxServer();
  server.requestTimeout = timeoutMs + 30_000;
  server.listen(port, host, () => console.log(`untl build sandbox listening on ${host}:${port}`));
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
