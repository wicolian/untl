import { useState } from "react";
import { api } from "../api";
import { lineDiff, type DiffLine, type ProjectVersion } from "../CodeView";
import "../code.css";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

// Every saved version of the app, newest first. Changes shows the code diff;
// Restore makes that version the newest again; Release sends it to guests.
export function HistoryView({
  project,
  versions,
  busy,
  onRestore,
  onRelease,
  onPreview,
}: {
  project: string | null;
  versions: ProjectVersion[];
  busy?: boolean;
  onRestore?: (n: number) => void;
  onRelease?: (n: number) => void;
  onPreview?: (n: number) => void;
}) {
  const [diff, setDiff] = useState<{ n: number; title: string; lines: DiffLine[] } | null>(null);
  const [error, setError] = useState("");
  async function changes(n: number) {
    if (!project) return;
    if (diff?.n === n) {
      setDiff(null);
      return;
    }
    setError("");
    try {
      const current = await api<{ file: string; message: string }>(
        "/api/projects/" + project + "/versions/" + n,
      );
      const previous = versions.filter((v) => v.n < n).pop();
      const older = previous
        ? (
            await api<{ file: string }>(
              "/api/projects/" + project + "/versions/" + previous.n,
            )
          ).file
        : "";
      setDiff({
        n,
        title: previous
          ? `Version ${previous.n} to ${n}`
          : `Version ${n}`,
        lines: lineDiff(older, current.file),
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (!project || versions.length === 0)
    return (
      <div className="ed-empty">
        <strong>No saved versions yet</strong>
        <p>Every change you make is kept here, newest first.</p>
      </div>
    );
  return (
    <div className="ed-history">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ol>
        {versions
          .slice()
          .reverse()
          .map((v) => (
            <li key={v.n}>
              <div className="ed-history-row">
                <strong>Version {v.n}</strong>
                {v.live && <span className="ed-tag is-live">Guests see this</span>}
                <span className="ed-history-msg">{v.message}</span>
                <small>
                  {v.author} · {when(v.at)}
                </small>
                <span className="ed-history-actions">
                  {onPreview && (
                    <button className="u-link" onClick={() => onPreview(v.n)}>
                      Preview
                    </button>
                  )}
                  <button
                    className="u-link"
                    aria-expanded={diff?.n === v.n}
                    onClick={() => void changes(v.n)}
                  >
                    Changes
                  </button>
                  {onRestore && v.n !== versions[versions.length - 1]?.n && (
                    <button
                      className="u-link"
                      disabled={busy}
                      onClick={() => onRestore(v.n)}
                    >
                      Restore
                    </button>
                  )}
                  {onRelease && !v.live && (
                    <button
                      className="u-link"
                      disabled={busy}
                      onClick={() => onRelease(v.n)}
                    >
                      Send to guests
                    </button>
                  )}
                </span>
              </div>
              {diff?.n === v.n && (
                <div className="code-diff">
                  <div className="code-diff-head">
                    <strong>{diff.title}</strong>
                  </div>
                  <pre>
                    {diff.lines.map((line, i) => (
                      <div key={i} className={"diff-" + line.kind}>
                        <span>
                          {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                        </span>
                        {line.text}
                      </div>
                    ))}
                  </pre>
                </div>
              )}
            </li>
          ))}
      </ol>
    </div>
  );
}
