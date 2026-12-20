import type { VersionSource } from "./agentBuild";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  GitBranch,
  History,
  Save,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "./api";
import {
  AppFileError,
  MAX_MESSAGE,
  pageTheme,
  parseAppFile,
  writeAppFile,
  type AppFile,
  type Theme,
} from "./appFile";
import { MoreMenu } from "./editor/MoreMenu";
import { CodeStatus, CodeTools } from "./project/CodeTools";
import "./project/project-code.css";
import "./code.css";

const CodeEditor = lazy(() => import("./project/CodeEditor"));

export type ProjectVersion = {
  n: number;
  id: string;
  parent: string;
  message: string;
  author: string;
  at: number;
  size: number;
  released: boolean;
  live?: boolean;
  // What the project builder said about this version.
  said?: VersionSource | null;
};

type Props = {
  mode: "draft" | "app";
  projectId: string | null;
  initialFile: string;
  appId?: string;
  appRelease?: number;
  preview: (parsed: AppFile) => ReactNode;
  liveHref?: string;
  // A matching update action is already in the editor header.
  pendingVersion?: number | null;
  onProject: (id: string) => void;
  onApply?: (parsed: AppFile, message: string, version?: number) => void;
  onReleased?: () => void | Promise<void>;
  onClose: () => void;
  // Inside the editor: its tabs and top bar already hold the title, history
  // and a way out, so the code view drops its own.
  bare?: boolean;
  split?: boolean;
  onDirty?: (dirty: boolean) => void;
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

export type DiffLine = { kind: "same" | "add" | "del"; text: string };

export function lineDiff(older: string, newer: string): DiffLine[] {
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
  pendingVersion,
  liveHref,
  preview,
  onProject,
  onApply,
  onReleased,
  onClose,
  bare,
  split = true,
  onDirty,
}: Props) {
  const [text, setText] = useState(initialFile);
  const [saved, setSaved] = useState(initialFile);
  const [message, setMessage] = useState("");
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [project, setProject] = useState<string | null>(projectId);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [panel, setPanel] = useState<"history" | "theme" | null>(null);
  const [showFile, setShowFile] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [diff, setDiff] = useState<{
    title: string;
    lines: DiffLine[];
  } | null>(null);
  const [theme, setTheme] = useState<Theme>(() => pageTheme(initialFile).theme);
  const fileInput = useRef<HTMLInputElement>(null);
  const [wrap, setWrap] = useState(true);

  const [previewValue, setPreviewValue] = useState<AppFile | null>(() => {
    try {
      return parseAppFile(initialFile);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    setText(initialFile);
    setSaved(initialFile);
    try {
      setPreviewValue(parseAppFile(initialFile));
    } catch {
      setPreviewValue(null);
    }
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

  // Redraw the preview after 300 ms without typing, for any change to the file.
  useEffect(() => {
    if (!parsed.ok) return;
    const timer = window.setTimeout(() => setPreviewValue(parsed.value), 300);
    return () => window.clearTimeout(timer);
  }, [text, parsed.ok]);

  useEffect(() => {
    if (parsed.ok) setTheme(parsed.value.theme ?? pageTheme(parsed.value.html).theme);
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
      let version: number | undefined;
      if (id) {
        try {
          const saved = await api<{ version: ProjectVersion }>(
            "/api/projects/" + id + "/versions",
            { file: canonical, message: msg, author },
          );
          version = saved.version.n;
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
        version = created.version.n;
        id = created.project.id;
        setProject(id);
        onProject(id);
      }
      setText(canonical);
      setSaved(canonical);
      setMessage("");
      setNotice("Saved. " + msg);
      await loadVersions(id);
      onApply?.(value, msg, version);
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
      onApply?.(parseAppFile(file.file), "Restored version " + n, reply.version.n);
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
      let version: number | undefined;
      if (!id) {
        const created = await api<{ project: { id: string }; version: ProjectVersion }>("/api/projects", {
          file: canonical,
          message: "Imported file",
        });
        version = created.version.n;
        id = created.project.id;
        setProject(id);
        onProject(id);
      } else {
        const imported = await api<{ version: ProjectVersion }>("/api/projects/" + id + "/import", {
          file: canonical,
          message: "Imported file",
        });
        version = imported.version.n;
      }
      setText(canonical);
      setSaved(canonical);
      setNotice("Imported " + file.name + " as a new version.");
      await loadVersions(id);
      onApply?.(value, "Imported file", version);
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

  function close() {
    if (dirty && !window.confirm("Close with unsaved changes?")) return;
    onClose();
  }

  function saveKey(event: {
    metaKey: boolean;
    ctrlKey: boolean;
    key: string;
    preventDefault: () => void;
  }) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!busy) void saveVersion(text, message || "Code edit");
    }
  }

  const lines = text.split("\n").length;
  const title = previewValue?.title || "App";
  const dirty = text !== saved;
  const filename = slug(title) + ".untl.html";
  // Only published starters with the built-in missing-tables fallback need
  // this hint. Never put the live link in the user-editable frame.
  const tableLink = mode === "app" && previewValue?.tables &&
    previewValue.html.includes("This app keeps its rows in tables, which open when it is published.")
    ? liveHref : undefined;
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const latest = versions[versions.length - 1];

  return (
    <section className={"code-view" + (bare ? " is-bare" : "")} aria-label="App code">
      {!bare && (
        <div className="code-head">
          <div className="code-title">
            <FileCode2 size={16} />
            <strong>{title}</strong>
            {project && (
              <span className="code-file">
                {versions.length} {versions.length === 1 ? "version" : "versions"}
                {appRelease !== undefined && mode === "app" ? ", release " + appRelease : ""}
              </span>
            )}
          </div>
          <button className="studio-tool" onClick={() => setPanel(panel === "history" ? null : "history")}>
            <History size={15} /> History
          </button>
          <button className="studio-tool" onClick={close} aria-label="Close code view">
            <X size={15} /> Close
          </button>
        </div>
      )}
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

      {error && (
        <p className="error code-error" role="alert">
          {error}
        </p>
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
                      {version.live && (
                        <span className="code-live-tag">Live</span>
                      )}
                      <span>{version.message}</span>
                      <small>
                        {version.author} · {when(version.at)}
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
                      {mode === "app" && appId && !version.live && (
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

      {mode === "app" && project && appId && latest && !latest.live && latest.n !== pendingVersion && (
        <div className="code-banner" role="status">
          <span>Version {latest.n} is not live yet.</span>
          <button
            className="u-primary"
            disabled={!!busy}
            onClick={() => void release(latest.n)}
          >
            Release to guests
          </button>
        </div>
      )}

      <div className={split ? "code-split" : "code-split code-only"}>
        <div className="code-editor">
          <div className="code-editor-head">
            <strong className="code-file" title={filename}>{filename}</strong>
            <span className="code-lines">{lines} {lines === 1 ? "line" : "lines"}</span>
            <CodeTools
              text={text}
              wrap={wrap}
              onWrap={setWrap}
              themeOpen={panel === "theme"}
              onTheme={() => setPanel(panel === "theme" ? null : "theme")}
            />
            <MoreMenu label="File" labelled items={[
              { label: "Open a file", icon: Upload, onSelect: () => fileInput.current?.click() },
              { label: "Download file", icon: Download, onSelect: () => download(filename, text, "text/html") },
              { label: "Download git repository", icon: GitBranch, onSelect: () => void downloadBundle() },
            ]} />
          </div>
          {panel === "theme" && (
            <div className="code-panel code-theme">
              {parsed.ok && !pageTheme(parsed.value.html).used && (
                <p className="studio-note">
                  This page sets its own colours. Ask for a change such as “Use the
                  app theme” and these controls will work.
                </p>
              )}
              <div className="code-theme-grid">
                {(
                  [
                    ["accent", "Accent"],
                    ["background", "Background"],
                    ["surface", "Surface"],
                    ["text", "Text"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="code-theme-field">
                    <span>{label}</span>
                    <div className="code-theme-control">
                      <input
                        type="color"
                        value={theme[key]}
                        onChange={(e) =>
                          editTheme({ ...theme, [key]: e.target.value })
                        }
                      />
                      <code>{theme[key]}</code>
                    </div>
                  </label>
                ))}
                <label className="code-theme-field">
                  <span>Corner radius</span>
                  <div className="code-theme-control">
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
                  </div>
                </label>
                <label className="code-theme-field">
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
                <button
                  className="u-primary"
                  disabled={!!busy || !parsed.ok}
                  onClick={() => void saveVersion(text, "Theme edit")}
                >
                  Save theme
                </button>
              </div>
            </div>
          )}

          {!parsed.ok && (
            <p className="code-parse-error" role="alert">
              {parsed.error}
            </p>
          )}
          <div className="code-text">
            <Suspense fallback={<p className="pc-loading">Opening the code…</p>}>
              <CodeEditor
                path="app.untl.html"
                label="App file"
                wrap={wrap}
                value={text}
                readOnly={false}
                onChange={(_, value) => setText(value)}
                onSave={() => {
                  if (!busy) void saveVersion(text, message || "Code edit");
                }}
              />
            </Suspense>
          </div>
          <CodeStatus language="HTML" dirty={dirty} notice={notice}>
            <form
              className="code-save"
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy) void saveVersion(text, message || "Code edit");
              }}
            >
              {dirty && (
                <input
                  value={message}
                  maxLength={MAX_MESSAGE}
                  placeholder="What changed (optional)"
                  aria-label="Version message"
                  onKeyDown={saveKey}
                  onChange={(event) => setMessage(event.target.value)}
                />
              )}
              <button type="submit" disabled={!!busy} title="Save version" aria-label={busy || "Save version"}>
                <Save size={15} aria-hidden="true" />
                {(dirty || busy) && (busy || "Save version")}
              </button>
            </form>
          </CodeStatus>
        </div>
        {split && (
          <div className="code-preview">
            <div className="code-editor-head">
              <strong>Preview</strong>
              {mode === "app" && <span className="code-visibility">Only you see changes</span>}
              {tableLink ? (
                <button
                  className="ed-icon"
                  aria-label="Show file preview"
                  aria-pressed={showFile}
                  title={showFile ? "Show table details" : "Show file preview"}
                  onClick={() => setShowFile(!showFile)}
                >
                  {showFile ? <Database size={16} /> : <Eye size={16} />}
                </button>
              ) : (
                <button className="ed-icon" aria-label="Reload preview" title="Reload preview"
                  onClick={() => setPreviewKey((key) => key + 1)}>
                  <RefreshCw size={15} />
                </button>
              )}
            </div>
            <div className="code-preview-body" key={previewKey}>
              {tableLink && !showFile ? (
                <div className="code-empty">
                  <h2>{title}</h2>
                  <div>
                    <Database size={22} aria-hidden="true" />
                    <h3>Tables are in the live app</h3>
                    <p>Live records stay out of this preview.</p>
                    <a href={tableLink} target="_blank" rel="noreferrer">
                      Open live app <ExternalLink size={14} aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ) : previewValue ? preview(previewValue) : (
                <div className="code-empty">
                  <div>
                    <FileCode2 size={22} aria-hidden="true" />
                    <h3>Preview unavailable</h3>
                    <p>Open a valid Untl file to see the app here.</p>
                    <button onClick={() => fileInput.current?.click()}>Open a file</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
