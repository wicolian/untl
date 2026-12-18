import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ArrowUp, Check, CircleSlash, LoaderCircle, Plug, Square } from "lucide-react";
import { AgentSteps, WorkLog } from "../AgentSteps";
import type { AgentStep } from "../agentBuild";
import { Markdown } from "./Markdown";

export type Turn = {
  id: string;
  // What the person asked for. Missing for versions that came from a button.
  request?: string;
  // One short answer: what changed. Empty for a question-only turn.
  answer: string;
  // Markdown answer to a question, shown as an assistant message.
  markdown?: string;
  detail?: string;
  // Missing on a question-only turn, which has no version.
  version?: number;
  at: number;
  // Quiet line: who ran it, which model, seconds, tokens.
  meta?: string;
  tag?: string;
  tagLive?: boolean;
  // What the builder said about this version, all optional.
  plan?: string[];
  needs?: { name: string; why: string }[];
  cannot?: string[];
  work?: AgentStep[];
  workMs?: number;
};

const serviceNames: Record<string, string> = {
  github: "GitHub",
  slack: "Slack",
  notes: "Company notes",
  sheets: "Google Sheets",
};

// "github" reads as "GitHub"; an unknown name keeps its own words.
export function serviceName(name: string) {
  const key = name.trim().toLowerCase();
  return serviceNames[key] ?? name.trim().replace(/^./, (c) => c.toUpperCase());
}

const lines = (list: unknown, max: number) =>
  Array.isArray(list)
    ? list.filter((l): l is string => typeof l === "string" && !!l.trim()).slice(0, max)
    : [];

export type Progress = {
  label: string;
  steps: { label: string; state: "done" | "now" | "next" }[];
  // Real steps from the project builder. They replace the fixed list.
  work?: AgentStep[];
  seconds: number;
  onStop?: () => void;
};

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

export function Conversation({
  turns,
  viewing,
  latestId,
  onView,
  onRestore,
  restoreDisabled,
  pending,
  progress,
  notes,
  suggestions,
  onSuggest,
  composer,
  empty,
  onConnect,
}: {
  turns: Turn[];
  viewing: string | null;
  latestId: string | null;
  onView?: (id: string) => void;
  onRestore?: (id: string) => void;
  restoreDisabled?: boolean;
  // A request that is still being built, shown as the last message.
  pending?: string;
  progress?: Progress | null;
  notes?: ReactNode;
  suggestions: string[];
  onSuggest: (text: string) => void;
  composer: ReactNode;
  empty?: ReactNode;
  // A need card's button. Without it the card still says what is missing.
  onConnect?: (name: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const count = turns.length + (pending ? 1 : 0) + (progress ? 1 : 0);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, !!notes, progress?.work?.length]);
  return (
    <div className="ed-convo">
      <div className="ed-log" ref={list} aria-live="polite">
        {turns.length === 0 && !pending && empty}
        {turns.map((turn) => {
          const isQuestion = turn.version === undefined;
          const isViewed =
            !isQuestion &&
            (viewing === turn.id ||
              (viewing === null && turn.id === latestId));
          const plan = lines(turn.plan, 5);
          const cannot = lines(turn.cannot, 3);
          // Needs matter for the version in use, not for old ones.
          const needs =
            turn.id === latestId && Array.isArray(turn.needs)
              ? turn.needs
                  .filter((n) => n && typeof n.name === "string" && n.name.trim())
                  .slice(0, 4)
              : [];
          return (
            <div className="ed-turn" key={turn.id}>
              {turn.request && <p className="ed-ask">{turn.request}</p>}
              {isQuestion ? (
                <div className="ed-answer ed-answer-message">
                  <Markdown text={turn.markdown ?? turn.answer} />
                  <span className="ed-answer-head">
                    {turn.meta && <strong>{turn.meta}</strong>}
                    <span>{clock(turn.at)}</span>
                  </span>
                </div>
              ) : (
                <>
                  {turn.markdown && (
                    <div className="ed-answer ed-answer-message">
                      <Markdown text={turn.markdown} />
                    </div>
                  )}
                  <div
                    className={"ed-answer" + (isViewed ? " is-viewed" : "")}
                  >
                    <button
                      type="button"
                      className="ed-answer-main"
                      disabled={!onView}
                      aria-pressed={isViewed}
                      onClick={() => onView?.(turn.id)}
                      title={isViewed ? "In the preview" : "Preview this version"}
                    >
                      <span className="ed-answer-text">{turn.answer}</span>
                      {plan.length > 0 ? (
                        <span className="ed-plan">
                          {plan.map((line, i) => (
                            <span key={i}>{line}</span>
                          ))}
                        </span>
                      ) : (
                        turn.detail && (
                          <span className="ed-answer-detail">{turn.detail}</span>
                        )
                      )}
                      <span className="ed-answer-head">
                        <strong>Version {turn.version}</strong>
                        <span>{clock(turn.at)}</span>
                        {turn.tag && (
                          <span
                            className={"ed-tag" + (turn.tagLive ? " is-live" : "")}
                          >
                            {turn.tag}
                          </span>
                        )}
                      </span>
                      {turn.meta && <span className="ed-meta">{turn.meta}</span>}
                    </button>
                    {onRestore && turn.id !== latestId && isViewed && (
                      <button
                        type="button"
                        className="ed-restore"
                        disabled={restoreDisabled}
                        onClick={() => onRestore(turn.id)}
                      >
                        Restore this version
                      </button>
                    )}
                  </div>
                </>
              )}
              {!!turn.work?.length && (
                <WorkLog steps={turn.work} ms={turn.workMs} />
              )}
              {cannot.length > 0 && (
                <div className="ed-cannot">
                  <CircleSlash size={14} aria-hidden="true" />
                  <div>
                    {cannot.map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                </div>
              )}
              {needs.map((need) => {
                const name = serviceName(need.name);
                return (
                  <div className="ed-need" key={need.name}>
                    <Plug size={15} aria-hidden="true" />
                    <div>
                      <strong>{name}</strong>
                      {typeof need.why === "string" && need.why.trim() && (
                        <p>{need.why}</p>
                      )}
                    </div>
                    {onConnect && (
                      <button
                        type="button"
                        className="studio-tool"
                        onClick={() => onConnect(need.name)}
                      >
                        Connect {name}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {pending && (
          <div className="ed-turn">
            <p className="ed-ask">{pending}</p>
          </div>
        )}
        {progress && (
          <div className="ed-progress" role="status">
            <div className="ed-progress-head">
              <LoaderCircle size={15} className="spin" aria-hidden="true" />
              <strong>{progress.label}</strong>
              <span className="ed-seconds" aria-hidden="true">
                {progress.seconds} s
              </span>
              {progress.onStop && (
                <button
                  type="button"
                  className="ed-stop"
                  onClick={progress.onStop}
                >
                  <Square size={12} aria-hidden="true" />
                  Stop
                </button>
              )}
            </div>
            {progress.work ? (
              <AgentSteps steps={progress.work} />
            ) : (
            <ol>
              {progress.steps.map((step) => (
                <li key={step.label} className={"is-" + step.state}>
                  {step.state === "done" ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <span className="ed-dot" aria-hidden="true" />
                  )}
                  {step.label}
                </li>
              ))}
            </ol>
            )}
          </div>
        )}
        {notes}
      </div>
      <div className="ed-compose-area">
        {suggestions.length > 0 && !progress && (
          <div className="ed-suggest" aria-label="Suggested changes">
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => onSuggest(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {composer}
      </div>
    </div>
  );
}

// One box. Enter sends, Shift+Enter adds a line. The text stays when a change fails.
export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  disabled,
  placeholder,
  inputRef,
  tools,
  note,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
  busy?: boolean;
  disabled?: boolean;
  placeholder: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  tools?: ReactNode;
  note?: ReactNode;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(200, el.scrollHeight) + "px";
  }, [value]);
  return (
    <form
      className="ed-compose"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && value.trim()) onSend();
      }}
    >
      <textarea
        ref={(el) => {
          box.current = el;
          if (inputRef) inputRef.current = el;
        }}
        rows={2}
        maxLength={4000}
        aria-label="Ask for a change"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy && value.trim()) onSend();
          }
        }}
      />
      <div className="ed-compose-tools">
        {tools}
        {busy && onStop ? (
          <button
            type="button"
            className="ed-send is-stop"
            onClick={onStop}
            aria-label="Stop"
            title="Stop"
          >
            <Square size={13} />
          </button>
        ) : (
          <button
            type="submit"
            className="ed-send"
            disabled={disabled || busy || !value.trim()}
            aria-label="Send"
            title="Send (Enter)"
          >
            <ArrowUp size={17} />
          </button>
        )}
      </div>
      {note && <div className="ed-compose-note">{note}</div>}
    </form>
  );
}
