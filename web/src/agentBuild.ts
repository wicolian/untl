import { api, ApiError } from "./api";
import { newRunId, runAguiToEnd, type FollowRun } from "./editor/agui";
import { parseAppFile } from "./appFile";
import type { StepDef } from "./liveTypes";
import type { Plan } from "./editor/plan";
import type { Receipt, Selection, Sketch } from "./v2types";

// One line of what the builder did. `gone` lines never reach the page.
export type AgentStep = {
  id: number;
  kind: string;
  state: "run" | "ok" | "fail";
  text: string;
  ms: number;
  detail?: string;
  // Small screenshots of the built preview, for the visual review step.
  images?: string[];
  // Run-relative while checkpointed, resolved only for the active editor.
  previewUrl?: string;
};

// A question and its answer saved in the project's chat with no version.
export type ProjectMessage = {
  id: number;
  at: number;
  question: string;
  answer: string;
  author?: string;
};

export type VersionSource = {
  summary?: string;
  answer?: string;
  plan?: string[];
  needs?: { name: string; why: string }[];
  cannot?: string[];
};

// The builder marks the pages it makes, so a later change goes back to it.
export const isProject = (html = "") =>
  html.includes('<meta name="untl-project" content="react">');

// Start a build over the AG-UI endpoint and follow its event stream. On a
// self-host server the stream is SSE and steps arrive live; behind API Gateway
// the adapter reads the same events from the cursor endpoint.
export async function runAgentBuild(
  input: {
    prompt: string;
    selection: Selection[];
    project: string | null;
    fault?: string;
    // Answers from inline asks, passed to the builder as notes.
    asked?: unknown[];
    // The structured intent from the intent step, when it ran.
    intent?: unknown;
    // The plan the person approved in Plan mode; the builder follows it.
    plan?: Plan;
    mobbinTicket?: string;
    // "Change this app anyway": skip only the different-app part of the check.
    skipDifferentApp?: boolean;
  },
  signal: AbortSignal,
  onSteps: (steps: AgentStep[]) => void,
  follow?: FollowRun,
): Promise<{
  sketch?: Sketch;
  project: string;
  answer?: string;
  message?: ProjectMessage;
  version?: number;
  // A change request the server thinks is a new app. No build ran.
  check?: { kind: "new_app"; suggestedPrompt: string; title: string };
}> {
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  const state: Record<string, unknown> = {
    selection: input.selection,
    // Studio ran its data, intent and key cards before this point.
    checked: true,
  };
  if (input.project) state.project = input.project;
  if (input.fault) state.fault = input.fault;
  if (input.asked?.length) state.asked = input.asked;
  if (input.intent) state.intent = input.intent;
  if (input.plan) state.plan = input.plan;
  if (input.mobbinTicket) state.mobbinTicket = input.mobbinTicket;
  if (input.skipDifferentApp) state.skipDifferentApp = true;
  const { result, steps } = await runAguiToEnd(
    {
      threadId: input.project ?? "new",
      runId: newRunId(),
      protocolVersion: "1.0",
      messages: [{ id: `msg-${Date.now().toString(36)}`, role: "user", content: input.prompt }],
      state,
    },
    signal,
    onSteps,
    follow,
  );
  if (result.kind === "cancelled")
    throw new DOMException("Aborted", "AbortError");
  if (result.kind === "error")
    throw new ApiError(result.message, 400, result.code ?? "");
  if (result.kind === "interrupt") {
    const ask = result.interrupts[0];
    throw new ApiError(ask?.message || "More information is needed before this can be built.", 400);
  }
  const r = result.result as {
    project: string;
    version?: { n: number } | null;
    summary?: string;
    answer?: string;
    plan?: string[];
    needs: { name: string; why: string }[];
    cannot: string[];
    receipt: Receipt | null;
    message?: ProjectMessage;
    steps?: AgentStep[];
    check?: string;
    suggestedPrompt?: string;
    title?: string;
  };
  // The server thinks this change is a new app: no build ran.
  if (r.check === "new_app") {
    return {
      project: input.project ?? "",
      check: {
        kind: "new_app",
        suggestedPrompt: r.suggestedPrompt ?? input.prompt,
        title: r.title ?? "",
      },
    };
  }
  // A pure question made no version: the answer is saved on the project.
  if (!r.version) {
    return {
      project: r.project,
      message: r.message,
      answer: r.answer ?? r.message?.answer ?? "",
    };
  }
  const saved = await api<{ file: string }>(
    `/api/projects/${r.project}/versions/${r.version.n}`,
  );
  const parts = parseAppFile(saved.file);
  const finalSteps = Array.isArray(r.steps) ? r.steps : steps;
  return {
    project: r.project,
    version: r.version.n,
    answer: r.answer || undefined,
    sketch: {
      title: parts.title,
      html: parts.html,
      server: parts.server,
      steps: parts.steps as StepDef[],
      aiLimit: parts.aiLimit,
      assistant: parts.assistant ?? undefined,
      embed: parts.embed ?? undefined,
      file: saved.file,
      model: r.receipt?.model ?? "Nexus Auto",
      tokens: r.receipt?.tokens ?? 0,
      receipt: r.receipt ?? undefined,
      summary: r.summary,
      answer: r.answer || undefined,
      plan: r.plan,
      needs: r.needs,
      cannot: r.cannot,
      work: finalSteps.map(({ detail, ...step }) =>
        step.kind === "cite" ? { ...step, detail } : step,
      ),
    },
  };
}
