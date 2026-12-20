// AG-UI 1.0 client adapter for the Studio build chat.
//
// The build runs behind POST /api/agui/run and answers with the AG-UI event
// stream. On a server that can stream (self-host) the response is
// text/event-stream and steps appear live; behind API Gateway (hosted) the
// same events are read from GET /api/agui/runs/{id}/events?after=N.
//
// Studio's thread is version-backed and uses assistant-ui's external store
// runtime (Conversation.tsx). This adapter turns AG-UI events into the same
// AgentStep[] and state that runtime already renders, so the UI does not
// change. @assistant-ui/react-ag-ui is compatible but owns the message list
// and ask cards; Studio keeps its version turns and cards instead.
import { ApiError } from "../api";
import type { AgentStep } from "../agentBuild";

export type BuildCursor = { runId: string; after: number; steps: AgentStep[] };
export type FollowRun = {
  resume?: BuildCursor;
  checkpoint: (cursor: BuildCursor) => void;
};

export type AguiEvent = { type: string; [key: string]: unknown };

export type AguiInterrupt = {
  id: string;
  reason: string;
  message?: string;
  responseSchema?: Record<string, unknown>;
  metadata?: {
    tool?: string;
    args?: unknown;
    intent?: unknown;
    [key: string]: unknown;
  };
};

export type AguiResumeEntry = {
  interruptId: string;
  status: "resolved" | "cancelled";
  payload?: unknown;
  metadata?: Record<string, unknown>;
};

export type AguiState = Record<string, unknown>;

export type AguiMessage = {
  id: string;
  role: "user" | "assistant" | "system" | "developer" | "tool";
  content: string | Array<{ type: string; text?: string }>;
  toolCallId?: string;
};

export type AguiRunInput = {
  threadId: string;
  runId: string;
  protocolVersion: "1.0";
  messages: AguiMessage[];
  state?: AguiState;
  tools?: unknown[];
  context?: unknown[];
  resume?: AguiResumeEntry[];
};

export type AguiRunResult =
  | { kind: "success"; result: Record<string, unknown>; state: AguiState }
  | { kind: "interrupt"; interrupts: AguiInterrupt[]; state: AguiState }
  | { kind: "cancelled"; state: AguiState }
  | { kind: "error"; message: string; code?: string; state: AguiState };

export const newRunId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const abortError = () => new DOMException("Aborted", "AbortError");
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      globalThis.clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", stop, { once: true });
  });

// SSE blocks are separated by a blank line; each data field is one event.
async function readSse(
  response: Response,
  signal: AbortSignal,
  onEvent: (event: AguiEvent) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError("The build stream closed.", 0);
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = () => {
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as AguiEvent);
      } catch {
        // A malformed block is not one of ours; the next block still parses.
      }
    }
  };
  try {
    for (;;) {
      if (signal.aborted) throw abortError();
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(
        /\r\n/g,
        "\n",
      );
      flush();
    }
    buffer += decoder.decode();
    flush();
  } finally {
    reader.releaseLock();
  }
}

async function readError(response: Response): Promise<ApiError> {
  const body = await response.json().catch(() => null);
  return new ApiError(
    body?.error || "The build could not start. Please try again.",
    response.status,
    typeof body?.code === "string" ? body.code : "",
  );
}

// Run one AG-UI exchange. Events go to onEvent in order; runId is reported as
// soon as it is known so Stop can cancel the run on the server.
export async function runAgui(
  input: AguiRunInput,
  signal: AbortSignal,
  onEvent: (event: AguiEvent) => void,
  onRunId?: (runId: string, cursor: number) => void,
  resume?: BuildCursor,
): Promise<void> {
  if (signal.aborted) throw abortError();
  if (resume) return pollRun(resume.runId, resume.after, signal, onEvent);
  let response: Response;
  try {
    response = await fetch("/api/agui/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify(input),
      cache: "no-store",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      signal,
    });
  } catch (e) {
    if (signal.aborted || (e as Error)?.name === "AbortError") throw abortError();
    throw new ApiError("Connection lost. Check your network and try again.", 0);
  }
  if (!response.ok) throw await readError(response);
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    await readSse(response, signal, (event) => {
      if (event.type === "RUN_STARTED" && typeof event.runId === "string")
        onRunId?.(event.runId, 0);
      onEvent(event);
    });
    return;
  }
  // Hosted: the POST answers with the run id and cursor endpoint; the events
  // are read in short polls, each asking only for what came after the last one.
  const started = (await response.json().catch(() => null)) as {
    runId?: string;
    eventsUrl?: string;
    cursor?: number;
  } | null;
  if (!started?.runId) throw new ApiError("The build could not start. Please try again.", 400);
  onRunId?.(started.runId, started.cursor ?? 0);
  return pollRun(started.runId, started.cursor ?? 0, signal, onEvent);
}

async function pollRun(
  runId: string, after: number, signal: AbortSignal, onEvent: (event: AguiEvent) => void,
) {
  let delay = 350;
  for (;;) {
    if (signal.aborted) throw abortError();
    let page: { events: AguiEvent[]; next: number; done: boolean };
    try {
      const poll = await fetch(`/api/agui/runs/${encodeURIComponent(runId)}/events?after=${after}`, {
        cache: "no-store",
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
        signal,
      });
      if (!poll.ok) throw await readError(poll);
      page = await poll.json();
      if (!Array.isArray(page?.events) || page.next < after)
        throw new Error("Incomplete progress response");
    } catch (e) {
      if (signal.aborted) throw abortError();
      if (e instanceof ApiError && e.status > 0 && e.status < 500 &&
          ![408, 429].includes(e.status)) throw e;
      // A failed read says nothing about the job. Only retry the GET, never
      // the POST, and keep the cursor until a complete page arrives.
      await sleep(delay, signal);
      delay = Math.min(delay * 2, 5000);
      continue;
    }
    delay = 350;
    for (const event of page.events ?? []) onEvent(event);
    after = page.next ?? after + (page.events?.length ?? 0);
    if (page.done) return;
    await sleep(350, signal);
  }
}

export async function cancelAguiRun(runId: string) {
  await fetch(`/api/agui/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    cache: "no-store",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
  }).catch(() => {});
}

const TOOL_KIND: Record<string, string> = {
  read_file: "read",
  write_file: "write",
  build: "build",
  finish: "finish",
  review: "review",
  load_skills: "skills",
  starter: "starter",
  cite: "cite",
  fallback: "fallback",
};

// Turns the event stream into Studio's step log, state and final result.
export class AguiTracker {
  state: AguiState = {};
  private steps: AgentStep[] = [];
  private calls = new Map<string, { step: AgentStep; args: string }>();
  private reasoning = new Map<string, AgentStep>();
  private seq = 0;

  constructor(previous: AgentStep[] = []) {
    this.steps = previous;
    this.seq = previous.at(-1)?.id ?? 0;
  }

  // Re-read any unfinished tool or reasoning span from its start. This keeps
  // private tool arguments and state snapshots out of browser storage.
  checkpoint() {
    return this.steps.some(step => step.state === "run") ? undefined : this.snapshot();
  }

  onEvent(event: AguiEvent): boolean {
    switch (event.type) {
      case "STATE_SNAPSHOT": {
        const snapshot = event.snapshot;
        if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot))
          this.state = { ...(snapshot as AguiState) };
        return false;
      }
      case "STATE_DELTA": {
        let changed = false;
        const ops = Array.isArray(event.delta) ? event.delta : [];
        for (const op of ops as Array<{ op?: string; path?: string; value?: unknown }>) {
          if (!op?.path || !op.path.startsWith("/")) continue;
          const key = op.path.slice(1);
          if (key === "previewUrl" && op.op === "add" && typeof op.value === "string"
            && /^events\?preview=\d+$/.test(op.value)) {
            const build = this.steps.findLast(s => s.kind === "build" && s.state === "ok");
            if (build) {
              build.previewUrl = op.value;
              changed = true;
            }
          }
          if (op.op === "remove") delete this.state[key];
          else if (op.op === "add" || op.op === "replace") this.state[key] = op.value;
        }
        return changed;
      }
      case "REASONING_START": {
        const id = String(event.messageId ?? "");
        if (this.reasoning.has(id)) return false;
        const message = id;
        const step: AgentStep = {
          id: ++this.seq,
          kind: message.startsWith("reason") ? "reason" : "think",
          state: "run",
          text: "",
          ms: 0,
        };
        this.reasoning.set(id, step);
        this.steps.push(step);
        return true;
      }
      case "REASONING_MESSAGE_CONTENT": {
        const span = String(event.messageId ?? "").replace(/^reason-msg-/, "reason-").replace(/^think-msg-/, "think-");
        const step = this.reasoning.get(span) ?? this.reasoning.get(String(event.messageId ?? ""));
        if (!step || step.state !== "run") return false;
        step.text += String(event.delta ?? "");
        return true;
      }
      case "REASONING_END": {
        const step = this.reasoning.get(String(event.messageId ?? ""));
        if (step) step.state = "ok";
        return !!step;
      }
      case "TOOL_CALL_START": {
        const callId = String(event.toolCallId ?? "");
        const name = String(event.toolCallName ?? "");
        const step: AgentStep = {
          id: ++this.seq,
          kind: TOOL_KIND[name] ?? name,
          state: "run",
          text: "",
          ms: 0,
        };
        this.calls.set(callId, { step, args: "" });
        this.steps.push(step);
        return true;
      }
      case "TOOL_CALL_ARGS": {
        const call = this.calls.get(String(event.toolCallId ?? ""));
        if (!call) return false;
        call.args += String(event.delta ?? "");
        return true;
      }
      case "TOOL_CALL_END": {
        const call = this.calls.get(String(event.toolCallId ?? ""));
        if (!call) return false;
        try {
          const args = JSON.parse(call.args) as {
            kind?: string;
            text?: string;
            detail?: string;
          };
          if (args.kind) call.step.kind = args.kind;
          if (typeof args.text === "string") call.step.text = args.text;
          if (typeof args.detail === "string" && args.detail)
            call.step.detail = args.detail;
        } catch {
          // Arguments stay empty; the result still closes the step.
        }
        return true;
      }
      case "TOOL_CALL_RESULT": {
        const call = this.calls.get(String(event.toolCallId ?? ""));
        if (!call) return false;
        try {
          const content = JSON.parse(String(event.content ?? "{}")) as {
            state?: string;
            text?: string;
            ms?: number;
            detail?: string;
          };
          call.step.state = content.state === "ok" ? "ok" : "fail";
          if (typeof content.text === "string") call.step.text = content.text;
          call.step.ms = typeof content.ms === "number" ? content.ms : 0;
          if (typeof content.detail === "string" && content.detail && !call.step.detail)
            call.step.detail = content.detail;
        } catch {
          call.step.state = "ok";
        }
        return true;
      }
      default:
        return false;
    }
  }

  snapshot(runId?: string): AgentStep[] {
    return this.steps.map(step => {
      if (!runId) return { ...step };
      const url = step.previewUrl;
      return { ...step, previewUrl: url && /^events\?preview=\d+$/.test(url)
        ? `/api/agui/runs/${encodeURIComponent(runId)}/${url}` : undefined };
    });
  }
}

// One AG-UI run from a RunAgentInput to its terminal event, with the steps
// reported live and the run id reported for cancellation.
export async function runAguiToEnd(
  input: AguiRunInput,
  signal: AbortSignal,
  onSteps: (steps: AgentStep[]) => void,
  follow?: FollowRun,
): Promise<{ result: AguiRunResult; steps: AgentStep[] }> {
  const tracker = new AguiTracker(follow?.resume?.steps);
  let runId = follow?.resume?.runId ?? "";
  let after = follow?.resume?.after ?? 0;
  const stop = () => {
    if (runId && signal.reason !== "detach") void cancelAguiRun(runId);
  };
  signal.addEventListener("abort", stop, { once: true });
  let outcome: AguiRunResult | null = null;
  try {
    if (follow?.resume) onSteps(tracker.snapshot(runId));
    await runAgui(
      input,
      signal,
      (event) => {
        after++;
        if (event.type === "RUN_FINISHED") {
          const outcomeValue = (event.outcome ?? { type: "success" }) as {
            type?: string;
            interrupts?: AguiInterrupt[];
          };
          if (outcomeValue.type === "interrupt") {
            outcome = {
              kind: "interrupt",
              interrupts: outcomeValue.interrupts ?? [],
              state: { ...tracker.state },
            };
          } else if (outcomeValue.type === "cancelled") {
            outcome = { kind: "cancelled", state: { ...tracker.state } };
          } else {
            outcome = {
              kind: "success",
              result:
                event.result && typeof event.result === "object"
                  ? (event.result as Record<string, unknown>)
                  : {},
              state: { ...tracker.state },
            };
          }
          return;
        }
        if (event.type === "RUN_ERROR") {
          outcome = {
            kind: "error",
            message: String(event.message ?? "The app could not be built. Please try again."),
            ...(typeof event.code === "string" ? { code: event.code } : {}),
            state: { ...tracker.state },
          };
          return;
        }
        if (tracker.onEvent(event)) onSteps(tracker.snapshot(runId));
        if (follow && runId) {
          const steps = tracker.checkpoint();
          if (steps) follow.checkpoint({ runId, after, steps });
        }
      },
      (id, cursor) => {
        runId = id;
        after = cursor;
        follow?.checkpoint({ runId, after, steps: [] });
      },
      follow?.resume,
    );
  } finally {
    signal.removeEventListener("abort", stop);
  }
  if (!outcome)
    throw new ApiError("The build stream ended before it finished. Please try again.", 0);
  return { result: outcome, steps: tracker.snapshot() };
}
