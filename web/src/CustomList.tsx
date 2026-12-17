import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CircleCheck,
  Hourglass,
  Search,
} from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import type { AppSummary } from "./v2types";
import type { Run } from "./types";

const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

type Row = {
  id: string;
  kind: "run" | "app";
  appId?: string;
  title: string;
  live: boolean;
  at: number;
  deadline: number;
  closedAt: number | null;
  detail: string;
};

export default function CustomList({
  runs = [],
  apps = [],
  query = "",
  open,
}: {
  runs?: Run[];
  apps?: AppSummary[];
  query?: string;
  open: (id: string) => void;
}) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");
  useEffect(() => {
    let alive = true;
    for (const a of apps) {
      if (counts[a.id] == null)
        api<{ count?: number; records?: unknown[] }>(
          "/api/apps/" + encodeURIComponent(a.id) + "/records",
        )
          .then((r) => {
            if (!alive) return;
            const n = r.count ?? r.records?.length ?? 0;
            setCounts((c) => (c[a.id] != null ? c : { ...c, [a.id]: n }));
          })
          .catch(() => {});
      if (links[a.id] === undefined)
        api<{ token?: string; guestOrigin?: string }>(
          "/api/apps/" + encodeURIComponent(a.id),
        )
          .then((app) => {
            if (!alive) return;
            const origin = (app.guestOrigin || window.location.origin).replace(
              /\/+$/,
              "",
            );
            setLinks((l) => ({
              ...l,
              [a.id]: app.token ? origin + "/a/" + app.token : "",
            }));
          })
          .catch(() => {
            if (alive) setLinks((l) => ({ ...l, [a.id]: "" }));
          });
    }
    return () => {
      alive = false;
    };
  }, [apps, counts, links]);
  const rows = useMemo<Row[]>(() => {
    const guided: Row[] = runs.map((r) => ({
      id: r.id,
      kind: "run",
      title: r.manifest.title,
      live: r.status === "live",
      at: r.createdAt,
      deadline: r.manifest.deadline,
      closedAt: r.closedAt,
      detail: `${r.done} of ${r.total} done`,
    }));
    const custom: Row[] = apps.map((a) => ({
      id: "app/" + a.id,
      kind: "app",
      appId: a.id,
      title: a.title,
      live: !a.closedAt,
      at: a.createdAt,
      deadline: a.deadline,
      closedAt: a.closedAt,
      detail:
        counts[a.id] != null
          ? plural(counts[a.id], "record")
          : "",
    }));
    return [...guided, ...custom].sort((a, b) => b.at - a.at);
  }, [runs, apps, counts]);
  async function copyLink(appId: string) {
    setCopyError("");
    const url = links[appId];
    if (!url) {
      setCopyError("This app has no link. Open the app to share it.");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(appId);
      setTimeout(() => setCopied((c) => (c === appId ? "" : c)), 1800);
    } catch {
      setCopyError("Could not copy the link. Open the app and copy it there.");
    }
  }
  const q = query.trim().toLowerCase();
  const shown = q
    ? rows.filter((r) => r.title.toLowerCase().includes(q))
    : rows;
  if (!rows.length) return null;
  if (!shown.length)
    return (
      <div className="zero">
        <Search />
        <h3>No apps match</h3>
        <p>Try a shorter word.</p>
      </div>
    );
  return (
    <>
      {copyError && (
        <p role="alert" className="error">
          {copyError}
        </p>
      )}
      <div className="app-list">
        {shown.map((r) => (
          <div className="app-row" key={r.id}>
            <button
              className="app-open"
              onClick={() => open(r.id)}
              aria-label={"Open " + r.title}
            >
              <span className="u-tile">
                {r.live ? <Hourglass /> : <CircleCheck />}
              </span>
              <span className="run-name">
                {r.title}
                <small>
                  {r.live
                    ? "Closes " + shortDate(r.deadline)
                    : "Closed " + shortDate(r.closedAt ?? r.at)}
                  {r.detail ? " · " + r.detail : ""}
                </small>
              </span>
              <span className={"tag " + (r.live ? "live" : "closed")}>
                {r.live ? "Live" : "Closed"}
              </span>
            </button>
            <div className="app-actions">
              {r.kind === "app" && r.live && links[r.appId!] && (
                <button
                  className="u-link"
                  onClick={() => void copyLink(r.appId!)}
                >
                  {copied === r.appId ? (
                    <>
                      <Check size={14} /> Copied
                    </>
                  ) : (
                    "Copy link"
                  )}
                </button>
              )}
              <button className="u-link" onClick={() => open(r.id)}>
                Open
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
