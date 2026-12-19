import { Billing } from "./Billing";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  ArrowUp,
  CalendarCheck,
  CircleCheck,
  ClipboardCheck,
  Database,
  FileCode2,
  Hourglass,
  Layers3,
  Mail,
  MessageSquareText,
  PackageCheck,
  RefreshCw,
  Search,
  Sparkles,
  Vote,
  Workflow,
  X,
} from "lucide-react";
import { api } from "./api";
import { BrandSettings } from "./BrandSettings";
import CustomList from "./CustomList";
import { aiApps } from "./skills/aiApps";
import { readyMade } from "./skills/readyMade";
import type { AgentDraftSummary, AppSummary } from "./v2types";
import type { Run, State } from "./types";
import Members from "./Members";
import { AppLedger, EmptyLedger } from "./AppLedger";
import { jobChips, jobs, useWorkspaceJob } from "./jobs";
import { useRole, useWorkspaceLabel, VIEWER_NOTE } from "./role";

export const starterPrompts: {
  label: string;
  detail: string;
  prompt: string;
  icon: typeof Sparkles;
}[] = [
  {
    label: "Field incident board",
    detail: "AI rates severity and spots repeats",
    prompt:
      "Collect field incident reports, let AI rate severity and spot repeats, and show a live board.",
    icon: Sparkles,
  },
  {
    label: "Team lunch poll",
    detail: "Everyone votes, the winner shows",
    prompt:
      "Build a team lunch poll with five places to pick from: Thai Garden, Pizza Corner, Dosa House, Noodle Bar and Salad Stop. Each person enters a name and picks one place, and can change the pick later. Show live counts and the current winner.",
    icon: Vote,
  },
  {
    label: "Event check-in list",
    detail: "Guests check in, the team sees who arrived",
    prompt:
      "Build an event check-in page. Each guest enters a name and team to check in. Everyone sees how many have arrived, and a list of guests with team and time.",
    icon: ClipboardCheck,
  },
];

export type TemplateCategory = "ai" | "forms" | "data";
export type TemplateMeta = {
  key: string;
  title: string;
  detail: string;
  category: TemplateCategory;
  icon: typeof Sparkles;
  kind: "ai" | "skill" | "ready" | "guided";
};

const skillMeta: TemplateMeta[] = [
  {
    key: "stock",
    title: "Stock count",
    detail: "Recount only the differences",
    category: "data",
    icon: PackageCheck,
    kind: "skill",
  },
  {
    key: "skill-0",
    title: "Seat booking",
    detail: "Sessions with real seat limits",
    category: "forms",
    icon: CalendarCheck,
    kind: "skill",
  },
  {
    key: "skill-1",
    title: "Review changes",
    detail: "Approve suggested data corrections",
    category: "data",
    icon: Database,
    kind: "skill",
  },
  {
    key: "skill-2",
    title: "Campaign studio",
    detail: "Edit, preview and archive newsletters",
    category: "data",
    icon: Mail,
    kind: "skill",
  },
  {
    key: "skill-3",
    title: "Customer lifecycle",
    detail: "Prepare onboarding and reply drafts",
    category: "forms",
    icon: MessageSquareText,
    kind: "skill",
  },
];

export const templateCatalog: TemplateMeta[] = [
  ...aiApps.map((s, i) => ({
    key: "ai-" + i,
    title: s.title,
    detail: s.detail,
    category: "ai" as TemplateCategory,
    icon: s.icon as typeof Sparkles,
    kind: "ai" as const,
  })),
  ...readyMade.map((s, i) => ({
    key: "ready-" + i,
    title: s.title,
    detail: s.detail,
    category: "forms" as TemplateCategory,
    icon: s.icon as typeof Sparkles,
    kind: "ready" as const,
  })),
  ...skillMeta.filter((s) => s.category === "forms"),
  ...skillMeta.filter((s) => s.category === "data"),
  {
    key: "guided",
    title: "Guided workflows",
    detail: "Review, check-in and awards from your list",
    category: "data",
    icon: Workflow as typeof Sparkles,
    kind: "guided",
  },
];

export const templateByKey = (key: string) =>
  templateCatalog.find((t) => t.key === key);

const homeTemplateKeys = [
  "ai-0",
  "ai-1",
  "ai-2",
  "ready-0",
  "skill-0",
  "ready-1",
];

// Real captures of each template running on its own sample data.
const pictures = import.meta.glob<string>("./templates/*.webp", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
});

function TemplateCard({
  item,
  onOpen,
}: {
  item: TemplateMeta;
  onOpen: (key: string) => void;
}) {
  const picture = pictures["./templates/" + item.key + ".webp"];
  const Icon = item.icon;
  return (
    <button
      type="button"
      className="tpl-card"
      onClick={() => onOpen(item.key)}
    >
      <span className="tpl-art" aria-hidden="true">
        {picture ? (
          <img src={picture} alt="" width="560" height="350" loading="lazy" />
        ) : (
          <Icon size={28} strokeWidth={1.25} />
        )}
      </span>
      <span className="tpl-text">
        <strong>{item.title}</strong>
        <small>{item.detail}</small>
      </span>
    </button>
  );
}

const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

export type HomeProps = {
  prompt: string;
  write: (v: string | ((current: string) => string)) => void;
  busy: string;
  canBuild: boolean;
  build: () => void;
  onPromptChange: () => void;
  tools: ReactNode;
  below: ReactNode;
  drafts: AgentDraftSummary[];
  onOpenDraft: (id: string) => void;
  onRefresh: () => Promise<void>;
  recent: { id: string; title: string; live: boolean; at: number }[];
  onOpen: (id: string) => void;
  onAllApps: () => void;
  onAllTemplates: () => void;
  onOpenTemplate: (key: string) => void;
  onExample: (prompt: string) => void;
  // The ledger: every app with its Until line. Without it Home shows the
  // short recent list.
  apps?: AppSummary[];
  // Map objects the prompt can @-mention; picking one attaches it as data.
  mentions?: { id: string; name: string; detail: string }[];
  onMention?: (id: string) => void;
};

export function Home({
  prompt,
  write,
  busy,
  canBuild,
  build,
  onPromptChange,
  tools,
  below,
  drafts,
  onOpenDraft,
  onRefresh,
  recent,
  onOpen,
  onAllApps,
  onAllTemplates,
  onOpenTemplate,
  onExample,
  apps,
  mentions = [],
  onMention,
}: HomeProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const job = useWorkspaceJob();
  const chips =
    job && job !== "other"
      ? jobChips[job].map((c) => ({ label: c.label, prompt: c.prompt, icon: Sparkles }))
      : starterPrompts;
  const jobLabel = jobs.find((j) => j.key === job)?.label;
  const [mention, setMention] = useState<{ query: string; at: number } | null>(null);
  const [active, setActive] = useState(0);
  const matches = mention
    ? mentions
        .filter((m) => m.name.toLowerCase().includes(mention.query.toLowerCase()))
        .slice(0, 6)
    : [];
  function readMention(el: HTMLTextAreaElement) {
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
    if (m && mentions.length) {
      setMention({ query: m[2], at: before.length - m[2].length - 1 });
      setActive(0);
    } else setMention(null);
  }
  function pickMention(item: { id: string; name: string }) {
    if (!mention) return;
    const el = input.current;
    const end = el?.selectionStart ?? prompt.length;
    const next = prompt.slice(0, mention.at) + "@" + item.name + " " + prompt.slice(end);
    write(next);
    onPromptChange();
    onMention?.(item.id);
    setMention(null);
    const caret = mention.at + item.name.length + 2;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  }
  const cards = homeTemplateKeys
    .map(templateByKey)
    .filter((t): t is TemplateMeta => !!t);
  return (
    <section className="home">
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
          className="studio-request"
          autoFocus
          maxLength={4000}
          aria-label="Describe your app"
          value={prompt}
          onChange={(e) => {
            write(e.target.value);
            onPromptChange();
            readMention(e.target);
          }}
          onBlur={() => setTimeout(() => setMention(null), 120)}
          disabled={!!busy}
          placeholder={
            mentions.length
              ? "Build a usage dashboard for @Accounts, ending when the deal closes…"
              : "Build a launch countdown with a checklist for the team…"
          }
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls="mention-list"
          aria-autocomplete="list"
          aria-activedescendant={matches.length ? "mention-" + active : undefined}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((i) => (i + step + matches.length) % matches.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickMention(matches[active]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
            // Enter sends, Shift+Enter adds a line, as in the editor chat.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (prompt.trim()) build();
            }
          }}
        />
        {matches.length > 0 && (
          <ul className="mention-list" id="mention-list" role="listbox" aria-label="Map objects">
            {matches.map((m, i) => (
              <li
                key={m.id}
                id={"mention-" + i}
                role="option"
                aria-selected={i === active}
                className={i === active ? "is-active" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(m);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <Database size={14} strokeWidth={1.5} />
                <strong>{m.name}</strong>
                <small>{m.detail}</small>
              </li>
            ))}
          </ul>
        )}
        <div className="tools">
          {tools}
          <button
            disabled={!canBuild || !!busy}
            className="u-primary send"
            onClick={build}
            aria-label={busy || "Generate app"}
          >
            {busy ? (
              <RefreshCw size={18} className="spin" />
            ) : (
              <ArrowUp size={19} />
            )}
          </button>
        </div>
      </div>
      {below}
      {mentions.length > 0 && (
        <p className="composehint">
          Type @ to use an object from your map.
        </p>
      )}
      <div
        className="home-examples"
        aria-label={jobLabel ? "Apps for a " + jobLabel : "Example requests"}
      >
        {jobLabel && <span className="home-job">{jobLabel}</span>}
        {chips.map((p) => (
          <button
            key={p.label}
            type="button"
            disabled={!!busy}
            onClick={() => {
              onExample(p.prompt);
              input.current?.focus();
            }}
          >
            <p.icon size={15} />
            <span>{p.label}</span>
          </button>
        ))}
      </div>
      <AgentDrafts
        drafts={drafts}
        onOpen={onOpenDraft}
        onRefresh={onRefresh}
      />
      {apps &&
        (apps.length ? (
          <AppLedger apps={apps} onOpen={onOpen} onAll={onAllApps} limit={6} onChanged={() => void onRefresh()} />
        ) : (
          <EmptyLedger first={recent.length === 0} />
        ))}
      {!apps && recent.length > 0 && (
        <section className="home-section">
          <div className="u-row">
            <h2>Your apps</h2>
            <button className="u-link" onClick={onAllApps}>
              All apps
            </button>
          </div>
          <div className="run-list">
            {recent.slice(0, 3).map((r) => (
              <button key={r.id} onClick={() => onOpen(r.id)}>
                <span className="u-tile">
                  {r.live ? <Hourglass /> : <CircleCheck />}
                </span>
                <span className="run-name">
                  {r.title}
                  <small>
                    {r.live ? "Live" : "Closed"} · {shortDate(r.at)}
                  </small>
                </span>
                <span className={"tag " + (r.live ? "live" : "closed")}>
                  {r.live ? "Live" : "Closed"}
                </span>
                <ArrowRight size={15} />
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="home-section">
        <div className="u-row">
          <h2>Start from a template</h2>
          <button className="u-link" onClick={onAllTemplates}>
            All templates
          </button>
        </div>
        <div className="tpl-grid">
          {cards.map((item) => (
            <TemplateCard
              key={item.key}
              item={item}
              onOpen={onOpenTemplate}
            />
          ))}
        </div>
      </section>
    </section>
  );
}

export function AgentDrafts({
  drafts,
  onOpen,
  onRefresh,
}: {
  drafts: AgentDraftSummary[];
  onOpen: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [removing, setRemoving] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  if (!drafts.length) return null;
  return (
    <section className="home-section">
      <div className="u-row">
        <h2>Drafted by an agent</h2>
        <span className="studio-note">Preview, then launch it yourself</span>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="run-list">
        {drafts.map((d) => (
          <div key={d.id} className="home-draft u-row">
            <button
              className="studio-use"
              disabled={busy}
              onClick={() => onOpen(d.id)}
            >
              <Sparkles size={17} />
              <span>{d.title}</span>
              <ArrowRight size={15} />
            </button>
            {removing === d.id ? (
              <>
                <button
                  className="u-link"
                  disabled={busy}
                  onClick={async () => {
                    if (lock.current) return;
                    lock.current = true;
                    setBusy(true);
                    setError("");
                    try {
                      await api("/api/agent-drafts/" + d.id + "/remove", {});
                      setRemoving("");
                      await onRefresh();
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      lock.current = false;
                      setBusy(false);
                    }
                  }}
                >
                  Remove draft
                </button>
                <button onClick={() => setRemoving("")} disabled={busy}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                className="u-icon"
                title="Remove draft"
                aria-label={"Remove draft " + d.title}
                onClick={() => setRemoving(d.id)}
              >
                <X size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const filters: { id: "all" | TemplateCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ai", label: "AI apps" },
  { id: "forms", label: "Forms and lists" },
  { id: "data", label: "With your data" },
];

export function TemplatesPage({
  onOpen,
  onImportLayout,
  onImportSource,
  skills,
  drafts,
  onOpenDraft,
  refresh,
}: {
  onOpen: (key: string) => void;
  onImportLayout: () => void;
  onImportSource: () => void;
  skills: { id: string; title: string; createdAt: number }[];
  drafts: AgentDraftSummary[];
  onOpenDraft: (id: string) => void;
  refresh: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | TemplateCategory>("all");
  const [removing, setRemoving] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templateCatalog.filter(
      (t) =>
        (filter === "all" || t.category === filter) &&
        (!q ||
          t.title.toLowerCase().includes(q) ||
          t.detail.toLowerCase().includes(q)),
    );
  }, [query, filter]);
  async function removeSkill(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/skills/" + id + "/remove", {});
      setRemoving("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="library templates-page">
      <div className="u-row tpl-head">
        <div>
          <h1>Templates</h1>
          <p>Open one with no model call. Edit it before you launch.</p>
        </div>
        <div className="tpl-import">
          <button
            className="template-btn"
            disabled={busy}
            onClick={onImportLayout}
          >
            <Layers3 size={15} />
            Import template
          </button>
          <button
            className="template-btn"
            disabled={busy}
            onClick={onImportSource}
          >
            <FileCode2 size={15} />
            Use your own HTML or skill JSON
          </button>
        </div>
      </div>
      <div className="tpl-controls">
        <label className="tpl-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search templates"
            placeholder="Search templates"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="tpl-filters" role="group" aria-label="Filter templates">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              className={filter === f.id ? "active" : ""}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="tpl-grid tpl-grid-all">
          {shown.map((item) => (
            <TemplateCard key={item.key} item={item} onOpen={onOpen} />
          ))}
        </div>
      ) : (
        <div className="zero">
          <Search />
          <h3>No templates match</h3>
          <p>Try a shorter word or another filter.</p>
          <button
            className="u-link"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            Clear search
          </button>
        </div>
      )}
      <AgentDrafts drafts={drafts} onOpen={onOpenDraft} onRefresh={refresh} />
      {skills.length > 0 && (
        <section className="home-section">
          <div className="u-row">
            <h2>My skills</h2>
            <span className="studio-note">Saved from your apps</span>
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="run-list">
            {skills.map((s) => (
              <div key={s.id} className="home-draft u-row">
                <button
                  className="studio-use"
                  disabled={busy}
                  onClick={() => onOpen("saved-" + s.id)}
                >
                  <FileCode2 size={17} />
                  <span>{s.title}</span>
                  <ArrowRight size={15} />
                </button>
                {removing === s.id ? (
                  <>
                    <button
                      className="u-link"
                      disabled={busy}
                      onClick={() => void removeSkill(s.id)}
                    >
                      Remove skill
                    </button>
                    <button onClick={() => setRemoving("")} disabled={busy}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    className="u-icon"
                    onClick={() => setRemoving(s.id)}
                    title="Remove skill"
                    aria-label={"Remove " + s.title}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}

export function AppsPage({
  runs,
  apps,
  onOpen,
  onNew,
  onStartPrompt,
  tools,
}: {
  runs: Run[];
  apps: AppSummary[];
  onOpen: (id: string) => void;
  onNew: () => void;
  onStartPrompt: (text: string) => void;
  tools?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [prompt, setPrompt] = useState("");
  const viewer = useRole() === "viewer";
  const total = runs.length + apps.length;
  if (!total && viewer)
    return (
      <section className="library apps-page">
        <div className="u-row">
          <h1>Apps</h1>
        </div>
        <div className="apps-empty">
          <p>No apps yet. Owners and builders make apps here, and you will see them when they do.</p>
        </div>
      </section>
    );
  if (!total)
    return (
      <section className="library apps-page">
        <div className="u-row">
          <h1>Apps</h1>
          {!viewer && (
            <button className="u-primary" onClick={onNew}>
              New app
            </button>
          )}
        </div>
        <div className="apps-empty">
          <p>No apps yet. Describe the one you need.</p>
          <div className="compose">
            <textarea
              aria-label="Describe your app"
              value={prompt}
              maxLength={4000}
              placeholder="Build a launch countdown with a checklist for the team…"
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (prompt.trim()) onStartPrompt(prompt);
                }
              }}
            />
            <div className="tools">
              <button
                className="u-primary send"
                disabled={!prompt.trim()}
                onClick={() => onStartPrompt(prompt)}
                aria-label="Generate app"
              >
                <ArrowUp size={19} />
              </button>
            </div>
          </div>
        </div>
        {tools && (
          <details className="apps-more">
            <summary>More</summary>
            {tools}
          </details>
        )}
      </section>
    );
  return (
    <section className="library apps-page">
      <div className="u-row">
        <h1>Apps</h1>
        {!viewer && (
          <button className="u-primary" onClick={onNew}>
            New app
          </button>
        )}
      </div>
      {total > 6 && (
        <label className="tpl-search apps-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search apps"
            placeholder="Search apps"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {apps.length > 0 && (
        <AppLedger
          apps={apps.filter((a) =>
            a.title.toLowerCase().includes(query.trim().toLowerCase()),
          )}
          onOpen={onOpen}
        />
      )}
      {runs.length > 0 && (
        <CustomList runs={runs} apps={[]} query={query} open={onOpen} />
      )}
      {tools && (
        <details className="apps-more">
          <summary>More</summary>
          {tools}
        </details>
      )}
    </section>
  );
}

export type SettingsSection =
  | "connections"
  | "brand"
  | "nexus"
  | "keys"
  | "slack"
  | "standins"
  | "workflows"
  | "plan"
  | "members"
  | "account";

const sectionList: { id: SettingsSection; label: string }[] = [
  { id: "connections", label: "Connections" },
  { id: "brand", label: "Brand" },
  { id: "nexus", label: "Nexus usage" },
  { id: "keys", label: "Model keys" },
  { id: "slack", label: "Slack" },
  { id: "standins", label: "Stand-ins" },
  { id: "workflows", label: "Workflows" },
  { id: "members", label: "Members" },
  { id: "account", label: "Account" },
];

export function SettingsPage({
  section,
  user,
  demo,
  runtime,
  hasKey,
  slackLinked,
  connections,
  nexus,
  keys,
  slack,
  standins,
  onWorkflows,
  onSources,
  onAccountId,
  onSignOut,
  busy,
}: {
  section?: SettingsSection;
  user: State["user"];
  demo: boolean;
  runtime?: string;
  hasKey: boolean;
  slackLinked?: boolean;
  connections: ReactNode;
  nexus: ReactNode;
  keys: ReactNode;
  slack: ReactNode;
  standins: ReactNode;
  onWorkflows: () => void;
  onSources: () => void;
  onAccountId: () => void;
  onSignOut: () => void;
  busy: string;
}) {
  const role = useRole();
  const viewer = role === "viewer";
  const place = useWorkspaceLabel();
  const readOnly = <p className="settings-note">{VIEWER_NOTE}</p>;
  useEffect(() => {
    if (!section) return;
    const el = document.getElementById("settings-" + section);
    el?.scrollIntoView({ block: "start" });
  }, [section]);
  return (
    <section className="library settings-page">
      <h1>Settings</h1>
      <nav className="settings-nav" aria-label="Settings sections">
        {sectionList.map((s) => (
          <button
            key={s.id}
            className={section === s.id ? "active" : ""}
            onClick={() =>
              document
                .getElementById("settings-" + s.id)
                ?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
          >
            {s.label}
            {s.id === "keys" && hasKey && <span>BYOK</span>}
            {s.id === "slack" && slackLinked && <span>Linked</span>}
          </button>
        ))}
      </nav>
      <div className="settings-body">
        <section id="settings-connections" className="settings-section">
          <h2>Connections</h2>
          <p className="settings-lede">
            Choose what apps can read from your product or a saved list.
          </p>
          {viewer ? <p className="settings-note">{VIEWER_NOTE}</p> : connections}
        </section>
        {viewer ? (
          <section id="settings-brand" className="settings-section">
            <h2>Brand</h2>
            {readOnly}
          </section>
        ) : (
          <BrandSettings />
        )}
        <section id="settings-nexus" className="settings-section">
          <h2>Nexus usage</h2>
          <p className="settings-lede">
            Model calls this workspace made and what they used.
          </p>
          {nexus}
        </section>
        <section id="settings-keys" className="settings-section">
          <h2>Model keys</h2>
          <p className="settings-lede">
            Choose the model that builds and edits your apps.
          </p>
          {viewer ? readOnly : keys}
        </section>
        <section id="settings-slack" className="settings-section">
          <h2>Slack</h2>
          <p className="settings-lede">
            Ask for an app in Slack, then review the plan before it goes out.
          </p>
          {viewer ? readOnly : slack}
        </section>
        <section id="settings-standins" className="settings-section">
          <h2>Stand-ins</h2>
          <p className="settings-lede">
            Cover a job until its usual tool is back.
          </p>
          {viewer ? readOnly : standins}
        </section>
        <section id="settings-workflows" className="settings-section">
          <h2>Workflows</h2>
          <p className="settings-lede">
            Guided reviews, check-in and awards that run from your list.
          </p>
          {viewer ? readOnly : <div className="settings-links">
            <button className="u-primary" onClick={onWorkflows}>
              Open guided workflows
              <ArrowRight size={15} />
            </button>
            <button className="studio-tool" onClick={onSources}>
              Manage lists
            </button>
          </div>}
        </section>
        {/* Billing is the owner's: builders and viewers never manage it. */}
        {!demo && role === "owner" && <Billing />}
        <section id="settings-members" className="settings-section">
          <h2>Members</h2>
          <p className="settings-lede">
            Who works in this workspace and what each person may change.
          </p>
          {demo ? (
            <p className="settings-note">Demo workspaces have one owner.</p>
          ) : (
            <Members />
          )}
        </section>
        <section id="settings-account" className="settings-section">
          <h2>Account</h2>
          <p className="settings-lede">
            {user.name} · {user.email}
          </p>
          <p className="settings-note">
            {demo
              ? "Demo workspace, kept for 24 hours."
              : place + "."}
          </p>
          <div className="settings-links">
            {runtime === "aws" && (
              <button className="studio-tool" onClick={onAccountId}>
                Show account ID
              </button>
            )}
            <button
              className="studio-tool"
              disabled={!!busy}
              onClick={onSignOut}
            >
              {busy || "Sign out"}
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}
