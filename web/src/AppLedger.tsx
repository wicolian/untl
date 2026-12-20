import { useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "./api";
import { optional } from "./optional";
import { UntilLine } from "./UntilLine";
import { untilView } from "./until";
import type { AppRun, AppSummary } from "./v2types";
import "./ledger.css";

// The app ledger. One row per app: what it is, who may open it, how often it
// was opened, whether it is live, and its Until line. Apps on Untl end, so the
// ledger is sorted by what ends first, and an app that ends today is named
// above the rows with the one action that keeps it open.

type Facts = { who?: string; opens?: number };

// A Studio draft: a project saved on the server that was never published.
export type DraftProject = { id: string; title: string; updated: number };

export function whoUses(app: Pick<AppRun, "token" | "site" | "accessPlan">): string {
  if (app.accessPlan?.assignments.length) {
    const n = app.accessPlan.assignments.length;
    return n === 1 ? "1 assigned person" : `${n} assigned people`;
  }
  const plan = app.site?.plan;
  if (plan?.mode === "domain") return `Anyone at ${plan.domain}`;
  if (plan?.mode === "emails")
    return plan.emails.length === 1
      ? plan.emails[0]
      : `${plan.emails.length} named people`;
  if (plan?.mode === "open") return "Anyone with the link";
  return app.token ? "Anyone with the link" : "Only you";
}

const DAY = 86_400_000;

// A hosted page load fires one read per app at once, and a snapshot saved by
// another read can refuse this one with 409. Try twice more, then show a plain
// value instead of leaving the cell on "Checking".
const RETRY_MS = [150, 400];

async function appDetail(id: string): Promise<AppRun | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api<AppRun>("/api/apps/" + id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && attempt < RETRY_MS.length) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
        continue;
      }
      return null;
    }
  }
}

function plainWho(app: AppSummary): string {
  return app.closedAt ? "Only you" : "Anyone with the link";
}

export function AppLedger({
  apps,
  drafts = [],
  onOpen,
  onOpenDraft,
  onAll,
  limit,
  onChanged,
}: {
  apps: AppSummary[];
  drafts?: DraftProject[];
  onOpen: (id: string) => void;
  onOpenDraft?: (projectId: string) => void;
  onAll?: () => void;
  limit?: number;
  onChanged?: () => void;
}) {
  const [facts, setFacts] = useState<Record<string, Facts>>({});
  // `missing` once the server says it has no usage route, so the column goes.
  const [usage, setUsage] = useState<"unknown" | "ok" | "missing">("unknown");
  const [extending, setExtending] = useState("");
  const [error, setError] = useState("");
  const key = apps.map((a) => a.id).join(",");
  useEffect(() => {
    let alive = true;
    for (const a of apps) {
      const id = encodeURIComponent(a.id);
      void appDetail(id).then((app) => {
        if (!alive) return;
        const who = app ? whoUses(app) : plainWho(a);
        setFacts((f) => ({ ...f, [a.id]: { ...f[a.id], who } }));
      });
      void optional<{ opens?: number; visitors?: number; summary?: { opens?: number } }>(`/api/apps/${id}/usage`).then(
        (r) => {
          if (!alive) return;
          if (r.state === "missing") setUsage((u) => (u === "ok" ? u : "missing"));
          if (r.state === "ok") {
            setUsage("ok");
            const opens = r.data.opens ?? r.data.summary?.opens ?? r.data.visitors;
            if (typeof opens === "number")
              setFacts((f) => ({ ...f, [a.id]: { ...f[a.id], opens } }));
          }
        },
      );
    }
    return () => {
      alive = false;
    };
    // Fetch once per set of apps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const rows = useMemo(() => {
    const now = Date.now();
    const order = (a: AppSummary) =>
      a.closedAt ? 2 : a.deadline && a.deadline - now < DAY ? 0 : 1;
    return [...apps].sort(
      (a, b) =>
        order(a) - order(b) ||
        (a.closedAt
          ? (b.closedAt ?? 0) - (a.closedAt ?? 0)
          : (a.deadline || Infinity) - (b.deadline || Infinity)),
    );
  }, [apps]);
  const endingToday = rows.filter(
    (a) => !a.closedAt && untilView({ createdAt: a.createdAt, deadline: a.deadline }).tone === "today",
  );
  async function extend(app: AppSummary) {
    setError("");
    setExtending(app.id);
    try {
      const from = Math.max(Date.now(), app.deadline || 0);
      await api("/api/apps/" + encodeURIComponent(app.id) + "/deadline", {
        deadline: from + 7 * DAY,
      });
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not move the end date.");
    } finally {
      setExtending("");
    }
  }
  const draftRows = useMemo(
    () => [...drafts].sort((a, b) => b.updated - a.updated),
    [drafts],
  );
  const shown = limit ? rows.slice(0, limit) : rows;
  const shownDrafts = onOpenDraft ? draftRows : [];
  const live = apps.filter((a) => !a.closedAt).length;
  const total = apps.length + shownDrafts.length;
  return (
    <section className="ledger" aria-label="Your apps">
      <header className="ledger-head">
        <h2>Your apps</h2>
        <span className="ledger-count">
          {live} live
          {shownDrafts.length ? `, ${shownDrafts.length} draft${shownDrafts.length === 1 ? "" : "s"}` : ""}
          {apps.length > live ? `, ${apps.length - live} ended` : ""}
        </span>
        {onAll && total > shown.length + shownDrafts.length && (
          <button className="u-link" onClick={onAll}>
            All {total} apps
          </button>
        )}
      </header>
      {endingToday.map((a) => (
        <div className="ledger-alert" role="status" key={"alert-" + a.id}>
          <span className="ledger-alert-mark" aria-hidden="true" />
          <p>
            <strong>{a.title}</strong> ends today. People with the link lose it then.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={extending === a.id}
            onClick={() => void extend(a)}
          >
            {extending === a.id ? "Adding a week…" : "Add a week"}
          </Button>
          <button className="u-link" onClick={() => onOpen("app/" + a.id)}>
            Open
          </button>
        </div>
      ))}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className={"ledger-table" + (usage === "missing" ? " no-opens" : "")} role="table">
        <div className="ledger-row ledger-cols" role="row">
          <span role="columnheader">App</span>
          <span role="columnheader">Who uses it</span>
          {usage !== "missing" && (
            <span role="columnheader" className="num">
              Opens
            </span>
          )}
          <span role="columnheader">Status</span>
          <span role="columnheader">Until</span>
        </div>
        {shownDrafts.map((d) => (
          <button
            key={"draft-" + d.id}
            type="button"
            role="row"
            className="ledger-row is-draft"
            onClick={() => onOpenDraft?.(d.id)}
          >
            <span role="cell" className="ledger-name">
              {d.title}
            </span>
            <span role="cell" className="ledger-who">
              Only you
            </span>
            {usage !== "missing" && <span role="cell" className="num" />}
            <span role="cell">
              <span className="ledger-status is-draft">Draft</span>
            </span>
            <span role="cell" className="ledger-until">
              Not published
              <ArrowRight size={14} className="ledger-go" aria-hidden="true" />
            </span>
          </button>
        ))}
        {shown.map((a) => {
          const f = facts[a.id] ?? {};
          const tone = untilView({
            createdAt: a.createdAt,
            deadline: a.deadline,
            closedAt: a.closedAt,
          }).tone;
          const status = a.closedAt ? "Ended" : "Live";
          return (
            <button
              key={a.id}
              type="button"
              role="row"
              className={"ledger-row is-" + tone}
              onClick={() => onOpen("app/" + a.id)}
            >
              <span role="cell" className="ledger-name">
                {a.title}
              </span>
              <span role="cell" className="ledger-who">
                {f.who ?? <span className="ledger-wait">Checking</span>}
              </span>
              {usage !== "missing" && (
                <span role="cell" className="num">
                  {f.opens != null ? f.opens.toLocaleString() : ""}
                </span>
              )}
              <span role="cell">
                <span className={"ledger-status is-" + (a.closedAt ? "ended" : tone)}>
                  {status}
                </span>
              </span>
              <span role="cell" className="ledger-until">
                <UntilLine createdAt={a.createdAt} deadline={a.deadline} closedAt={a.closedAt} />
                <ArrowRight size={14} className="ledger-go" aria-hidden="true" />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

// No apps yet: the ledger keeps its place on the page and says what goes there.
export function EmptyLedger({ first }: { first: boolean }) {
  return (
    <section className="ledger ledger-empty" aria-label="Your apps">
      <header className="ledger-head">
        <h2>Your apps</h2>
      </header>
      <div className="ledger-zero">
        <UntilLine
          size="wide"
          showLabel={false}
          createdAt={Date.now() - 3 * DAY}
          deadline={Date.now() + 11 * DAY}
        />
        <p>
          {first
            ? "Apps you build show here, each with the date it ends. Describe one above, or start from a template below."
            : "No live apps. Describe a new one above, or run an ended one again from All apps."}
        </p>
      </div>
    </section>
  );
}
