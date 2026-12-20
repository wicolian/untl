import { Reference } from "../Mobbin";
import { createContext, useContext } from "react";
import type {
  ReasoningGroupComponent,
  ReasoningMessagePartComponent,
  ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { Check, LoaderCircle, X } from "lucide-react";
import type { AgentStep } from "../agentBuild";
import "./reasoning.css";

// What each kind of real builder step means, in one word.
const PHASES: Record<string, string> = {
  intent: "Intent",
  skills: "Skills",
  starter: "Starter",
  reason: "Reasoning",
  think: "Plan",
  read: "Read",
  write: "Files",
  build: "Build",
  finish: "Checks",
  review: "Review",
  vision: "Visual",
  cite: "Sources",
  mobbin: "Mobbin",
  fallback: "Fallback",
};

const seconds = (ms: number) => (ms < 100 ? "<0.1 s" : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

function StateIcon({ state }: { state: string }) {
  if (state === "ok") return <Check size={12} aria-hidden="true" />;
  if (state === "fail") return <X size={12} aria-hidden="true" />;
  return <span className="ed-think-dot" aria-hidden="true" />;
}

// One collapsible "Thinking" block for a finished turn, closed by default.
// It lists the builder's real steps with their timings: intent understood,
// skills loaded, starter chosen, files written, builds, checks and repairs.
export function ThinkingBlock({
  steps,
  ms,
  running,
  current,
}: {
  steps: AgentStep[];
  ms?: number;
  running?: boolean;
  current?: string;
}) {
  // Two edits to the same file in a row read as one line.
  const lines = steps.filter((step, i) => step.text !== steps[i + 1]?.text);
  if (!lines.length && !running) return null;
  const last = lines[lines.length - 1];
  const total = ms ?? lines.reduce((max, s) => Math.max(max, s.ms), 0);
  const activity = running
    ? (last?.state === "run" && last.text) || current || "Working"
    : `${lines.length} ${lines.length === 1 ? "step" : "steps"}`;
  return (
    <details className="ed-think">
      <summary>
        <span className="ed-think-title">
          {running ? (
            <LoaderCircle size={13} className="spin" aria-hidden="true" />
          ) : null}
          Thinking
        </span>
        <span className="ed-think-meta">
          {activity}
          {total ? ` · ${seconds(total)}` : ""}
        </span>
      </summary>
      <ol className="ed-think-steps">
        {lines.map((step) => (
          <li key={step.id} className={"is-" + step.state}>
            <span className="ed-think-state">
              <StateIcon state={step.state} />
            </span>
            <span className="ed-think-phase">{PHASES[step.kind] ?? step.kind}</span>
            <span className="ed-think-text">
              {step.kind === "mobbin" ? <Reference url={step.detail} name={step.text} /> : step.kind === "cite" && step.detail?.startsWith("https://") ? (
                <a href={step.detail} target="_blank" rel="noreferrer">
                  {step.text}
                </a>
              ) : (
                step.text
              )}
              {step.detail && step.kind !== "cite" && step.kind !== "mobbin" && (
                <small>{step.detail}</small>
              )}
              <Shots images={step.images} />
            </span>
            <span className="ed-think-ms">{step.ms ? seconds(step.ms) : ""}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

// Screenshots of the rendered app, small enough to sit under a step line.
function Shots({ images }: { images?: string[] }) {
  if (!images?.length) return null;
  return (
    <span className="ed-think-shots">
      {images.map((src, i) => (
        <img key={i} src={src} alt="" loading="lazy" />
      ))}
    </span>
  );
}

// The live progress block: assistant-ui renders the reasoning part and the
// build_step tool parts, and ThinkingGroup folds them into one collapsible
// "Thinking" block (closed by default, one click to open).
export const ThinkingMeta = createContext<{
  running: boolean;
  seconds: number;
  current?: string;
}>({ running: false, seconds: 0 });

export const ReasoningPart: ReasoningMessagePartComponent = (part) => (
  <p className="ed-think-reason">{part.text}</p>
);

export const ThinkingGroup: ReasoningGroupComponent = ({ children }) => {
  const meta = useContext(ThinkingMeta);
  return (
    <details className="ed-think">
      <summary>
        <span className="ed-think-title">
          {meta.running ? (
            <LoaderCircle size={13} className="spin" aria-hidden="true" />
          ) : null}
          Thinking
        </span>
        <span className="ed-think-meta">
          {meta.current ?? (meta.running ? "Working" : "Done")}
          {meta.seconds ? ` · ${meta.seconds} s` : ""}
        </span>
      </summary>
      <div className="ed-think-body">{children}</div>
    </details>
  );
};

// One real builder step as an assistant-ui tool-call part.
export const BuildStepPart: ToolCallMessagePartComponent = (part) => {
  const args = (part.args ?? {}) as {
    kind?: string;
    text?: string;
    detail?: string;
    images?: string[];
  };
  const result = (part.result ?? {}) as { state?: string; ms?: number };
  const state = result.state ?? "ok";
  return (
    <div className={"ed-think-step is-" + state}>
      <span className="ed-think-state">
        <StateIcon state={state} />
      </span>
      <span className="ed-think-phase">{PHASES[args.kind ?? ""] ?? args.kind ?? ""}</span>
      <span className="ed-think-text">
        {args.kind === "mobbin" ? <Reference url={args.detail} name={args.text} /> : args.text}
        {args.kind !== "mobbin" && args.detail && <small>{args.detail}</small>}
        <Shots images={args.images} />
      </span>
      <span className="ed-think-ms">{result.ms ? seconds(result.ms) : ""}</span>
    </div>
  );
};
