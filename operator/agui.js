"use strict";
// Hosted AG-UI runs. API Gateway HTTP APIs do not stream, so POST /api/agui/run
// answers with a run id and GET /api/agui/runs/{id}/events?after=N returns the
// same AG-UI events from a cursor. An interrupted run is a short row with its
// few events; a build run reuses the hosted build job and maps the steps the
// builder writes to the progress row into AG-UI events, appended once so the
// cursor never moves backwards.
const {
  PutItemCommand,
  UpdateItemCommand,
} = require("@aws-sdk/client-dynamodb");

const RUN_ROUTE = /^\/api\/agui\/runs\/([0-9a-f]{64})(\/cancel|\/events)?$/;
const KEEP_SECONDS = 3600;
const PROTOCOL = "1.0";

const TOOL_KIND = {
  read: "read_file",
  write: "write_file",
  build: "build",
  finish: "finish",
  review: "review",
  skills: "load_skills",
  starter: "starter",
  cite: "cite",
  fallback: "fallback",
};

module.exports = ({ db, TableName, key, get, builds, nonce, hash, releaseBuildSlot }) => {
  const now = () => Date.now();
  const runKey = (id) => "agui:" + id;

  async function saveRun(id, scope, session, state, events, done, expires) {
    const purgeAt = { N: String(expires || Math.floor(now() / 1000) + KEEP_SECONDS) };
    await db.send(
      new PutItemCommand({
        TableName,
        Item: {
          ...key(runKey(id)),
          scope: { S: scope },
          session: { S: hash(session) },
          state: { S: state },
          done: { BOOL: !!done },
          next: { N: String(events.length) },
          events: { S: JSON.stringify(events) },
          purgeAt,
        },
      }),
    );
  }

  function descriptor(id, threadId, state) {
    return {
      runId: id,
      threadId,
      state,
      cursor: 0,
      eventsUrl: `/api/agui/runs/${id}/events`,
    };
  }

  function startedEvent(runId, threadId) {
    return { type: "RUN_STARTED", threadId, runId, protocolVersion: PROTOCOL, timestamp: now() };
  }

  function stateDelta(delta) {
    return { type: "STATE_DELTA", timestamp: now(), delta };
  }

  // Start a run from the prepared request the Rust side checked. Either it
  // pauses on an interrupt (or a cancelled key answer), or it starts the
  // hosted build job and returns its id as the run id.
  async function start({ scope, session, prepared, interrupt, keyCancelled, threadId, snapshot, slot, expires }) {
    if (interrupt || keyCancelled) {
      const id = nonce();
      const events = [startedEvent(id, threadId)];
      if (snapshot) events.push(snapshot);
      if (interrupt) {
        const intent = interrupt?.metadata?.intent;
        if (intent) events.push(stateDelta([{ op: "add", path: "/intent", value: intent }]));
        events.push({
          type: "RUN_FINISHED",
          threadId,
          runId: id,
          timestamp: now(),
          outcome: { type: "interrupt", interrupts: [interrupt] },
        });
        await saveRun(id, scope, session, "interrupted", events, true, expires);
        await releaseBuildSlot(slot);
        return descriptor(id, threadId, "interrupted");
      }
      events.push(stateDelta([{ op: "replace", path: "/phase", value: "cancelled" }]));
      events.push({
        type: "RUN_FINISHED",
        threadId,
        runId: id,
        timestamp: now(),
        outcome: { type: "cancelled" },
      });
      await saveRun(id, scope, session, "cancelled", events, true, expires);
      await releaseBuildSlot(slot);
      return descriptor(id, threadId, "cancelled");
    }
    const started = await builds.start({ scope, session, prepared, slot, expires });
    // Remember the thread id and snapshot for the first events of the build run.
    await db.send(
      new UpdateItemCommand({
        TableName,
        Key: key("build:" + started.id),
        UpdateExpression: "SET #t = :t, #s = :s",
        ExpressionAttributeNames: { "#t": "aguiThreadId", "#s": "aguiSnapshot" },
        ExpressionAttributeValues: {
          ":t": { S: String(threadId || "new") },
          ":s": { S: JSON.stringify(snapshot || null) },
        },
      }),
    );
    return descriptor(started.id, threadId, "running");
  }

  // Build the next AG-UI events from the build progress row and append them to
  // the row's stored event list. Returns the whole stored list.
  async function syncBuildEvents(id, row) {
    let events = [];
    let track = { calls: {}, thinks: {}, reasoned: {}, intent: false, seq: 0, closed: false };
    try {
      events = JSON.parse(row.aguiEvents?.S || "[]");
    } catch {
      events = [];
    }
    try {
      const saved = JSON.parse(row.aguiTrack?.S || "null");
      if (saved && typeof saved === "object") track = { ...track, ...saved };
    } catch {
      // Start fresh if a track row was corrupt.
    }
    let steps = [];
    try {
      steps = JSON.parse(row.steps?.S || "[]");
    } catch {
      steps = [];
    }
    const threadId = row.aguiThreadId?.S || "new";
    const before = events.length;
    const push = (event) => events.push(event);
    if (!events.length) {
      push(startedEvent(id, threadId));
      if (row.aguiSnapshot?.S) {
        try {
          push(JSON.parse(row.aguiSnapshot.S));
        } catch {
          // No snapshot is allowed; RUN_STARTED still opens the run.
        }
      }
    }
    const reasoning = (span, message, text) => {
      push({ type: "REASONING_START", timestamp: now(), messageId: span });
      push({ type: "REASONING_MESSAGE_START", timestamp: now(), messageId: message, role: "reasoning" });
      if (text) push({ type: "REASONING_MESSAGE_CONTENT", timestamp: now(), messageId: message, delta: text });
      push({ type: "REASONING_MESSAGE_END", timestamp: now(), messageId: message });
      push({ type: "REASONING_END", timestamp: now(), messageId: span });
    };
    const deltaText = (prev, next) => {
      if (!next || next === prev) return "";
      if (next.startsWith(prev)) return next.slice(prev.length);
      return prev ? " " + next : next;
    };
    const resultEvent = (callId, state, ms, detail) => {
      const content = { state, ms: Number(ms) || 0 };
      if (detail) content.detail = detail;
      return {
        type: "TOOL_CALL_RESULT",
        timestamp: now(),
        messageId: "result-" + callId,
        toolCallId: callId,
        content: JSON.stringify(content),
      };
    };
    for (const step of (track.closed ? [] : steps)) {
      if (!step || step.state === "gone" && step.kind !== "think") continue;
      const idKey = String(step.id);
      const kind = step.kind || "";
      const state = step.state || "ok";
      const text = step.text || "";
      const detail = step.detail || "";
      const ms = Number(step.ms) || 0;
      if (kind === "think") {
        const span = "think-" + idKey;
        const message = "think-msg-" + idKey;
        const open = track.thinks[idKey];
        if (state === "run") {
          if (!open) {
            push({ type: "REASONING_START", timestamp: now(), messageId: span });
            push({ type: "REASONING_MESSAGE_START", timestamp: now(), messageId: message, role: "reasoning" });
            if (text) push({ type: "REASONING_MESSAGE_CONTENT", timestamp: now(), messageId: message, delta: text });
            track.thinks[idKey] = { span, message, text };
          } else {
            const delta = deltaText(open.text, text);
            if (delta) push({ type: "REASONING_MESSAGE_CONTENT", timestamp: now(), messageId: open.message, delta });
            open.text = text;
          }
        } else if (state === "gone") {
          if (open) {
            push({ type: "REASONING_MESSAGE_END", timestamp: now(), messageId: open.message });
            push({ type: "REASONING_END", timestamp: now(), messageId: open.span });
            delete track.thinks[idKey];
          }
        } else if (open) {
          const delta = deltaText(open.text, text);
          if (delta) push({ type: "REASONING_MESSAGE_CONTENT", timestamp: now(), messageId: open.message, delta });
          push({ type: "REASONING_MESSAGE_END", timestamp: now(), messageId: open.message });
          push({ type: "REASONING_END", timestamp: now(), messageId: open.span });
          delete track.thinks[idKey];
        } else if (text) {
          reasoning(span, message, text);
        }
        continue;
      }
      if (kind === "reason") {
        if (!track.reasoned[idKey] && text) {
          reasoning("reason-" + idKey, "reason-msg-" + idKey, text);
          track.reasoned[idKey] = true;
        }
        continue;
      }
      if (kind === "intent") {
        if (!track.intent) {
          push(stateDelta([{ op: "add", path: "/intent", value: { summary: text, detail } }]));
          track.intent = true;
        }
        continue;
      }
      const tool = TOOL_KIND[kind] || kind;
      let call = track.calls[idKey];
      if (!call) {
        track.seq += 1;
        const callId = "call-" + idKey;
        push({ type: "TOOL_CALL_START", timestamp: now(), toolCallId: callId, toolCallName: tool });
        const args = { kind, text };
        if (detail) args.detail = detail;
        push({ type: "TOOL_CALL_ARGS", timestamp: now(), toolCallId: callId, delta: JSON.stringify(args) });
        push({ type: "TOOL_CALL_END", timestamp: now(), toolCallId: callId });
        call = { callId, done: false };
        if (state !== "run") {
          push(resultEvent(callId, state, ms, detail));
          call.done = true;
        }
        track.calls[idKey] = call;
      } else if (!call.done && state !== "run") {
        push(resultEvent(call.callId, state, ms, detail));
        call.done = true;
      }
    }
    const state = row.state?.S === "queued" ? "running" : row.state?.S || "running";
    const terminal = state === "done" || state === "failed" || state === "cancelled";
    if (terminal && !track.closed) {
      for (const open of Object.values(track.thinks)) {
        push({ type: "REASONING_MESSAGE_END", timestamp: now(), messageId: open.message });
        push({ type: "REASONING_END", timestamp: now(), messageId: open.span });
      }
      track.thinks = {};
      const finalState = state === "done" ? "ok" : "fail";
      for (const call of Object.values(track.calls)) {
        if (!call.done) {
          push(resultEvent(call.callId, finalState, 0, ""));
          call.done = true;
        }
      }
      let result = null;
      try {
        result = row.result?.S ? JSON.parse(row.result.S) : null;
      } catch {
        result = null;
      }
      if (state === "done" && result) {
        const delta = [
          { op: "replace", path: "/phase", value: "done" },
          { op: "replace", path: "/project", value: result.project || "" },
        ];
        if (result.version && Number.isInteger(result.version.n)) {
          delta.push({ op: "add", path: "/version", value: result.version.n });
        }
        push(stateDelta(delta));
        const body = (result.answer && result.answer.trim()) || result.summary || "";
        if (body.trim()) {
          const messageId = "msg-" + (result.project || id) + "-final";
          push({ type: "TEXT_MESSAGE_START", timestamp: now(), messageId, role: "assistant" });
          push({ type: "TEXT_MESSAGE_CONTENT", timestamp: now(), messageId, delta: body });
          push({ type: "TEXT_MESSAGE_END", timestamp: now(), messageId });
        }
        const out = { ...result, steps };
        const receipt = out.receipt && typeof out.receipt === "object" ? out.receipt : null;
        const finished = {
          type: "RUN_FINISHED",
          threadId,
          runId: id,
          timestamp: now(),
          outcome: { type: "success" },
          result: out,
        };
        if (receipt) {
          const usage = {};
          if (receipt.provider) usage.provider = receipt.provider;
          if (receipt.model) usage.model = receipt.model;
          for (const [from, to] of [
            ["promptTokens", "inputTokens"],
            ["completionTokens", "outputTokens"],
            ["tokens", "totalTokens"],
          ]) {
            if (Number.isFinite(receipt[from])) usage[to] = receipt[from];
          }
          if (Object.keys(usage).length) finished.usage = [usage];
        }
        push(finished);
      } else if (state === "cancelled") {
        push(stateDelta([{ op: "replace", path: "/phase", value: "cancelled" }]));
        push({
          type: "RUN_FINISHED",
          threadId,
          runId: id,
          timestamp: now(),
          outcome: { type: "cancelled" },
        });
      } else {
        push(stateDelta([{ op: "replace", path: "/phase", value: "failed" }]));
        push({
          type: "RUN_ERROR",
          threadId,
          runId: id,
          timestamp: now(),
          message: row.message?.S || "The app could not be built. Please try again.",
        });
      }
      track.closed = true;
    }
    if (events.length !== before || terminal) {
      await db
        .send(
          new UpdateItemCommand({
            TableName,
            Key: key("build:" + id),
            UpdateExpression: "SET #e = :e, #t = :t",
            ExpressionAttributeNames: { "#e": "aguiEvents", "#t": "aguiTrack" },
            ExpressionAttributeValues: {
              ":e": { S: JSON.stringify(events) },
              ":t": { S: JSON.stringify(track) },
            },
          }),
        )
        .catch(() => {});
    }
    return { events, state, terminal, threadId };
  }

  async function show(id, scope, session, stop, rawQuery) {
    const short = await get(runKey(id));
    if (short) {
      if (short.scope?.S !== scope || short.session?.S !== hash(session)) return null;
      if (stop) return { id, cancelled: true };
      const events = JSON.parse(short.events?.S || "[]");
      const after = Math.max(0, Math.min(events.length, Number(new URLSearchParams(rawQuery || "").get("after") || 0) || 0));
      return {
        runId: id,
        threadId: events[0]?.threadId || "new",
        state: short.state?.S || "done",
        done: true,
        next: events.length,
        events: events.slice(after),
      };
    }
    const row = await get("build:" + id);
    if (!row || row.scope?.S !== scope || row.session?.S !== hash(session)) return null;
    if (stop) {
      const reply = await builds.show(id, scope, session, true);
      return reply || { id, cancelled: true };
    }
    const { events, state, terminal, threadId } = await syncBuildEvents(id, row);
    const after = Math.max(0, Math.min(events.length, Number(new URLSearchParams(rawQuery || "").get("after") || 0) || 0));
    return {
      runId: id,
      threadId,
      state,
      done: terminal,
      next: events.length,
      events: events.slice(after),
    };
  }

  return { RUN_ROUTE, start, show };
};
