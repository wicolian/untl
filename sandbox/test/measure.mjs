// Times the deployed sandbox: node sandbox/test/measure.mjs [function-name]
// Prints wall time at the caller, Lambda billed duration and init (cold start) from the log tail.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";

const name = process.argv[2] || "untl-sandbox-v1";
const client = new LambdaClient({ region: "us-east-1" });
const root = fileURLToPath(new URL("./fixtures/six-file", import.meta.url));
const six = {};
const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); statSync(p).isDirectory() ? walk(p) : (six[relative(root, p)] = readFileSync(p, "utf8")); } };
walk(join(root, "src"));

async function once(label, request) {
  const t = performance.now();
  const out = await client.send(new InvokeCommand({ FunctionName: name, Payload: Buffer.from(JSON.stringify(request)), LogType: "Tail" }));
  const wall = Math.round(performance.now() - t);
  const r = JSON.parse(Buffer.from(out.Payload).toString());
  const tailLog = Buffer.from(out.LogResult || "", "base64").toString();
  const init = /Init Duration: ([\d.]+) ms/.exec(tailLog)?.[1];
  const billed = /\tDuration: ([\d.]+) ms/.exec(tailLog)?.[1];
  const row = { label, ok: r.ok, exitCode: r.exitCode, wallMs: wall, sandboxMs: r.durationMs, lambdaMs: billed ? Math.round(+billed) : null, initMs: init ? Math.round(+init) : null, bytes: r.bytes ?? null };
  console.log(JSON.stringify(row));
  return row;
}

const template = { files: {}, command: "build" };
const app = { files: six, command: "build" };
const runs = Number(process.env.RUNS || 5);
// The first call after a deploy or a long idle starts a new microVM (cold).
await once("template build (first call)", template);
for (let i = 0; i < runs; i++) await once("template build (warm)", template);
for (let i = 0; i < runs; i++) await once("six-file build (warm)", app);
for (let i = 0; i < runs; i++) await once("six-file typecheck (warm)", { files: six, command: "typecheck" });
// Calls made at the same moment land on fresh microVMs: cold six-file builds.
await Promise.all(Array.from({ length: Number(process.env.COLD || 3) }, () => once("six-file build (parallel, may be cold)", app)));
