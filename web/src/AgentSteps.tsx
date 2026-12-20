import { Check, X } from "lucide-react";
import type { AgentStep } from "./agentBuild";

// What the builder is doing, line by line. Live while it works; a finished
// version folds the same lines under "How it was built".
export function AgentSteps({ steps }: { steps: AgentStep[] }) {
  // Six edits to one file in a row read as one line.
  const lines = steps.filter((step, i) => step.text !== steps[i + 1]?.text);
  return (
    <ol className="ed-worklog">
      {lines.map((step) => (
        <li
          key={step.id}
          className={
            step.state === "run"
              ? "is-now"
              : step.state === "ok"
                ? "is-done"
                : "is-failed"
          }
        >
          {step.state === "ok" ? (
            <Check size={13} aria-hidden="true" />
          ) : step.state === "fail" ? (
            <X size={13} aria-hidden="true" />
          ) : (
            <span className="ed-dot" aria-hidden="true" />
          )}
          {step.kind === "cite" && step.detail?.startsWith("https://") ? (
            <a href={step.detail} target="_blank" rel="noreferrer">
              {step.text}
            </a>
          ) : (
            <span>{step.text}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function WorkLog({ steps, ms }: { steps: AgentStep[]; ms?: number }) {
  if (!steps.length) return null;
  return (
    <details className="ed-work">
      <summary>
        How it was built
        <span>
          {steps.length} {steps.length === 1 ? "step" : "steps"}
          {ms ? ` · ${(ms / 1000).toFixed(0)} s` : ""}
        </span>
      </summary>
      <AgentSteps steps={steps} />
    </details>
  );
}
