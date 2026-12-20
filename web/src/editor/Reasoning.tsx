import { Check, ChevronRight, X } from "lucide-react";
import { Reference } from "../Mobbin";
import type { AgentStep } from "../agentBuild";
import { buildStages, stageSummary, stepLabel, thinkingHint } from "./buildStages";
import "./reasoning.css";

const seconds = (ms: number) => ms < 100 ? "<0.1 s" : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " s";

function Detail({ step }: { step: AgentStep }) {
  const label = stepLabel(step);
  if (step.kind === "mobbin" && step.detail?.startsWith("https://mobbin.com/"))
    return <Reference url={step.detail} name={label} />;
  if (step.kind === "cite" && step.detail?.startsWith("https://"))
    return <a href={step.detail} target="_blank" rel="noreferrer">{label}</a>;
  return <>{label}{step.images?.map((src, i) => <img key={i} src={src} alt="" loading="lazy" />)}</>;
}

export function ThinkingBlock({ steps, running }: { steps: AgentStep[]; running?: boolean }) {
  const stages = buildStages(steps);
  if (!stages.length) return null;
  const hint = running && thinkingHint(steps[steps.length - 1]);
  return (
    <div className="ed-stages">
      {stages.map((stage, i) => {
        const live = running && i === stages.length - 1;
        const issue = stage.phase === "Fixing" && !stage.fixed && !live;
        const current = stage.steps.at(-1)!;
        return (
          <details key={stage.steps[0].id} className="ed-stage-log">
            <summary>
              {live ? <span className="ed-pulse" /> : issue ? <X size={14} /> : <Check size={14} />}
              <span>{live && stage.phase === "Writing code" && current.kind === "write" && current.state === "run"
                ? stepLabel(current) : stageSummary(stage, live)}</span>
              <time>{stage.ms > 0 && seconds(stage.ms)}</time>
              <ChevronRight size={14} aria-hidden="true" />
            </summary>
            <ul>
              {stage.steps.map(step => (
                <li key={step.id} className={"is-" + step.state}>
                  {step.state === "fail" ? <X size={12} /> : step.state === "ok" ? <Check size={12} /> : <span />}
                  <span><Detail step={step} /></span>
                  <time>{step.ms > 0 && "at " + seconds(step.ms)}</time>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      {hint && <p className="ed-think-hint">{hint}</p>}
    </div>
  );
}
