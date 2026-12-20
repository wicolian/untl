import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
type ReadonlyJSONObject = Extract<ThreadMessageLike["content"], readonly unknown[]>[number] extends infer P
  ? P extends { type: "tool-call"; args?: infer A }
    ? NonNullable<A>
    : never
  : never;
import { ArrowUp, ChevronDown, CircleSlash, LoaderCircle, Plug, Square } from "lucide-react";
import { useState } from "react";
import type { AgentStep } from "../agentBuild";
import {
  BuildStepPart,
  ReasoningPart,
  ThinkingBlock,
  ThinkingGroup,
  ThinkingMeta,
} from "./Reasoning";
import { Markdown } from "./Markdown";
import { api } from "../api";
import { askTools } from "./AskCards";
import type { Ask, AskAnswer } from "./asks";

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
  historyOnly?: boolean;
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
  linear: "Linear",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  zendesk: "Zendesk",
  intercom: "Intercom",
  stripe: "Stripe",
  notion: "Notion",
  airtable: "Airtable",
  posthog: "PostHog",
  openapi: "Your product API",
  mcp: "MCP server",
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
  asks = [],
  onAnswer,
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
  // Inline asks: tool calls the person answers in a card (human in the loop).
  asks?: Ask[];
  onAnswer?: (id: string, result: AskAnswer) => void;
}) {
  const turnById = useMemo(
    () => new Map(turns.map((turn) => [turn.id, turn])),
    [turns],
  );
  // Which services are already connected, so a need card never sends the
  // person to Settings for a service that already says Working.
  const [connected, setConnected] = useState<
    Record<string, { status?: string; label?: string }>
  >({});
  useEffect(() => {
    if (!onConnect) return;
    let alive = true;
    api<Record<string, { status?: string; label?: string }>>("/api/connected")
      .then((all) => {
        if (alive) setConnected(all ?? {});
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [turns]);
  // The thread as assistant-ui messages. Assistant parts carry only what the
  // builder really reported: its step log as tool calls, the stage it is on
  // as a running reasoning part, and the Nexus receipt as a tool result.
  const messages = useMemo(() => {
    const list: ThreadMessageLike[] = [];
    // Turns and asks in the order they happened; an ask waits as a tool call
    // with no result until its card adds one.
    const timeline = [
      ...turns.map((turn) => ({ at: turn.at, turn, ask: undefined })),
      ...asks.map((ask) => ({ at: ask.at, turn: undefined, ask })),
    ].sort((a, b) => a.at - b.at);
    for (const { turn, ask } of timeline) {
      if (ask) {
        if (ask.request)
          list.push({
            id: ask.id + ":ask",
            role: "user",
            content: [{ type: "text", text: ask.request }],
          });
        list.push({
          id: ask.id,
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: ask.id,
              toolName: ask.tool,
              args: ask.args as unknown as ReadonlyJSONObject,
              ...(ask.result ? { result: ask.result } : {}),
            },
          ],
          status: ask.result
            ? { type: "complete", reason: "stop" }
            : { type: "requires-action", reason: "tool-calls" },
          metadata: { custom: { ask: ask.id } },
        });
        continue;
      }
      if (!turn) continue;
      if (turn.request)
        list.push({
          id: turn.id + ":ask",
          role: "user",
          content: [{ type: "text", text: turn.request }],
        });
      list.push({
        id: turn.id,
        role: "assistant",
        content: [
          { type: "text", text: turn.markdown ?? turn.answer },
          ...(turn.work ?? []).map((step) => ({
            type: "tool-call" as const,
            toolCallId: `${turn.id}:${step.id}`,
            toolName: "build_step",
            args: {
              kind: step.kind,
              text: step.text,
              detail: step.detail ?? "",
              images: step.images ?? [],
            },
            result: { state: step.state, ms: step.ms },
          })),
          ...(turn.meta
            ? [
                {
                  type: "tool-call" as const,
                  toolCallId: turn.id + ":receipt",
                  toolName: "nexus_receipt",
                  args: {},
                  result: { line: turn.meta },
                },
              ]
            : []),
        ],
        metadata: { custom: { turn: turn.id } },
      });
    }
    if (pending)
      list.push({
        id: "pending:ask",
        role: "user",
        content: [{ type: "text", text: pending }],
      });
    if (progress)
      list.push({
        id: "progress",
        role: "assistant",
        content: [
          { type: "reasoning", text: progress.label },
          ...(progress.work ?? []).map((step) => ({
            type: "tool-call" as const,
            toolCallId: `progress:${step.id}`,
            toolName: "build_step",
            args: {
              kind: step.kind,
              text: step.text,
              detail: step.detail ?? "",
              images: step.images ?? [],
            },
            result: { state: step.state, ms: step.ms },
          })),
        ],
        status: { type: "running" },
        metadata: { custom: { progress: true } },
      });
    return list;
  }, [turns, asks, pending, progress]);
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    isRunning: !!progress,
    convertMessage: (m) => m,
    // The composer below sends through Studio; a programmatic send (for
    // example a suggestion) takes the same path.
    onNew: async (m: AppendMessage) => {
      const part = m.content[0];
      if (part?.type === "text" && part.text.trim()) onSuggest(part.text);
    },
    onCancel: async () => progress?.onStop?.(),
    // A card's answer: Studio records it and carries the build on.
    onAddToolResult: (options) => {
      onAnswer?.(options.toolCallId, options.result as unknown as AskAnswer);
    },
  });
  const view: ConvoView = {
    turnById,
    viewing,
    latestId,
    onView,
    onRestore,
    restoreDisabled,
    onConnect,
    connected,
    progress,
  };
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ConvoContext.Provider value={view}>
        <ThreadPrimitive.Root className="ed-convo">
          <ThreadPrimitive.Viewport className="ed-log" aria-live="polite">
            {turns.length === 0 && asks.length === 0 && !pending && empty}
            <ThreadPrimitive.Messages>
              {({ message }) =>
                message.role === "user" ? <UserMessage /> : <AssistantMessage />
              }
            </ThreadPrimitive.Messages>
            {notes}
          </ThreadPrimitive.Viewport>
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
        </ThreadPrimitive.Root>
      </ConvoContext.Provider>
    </AssistantRuntimeProvider>
  );
}

type ConvoView = {
  turnById: Map<string, Turn>;
  viewing: string | null;
  latestId: string | null;
  onView?: (id: string) => void;
  onRestore?: (id: string) => void;
  restoreDisabled?: boolean;
  onConnect?: (name: string) => void;
  connected: Record<string, { status?: string; label?: string }>;
  progress?: Progress | null;
};
const ConvoContext = createContext<ConvoView | null>(null);
const useConvo = () => useContext(ConvoContext)!;

function UserMessage() {
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === "text" ? p.text : "")).join(""),
  );
  return (
    <MessagePrimitive.Root className="ed-turn">
      <p className="ed-ask">{text}</p>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  const custom = useAuiState(
    (s) => s.message.metadata.custom as { turn?: string; progress?: boolean; ask?: string },
  );
  const convo = useConvo();
  if (custom?.progress) return <ProgressMessage />;
  if (custom?.ask)
    return (
      <MessagePrimitive.Root className="ed-turn">
        <MessagePrimitive.Parts components={{ tools: { by_name: askTools } }} />
      </MessagePrimitive.Root>
    );
  const turn = custom?.turn ? convo.turnById.get(custom.turn) : undefined;
  if (!turn) return null;
  return (
    <MessagePrimitive.Root className="ed-turn">
      <TurnAnswer turn={turn} />
    </MessagePrimitive.Root>
  );
}

// The builder's real step log (tool calls) and the Nexus receipt (a tool
// result), folded behind one quiet line: "Built in 13 s".
function BuiltParts({ ms, version }: { ms?: number; version?: number }) {
  const [open, setOpen] = useState(false);
  const parts = useAuiState((s) => s.message.parts);
  const steps = parts.flatMap((p) =>
    p.type === "tool-call" && p.toolName === "build_step"
      ? [
          {
            id: p.toolCallId,
            args: p.args as { kind?: string; text?: string; detail?: string; images?: string[] },
            result: (p.result ?? {}) as { state?: AgentStep["state"]; ms?: number },
          },
        ]
      : [],
  );
  const receipt = parts.find(
    (p) => p.type === "tool-call" && p.toolName === "nexus_receipt",
  );
  const line =
    receipt?.type === "tool-call"
      ? (receipt.result as { line?: string } | undefined)?.line
      : undefined;
  const total = steps.reduce((sum, s) => sum + (s.result.ms ?? 0), 0);
  const seconds = ms ?? (total || undefined);
  if (!line && steps.length === 0) return null;
  const label = `${version === 1 ? "Built" : "Changed"} in ${
    seconds ? Math.max(1, Math.round(seconds / 1000)) + " s" : "a moment"
  }`;
  return (
    <div className="ed-built">
      <button
        type="button"
        className="ed-built-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{label}</span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={open ? "is-open" : ""}
        />
      </button>
      {open && (
        <>
          {steps.length > 0 && (
            <ThinkingBlock
              steps={steps.map((s, i) => ({
                id: i,
                kind: s.args.kind ?? "",
                state: s.result.state ?? "ok",
                text: s.args.text ?? "",
                detail: s.args.detail,
                images: s.args.images,
                ms: s.result.ms ?? 0,
              }))}
              ms={ms ?? (total || undefined)}
            />
          )}
          {line && <p className="ed-meta">{line}</p>}
        </>
      )}
    </div>
  );
}

function ProgressMessage() {
  const { progress } = useConvo();
  if (!progress) return null;
  return (
    <MessagePrimitive.Root>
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
            <ThinkingMeta.Provider
              value={{
                running: true,
                seconds: progress.seconds,
                current:
                  [...(progress.work ?? [])]
                    .reverse()
                    .find((s) => s.kind !== "think" && s.text)?.text ??
                  progress.label,
              }}
            >
              <MessagePrimitive.Parts
                components={{
                  Reasoning: ReasoningPart,
                  ReasoningGroup: ThinkingGroup,
                  tools: { by_name: { build_step: BuildStepPart } },
                }}
              />
            </ThinkingMeta.Provider>
          </div>
    </MessagePrimitive.Root>
  );
}

function TurnAnswer({ turn }: { turn: Turn }) {
  const { viewing, latestId, onView, onRestore, restoreDisabled, onConnect, connected } =
    useConvo();
  const [more, setMore] = useState(false);
  const isQuestion = turn.version === undefined;
  const isViewed =
    !isQuestion &&
    (viewing === turn.id || (viewing === null && turn.id === latestId));
  const plan = lines(turn.plan, 5);
  const cannot = lines(turn.cannot, 3);
  // Needs matter for the version in use, not for old ones.
  const needs =
    turn.id === latestId && Array.isArray(turn.needs)
      ? turn.needs
          .filter((n) => n && typeof n.name === "string" && n.name.trim())
          .slice(0, 4)
      : [];
  const long = turn.answer.length > 120 || turn.answer.includes("\n");
  return (
    <div className="ed-turn" key={turn.id}>
      {isQuestion ? (
        <div className="ed-answer ed-answer-message">
          <Markdown text={turn.markdown ?? turn.answer} />
          <span className="ed-answer-head">
            <span>{clock(turn.at)}</span>
          </span>
        </div>
      ) : (
        <>
          <BuiltParts ms={turn.workMs} version={turn.version} />
          {turn.markdown && (
            <div className="ed-answer ed-answer-message">
              <Markdown text={turn.markdown} />
            </div>
          )}
          <div className={"ed-answer" + (isViewed ? " is-viewed" : "")}>
            <button
              type="button"
              className="ed-answer-main"
              disabled={!onView || turn.historyOnly}
              aria-pressed={isViewed}
              onClick={() => onView?.(turn.id)}
              title={turn.historyOnly ? undefined : isViewed ? "In the preview" : "Preview this version"}
            >
              <span
                className={
                  "ed-answer-text" + (long && !more ? " is-clamped" : "")
                }
              >
                {turn.answer}
              </span>
              {long && (
                <span
                  role="button"
                  tabIndex={0}
                  className="ed-more-text"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMore((v) => !v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      setMore((v) => !v);
                    }
                  }}
                >
                  {more ? "Less" : "More"}
                </span>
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
            </button>
            {plan.length > 0 && (
              <details className="ed-changes">
                <summary>{plan.length} changes</summary>
                <span className="ed-plan">
                  {plan.map((line, i) => (
                    <span key={i}>{line}</span>
                  ))}
                </span>
              </details>
            )}
            {plan.length === 0 && turn.detail && (
              <details className="ed-changes">
                <summary>1 change</summary>
                <p className="ed-answer-detail">{turn.detail}</p>
              </details>
            )}
            {onRestore && !turn.historyOnly && turn.id !== latestId && (
              <div className="ed-chip-actions">
                <button
                  type="button"
                  className="ed-restore"
                  disabled={restoreDisabled}
                  onClick={() => onView?.(turn.id)}
                >
                  Preview
                </button>
                <button
                  type="button"
                  className="ed-restore"
                  disabled={restoreDisabled}
                  onClick={() => onRestore(turn.id)}
                >
                  Restore
                </button>
              </div>
            )}
          </div>
        </>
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
        const key = need.name.trim().toLowerCase();
        const state = connected[key];
        const isConnected = state?.status === "connected";
        const why = typeof need.why === "string" ? need.why : "";
        // A service that is already connected cannot be connected again. Say
        // what is still missing (write access) instead of a dead-end button.
        const wantsWrite =
          /\b(create|update|comment|post|assign|close|move|write|add|change|edit|set)\b/i.test(
            why,
          );
        return (
          <div className="ed-need" key={need.name}>
            <Plug size={15} aria-hidden="true" />
            <div>
              <strong>{name}</strong>
              {why.trim() && <p>{why}</p>}
            </div>
            {isConnected ? (
              <span className="ed-need-state" role="status">
                {wantsWrite
                  ? `Connected for reading${state?.label ? ` as ${state.label}` : ""}. Write access is not set up yet.`
                  : `Connected${state?.label ? ` as ${state.label}` : ""}`}
              </span>
            ) : (
              onConnect && (
                <button
                  type="button"
                  className="studio-tool"
                  onClick={() => onConnect(need.name)}
                >
                  Connect {name}
                </button>
              )
            )}
          </div>
        );
      })}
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
