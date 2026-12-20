import { Select } from "@/ui/Select";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CircleCheck,
  FileCode2,
  Globe,
  LifeBuoy,
  Lock,
  Plus,
  Search,
  X,
} from "lucide-react";
import { api } from "./api";
import "./gallery.css";

type Kind = "app" | "standin";
type RowRule = { kind: string };
type Manifest = {
  bindings?: Record<string, { object: string; access: string }>;
  actions?: { name: string; label: string; tool: string }[];
  roles?: { ownerOnly?: string[] };
  rowRule?: RowRule;
  end?: { kind: string };
  gap?: string;
  slot?: { kind: string; example: string };
  until?: { kind: string; detail: string };
  scorecard?: { shows: string[]; question: string };
};
type Template = {
  id: string;
  kind: Kind;
  title: string;
  description: string;
  published: boolean;
  publishedAt: number | null;
  createdAt: number;
  updatedAt: number;
  manifest: Manifest;
  objects: string[];
  sample: Record<string, number>;
  builtin: boolean;
  mine?: boolean;
};
type AppSummary = {
  id: string;
  title: string;
  createdAt: number;
  closedAt: number | null;
};
type ProjectSummary = { id: string; title: string; updated: number; app: string | null };

const tabLabels: Record<string, string> = {
  workspace: "Your workspace",
  public: "Public gallery",
  save: "Save an app",
};
const kindLabel: Record<Kind, string> = { app: "App", standin: "Stand-in" };
const rowRuleLabel: Record<string, string> = {
  link: "Anyone with the link",
  assigned: "People the owner picks",
};
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Could not save. Please try again.";

function StandinFacts({ manifest }: { manifest: Manifest }) {
  const lines: [string, string][] = [
    ["Covers", manifest.gap ?? ""],
    ["Plugs into", manifest.slot?.example ?? ""],
    ["Ends", manifest.until?.detail ?? ""],
    ["Scorecard", manifest.scorecard?.question ?? ""],
  ].filter(([, text]) => !!text) as [string, string][];
  if (!lines.length) return null;
  return (
    <dl className="gal-facts">
      {lines.map(([term, text]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function AppFacts({ manifest }: { manifest: Manifest }) {
  const objects = Object.values(manifest.bindings ?? {}).map((b) => b.object);
  const actions = (manifest.actions ?? []).map((a) => a.label).join(", ");
  return (
    <ul className="gal-facts-flat">
      <li>
        {objects.length
          ? "Uses " + objects.join(", ") + " from your map"
          : "Keeps its own rows"}
      </li>
      {actions && <li>Actions: {actions}</li>}
      <li>
        Rows: {rowRuleLabel[manifest.rowRule?.kind ?? "link"] ?? "Anyone with the link"}
      </li>
      <li>Ends on a date the owner sets</li>
    </ul>
  );
}

function AskPanel({
  missing,
  objects,
  onMap,
  onCancel,
  busy,
}: {
  missing: string[];
  objects: string[];
  onMap: (mapping: Record<string, string>) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [picks, setPicks] = useState<Record<string, string>>({});
  const picked = Object.values(picks);
  return (
    <div className="gal-ask card">
      <h3>Bind it to your map</h3>
      <p>
        This template needs {missing.length === 1 ? "an object" : "objects"} your
        map does not have yet: {missing.join(", ")}. Pick one of yours for each,
        or create the object on the Business map first.
      </p>
      {missing.map((name) => (
        <label key={name}>
          {name}
          <Select
            value={picks[name] ?? ""}
            onValueChange={(nextValue) => setPicks((prev) => ({ ...prev, [name]: nextValue }))}
          >
            <option value="">Choose an object</option>
            {objects
              .filter((o) => !picked.includes(o) || picks[name] === o)
              .map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
          </Select>
        </label>
      ))}
      <div className="gal-row">
        <button
          className="u-primary"
          disabled={busy || missing.some((name) => !picks[name])}
          onClick={() => onMap(picks)}
        >
          Open the draft
        </button>
        <button onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function TemplateCard({
  item,
  onOpen,
  onPublish,
  onUnpublish,
  onRemove,
  busy,
  error,
}: {
  item: Template;
  onOpen: (id: string) => void;
  onPublish: (item: Template) => void;
  onUnpublish: (id: string) => void;
  onRemove: (id: string) => void;
  busy: string;
  error: string;
}) {
  const Icon = item.kind === "standin" ? LifeBuoy : FileCode2;
  return (
    <div className="gal-card card">
      <div className="gal-card-head">
        <span className="gal-kind" data-kind={item.kind}>
          <Icon size={14} />
          {kindLabel[item.kind]}
        </span>
        <span className="gal-head-right">
          {item.builtin ? (
            <span className="gal-note">Example</span>
          ) : item.published ? (
            <span className="gal-note">
              <Globe size={12} /> Public
            </span>
          ) : (
            <span className="gal-note">
              <Lock size={12} /> Private
            </span>
          )}
          {!item.builtin && (
            <button
              className="u-icon"
              title={"Remove " + item.title}
              aria-label={"Remove " + item.title}
              disabled={busy === item.id}
              onClick={() => onRemove(item.id)}
            >
              <X size={14} />
            </button>
          )}
        </span>
      </div>
      <strong>{item.title}</strong>
      {item.description && <p>{item.description}</p>}
      {item.kind === "standin" ? (
        <StandinFacts manifest={item.manifest} />
      ) : (
        <AppFacts manifest={item.manifest} />
      )}
      {error && (
        <p className="gal-error" role="alert">
          {error}
        </p>
      )}
      <div className="gal-row">
        <button
          className="u-primary"
          disabled={busy === item.id}
          onClick={() => onOpen(item.id)}
        >
          {busy === item.id ? "Opening…" : "Open as draft"}
          <ArrowRight size={14} />
        </button>
        {!item.builtin && !item.published && (
          <button disabled={busy === item.id} onClick={() => onPublish(item)}>
            Publish
          </button>
        )}
        {!item.builtin && item.published && (
          <button disabled={busy === item.id} onClick={() => onUnpublish(item.id)}>
            Make private
          </button>
        )}
      </div>
    </div>
  );
}

function PublishForm({
  item,
  onDone,
  onCancel,
}: {
  item: Template;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  async function publish() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/market/publish", {
        id: item.id,
        title,
        description,
      });
      setDone(true);
      await onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gal-ask card">
      <h3>Publish to the public gallery</h3>
      <p>
        Anyone signed in to Untl will see this template. Untl checks it carries
        no rows, emails, secrets or connections before it goes public.
      </p>
      <label>
        Title
        <input
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        Description
        <textarea
          value={description}
          maxLength={2000}
          placeholder="What job this app does, in one or two sentences"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {error && (
        <p className="gal-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="gal-ok" role="status">
          <CircleCheck size={14} /> Published to the public gallery.
        </p>
      )}
      <div className="gal-row">
        <button
          className="u-primary"
          disabled={busy || !title.trim() || description.trim().length < 10}
          onClick={() => void publish()}
        >
          {busy ? "Publishing…" : "Publish"}
        </button>
        <button onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function SaveForm({ apps, projects, onSaved }: { apps: AppSummary[]; projects: ProjectSummary[]; onSaved: () => Promise<void> }) {
  const [source, setSource] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [includeSample, setIncludeSample] = useState(false);
  const [sampleRows, setSampleRows] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [removed, setRemoved] = useState<Record<string, unknown> | null>(null);
  const options = useMemo(
    () => [
      ...apps.map((a) => ({ value: "app:" + a.id, label: a.title + " (app)" })),
      ...projects
        .filter((p) => !p.app)
        .map((p) => ({ value: "project:" + p.id, label: p.title + " (draft)" })),
    ],
    [apps, projects],
  );
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const [kind, id] = source.split(":");
      let sample: Record<string, unknown> | undefined;
      if (includeSample && sampleRows.trim()) {
        sample = JSON.parse(sampleRows) as Record<string, unknown>;
      }
      const out = await api<{ template: Template; removed: Record<string, number>; cleaned: boolean }>(
        "/api/market/save",
        {
          ...(kind === "app" ? { appId: id } : { projectId: id }),
          title,
          description,
          ...(sample ? { sampleRows: sample } : {}),
          ...(sample ? { confirmSynthetic: confirmed } : {}),
        },
      );
      const names: Record<string, [string, string]> = {
        emails: ["email", "emails"],
        domains: ["domain", "domains"],
        secrets: ["secret", "secrets"],
        connections: ["connection", "connections"],
      };
      const counts = Object.entries(out.removed)
        .filter(([, n]) => n > 0)
        .map(([what, n]) => {
          const [one, many] = names[what] ?? [what, what];
          return n + " " + (n === 1 ? one : many);
        })
        .join(", ");
      setSaved(
        out.cleaned
          ? "Saved as a private template. Removed from it: " + counts + "."
          : "Saved as a private template. It was already clean.",
      );
      setRemoved(out.removed);
      setSampleRows("");
      setConfirmed(false);
      setIncludeSample(false);
      await onSaved();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const sampleReady =
    !includeSample || !sampleRows.trim() || (confirmed && !!sampleRows.trim());
  return (
    <div className="gal-save card">
      <h3>Save an app as a template</h3>
      <p>
        The template keeps the app's manifest, its pages and its actions. Rows,
        secrets, connection ids, emails and your workspace domain are removed.
        It stays private to this workspace until you publish it.
      </p>
      <label>
        App or draft
        <Select
          value={source}
          onValueChange={(nextValue) => {
            setSource(nextValue);
            const found = options.find((o) => o.value === nextValue);
            if (found && !title.trim()) setTitle(found.label.replace(" (app)", "").replace(" (draft)", ""));
          }}
        >
          <option value="">Choose an app or draft</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>
      <label>
        Title
        <input
          value={title}
          maxLength={120}
          placeholder="Customer desk template"
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        Description
        <textarea
          value={description}
          maxLength={2000}
          placeholder="What job this app does, in one or two sentences"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label className="gal-check">
        <input
          type="checkbox"
          checked={includeSample}
          onChange={(e) => setIncludeSample(e.target.checked)}
        />
        Include sample rows for the app's own tables
      </label>
      {includeSample && (
        <>
          <label>
            Sample rows (JSON, one list per table)
            <textarea
              className="gal-json"
              value={sampleRows}
              placeholder={'{"notes": [{"body": "Follow up about the renewal."}]}'}
              onChange={(e) => setSampleRows(e.target.value)}
            />
          </label>
          <label className="gal-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            These rows are made up, not real customer data
          </label>
        </>
      )}
      {error && (
        <p className="gal-error" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="gal-ok" role="status">
          <CircleCheck size={14} /> {saved}
        </p>
      )}
      {removed && (
        <details className="gal-removed">
          <summary>What was removed</summary>
          <ul>
            {Object.entries(removed).map(([what, n]) => (
              <li key={what}>
                {what}: {String(n)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="gal-row">
        <button
          className="u-primary"
          disabled={busy || !source || !title.trim() || !sampleReady}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save template"}
        </button>
      </div>
      {options.length === 0 && (
        <p className="gal-note">No apps or drafts in this workspace yet.</p>
      )}
    </div>
  );
}

export default function Gallery({
  apps,
  onOpenDraft,
  refresh,
}: {
  apps: AppSummary[];
  onOpenDraft: (id: string) => void;
  refresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState<"workspace" | "public" | "save">("workspace");
  const [workspaceTemplates, setWorkspaceTemplates] = useState<Template[] | null>(null);
  const [gallery, setGallery] = useState<Template[] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<{ id: string; missing: string[]; objects: string[] } | null>(null);
  const [publishing, setPublishing] = useState<Template | null>(null);
  const [cardError, setCardError] = useState<{ id: string; text: string } | null>(null);

  async function loadWorkspace() {
    const out = await api<{ templates: Template[] }>("/api/market/templates");
    setWorkspaceTemplates(out.templates);
  }
  async function loadGallery() {
    const out = await api<{ templates: Template[] }>("/api/market/gallery");
    setGallery(out.templates);
  }
  useEffect(() => {
    void (async () => {
      setError("");
      try {
        await Promise.all([loadWorkspace(), loadGallery()]);
        const out = await api<{ projects: ProjectSummary[] }>("/api/projects");
        setProjects(out.projects);
      } catch (e) {
        setError(message(e));
      }
    })();
  }, []);
  async function reloadAll() {
    try {
      await Promise.all([loadWorkspace(), loadGallery(), refresh()]);
    } catch {
      // The lists refresh on the next visit.
    }
  }
  async function open(id: string, objects?: Record<string, string>) {
    if (busy) return;
    setBusy(id);
    setCardError(null);
    setAsk(null);
    try {
      const out = await api<{
        opened: boolean;
        missing?: string[];
        objects?: string[];
        projectId?: string;
      }>("/api/market/open", { id, ...(objects ? { objects } : {}) });
      if (out.opened && out.projectId) {
        onOpenDraft(out.projectId);
        return;
      }
      setAsk({ id, missing: out.missing ?? [], objects: out.objects ?? [] });
    } catch (e) {
      setCardError({ id, text: message(e) });
    } finally {
      setBusy("");
    }
  }
  async function unpublish(id: string) {
    if (busy) return;
    setBusy(id);
    setCardError(null);
    try {
      await api("/api/market/unpublish", { id });
      await reloadAll();
    } catch (y) {
      setCardError({ id, text: message(y) });
    } finally {
      setBusy("");
    }
  }
  async function remove(id: string) {
    if (busy) return;
    setBusy(id);
    setCardError(null);
    try {
      await api("/api/market/remove", { id });
      await reloadAll();
    } catch (e) {
      setCardError({ id, text: message(e) });
    } finally {
      setBusy("");
    }
  }
  const shown = tab === "workspace" ? workspaceTemplates : gallery?.filter((item) => !item.builtin) ?? null;
  return (
    <section className="library gallery-page">
      <div className="u-row tpl-head">
        <div>
          <h1>Gallery</h1>
          <p>
            Templates from this workspace and from everyone. Opening one starts a
            draft on your own map objects.
          </p>
        </div>
        <button
          type="button"
          className="studio-tool"
          aria-pressed={tab === "save"}
          onClick={() => setTab("save")}
        >
          <Plus size={14} /> {tabLabels.save}
        </button>
      </div>
      {error && (
        <p className="gal-error" role="alert">
          {error}
          <button className="u-link" onClick={() => window.location.reload()}>
            Retry
          </button>
        </p>
      )}
      <div className="tpl-filters" role="group" aria-label="Gallery sections">
        {(["workspace", "public"] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {tabLabels[key]}
          </button>
        ))}
      </div>
      {ask && (
        <AskPanel
          missing={ask.missing}
          objects={ask.objects}
          busy={!!busy}
          onCancel={() => setAsk(null)}
          onMap={(mapping) => void open(ask.id, mapping)}
        />
      )}
      {publishing && (
        <PublishForm
          item={publishing}
          onCancel={() => setPublishing(null)}
          onDone={async () => {
            await reloadAll();
            setPublishing(null);
          }}
        />
      )}
      {tab === "save" ? (
        <SaveForm apps={apps} projects={projects} onSaved={reloadAll} />
      ) : shown === null ? (
        <p className="studio-note" role="status">
          Opening templates…
        </p>
      ) : shown.length === 0 ? (
        <div className="zero">
          <Search />
          <h3>
            {tab === "workspace"
              ? "No workspace templates yet"
              : "No public templates yet"}
          </h3>
          <p>
            {tab === "workspace"
              ? "Save one from an app you already built."
              : "Publish a workspace template and it shows up here for everyone."}
          </p>
          {tab === "public" ? (
            <button className="studio-tool" onClick={() => setTab("workspace")}>
              View workspace templates
            </button>
          ) : (
            <button className="u-primary" onClick={() => setTab("save")}>
              <Plus size={14} /> Save an app as a template
            </button>
          )}
        </div>
      ) : (
        <div className="gal-grid">
          {shown.map((item) => (
            <TemplateCard
              key={item.id}
              item={item}
              busy={busy === item.id ? item.id : ""}
              error={cardError?.id === item.id ? cardError.text : ""}
              onOpen={(id) => void open(id)}
              onPublish={(it) => setPublishing(it)}
              onUnpublish={(id) => void unpublish(id)}
              onRemove={(id) => void remove(id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
