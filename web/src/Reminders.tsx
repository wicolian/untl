import { Select } from "@/ui/Select";
import { useCallback, useEffect, useState } from "react";
import type { Run } from "./types";
import { api, ApiError } from "./api";
import { Bell, Copy } from "lucide-react";
import "./reminders.css";
import { copyText } from "./clipboard";

type Person = {
  token: string;
  name: string;
  done: number;
  total: number;
  finished: boolean;
  consent: boolean | null;
  sent: number;
  pending: boolean;
  fallback: boolean;
  message: string;
};

type Plan = {
  quietStart: number;
  quietEnd: number;
  maxPerPerson: number;
  fallbackToken: string | null;
};

type Data = {
  plan: Plan | null;
  guests: Person[];
  quietNow: boolean;
  reminders: number;
  delivered: number;
  created?: number;
};

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00 UTC`;

export function Reminders({ run }: { run: Run }) {
  const [data, setData] = useState<Data | null>(null);
  const [quietStart, setQuietStart] = useState(21);
  const [quietEnd, setQuietEnd] = useState(8);
  const [maxPer, setMaxPer] = useState(1);
  const [fallback, setFallback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api<Data>(`/api/runs/${run.id}/reminders`);
      setData(next);
      if (next.plan && !seeded) {
        setQuietStart(next.plan.quietStart);
        setQuietEnd(next.plan.quietEnd);
        setMaxPer(next.plan.maxPerPerson);
        setFallback(next.plan.fallbackToken ?? "");
        setSeeded(true);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setHidden(true);
        return;
      }
      setError(e instanceof Error ? e.message : "Could not load reminders.");
    }
  }, [run.id, seeded]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (
    path: string,
    body: unknown,
    after?: (next: Data) => void,
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const next = await api<Data>(path, body);
      if (after) after(next);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  };

  const savePlan = (e: React.FormEvent) => {
    e.preventDefault();
    void runAction(
      `/api/runs/${run.id}/reminders/plan`,
      {
        quietStart,
        quietEnd,
        maxPerPerson: maxPer,
        fallbackToken: fallback || null,
      },
      () => setNote("Reminder rules saved."),
    );
  };

  const send = () =>
    runAction(`/api/runs/${run.id}/reminders/send`, {}, (next) =>
      setNote(
        next.created
          ? `${next.created} ${next.created === 1 ? "reminder" : "reminders"} queued for the people who agreed.`
          : "No reminder was queued. People need to agree on their own page, and a limit or quiet hours may apply.",
      ),
    );

  const stop = () =>
    runAction(`/api/runs/${run.id}/reminders/stop`, {}, () => {
      setFallback("");
      setNote("Reminders stopped and rules removed.");
    });

  const copy = async (g: Person) => {
    const text = `${g.message} ${window.location.origin}/g/${g.token}`;
    try {
      if (!(await copyText(text))) throw new Error("copy failed");
      setCopied(g.token);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setError("Could not copy. Select the message text yourself.");
    }
  };

  if (hidden || !data) return null;

  return (
    <section className="rem-panel" aria-labelledby="rem-title">
      <div className="rem-head">
        <h2 id="rem-title">
          <Bell size={15} aria-hidden="true" /> Reminders
        </h2>
        <p>
          Reminders appear only on the person's own Untl page, after they
          agree. Nothing is sent by email or message. Reminders stop when the
          person finishes, opts out, reaches the limit or the run closes. The
          same reminder is never shown twice.
        </p>
      </div>
      <form className="rem-form" onSubmit={savePlan}>
        <label className="rem-field">
          <span>Quiet hours start</span>
          <Select
            value={quietStart}
            onValueChange={(nextValue) => setQuietStart(Number(nextValue))}
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {hourLabel(h)}
              </option>
            ))}
          </Select>
        </label>
        <label className="rem-field">
          <span>Quiet hours end</span>
          <Select
            value={quietEnd}
            onValueChange={(nextValue) => setQuietEnd(Number(nextValue))}
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {hourLabel(h)}
              </option>
            ))}
          </Select>
        </label>
        <label className="rem-field">
          <span>Limit per person</span>
          <Select
            value={maxPer}
            onValueChange={(nextValue) => setMaxPer(Number(nextValue))}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </label>
        <label className="rem-field">
          <span>Fallback person</span>
          <Select
            value={fallback}
            onValueChange={(nextValue) => setFallback(nextValue)}
          >
            <option value="">None</option>
            {data.guests.map((g) => (
              <option key={g.token} value={g.token}>
                {g.name}
              </option>
            ))}
          </Select>
        </label>
        <div className="rem-actions">
          <button
            type="submit"
            className="rm-btn rm-btn-sm"
            disabled={busy}
          >
            {data.plan ? "Save rules" : "Save reminder rules"}
          </button>
          <button
            type="button"
            className="rm-btn rm-btn-primary rm-btn-sm"
            onClick={() => void send()}
            disabled={busy || !data.plan}
          >
            Send reminder
          </button>
          {data.plan && (
            <button
              type="button"
              className="rm-btn rm-btn-ghost rm-btn-sm"
              onClick={() => void stop()}
              disabled={busy}
            >
              Stop reminders
            </button>
          )}
        </div>
        {data.plan && (
          <p className="rem-hint">
            {data.quietNow
              ? "Quiet hours are active now, so reminders wait until they end."
              : "Quiet hours are not active now."}{" "}
            {data.reminders} waiting · {data.delivered} shown.
          </p>
        )}
        {note && (
          <p className="rem-note" role="status">
            {note}
          </p>
        )}
        {error && (
          <p className="rem-error" role="alert">
            {error}
          </p>
        )}
      </form>
      {data.plan && (
        <ul className="rem-list">
          {data.guests.map((g) => (
            <li key={g.token} className="rem-row">
              <div className="rem-row-main">
                <strong>
                  {g.name}
                  {g.fallback && <span className="rem-pill">Fallback</span>}
                </strong>
                <span className="rem-meta">
                  {g.done}/{g.total} done ·{" "}
                  {g.consent === null
                    ? "Not asked yet"
                    : g.consent
                      ? "Agreed"
                      : "Opted out"}{" "}
                  · {g.sent} sent
                  {g.pending ? " · one waiting" : ""}
                </span>
              </div>
              {g.message && (
                <button
                  type="button"
                  className="rm-btn rm-btn-sm rm-btn-ghost"
                  onClick={() => void copy(g)}
                >
                  <Copy size={14} aria-hidden="true" />
                  {copied === g.token ? "Copied" : "Copy message"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
