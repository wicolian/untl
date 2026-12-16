import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  ArrowRight,
  ArrowLeft,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Clipboard,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  Layers3,
  Mail,
  MessageSquareText,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Workflow,
  X,
} from "lucide-react";
import { api, ApiError } from "./api";
import Frame from "./Frame";
import Scope from "./Scope";
import { preview, resultTables } from "./projection";
import type {
  AppRun,
  AppSummary,
  WorkspaceData,
  Selection,
  ProviderConfig,
  Sketch,
  Snapshot,
  SharedState,
} from "./v2types";
import campaign from "./skills/campaign.html?raw";
import lifecycle from "./skills/lifecycle.html?raw";
import "./studio.css";

const providers = {
  nexus: "Nexus Auto",
  fireworks: "Fireworks",
  openai: "OpenAI",
  anthropic: "Anthropic",
};
const skills = [
  {
    title: "Campaign studio",
    html: campaign,
    detail: "Edit, preview and archive newsletters",
    icon: Mail,
  },
  {
    title: "Customer lifecycle",
    html: lifecycle,
    detail: "Prepare onboarding and reply drafts",
    icon: MessageSquareText,
  },
];
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const local = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
const empty: Snapshot = { data: {}, links: [] };
function download(name: string, data: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = name + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      className="u-dialog studio-modal"
      ref={ref}
      onCancel={close}
      aria-label={title}
    >
      <button aria-label="Close" className="u-icon u-close" onClick={close}>
        <X size={18} />
      </button>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
export function Providers({
  current,
  enabled,
  apply,
}: {
  current: ProviderConfig;
  enabled: boolean;
  apply: (c: ProviderConfig) => void;
}) {
  const [config, update] = useState(current);
  const host = config.provider === "nexus";
  return (
    <form
      className="provider-config"
      onSubmit={(e) => {
        e.preventDefault();
        apply({
          ...config,
          key: config.key.trim(),
          model: config.model.trim(),
        });
      }}
    >
      <p>
        Choose the model for custom apps. Reopening a saved app uses no model
        tokens.
      </p>
      <label>
        Provider
        <select
          value={config.provider}
          onChange={(e) => {
            const provider = e.target.value as ProviderConfig["provider"];
            update({
              provider,
              model: provider === "fireworks" ? "auto" : "",
              key: "",
            });
          }}
        >
          {Object.entries(providers).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {host ? (
        <p>
          {enabled
            ? "Uses the server’s Fireworks account. Generation is capped by the host."
            : "The host has no Nexus key. Choose a different provider or open a skill."}
        </p>
      ) : (
        <>
          <label>
            Model ID
            <input
              required
              maxLength={140}
              value={config.model}
              placeholder="Copy the model ID from your provider"
              onChange={(e) => update({ ...config, model: e.target.value })}
            />
          </label>
          <label>
            API key
            <input
              type="password"
              autoComplete="off"
              maxLength={1024}
              value={config.key}
              onChange={(e) => update({ ...config, key: e.target.value })}
              required
              placeholder={"Your " + providers[config.provider] + " API key"}
            />
          </label>
          <p>
            This key applies to custom apps. Guided workflows use their own
            planner. This tab keeps the key in memory. Untl forwards it to{" "}
            {providers[config.provider]} through the private server only when
            generating or revising. Refresh or sign out to clear it. Your
            provider may charge for these calls.
          </p>
        </>
      )}
      <div className="u-row">
        {current.key && (
          <button
            type="button"
            className="u-link"
            onClick={() => apply({ provider: "nexus", key: "", model: "" })}
          >
            Forget key
          </button>
        )}
        <button
          className="u-primary"
          disabled={
            host ? !enabled : !config.key.trim() || !config.model.trim()
          }
        >
          Use {providers[config.provider]}
        </button>
      </div>
    </form>
  );
}
function SaveSkill({
  app,
  refresh,
}: {
  app: { title: string; html: string };
  refresh?: () => Promise<void>;
}) {
  const [last, remember] = useState("");
  const [saving, mark] = useState(false),
    [error, fail] = useState("");
  const saved = last === app.title + app.html;
  async function save() {
    mark(true);
    fail("");
    try {
      await api("/api/skills", { title: app.title, html: app.html });
      remember(app.title + app.html);
      await refresh?.();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      mark(false);
    }
  }
  return (
    <>
      <button
        className="studio-tool"
        disabled={saving || saved || !app.title.trim()}
        onClick={save}
      >
        {saved ? <Check /> : <FileCode2 />}
        {saved ? "Skill saved" : saving ? "Saving…" : "Save skill"}
      </button>
      <button
        className="studio-tool"
        title="Download skill JSON"
        aria-label="Download skill JSON"
        onClick={() =>
          download("untl-skill", {
            format: "untl/skill-v1",
            title: app.title,
            html: app.html,
          })
        }
      >
        <Download />
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
type Props = {
  refresh: () => Promise<void>;
  context: WorkspaceData;
  config: ProviderConfig;
  configure: () => void;
  initialPrompt: string;
  connect: (text: string) => void;
  legacy: () => void;
  seed?: string;
  reuse?: AppRun;
  launch: (app: AppRun) => void;
};
export function Studio({
  refresh,
  context,
  config,
  configure,
  initialPrompt,
  connect,
  legacy,
  seed,
  reuse,
  launch,
}: Props) {
  const [prompt, write] = useState(initialPrompt),
    [revision, edit] = useState("");
  const [draft, update] = useState<Sketch | null>(
    reuse
      ? {
          title: reuse.title,
          html: reuse.html,
          model: "Saved skill",
          tokens: 0,
        }
      : null,
  );
  const [snapshot, mount] = useState<Snapshot>(empty);
  const [selection, select] = useState<Selection[]>(
    seed ? [{ id: seed, fields: [] }] : [],
  );
  const [pending, pick] = useState(selection);
  const [modal, open] = useState<"scope" | "publish" | "source" | null>(
    seed ? "scope" : null,
  );
  const [error, fail] = useState(""),
    [busy, work] = useState("");
  const [deadline, until] = useState(local(Date.now() + 86400000));
  const [frame, reset] = useState(0);
  const [code, setCode] = useState("");
  const [removing, remove] = useState("");
  const [fault, markFault] = useState("");
  const [before, remember] = useState<Sketch | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const active = providers[config.provider];
  const fieldCount = selection.reduce((acc, s) => acc + s.fields.length, 0);
  const providerLabel =
    config.provider === "nexus" ? active : active + " · Your key";
  const choose = () => {
    pick(selection);
    open("scope");
    fail("");
  };
  const scopeBtn = (
    <button
      type="button"
      disabled={!!busy}
      className="studio-attach"
      onClick={choose}
    >
      <Database size={15} />
      {selection.length
        ? selection.length +
          " source" +
          (selection.length === 1 ? "" : "s") +
          " · " +
          fieldCount +
          " fields"
        : "Attach data"}
      <ChevronDown size={13} />
    </button>
  );
  const providerBtn = (
    <button
      type="button"
      className="studio-provider"
      disabled={!!busy}
      onClick={configure}
    >
      <Sparkles size={15} />
      {providerLabel}
      <ChevronDown size={13} />
    </button>
  );
  function changeSelection() {
    const valid = pending.filter((s) => s.fields.length);
    try {
      mount(preview(context, valid));
      select(valid);
      markFault("");
      reset((x) => x + 1);
      open(null);
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }
  function start(s: Sketch) {
    remember(draft);
    markFault("");
    update(s);
    reset((x) => x + 1);
    fail("");
    open(null);
  }
  async function build(repair = false) {
    const text = (repair ? fault : draft ? revision : prompt).trim();
    if (!text || busy) return;
    if (config.provider === "nexus" && !context.enabled) {
      configure();
      return;
    }
    work(draft ? "Revising your app…" : "Building your app…");
    fail("");
    try {
      const snap = preview(context, selection);
      const response = await api<Sketch>("/api/generate", {
        prompt: text,
        previous: draft?.html || "",
        selection,
        repair,
        ...config,
      });
      mount(snap);
      start(response);
      edit("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  async function publish() {
    if (!draft || busy) return;
    work("Launching…");
    fail("");
    try {
      const app = await api<AppRun>("/api/apps", {
        selection,
        title: draft.title.trim(),
        html: draft.html,
        deadline: +new Date(deadline),
      });
      launch(app);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  const alert = error && (
    <div role="alert" className="error">
      {error}
      <button onClick={() => fail("")} className="u-icon" aria-label="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
  return (
    <section className={draft ? "studio studio-draft" : "studio start"}>
      {!modal && alert}
      {!draft ? (
        <>
          <div className="hero">
            <span className="signature">
              <img src="/mark.svg" alt="" />
            </span>
            <h1>What do you want to build?</h1>
            <p>Describe an app. Connect data if you need it.</p>
          </div>
          <div className="compose">
            <textarea
              ref={input}
              autoFocus
              maxLength={4000}
              aria-label="Describe your app"
              value={prompt}
              onChange={(e) => write(e.target.value)}
              disabled={!!busy}
              placeholder="Build a launch countdown with a checklist for the team…"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void build();
              }}
            />
            <div className="tools">
              {scopeBtn}
              {providerBtn}
              <button
                disabled={!prompt.trim() || !!busy}
                className="u-primary send"
                onClick={() => void build()}
                aria-label="Generate app"
              >
                {busy ? (
                  <RefreshCw size={18} className="spin" />
                ) : (
                  <ArrowUp size={19} />
                )}
              </button>
            </div>
          </div>
          <div className="composehint" role="status">
            {busy ||
              "Only your request and approved schema go to the model. Rows stay here."}
          </div>
          <div className="u-row">
            <h3>Start from a skill</h3>
            <span className="studio-note">Reuse without generation</span>
          </div>
          <div className="starters">
            {skills.map((s) => (
              <button
                key={s.title}
                disabled={!!busy}
                onClick={() => {
                  try {
                    mount(preview(context, selection));
                    start({ ...s, model: "Built-in skill", tokens: 0 });
                  } catch (e) {
                    fail((e as Error).message);
                  }
                }}
              >
                <s.icon size={20} />
                <strong>{s.title}</strong>
                <span>{s.detail}</span>
              </button>
            ))}
            <button disabled={!!busy} onClick={legacy}>
              <Workflow size={20} />
              <strong>Guided workflows</strong>
              <span>Review, check-in and awards</span>
            </button>
          </div>
          {context.skills.length > 0 && (
            <section className="studio-saved">
              <h3>My skills</h3>
              {context.skills.map((s) => (
                <div key={s.id} className="u-row">
                  <button
                    className="studio-use"
                    disabled={!!busy}
                    onClick={async () => {
                      work("Opening skill…");
                      try {
                        const saved = await api<{
                          title: string;
                          html: string;
                        }>("/api/skills/" + s.id);
                        mount(preview(context, selection));
                        start({ ...saved, model: "Saved skill", tokens: 0 });
                      } catch (e) {
                        fail((e as Error).message);
                      } finally {
                        work("");
                      }
                    }}
                  >
                    <FileCode2 size={17} />
                    <span>{s.title}</span>
                    <ArrowRight size={15} />
                  </button>
                  {removing === s.id ? (
                    <>
                      <button
                        className="u-link"
                        onClick={async () => {
                          try {
                            await api("/api/skills/" + s.id + "/remove", {});
                            remove("");
                            await refresh();
                          } catch (e) {
                            fail((e as Error).message);
                          }
                        }}
                      >
                        Remove skill
                      </button>
                      <button onClick={() => remove("")}>Cancel</button>
                    </>
                  ) : (
                    <button
                      className="u-icon"
                      onClick={() => remove(s.id)}
                      title="Remove skill"
                      aria-label={"Remove " + s.title}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          <button
            className="studio-bring"
            onClick={() => {
              setCode("");
              open("source");
            }}
            disabled={!!busy}
          >
            <FileCode2 size={16} />
            Use your own HTML or skill JSON
            <ChevronRight size={15} />
          </button>
        </>
      ) : (
        <>
          <div className="studio-head">
            <button
              className="u-icon"
              title="Back to request"
              aria-label="Back to request"
              onClick={() => {
                update(null);
                fail("");
              }}
              disabled={!!busy}
            >
              <ArrowLeft size={18} />
            </button>
            <input
              className="studio-title"
              maxLength={100}
              aria-label="App name"
              value={draft.title}
              onChange={(e) => update({ ...draft, title: e.target.value })}
            />
            <button
              className="u-icon"
              title="View and edit HTML"
              aria-label="App source"
              disabled={!!busy}
              onClick={() => {
                setCode(draft.html);
                open("source");
              }}
            >
              <Braces size={18} />
            </button>
            <button
              className="u-primary"
              onClick={() => {
                fail("");
                open("publish");
              }}
              disabled={!draft.title.trim() || !!busy || !!fault}
            >
              Launch <ArrowRight size={16} />
            </button>
          </div>
          <div className="studio-line">
            <span>Preview · changes here are temporary</span>
            <span>
              {draft.model} · {draft.tokens.toLocaleString()} tokens
            </span>
          </div>
          {fault && (
            <div className="studio-line studio-warning">
              <span>
                Repair sends the code and error location to {active}. No row
                values are sent.
              </span>
              <button
                className="u-link"
                disabled={!!busy}
                onClick={() => void build(true)}
              >
                Repair with {active}
              </button>
            </div>
          )}
          <Frame
            onFault={markFault}
            html={draft.html}
            scope={snapshot}
            key={frame}
          />
          <div className="studio-revise">
            <div className="studio-controls">
              {before && (
                <button
                  className="u-link"
                  disabled={!!busy}
                  onClick={() => {
                    update(before);
                    remember(null);
                    markFault("");
                    reset((s) => s + 1);
                  }}
                >
                  Undo change
                </button>
              )}
              {scopeBtn}
              {providerBtn}
              <SaveSkill app={draft} refresh={refresh} />
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void build();
              }}
            >
              <input
                aria-label="Request changes"
                placeholder="Ask for a change…"
                maxLength={4000}
                value={revision}
                onChange={(e) => edit(e.target.value)}
                disabled={!!busy}
              />
              <button
                className="u-primary"
                disabled={!revision.trim() || !!busy}
              >
                {busy || "Revise"}
              </button>
            </form>
            <small>
              Revisions send the current code, schema and your change request to
              the selected provider.
            </small>
          </div>
        </>
      )}
      {modal === "scope" && (
        <Modal title="Attach data" close={() => open(null)}>
          <Scope
            context={context}
            value={pending}
            onChange={pick}
            onConnect={() => connect(prompt)}
          />
          {alert}
          <div className="studio-footer">
            <button className="u-link" onClick={() => connect(prompt)}>
              <Plus size={14} />
              Connect a source
            </button>
            <button className="u-primary" onClick={changeSelection}>
              {pending.some((s) => s.fields.length)
                ? "Use selected fields"
                : "Continue without data"}
            </button>
          </div>
        </Modal>
      )}
      {modal === "publish" && draft && (
        <Modal title="Launch this app" close={() => open(null)}>
          <p>
            Anyone with the link inside this preview can read the attached
            snapshot and edit the shared app state. Closing the app revokes
            access. Previously viewed data cannot be recalled.
          </p>
          <div className="studio-summary">
            {selection.length
              ? selection.map((s) => (
                  <p key={s.id}>
                    <strong>
                      {context.datasets.find((d) => d.id === s.id)?.name}
                    </strong>{" "}
                    · {s.fields.join(", ")}
                  </p>
                ))
              : "No data attached"}
          </div>
          <label>
            End access at local time
            <input
              type="datetime-local"
              value={deadline}
              onChange={(e) => until(e.target.value)}
            />
          </label>
          <p>
            Preview edits are discarded. Use only data you can share and code
            you trust.
          </p>
          {alert}
          <div className="studio-footer">
            <button className="u-link" onClick={() => open(null)}>
              Keep editing
            </button>
            <button
              className="u-primary"
              disabled={!!busy || !(+new Date(deadline) > Date.now())}
              onClick={publish}
            >
              {busy || "Launch app"}
            </button>
          </div>
        </Modal>
      )}
      {modal === "source" && (
        <Modal
          title="App source"
          close={() => {
            open(null);
            fail("");
          }}
        >
          <p>
            Paste self-contained HTML or a saved Untl skill. Only preview
            trusted code. Apps run in a restricted browser frame with access to
            the fields you attach.
          </p>
          <textarea
            aria-label="HTML or skill JSON"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="u-code"
            spellCheck={false}
          />
          <p>
            Use <code>untl.data</code> for selected rows,{" "}
            <code>untl.links</code> for relationships and{" "}
            <code>await untl.save(next)</code> to update shared state.
          </p>
          {alert}
          <div className="studio-footer">
            <button className="u-link" onClick={() => open(null)}>
              Cancel
            </button>
            <button
              className="u-primary"
              onClick={() => {
                try {
                  const input = code.trim().startsWith("{")
                    ? JSON.parse(code)
                    : {
                        format: "untl/skill-v1",
                        title: draft?.title || "Custom app",
                        html: code,
                      };
                  if (
                    input.format !== "untl/skill-v1" ||
                    typeof input.html !== "string" ||
                    typeof input.title !== "string" ||
                    !/^\s*<(?:!doctype html|html)/i.test(input.html) ||
                    !/<\/html>\s*$/i.test(input.html) ||
                    new Blob([input.html]).size > 160000
                  )
                    throw Error("Use a complete HTML document under 160 KB.");
                  mount(preview(context, selection));
                  start({
                    title: input.title.slice(0, 100),
                    html: input.html.trim(),
                    model: "Local skill",
                    tokens: 0,
                  });
                } catch (e) {
                  fail((e as Error).message);
                }
              }}
            >
              Preview code
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function CustomList({
  apps,
  open,
}: {
  apps: AppSummary[];
  open: (id: string) => void;
}) {
  if (!apps.length) return null;
  return (
    <div className="run-list">
      {apps.map((app) => (
        <button key={app.id} onClick={() => open(app.id)}>
          <span className="u-tile">
            <Layers3 />
          </span>
          <span className="run-name">
            {app.title}
            <small>
              {app.closedAt
                ? "Closed " + date(app.closedAt)
                : "Until " + date(app.deadline)}{" "}
              · {app.version} saves
            </small>
          </span>
          <span className={"tag " + (app.closedAt ? "closed" : "live")}>
            {app.closedAt ? "Closed" : "Live"}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  );
}

type RunProps = {
  id: string;
  guest?: boolean;
  back?: () => void;
  refresh?: () => Promise<void>;
  reuse?: (app: AppRun) => void;
  onUse?: (id: string) => void;
};
export function CustomApp({
  id,
  guest,
  back,
  refresh,
  reuse,
  onUse,
}: RunProps) {
  const [app, set] = useState<AppRun>(),
    [error, fail] = useState(""),
    [message, notice] = useState("");
  const [copy, copied] = useState(false),
    [close, confirm] = useState(false),
    [saving, busy] = useState(false),
    [frame, reset] = useState(0);
  const [expired, blocked] = useState(false),
    [newer, stale] = useState(false);
  const [table, choose] = useState<number | null>(null),
    [name, rename] = useState("");
  const path = guest ? "/api/share/" + id : "/api/apps/" + id;
  const load = useCallback(async () => {
    try {
      const latest = await api<AppRun>(path);
      set(latest);
      reset((f) => f + 1);
      stale(false);
      fail("");
      notice("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 410) blocked(true);
      else fail((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  const finished = !!app?.closedAt;
  useEffect(() => {
    if (!app || expired || finished) return;
    let done = false;
    const poll = async () => {
      try {
        const r = await api<{ closed: boolean; version: number }>(
          path + "/status",
        );
        if (done) return;
        if (r.closed) {
          if (guest) blocked(true);
          else {
            await load();
            await refresh?.();
          }
        } else if (r.version > app.version) stale(true);
      } catch (e) {
        if (!done && e instanceof ApiError && e.status === 410) blocked(true);
      }
    };
    const timer = setInterval(poll, 8000);
    const end = setTimeout(
      poll,
      Math.min(2147483647, Math.max(50, app.deadline - Date.now() + 100)),
    );
    window.addEventListener("focus", poll);
    return () => {
      done = true;
      clearTimeout(end);
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [app, expired, finished, guest, load, refresh, path]);
  const token = guest ? id : app?.token;
  const save = async (state: SharedState) => {
    if (!app || finished || !token) throw Error("This app has closed.");
    try {
      const r = await api<{ version: number }>("/api/share/" + token, {
        state,
        version: app.version,
      });
      set({ ...app, state, version: r.version });
      notice("Saved");
      stale(false);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 410) {
          if (guest) blocked(true);
          else void load();
        }
        if (e.status === 409) stale(true);
      }
      throw e;
    }
  };
  if (expired)
    return (
      <section className="zero">
        <Clock3 />
        <h2>This app has closed</h2>
        <p>The organizer kept the results. This link is no longer active.</p>
      </section>
    );
  if (!app)
    return (
      <div className="zero">
        {error || "Opening app…"}
        {error && (
          <button className="u-primary" onClick={load}>
            Try again
          </button>
        )}
      </div>
    );
  const tables = resultTables(app.state);
  const url = location.origin + "/a/" + token;
  return (
    <section className={guest ? "studio studio-shared" : "studio studio-run"}>
      <div className="studio-head">
        {!guest && (
          <button
            className="u-icon"
            onClick={back}
            title="All apps"
            aria-label="All apps"
          >
            <ArrowLeft size={17} />
          </button>
        )}
        {guest && <img src="/mark.svg" width="22" height="22" alt="Untl" />}
        <h1>{app.title}</h1>
        {!guest && !finished && (
          <>
            <button
              className="studio-tool"
              onClick={() =>
                navigator.clipboard
                  .writeText(url)
                  .then(() => {
                    copied(true);
                    setTimeout(() => copied(false), 1800);
                  })
                  .catch(() =>
                    fail("Use Open and copy the address from the new tab."),
                  )
              }
            >
              {copy ? <Check /> : <Clipboard />}
              {copy ? "Copied" : "Copy link"}
            </button>
            <a
              className="studio-tool"
              rel="noreferrer"
              target="_blank"
              href={url}
            >
              Open
              <ExternalLink />
            </a>
            <button className="studio-tool" onClick={() => confirm(true)}>
              <Square />
              Close app
            </button>
          </>
        )}
      </div>
      <div className="studio-line">
        <span>
          <Clock3 size={13} />
          {finished
            ? "Closed " + date(app.closedAt!)
            : "Access ends " + date(app.deadline)}
        </span>
        <span role="status">
          {message || app.version + (app.version === 1 ? " save" : " saves")}
        </span>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {newer && (
        <p role="status" className="studio-warning">
          Another viewer saved changes. Reloading will replace your local edits.{" "}
          <button className="u-link" onClick={load}>
            Reload app
          </button>
        </p>
      )}
      {!finished && (
        <Frame
          key={frame}
          scope={app}
          initial={app.state}
          html={app.html}
          onSave={save}
        />
      )}
      {!guest && (
        <>
          {finished && (
            <div className="studio-archive">
              <h2>Results stay here</h2>
              <p>
                Guest access ended. Start another app using the saved data or
                reuse this app’s code.
              </p>
              {tables.map((t, i) => (
                <div className="u-row" key={i}>
                  <span>
                    {t.name} · {t.rows.length} rows
                  </span>
                  <button
                    className="u-link"
                    onClick={() => {
                      rename((app.title + " " + t.name).slice(0, 100));
                      choose(i);
                    }}
                  >
                    Use as a source <ArrowRight size={15} />
                  </button>
                </div>
              ))}
              {app.version === 0 ? (
                <p>The app closed without any saved changes.</p>
              ) : (
                <details>
                  <summary>View saved JSON</summary>
                  <pre>{JSON.stringify(app.state, null, 2)}</pre>
                </details>
              )}
            </div>
          )}
          <div className="studio-controls">
            <button className="studio-tool" onClick={() => reuse?.(app)}>
              <Layers3 />
              Reuse app
            </button>
            <SaveSkill app={app} refresh={refresh} />
            <button
              className="studio-tool"
              disabled={!app.version}
              onClick={() => download("untl-results", app.state)}
            >
              <Download />
              Export state
            </button>
          </div>
          <p className="studio-note">
            Reuse starts with fresh data. Skills contain source code and title.
            Review them before sharing.
          </p>
        </>
      )}
      {close && (
        <Modal title="Close this app?" close={() => confirm(false)}>
          <p>
            All guest links will stop working. Saved changes stay in this
            workspace. This cannot be undone.
          </p>
          <div className="studio-footer">
            <button className="u-link" onClick={() => confirm(false)}>
              Cancel
            </button>
            <button
              className="u-primary"
              disabled={saving}
              onClick={async () => {
                busy(true);
                try {
                  const closed = await api<AppRun>(path + "/close", {});
                  set(closed);
                  notice("");
                  await refresh?.();
                } catch (e) {
                  fail((e as Error).message);
                } finally {
                  busy(false);
                  confirm(false);
                }
              }}
            >
              Close and keep results
            </button>
          </div>
        </Modal>
      )}
      {table !== null && (
        <Modal title="Save results as data" close={() => choose(null)}>
          <p>
            Only save fields you have permission to reuse. You can select
            individual fields before attaching this source.
          </p>
          <label>
            Source name
            <input
              maxLength={100}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <p>{Object.keys(tables[table].rows[0]).join(", ")}</p>
          {error && <p role="alert">{error}</p>}
          <div className="studio-footer">
            <button className="u-link" onClick={() => choose(null)}>
              Cancel
            </button>
            <button
              disabled={saving || !name.trim()}
              className="u-primary"
              onClick={async () => {
                const t = tables[table];
                busy(true);
                try {
                  const s = await api<{ id: string }>("/api/datasets", {
                    name: name.trim(),
                    description: "Saved results from " + app.title,
                    provider: "result",
                    origin: app.title,
                    key: "",
                    fields: Object.keys(t.rows[0]),
                    rows: t.rows,
                  });
                  await refresh?.();
                  onUse?.(s.id);
                } catch (e) {
                  fail((e as Error).message);
                } finally {
                  busy(false);
                }
              }}
            >
              Save and use
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
