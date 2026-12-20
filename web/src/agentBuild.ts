import { api, ApiError } from "./api";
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
};

type BuildReply = {
  id: string;
  state: "running" | "done" | "failed" | "cancelled";
  steps?: AgentStep[];
  error?: string;
  result?: {
    project: string;
    // Missing on a pure question turn: it made no version.
    version?: { n: number } | null;
    summary?: string;
    answer?: string;
    plan?: string[];
    needs: { name: string; why: string }[];
    cannot: string[];
    receipt: Receipt | null;
    message?: ProjectMessage;
  };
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

const MISSES = 6;

// Start a build, then ask for its steps until it ends. Aborting stops the build.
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
  },
  signal: AbortSignal,
  onSteps: (steps: AgentStep[]) => void,
): Promise<{ sketch?: Sketch; project: string; answer?: string }> {
  const stopped = () => new DOMException("Aborted", "AbortError");
  if (signal.aborted) throw stopped();
  const { id } = await api<BuildReply>("/api/builds", {
    prompt: input.prompt,
    selection: input.selection,
    ...(input.project ? { project: input.project } : {}),
    ...(input.fault ? { fault: input.fault } : {}),
    ...(input.asked?.length ? { asked: input.asked } : {}),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.plan ? { plan: input.plan } : {}),
  });
  const stop = () => void api(`/api/builds/${id}/cancel`, {}).catch(() => {});
  if (signal.aborted) {
    stop();
    throw stopped();
  }
  const ended = new Promise<never>((_, reject) =>
    signal.addEventListener(
      "abort",
      () => {
        stop();
        reject(stopped());
      },
      { once: true },
    ),
  );
  ended.catch(() => {});
  const watch = async () => {
    for (let misses = 0; ; ) {
      await new Promise((r) => window.setTimeout(r, 600));
      if (signal.aborted) throw stopped();
      let reply: BuildReply;
      try {
        reply = await api<BuildReply>(`/api/builds/${id}`);
        misses = 0;
      } catch (e) {
        const gone =
          e instanceof ApiError && [400, 401, 403, 404].includes(e.status);
        if (gone || ++misses >= MISSES) throw e;
        continue;
      }
      if (signal.aborted) throw stopped();
      if (reply.steps) onSteps(reply.steps);
      if (reply.state === "running") continue;
      if (reply.state === "cancelled") throw stopped();
      if (reply.state === "failed" || !reply.result)
        throw new ApiError(
          reply.error || "The app could not be built. Please try again.",
          400,
        );
      const r = reply.result;
      // A pure question made no version: the answer is saved on the project.
      if (!r.version) {
        return {
          project: r.project,
          answer: r.answer ?? r.message?.answer ?? "",
        };
      }
      const saved = await api<{ file: string }>(
        `/api/projects/${r.project}/versions/${r.version.n}`,
      );
      const parts = parseAppFile(saved.file);
      return {
        project: r.project,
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
          work: (reply.steps ?? []).map(({ detail, ...step }) =>
            step.kind === "cite" ? { ...step, detail } : step,
          ),
        },
      };
    }
  };
  return Promise.race([watch(), ended]);
}
