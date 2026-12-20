import { useEffect, useState, type FormEvent } from "react";
import { HttpAgent } from "@ag-ui/client";
import {
  CopilotChat,
  CopilotKitProvider,
  useAgent,
  useInterrupt,
} from "@copilotkit/react-core/v2";
import { untlFetch } from "./untlFetch";
import "./app.css";

declare const __UNTL_HAS_COOKIE__: boolean;
declare const __UNTL_URL__: string;

type Step = { id: string; name: string; state: "running" | "done"; detail?: string };
type Saved = {
  project: string;
  version?: { n?: number };
  title?: string;
  summary?: string;
  answer?: string;
};

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `Sign in failed (${response.status})`);
      }
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="signin" onSubmit={submit}>
      <h1>Untl over AG-UI</h1>
      <p>Sign in to the Untl server at {__UNTL_URL__}. The session cookie stays on this origin.</p>
      <label>
        Email
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required autoComplete="username" />
      </label>
      <label>
        Password
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required autoComplete="current-password" />
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? "Signing in..." : "Sign in"}</button>
    </form>
  );
}

function InterruptCard(props: {
  interrupt: {
    id: string;
    reason: string;
    message?: string;
    metadata?: { tool?: string; args?: Record<string, unknown> };
  };
  resolve: (payload: unknown) => Promise<unknown>;
  cancel: () => Promise<unknown>;
}) {
  const { interrupt, resolve, cancel } = props;
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="interrupt" data-testid="interrupt-card">
      <div className="eyebrow">Untl asks ({interrupt.reason})</div>
      <p>{interrupt.message || "Untl needs an answer before building."}</p>
      {interrupt.reason === "ask_data" && (
        <div className="row">
          <button disabled={busy} onClick={() => act(() => resolve({ kind: "data", via: "sample", name: "Sample data" }))}>
            Use sample data
          </button>
          <button disabled={busy} className="ghost" onClick={() => act(() => resolve({ kind: "data", via: "skip" }))}>
            Skip data
          </button>
        </div>
      )}
      {interrupt.reason === "ask_intent" && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => resolve(answer.trim() ? { kind: "intent", answer } : { kind: "intent", skip: true }));
          }}
        >
          <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" />
          <button disabled={busy} type="submit">Send answer</button>
          <button disabled={busy} className="ghost" type="button" onClick={() => act(() => resolve({ kind: "intent", skip: true }))}>
            Skip
          </button>
        </form>
      )}
      {interrupt.reason === "ask_key" && (
        <div className="row">
          <button disabled={busy} onClick={() => act(() => resolve({ kind: "key", nexus: true }))}>Use Nexus Auto</button>
          <button disabled={busy} className="ghost" onClick={() => act(() => cancel())}>Cancel</button>
        </div>
      )}
      {!["ask_data", "ask_intent", "ask_key"].includes(interrupt.reason) && (
        <button disabled={busy} onClick={() => act(() => resolve({ answer: "ok" }))}>Continue</button>
      )}
    </div>
  );
}

function Workspace() {
  const { agent } = useAgent({ agentId: "untl" });
  const [status, setStatus] = useState<"idle" | "running" | "waiting" | "done" | "cancelled" | "error">("idle");
  const [steps, setSteps] = useState<Step[]>([]);
  const [thinking, setThinking] = useState("");
  const [phase, setPhase] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const subscription = agent.subscribe({
      onRunStartedEvent: () => {
        setStatus("running");
        setSteps([]);
        setThinking("");
        setError("");
      },
      onStateSnapshotEvent: ({ event }) => {
        const snapshot = event.snapshot as { phase?: string; project?: string } | undefined;
        if (snapshot?.phase) setPhase(String(snapshot.phase));
      },
      onStateDeltaEvent: ({ event }) => {
        for (const op of (event.delta || []) as { path?: string; value?: unknown }[]) {
          if (op.path === "/phase" && op.value) setPhase(String(op.value));
        }
      },
      onReasoningMessageStartEvent: () => setThinking(""),
      onReasoningMessageContentEvent: ({ event }) => setThinking((text) => text + event.delta),
      onReasoningMessageEndEvent: () => setThinking(""),
      onToolCallStartEvent: ({ event }) => {
        setSteps((list) => [...list, { id: event.toolCallId, name: event.toolCallName, state: "running" }]);
      },
      onToolCallResultEvent: ({ event }) => {
        let detail = event.content;
        try {
          const parsed = JSON.parse(event.content);
          const bits = [parsed.state, parsed.ms != null ? `${parsed.ms} ms` : "", parsed.detail]
            .filter(Boolean)
            .join(" / ");
          if (bits) detail = bits;
        } catch {
          // keep raw content
        }
        setSteps((list) =>
          list.map((step) => (step.id === event.toolCallId ? { ...step, state: "done", detail } : step)),
        );
      },
      onRunFinishedEvent: ({ outcome, interrupts, result, event }) => {
        if (outcome === "interrupt") {
          setStatus("waiting");
          return;
        }
        if (outcome === "cancelled") {
          setStatus("cancelled");
          return;
        }
        setStatus("done");
        const final = (result ?? event.result) as Saved | undefined;
        if (final?.project) {
          setSaved(final);
          // The next turn changes the same app: the project id is the thread id.
          agent.threadId = final.project;
          agent.state = { ...agent.state, project: final.project };
        }
      },
      onRunErrorEvent: ({ event }) => {
        setStatus("error");
        setError(event.message || "Run failed");
      },
    });
    return () => subscription.unsubscribe();
  }, [agent]);

  const interruptCard = useInterrupt({
    agentId: "untl",
    renderInChat: false,
    render: (props) => (
      <InterruptCard
        interrupt={props.interrupt as Parameters<typeof InterruptCard>[0]["interrupt"]}
        resolve={props.resolve}
        cancel={props.cancel}
      />
    ),
  });

  return (
    <div className="layout">
      <section className="chat-pane">
        <header className="pane-head">
          <strong>CopilotChat</strong>
          <span className="muted">AG-UI 1.0 to {__UNTL_URL__}</span>
        </header>
        <div className="chat-box">
          <CopilotChat agentId="untl" />
        </div>
      </section>
      <section className="run-pane">
        <header className="pane-head">
          <strong>Untl run</strong>
          <span className={`pill ${status}`}>{status}</span>
        </header>
        {interruptCard}
        <div className="card">
          <div className="eyebrow">Phase</div>
          <div className="mono">{phase || "waiting for a prompt"}</div>
        </div>
        {thinking && (
          <div className="card">
            <div className="eyebrow">Thinking</div>
            <div className="thinking">{thinking}</div>
          </div>
        )}
        <div className="card saved" data-testid="saved-version">
          <div className="eyebrow">Saved version</div>
          {saved ? (
            <>
              <div className="saved-title">{saved.title || "Untitled app"}</div>
              <div className="mono">
                project {saved.project}
                {saved.version?.n != null ? ` / version ${saved.version.n}` : ""}
              </div>
              {saved.summary && <p>{saved.summary}</p>}
              {saved.answer && <p>{saved.answer}</p>}
            </>
          ) : (
            <div className="muted">The saved project and version appear when the run finishes.</div>
          )}
        </div>
        <div className="card">
          <div className="eyebrow">Tool steps</div>
          {steps.length === 0 ? (
            <div className="muted">No steps yet.</div>
          ) : (
            <ul className="steps">
              {steps.map((step) => (
                <li key={step.id} className={step.state}>
                  <span className="dot" />
                  <span className="mono">{step.name}</span>
                  {step.detail && <span className="muted"> {step.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        {error && <div className="card error">{error}</div>}
      </section>
    </div>
  );
}

export default function App() {
  const [signedIn, setSignedIn] = useState(__UNTL_HAS_COOKIE__);
  const [agent] = useState(() => {
    const instance = new HttpAgent({ url: "/api/agui/run", fetch: untlFetch });
    instance.threadId = "new";
    instance.state = { selection: [] };
    return instance;
  });

  if (!signedIn) return <SignIn onSignedIn={() => setSignedIn(true)} />;

  return (
    <CopilotKitProvider agentId="untl" agents__unsafe_dev_only={{ untl: agent }} enableInspector={false}>
      <Workspace />
    </CopilotKitProvider>
  );
}
