import type { ReactNode } from "react";
import { AtSign, Database, Paperclip, RefreshCw, X } from "lucide-react";

export type BrandChip = {
  phase: "loading" | "ready" | "error";
  text: string;
  onClear?: () => void;
};

export function ModeSwitch({
  mode,
  onPlan,
  onBuild,
}: {
  mode: "plan" | "build";
  onPlan: () => void;
  onBuild: () => void;
}) {
  return (
    <div className="mode-switch" role="group" aria-label="Build mode">
      <button
        type="button"
        aria-pressed={mode === "plan"}
        title="Get a plan to check before anything is built."
        onClick={onPlan}
      >
        Plan
      </button>
      <button
        type="button"
        aria-pressed={mode === "build"}
        onClick={onBuild}
      >
        Build
      </button>
    </div>
  );
}

export function ToolChip({
  children,
  title,
  error,
  role,
  removeLabel,
  onRemove,
}: {
  children: ReactNode;
  title?: string;
  error?: boolean;
  role?: "status" | "alert";
  removeLabel?: string;
  onRemove?: () => void;
}) {
  return (
    <span
      className={"composer-chip" + (error ? " is-error" : "")}
      title={title}
      role={role}
    >
      {children}
      {onRemove && (
        <button
          type="button"
          className="composer-chip-x"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
        >
          <X size={12} strokeWidth={1.5} />
        </button>
      )}
    </span>
  );
}

// The tools row under a prompt box. Home and the Studio prompt box share it.
export function PromptTools({
  mode,
  onPlan,
  onBuild,
  onMention,
  mentionDisabled,
  brandDisabled,
  onPickBrand,
  brandChip,
  scopeDisabled,
  onChooseScope,
  scopeChip,
  extra,
}: {
  mode?: "plan" | "build";
  onPlan?: () => void;
  onBuild?: () => void;
  onMention?: () => void;
  mentionDisabled?: boolean;
  brandDisabled?: boolean;
  onPickBrand: () => void;
  brandChip?: BrandChip | null;
  scopeDisabled?: boolean;
  onChooseScope?: () => void;
  scopeChip?: string | null;
  extra?: ReactNode;
}) {
  return (
    <>
      {mode && onPlan && onBuild && (
        <ModeSwitch mode={mode} onPlan={onPlan} onBuild={onBuild} />
      )}
      {onMention && (
        <button
          type="button"
          className="composer-icon"
          title="Use your map"
          aria-label="Use your map"
          disabled={mentionDisabled}
          onClick={onMention}
        >
          <AtSign size={15} strokeWidth={1.5} />
        </button>
      )}
      <button
        type="button"
        className="composer-icon"
        title="Attach a brand guide (PDF or text)"
        aria-label="Attach a brand guide (PDF or text)"
        disabled={brandDisabled}
        onClick={onPickBrand}
      >
        <Paperclip size={15} strokeWidth={1.5} />
      </button>
      {brandChip && (
        <ToolChip
          title={brandChip.text}
          error={brandChip.phase === "error"}
          role={brandChip.phase === "error" ? "alert" : "status"}
          removeLabel="Remove brand guide"
          onRemove={brandChip.onClear}
        >
          {brandChip.phase === "loading" && (
            <RefreshCw
              size={12}
              strokeWidth={1.5}
              className="spin"
              aria-hidden="true"
            />
          )}
          <span className="composer-chip-text">{brandChip.text}</span>
        </ToolChip>
      )}
      {onChooseScope && (
        <button
          type="button"
          className="composer-icon"
          title="Attach data"
          aria-label="Attach data"
          disabled={scopeDisabled}
          onClick={onChooseScope}
        >
          <Database size={15} strokeWidth={1.5} />
        </button>
      )}
      {scopeChip && (
        <ToolChip title={scopeChip}>
          <span className="composer-chip-text">{scopeChip}</span>
        </ToolChip>
      )}
      {extra}
    </>
  );
}
