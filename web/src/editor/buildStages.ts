import type { AgentStep } from "../agentBuild";

type Phase = "Planning" | "Writing code" | "Building" | "Checking" | "Fixing";
type Stage = {
  phase: Phase;
  steps: AgentStep[];
  ms: number;
  failure?: string;
  fixed?: boolean;
  errors?: number;
};

// Paths are the only part of model-generated tool arguments shown in the log.
// Match the entire builder label, so a partial tool call cannot become copy.
function filename(step: AgentStep) {
  return /^(?:Editing|Writing|Rewriting|Reading|Deleting) (?:[\w.-]+\/)*([\w.-]+\.\w+)$/.exec(step.text)?.[1];
}

export function stepLabel(step: AgentStep) {
  const file = filename(step);
  switch (step.kind) {
    case "intent": return "Reading the request";
    case "starter": return "Opening the template";
    case "skills": return "Selecting tools";
    case "cite": return "Workspace source";
    case "mobbin": return "Design reference";
    case "read": return file ? "Reading " + file : "Choosing components";
    case "write":
      if (!file) return "Writing the app";
      return step.text.split(" ")[0] + " " + file;
    case "package": return "Adding a package";
    case "build": return step.state === "ok" ? "Build passed" : step.state === "fail" ? "Build failed" : "Building the app";
    case "review": return "Reviewing the design";
    case "vision": return "Checking the layout";
    case "finish": return "Checking the result";
    case "fallback": return "Trying another approach";
    default: return "Reviewing the request";
  }
}

// A reasoning span can include code or pasted prompt text. Describe only
// a recognized action, without copying any of the model's words into chat.
export function thinkingHint(step: AgentStep) {
  if (step.kind !== "reason" || /[<>{}="`]/.test(step.text)) return;
  if (/\bfix(?:ing)? (?:the )?(?:build|type) errors?\b/i.test(step.text)) return "Looking into build errors";
  if (/\b(?:check|review)(?:ing)? (?:the )?layout\b/i.test(step.text)) return "Reviewing the layout";
  if (/\b(?:choose|choosing|selecting) components\b/i.test(step.text)) return "Choosing components";
}

// Step clocks are elapsed time since the run began, not durations. Nested
// calls can finish out of order. Never charge the same interval twice.
export function buildStages(steps: AgentStep[]) {
  const stages: Stage[] = [];
  let elapsed = 0;
  for (const step of steps) {
    const last = stages.at(-1);
    const thinking = step.kind === "think" || step.kind === "reason";
    const repairing = last?.phase === "Fixing" && !last.fixed;
    const failed = step.state === "fail" && ["build", "finish", "review", "vision"].includes(step.kind);
    let phase: Phase = last?.phase ?? "Planning";
    if (failed || repairing) phase = "Fixing";
    else if (step.kind === "build") phase = "Building";
    else if (["finish", "review", "vision"].includes(step.kind)) phase = "Checking";
    else if (["write", "package", "fallback"].includes(step.kind)) phase = "Writing code";
    const group: Stage = last?.phase === phase && !(last.fixed && failed)
      ? last : { phase, steps: [], ms: 0 };
    if (last !== group) stages.push(group);
    group.ms += Math.max(0, step.ms - elapsed);
    elapsed = Math.max(elapsed, step.ms);
    // Never echo model prose. Thinking spans belong to the surrounding work.
    if (!thinking || group.steps.length === 0) group.steps.push(step);
    if (failed) {
      group.failure = step.kind;
      const count = /^Build failed: (\d+) errors? in /.exec(step.text);
      group.errors = count ? Number(count[1]) : undefined;
    }
    if (repairing && step.state === "ok" && step.kind === group.failure)
      group.fixed = true;
  }
  return stages;
}

const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");

export function stageSummary(group: Stage, live = false) {
  const { phase, steps } = group;
  const edits = steps.filter(s => s.kind === "write" && s.state !== "fail");
  const file = filename(edits.at(-1) ?? steps[0]);
  if (phase === "Fixing") {
    const issue = group.errors ? count(group.errors, "error") : group.failure === "build" ? "build issues" : "review issues";
    if (group.fixed) return "Fixed " + issue;
    return live ? "Fixing " + (file ?? issue) : "Found " + issue;
  }
  if (phase === "Writing code" && edits.length) {
    const target = file && edits.every(s => filename(s) === file) ? " to " + file : "";
    return "Writing code: " + count(edits.length, "edit") + target;
  }
  const current = steps.at(-1)!;
  if (live && current.state === "run" && current.kind !== "think") return stepLabel(current);
  if (phase === "Building") return count(steps.filter(s => s.kind === "build").length, "build") + " passed";
  if (phase === "Checking") return count(steps.length, "check") + " completed";
  return phase + ": " + count(steps.length, "step");
}
