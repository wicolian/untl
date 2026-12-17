import { useEffect, useMemo, useRef, useState } from "react";
import { Check, MessageCircle, Send, X } from "lucide-react";
import type {
  AssistAction,
  AssistReply,
  AssistantConfig,
  AssistantPublic,
} from "./assistTypes";
import type { LiveRecord, RecordsReply } from "./liveTypes";
import { VoiceMic } from "./Voice";
import "./assistant.css";

type Request = <T>(path: string, body?: unknown) => Promise<T>;

type ActionState = "idle" | "busy" | "applied" | "skipped" | "error";

type AssistantMessage = {
  id: number;
  role: "assistant";
  text: string;
  sources: string[];
  actions: AssistAction[];
  states: ActionState[];
  errors: string[];
  receipt?: { model: string; tokens: number; ms: number };
  thinking?: boolean;
  failed?: string;
  question?: string;
  turns?: { role: "person" | "assistant"; text: string }[];
};

type Message =
  | { id: number; role: "person"; text: string }
  | AssistantMessage;

const MAX_TURNS = 6;

function fieldText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function actionTitle(action: AssistAction): string {
  if (action.op === "add") return "Add a record";
  if (action.op === "update") return "Update " + action.id;
  return action.id
    ? "Run step on " + action.id
    : "Run step " + action.step;
}

function actionFields(action: AssistAction): [string, unknown][] {
  if (action.op === "run") return [["step", action.step]];
  return Object.entries(action.fields || {});
}

export function AssistantPanel({
  token,
  config,
  request,
  onClose,
  fullPage = false,
  onApplied,
  voice = false,
}: {
  token: string;
  config: AssistantPublic | AssistantConfig;
  request: Request;
  onClose?: () => void;
  fullPage?: boolean;
  onApplied?: () => void;
  voice?: boolean;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [openSource, setOpenSource] = useState<string | null>(null);
  const [records, setRecords] = useState<Record<string, LiveRecord>>({});
  const [sourceError, setSourceError] = useState("");
  const [sourceLoading, setSourceLoading] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);
  const suggestions = (config.suggestions || []).slice(0, 4);
  const canAct = config.actions === true;
  const title = config.name || "Ask this app";
  const askLabel = /^ask\b/i.test(title) ? title : "Ask " + title;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
  }, [messages]);

  useEffect(() => {
    if (!fullPage || !onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullPage, onClose]);

  const turns = useMemo(() => {
    const out: { role: "person" | "assistant"; text: string }[] = [];
    for (const message of messages) {
      if (message.role === "person") {
        out.push({ role: "person", text: message.text.slice(0, 600) });
      } else if (!message.thinking && !message.failed && message.text) {
        out.push({ role: "assistant", text: message.text.slice(0, 600) });
      }
    }
    return out.slice(-MAX_TURNS);
  }, [messages]);

  async function send(
    question: string,
    retry?: {
      id: number;
      turns: { role: "person" | "assistant"; text: string }[];
    },
  ) {
    const text = question.trim();
    if (!text || thinking) return;
    setInput("");
    setSourceError("");
    const history = (retry ? retry.turns : turns).slice(-MAX_TURNS);
    const personId = nextId.current++;
    const replyId = nextId.current++;
    setMessages((current) => {
      const base = retry
        ? current.filter((m) => !(m.role === "assistant" && m.id === retry.id))
        : [...current, { id: personId, role: "person" as const, text }];
      return [
        ...base,
        {
          id: replyId,
          role: "assistant",
          text: "",
          sources: [],
          actions: [],
          states: [],
          errors: [],
          thinking: true,
          question: text,
          turns: history,
        },
      ];
    });
    setThinking(true);
    try {
      const reply = await request<AssistReply>(`/api/assist/${encodeURIComponent(token)}`, {
        question: text,
        turns: history,
      });
      const actions = Array.isArray(reply.actions) ? reply.actions : [];
      setMessages((current) =>
        current.map((m) =>
          m.role === "assistant" && m.id === replyId
            ? {
                ...m,
                text: reply.answer || "",
                sources: Array.isArray(reply.sources) ? reply.sources : [],
                actions,
                states: actions.map(() => "idle" as ActionState),
                errors: actions.map(() => ""),
                receipt: reply.receipt,
                thinking: false,
                failed: undefined,
              }
            : m,
        ),
      );
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "The assistant could not answer. Try again.";
      setMessages((current) =>
        current.map((m) =>
          m.role === "assistant" && m.id === replyId
            ? { ...m, thinking: false, failed: message }
            : m,
        ),
      );
    } finally {
      setThinking(false);
    }
  }

  function retry(message: AssistantMessage) {
    if (!message.question) return;
    void send(message.question, {
      id: message.id,
      turns: message.turns || [],
    });
  }

  async function showSource(id: string) {
    if (openSource === id) {
      setOpenSource(null);
      return;
    }
    setOpenSource(id);
    setSourceError("");
    if (records[id]) return;
    setSourceLoading(true);
    try {
      const base = `/api/share/${encodeURIComponent(token)}/records`;
      const known: Record<string, number> = {};
      const found: Record<string, LiveRecord> = {};
      for (let round = 0; round < 20; round++) {
        const query = Object.keys(known).length
          ? "?known=" +
            encodeURIComponent(
              Object.entries(known)
                .map(([page, rev]) => page + ":" + rev)
                .join(","),
            )
          : "";
        const reply = await request<RecordsReply>(base + query);
        for (const [key, page] of Object.entries(reply.pages || {})) {
          known[key] = Number(page.rev) || 0;
          for (const record of page.records || []) found[record.id] = record;
        }
        if (!reply.more || found[id]) break;
      }
      setRecords((current) => ({ ...current, ...found }));
      if (!found[id]) setSourceError("That record is no longer in the app.");
    } catch {
      setSourceError("Could not open that record. Try again.");
    } finally {
      setSourceLoading(false);
    }
  }

  function setAction(
    messageId: number,
    index: number,
    state: ActionState,
    error = "",
  ) {
    setMessages((current) =>
      current.map((m) => {
        if (m.role !== "assistant" || m.id !== messageId) return m;
        const states = m.states.slice();
        const errors = m.errors.slice();
        states[index] = state;
        errors[index] = error;
        return { ...m, states, errors };
      }),
    );
  }

  async function apply(messageId: number, index: number, action: AssistAction) {
    setAction(messageId, index, "busy");
    try {
      if (action.op === "add") {
        await request(`/api/share/${encodeURIComponent(token)}/records`, {
          fields: action.fields,
        });
      } else if (action.op === "update") {
        await request(
          `/api/share/${encodeURIComponent(token)}/records/${encodeURIComponent(action.id)}`,
          { fields: action.fields },
        );
      } else {
        await request(`/api/steps/${encodeURIComponent(token)}`, {
          step: action.step,
          ...(action.id ? { id: action.id } : {}),
        });
      }
      setAction(messageId, index, "applied");
      setRecords({});
      onApplied?.();
    } catch (error) {
      const text =
        error instanceof Error && error.message
          ? error.message
          : "Could not apply this change. Try again.";
      setAction(messageId, index, "error", text);
    }
  }

  const body = (
    <>
      <div className="as-head">
        <div>
          <strong>{title}</strong>
          <small>Answers from this app's records</small>
        </div>
        {onClose && (
          <button
            type="button"
            className="as-close"
            onClick={onClose}
            aria-label={fullPage ? "Back to the app" : "Close assistant"}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="as-list" ref={listRef} aria-live="polite">
        {messages.length === 0 && (
          <p className="as-empty">
            Ask about what is in this app. It answers only from this app's
            records.
          </p>
        )}
        {messages.map((message) =>
          message.role === "person" ? (
            <div key={message.id} className="as-msg as-person">
              {message.text}
            </div>
          ) : (
            <div key={message.id} className="as-msg as-reply">
              {message.thinking && (
                <p className="as-thinking" role="status">
                  Thinking…
                </p>
              )}
              {message.failed && (
                <div className="as-error" role="alert">
                  <p>{message.failed}</p>
                  <button
                    type="button"
                    className="as-btn"
                    onClick={() => retry(message)}
                  >
                    Try again
                  </button>
                </div>
              )}
              {!message.thinking && !message.failed && (
                <>
                  <p className="as-answer">{message.text}</p>
                  {message.sources.length > 0 && (
                    <div className="as-sources">
                      <span>Sources</span>
                      {message.sources.map((id) =>
                        /^r\d+$/.test(id) ? (
                          <button
                            key={id}
                            type="button"
                            className="as-source"
                            aria-expanded={openSource === id}
                            onClick={() => void showSource(id)}
                          >
                            {id}
                          </button>
                        ) : (
                          <span
                            key={id}
                            className="as-source as-source-label"
                          >
                            {id}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                  {openSource &&
                    message.sources.includes(openSource) && (
                      <div className="as-record">
                        {records[openSource] ? (
                          <dl>
                            {Object.entries(records[openSource].fields || {}).map(
                              ([key, value]) => (
                                <div key={key}>
                                  <dt>{key}</dt>
                                  <dd>{fieldText(value)}</dd>
                                </div>
                              ),
                            )}
                          </dl>
                        ) : sourceLoading ? (
                          <p>Opening record {openSource}…</p>
                        ) : (
                          <p>
                            {sourceError
                              ? ""
                              : `Record ${openSource} is not in this app.`}
                          </p>
                        )}
                      </div>
                    )}
                  {sourceError && (
                    <p className="as-note as-error-text" role="alert">
                      {sourceError}
                    </p>
                  )}
                  {canAct &&
                    message.actions.map((action, index) => {
                      const state = message.states[index] || "idle";
                      return (
                        <div className="as-card" key={index}>
                          <strong>{action.label}</strong>
                          <small>
                            {actionTitle(action)}
                            {action.op !== "run" &&
                              ": " +
                                actionFields(action)
                                  .map(
                                    ([key, value]) =>
                                      key + " = " + fieldText(value),
                                  )
                                  .join(", ")}
                          </small>
                          {state === "applied" ? (
                            <p className="as-done" role="status">
                              <Check size={14} aria-hidden="true" /> Applied.
                              The app updates in a few seconds.
                            </p>
                          ) : state === "skipped" ? (
                            <p className="as-note">Skipped.</p>
                          ) : (
                            <div className="as-card-actions">
                              <button
                                type="button"
                                className="as-btn as-primary"
                                disabled={state === "busy"}
                                onClick={() =>
                                  void apply(message.id, index, action)
                                }
                              >
                                {state === "busy" ? "Applying…" : "Apply"}
                              </button>
                              <button
                                type="button"
                                className="as-btn"
                                disabled={state === "busy"}
                                onClick={() =>
                                  setAction(message.id, index, "skipped")
                                }
                              >
                                Skip
                              </button>
                            </div>
                          )}
                          {state === "error" && (
                            <p className="as-error-text" role="alert">
                              {message.errors[index] ||
                                "Could not apply this change."}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  {message.receipt && (
                    <p className="as-receipt">
                      {message.receipt.model || "Nexus Auto"} ·{" "}
                      {message.receipt.tokens.toLocaleString()} tokens ·{" "}
                      {Math.max(1, Math.round(message.receipt.ms / 100) / 10)} s
                    </p>
                  )}
                </>
              )}
            </div>
          ),
        )}
      </div>
      {messages.length === 0 && suggestions.length > 0 && (
        <div className="as-suggestions" aria-label="Suggested questions">
          {suggestions.map((line) => (
            <button
              key={line}
              type="button"
              className="as-suggestion"
              disabled={thinking}
              onClick={() => void send(line)}
            >
              {line}
            </button>
          ))}
        </div>
      )}
      <form
        className="as-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
      >
        <label className="as-sr" htmlFor={"as-input-" + token.slice(0, 8)}>
          {askLabel}
        </label>
        <textarea
          id={"as-input-" + token.slice(0, 8)}
          ref={inputRef}
          value={input}
          maxLength={500}
          rows={2}
          placeholder="Ask a question about this app"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(input);
            }
          }}
        />
        {voice && (
          <VoiceMic
            endpoint={"/api/voice/" + token}
            label="Speak your question"
            disabled={thinking}
            onText={(text) => {
              const question = Array.from(text).slice(0, 500).join("");
              setInput(question);
              void send(question);
            }}
          />
        )}
        <button
          type="submit"
          className="as-send"
          disabled={thinking || !input.trim()}
          aria-label="Send question"
        >
          <Send size={16} aria-hidden="true" />
        </button>
      </form>
      <p className="as-note as-saved">
        This conversation is not saved. Reloading clears it.
      </p>
    </>
  );

  if (fullPage) {
    return (
      <main className="as-page" aria-label={title}>
        {body}
      </main>
    );
  }
  return (
    <aside
      className="as-panel"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose?.();
      }}
    >
      {body}
    </aside>
  );
}

export function AssistantLauncher({
  token,
  config,
  request,
  voice = false,
}: {
  token: string;
  config: AssistantPublic | AssistantConfig;
  request: Request;
  voice?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const title = config.name || "Ask this app";
  const close = () => {
    setOpen(false);
    window.setTimeout(() => buttonRef.current?.focus(), 0);
  };
  return (
    <>
      {open && (
        <AssistantPanel
          token={token}
          config={config}
          request={request}
          onClose={close}
          voice={voice}
        />
      )}
      <button
        ref={buttonRef}
        type="button"
        className="as-launcher"
        aria-label={open ? "Close " + title : "Open " + title}
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {open ? (
          <X size={20} aria-hidden="true" />
        ) : (
          <MessageCircle size={20} aria-hidden="true" />
        )}
        <span>{title}</span>
      </button>
    </>
  );
}
