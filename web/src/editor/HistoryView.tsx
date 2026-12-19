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

type Files = Record<string, string>;
type FileDiff = {
  path: string;
  kind: "added" | "removed" | "changed";
  added: number;
  removed: number;
  // null marks unchanged lines left out between changes.
  lines: (DiffLine | null)[];
};

// Changed lines with 3 lines around each change, like a unified diff.
function hunks(lines: DiffLine[]): (DiffLine | null)[] {
  const keep = lines.map((l) => l.kind !== "same");
  const near = lines.map((_, i) => keep.slice(Math.max(0, i - 3), i + 4).some(Boolean));
  const out: (DiffLine | null)[] = [];
  lines.forEach((l, i) => {
    if (near[i]) out.push(l);
    else if (out[out.length - 1] !== null) out.push(null);
  });
  return out;
}

// Per-file changes between two versions of a project app, or null for a
// one-page app (it has no project files).
async function fileDiffs(project: string, n: number, before?: number): Promise<FileDiff[] | null> {
  type Tree = { kind: string; files: Files };
  const now = await api<Tree>(`/api/projects/${project}/files/${n}`);
  if (now.kind !== "project") return null;
  const old: Files = before
    ? await api<Tree>(`/api/projects/${project}/files/${before}`).then((t) => (t.kind === "project" ? t.files : {}))
    : {};
  const paths = [...new Set([...Object.keys(old), ...Object.keys(now.files)])].sort();
  return paths
    .filter((p) => old[p] !== now.files[p])
    .map((p) => {
      const lines = lineDiff(old[p] ?? "", now.files[p] ?? "");
      return {
        path: p,
        kind: !(p in old) ? "added" : !(p in now.files) ? "removed" : "changed",
        added: lines.filter((l) => l.kind === "add").length,
        removed: lines.filter((l) => l.kind === "del").length,
        lines: hunks(lines),
      } as FileDiff;
    });
}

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
  const [diff, setDiff] = useState<{
    n: number;
    title: string;
    lines: DiffLine[];
    files?: FileDiff[];
  } | null>(null);
  const [error, setError] = useState("");
  async function changes(n: number) {
    if (!project) return;
    if (diff?.n === n) {
      setDiff(null);
      return;
    }
    setError("");
    const previous = versions.filter((v) => v.n < n).pop();
    try {
      const files = await fileDiffs(project, n, previous?.n);
      if (files) {
        setDiff({
          n,
          title: previous ? `Version ${previous.n} to ${n}` : `Version ${n}`,
          lines: [],
          files,
        });
        return;
      }
    } catch {
      // Older versions without project files fall back to the page diff.
    }
    try {
      const current = await api<{ file: string; message: string }>(
        "/api/projects/" + project + "/versions/" + n,
      );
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
                  {diff.files ? (
                    diff.files.length === 0 ? (
                      <p className="code-diff-none">No file changed in this version.</p>
                    ) : (
                      diff.files.map((f) => (
                        <div key={f.path} className="code-diff-file">
                          <div className="code-diff-path">
                            <code>{f.path}</code>
                            <small>
                              {f.kind === "added" ? "added" : f.kind === "removed" ? "deleted" : `+${f.added} -${f.removed}`}
                            </small>
                          </div>
                          <pre>
                            {f.lines.map((line, i) =>
                              line === null ? (
                                <div key={i} className="diff-gap">
                                  <span> </span>…
                                </div>
                              ) : (
                                <div key={i} className={"diff-" + line.kind}>
                                  <span>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                                  {line.text}
                                </div>
                              ),
                            )}
                          </pre>
                        </div>
                      ))
                    )
                  ) : (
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
                  )}
                </div>
              )}
            </li>
          ))}
      </ol>
    </div>
  );
}
