#!/usr/bin/env node
// Local runner: reads one request as JSON on stdin and prints the response as JSON.
//   node sandbox/cli.mjs < request.json
// Exit status is always 0 when a response was printed; read ok and exitCode in it.
import { runSandbox } from "./run.mjs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
let request;
try {
  request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
} catch {
  request = null;
}
const response = await runSandbox(request);
process.stdout.write(JSON.stringify(response) + "\n");
