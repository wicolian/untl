import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Download,
  FileCode2,
  GitBranch,
  History,
  Palette,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "./api";
import {
  AppFileError,
  MAX_MESSAGE,
  parseAppFile,
  themeCss,
  writeAppFile,
  type AppFile,
  type Theme,
} from "./appFile";
import "./code.css";

export type ProjectVersion = {
  n: number;
  id: string;
  parent: string;
  message: string;
  author: string;
  at: number;
  size: number;
  released: boolean;
};

type Props = {
  mode: "draft" | "app";
  projectId: string | null;
  initialFile: string;
  appId?: string;
  appRelease?: number;
  preview: (parsed: AppFile) => ReactNode;
  onProject: (id: string) => void;
  onApply?: (parsed: AppFile, message: string) => void;
  onReleased?: () => void | Promise<void>;
  onClose: () => void;
};

const DEFAULT_THEME: Theme = {
  accent: "#1c5a43",
  background: "#ffffff",
  surface: "#ffffff",
  text: "#1b1a17",
  radius: 12,
  font: "system",
};

function when(at: number) {
  const d = new Date(at);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " " +
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function slug(title: string) {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "app"
  );
}

type DiffLine = { kind: "same" | "add" | "del"; text: string };

function lineDiff(older: string, newer: string): DiffLine[] {
  const a = older.split("\n");
  const b = newer.split("\n");
  const n = a.length;
  const m = b.length;
  if (n * m > 2_000_000) {
    return [
      ...a.slice(0, 200).map((text) => ({ kind: "del" as const, text })),
      ...b.slice(0, 200).map((text) => ({ kind: "add" as const, text })),
    ];
  }
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () =>
    new Uint32Array(m + 1),
  );
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] =
        a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < n) out.push({ kind: "del", text: a[i++] });
  while (j < m) out.push({ kind: "add", text: b[j++] });
  return out;
}

function base64Bytes(text: string) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export default function CodeView({
  mode,
  projectId,
  initialFile,
  appId,
  appRelease,
  preview,
  onProject,
  onApply,
  onReleased,
  onClose,
}: Props) {
  const [text, setText] = useState(initialFile);
  const [saved, setSaved] = useState(initialFile);
  const [message, setMessage] = useState("");
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [project, setProject] = useState<string | null>(projectId);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [panel, setPanel] = useState<"history" | "theme" | null>(null);
  const [diff, setDiff] = useState<{
    title: string;
    lines: DiffLine[];
  } | null>(null);
  const [theme, setTheme] = useState<Theme>(DEFAULT_THEME);
  const fileInput = useRef<HTMLInputElement>(null);
  const gutter = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setText(initialFile);
    setSaved(initialFile);
  }, [initialFile]);

  const parsed = useMemo(() => {
    try {
      return { ok: true as const, value: parseAppFile(text) };
    } catch (e) {
      return {
        ok: false as const,
        error: e instanceof AppFileError ? e.message : (e as Error).message,
      };
    }
  }, [text]);

  const previewFile = useMemo(() => {
    if (parsed.ok) return parsed.value;
    try {
      return parseAppFile(saved);
    } catch {
      return null;
    }
  }, [parsed, saved]);

  useEffect(() => {
    if (parsed.ok) setTheme(parsed.value.theme ?? DEFAULT_THEME);
  }, [parsed.ok ? JSON.stringify(parsed.value.theme) : "bad"]);

  const loadVersions = useCallback(
    async (id: string | null) => {
      if (!id) {
        setVersions([]);
        return;
      }
      try {
        const reply = await api<{ versions: ProjectVersion[] }>(
          "/api/projects/" + id,
        );
        setVersions(reply.versions);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [],
  );

  useEffect(() => {
    if (projectId && projectId !== project) setProject(projectId);
  }, [projectId, project]);

  useEffect(() => {
    void loadVersions(project);
  }, [project, loadVersions]);

  async function saveVersion(
    fileText: string,
    label: string,
    author: "You" | "Nexus" = "You",
  ) {
    let value: AppFile;
    try {
      value = parseAppFile(fileText);
    } catch (e) {
      setError(e instanceof AppFileError ? e.message : (e as Error).message);
      return;
    }
    setBusy("Saving…");
    setError("");
    setNotice("");
    const canonical = writeAppFile(value);
    const msg = (label.trim() || "Code edit").slice(0, MAX_MESSAGE);
    try {
      let id = project;
      if (id) {
        try {
          await api<{ version: ProjectVersion }>(
            "/api/projects/" + id + "/versions",
            { file: canonical, message: msg, author },
          );
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          id = null;
        }
      }
      if (!id) {
        const created = await api<{
          project: { id: string };
          version: ProjectVersion;
        }>("/api/projects", { file: canonical, message: msg });
        id = created.project.id;
        setProject(id);
        onProject(id);
      }
      setText(canonical);
      setSaved(canonical);
      setMessage("");
      setNotice("Saved. " + msg);
      await loadVersions(id);
      onApply?.(value, msg);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function restoreVersion(n: number) {
    if (!project) return;
    setBusy("Restoring…");
    setError("");
    setNotice("");
    try {
      const reply = await api<{ version: ProjectVersion }>(
        "/api/projects/" + project + "/restore",
        { n },
      );
      const file = await api<{ file: string }>(
        "/api/projects/" + project + "/versions/" + reply.version.n,
      );
      setText(file.file);
      setSaved(file.file);
      setNotice("Restored version " + n + " as version " + reply.version.n + ".");
      await loadVersions(project);
      onApply?.(parseAppFile(file.file), "Restored version " + n);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function openFile(file: File) {
    setError("");
    setNotice("");
    if (file.size > 345000) {
      setError("The app file is over 345 KB.");
      return;
    }
    const content = await file.text();
    let value: AppFile;
    try {
      value = parseAppFile(content);
    } catch (e) {
      setError(e instanceof AppFileError ? e.message : (e as Error).message);
      return;
    }
    setBusy("Importing…");
    const canonical = writeAppFile(value);
    try {
      let id = project;
      if (!id) {
        const created = await api<{ project: { id: string } }>("/api/projects", {
          file: canonical,
          message: "Imported file",
        });
        id = created.project.id;
        setProject(id);
        onProject(id);
      } else {
        await api("/api/projects/" + id + "/import", {
          file: canonical,
          message: "Imported file",
        });
      }
      setText(canonical);
      setSaved(canonical);
      setNotice("Imported " + file.name + " as a new version.");
      await loadVersions(id);
      onApply?.(value, "Imported file");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function showVersion(n: number) {
    if (!project) return;
    setError("");
    try {
      const current = await api<{ file: string; message: string }>(
        "/api/projects/" + project + "/versions/" + n,
      );
      let older = "";
      const previous = versions.filter((v) => v.n < n).pop();
      if (previous) {
        older = (
          await api<{ file: string }>(
            "/api/projects/" + project + "/versions/" + previous.n,
          )
        ).file;
      }
      setDiff({
        title:
          (previous ? `Version ${previous.n} → ${n}: ` : `Version ${n}: `) +
          current.message,
        lines: lineDiff(older, current.file),
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function editTheme(next: Theme) {
    setTheme(next);
    if (!parsed.ok) return;
    const updated = { ...parsed.value, theme: next };
    setText(writeAppFile(updated));
  }

  async function release(n: number) {
    if (!appId || !project) return;
    setBusy("Releasing…");
    setError("");
    setNotice("");
    try {
      const reply = await api<{ release: number }>(
        "/api/apps/" + appId + "/release",
        { project, version: n },
      );
      setNotice("Released version " + n + " as update " + reply.release + ".");
      await loadVersions(project);
      await onReleased?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  function download(name: string, data: BlobPart, type: string) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function downloadBundle() {
    if (!project) {
      setError("Save a version first so the repository has history.");
      return;
    }
    setError("");
    try {
      const response = await fetch(
        "/api/projects/" + project + "/repo.bundle",
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw Error("Could not build the repository bundle.");
      const type = response.headers.get("content-type") || "";
      if (type.includes("application/json")) {
        const reply = await response.json();
        download(
          reply.filename || "app.bundle",
          base64Bytes(reply.bundle),
          "application/x-git-bundle",
        );
      } else {
        download("app.bundle", await response.blob(), "application/x-git-bundle");
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const lines = text.split("\n").length;
  const title = previewFile?.title || "App";
  const dirty = text !== saved;
  const previewNode = previewFile ? preview(previewFile) : null;

  return (
    <section className="code-view" aria-label="App code">
      <div className="code-head">
        <div className="code-title">
          <FileCode2 size={16} />
          <strong>{title}</strong>
          <span className="code-file">{slug(title)}.untl.html</span>
          {project && (
            <span className="code-file">
              {versions.length} {versions.length === 1 ? "version" : "versions"}
              {appRelease !== undefined && mode === "app"
                ? " · release " + appRelease
                : ""}
            </span>
          )}
        </div>
        <div className="code-tools">
          <button
            className="studio-tool"
            onClick={() => setPanel(panel === "theme" ? null : "theme")}
          >
            <Palette size={15} /> Theme
          </button>
          <button
            className="studio-tool"
            onClick={() => setPanel(panel === "history" ? null : "history")}
          >
            <History size={15} /> History
          </button>
          <button className="studio-tool" onClick={() => fileInput.current?.click()}>
            <Upload size={15} /> Open a file
          </button>
          <button
            className="studio-tool"
            onClick={() =>
              download(slug(title) + ".untl.html", text, "text/html")
            }
          >
            <Download size={15} /> File
          </button>
          <button className="studio-tool" onClick={() => void downloadBundle()}>
            <GitBranch size={15} /> Git repository
          </button>
          <button className="studio-tool" onClick={onClose} aria-label="Close code view">
            <X size={15} /> Close
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".html,.htm,.txt,text/html"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void openFile(file);
          }}
        />
      </div>

      {error && (
        <p className="error code-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="studio-note" role="status">
          {notice}
        </p>
      )}

      {panel === "theme" && (
        <div className="code-panel code-theme">
          <h3>Theme</h3>
          <p className="studio-note">
            Changes only the settings block. The page uses these as CSS
            variables.
          </p>
          <div className="code-theme-grid">
            {(
              [
                ["accent", "Accent"],
                ["background", "Background"],
                ["surface", "Surface"],
                ["text", "Text"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                <span>{label}</span>
                <input
                  type="color"
                  value={theme[key]}
                  onChange={(e) => editTheme({ ...theme, [key]: e.target.value })}
                />
                <code>{theme[key]}</code>
              </label>
            ))}
            <label>
              <span>Corner radius</span>
              <input
                type="range"
                min={0}
                max={24}
                value={theme.radius}
                onChange={(e) =>
                  editTheme({ ...theme, radius: Number(e.target.value) })
                }
              />
              <code>{theme.radius}px</code>
            </label>
            <label>
              <span>Font</span>
              <select
                value={theme.font}
                onChange={(e) =>
                  editTheme({ ...theme, font: e.target.value as Theme["font"] })
                }
              >
                <option value="system">System</option>
                <option value="serif">Serif</option>
                <option value="mono">Mono</option>
                <option value="rounded">Rounded</option>
              </select>
            </label>
          </div>
          <div className="code-theme-preview">
            <span
              style={{
                background: theme.accent,
                borderRadius: theme.radius,
                color: theme.background,
              }}
            >
              Button
            </span>
            <span
              style={{
                background: theme.surface,
                color: theme.text,
                borderRadius: theme.radius,
                border: "1px solid " + theme.text + "22",
              }}
            >
              Card
            </span>
            <small>{themeCss(theme)}</small>
          </div>
          <button
            className="u-primary"
            disabled={!!busy || !parsed.ok}
            onClick={() => void saveVersion(text, "Theme edit")}
          >
            Save theme as version
          </button>
        </div>
      )}

      {panel === "history" && (
        <div className="code-panel code-history">
          <h3>History</h3>
          {!project || versions.length === 0 ? (
            <p className="studio-note">
              Save a version to start the history. Every change is kept: first
              generation, revisions, code edits, theme edits, imports and agent
              pushes.
            </p>
          ) : (
            <ul>
              {versions
                .slice()
                .reverse()
                .map((version) => (
                  <li key={version.n}>
                    <div className="code-version-main">
                      <strong>v{version.n}</strong>
                      <span>{version.message}</span>
                      <small>
                        {version.author} · {when(version.at)}
                        {version.released ? " · released" : ""}
                      </small>
                    </div>
                    <div className="code-version-actions">
                      <button
                        className="u-link"
                        onClick={() => void showVersion(version.n)}
                      >
                        Changes
                      </button>
                      <button
                        className="u-link"
                        disabled={!!busy}
                        onClick={() => void restoreVersion(version.n)}
                      >
                        Restore
                      </button>
                      {mode === "app" && appId && (
                        <button
                          className="u-link"
                          disabled={!!busy}
                          onClick={() => void release(version.n)}
                        >
                          Release
                        </button>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          )}
          {diff && (
            <div className="code-diff">
              <div className="code-diff-head">
                <strong>{diff.title}</strong>
                <button className="u-link" onClick={() => setDiff(null)}>
                  Hide
                </button>
              </div>
              <pre>
                {diff.lines.map((line, i) => (
                  <div key={i} className={"diff-" + line.kind}>
                    <span>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                    {line.text}
                  </div>
                ))}
              </pre>
            </div>
          )}
        </div>
      )}

      <div className="code-split">
        <div className="code-editor">
          <div className="code-editor-head">
            <span>
              {lines} {lines === 1 ? "line" : "lines"}
              {dirty ? " · unsaved changes" : ""}
            </span>
            <form
              className="code-save"
              onSubmit={(event) => {
                event.preventDefault();
                void saveVersion(text, message || "Code edit");
              }}
            >
              <input
                value={message}
                maxLength={MAX_MESSAGE}
                placeholder="What changed (optional)"
                aria-label="Version message"
                onChange={(event) => setMessage(event.target.value)}
              />
              <button className="u-primary" type="submit" disabled={!!busy}>
                {busy || "Save version"}
              </button>
            </form>
          </div>
          {!parsed.ok && (
            <p className="code-parse-error" role="alert">
              {parsed.error}
            </p>
          )}
          <div className="code-text">
            <pre className="code-gutter" ref={gutter} aria-hidden="true">
              {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
            </pre>
            <textarea
              value={text}
              spellCheck={false}
              aria-label="App file"
              onChange={(event) => setText(event.target.value)}
              onScroll={(event) => {
                if (gutter.current)
                  gutter.current.scrollTop = event.currentTarget.scrollTop;
              }}
            />
          </div>
        </div>
        <div className="code-preview">
          <div className="code-editor-head">
            <span>Live preview</span>
          </div>
          {previewNode}
        </div>
      </div>
    </section>
  );
}
