import { useEffect, useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDemo } from "../Account";
import { demoEnd } from "../api";
import { optional } from "../optional";
import { shortDate } from "../until";
import type { AppRun } from "../v2types";
import "./close.css";

// The page an ended app opens on: what came of it, what stays on the map, and
// the next move (push it to the CRM, run it again, keep it as a template, or
// promote it to a spec). The end of the flow should read as a result.

type Step = "crm" | "template" | "spec";
type DealUsage = {
  opens?: number;
  saves?: number;
  actions?: number;
  people?: number;
  peopleList?: { who?: string }[];
  topActions?: { label?: string; count?: number }[];
};
type DealResult = {
  app: string;
  name: string;
  stage: string;
  outcome: string;
  pushed: boolean;
  at: number;
  usage?: DealUsage | null;
  note?: string | null;
};
// The same text the server writes on the deal when the result is pushed
// (note_text in src/crm.rs). The results route carries the usage counts but
// not the note itself, so the page composes it from those counts.
function dealNote(deal: DealResult, title: string, ranFor: string, rows: number): string {
  if (deal.note) return deal.note;
  const lines = [`Untl POC: ${title}`, "Status: closed"];
  const u = deal.usage;
  const hasCounts =
    u != null &&
    (u.people != null || u.opens != null || u.actions != null || u.saves != null);
  if (hasCounts) {
    const one = (n: number | undefined, a: string, b: string) => {
      const v = n ?? 0;
      return `${v} ${v === 1 ? a : b}`;
    };
    lines.push(
      `Usage: ${one(u.people, "person", "people")}, ${one(u.opens, "open", "opens")}, ${one(u.actions, "action", "actions")}, ${one(u.saves, "save", "saves")}.`,
    );
    const top = (u.topActions ?? []).filter((a) => a.label).slice(0, 5);
    if (top.length) {
      lines.push(`Top actions: ${top.map((a) => `${a.label} (${a.count ?? 0})`).join(", ")}.`);
    }
    const who = (u.peopleList ?? []).map((p) => p.who).filter(Boolean).slice(0, 10);
    if (who.length) lines.push(`Opened by: ${who.join(", ")}.`);
  } else {
    lines.push(
      `Ran ${ranFor} and saved ${rows.toLocaleString()} ${rows === 1 ? "record" : "records"}.`,
    );
  }
  return lines.join("\n");
}
const OUTCOME: Record<string, string> = { won: "Closed won", lost: "Closed lost" };
type StepState = { state: "idle" | "busy" | "done" | "missing" | "error"; text?: string };

const STEPS: Record<Step, { label: string; path: string; done: string; missing: string }> = {
  crm: {
    label: "Push the result to the CRM",
    path: "crm/push",
    done: "Pushed to the deal.",
    missing: "Connect HubSpot or Salesforce to push results to the deal.",
  },
  template: {
    label: "Save as a template",
    path: "template",
    done: "Saved. It is in Templates for the next deal.",
    missing: "Saving as a template is not on this server yet. Use Reuse as a new app.",
  },
  spec: {
    label: "Promote to a spec",
    path: "promote",
    done: "Promoted. Your engineers get a spec with the tables and actions.",
    missing: "Promoting to a spec is not on this server yet.",
  },
};

export type AppOutcome = NonNullable<AppRun["outcome"]>;

export function ClosePage({
  app,
  tables,
  outcome,
  again,
  reuse,
  onRecords,
}: {
  app: AppRun;
  tables: { name: string; rows: Record<string, unknown>[] }[];
  // The rows the app saved in its own tables, loaded once by the editor and
  // shared with the Records tab. The app read carries them when it closed on
  // this server; the outcome route has them for any closed app.
  outcome: AppOutcome | null;
  again?: (app: AppRun) => void;
  reuse?: (app: AppRun) => void;
  onRecords: () => void;
}) {
  const demo = isDemo || demoEnd() != null;
  const [steps, setSteps] = useState<Record<Step, StepState>>({
    crm: { state: "idle" },
    template: { state: "idle" },
    spec: { state: "idle" },
  });
  // The deal this app ran until, when the CRM recorded a result for it.
  const [deal, setDeal] = useState<DealResult | null>(null);
  useEffect(() => {
    let live = true;
    void optional<{ results: DealResult[] }>("/api/crm/results").then((r) => {
      if (!live || r.state !== "ok") return;
      const found = r.data.results.find((d) => d.app === app.id) ?? null;
      setDeal(found);
      if (found?.pushed) setSteps((s) => ({ ...s, crm: { state: "done", text: STEPS.crm.done } }));
    });
    return () => {
      live = false;
    };
  }, [app.id]);
  const kept = outcome
    ? outcome.tables.map((t) => ({
        name: t.name,
        count: t.count ?? t.rows?.length ?? 0,
      }))
    : tables.map((t) => ({ name: t.name, count: t.rows.length }));
  const rows = outcome
    ? outcome.records
    : tables.reduce((n, t) => n + t.rows.length, 0);
  const tablesKept = outcome ? outcome.tablesKept : tables.length;
  const ranMs = Math.max(0, (app.closedAt ?? Date.now()) - app.createdAt);
  const ranMinutes = Math.floor(ranMs / 60_000);
  const ranHours = Math.floor(ranMs / 3_600_000);
  const ranFor =
    ranMinutes < 60
      ? `${Math.max(1, ranMinutes)} ${Math.max(1, ranMinutes) === 1 ? "minute" : "minutes"}`
      : ranHours < 24
        ? `${ranHours} ${ranHours === 1 ? "hour" : "hours"}`
        : `${Math.max(1, Math.round(ranMs / 86_400_000))} ${Math.max(1, Math.round(ranMs / 86_400_000)) === 1 ? "day" : "days"}`;
  async function run(step: Step) {
    setSteps((s) => ({ ...s, [step]: { state: "busy" } }));
    const r = await optional(`/api/apps/${encodeURIComponent(app.id)}/${STEPS[step].path}`, {});
    setSteps((s) => ({
      ...s,
      [step]:
        r.state === "ok"
          ? { state: "done", text: STEPS[step].done }
          : r.state === "missing"
            ? { state: "missing", text: STEPS[step].missing }
            : { state: "error", text: r.message },
    }));
  }
  return (
    <div className="close-page">
      <p className="close-meta">
        {app.closedAt ? `Ended ${shortDate(app.closedAt)}, ran ${ranFor}` : `Ran ${ranFor}`}
      </p>
      <dl className="close-facts">
        <div>
          <dt>Records saved</dt>
          <dd>{rows.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Tables kept</dt>
          <dd>{tablesKept.toLocaleString()}</dd>
        </div>
      </dl>
      {deal && (
        <section className="close-sec">
          <h3>The deal</h3>
          <p className="close-deal">
            <span>{deal.name}</span>
            <span className={"close-deal-outcome is-" + deal.outcome}>{OUTCOME[deal.outcome] ?? deal.stage}</span>
          </p>
          <p className="close-quiet">
            {deal.pushed
              ? `Untl wrote the result on the deal on ${new Date(deal.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}: how long it ran and who used it.`
              : "The result is not on the deal yet."}
          </p>
          {deal.pushed && (
            <figure className="close-note">
              <figcaption>
                Note on the deal
                {demo && <span className="close-note-demo">Staged CRM in this demo</span>}
              </figcaption>
              <pre className="close-note-text">
                {dealNote(deal, app.title, ranFor, rows)}
              </pre>
            </figure>
          )}
        </section>
      )}
      <section className="close-sec">
        <h3>Kept on your map</h3>
        {kept.length ? (
          <ul className="close-kept">
            {kept.map((t) => (
              <li key={t.name}>
                <span>{t.name}</span>
                <span className="num">{t.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="close-quiet">No records were saved.</p>
        )}
        <p className="close-quiet">
          {kept.length ? (
            <>
              The link no longer opens. The records stay here and on the map
              {app.retentionDays
                ? ` until Untl deletes them, ${app.retentionDays} days after the end`
                : ""}
              .
            </>
          ) : (
            "The link no longer opens."
          )}
        </p>
        {kept.length > 0 && (
          <button className="u-link" onClick={onRecords}>
            See the records <ArrowRight size={13} />
          </button>
        )}
      </section>
      <section className="close-sec">
        <h3>Next</h3>
        <div className="close-next">
          {again && (
            <Button type="button" variant="outline" onClick={() => again(app)}>
              Run it again
            </Button>
          )}
          {(Object.keys(STEPS) as Step[]).map((k) => {
            const st = steps[k];
            if (st.state === "done")
              return (
                <span className="close-step" key={k}>
                  <span className="close-step-note is-done" role="status">
                    <Check size={14} aria-hidden="true" />
                    {st.text}
                  </span>
                  {k === "spec" && (
                    <a
                      className="u-link close-step-link"
                      href={`/api/apps/${encodeURIComponent(app.id)}/manifest`}
                      download
                    >
                      Download the spec
                    </a>
                  )}
                </span>
              );
            return (
              <div className="close-step" key={k}>
                <Button
                  type="button"
                  variant="outline"
                  disabled={st.state === "busy" || st.state === "missing"}
                  onClick={() => void run(k)}
                >
                  {st.state === "busy" ? "Working…" : STEPS[k].label}
                </Button>
                {st.text && (
                  <span className={"close-step-note is-" + st.state} role="status">
                    {st.text}
                  </span>
                )}
              </div>
            );
          })}
          {reuse && (
            <button className="u-link" onClick={() => reuse(app)}>
              Reuse as a new app
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
