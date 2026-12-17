import { useMemo, useState } from "react";
import { CalendarClock } from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import type { AppSummary, JobPlan } from "./v2types";
import "./plans.css";

const DAY = 86_400_000;
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const local = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
const key = (title: string) => title.trim().toLowerCase();

function scopeText(scope: JobPlan["scope"]) {
  const fields = (scope?.selection ?? []).reduce(
    (total, item) => total + (item.fields?.length ?? 0),
    0,
  );
  const people = scope?.accessPlan?.assignments?.length ?? 0;
  const parts = [people ? plural(people, "person", "people") : "shared link"];
  if (fields) parts.push(plural(fields, "field"));
  return parts.join(", ");
}

export default function Recurring({
  apps,
  plans,
  open,
  again,
  refresh,
}: {
  apps: AppSummary[];
  plans: JobPlan[];
  open: (id: string) => void;
  again: (id: string) => Promise<void>;
  refresh: () => Promise<void> | void;
}) {
  const suggestion = useMemo(() => {
    const groups = new Map<string, AppSummary[]>();
    for (const app of apps) {
      if (app.closedAt == null) continue;
      const id = key(app.title);
      if (!id) continue;
      groups.set(id, [...(groups.get(id) ?? []), app]);
    }
    let best: {
      id: string;
      title: string;
      count: number;
      days: number;
      latest: AppSummary;
    } | null = null;
    for (const [id, group] of groups) {
      if (group.length < 2) continue;
      if (
        plans.some(
          (plan) =>
            plan.status !== "cancelled" &&
            plan.status !== "done" &&
            key(plan.title) === id,
        )
      ) {
        continue;
      }
      const sorted = [...group].sort(
        (a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0),
      );
      let gap = 0;
      for (let i = 1; i < sorted.length; i++) {
        gap += (sorted[i].closedAt ?? 0) - (sorted[i - 1].closedAt ?? 0);
      }
      const days = Math.min(
        365,
        Math.max(1, Math.round(gap / (sorted.length - 1) / DAY)),
      );
      if (!best || sorted[sorted.length - 1].closedAt! > best.latest.closedAt!) {
        best = {
          id,
          title: sorted[sorted.length - 1].title,
          count: sorted.length,
          days,
          latest: sorted[sorted.length - 1],
        };
      }
    }
    return best;
  }, [apps, plans]);

  const active = plans.filter(
    (plan) => plan.status === "planned" || plan.status === "ready",
  );
  const [planning, setPlanning] = useState(false);
  const [next, setNext] = useState("");
  const [limit, setLimit] = useState("3");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  if (!suggestion && !active.length) return null;

  async function save() {
    if (!suggestion || busy) return;
    setBusy("save");
    setError("");
    try {
      await api("/api/plans", {
        appId: suggestion.latest.id,
        nextAt: +new Date(next),
        intervalDays: suggestion.days,
        limit: Number(limit),
      });
      setPlanning(false);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function act(id: string, action: "cancel" | "advance") {
    if (busy) return;
    setBusy(id + action);
    setError("");
    try {
      await api(`/api/plans/${id}/${action}`, {});
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function runAgain(plan: JobPlan) {
    if (busy) return;
    setBusy("run" + plan.id);
    setError("");
    try {
      await act(plan.id, "advance");
      await again(plan.appId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="recurring" aria-label="Recurring jobs">
      {active.map((plan) => (
        <div className="recurring-plan" key={plan.id}>
          <div className="recurring-plan-main">
            <button
              type="button"
              className="recurring-title"
              onClick={() => open(plan.appId)}
            >
              {plan.title}
            </button>
            <small>
              {plan.status === "ready"
                ? "Ready to run"
                : "Next " + date(plan.nextAt)}{" "}
              · {plural(plan.remaining, "run")} left · {scopeText(plan.scope)}
            </small>
          </div>
          <span
            className={"tag " + (plan.status === "ready" ? "live" : "planned")}
          >
            {plan.status === "ready" ? "Ready" : "Planned"}
          </span>
          <div className="recurring-actions">
            {plan.status === "ready" && (
              <button
                type="button"
                className="studio-tool"
                disabled={!!busy}
                onClick={() => void runAgain(plan)}
              >
                Run again
              </button>
            )}
            {plan.status === "ready" && (
              <button
                type="button"
                className="u-link"
                disabled={!!busy}
                onClick={() => void act(plan.id, "advance")}
              >
                Done
              </button>
            )}
            <button
              type="button"
              className="u-link"
              disabled={!!busy}
              onClick={() => void act(plan.id, "cancel")}
            >
              Cancel
            </button>
          </div>
        </div>
      ))}
      {suggestion && !planning && (
        <p className="recurring-line">
          <CalendarClock size={14} aria-hidden="true" />
          <span>
            You ran this {suggestion.count} times, about every{" "}
            {suggestion.days === 1 ? "day" : suggestion.days + " days"}. Plan
            the next one?
          </span>
          <button
            type="button"
            className="u-link"
            onClick={() => {
              setNext(local(Date.now() + suggestion.days * DAY));
              setLimit("3");
              setError("");
              setPlanning(true);
            }}
          >
            Plan the next one
          </button>
        </p>
      )}
      {suggestion && planning && (
        <div className="recurring-form">
          <strong>{suggestion.title}</strong>
          <label>
            Next date
            <input
              type="datetime-local"
              value={next}
              onChange={(event) => setNext(event.target.value)}
            />
          </label>
          <label>
            Limit
            <input
              type="number"
              min={1}
              max={52}
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
            />
          </label>
          <div className="recurring-actions">
            <button
              type="button"
              className="u-primary"
              disabled={!!busy || !next || !limit}
              onClick={() => void save()}
            >
              {busy === "save" ? "Saving…" : "Save plan"}
            </button>
            <button
              type="button"
              className="u-link"
              disabled={!!busy}
              onClick={() => setPlanning(false)}
            >
              Cancel
            </button>
          </div>
          <p className="recurring-note">
            This plan never starts a run by itself. On the date it shows as
            ready here.
          </p>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!suggestion && active.length > 0 && (
        <p className="recurring-note">
          Run a job at least twice to plan another. Plans only show as ready;
          you decide when to run.
        </p>
      )}
    </section>
  );
}
