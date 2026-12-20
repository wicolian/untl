import { useEffect, useState } from "react";
import { optional } from "../optional";
import type { ProjectVersion } from "../CodeView";
import type { AppRun } from "../v2types";
import { AppFacts, type Usage } from "./AppOverview";
import "./activity.css";

// What happened in an app, newest first: who opened it, which actions ran and
// what they cost, new versions and access changes. The server feed comes from
// the action audit log; until a server has it, the app's own history shows.

type Raw = Record<string, unknown>;
export type Entry = {
  at: number;
  kind: "preview" | "open" | "action" | "version" | "access" | "end" | "start" | "error";
  who?: string;
  text: string;
  detail?: string;
  cost?: number;
};

const ms = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(n)) return 0;
  return n < 1e12 ? n * 1000 : n;
};

export function readEntry(r: Raw): Entry | null {
  const at = ms(r.at ?? r.time ?? r.createdAt);
  if (!at) return null;
  const actor = (r.who ?? r.email ?? r.caller ?? r.actor) as string | undefined;
  const demoOwner = r.role === "owner" && actor?.endsWith("@demo.invalid");
  const who = demoOwner ? "Demo owner" : actor;
  const name = (r.name ?? r.action ?? r.fn) as string | undefined;
  const error = r.error as string | null | undefined;
  const kind = String(r.kind ?? r.type ?? (name ? "action" : "open"));
  const changes = Array.isArray(r.changes) ? r.changes.length : undefined;
  const cost = typeof r.cost === "number" ? r.cost : undefined;
  if (error)
    return { at, kind: "error", who, text: `${name ?? "An action"} failed`, detail: error, cost };
  if (kind === "open" || kind === "visit")
    return { at, kind: "open", who, text: "Opened the app", cost };
  // The demo starter probes its owner controls on every open. Keep the
  // event visible without counting it as an action by a prospect.
  if (demoOwner && r.action === "can_manage" && r.ok === true && changes === 0)
    return { at, kind: "preview", who, text: "checked owner controls" };
  if (r.action === "view_as" && kind === "access")
    return { at, kind: "preview", who, text: "checked visible rows" };
  if (kind === "access")
    return { at, kind: "access", who, text: String(r.text ?? r.summary ?? "Changed who can open it") };
  if (kind === "version")
    return { at, kind: "version", who, text: String(r.text ?? r.summary ?? "Published a new version") };
  return {
    at,
    kind: "action",
    who,
    text: String(r.text ?? r.summary ?? `Ran ${String(name ?? "an action").replace(/[-_]/g, " ")}`),
    detail:
      (r.reason as string | undefined) ??
      (changes != null ? `${changes} ${changes === 1 ? "change" : "changes"}` : undefined),
    cost,
  };
}

function localEntries(app: AppRun, versions: ProjectVersion[]): Entry[] {
  // Version 1 going live is the launch itself: one line, not two.
  const first = versions.find((v) => v.n === 1);
  const out: Entry[] = [
    { at: app.createdAt, kind: "start", who: first?.author, text: "Launched the app" },
  ];
  for (const v of versions)
    if ((v.live || v.released) && v.n !== 1)
      out.push({ at: v.at, kind: "version", who: v.author, text: `Version ${v.n} went live`, detail: v.message });
  if (app.closedAt) out.push({ at: app.closedAt, kind: "end", text: "Closed the app" });
  return out;
}

const when = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function ActivityFeed({ app, versions, records, version }: {
  app: AppRun;
  versions: ProjectVersion[];
  records: number | null;
  version?: number;
}) {
  const [server, setServer] = useState<Entry[] | null | "missing">(null);
  const [usage, setUsage] = useState<Usage["summary"] | null>(undefined);
  useEffect(() => {
    let alive = true;
    const id = encodeURIComponent(app.id);
    void optional<Raw[] | { entries?: Raw[]; activity?: Raw[]; items?: Raw[] }>(`/api/apps/${id}/activity`).then(
      (r) => {
        if (!alive) return;
        if (r.state !== "ok") return setServer("missing");
        const list = Array.isArray(r.data) ? r.data : (r.data.entries ?? r.data.activity ?? r.data.items ?? []);
        setServer(list.map(readEntry).filter((e): e is Entry => !!e));
      },
    );
    // Both the summary and tiles count visitors, never distinct audit actors.
    void optional<Usage & { opens?: number; visitors?: number }>(`/api/apps/${id}/usage`).then((r) => {
      if (!alive) return;
      if (r.state !== "ok") return setUsage(null);
      const { summary, opens, visitors } = r.data;
      const total = summary?.opens ?? opens ?? visitors;
      setUsage(summary || total != null ? { ...summary, opens: total } : null);
    });
    return () => {
      alive = false;
    };
  }, [app.id, app.version, app.closedAt]);
  const entries = [
    ...(server && server !== "missing" ? server : []),
    ...localEntries(app, versions),
  ].sort((a, b) => b.at - a.at);
  const actions = server && server !== "missing" ? server.filter((e) => e.kind === "action").length : null;
  const cost =
    server && server !== "missing" ? server.reduce((sum, e) => sum + (e.cost ?? 0), 0) : null;
  const opens = usage?.opens;
  const people = usage?.people;
  const lastAction = server && server !== "missing" ? server.reduce((at, e) => Math.max(at, e.at), 0) : 0;
  const feed = (
    <div className="act">
      <dl className="act-tiles">
        <div>
          <dt>Opens</dt>
          <dd className={opens == null ? "is-none" : ""}>{opens != null ? opens.toLocaleString() : "Not counted yet"}</dd>
        </div>
        <div>
          <dt>People</dt>
          <dd className={people == null ? "is-none" : ""}>{people != null ? people.toLocaleString() : "Not counted yet"}</dd>
        </div>
        <div>
          <dt>Actions run</dt>
          <dd className={actions == null ? "is-none" : ""}>{actions != null ? actions.toLocaleString() : "Not counted yet"}</dd>
        </div>
        <div>
          <dt>AI cost</dt>
          <dd className={cost == null ? "is-none" : ""}>{cost != null ? "$" + cost.toFixed(2) : "Not counted yet"}</dd>
        </div>
      </dl>
      {server === "missing" && (
        <p className="act-note">
          Who opened it and which actions ran show here once this server records activity. Until
          then, this is the app&apos;s own history.
        </p>
      )}
      <ol className="act-feed" aria-label="Activity">
        {server === null && <li className="act-wait">Reading activity…</li>}
        {entries.map((e, i) => (
          <li key={i} className={"is-" + e.kind}>
            <span className="act-mark" aria-hidden="true" />
            <span className="act-when">{when(e.at)}</span>
            <span className="act-text">
              {e.who && <strong>{e.who}{e.kind === "preview" ? " · " : " "}</strong>}
              {e.text}
              {e.detail && <small>{e.detail}</small>}
            </span>
            <span className="act-cost">{e.cost ? "$" + e.cost.toFixed(2) : ""}</span>
          </li>
        ))}
      </ol>
    </div>
  );
  return (
    <>
      <AppFacts app={app} records={records} version={version} usage={usage} lastAction={lastAction} />
      {feed}
    </>
  );
}
