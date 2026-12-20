#!/usr/bin/env node
// Drive an Untl build from another app over AG-UI 1.0.
//
//   UNTL_URL=http://127.0.0.1:3000 UNTL_EMAIL=you@example.test UNTL_PASSWORD=secret \
//     node index.mjs "A poll to pick lunch on Friday"
//
// Or reuse a session cookie with UNTL_COOKIE="untl_session=...". The client
// signs in with the normal Untl session; /api/agui/run takes the same roles as
// the builder routes (owner or builder).
//
// This uses @ag-ui/client's HttpAgent, which reads the SSE stream that a
// self-host server sends. Behind API Gateway (hosted) the POST answers with a
// run id and the same events are read from GET /api/agui/runs/{id}/events
// instead; see docs/ag-ui.md.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { HttpAgent } from "@ag-ui/client";

const base = (process.env.UNTL_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const prompt = process.argv.slice(2).join(" ").trim() || "A poll to pick lunch on Friday";
const autoAnswer = process.env.UNTL_ANSWER || "";

async function signIn() {
  if (process.env.UNTL_COOKIE) return process.env.UNTL_COOKIE;
  const email = process.env.UNTL_EMAIL;
  const password = process.env.UNTL_PASSWORD;
  if (!email || !password) {
    throw new Error("Set UNTL_EMAIL and UNTL_PASSWORD, or UNTL_COOKIE, to sign in.");
  }
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`Sign in failed (${response.status}): ${body.error || "unknown error"}`);
  }
  const cookies = response.headers.getSetCookie?.() ?? [];
  const session = cookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("untl_session="));
  if (!session) throw new Error("Sign in did not return a session cookie.");
  return session;
}

const cookie = await signIn();
const agent = new HttpAgent({
  url: `${base}/api/agui/run`,
  headers: { Cookie: cookie },
});
agent.threadId = process.env.UNTL_PROJECT || "new";
agent.state = {
  selection: process.env.UNTL_SELECTION ? JSON.parse(process.env.UNTL_SELECTION) : [],
};
agent.messages = [{ id: randomUUID(), role: "user", content: prompt }];

const rl = createInterface({ input: process.stdin, output: process.stdout });
let interrupt = null;
let final = null;

const subscriber = {
  onRunStartedEvent: ({ event }) => console.log(`run ${event.runId} started on thread ${event.threadId}`),
  onStateSnapshotEvent: ({ event }) => console.log("state", JSON.stringify(event.snapshot)),
  onReasoningMessageContentEvent: ({ event }) => process.stdout.write(`[thinking] ${event.delta}\n`),
  onToolCallStartEvent: ({ event }) => console.log(`tool ${event.toolCallName} (${event.toolCallId})`),
  onToolCallResultEvent: ({ event }) => console.log(`  -> ${event.content}`),
  onTextMessageContentEvent: ({ event }) => process.stdout.write(event.delta),
  onTextMessageEndEvent: () => process.stdout.write("\n"),
  onRunFinishedEvent: ({ event, outcome, interrupts, result }) => {
    if (outcome === "interrupt") {
      interrupt = interrupts[0];
      console.log(`\ninterrupt ${interrupt.id} (${interrupt.reason}): ${interrupt.message || ""}`);
    } else if (outcome === "cancelled") {
      console.log("run cancelled");
    } else {
      final = result ?? event.result ?? null;
    }
  },
  onRunErrorEvent: ({ event }) => console.error(`run error: ${event.message}`),
};

async function run(parameters = {}) {
  interrupt = null;
  final = null;
  await agent.runAgent(parameters, subscriber);
}

await run();

while (interrupt) {
  const ask = interrupt;
  let payload;
  if (ask.reason === "ask_data") {
    const answer = autoAnswer || (await rl.question("Answer (skip/sample): "));
    payload = answer.trim() === "sample"
      ? { kind: "data", via: "sample", name: "Sample data" }
      : { kind: "data", via: "skip" };
  } else if (ask.reason === "ask_intent") {
    const answer = autoAnswer || (await rl.question(`${ask.message} `));
    payload = answer.trim() && answer.trim() !== "skip"
      ? { kind: "intent", answer }
      : { kind: "intent", skip: true };
    // The server sends the intent it read with the question; carry it back in
    // state on the resumed run, the way AG-UI carries state across runs.
    if (ask.metadata?.intent) agent.state = { ...agent.state, intent: ask.metadata.intent };
  } else if (ask.reason === "ask_key") {
    payload = autoAnswer === "cancel" ? { kind: "key", cancel: true } : { kind: "key", nexus: true };
  } else {
    payload = { answer: autoAnswer || (await rl.question("Answer: ")) };
  }
  agent.messages = [
    ...agent.messages,
    { id: randomUUID(), role: "assistant", content: ask.message || ask.reason },
    { id: randomUUID(), role: "user", content: JSON.stringify(payload) },
  ];
  await run({ resume: [{ interruptId: ask.id, status: "resolved", payload }] });
}

rl.close();
if (final) {
  const project = final.project;
  const version = final.version?.n;
  console.log(`\nfinished: project ${project}${version ? ` version ${version}` : ""}`);
  if (final.summary) console.log(final.summary);
  if (final.answer) console.log(final.answer);
  // The next turn on this app uses the project id as the thread id.
  console.log(`next run: UNTL_PROJECT=${project} node index.mjs "Add a second question"`);
} else {
  process.exitCode = 1;
}
