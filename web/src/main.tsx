import { clearAllPreviews } from "./previewStore";
import { clearChat } from "./chatStore";
import "./app.css";
import { plural } from "./plural";
import { createRoot } from "react-dom/client";
import {
  lazy,
  Suspense,
  useState,
  useMemo,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import {
  Braces,
  Download,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Database,
  FileSpreadsheet,
  Hourglass,
  House,
  Layers,
  LayoutGrid,
  Menu,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plug,
  Plus,
  ScanLine,
  Settings as SettingsIcon,
  Sparkles,
  LayoutTemplate,
  Trophy,
  Upload,
  UsersRound,
  Workflow as Flow,
  X,
} from "lucide-react";
import { api, ApiError } from "./api";
import { brandMode, pageBrand } from "./brand";
import {
  AppsPage,
  TemplatesPage,
  templateByKey,
} from "./Home";
import { clipUnits, firstGlyph } from "./text";
import { NexusLimit, nexusLimit, withoutKeyStep } from "./NexusLimit";
import type { Manifest, Run, State, Source } from "./types";
import { Account, Brand, Theme, isDemo } from "./Account";
import { draftManifest, parseManifest } from "./manifest";
import { importTemplate, exportTemplate } from "./template";
import { readProposal } from "./planner";
import "./style.css";
import "./shell.css";
import { clearStoredDraft, type DraftReturn } from "./versions";
import { receiptLine } from "./receipt";
import ScreenBoundary, {
  recoverPreloadFailure,
  trackTypedText,
} from "./ScreenBoundary";
import type { WorkspaceData, ProviderConfig, AppRun, Receipt } from "./v2types";
import { parseLocalInput } from "./time";
import { copyText } from "./clipboard";
import { closeDialog, openDialog } from "./dialog";
import { trackPages } from "./analytics";
import InviteAccept from "./InviteAccept";
import { setRole, useRole, useWorkspaceLabel } from "./role";
import { SettingsPage, isSettingsPage, settingsSectionFor } from "./Settings";

const approvalRoute = /^#authorize-embed\/([a-f0-9]{64})$/;
const RetentionSettings = lazy(() =>
  import("./Retention").then((m) => ({ default: m.RetentionSettings })),
);
const EmbedGate = lazy(() =>
  import("./Embed").then((m) => ({ default: m.EmbedGate })),
);
const AuthorizeEmbed = lazy(() =>
  import("./Embed").then((m) => ({ default: m.AuthorizeEmbed })),
);
const SharedEmbed = lazy(() =>
  import("./EmbedAuth").then((m) => ({ default: m.SharedEmbed })),
);
const ImportSource = lazy(() => import("./ImportSource"));
const ImportPage = lazy(() => import("./Import"));
const LoadTemplate = lazy(() => import("./LoadTemplate"));
const Gallery = lazy(() => import("./Gallery"));
const Room = lazy(() => import("./Room"));
const GuestView = lazy(() => import("./Guest"));
const LimitedView = lazy(() => import("./LimitedView"));
const RecordView = lazy(() => import("./RecordView"));
const RecordOwn = lazy(() => import("./RecordOwn"));
const Workflow = lazy(() => import("./Workflow"));
const Connections = lazy(() => import("./Connections"));
const Standins = lazy(() => import("./Standins"));
const AgentAccess = lazy(() => import("./AgentAccess"));
const Slack = lazy(() => import("./Slack"));
const Studio = lazy(() =>
  import("./Studio").then((m) => ({ default: m.Studio })),
);
const SitePage = lazy(() =>
  import("./Site").then((m) => ({ default: m.SitePage })),
);
const CustomApp = lazy(() =>
  import("./Studio").then((m) => ({ default: m.CustomApp })),
);
const Providers = lazy(() =>
  import("./Studio").then((m) => ({ default: m.Providers })),
);
const ResultsReport = lazy(() => import("./ResultsReport"));
const ResultsSearch = lazy(() => import("./ResultsSearch"));
const Recurring = lazy(() => import("./Recurring"));
const Evidence = lazy(() => import("./Evidence"));
const BusinessMap = lazy(() => import("./BusinessMap"));
const Loading = ({ label = "Opening…" }: { label?: string }) => (
  <p className="studio-note" role="status">
    {label}
  </p>
);

const samples = [
  [
    "Tidepool",
    "Wave Lab",
    "A coastal sensor network that flags harmful algal blooms.",
  ],
  [
    "Field Notes",
    "Orchard",
    "An offline notebook that turns crop observations into a field log.",
  ],
  [
    "Switchboard",
    "Northstar",
    "A multilingual helpline that connects volunteers with local requests.",
  ],
].map(([title, team, detail], i) => ({ id: "p" + i, title, team, detail }));
const starters = [
  {
    icon: UsersRound,
    title: "Review projects",
    detail: "Assign judges and collect scores",
    prompt:
      "Create a judging room with Maya, Leo and Sam. Two reviews per project, close tomorrow at 6pm.",
  },
  {
    icon: ScanLine,
    title: "Check in guests",
    detail: "Share a list with event staff",
    prompt: "Check in guests with Priya and Alex until tomorrow at 9pm.",
  },
  {
    icon: Trophy,
    title: "Issue awards",
    detail: "Use the results of a review",
    prompt: "Make printable awards for the top 3 teams. Close in 7 days.",
  },
];
const kinds = { review: "Review room", checkin: "Check-in", awards: "Awards" };
const local = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const errMsg = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong. Try again.";
function Dialog({
  label,
  close,
  children,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const d = ref.current!;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    openDialog(d);
    return () => {
      try {
        closeDialog(d);
      } catch {
        // The dialog may already be detached from the page.
      }
      const target = opener.current;
      window.setTimeout(() => {
        if (target && target !== document.body && target.isConnected)
          target.focus();
        else {
          const fallback = Array.from(
            document.querySelectorAll<HTMLElement>(
              ".u-top button, main button, main a[href]",
            ),
          ).find((el) => el.getClientRects().length > 0);
          fallback?.focus();
        }
      }, 0);
    };
  }, []);
  return (
    <dialog className="u-dialog" aria-label={label} ref={ref} onCancel={close}>
      <button
        type="button"
        className="u-icon u-close"
        onClick={close}
        aria-label="Close"
      >
        <X size={17} />
      </button>
      {children}
    </dialog>
  );
}
const assignmentRoute = /^participate\/([a-f0-9]{64})$/;
function AccountId({ close }: { close: () => void }) {
  const [value, show] = useState("");
  const [error, fail] = useState("");
  const [copied, done] = useState(false);
  useEffect(() => {
    let disposed = false;
    api<{ id: string }>("/api/identity", {})
      .then(({ id }) => {
        if (!disposed) show(id);
      })
      .catch((e) => {
        if (!disposed) fail(errMsg(e));
      });
    return () => {
      disposed = true;
    };
  }, []);
  return (
    <Dialog label="Your Account ID" close={close}>
      <h2>Your Account ID</h2>
      <p>
        Send this ID directly to the organizer so they can assign you records.
        Open their link while signed in to this account.
      </p>
      {value && (
        <input
          aria-label="Account ID"
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      {error && <p role="alert">{error}</p>}
      <button
        className="u-primary"
        disabled={!value}
        onClick={() =>
          copyText(value).then((ok) =>
            ok ? done(true) : fail("Select the ID and copy it manually."),
          )
        }
      >
        {copied ? "Copied" : "Copy Account ID"}
      </button>
    </Dialog>
  );
}
function takeTryPrompt() {
  try {
    const text = sessionStorage.getItem("untl-try-prompt");
    if (text) sessionStorage.removeItem("untl-try-prompt");
    return text || "";
  } catch {
    return "";
  }
}

function JoinDialog({
  close,
  onJoined,
}: {
  close: () => void;
  onJoined: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api<State>("/api/signup", fields);
      setDone(true);
      await onJoined();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }
  if (done)
    return (
      <>
        <h2>Account created</h2>
        <p>Your draft is now in your workspace. You can publish it.</p>
        <button type="button" className="u-primary" onClick={close}>
          Continue
        </button>
      </>
    );
  return (
    <form className="join-form" onSubmit={submit}>
      <h2>Create your free account</h2>
      <p>Keep this app, publish it and invite your team.</p>
      <label>
        Your name
        <input name="name" required maxLength={64} autoComplete="name" />
      </label>
      <label>
        Email
        <input
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          placeholder="you@company.com"
        />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          placeholder="At least 8 characters"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="u-primary" disabled={busy}>
        {busy ? "Creating account…" : "Create account"}
      </button>
    </form>
  );
}

function Workspace({
  state,
  refresh,
  exit,
}: {
  state: State;
  refresh: () => Promise<void>;
  exit: () => void;
}) {
  const { user, runs, sources } = state;
  const [tryPrompt] = useState(takeTryPrompt);
  const [joinOpen, setJoinOpen] = useState(false);
  const role = useRole();
  const place = useWorkspaceLabel();
  const [page, show] = useState(
    location.hash.slice(1) || (tryPrompt || (state.sandbox && !isDemo) ? "create" : "home"),
  );
  const [extra, setExtra] = useState<WorkspaceData>();
  // A background build can finish after the tab loses its response. On a
  // reload of the unaddressed editor, resolve the newest server draft before
  // Studio can restore an older local copy and replace the URL with its id.
  const [recoverDraft, setRecoverDraft] = useState(() =>
    location.hash === "#create" && !tryPrompt && !history.state?.untlPlan && !history.state?.untlChat &&
    (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload",
  );
  const [edits, setEdits] = useState(new Map<string, number>());
  const [projects, setProjects] = useState<
    { id: string; title: string; updated: number }[]
  >([]);
  const [config, setConfig] = useState<ProviderConfig>({
    provider: "nexus",
    model: "",
    key: "",
  });
  // The last provider with a key stays pickable after switching to Nexus Auto.
  const [keyed, setKeyed] = useState<ProviderConfig | null>(null);
  const configure = (next: ProviderConfig) => {
    if (next.provider !== "nexus" && next.key.trim() && next.model.trim())
      setKeyed(next);
    setConfig(next);
  };
  const [identity, showIdentity] = useState(false);
  const [agent, showAgent] = useState(false);
  const [folded, setFolded] = useState(
    () => localStorage.getItem("untl-sidebar-folded") === "1",
  );
  const [railOpen, setRailOpen] = useState(false);
  const toggleFolded = () => {
    if (work) {
      setRailOpen(rail);
      if (folded) setFolded(false);
      return;
    }
    setFolded((f) => {
      localStorage.setItem("untl-sidebar-folded", f ? "0" : "1");
      return !f;
    });
  };
  const [storedPrompt, preserve] = useState(tryPrompt);
  const [session, changeSession] = useState<{
    key: number;
    seed?: string;
    reuse?: AppRun;
    again?: AppRun;
    sales?: boolean;
    followUp?: boolean;
    startTemplate?: string;
    startModal?: "layout" | "source";
    autoBuild?: boolean;
  }>(() => (tryPrompt ? { key: 1, autoBuild: true } : { key: 0 }));
  // A sidebar visit should return to this tab's draft. New app creates a
  // separate editing session, even when the same owner starts it.
  const draftReturn = useMemo<{ current?: DraftReturn }>(
    () => ({}),
    [session.key, user.email],
  );
  const [fetchError, showError] = useState("");
  const contextVersion = useRef(0);
  const reloadContext = useCallback(async () => {
    const seq = ++contextVersion.current;
    try {
      const data = await api<WorkspaceData>("/api/context");
      if (seq !== contextVersion.current) return;
      void clearChat(state.workspace?.id, new Set(data.apps.map(app => app.id)));
      setExtra(data);
      showError("");
    } catch (e) {
      if (seq === contextVersion.current) showError(errMsg(e));
      throw e;
    }
  }, [state.workspace?.id]);
  type ProjectSummary = {
    id: string;
    title: string;
    updated: number;
    app: string | null;
    versions?: number;
    hasPlan?: boolean;
  };
  const refreshProjects = useCallback(async () => {
    try {
      const r = await api<{ projects: ProjectSummary[] }>("/api/projects");
      setEdits(new Map((r.projects ?? []).flatMap((p) => p.app ? [[p.app, p.updated] as const] : [])));
      setProjects(
        (r.projects ?? [])
          .filter((p) => !p.app && ((p.versions ?? 0) > 0 || p.hasPlan))
          .map((p) => ({ id: p.id, title: p.title, updated: p.updated })),
      );
    } catch {
      // Keep the last list; the next focus or visit refreshes it.
    }
  }, []);
  useEffect(() => {
    const onProjects = () => { void refreshProjects(); };
    window.addEventListener("untl:projects", onProjects);
    return () => window.removeEventListener("untl:projects", onProjects);
  }, [refreshProjects]);
  useEffect(() => {
    void reloadContext().catch(() => {});
    let active = true;
    api<{ projects: ProjectSummary[] }>(
      "/api/projects",
    )
      .then((r) => {
        if (!active) return;
        if (recoverDraft && page === "create" && session.key === 0) {
          // GET /projects is ordered by last update, newest first.
          const latest = r.projects.find(p => !p.app && (p.versions ?? 0) > 0);
          if (latest) show("create/" + latest.id);
        }
        setEdits(new Map((r.projects ?? []).flatMap((p) => p.app ? [[p.app, p.updated] as const] : [])));
        setProjects(
          (r.projects ?? [])
            .filter((p) => !p.app && ((p.versions ?? 0) > 0 || p.hasPlan))
            .map((p) => ({ id: p.id, title: p.title, updated: p.updated })),
        );
      })
      .catch(() => {})
      .finally(() => { if (active) setRecoverDraft(false); });
    return () => { active = false; };
  }, [reloadContext, page]);
  useEffect(() => {
    const onFocus = () => {
      if (document.hidden || assignmentRoute.test(location.hash.slice(1)))
        return;
      void reloadContext().catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reloadContext]);
  function studio(
    seed?: string,
    reuse?: AppRun,
    sales = false,
    followUp = false,
    again?: AppRun,
  ) {
    if (!seed) preserve("");
    if (page === "create") void reloadContext().catch(() => {});
    changeSession((prev) => ({
      key: prev.key + 1,
      seed,
      reuse,
      again,
      sales,
      followUp,
    }));
    go("create");
  }
  function openTemplate(key: string) {
    const t = templateByKey(key);
    if (
      !t &&
      !key.startsWith("draft-") &&
      !key.startsWith("saved-") &&
      !key.startsWith("project-")
    )
      return;
    if (t?.kind === "guided") {
      go("new");
      return;
    }
    if (t?.kind === "standin") {
      go("settings/advanced");
      return;
    }
    if (t?.kind === "starter") {
      // The server builds the starter as a draft project; Studio opens it.
      working("Opening " + t.title + "…");
      fail("");
      api<{ project: string }>("/api/templates/starter", {
        id: key.slice("starter-".length),
      })
        .then((r) => openTemplate("project-" + r.project))
        .catch((e: Error) => fail(e.message))
        .finally(() => working(""));
      return;
    }
    changeSession((prev) => ({ key: prev.key + 1, startTemplate: key }));
    go("create");
  }
  function startPrompt(text: string) {
    if (!text.trim()) return;
    preserve(text);
    changeSession((prev) => ({ key: prev.key + 1, autoBuild: true }));
    go("create");
  }
  function openStudioModal(which: "layout" | "source") {
    changeSession((prev) => ({ key: prev.key + 1, startModal: which }));
    go("create");
  }
  const inSettings = isSettingsPage(page);
  const settingsSection = settingsSectionFor(page);
  const custom = page.startsWith("app/") ? page.slice(4) : "";
  // A draft has its own address too: create/<projectId>.
  const createId = page.startsWith("create/") ? page.slice(7) : "";
  // Work screens (the map, a draft or an app editor) give the canvas the
  // width: the sidebar shows as an icon rail there unless the owner opens it.
  const work = page === "create" || page === "map" || page.startsWith("map/") || !!custom || !!createId;
  useEffect(() => setRailOpen(false), [page]);
  const rail = folded || (work && !railOpen);
  const evidenceFor = page.startsWith("evidence/") ? page.slice(9) : "";
  const report = page.startsWith("report/") ? page.slice(7) : "";
  const recent = [
    ...runs.map((r) => ({
      id: r.id,
      title: r.manifest.title,
      live: r.status === "live",
      at: r.createdAt,
    })),
    ...(extra?.apps ?? []).map((a) => ({
      id: "app/" + a.id,
      title: a.title,
      live: !a.closedAt,
      at: a.createdAt,
    })),
    // Drafts (a plan or a saved version not yet published) show under Recent.
    ...projects.map((p) => ({
      id: "create/" + p.id,
      title: p.title,
      live: false,
      at: p.updated,
    })),
  ].sort((a, b) => b.at - a.at);
  const countLive = recent.filter((a) => a.live).length;
  const [prompt, type] = useState(""),
    [sid, select] = useState(""),
    [plan, setPlan] = useState<Manifest | null>(null);
  const [ai, enable] = useState(false),
    [manual, chooseManual] = useState(false);
  const [model, setModel] = useState(""),
    [busy, working] = useState(""),
    [limit, setLimit] = useState(""),
    [error, fail] = useState("");
  const [dialog, setDialog] = useState<
      | "import"
      | "source"
      | "workflow"
      | "inspect"
      | "export"
      | "load"
      | "leave"
      | null
    >(null),
    [menu, toggle] = useState(false);
  const [peek, inspect] = useState<Source | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const loadAfterSelection = useRef(false);
  const room = runs.find((r) => r.id === page);
  const source = sources.find(
    (s) => s.id === (page === "plan" ? plan?.sourceId : sid),
  );
  const derived = sources.filter((s) =>
    runs.some((r) => r.resultSourceId === s.id),
  );
  const structured = /^[{[]/.test(prompt.trim());
  const usingAI = ai && !manual && !structured;
  const live = runs.filter((r) => r.status === "live");
  const guestCount =
    plan?.kind === "awards" ? plan.topN : plan?.reviewers.length;
  // A viewer cannot build, so the start page opens on the app list.
  useEffect(() => {
    if (role === "viewer" && (page === "create" || page.startsWith("create/"))) go("apps");
  });
  function go(next: string) {
    location.hash = next;
    show(next);
    toggle(false);
    fail("");
    setLimit("");
    setDialog(null);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const update = () => {
      if (location.hash.slice(1) !== "new") loadAfterSelection.current = false;
      show(location.hash.slice(1) || "home");
      setDialog(null);
      toggle(false);
      fail("");
      setLimit("");
    };
    window.addEventListener("hashchange", update);
    api<{ enabled: boolean }>("/api/plan")
      .then((r) => enable(r.enabled))
      .catch(() => enable(false));
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    if (!live.length) return;
    const tick = () => {
      if (!document.hidden) void refresh().catch(() => {});
    };
    const timer = setInterval(tick, 6500);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [refresh, live.length]);
  function newApp(id = "", request = "") {
    if (busy) return;
    setPlan(null);
    select(id);
    type(request);
    setModel("");
    go("new");
    setTimeout(() => input.current?.focus(), 30);
  }
  function draftFrom(r: Run) {
    select(r.manifest.sourceId);
    setPlan({ ...r.manifest, deadline: Date.now() + 86400000 });
    type("");
    setModel("Saved setup");
    go("plan");
  }
  function awards(r: Run) {
    const s = derived.find((d) => d.id === r.resultSourceId);
    if (!s) return;
    select(s.id);
    const p = starters[2].prompt.replace(
      "3",
      String(Math.min(3, s.items.length)),
    );
    type(p);
    setPlan({
      ...draftManifest(p, s),
      title: clipUnits(r.manifest.title, 72) + " awards",
    });
    setModel("From review results");
    go("plan");
  }
  function useSource(s: Source) {
    setPlan(null);
    select(s.id);
    go("new");
    if (loadAfterSelection.current) {
      loadAfterSelection.current = false;
      setDialog("load");
    } else {
      setTimeout(() => input.current?.focus(), 10);
    }
  }
  async function signOut() {
    if (busy) return;
    working("Signing out…");
    try {
      await api("/api/logout", {});
      clearStoredDraft(state.user.email);
      await Promise.all([clearChat(state.workspace?.id), clearAllPreviews()]);
      exit();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearStoredDraft(state.user.email);
        await Promise.all([clearChat(state.workspace?.id), clearAllPreviews()]);
        exit();
      } else fail(errMsg(e));
      setDialog(null);
      working("");
    }
  }
  async function sample() {
    const existing = sources.find(
      (s) =>
        s.name === "Demo day · Sample" &&
        s.items.length === samples.length &&
        s.items.every((item, i) =>
          Object.entries(item).every(
            ([key, value]) => samples[i][key as keyof typeof item] === value,
          ),
        ),
    );
    if (existing) return existing;
    const saved = await api<Source>("/api/sources", {
      name: "Demo day · Sample",
      items: samples,
    });
    await refresh();
    return saved;
  }
  async function propose() {
    if (busy || !prompt.trim()) return;
    if (!source) {
      setDialog("source");
      return;
    }
    if (!structured && prompt.length > 1200) {
      fail("Shorten your request to 1,200 characters.");
      return;
    }
    if (prompt.length > 5000) {
      fail("This template exceeds 5,000 characters.");
      return;
    }
    working("Preparing draft…");
    fail("");
    setLimit("");
    try {
      const s = source;
      select(s.id);
      let m: Manifest, via: string;
      if (structured) {
        m = importTemplate(prompt, s);
        via = "Imported template";
      } else if (usingAI) {
        const now = new Date();
        const reply = await api<{
          text: string;
          model: string;
          tokens: number;
          receipt?: Receipt;
        }>("/api/plan", {
          prompt,
          count: s.items.length,
          now: local(+now),
          weekday: now.toLocaleDateString("en-US", { weekday: "long" }),
        });
        m = readProposal(reply.text, s, +now, prompt);
        via = reply.receipt
          ? receiptLine(reply.receipt)
          : reply.model +
            (reply.tokens
              ? " · " + reply.tokens.toLocaleString() + " tokens"
              : "");
      } else {
        m = draftManifest(prompt, s);
        via = "Template draft";
      }
      if (m.kind === "awards" && !derived.some((d) => d.id === s.id))
        throw Error(
          "Awards need a finished review. Choose its results as your source.",
        );
      setPlan(m);
      setModel(via);
      go("plan");
    } catch (e) {
      const blocked = nexusLimit(e);
      if (blocked) setLimit(blocked.message);
      else fail(errMsg(e));
    } finally {
      working("");
    }
  }
  async function launch() {
    if (!plan || !source || busy) return;
    if (plan.kind === "awards" && !derived.some((d) => d.id === source.id)) {
      fail("Choose results from a finished review to create awards.");
      return;
    }
    working("Launching…");
    fail("");
    try {
      const manifest = parseManifest(plan, [source]);
      const r = await api<Run>("/api/runs", { manifest });
      setPlan(null);
      type("");
      select("");
      go(r.id);
      await refresh();
    } catch (e) {
      fail(errMsg(e));
    } finally {
      working("");
    }
  }
  const inspectSource = (s: Source) => {
    inspect(s);
    setDialog("inspect");
  };
  const list = (entries: Run[]) => (
    <div className="run-list">
      {entries.map((r) => (
        <button key={r.id} onClick={() => go(r.id)}>
          <span className="u-tile">
            {r.status === "closed" ? <CircleCheck /> : <Hourglass />}
          </span>
          <span className="run-name">
            {r.manifest.title}
            <small>
              {r.done} of {r.total} done ·{" "}
              {r.closedAt
                ? "Closed " + date(r.closedAt)
                : "Until " + date(r.manifest.deadline)}
            </small>
          </span>
          <span className={"tag " + r.status}>{r.status}</span>
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  );
  const participant = page.match(assignmentRoute)?.[1];
  if (participant)
    return (
      <main className="assigned-screen">
        <button className="u-link" onClick={() => go("apps")}>
          Back to my workspace
        </button>
        <Suspense fallback={<Loading label="Opening app…" />}>
          <CustomApp key={participant} id={participant} guest participant />
        </Suspense>
      </main>
    );
  return (
    <div className={"workspace" + (rail ? " folded" : "")}>
      {identity && <AccountId close={() => showIdentity(false)} />}
      {menu && (
        <button
          aria-label="Close navigation"
          className="shade"
          onClick={() => toggle(false)}
        />
      )}
      <aside
        className={
          "sidebar" + (menu ? " open" : "") + (rail ? " folded" : "")
        }
      >
        <div className="side-top">
          <Brand />
          <button
            className="u-icon side-fold"
            onClick={toggleFolded}
            aria-label={rail ? "Expand navigation" : "Fold navigation"}
            aria-expanded={!rail}
            title={rail ? "Expand navigation" : "Fold navigation"}
          >
            {rail ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
        {role !== "viewer" && (
          <button
            className="u-primary add"
            onClick={() => studio()}
            aria-label="New app"
            title="New app"
          >
            <Plus size={18} />
            <span className="side-label">New app</span>
          </button>
        )}
        <nav>
          <button className={page === "home" ? "active" : ""} onClick={() => go("home")} title="Home">
            <House />
            <span className="side-label">Home</span>
          </button>
          <button
            className={page === "apps" || custom || report || room ? "active" : ""}
            onClick={() => go("apps")}
            title="Apps"
          >
            <LayoutGrid />
            <span className="side-label">Apps</span>
            {countLive > 0 && (
              <span className="side-count">{countLive} live</span>
            )}
          </button>
          <button
            className={page.split("?")[0] === "templates" ? "active" : ""}
            onClick={() => go("templates")}
            title="Templates"
          >
            <LayoutTemplate />
            <span className="side-label">Templates</span>
          </button>
          <button
            className={page === "gallery" ? "active" : ""}
            onClick={() => go("gallery")}
            title="Gallery"
          >
            <Layers />
            <span className="side-label">Gallery</span>
          </button>
          <button
            className={page === "map" || page.startsWith("map/") ? "active" : ""}
            onClick={() => go("map")}
            title="Business map"
          >
            <Network />
            <span className="side-label">Business map</span>
          </button>
          <button
            className={page === "import" ? "active" : ""}
            onClick={() => go("import")}
            title="Import an app"
          >
            <Upload />
            <span className="side-label">Import app</span>
          </button>
          <button
            className={page === "settings/data" ? "active" : ""}
            onClick={() => go("settings/data")}
            title="Connections"
          >
            <Plug />
            <span className="side-label">Connections</span>
          </button>
        </nav>
        {recent.length > 0 && (
          <div className="recent">
            <small className="side-label">Recent</small>
            {recent.slice(0, 6).map((r) => (
              <button
                className={r.id === page ? "active" : ""}
                key={r.id}
                title={r.title}
                aria-label={r.title}
                onClick={() => go(r.id)}
              >
                <i className={r.live ? "live" : "closed"} />
                <span className="side-label">{r.title}</span>
              </button>
            ))}
          </div>
        )}
        <div className="identity">
          <span>{firstGlyph(user.name).toUpperCase()}</span>
          <div className="side-label">
            {user.name}
            <small>
              {isDemo ? "24-hour demo" : state.sandbox ? "Preview, 24 hours" : place}
            </small>
          </div>
          <button
            className={"u-icon" + (inSettings ? " active" : "")}
            onClick={() => go("settings")}
            aria-label="Settings"
            title="Settings"
          >
            <SettingsIcon size={17} />
          </button>
        </div>
      </aside>
      <div className="desk">
        <header className="u-top">
          <button
            className="u-icon u-menu"
            onClick={() => toggle(true)}
            aria-label="Open navigation"
          >
            <Menu size={19} />
          </button>
          <span className="u-workspace">
            {isDemo
              ? "Demo workspace"
              : state.sandbox
                ? "Preview workspace"
                : "Workspace"}
          </span>
          <Theme />
        </header>
        <main
          className={
            page === "create" || createId || custom
              ? "stage studio-stage"
              : page === "map" || page.startsWith("map/")
                ? "stage map-stage"
                : "stage"
          }
        >
          {state.sandbox && (
            <div className="sandbox-bar" role="status">
              <span>
                <strong>Preview workspace.</strong> Create a free account to
                keep this app and publish it.
              </span>
              <button
                type="button"
                className="u-primary"
                onClick={() => setJoinOpen(true)}
              >
                Create account
              </button>
            </div>
          )}
          <Suspense fallback={<Loading />}>
          {fetchError && (
            <div className="error" role="alert">
              {fetchError}
              <button
                className="u-link"
                onClick={() => void reloadContext().catch(() => {})}
              >
                Retry
              </button>
            </div>
          )}
          {agent && (
            <Dialog label="Agent access" close={() => showAgent(false)}>
              <h2>Agent access</h2>
              <Suspense fallback={<Loading />}>
                <AgentAccess />
              </Suspense>
            </Dialog>
          )}
          {limit && (
            <NexusLimit
              message={`${withoutKeyStep(limit)} Plans use Nexus Auto only. Use a template to build this workflow without a model call.`}
              offer={["template"]}
              onPath={(path) => {
                if (path === "template") {
                  setLimit("");
                  chooseManual(true);
                  loadAfterSelection.current = !source;
                  setDialog(source ? "load" : "source");
                }
              }}
              close={() => setLimit("")}
            />
          )}
          {error && (
            <div role="alert" className="error">
              {error}
              <button
                className="u-icon"
                aria-label="Dismiss error"
                onClick={() => fail("")}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {inSettings ? (
            <SettingsPage
              section={settingsSection}
              onSection={(id) => go("settings/" + id)}
              user={state.user}
              demo={isDemo}
              runtime={extra?.runtime}
              nexusEnabled={!!extra?.enabled}
              slackLinked={extra?.slack?.linked}
              busy={busy}
              connections={
                extra ? (
                  <Connections
                    onPreview={(id) => studio(id, undefined, true)}
                    context={extra}
                    onUse={(id) => studio(id)}
                    onRefresh={reloadContext}
                  />
                ) : (
                  <p>Opening connections…</p>
                )
              }
              keys={
                extra ? (
                  <Providers
                    current={config}
                    enabled={!!extra.enabled}
                    apply={(c) => {
                      configure(c);
                      if (storedPrompt.trim()) {
                        changeSession((prev) => ({ key: prev.key + 1 }));
                        go("create");
                      }
                    }}
                  />
                ) : (
                  <p>Opening model keys…</p>
                )
              }
              slack={
                extra ? (
                  <Slack
                    context={extra}
                    refresh={reloadContext}
                    connect={() => go("settings/data")}
                  />
                ) : (
                  <p>Opening Slack…</p>
                )
              }
              standins={<Standins />}
              onAgent={() => showAgent(true)}
              onWorkflows={() => go("new")}
              onSources={() => go("sources")}
              onAccountId={() => showIdentity(true)}
              onSignOut={() => (isDemo ? setDialog("leave") : void signOut())}
            />
          ) : page === "create" || createId ? (
            extra && !recoverDraft ? (
              <Studio
                initialProject={createId || undefined}
                draftReturn={draftReturn}
                restoreStored={session.key === 0}
                refresh={reloadContext}
                key={user.email + ":" + session.key}
                context={extra}
                seed={session.seed}
                followUp={session.followUp}
                sales={session.sales}
                reuse={session.reuse}
                again={session.again}
                config={config}
                configure={(keep) => {
                  if (typeof keep === "string") preserve(keep);
                  go("settings/workspace");
                }}
                initialPrompt={storedPrompt}
                onPromptSent={() => preserve("")}
                connect={(text) => {
                  preserve(text);
                  go("settings/data");
                }}
                legacy={() => go("new")}
                applyConfig={configure}
                keyedConfig={keyed}
                launch={(a) => go("app/" + a.id)}
                owner={state.user.email}
                onAllTemplates={() => go("templates")}
                startTemplate={session.startTemplate}
                startModal={session.startModal}
                autoBuild={session.autoBuild}
                onConnect={() => go("settings/data")}
                onStartUsed={() =>
                  // Same key: the screen stays, only the one-time options go.
                  changeSession(
                    ({ startTemplate: _t, startModal: _m, autoBuild: _b, ...rest }) =>
                      rest,
                  )
                }
              />
            ) : (
              <p>Opening your workspace…</p>
            )
          ) : report ? (
            <ResultsReport
              key={report}
              id={report}
              back={() => go("app/" + report)}
              nexusEnabled={!!extra?.enabled}
            />
          ) : custom ? (
            <CustomApp
              key={custom}
              id={custom}
              back={() => go("apps")}
              refresh={reloadContext}
              nexusEnabled={!!extra?.enabled}
              evidence={extra && extra.runtime !== "aws" ? () => go("evidence/" + custom) : undefined}
              reuse={(app) => studio(undefined, app)}
              again={(app) => studio(undefined, undefined, false, false, app)}
              onUse={(id, again) => studio(id, undefined, false, again)}
            />
          ) : room ? (
            <Room
              key={room.id}
              run={room}
              source={sources.find((s) => s.id === room.manifest.sourceId)!}
              runtime={extra?.runtime}
              onRefresh={refresh}
              onBack={() => go("apps")}
              onReuse={() => draftFrom(room)}
              onAwards={() => awards(room)}
            />
          ) : page === "sources" ? (
            <section className="library">
              <div className="u-row">
                <h1>Sources</h1>
                <button
                  className="u-primary"
                  onClick={() => setDialog("import")}
                >
                  <Plus size={17} />
                  Import list
                </button>
              </div>
              <p>Import once and reuse the same records across apps.</p>
              {sources.length ? (
                <div className="run-list">
                  {sources.map((s) => (
                    <button key={s.id} onClick={() => inspectSource(s)}>
                      <span className="u-tile">
                        <FileSpreadsheet />
                      </span>
                      <span className="run-name">
                        {s.name}
                        <small>
                          {plural(s.items.length, "item")} · {date(s.createdAt)}
                        </small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="zero">
                  <Database />
                  <h3>No sources yet</h3>
                  <p>Import a CSV or paste rows from a spreadsheet.</p>
                </div>
              )}
            </section>
          ) : page === "map" || page.startsWith("map/") ? (
            <BusinessMap
              object={page.startsWith("map/") ? page.slice(4) : ""}
              onPick={(id) => go(id ? "map/" + id : "map")}
              onOpenApp={(id) => go("app/" + id)}
              onOpenDraft={(id) => openTemplate("project-" + id)}
              onBuild={() => studio()}
              onAddData={() => go("settings/data")}
            />
          ) : page === "import" ? (
            <ImportPage onOpen={(id) => go("app/" + id)} onMap={() => go("map")} />
          ) : page === "gallery" ? (
            <Gallery
              apps={extra?.apps ?? []}
              onOpenDraft={(id) => openTemplate("project-" + id)}
              refresh={reloadContext}
            />
          ) : page.split("?")[0] === "templates" ? (
            <TemplatesPage
              onOpen={openTemplate}
              onImportLayout={() => openStudioModal("layout")}
              onImportSource={() => openStudioModal("source")}
              skills={extra?.skills ?? []}
              drafts={extra?.agentDrafts ?? []}
              onOpenDraft={(id) => openTemplate("draft-" + id)}
              refresh={reloadContext}
            />
          ) : page === "apps" || page === "home" ? (
            !extra && !fetchError ? <Loading /> : <AppsPage
              key={page}
              home={page === "home"}
              edits={edits}
              refresh={reloadContext}
              onTemplate={openTemplate}
              agentDrafts={extra?.agentDrafts ?? []}
              runs={runs}
              apps={extra?.apps ?? []}
              projects={projects}
              onOpenDraft={role === "viewer" ? undefined : (id) => openTemplate("project-" + id)}
              onOpen={(id) => go(id)}
              onNew={() => studio()}
              onStartPrompt={startPrompt}
              tools={
                extra ? (
                  <>
                    {location.hostname !== "demo.untl.fyi" && (
                      <RetentionSettings
                        current={extra.retentionDays ?? 0}
                        refresh={reloadContext}
                      />
                    )}
                    {extra.apps.some((a) => a.closedAt) && (
                      <ResultsSearch
                        open={(id) => go("app/" + id)}
                        nexusEnabled={!!extra.enabled}
                      />
                    )}
                    <Recurring
                      apps={extra.apps}
                      plans={extra.plans ?? []}
                      open={(id) => go("app/" + id)}
                      again={async (id) => {
                        const app = await api<AppRun>("/api/apps/" + id);
                        studio(undefined, undefined, false, false, app);
                      }}
                      refresh={reloadContext}
                    />
                  </>
                ) : undefined
              }
            />
          ) : page === "plan" && plan && source ? (
            <section className="plan">
              <button className="u-link" onClick={() => go("new")}>
                ← Edit request
              </button>
              <div className="u-row">
                <h1>Review your plan</h1>
                <span className="tag">Draft</span>
              </div>
              <div className="u-row">
                <p className="run-meta">
                  {kinds[plan.kind]} · {model}
                </p>
                <button
                  className="template-btn"
                  onClick={() => setDialog("export")}
                >
                  <Download size={14} />
                  Template
                </button>
              </div>
              <div className="plan-body">
                <label>
                  App name
                  <input
                    value={plan.title}
                    onChange={(e) =>
                      setPlan({ ...plan, title: e.target.value })
                    }
                    maxLength={80}
                  />
                </label>
                <div className="u-row">
                  <span>Source</span>
                  <button
                    className="u-link"
                    onClick={() => inspectSource(source)}
                  >
                    {source.name} · {plural(source.items.length, "item")}
                  </button>
                </div>
                {plan.kind !== "awards" ? (
                  <label>
                    {plan.kind === "review" ? "Reviewers" : "Check-in staff"}
                    <small>Separate names with commas</small>
                    <input
                      key={"names-" + String(dialog === "workflow")}
                      defaultValue={plan.reviewers.join(", ")}
                      onChange={(e) =>
                        setPlan({
                          ...plan,
                          reviewers: e.target.value
                            .split(",")
                            .map((x) => x.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </label>
                ) : (
                  <label>
                    Number of recipients, in rank order
                    <input
                      type="number"
                      min={1}
                      max={source.items.length}
                      value={plan.topN}
                      onChange={(e) =>
                        setPlan({ ...plan, topN: Number(e.target.value) })
                      }
                    />
                  </label>
                )}
                {plan.kind === "review" && (
                  <div className="split">
                    <label>
                      Reviews per item
                      <input
                        type="number"
                        min={1}
                        max={plan.reviewers.length}
                        value={plan.reviewsPerItem}
                        onChange={(e) =>
                          setPlan({
                            ...plan,
                            reviewsPerItem: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                    <label>
                      Scoring criteria<small>1–5 each</small>
                      <input
                        key={"rubric-" + String(dialog === "workflow")}
                        defaultValue={plan.rubric.join(", ")}
                        onChange={(e) =>
                          setPlan({
                            ...plan,
                            rubric: e.target.value
                              .split(",")
                              .map((x) => x.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                    </label>
                  </div>
                )}
                <label>
                  <CalendarClock size={15} /> Close when all work is done or by
                  <input
                    type="datetime-local"
                    value={plan.deadline ? local(plan.deadline) : ""}
                    onChange={(e) =>
                      setPlan({
                        ...plan,
                        deadline: parseLocalInput(e.target.value) || 0,
                      })
                    }
                  />
                </label>
                <button
                  className="u-row flow-link"
                  onClick={() => setDialog("workflow")}
                >
                  <Flow size={16} />
                  Edit workflow <small>Flow, blocks & JSON</small>
                  <ChevronRight size={16} />
                </button>
              </div>
              <p className="consequence">
                {guestCount} private {guestCount === 1 ? "link" : "links"}.{" "}
                {plan.kind === "review"
                  ? "Each reviewer sees only assigned items."
                  : plan.kind === "checkin"
                    ? "All staff see the entire check-in list."
                    : "Each recipient sees one certificate. Tied scores use source order at the cutoff."}{" "}
                {location.hostname.endsWith(".ts.net")
                  ? "Only people with access to this private preview can open the links."
                  : "Anyone with a link can use it until the app closes."}{" "}
                Results stay in your workspace.
              </p>
              <button
                className="u-primary launch"
                onClick={launch}
                disabled={!!busy}
              >
                {busy || "Launch app"}
                <ArrowRight size={16} />
              </button>
            </section>
          ) : evidenceFor && extra && extra.runtime !== "aws" ? (
            <Evidence appId={evidenceFor} back={() => go("app/" + evidenceFor)} />
          ) : (
            <section className="start">
              <div className="hero">
                <span className="signature">
                  <img src="/mark.svg" alt="" />
                </span>
                <h1>Run a guided workflow</h1>
                <p>Start with a review, check-in or award.</p>
              </div>
              <div className="compose">
                <textarea
                  autoFocus
                  ref={input}
                  aria-label="Describe your app"
                  value={prompt}
                  maxLength={5000}
                  disabled={!!busy}
                  onChange={(e) => type(e.target.value)}
                  placeholder="Set up a review room for our projects until Friday at 6pm…"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey))
                      void propose();
                  }}
                />
                <div className="tools">
                  <button
                    disabled={!!busy}
                    onClick={() => setDialog("source")}
                    className="sourceBtn"
                  >
                    <Paperclip size={15} />
                    <span>{source ? source.name : "Choose a list"}</span>
                    <ChevronDown size={14} />
                  </button>
                  {structured ? (
                    <span className="ai">
                      <Braces size={14} />
                      Untl JSON
                    </span>
                  ) : ai ? (
                    <button
                      className="ai"
                      disabled={!!busy}
                      title="Switch between Nexus Auto and offline templates"
                      onClick={() => chooseManual(!manual)}
                    >
                      <Sparkles size={14} />
                      {usingAI ? "Nexus Auto" : "Template"}
                    </button>
                  ) : (
                    <span className="ai">Template mode</span>
                  )}
                  <button
                    className="u-primary send"
                    disabled={!prompt.trim() || !!busy}
                    onClick={propose}
                    aria-label={busy || "Generate plan"}
                  >
                    {busy ? (
                      <Hourglass className="spin" size={18} />
                    ) : (
                      <ArrowUp size={20} />
                    )}
                  </button>
                </div>
              </div>
              <div className="composehint" role="status">
                {busy ||
                  (structured
                    ? "Template stays local. Review names and expiry before you launch."
                    : usingAI
                      ? "Nexus sees your request, local time and item count. Records stay here."
                      : "Draft from a template, then edit every step before launch.")}
              </div>
              <div className="u-row">
                <h3>Start with a template</h3>
                <button className="u-link" onClick={() => go("sources")}>
                  Manage lists
                </button>
                <button
                  className="template-btn"
                  disabled={!!busy}
                  onClick={() => {
                    loadAfterSelection.current = !source;
                    setDialog(source ? "load" : "source");
                  }}
                >
                  <Braces size={15} />
                  Import JSON
                </button>
              </div>
              <div className="starters">
                {starters.map(({ title, detail, prompt: p, icon: I }, i) => (
                  <button
                    key={title}
                    disabled={!!busy || (i === 2 && !derived.length)}
                    onClick={() => {
                      newApp(
                        i === 2 ? derived[0].id : sid,
                        i === 2
                          ? p.replace(
                              "3",
                              String(Math.min(3, derived[0].items.length)),
                            )
                          : p,
                      );
                    }}
                  >
                    <I size={20} />
                    <strong>{title}</strong>
                    <span>
                      {i === 2 && !derived.length
                        ? "Unlocks after a review"
                        : detail}
                    </span>
                  </button>
                ))}
              </div>
              {!!runs.length && (
                <>
                  <div className="u-row">
                    <h3>Recent apps</h3>
                    <button className="u-link" onClick={() => go("apps")}>
                      View all
                    </button>
                  </div>
                  {list(runs.slice(0, 3))}
                </>
              )}
            </section>
          )}
          </Suspense>
        </main>
      </div>
      {joinOpen && (
        <Dialog label="Create your account" close={() => setJoinOpen(false)}>
          <JoinDialog close={() => setJoinOpen(false)} onJoined={refresh} />
        </Dialog>
      )}
      {dialog && (
        <Dialog
          label={
            {
              source: "Choose a source",
              import: "Import a list",
              workflow: "Edit workflow",
              inspect: "Source preview",
              export: "Export template",
              load: "Import template",
              leave: "Leave the demo workspace",
            }[dialog]
          }
          close={() => {
            loadAfterSelection.current = false;
            setDialog(null);
          }}
        >
          {dialog === "leave" ? (
            <>
              <h2>Leave your demo workspace?</h2>
              <p>
                You won’t be able to sign back in to this demo. Export any
                results you want to keep before signing out.
              </p>
              <div className="demo-actions">
                <button
                  className="u-link"
                  disabled={!!busy}
                  onClick={() => setDialog(null)}
                >
                  Keep working
                </button>
                <button
                  className="u-primary"
                  disabled={!!busy}
                  onClick={signOut}
                >
                  {busy || "Sign out"}
                </button>
              </div>
            </>
          ) : dialog === "load" ? (
            <Suspense fallback={<Loading />}>
              <LoadTemplate
                source={source}
                onChoose={(raw) => {
                  type(raw);
                  setDialog(null);
                  fail("");
                  input.current?.focus();
                }}
              />
            </Suspense>
          ) : dialog === "export" && plan ? (
            <>
              <h2>Reusable template</h2>
              <p>
                Includes the workflow, time remaining and scoring criteria. Your
                source, title, reviewer names and links stay here. Check the
                criteria before sharing.
              </p>
              <pre>{exportTemplate(plan)}</pre>
              <p>Paste the JSON into a new app and select a source.</p>
              <button
                className="u-primary"
                onClick={() => {
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(
                    new Blob([exportTemplate(plan)], {
                      type: "application/json",
                    }),
                  );
                  link.download = plan.kind + ".untl.json";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                }}
              >
                <Download size={15} />
                Download template
              </button>
            </>
          ) : dialog === "import" ? (
            <Suspense fallback={<Loading />}>
              <ImportSource
                onImported={(s) => {
                  void refresh()
                    .then(() => useSource(s))
                    .catch((e) => fail(errMsg(e)));
                }}
                onCancel={() => {
                  loadAfterSelection.current = false;
                  setDialog(null);
                }}
              />
            </Suspense>
          ) : dialog === "source" ? (
            <>
              <h2>
                {loadAfterSelection.current
                  ? "Choose a list for your template"
                  : "Choose a source"}
              </h2>
              <div className="run-list">
                <button disabled={!!busy} onClick={() => setDialog("import")}>
                  <Plus />
                  Import CSV or paste a list
                </button>
                {sources.map((s) => (
                  <button
                    key={s.id}
                    disabled={!!busy}
                    onClick={() => useSource(s)}
                  >
                    <FileSpreadsheet />
                    <span className="run-name">{s.name}</span>
                    {plural(s.items.length, "item")}
                  </button>
                ))}
                <button
                  disabled={!!busy}
                  onClick={async () => {
                    working("Adding sample projects…");
                    try {
                      useSource(await sample());
                    } catch (e) {
                      loadAfterSelection.current = false;
                      setDialog(null);
                      fail(errMsg(e));
                    } finally {
                      working("");
                    }
                  }}
                >
                  <Layers />
                  {busy || "Use three sample projects"}
                </button>
              </div>
            </>
          ) : dialog === "inspect" && peek ? (
            <>
              <h2>{peek.name}</h2>
              <p>
                {plural(peek.items.length, "item")} · Preview of the first 20
              </p>
              <div className="preview-list">
                {peek.items.slice(0, 20).map((it) => (
                  <div key={it.id}>
                    <strong>{it.title}</strong> {it.team}
                    <p>{it.detail}</p>
                  </div>
                ))}
              </div>
              {page !== "plan" && (
                <button className="u-primary" onClick={() => newApp(peek.id)}>
                  Use in new app <ArrowRight size={16} />
                </button>
              )}
            </>
          ) : dialog === "workflow" && plan && source ? (
            <>
              <h2>Workflow</h2>
              <Suspense fallback={<Loading />}>
                <Workflow manifest={plan} source={source} onChange={setPlan} />
              </Suspense>
              <button className="u-primary" onClick={() => setDialog(null)}>
                Back to plan
              </button>
            </>
          ) : null}
        </Dialog>
      )}
    </div>
  );
}
function Root() {
  const [state, set] = useState<State | null>(),
    [error, fail] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++version.current;
    try {
      const s = await api<State>("/api/state");
      if (n === version.current) {
        setRole(s.role, s.workspace);
        set(s);
        fail("");
      }
    } catch (e) {
      if (n !== version.current) return;
      if (e instanceof ApiError && e.status === 401) {
        set((prev) => {
          if (prev) {
            clearStoredDraft(prev.user.email);
            void clearChat(prev.workspace?.id);
            void clearAllPreviews();
          }
          return null;
        });
        fail("");
      } else {
        fail(errMsg(e));
        throw e;
      }
    }
  }, []);
  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh]);
  if (error)
    return (
      <main className="zero">
        <p role="alert">{error}</p>
        <button
          className="u-primary"
          onClick={() => void refresh().catch(() => {})}
        >
          Retry
        </button>
      </main>
    );
  if (state === undefined)
    return <main className="zero">Opening workspace…</main>;
  const change = (s: State | null) => {
    version.current++;
    setRole(s?.role, s?.workspace);
    set(s);
    if (
      !s ||
      (!assignmentRoute.test(location.hash.slice(1)) &&
        !approvalRoute.test(location.hash))
    )
      history.replaceState(null, "", location.pathname);
  };
  if (!state) return <Account onReady={change} />;
  const consent = location.hash.match(approvalRoute)?.[1];
  if (consent)
    return (
      <Suspense fallback={<main className="zero">Opening…</main>}>
        <AuthorizeEmbed id={consent} name={state.user.name} />
      </Suspense>
    );
  return (
    <Suspense fallback={<main className="zero">Opening workspace…</main>}>
      <Workspace key={state.workspace?.id} state={state} refresh={refresh} exit={() => change(null)} />
    </Suspense>
  );
}
const query = new URLSearchParams(location.search);
const referral = query.get("ref");
if (referral) {
  let counted = false;
  try {
    counted = sessionStorage.getItem("untl-ref-" + referral) === "1";
    sessionStorage.setItem("untl-ref-" + referral, "1");
  } catch {
    counted = false;
  }
  if (!counted) {
    void fetch("/api/referral/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: referral }),
      credentials: "same-origin",
    }).catch(() => {});
  }
  query.delete("ref");
  const rest = query.toString();
  history.replaceState(
    null,
    "",
    location.pathname + (rest ? "?" + rest : "") + location.hash,
  );
}
// GitHub sends the person back here after an install, with ?github=<result>.
const githubResult = query.get("github");
if (githubResult) {
  const words: Record<string, string> = {
    connected: "GitHub is connected. Your apps can now use it.",
    signin: "GitHub was installed. Sign in here, then open Connections and click Connect GitHub to finish.",
    expired: "That GitHub link expired. Open Connections and click Connect GitHub again.",
    forbidden: "Your GitHub account cannot see that install. Choose the account that installed the app.",
  };
  const note = document.createElement("div");
  note.className = "github-return" + (githubResult === "connected" ? " ok" : "");
  note.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = words[githubResult] || "GitHub did not finish connecting. Open Connections and click Connect GitHub again.";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Dismiss";
  close.addEventListener("click", () => note.remove());
  note.append(text, close);
  document.body.append(note);
  query.delete("github");
  const rest = query.toString();
  history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
}
const embedded = location.pathname.match(/^\/embed\/([a-f0-9]{64})$/)?.[1];
document.documentElement.dataset.mode =
  brandMode(pageBrand()) ??
  (embedded ? "light" : localStorage.getItem("untl-theme") || "light");
if (pageBrand()) document.documentElement.dataset.brand = "1";
const token = location.pathname.match(/^\/g\/([^/]+)\/?$/)?.[1];
const limited = location.pathname.match(/^\/l\/([a-f0-9]{64})\/?$/)?.[1];
const record = location.pathname.match(/^\/r\/([a-f0-9]{64})\/?$/)?.[1];
const ownRecord = location.pathname.match(/^\/record\/([a-f0-9]{64})\/?$/)?.[1];
const shared = location.pathname.match(/^\/a\/([a-f0-9]{64})\/?$/)?.[1];
const invite = location.pathname.match(/^\/invite\/([a-f0-9]{64})\/?$/)?.[1];
// The server marks the page when this host is an app's own subdomain.
const siteHost = !!document.querySelector('meta[name="untl-site"]');
trackTypedText();
window.addEventListener("vite:preloadError", (event) => {
  // Keep the open page; the boundary shows a quiet reload toast instead.
  event.preventDefault();
  recoverPreloadFailure();
});
trackPages();
createRoot(document.getElementById("root")!).render(
  <ScreenBoundary>
    <Suspense fallback={<main className="zero">Opening app…</main>}>
      {siteHost ? (
        <SitePage />
      ) : embedded ? (
        <EmbedGate id={embedded}>
          {(send) => (
            <CustomApp id={embedded} guest participant request={send} />
          )}
        </EmbedGate>
      ) : shared ? (
        <SharedEmbed id={shared}>
          <CustomApp guest id={shared} />
        </SharedEmbed>
      ) : limited ? (
        <LimitedView token={limited} />
      ) : ownRecord ? (
        <RecordOwn token={ownRecord} />
      ) : record ? (
        <RecordView token={record} />
      ) : invite ? (
        <InviteAccept token={invite} />
      ) : token ? (
        <GuestView token={token} />
      ) : (
        <Root />
      )}
    </Suspense>
  </ScreenBoundary>,
);
