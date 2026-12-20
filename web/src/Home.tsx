import {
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
import CustomList from "./CustomList";
import { aiApps } from "./skills/aiApps";
import { readyMade } from "./skills/readyMade";
import type { AgentDraftSummary, AppSummary } from "./v2types";
import type { Run } from "./types";
import { AppLedger, EmptyLedger, type DraftProject } from "./AppLedger";
import { jobChips, jobs, useWorkspaceJob } from "./jobs";
import { useRole } from "./role";
import { PromptGallery } from "./PromptGallery";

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

export type TemplateCategory =
  | "sales"
  | "partner"
  | "ops"
  | "customer"
  | "internal"
  | "other";
export type TemplateMeta = {
  key: string;
  title: string;
  detail: string;
  category: TemplateCategory;
  icon: typeof Sparkles;
  kind: "ai" | "skill" | "ready" | "guided" | "starter" | "standin";
};

// Where each built-in template sits. Business starters first; samples made
// for a single team or a cause sit under Other.
const placed: Record<string, TemplateCategory> = {
  "ai-0": "other", // Relief desk
  "ai-1": "ops", // Bid room
  "ai-2": "ops", // Support surge desk
  "ready-0": "partner", // Event check-in
  "ready-1": "other", // Team poll
  "ready-2": "internal", // Stock count follow-up
  "ready-3": "internal", // Shift swap
  "ready-4": "customer", // Customer feedback
  "ready-5": "internal", // Equipment loan
  "ready-6": "partner", // Training sign-up
  "ready-7": "ops", // Incident log
};

// The starters the server builds (src/templates/starters.rs). Each opens as
// a draft with sample rows; nothing goes out until the owner shares it.
const starterMeta: TemplateMeta[] = [
  {
    key: "starter-sales-poc",
    title: "Sales POC",
    detail: "The prospect's records, a chart and call notes, ready for the call",
    category: "sales",
    icon: Sparkles,
    kind: "starter",
  },
  {
    key: "starter-poc-dashboard",
    title: "Custom dashboard",
    detail: "Key numbers, a chart and a table on product data, for one prospect",
    category: "sales",
    icon: Sparkles,
    kind: "starter",
  },
  {
    key: "starter-poc-approval",
    title: "Approval flow",
    detail: "The prospect asks, your team approves or rejects with a reason",
    category: "sales",
    icon: CircleCheck,
    kind: "starter",
  },
  {
    key: "starter-poc-integration",
    title: "Integration preview",
    detail: "Run the prospect's records through your integration, with a log",
    category: "sales",
    icon: RefreshCw,
    kind: "starter",
  },
  {
    key: "starter-hackathon",
    title: "Hackathon portal",
    detail: "Teams submit, judges score, a leaderboard ranks them",
    category: "partner",
    icon: Vote,
    kind: "starter",
  },
  {
    key: "starter-buildathon",
    title: "Buildathon portal",
    detail: "Register, submit with proof, run demos and challenges, judge and publish",
    category: "partner",
    icon: Sparkles,
    kind: "starter",
  },
  {
    key: "starter-admin-console",
    title: "Admin console",
    detail: "Change customer records with before and after, and an audit log",
    category: "ops",
    icon: Database,
    kind: "starter",
  },
];

const skillMeta: TemplateMeta[] = [
  {
    key: "skill-1",
    title: "Review changes",
    detail: "Approve suggested data corrections before they are saved",
    category: "ops",
    icon: Database,
    kind: "skill",
  },
  {
    key: "stock",
    title: "Stock count",
    detail: "Recount only the differences",
    category: "ops",
    icon: PackageCheck,
    kind: "skill",
  },
  {
    key: "skill-3",
    title: "Customer lifecycle",
    detail: "Prepare onboarding steps and reply drafts for each customer",
    category: "customer",
    icon: MessageSquareText,
    kind: "skill",
  },
  {
    key: "skill-2",
    title: "Campaign studio",
    detail: "Edit, preview and archive customer newsletters",
    category: "customer",
    icon: Mail,
    kind: "skill",
  },
  {
    key: "skill-0",
    title: "Seat booking",
    detail: "Sessions with real seat limits",
    category: "partner",
    icon: CalendarCheck,
    kind: "skill",
  },
];

export const templateCatalog: TemplateMeta[] = [
  ...starterMeta,
  ...skillMeta,
  ...aiApps.map((s, i) => ({
    key: "ai-" + i,
    title: s.title,
    detail: s.detail,
    category: placed["ai-" + i] ?? "other",
    icon: s.icon as typeof Sparkles,
    kind: "ai" as const,
  })),
  ...readyMade.map((s, i) => ({
    key: "ready-" + i,
    title: s.title,
    detail: s.detail,
    category: placed["ready-" + i] ?? "other",
    icon: s.icon as typeof Sparkles,
    kind: "ready" as const,
  })),
  {
    key: "standin",
    title: "Stand-in",
    detail: "Keep a job moving while its usual tool is down",
    category: "internal",
    icon: Hourglass,
    kind: "standin",
  },
  {
    key: "guided",
    title: "Guided workflows",
    detail: "Review, check-in and awards from a saved list",
    category: "internal",
    icon: Workflow as typeof Sparkles,
    kind: "guided",
  },
];

export const templateByKey = (key: string) =>
  templateCatalog.find((t) => t.key === key);

const homeTemplateKeys = [
  "starter-sales-poc",
  "starter-poc-approval",
  "starter-admin-console",
  "starter-hackathon",
  "ai-2",
  "ready-0",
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
  // Studio drafts (projects never published), listed with the apps.
  projects?: DraftProject[];
  onOpenProject?: (projectId: string) => void;
  // Plan mode: a new app gets a plan to approve before it builds.
  planMode?: boolean;
  onMode?: (mode: "plan" | "build") => void;
  // A gallery card picked: open Plan mode with its prompt filled.
  onPlanPrompt?: (text: string) => void;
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
  projects = [],
  onOpenProject,
  planMode = true,
  onMode,
  onPlanPrompt,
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
          {onMode && (
            <div className="mode-switch" role="group" aria-label="Build mode">
              <button
                type="button"
                aria-pressed={planMode}
                onClick={() => onMode("plan")}
              >
                Plan first
              </button>
              <button
                type="button"
                aria-pressed={!planMode}
                onClick={() => onMode("build")}
              >
                Build now
              </button>
            </div>
          )}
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
      {onPlanPrompt && (
        <PromptGallery onPick={onPlanPrompt} disabled={!!busy} />
      )}
      <AgentDrafts
        drafts={drafts}
        onOpen={onOpenDraft}
        onRefresh={onRefresh}
      />
      {apps &&
        (apps.length || (onOpenProject && projects.length) ? (
          <AppLedger
            apps={apps}
            drafts={onOpenProject ? projects : []}
            onOpen={onOpen}
            onOpenDraft={onOpenProject}
            onAll={onAllApps}
            limit={6}
            onChanged={() => void onRefresh()}
          />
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

export const templateCategories: {
  id: TemplateCategory;
  label: string;
  lede: string;
}[] = [
  {
    id: "sales",
    label: "Sales POCs",
    lede: "Show a prospect your product on their own data, then close it when the deal is decided.",
  },
  {
    id: "partner",
    label: "Partner and events",
    lede: "Portals for partners, hackathons and events, open for as long as they run.",
  },
  {
    id: "ops",
    label: "Ops consoles",
    lede: "Approve, fix and triage live records, with a log of who changed what.",
  },
  {
    id: "customer",
    label: "Customer apps",
    lede: "Things your customers fill in or read: onboarding, feedback, newsletters.",
  },
  {
    id: "internal",
    label: "Internal tools",
    lede: "Small tools for your own team, from equipment loans to stand-ins.",
  },
  { id: "other", label: "Other", lede: "Samples that show what a short-lived app can do." },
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
  const [filter, setFilter] = useState<"all" | TemplateCategory>(() => {
    const want = new URLSearchParams(location.hash.split("?")[1] ?? "").get("c");
    return templateCategories.some((c) => c.id === want) ? (want as TemplateCategory) : "all";
  });
  const pick = (id: "all" | TemplateCategory) => {
    setFilter(id);
    history.replaceState(null, "", "#templates" + (id === "all" ? "" : "?c=" + id));
  };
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
          <p>Each opens as a draft with sample rows and no model call. Nothing goes out until you share it.</p>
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
        <div className="tpl-filters" role="group" aria-label="Show templates for">
          {[{ id: "all" as const, label: "All" }, ...templateCategories].map((f) => {
            const count = templateCatalog.filter(
              (t) => f.id === "all" || t.category === f.id,
            ).length;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                className={filter === f.id ? "active" : ""}
                onClick={() => pick(f.id)}
              >
                {f.label}
                <span className="tpl-count">{count}</span>
              </button>
            );
          })}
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
      {shown.length ? (
        templateCategories
          .filter((c) => shown.some((t) => t.category === c.id))
          .map((c) => (
            <section
              key={c.id}
              className="tpl-group"
              aria-labelledby={"tpl-group-" + c.id}
            >
              <div className="tpl-group-head">
                <h2 id={"tpl-group-" + c.id}>{c.label}</h2>
                <p>{c.lede}</p>
              </div>
              <div className="tpl-grid tpl-grid-all">
                {shown
                  .filter((t) => t.category === c.id)
                  .map((item) => (
                    <TemplateCard key={item.key} item={item} onOpen={onOpen} />
                  ))}
              </div>
            </section>
          ))
      ) : (
        <div className="zero">
          <Search />
          <h3>No templates match</h3>
          <p>Try a shorter word or another group.</p>
          <button
            className="u-link"
            onClick={() => {
              setQuery("");
              pick("all");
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
  projects = [],
  onOpen,
  onOpenDraft,
  onNew,
  onStartPrompt,
  tools,
}: {
  runs: Run[];
  apps: AppSummary[];
  projects?: DraftProject[];
  onOpen: (id: string) => void;
  onOpenDraft?: (projectId: string) => void;
  onNew: () => void;
  onStartPrompt: (text: string) => void;
  tools?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [prompt, setPrompt] = useState("");
  const viewer = useRole() === "viewer";
  const drafts = onOpenDraft ? projects : [];
  const total = runs.length + apps.length + drafts.length;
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
            <summary>Results, retention and repeats</summary>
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
      {(apps.length > 0 || drafts.length > 0) && (
        <AppLedger
          apps={apps.filter((a) =>
            a.title.toLowerCase().includes(query.trim().toLowerCase()),
          )}
          drafts={drafts.filter((d) =>
            d.title.toLowerCase().includes(query.trim().toLowerCase()),
          )}
          onOpen={onOpen}
          onOpenDraft={onOpenDraft}
        />
      )}
      {runs.length > 0 && (
        <CustomList runs={runs} apps={[]} query={query} open={onOpen} />
      )}
      {tools && (
        <details className="apps-more">
          <summary>Results, retention and repeats</summary>
          {tools}
        </details>
      )}
    </section>
  );
}
