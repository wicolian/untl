import { useState, useEffect, useCallback, useRef } from "react";
import {
  Check,
  ChevronRight,
  Clock3,
  ListChecks,
  Plus,
  RefreshCw,
} from "lucide-react";
import { api } from "./api";
import "./journal.css";

type Fact = {
  kind:
    | "plan"
    | "usage"
    | "verified"
    | "failed"
    | "awaiting_sheet"
    | "sheet_receipt";
  digest: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costMicros?: number;
};
type Activity = { eventId: string; createdAt: number; attempt: number };
type Entry = Activity & { fact: Fact; sequence: number };
type Attempt = Activity & { worker: string; expiresAt: number };
type Work = {
  eventId: string;
  context: {
    status: "ready" | "claimed" | "waiting" | "completed" | "cancelled";
    phase:
      | "plan"
      | "verify"
      | "revise"
      | "reconcile"
      | "complete"
      | "completed"
      | "cancelled";
    attempt: number;
    inputDigest: string;
    revision: number;
    expiresAt: number | null;
    facts: {
      sequence: number;
      plans: number;
      usageCount: number;
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
    };
  };
};
type Journal = { items: Work[]; attempts: Attempt[]; facts: Entry[] };
const phase = {
  plan: "Plan the work",
  verify: "Verify the current plan",
  revise: "Revise the plan after a failed check",
  reconcile: "Waiting for a verified Sheets delivery",
  complete: "Record the final result",
  completed: "Completed",
  cancelled: "No further work",
};
const status = {
  ready: "Queued",
  claimed: "In progress",
  waiting: "On hold",
  completed: "Completed",
  cancelled: "Cancelled",
};
const titles = {
  plan: "Plan recorded",
  usage: "Model call",
  verified: "Check passed",
  failed: "Check failed",
  awaiting_sheet: "Waiting for Sheets",
  sheet_receipt: "Delivery verified",
};
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
const dollars = (micros: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  }).format(micros / 1e6);

function Item({ item, journal }: { item: Work; journal: Journal }) {
  const { context: c, eventId } = item;
  const attempts = journal.attempts.filter((e) => e.eventId === eventId);
  const facts = journal.facts.filter((e) => e.eventId === eventId);
  const next =
    c.status === "claimed" && c.expiresAt
      ? "Claim ends " + when(c.expiresAt)
      : c.status === "ready" && c.attempt
        ? "Ready to resume"
        : null;
  return (
    <details className="wj-item">
      <summary>
        <ChevronRight size={15} />
        <strong>{eventId}</strong>
        <span data-state={c.status}>{status[c.status]}</span>
      </summary>
      <div className="wj-content">
        {c.status !== "completed" && c.status !== "cancelled" && (
          <p className="wj-hint">
            {c.facts.sequence
              ? phase[c.phase]
              : c.status === "claimed"
                ? "Waiting for a result or the first checkpoint."
                : "Waiting for a worker to claim this task."}
            {next && <small>{next}</small>}
          </p>
        )}
        {c.status === "waiting" && (
          <p>
            Open the closed app’s Sheets export and verify the same delivery.
            The run stays reserved until Untl confirms it or the stand-in ends.
          </p>
        )}
        {c.facts.usageCount > 0 && (
          <p>
            {c.facts.usageCount} model{" "}
            {c.facts.usageCount === 1 ? "call" : "calls"} ·{" "}
            {(c.facts.inputTokens + c.facts.outputTokens).toLocaleString()}{" "}
            tokens · {dollars(c.facts.costMicros)}
          </p>
        )}
        <ol>
          {attempts.map((a) => (
            <li key={a.attempt}>
              <div className="wj-title">
                <span>
                  Attempt {a.attempt} · {a.worker}
                </span>
                <time dateTime={new Date(a.createdAt).toISOString()}>
                  {when(a.createdAt)}
                </time>
              </div>
              {facts
                .filter((f) => f.attempt === a.attempt)
                .reverse()
                .map((e) => (
                  <details key={e.sequence} className="wj-fact">
                    <summary>
                      {e.fact.kind === "verified" ||
                      e.fact.kind === "sheet_receipt" ? (
                        <Check size={15} />
                      ) : (
                        <Clock3 size={14} />
                      )}
                      <span>
                        {titles[e.fact.kind]}
                        {e.fact.model ? " · " + e.fact.model : ""}
                      </span>
                      <time>{when(e.createdAt)}</time>
                    </summary>
                    {e.fact.kind === "usage" && (
                      <p>
                        {e.fact.inputTokens} in · {e.fact.outputTokens} out ·{" "}
                        {dollars(e.fact.costMicros ?? 0)}
                      </p>
                    )}
                    <small>Evidence fingerprint</small>
                    <code>{e.fact.digest}</code>
                  </details>
                ))}
            </li>
          ))}
        </ol>
        <details className="wj-id">
          <summary>Input fingerprint · Revision {c.revision}</summary>
          <code>{c.inputDigest}</code>
        </details>
      </div>
    </details>
  );
}

export default function WorkerJournal({
  standin,
}: {
  standin: { id: string; status: string };
}) {
  const { id } = standin;
  const live = standin.status === "active";
  const generation = useRef(0);
  const submitting = useRef(false);
  const [journal, show] = useState<Journal>();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, edit] = useState(false);
  const [key, identify] = useState("");
  const [instruction, write] = useState("");
  const path = "/api/standins/" + id;
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setBusy(true);
    try {
      const value = await api<Journal>(path + "/journal");
      if (request === generation.current) {
        show(value);
        fail("");
      }
    } catch (e) {
      if (request === generation.current) fail((e as Error).message);
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, [path]);
  useEffect(() => {
    // Follow the parent list's deadline, focus and 30-second refreshes.
    // Edits stay local while new attempts replace the previous snapshot.
    if (!submitting.current) void refresh();
  }, [refresh, standin]);
  async function enqueue() {
    if (
      !live ||
      busy ||
      submitting.current ||
      !key.trim() ||
      !instruction.trim()
    )
      return;
    submitting.current = true;
    setBusy(true);
    fail("");
    try {
      await api(path + "/inbox", {
        eventId: key.trim(),
        instruction: instruction.trim(),
      });
      edit(false);
      identify("");
      write("");
      await refresh();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="wj" aria-label="Worker activity">
      <div className="wj-bar">
        <h3>
          <ListChecks size={17} />
          Worker activity
        </h3>
        <button
          className="u-icon"
          aria-label="Refresh worker activity"
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </button>
        {live && !editing && (
          <button className="wj-add" onClick={() => edit(true)} disabled={busy}>
            <Plus size={15} />
            Queue task
          </button>
        )}
      </div>
      {editing && live && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enqueue();
          }}
        >
          <label>
            Event ID
            <input
              placeholder="e.g. supplier-review-42"
              required
              maxLength={256}
              value={key}
              onChange={(e) => identify(e.target.value)}
            />
          </label>
          <label>
            Task
            <textarea
              required
              rows={3}
              maxLength={2000}
              value={instruction}
              placeholder="Describe what a connected worker should check"
              onChange={(e) => write(e.target.value)}
            />
          </label>
          <p>
            Use the same event ID for retries. Connected workers can read
            instructions. Leave out credentials and private records.
          </p>
          <div className="wj-bar">
            <button
              className="u-link"
              type="button"
              disabled={busy}
              onClick={() => {
                edit(false);
                fail("");
              }}
            >
              Cancel
            </button>
            <button
              className="u-primary"
              disabled={busy || !key.trim() || !instruction.trim()}
            >
              Add to queue
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {!journal && !error && <p role="status">Loading activity…</p>}
      {journal && !journal.items.length && !editing && (
        <p>
          {live
            ? "Queue a task for a connected agent. Attempts and checks will appear here."
            : "This stand-in had no queued work."}
        </p>
      )}
      {journal?.items.map((item) => (
        <Item key={item.eventId} item={item} journal={journal} />
      ))}
      {journal &&
        [journal.items, journal.facts, journal.attempts].some(
          (a) => a.length >= 100,
        ) && <small>Showing the latest 100 items in each category.</small>}
    </section>
  );
}
