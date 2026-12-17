import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CircleCheck,
  Hourglass,
  Search,
} from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import { resultTables } from "./projection";
import { hasRecords, loadOwnerRecords } from "./RecordsReport";
import type { AppRun, AppSummary } from "./v2types";
import type { Run } from "./types";
import { copyText } from "./clipboard";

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
  const appKey = apps.map((a) => a.id).join(",");
  useEffect(() => {
    let alive = true;
    for (const a of apps) {
      Promise.all([
        loadOwnerRecords(a.id).catch(() => null),
        api<AppRun>("/api/apps/" + encodeURIComponent(a.id)).catch(() => null),
      ]).then(([data, app]) => {
        if (!alive) return;
        if (data && hasRecords(data)) {
          const n = data.records.length;
          setCounts((c) => ({ ...c, [a.id]: n }));
        } else if (app) {
          const n = resultTables(app.state).reduce(
            (sum, table) => sum + table.rows.length,
            0,
          );
          setCounts((c) => ({ ...c, [a.id]: n }));
        }
        if (app) {
          const origin = (app.guestOrigin || window.location.origin).replace(
            /\/+$/,
            "",
          );
          setLinks((l) => ({
            ...l,
            [a.id]: app.token ? origin + "/a/" + app.token : "",
          }));
        }
      });
    }
    return () => {
      alive = false;
    };
    // Fetch once for each set of app ids; typing in search does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appKey]);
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
      if (!(await copyText(url))) throw new Error("copy failed");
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
