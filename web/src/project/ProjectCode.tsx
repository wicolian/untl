import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FilePlus2,
  FileJson,
  Folder,
  FolderOpen,
  Hammer,
  Lock,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "../api";
import GitHubSync from "../editor/GitHubSync";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "../editor/MoreMenu";
import { CodeStatus, CodeTools } from "./CodeTools";
import type { Problem } from "./CodeEditor";
import "./project-code.css";

const CodeEditor = lazy(() => import("./CodeEditor"));

type Files = Record<string, string>;
type Template = { path: string; bytes: number; locked: boolean };
type Tree = {
  kind: "project" | "page";
  n: number;
  title: string;
  files: Files;
  made: string[];
  template: Template[];
  canEdit: boolean;
};
type BuildReply = {
  ok: boolean;
  file?: string;
  files?: Files;
  diagnostics?: Problem[];
  log?: string;
  error?: string;
  version?: { n: number };
};

const MANIFEST = "untl.json";
const MAX_ZIP = 5 * 1024 * 1024;

type Node = { name: string; path: string; children?: Node[] };

function buildTree(paths: string[]): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const path of paths) {
    const parts = path.split("/");
    let at = root;
    parts.forEach((part, i) => {
      const sub = parts.slice(0, i + 1).join("/");
      const leaf = i === parts.length - 1;
      let next = at.children!.find((c) => c.name === part && !!c.children === !leaf);
      if (!next) {
        next = leaf ? { name: part, path: sub } : { name: part, path: sub, children: [] };
        at.children!.push(next);
      }
      at = next;
    });
  }
  const sort = (nodes: Node[]) => {
    nodes.sort((a, b) =>
      !!a.children === !!b.children ? a.name.localeCompare(b.name) : a.children ? -1 : 1,
    );
    nodes.forEach((n) => n.children && sort(n.children));
  };
  sort(root.children!);
  return root.children!;
}

// Folders that hold what Untl provides start closed, so the app's own files lead.
const CLOSED = new Set(["src/components/ui", "src/kit", "src/lib"]);

function same(a: Files, b: Files) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

type Props = {
  projectId: string | null;
  archivedVersion?: number;
  // Changes when chat or a restore makes a new version, so the view reloads.
  refresh?: unknown;
  // Shown for a one-page app, which has no project files.
  fallback: ReactNode;
  split: boolean;
  onPreview: () => void;
  preview: (file: string) => ReactNode;
  onSaved: (file: string, message: string, version?: number) => void;
  onDirty?: (dirty: boolean) => void;
};

export default function ProjectCode({ projectId, archivedVersion, refresh, fallback, preview, onSaved, onDirty, split, onPreview }: Props) {
  const [wrap, setWrap] = useState(true);
  const [tree, setTree] = useState<Tree | null>(null);
  const [files, setFiles] = useState<Files>({});
  const [saved, setSaved] = useState<Files>({});
  const [made, setMade] = useState<string[]>([]);
  const [extra, setExtra] = useState<Files>({});
  const [open, setOpen] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const [closed, setClosed] = useState<Set<string>>(() => new Set(CLOSED));
  const [problems, setProblems] = useState<Problem[]>([]);
  const [log, setLog] = useState("");
  const [page, setPage] = useState("");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState<{ tone: "ok" | "bad" | "info"; text: string } | null>(null);
  const [message, setMessage] = useState("");
  const [jump, setJump] = useState<{ line: number; col: number; seq: number }>();
  const [loadError, setLoadError] = useState("");
  const zipInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoadError("");
    if (!projectId) return;
    try {
      let latest = archivedVersion;
      if (!latest) {
        const { versions } = await api<{ versions: { n: number }[] }>(`/api/projects/${projectId}`);
        latest = versions.at(-1)?.n;
      }
      if (!latest) {
        setTree({ kind: "page", n: 0, title: "", files: {}, made: [], template: [], canEdit: false });
        return;
      }
      const [t, v] = await Promise.all([
        api<Tree>(`/api/projects/${projectId}/files/${latest}`),
        api<{ file: string }>(`/api/projects/${projectId}/versions/${latest}`),
      ]);
      setTree(t);
      setFiles(t.files);
      setSaved(t.files);
      setMade(t.made);
      setPage(v.file);
      setProblems([]);
      const first = t.files["src/App.tsx"] !== undefined ? "src/App.tsx" : Object.keys(t.files)[0];
      setOpen((o) => {
        const kept = o.filter((p) => p in t.files || p === MANIFEST);
        return kept.length ? kept : first ? [first] : [];
      });
      setActive((a) => (a && (a in t.files || a === MANIFEST) ? a : first ?? ""));
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [projectId, archivedVersion]);

  useEffect(() => {
    void load();
  }, [load, refresh]);

  const dirty = !same(files, saved);
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);

  const template = useMemo(() => new Map((tree?.template ?? []).map((t) => [t.path, t])), [tree]);
  const paths = useMemo(() => {
    const all = new Set<string>([MANIFEST, ...Object.keys(files), ...template.keys()]);
    return [...all];
  }, [files, template]);
  const nodes = useMemo(() => buildTree(paths), [paths]);

  const editable = !archivedVersion && !!tree?.canEdit;
  const lockedPath = (p: string) =>
    p === MANIFEST || made.includes(p) || (!(p in files) && !!template.get(p)?.locked);
  const textOf = (p: string) => (p in files ? files[p] : extra[p]);

  async function fetchExtra(p: string) {
    if (p in files || p in extra) return;
    try {
      const text =
        p === MANIFEST
          ? JSON.stringify(
              await api<unknown>(`/api/projects/${projectId}/files/${tree?.n}/manifest`),
              null,
              2,
            )
          : (await api<{ text: string }>(`/api/build-template?path=${encodeURIComponent(p)}`)).text;
      setExtra((x) => ({ ...x, [p]: text }));
    } catch (e) {
      setStatus({ tone: "bad", text: (e as Error).message });
    }
  }

  function openFile(p: string) {
    void fetchExtra(p);
    setOpen((o) => (o.includes(p) ? o : [...o, p]));
    setActive(p);
  }

  function closeTab(p: string) {
    setOpen((o) => {
      const next = o.filter((x) => x !== p);
      if (active === p) setActive(next[next.length - 1] ?? "");
      return next;
    });
  }

  function change(p: string, text: string) {
    if (!editable || lockedPath(p)) return;
    setFiles((f) => (f[p] === text ? f : { ...f, [p]: text }));
  }

  function newFile() {
    const name = window.prompt(
      "New file path, under src/. For example src/components/Board.tsx",
      "src/components/",
    );
    if (!name) return;
    const p = name.trim();
    if (!/^src\/[A-Za-z0-9_./-]+\.(tsx|ts|css|json|svg)$/.test(p) || p.split("/").some((s) => s === ".." || s === "." || s === "")) {
      setStatus({ tone: "bad", text: "Use a path under src/ that ends in .tsx, .ts, .css, .json or .svg." });
      return;
    }
    if (p.startsWith("src/components/ui/") || p.startsWith("src/kit/") || p === "src/lib/untl.ts") {
      setStatus({ tone: "bad", text: `${p} is locked. Put your own component in src/components/.` });
      return;
    }
    if (p in files || template.has(p)) {
      openFile(p);
      return;
    }
    const base = p.split("/").pop()!.replace(/\.\w+$/, "").replace(/[^A-Za-z0-9]/g, "");
    const starter = p.endsWith(".tsx")
      ? `export function ${base.charAt(0).toUpperCase() + base.slice(1) || "Part"}() {\n  return <div />;\n}\n`
      : "";
    setFiles((f) => ({ ...f, [p]: starter }));
    openFile(p);
  }

  function removeFile(p: string) {
    if (!window.confirm(`Delete ${p}? You can get it back from History.`)) return;
    setFiles((f) => {
      const next = { ...f };
      delete next[p];
      return next;
    });
    closeTab(p);
  }

  function showProblems(list: Problem[]) {
    setProblems(list);
    const first = list.find((d) => d.file);
    if (first) {
      openFile(first.file);
      setJump({ line: first.line, col: first.col, seq: Date.now() });
    }
  }

  async function run(save: boolean) {
    if (!editable || busy) return;
    setBusy(save ? "Saving" : "Building");
    setStatus({ tone: "info", text: save ? "Building and saving…" : "Building…" });
    setLog("");
    const own: Files = {};
    for (const [p, text] of Object.entries(files)) if (!made.includes(p)) own[p] = text;
    const msg = message.trim() || "Edited in Code";
    try {
      const reply = await api<BuildReply>(`/api/projects/${projectId}/files`, {
        files: own,
        message: msg,
        save,
      });
      finish(reply, save, msg);
    } catch (e) {
      setStatus({ tone: "bad", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  function finish(reply: BuildReply, save: boolean, msg: string) {
    if (!reply.ok) {
      const list = reply.diagnostics ?? [];
      setLog(reply.log ?? "");
      showProblems(list);
      setStatus({
        tone: "bad",
        text: reply.error
          ? reply.error
          : list.length
            ? `Build failed: ${list.length} ${list.length === 1 ? "problem" : "problems"}. Nothing was saved.`
            : "Build failed. Nothing was saved. See the log below.",
      });
      return;
    }
    setProblems([]);
    if (reply.file) setPage(reply.file);
    if (reply.files) {
      setFiles(reply.files);
      setMade(Object.keys(reply.files).filter((p) => made.includes(p)));
    }
    if (save && reply.version && reply.files && reply.file) {
      setSaved(reply.files);
      setMessage("");
      setStatus({ tone: "ok", text: `Saved as version ${reply.version.n}.` });
      onSaved(reply.file, msg, reply.version.n);
    } else {
      onPreview();
      setStatus({ tone: "ok", text: "Built. The preview shows your changes. Save to keep them." });
    }
  }

  async function importZip(file: File) {
    if (file.size > MAX_ZIP) {
      setStatus({ tone: "bad", text: "The zip is over 5 MB." });
      return;
    }
    setBusy("Importing");
    setStatus({ tone: "info", text: "Importing and building…" });
    try {
      const response = await fetch(`/api/projects/${projectId}/files/import`, {
        method: "POST",
        body: file,
        headers: { "Content-Type": "application/zip" },
        credentials: "same-origin",
        cache: "no-store",
      });
      const reply = (await response.json().catch(() => null)) as (BuildReply & { error?: string }) | null;
      if (!response.ok || !reply) throw new ApiError(reply?.error || "The zip could not be imported.", response.status);
      finish(reply, true, "Imported a project zip");
    } catch (e) {
      setStatus({ tone: "bad", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  function download(href: string) {
    const link = document.createElement("a");
    link.href = href;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  if (loadError)
    return (
      <div className="pc-empty" role="alert">
        <strong>The project files did not load</strong>
        <p>{loadError}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  if (!projectId) return <>{fallback}</>;
  if (!tree)
    return (
      <div className="pc-empty" role="status">
        <p>Loading the project files…</p>
      </div>
    );
  if (tree.kind === "page") return <>{fallback}</>;

  const activeText = active ? textOf(active) : undefined;
  const activeProblems = problems.filter((p) => p.file === active);
  const changed = Object.keys({ ...files, ...saved }).filter((p) => files[p] !== saved[p] && !made.includes(p));

  const renderNodes = (list: Node[], depth: number): ReactNode =>
    list.map((node) => {
      if (node.children) {
        const shut = closed.has(node.path);
        return (
          <li key={node.path}>
            <button
              className="pc-row"
              style={{ paddingLeft: 8 + depth * 12 }}
              aria-expanded={!shut}
              onClick={() =>
                setClosed((c) => {
                  const next = new Set(c);
                  if (shut) next.delete(node.path);
                  else next.add(node.path);
                  return next;
                })
              }
            >
              {shut ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              {shut ? <Folder size={14} /> : <FolderOpen size={14} />}
              <span>{node.name}</span>
            </button>
            {!shut && <ul>{renderNodes(node.children, depth + 1)}</ul>}
          </li>
        );
      }
      const p = node.path;
      const own = p in files;
      const isMade = made.includes(p);
      const locked = lockedPath(p);
      const count = problems.filter((d) => d.file === p).length;
      return (
        <li key={p}>
          <button
            className={"pc-row pc-file" + (active === p ? " is-active" : "") + (own && !isMade ? " is-own" : "")}
            style={{ paddingLeft: 22 + depth * 12 }}
            onClick={() => openFile(p)}
            title={p}
          >
            {p === MANIFEST ? <FileJson size={14} /> : isMade ? <Sparkles size={14} /> : <FileCode2 size={14} />}
            <span>{node.name}</span>
            {count > 0 && <span className="pc-count">{count}</span>}
            {files[p] !== saved[p] && !isMade && <span className="pc-dot" aria-label="changed" />}
            {locked && !isMade && p !== MANIFEST && <Lock size={12} className="pc-lock" aria-label="locked" />}
          </button>
        </li>
      );
    });

  const note = !active
    ? ""
    : active === MANIFEST
      ? "The app manifest. Untl writes it from the app; import it with POST /api/import."
      : made.includes(active)
        ? "Made from src/untl.json and your code on every save. Change src/untl.json instead."
        : !(active in files) && template.get(active)?.locked
          ? "Provided by Untl and locked. Make your own component in src/components/."
          : !(active in files) && template.has(active)
            ? "From the Untl template. Your edit makes it your own file."
            : "";

  return (
    <section className="pc" aria-label="Project code">
      <div className="pc-bar">
        <div className="pc-where">
          <strong>Version {tree.n}</strong>
          <span>
            {Object.keys(files).filter((p) => !made.includes(p)).length} files
            {changed.length ? `, ${changed.length} changed` : ""}
          </span>
        </div>
        <div className="pc-actions">
          <MoreMenu label="File" labelled items={[
            { label: "Download zip", icon: Download, onSelect: () => download(`/api/projects/${projectId}/files/${tree.n}/zip`) },
            ...(editable ? [{ label: "Import zip", icon: Upload, disabled: !!busy, onSelect: () => zipInput.current?.click() }] : []),
          ]} />
          {editable && (
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void run(false)}>
              <Hammer data-icon="inline-start" /> {busy === "Building" ? "Building…" : "Build and preview"}
            </Button>
          )}
        </div>
        <input
          ref={zipInput}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importZip(f);
          }}
        />
      </div>
      {!editable && (
        <p className="pc-note" role="status">
          {archivedVersion
            ? "This app has ended. You can read or download the published code. Split view uses temporary data."
            : "You can read this code. Ask an owner or builder to change it."}
        </p>
      )}
      {!archivedVersion && (
        <GitHubSync
          projectId={projectId}
          refresh={tree.n}
          onPulled={(file, n) => {
            void load();
            if (file) onSaved(file, "Pulled from GitHub", n);
          }}
        />
      )}
      {status && (
        <p className={"pc-status is-" + status.tone} role={status.tone === "bad" ? "alert" : "status"}>
          {status.text}
        </p>
      )}
      <div className={split ? "pc-body" : "pc-body pc-code-only"}>
        <nav className="pc-tree" aria-label="Files">
          <div className="pc-tree-head">
            <span>Files</span>
            {editable && (
              <Button variant="ghost" size="icon-xs" aria-label="New file" title="New file" onClick={newFile}>
                <FilePlus2 />
              </Button>
            )}
          </div>
          <ul>{renderNodes(nodes, 0)}</ul>
        </nav>
        <div className="pc-main">
          <div className="pc-file-head">
            <div className="pc-tabs" role="tablist" aria-label="Open files">
              {open.map((p) => (
                <div key={p} className={"pc-tab" + (p === active ? " is-active" : "")}>
                  <button role="tab" aria-selected={p === active} onClick={() => setActive(p)} title={p}>
                    {p.split("/").pop()}
                    {files[p] !== saved[p] && !made.includes(p) && <span className="pc-dot" aria-label="changed" />}
                  </button>
                  <button className="pc-tab-close" aria-label={`Close ${p}`} onClick={() => closeTab(p)}>
                    <X size={12} />
                  </button>
                </div>
              ))}
              {active && editable && active in files && !made.includes(active) && active !== "src/App.tsx" && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="pc-tab-delete"
                  aria-label={`Delete ${active}`}
                  title="Delete this file"
                  onClick={() => removeFile(active)}
                >
                  <Trash2 />
                </Button>
              )}
            </div>
            {active && activeText !== undefined && (
              <>
                <span className="code-lines">{activeText.split("\n").length} lines</span>
                <CodeTools key={active} text={activeText} wrap={wrap} onWrap={setWrap} />
              </>
            )}
          </div>
          {note && <p className="pc-file-note">{note}</p>}
          <div className="pc-editor">
            {active && activeText !== undefined ? (
              <Suspense fallback={<p className="pc-loading">Loading the editor…</p>}>
                <CodeEditor
                  path={active}
                  wrap={wrap}
                  value={activeText}
                  readOnly={!editable || lockedPath(active)}
                  problems={activeProblems}
                  jump={jump}
                  onChange={change}
                  onSave={() => void run(true)}
                />
              </Suspense>
            ) : (
              <p className="pc-loading">{active ? "Loading…" : "Open a file from the list."}</p>
            )}
          </div>
          {(problems.length > 0 || log) && (
            <div className="pc-problems" aria-label="Problems">
              <div className="pc-problems-head">
                <strong>
                  {problems.length} {problems.length === 1 ? "problem" : "problems"}
                </strong>
                <button className="u-link" onClick={() => { setProblems([]); setLog(""); }}>
                  Hide
                </button>
              </div>
              <ul>
                {problems.map((d, i) => (
                  <li key={i}>
                    <button
                      onClick={() => {
                        openFile(d.file);
                        setJump({ line: d.line, col: d.col, seq: Date.now() });
                      }}
                    >
                      <code>
                        {d.file}:{d.line}
                        {d.col ? ":" + d.col : ""}
                      </code>
                      <span>{d.message}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {log && problems.length === 0 && <pre className="pc-log">{log}</pre>}
            </div>
          )}
          <CodeStatus language={active.split(".").pop()?.toUpperCase() ?? ""} dirty={dirty}>
            {editable && dirty && (
              <form className="code-save" onSubmit={(event) => {
                event.preventDefault();
                void run(true);
              }}>
                <input
                  value={message}
                  maxLength={120}
                  placeholder="What changed (optional)"
                  aria-label="Version message"
                  onChange={(e) => setMessage(e.target.value)}
                />
                <button type="submit" disabled={!!busy}>
                  {busy === "Saving" ? "Saving…" : "Save version"}
                </button>
              </form>
            )}
          </CodeStatus>
        </div>
        {split && (
          <div className="pc-preview">
            <div className="pc-preview-head">
              <span>{dirty ? "Preview of your last build" : "Preview"}</span>
            </div>
            <div className="pc-preview-frame">{page ? preview(page) : null}</div>
          </div>
        )}
      </div>
    </section>
  );
}
