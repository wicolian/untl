import { Select } from "@/ui/Select";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileCode2,
  FileJson,
  FolderArchive,
  GitBranch,
  Plus,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError, demoEnd } from "./api";
import "./importApp.css";

type MapField = {
  name: string;
  type: string;
  required?: boolean;
  unique?: boolean;
};
type MapObject = {
  id: string;
  name: string;
  kind: string;
  fields: MapField[];
};
type Binding = {
  object: string;
  fields: string[];
  access: "read" | "write";
  reason?: string;
};
type Warning = { kind: string; detail: string; message: string };
type SignIn =
  | { mode: "open" }
  | { mode: "domain"; domain: string }
  | { mode: "emails"; emails: string[] };
type RowRule =
  | { mode: "all" }
  | { mode: "assigned" }
  | { mode: "match"; field: string };
type ManifestAction = {
  name: string;
  label?: string;
  ownerOnly?: boolean;
  code?: string;
};
type ManifestValue = {
  version: 1;
  name: string;
  html?: string;
  files?: Record<string, string>;
  entry?: string;
  data: { object: string; fields: string[]; access: "read" | "write" }[];
  actions: ManifestAction[];
  roles: { signIn: SignIn };
  rowRule: RowRule;
  until: { kind: "date"; at: number };
};
type Proposal = {
  manifest: ManifestValue;
  bindings: Binding[];
  warnings: Warning[];
  rewrites: string[];
};
type Created = {
  id: string;
  title?: string;
  warnings?: Warning[];
  manifest?: ManifestValue;
};
type Source = "html" | "zip" | "github" | "manifest";

const SOURCES: { id: Source; label: string; icon: typeof Upload; hint: string }[] = [
  {
    id: "html",
    label: "HTML page",
    icon: FileCode2,
    hint: "One HTML file, pasted or uploaded.",
  },
  {
    id: "zip",
    label: "Project zip",
    icon: FolderArchive,
    hint: "A static build, or source with a built dist folder.",
  },
  {
    id: "github",
    label: "GitHub repo",
    icon: GitBranch,
    hint: "A public repository URL. Only codeload.github.com is fetched.",
  },
  {
    id: "manifest",
    label: "Manifest",
    icon: FileJson,
    hint: "An untl.json manifest from another app.",
  },
];

function message(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof SyntaxError) return "That file is not valid JSON.";
  return e instanceof Error ? e.message : "Could not read this app.";
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): number {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

async function readZip(file: File): Promise<Proposal> {
  let response: Response;
  try {
    response = await fetch("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: file,
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    throw new Error("Connection lost. Check your network and try again.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload)
    throw new Error(payload?.error || "Could not read this zip.");
  return payload as Proposal;
}

export default function ImportPage({
  onOpen,
  onMap,
}: {
  onOpen: (id: string) => void;
  onMap: () => void;
}) {
  const [source, setSource] = useState<Source>("html");
  const [htmlText, setHtmlText] = useState("");
  const [manifestText, setManifestText] = useState("");
  const [github, setGithub] = useState("");
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [objects, setObjects] = useState<MapObject[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [name, setName] = useState("");
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [signInMode, setSignInMode] = useState<SignIn["mode"]>("open");
  const [signInDomain, setSignInDomain] = useState("");
  const [signInEmails, setSignInEmails] = useState("");
  const [rowMode, setRowMode] = useState<RowRule["mode"]>("all");
  const [rowField, setRowField] = useState("");
  const expiry = demoEnd();
  const [until, setUntil] = useState("");
  const [addObject, setAddObject] = useState("");
  const htmlFile = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const manifestFile = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<{ objects: MapObject[] }>("/api/map")
      .then((data) =>
        setObjects(
          (data.objects ?? []).filter(
            (o) => o.kind === "object" || o.kind === "table",
          ),
        ),
      )
      .catch(() => {});
  }, []);

  const objectByName = useMemo(() => {
    const map = new Map<string, MapObject>();
    for (const o of objects) map.set(o.name, o);
    return map;
  }, [objects]);

  const allBoundFields = useMemo(() => {
    const seen = new Set<string>();
    for (const b of bindings) for (const f of b.fields) seen.add(f);
    return [...seen];
  }, [bindings]);

  const unboundObjects = useMemo(
    () =>
      [...objectByName.values()].filter(
        (o) => !bindings.some((b) => b.object === o.name),
      ),
    [objectByName, bindings],
  );

  function startReview(res: Proposal) {
    const m = res.manifest;
    setProposal(res);
    setCreated(null);
    setName(m.name);
    setBindings(
      res.bindings.map((b) => ({
        object: b.object,
        fields: [...b.fields],
        access: b.access,
        reason: b.reason,
      })),
    );
    const signIn = m.roles?.signIn ?? { mode: "open" };
    setSignInMode(signIn.mode);
    setSignInDomain(signIn.mode === "domain" ? signIn.domain : "");
    setSignInEmails(signIn.mode === "emails" ? signIn.emails.join("\n") : "");
    const rule = m.rowRule ?? { mode: "all" };
    setRowMode(rule.mode);
    setRowField(rule.mode === "match" ? rule.field : "");
    setUntil(toLocalInput(Math.min(m.until?.at || Date.now() + 30 * 86_400_000, demoEnd() ?? Infinity)));
    setError("");
  }

  async function read() {
    setError("");
    setBusy(true);
    try {
      let res: Proposal;
      if (source === "html") {
        if (!htmlText.trim()) throw new Error("Paste an HTML page or choose a file.");
        res = await api<Proposal>("/api/import", { html: htmlText });
      } else if (source === "github") {
        if (!github.trim()) throw new Error("Enter a public GitHub repository address.");
        res = await api<Proposal>("/api/import", { github: github.trim() });
      } else if (source === "zip") {
        if (!zipFile) throw new Error("Choose a zip file.");
        res = await readZip(zipFile);
      } else {
        if (!manifestText.trim()) throw new Error("Paste a manifest or choose a file.");
        let parsed: unknown;
        try {
          parsed = JSON.parse(manifestText);
        } catch {
          throw new Error("That manifest is not valid JSON.");
        }
        res = await api<Proposal>("/api/import", { manifest: parsed });
      }
      startReview(res);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!proposal) return;
    setError("");
    setConfirming(true);
    try {
      const signIn: SignIn =
        signInMode === "domain"
          ? { mode: "domain", domain: signInDomain.trim() }
          : signInMode === "emails"
            ? {
                mode: "emails",
                emails: signInEmails
                  .split(/[\s,;]+/)
                  .map((e) => e.trim())
                  .filter(Boolean),
              }
            : { mode: "open" };
      const rowRule: RowRule =
        rowMode === "match" ? { mode: "match", field: rowField } : { mode: rowMode };
      const manifest: ManifestValue = {
        ...proposal.manifest,
        name: name.trim(),
        data: bindings.map((b) => ({
          object: b.object,
          fields: [...b.fields].sort(),
          access: b.access,
        })),
        roles: { signIn },
        rowRule,
        until: { kind: "date", at: fromLocalInput(until) },
      };
      const app = await api<Created>("/api/import", { manifest, confirm: true });
      setCreated(app);
      setProposal(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setConfirming(false);
    }
  }

  function reset() {
    setProposal(null);
    setCreated(null);
    setError("");
    setHtmlText("");
    setManifestText("");
    setGithub("");
    setZipFile(null);
  }

  function toggleField(object: string, field: string) {
    setBindings((list) =>
      list.map((b) => {
        if (b.object !== object) return b;
        const has = b.fields.includes(field);
        const fields = has
          ? b.fields.filter((f) => f !== field)
          : [...b.fields, field];
        return { ...b, fields };
      }),
    );
  }

  function addBinding() {
    const obj = objectByName.get(addObject);
    if (!obj) return;
    const fields = obj.fields
      .map((f) => f.name)
      .filter((f) => f !== "id")
      .slice(0, 24);
    setBindings((list) => [
      ...list,
      { object: obj.name, fields, access: "read" },
    ]);
    setAddObject("");
  }

  function onHtmlFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => setHtmlText(text));
  }

  function onManifestFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => setManifestText(text));
  }

  function onZipFile(e: ChangeEvent<HTMLInputElement>) {
    setZipFile(e.target.files?.[0] ?? null);
  }

  if (created) {
    const granted = created.manifest?.data?.length ?? 0;
    return (
      <section className="import-page">
        <div className="import-head">
          <span className="import-kicker">
            <Check size={14} /> Imported
          </span>
          <h1>{created.title || name || "Your app"} is running on Untl</h1>
          <p>
            It has a share link, a deadline and the same sandbox as every other
            app. Untl actions and map bindings come from its manifest.
          </p>
        </div>
        <div className="import-card import-done">
          {granted > 0 && (
            <div className="import-note">
              <strong>Map access starts off.</strong> Grant read or write for
              this app's bound objects on the Business map before people use it.
            </div>
          )}
          {!!created.warnings?.length && (
            <Warnings list={created.warnings} />
          )}
          <div className="import-actions">
            <button className="u-primary" onClick={() => onOpen(created.id)}>
              Open app <ArrowRight size={16} />
            </button>
            {granted > 0 && (
              <button className="import-quiet" onClick={onMap}>
                Business map
              </button>
            )}
            <button className="import-quiet" onClick={reset}>
              Import another
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (proposal) {
    return (
      <section className="import-page">
        <div className="import-head">
          <button className="import-back" onClick={() => setProposal(null)}>
            Back
          </button>
          <h1>Review before import</h1>
          <p>
            Check what the app can read and who can see each row.
            Nothing runs until you import it.
          </p>
        </div>
        {error && (
          <div className="import-error" role="alert">
            {error}
          </div>
        )}
        <div className="import-card">
          <label className="import-field">
            <span>App name</span>
            <input
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              aria-label="App name"
            />
          </label>

          <div className="import-section">
            <div className="import-section-head">
              <h2>Map objects this app may read</h2>
              <span className="import-count">{bindings.length}</span>
            </div>
            {bindings.length === 0 ? (
              <p className="import-muted">
                No map objects were matched. Add one if this app should read
                your workspace data.
              </p>
            ) : (
              <div className="import-bindings">
                {bindings.map((b) => {
                  const obj = objectByName.get(b.object);
                  const fields = obj
                    ? obj.fields.map((f) => f.name).filter((f) => f !== "id")
                    : b.fields;
                  return (
                    <div className="import-binding" key={b.object}>
                      <div className="import-binding-head">
                        <strong>{b.object}</strong>
                        <div className="import-binding-tools">
                          <Select
                            aria-label={`Access for ${b.object}`}
                            value={b.access}
                            onValueChange={(nextValue) =>
                              setBindings((list) =>
                                list.map((item) =>
                                  item.object === b.object
                                    ? {
                                        ...item,
                                        access: nextValue as "read" | "write",
                                      }
                                    : item,
                                ),
                              )
                            }
                          >
                            <option value="read">Read</option>
                            <option value="write">Read and write</option>
                          </Select>
                          <button
                            className="u-icon"
                            aria-label={`Remove ${b.object}`}
                            onClick={() =>
                              setBindings((list) =>
                                list.filter((item) => item.object !== b.object),
                              )
                            }
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </div>
                      {b.reason && (
                        <small className="import-muted">{b.reason}</small>
                      )}
                      <div className="import-fields">
                        {fields.map((field) => (
                          <label key={field} className="import-chip">
                            <input
                              type="checkbox"
                              checked={b.fields.includes(field)}
                              onChange={() => toggleField(b.object, field)}
                            />
                            <span>{field}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {unboundObjects.length > 0 && (
              <div className="import-add">
                <Select
                  aria-label="Map object to add"
                  value={addObject}
                  onValueChange={(nextValue) => setAddObject(nextValue)}
                >
                  <option value="">Add a map object…</option>
                  {unboundObjects.map((o) => (
                    <option key={o.name} value={o.name}>
                      {o.name}
                    </option>
                  ))}
                </Select>
                <button
                  className="import-quiet"
                  disabled={!addObject}
                  onClick={addBinding}
                >
                  <Plus size={15} /> Add
                </button>
              </div>
            )}
          </div>

          {!!proposal.manifest.actions?.length && (
            <div className="import-section">
              <div className="import-section-head">
                <h2>Actions</h2>
                <span className="import-count">
                  {proposal.manifest.actions.length}
                </span>
              </div>
              <ul className="import-plain">
                {proposal.manifest.actions.map((a) => (
                  <li key={a.name}>
                    <strong>{a.label || a.name}</strong>
                    <code>{a.name}</code>
                    {a.ownerOnly && <small>Owner only</small>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="import-grid">
            <label className="import-field">
              <span>Who may sign in</span>
              <Select
                value={signInMode}
                onValueChange={(nextValue) =>
                  setSignInMode(nextValue as SignIn["mode"])
                }
              >
                <option value="open">Anyone with the email code</option>
                <option value="domain">One email domain</option>
                <option value="emails">Listed emails</option>
              </Select>
            </label>
            {signInMode === "domain" && (
              <label className="import-field">
                <span>Email domain</span>
                <input
                  value={signInDomain}
                  placeholder="example.com"
                  onChange={(e) => setSignInDomain(e.target.value)}
                />
              </label>
            )}
            {signInMode === "emails" && (
              <label className="import-field import-wide">
                <span>Emails, one per line</span>
                <textarea
                  rows={3}
                  value={signInEmails}
                  placeholder="ari@example.com"
                  onChange={(e) => setSignInEmails(e.target.value)}
                />
              </label>
            )}
            <label className="import-field">
              <span>Rows</span>
              <Select
                value={rowMode}
                onValueChange={(nextValue) => setRowMode(nextValue as RowRule["mode"])}
              >
                <option value="all">Every signed-in person sees all rows</option>
                <option value="assigned">Rows assigned per person</option>
                <option value="match">Match a field to the signed-in email</option>
              </Select>
            </label>
            {rowMode === "match" && (
              <label className="import-field">
                <span>Row field</span>
                <Select
                  value={rowField}
                  onValueChange={(nextValue) => setRowField(nextValue)}
                >
                  <option value="">Choose a field…</option>
                  {allBoundFields.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label className="import-field">
              <span>Ends</span>
              <input
                type="datetime-local"
                max={expiry ? toLocalInput(expiry) : undefined}
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </label>
          </div>

          {!!proposal.warnings.length && <Warnings list={proposal.warnings} />}
          {!!proposal.rewrites.length && (
            <div className="import-section">
              <div className="import-section-head">
                <h2>Storage mapped to Untl</h2>
              </div>
              <p className="import-muted">
                These browser storage calls now read and save Untl shared state:
              </p>
              <ul className="import-plain import-rewrites">
                {proposal.rewrites.map((r) => (
                  <li key={r}>
                    <code>{r}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="import-actions import-sticky">
          <button
            className="u-primary"
            disabled={confirming || !name.trim() || !until}
            onClick={() => void confirm()}
          >
            {confirming ? "Importing…" : "Import app"} <ArrowRight size={16} />
          </button>
          <button
            className="import-quiet"
            disabled={confirming}
            onClick={() => setProposal(null)}
          >
            Cancel
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="import-page">
      <div className="import-head">
        <h1>Import an app</h1>
        <p>
          Bring an existing app into your workspace. Review what it can read,
          who can sign in and when it closes before you import.
        </p>
      </div>
      {error && (
        <div className="import-error" role="alert">
          {error}
        </div>
      )}
      <div className="import-card">
        <div className="import-tabs" role="tablist" aria-label="App source">
          {SOURCES.map((s) => {
            const Icon = s.icon;
            const active = source === s.id;
            return (
              <button
                key={s.id}
                role="tab"
                aria-selected={active}
                className={"import-tab" + (active ? " active" : "")}
                onClick={() => setSource(s.id)}
              >
                <Icon size={17} />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>
        <p className="import-hint">
          {SOURCES.find((s) => s.id === source)?.hint}
        </p>
        {source === "html" && (
          <div className="import-source">
            <textarea
              className="import-code"
              aria-label="HTML page"
              rows={10}
              placeholder="<!doctype html>…"
              value={htmlText}
              onChange={(e) => setHtmlText(e.target.value)}
            />
            <div className="import-actions">
              <button
                className="import-quiet"
                onClick={() => htmlFile.current?.click()}
              >
                <Upload size={15} /> Choose HTML file
              </button>
              <input
                ref={htmlFile}
                type="file"
                accept=".html,.htm,text/html"
                hidden
                onChange={onHtmlFile}
              />
            </div>
          </div>
        )}
        {source === "zip" && (
          <div className="import-source">
            <button
              className="import-drop"
              onClick={() => zipInput.current?.click()}
            >
              <FolderArchive size={22} />
              <strong>{zipFile ? zipFile.name : "Choose a zip export"}</strong>
              <small>Up to 5 MB. No links, no paths outside the archive.</small>
            </button>
            <input
              ref={zipInput}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={onZipFile}
            />
          </div>
        )}
        {source === "github" && (
          <div className="import-source">
            <label className="import-field">
              <span>Public repository</span>
              <input
                aria-label="GitHub repository"
                placeholder="https://github.com/owner/repo"
                value={github}
                onChange={(e) => setGithub(e.target.value)}
              />
            </label>
            <p className="import-muted">
              Untl fetches the archive from codeload.github.com only and looks
              for the built dist or a static index.html.
            </p>
          </div>
        )}
        {source === "manifest" && (
          <div className="import-source">
            <textarea
              className="import-code"
              aria-label="Manifest JSON"
              rows={10}
              placeholder='{"version":1,"name":"Deal room",…}'
              value={manifestText}
              onChange={(e) => setManifestText(e.target.value)}
            />
            <div className="import-actions">
              <button
                className="import-quiet"
                onClick={() => manifestFile.current?.click()}
              >
                <Upload size={15} /> Choose manifest file
              </button>
              <input
                ref={manifestFile}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={onManifestFile}
              />
            </div>
          </div>
        )}
      </div>
      <div className="import-actions import-sticky">
        <button
          className="u-primary"
          disabled={busy}
          onClick={() => void read()}
        >
          {busy ? "Reading app…" : "Read app"} <ArrowRight size={16} />
        </button>
        <p className="import-muted">
          Imported code is a static front end. No server code is carried.
        </p>
      </div>
    </section>
  );
}

function Warnings({ list }: { list: Warning[] }) {
  return (
    <div className="import-warnings">
      <div className="import-section-head">
        <h2 className="import-warn-title">
          <AlertTriangle size={15} /> Warnings
        </h2>
        <span className="import-count">{list.length}</span>
      </div>
      <ul>
        {list.map((w) => (
          <li key={w.message}>{w.message}</li>
        ))}
      </ul>
    </div>
  );
}
