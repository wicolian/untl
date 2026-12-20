import { Select } from "@/ui/Select";
import WorkerJournal from "./WorkerJournal";
import StandinSignals from "./StandinSignals";
import StandinCompare from "./StandinCompare";
import StandinShadow from "./StandinShadow";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  Copy,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { api } from "./api";
import "./standins.css";
import { parseLocalInput } from "./time";
import { randomId } from "./id";
import { copyText } from "./clipboard";
import { closeDialog, openDialog } from "./dialog";

type Standin = {
  id: string;
  name: string;
  gap: string;
  slot: string;
  deadline: number;
  goal: number;
  status: "active" | "retired";
  createdAt: number;
  closedAt: number | null;
  reason: string | null;
  score: {
    runs: number;
    matched: number;
    compared: number;
    costMicros: number;
    inputTokens: number;
    outputTokens: number;
  };
  revision: number;
  handback?: {
    createdAt: number;
    revision: number;
    queuedCancelled: number;
    claimsFenced: number;
    completedRuns: number;
  };
};
const actions = {
  create: "Create stand-in",
  events: "Record event",
  retire: "Hand back",
  restart: "Start a fresh run",
};
type Task =
  | { op: "create"; item?: never }
  | { op: Exclude<keyof typeof actions, "create">; item: Standin };
const path = "/api/standins";
const endpoint = (item: Standin, op: string) =>
  path + "/" + encodeURIComponent(item.id) + "/" + op;
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Couldn’t save. Please try again.";
function closure(item: Standin) {
  if (item.reason === "deadline") return "Deadline reached";
  if (item.reason === "goal") return "Run limit reached";
  if (item.reason === "manual" || item.reason === "handback")
    return "Handed back";
  if (item.reason === "webhook") return "Business event from webhook";
  if (item.reason === "recovery") return "Vendor reported recovery";
  return "Retired";
}
const runs = (n: number) => n.toLocaleString() + (n === 1 ? " run" : " runs");

function AgentApi({ item }: { item: Standin }) {
  const [feedback, setFeedback] = useState("");
  const url = location.origin + endpoint(item, "events");
  return (
    <details className="si-api">
      <summary>Event API reference</summary>
      <p>
        Send one event per completed run through the authenticated agent API.
        Use the same event ID when retrying a run.
      </p>
      <label>
        Stand-in ID
        <input readOnly value={item.id} onFocus={(e) => e.target.select()} />
      </label>
      <pre>{`POST ${url}
Content-Type: application/json`}</pre>
      <strong>Request body schema</strong>
      <pre>{`{
  "eventId": string,
  "summary": string,
  "outcome": string,
  "costMicros": integer,
  "inputTokens": integer,
  "outputTokens": integer,
  "matched"?: boolean
}`}</pre>
      <p>
        Cost is in millionths of a US dollar. Omit matched if you have no
        reference result.
      </p>
      <button
        className="u-link"
        onClick={async () => {
          try {
            if (!(await copyText(url))) throw new Error("copy failed");
            setFeedback("Copied");
          } catch {
            setFeedback("Select the endpoint above to copy it.");
          }
        }}
      >
        {feedback === "Copied" ? <Check size={15} /> : <Copy size={15} />} Copy
        endpoint
      </button>
      <span role="status">{feedback}</span>
    </details>
  );
}

type Observation = {
  eventId: string;
  createdAt: number;
  summary: string;
  outcome: string;
  matched?: boolean;
  corrected?: boolean;
  costMicros: number;
  inputTokens: number;
  outputTokens: number;
};
function RunLog({ item }: { item: Standin }) {
  const [events, setEvents] = useState<Observation[]>();
  const [error, fail] = useState("");
  const [open, toggle] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    fail("");
    api<{ items: Observation[] }>(endpoint(item, "events"))
      .then((r) => {
        if (current) setEvents(r.items);
      })
      .catch((e) => {
        if (current) fail(message(e));
      });
    return () => {
      current = false;
    };
  }, [item.id, item.score.runs, open]);
  return (
    <details className="si-api" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Run history ({item.score.runs})</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : !events ? (
        <p>Loading run history…</p>
      ) : (
        events.map((e) => (
          <div className="si-entry" key={e.eventId}>
            <strong>{e.summary}</strong>
            <p>{e.outcome}</p>
            <span>
              {date(e.createdAt)} · {usd.format(e.costMicros / 1000000)} ·{" "}
              {(e.inputTokens + e.outputTokens).toLocaleString()} tokens ·{" "}
              {e.matched === undefined
                ? "No comparison"
                : e.matched
                  ? "Matched"
                  : "Different"}
              {e.corrected === true ? " · Corrected" : ""}
            </span>
          </div>
        ))
      )}
    </details>
  );
}
function Score({ item }: { item: Standin }) {
  const { score, goal } = item;
  return (
    <>
      <dl className="si-score">
        <div>
          <dt>Runs</dt>
          <dd>
            {score.runs.toLocaleString()}
            {goal > 0 && <small> of {goal.toLocaleString()}</small>}
          </dd>
        </div>
        <div>
          <dt>Matches</dt>
          <dd>
            {score.compared ? (
              <>
                {score.matched.toLocaleString()}
                <small> of {score.compared.toLocaleString()} compared</small>
              </>
            ) : (
              <small>No comparisons</small>
            )}
          </dd>
        </div>
        <div>
          <dt>Total cost</dt>
          <dd>{usd.format(score.costMicros / 1_000_000)}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>{(score.inputTokens + score.outputTokens).toLocaleString()}</dd>
        </div>
      </dl>
      {goal > 0 && (
        <progress value={score.runs} max={goal} aria-label="Completed runs" />
      )}
      {score.runs > 0 && (
        <p className="si-caption">
          {score.inputTokens.toLocaleString()} input tokens and{" "}
          {score.outputTokens.toLocaleString()} output tokens.{" "}
          {Math.round((100 * score.compared) / score.runs)}% of runs compared.
        </p>
      )}
    </>
  );
}

function Editor({
  task,
  close,
  saved,
}: {
  task: Task;
  close: () => void;
  saved: (item: Standin | null) => void;
}) {
  const { op, item } = task;
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  const [eventId] = useState(() =>
    op === "events" ? randomId() : "",
  );
  const submit = actions[op];
  useEffect(() => {
    const d = ref.current!;
    openDialog(d);
    return () => closeDialog(d);
  }, []);
  async function send(data: FormData) {
    const read = (name: string) => String(data.get(name) ?? "").trim();
    const required = (name: string, label: string) => {
      const value = read(name);
      if (!value) throw Error("Enter " + label + ".");
      return value;
    };
    if (op === "retire") return api<Standin>(endpoint(item, op), {});
    if (op === "events") {
      const match = read("matched");
      const corrected = read("corrected");
      await api(endpoint(item, op), {
        eventId: required("eventId", "a unique event ID"),
        summary: required("summary", "a summary"),
        outcome: required("outcome", "an outcome"),
        costMicros: Math.round(Number(read("cost")) * 1_000_000),
        inputTokens: Number(read("inputTokens")),
        outputTokens: Number(read("outputTokens")),
        ...(match ? { matched: match === "yes" } : {}),
        ...(corrected ? { corrected: corrected === "yes" } : {}),
      });
      return null;
    }
    const deadline = parseLocalInput(read("deadline"));
    if (!Number.isFinite(deadline) || deadline <= Date.now())
      throw Error("Choose an end time in the future.");
    if (op === "restart") return api<Standin>(endpoint(item, op), { deadline });
    return api<Standin>(path, {
      name: required("name", "a name"),
      gap: required("gap", "the work to cover"),
      slot: required("slot", "a slot"),
      deadline,
      goal: Number(read("goal")),
    });
  }
  return (
    <dialog
      className="u-dialog si-dialog"
      ref={ref}
      aria-labelledby="si-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <button
        className="u-icon u-close"
        aria-label="Close"
        disabled={busy}
        onClick={close}
      >
        <X size={18} />
      </button>
      <h2 id="si-title">{op === "retire" ? "Hand back this job?" : submit}</h2>
      <form
        aria-busy={busy}
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const data = new FormData(e.currentTarget);
          working(true);
          fail("");
          try {
            saved(await send(data));
          } catch (e) {
            fail(message(e));
            working(false);
          }
        }}
      >
        {item && <strong>{item.name}</strong>}
        {op === "create" && (
          <>
            <label>
              Name
              <input
                name="name"
                required
                autoFocus
                placeholder="Pull request review"
              />
            </label>
            <label>
              Work to cover
              <textarea
                name="gap"
                rows={3}
                required
                placeholder="What should your agent handle while the usual tool is unavailable?"
              />
            </label>
            <label>
              Slot
              <input
                name="slot"
                required
                placeholder="github:org/repo:review"
              />
              <small>
                Identify one job in your workflow. The slot alone doesn’t
                connect a service.
              </small>
            </label>
          </>
        )}
        {op === "restart" && (
          <p>
            Reuse the same job and slot with a new deadline and a fresh
            scorecard.
            {item.goal > 0 &&
              ` This run will also stop after ${runs(item.goal)}.`}
          </p>
        )}
        {op === "retire" && (
          <p>
            Untl will stop accepting events for <code>{item.slot}</code>. Switch
            your workflow back to its usual tool separately.
          </p>
        )}
        {(op === "create" || op === "restart") && (
          <label>
            End time
            <input type="datetime-local" required name="deadline" />
            <small>
              Local time in {Intl.DateTimeFormat().resolvedOptions().timeZone}
            </small>
          </label>
        )}
        {op === "create" && (
          <label>
            Stop after <small>(optional)</small>
            <input
              type="number"
              min={1}
              step={1}
              name="goal"
              placeholder="Number of completed runs"
            />
            <small>
              The first limit reached ends the job. You can also hand it back
              early.
            </small>
          </label>
        )}
        {op === "events" && (
          <>
            <label>
              Work completed
              <textarea name="summary" required rows={2} autoFocus />
            </label>
            <label>
              Outcome
              <textarea name="outcome" required rows={2} />
            </label>
            <label>
              Compared with the usual tool
              <Select name="matched">
                <option value="">Not compared</option>
                <option value="yes">Matched</option>
                <option value="no">Different</option>
              </Select>
            </label>
            <label>
              Corrected by a person
              <Select name="corrected">
                <option value="">Not marked</option>
                <option value="yes">Corrected</option>
                <option value="no">No correction needed</option>
              </Select>
            </label>
            <div className="si-fields">
              <label>
                Cost (USD)
                <input
                  type="number"
                  name="cost"
                  min="0"
                  step="0.000001"
                  defaultValue="0"
                />
              </label>
              <label>
                Input tokens
                <input
                  type="number"
                  name="inputTokens"
                  min="0"
                  step="1"
                  defaultValue="0"
                />
              </label>
              <label>
                Output tokens
                <input
                  type="number"
                  name="outputTokens"
                  min="0"
                  step="1"
                  defaultValue="0"
                />
              </label>
            </div>
            <label>
              Event ID
              <input name="eventId" required defaultValue={eventId} />
              <small>
                Use an existing run ID or keep the generated one. Record each
                run once.
              </small>
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button
            type="button"
            className="u-link"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          <button className="u-primary" disabled={busy}>
            {busy ? "Saving…" : submit}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export default function Standins() {
  const [items, setItems] = useState<Standin[]>();
  const [selected, select] = useState<string | null>(null);
  const [task, edit] = useState<Task | null>(null);
  const [error, fail] = useState("");
  const [busy, work] = useState(false);
  const [notice, report] = useState("");
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    work(true);
    try {
      const result = await api<{ items: Standin[] }>(path);
      if (request === latest.current) {
        setItems(result.items);
        fail("");
      }
    } catch (e) {
      if (request === latest.current) fail(message(e));
    } finally {
      if (request === latest.current) work(false);
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load]);
  const active = items?.filter((i) => i.status === "active") ?? [];
  const nearest = Math.min(...active.map((i) => i.deadline));
  useEffect(() => {
    if (!Number.isFinite(nearest) || task) return;
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = setInterval(refresh, 30_000);
    const remaining = nearest - Date.now();
    const deadline =
      remaining > 0 && remaining < 2_147_483_000
        ? setTimeout(refresh, remaining + 200)
        : undefined;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [nearest, load, task]);
  function saved(item: Standin | null) {
    if (!task) return;
    edit(null);
    report(
      {
        create: "Stand-in created. Connect your agent or record an event.",
        events: "Event recorded.",
        restart: "Fresh run started.",
        retire: "Job handed back.",
      }[task.op],
    );
    if (item) {
      ++latest.current;
      work(false);
      fail("");
      setItems((list) => [
        item,
        ...(list ?? []).filter((i) => i.id !== item.id),
      ]);
      select(item.id);
    }
    void load();
  }
  const start = (
    <button
      className="u-primary"
      onClick={() => {
        report("");
        edit({ op: "create" });
      }}
    >
      <Plus size={17} /> Create stand-in
    </button>
  );
  return (
    <section className="si">
      <header>
        <div>
          <h1>Stand-ins</h1>
          <p>Cover a job until its usual tool is back.</p>
        </div>
        {!!items?.length && start}
      </header>
      {error && (
        <div role="alert" className="error">
          {error}{" "}
          <button className="u-link" onClick={load} disabled={busy}>
            Retry
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="si-notice">
          {notice}
        </p>
      )}
      {!items && !error && <p role="status">Loading stand-ins…</p>}
      {items?.length === 0 && (
        <div className="si-empty">
          <span className="signature">
            <ArrowRightLeft size={24} />
          </span>
          <h2>Keep a workflow moving</h2>
          <p>
            A stand-in tracks work your agent does while another tool is
            unavailable. Choose a deadline, then connect your agent through the
            API or record runs by hand.
          </p>
          {start}
        </div>
      )}
      {!!items?.length && (
        <>
          <div className="si-count">
            <span>
              {active.length} active, {items.length - active.length} retired
            </span>
            <button
              className="u-icon"
              aria-label="Refresh stand-ins"
              disabled={busy}
              onClick={load}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {[...active, ...items.filter((i) => i.status !== "active")].map(
            (item) => {
              const live = item.status === "active",
                open = selected === item.id;
              return (
                <article key={item.id}>
                  <button
                    className="si-row"
                    aria-expanded={open}
                    onClick={() => select(open ? null : item.id)}
                  >
                    <span>
                      <strong>{item.name}</strong>
                      <code>{item.slot}</code>
                    </span>
                    <span className={"tag " + (live ? "live" : "closed")}>
                      {live ? "Active" : "Retired"}
                    </span>
                    <span className="si-time">
                      {live ? "Ends" : "Ended"}{" "}
                      {date(item.closedAt ?? item.deadline)}
                    </span>
                    <ChevronDown size={16} aria-hidden />
                  </button>
                  {open && (
                    <div className="si-body">
                      <p>{item.gap}</p>
                      <p className="si-caption">
                        {item.closedAt ? closure(item) + ". " : ""}
                        Started {date(item.createdAt)}.
                      </p>
                      <Score item={item} />
                      {item.handback && (
                        <p className="si-caption si-receipt">
                          <strong>Handback receipt</strong> ·{" "}
                          {date(item.handback.createdAt)}:{" "}
                          {item.handback.queuedCancelled} queued{" "}
                          {item.handback.queuedCancelled === 1
                            ? "item"
                            : "items"}{" "}
                          cancelled, {item.handback.claimsFenced} active{" "}
                          {item.handback.claimsFenced === 1
                            ? "claim"
                            : "claims"}{" "}
                          fenced, {item.handback.completedRuns} completed{" "}
                          {item.handback.completedRuns === 1 ? "run" : "runs"}.
                          Late writes are refused.
                        </p>
                      )}
                      {live && !item.score.runs && (
                        <p className="si-caption">
                          Your scorecard updates when you record a run.
                        </p>
                      )}
                      <div className="si-actions">
                        {live ? (
                          <>
                            <button
                              className="u-primary"
                              onClick={() => edit({ op: "events", item })}
                            >
                              Record event
                            </button>
                            <button
                              className="u-link"
                              onClick={() => edit({ op: "retire", item })}
                            >
                              <ArrowRightLeft size={15} /> Hand back
                            </button>
                          </>
                        ) : (
                          <button
                            className="u-link"
                            onClick={() => edit({ op: "restart", item })}
                          >
                            Start a fresh run
                          </button>
                        )}
                      </div>
                      <WorkerJournal key={item.status} standin={item} />
                      <StandinSignals item={item} refresh={load} />
                      {item.score.runs > 0 && <StandinCompare item={item} />}
                      {item.score.compared > 0 && <StandinShadow item={item} />}
                      {item.score.runs > 0 && <RunLog item={item} />}
                      {live && <AgentApi item={item} />}
                    </div>
                  )}
                </article>
              );
            },
          )}
        </>
      )}
      {task && <Editor task={task} saved={saved} close={() => edit(null)} />}
    </section>
  );
}
