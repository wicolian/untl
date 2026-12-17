import {
  StockSetup,
  StockReport,
  stockHtml,
  stockSpec,
  stockServer,
  stockRows,
  stockFields,
} from "./Stock";
import { ArchiveControls, period } from "./Retention";
import { siteOrigin } from "./CustomDomain";
import { LayoutBinder, ExportLayout } from "./LayoutTransfer";
import { portable } from "./ui/portable";
import Rehearsal, { type Candidate } from "./Rehearsal";
import { SheetDelivery } from "./SheetDelivery";
import "./sheets.css";
import {
  bindSpec,
  packSpec,
  parseSpec,
  reviewAction,
  unpackSpec,
} from "./ui/manifest";
import { hostOrigin, type EmbedRequest } from "./Embed";
import { plural } from "./plural";
import { clipUnits } from "./text";
import { autoFocus } from "./focus";
import { postBuild, type BuildStage } from "./build";
import {
  buildUsedNexus,
  decideCheck,
  fixedLine,
  pickBetter,
  type CheckFailure,
  type CheckResult,
} from "./appcheck";
import { VersionPanel } from "./Versions";
import CodeView from "./CodeView";
import { fileFromParts, parseAppFile, writeAppFile, type AppFile, type Assistant, type Embed } from "./appFile";
import {
  LaunchAssistantFields,
  LaunchSites,
  embedChoiceOf,
  embedOriginsOfDraft,
} from "./LaunchOptions";
import {
  claimStoredDraft,
  clearStoredDraft,
  MAX_VERSIONS,
  newVersionId,
  saveStoredDraft,
  type DraftVersion,
  type DraftReturn,
} from "./versions";
import {
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  ArrowRight,
  ArrowLeft,
  Braces,
  PackageCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Clipboard,
  CalendarCheck,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Languages,
  Layers3,
  ClipboardCheck,
  Timer,
  Vote,
  Mail,
  MessageSquareText,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Square,
  Workflow,
  X,
} from "lucide-react";
import { api, ApiError } from "./api";
import { receiptLine } from "./receipt";
import { NexusLimit, nexusLimit, withoutKeyStep } from "./NexusLimit";
import { AccessEditor, AccessManager, type AccessPlan } from "./Assignments";
import Frame from "./Frame";
import Scope from "./Scope";
import { preview, resultTables } from "./projection";
import Decision from "./Decision";
import { oversizedTables } from "./report";
import { ResultNote } from "./ResultNote";
import {
  plainFieldName,
  plainTableName,
  readableTables,
} from "./readable";
import RunAgainNote from "./RunAgainNote";
import { reusePlan, reuseSelection } from "./reuse";
import type {
  AppRun,
  AppSummaryNote,
  AppQuestionNote,
  WorkspaceData,
  Selection,
  ProviderConfig,
  Receipt,
  Sketch,
  Snapshot,
  SharedState,
  ActionResult,
} from "./v2types";
import campaign from "./skills/campaign.html?raw";
import lifecycle from "./skills/lifecycle.html?raw";
import { readyMade } from "./skills/readyMade";
import { aiApps } from "./skills/aiApps";
import { cleanSteps, extractSteps, outputLabel, type StepDef } from "./liveTypes";
import { AssistantLauncher, AssistantPanel } from "./Assistant";
import { useListen, VoiceMic } from "./Voice";
import { EmbedLinkSnippet } from "./EmbedLinkSnippet";
import {
  RecordsPanel,
  loadOwnerRecords,
  hasRecords,
  type OwnerRecordsData,
} from "./RecordsReport";
import { useResultDownload } from "./useResultDownload";
import cleanup from "./starters/cleanup.html?raw";
import cleanupServer from "./starters/cleanup-server.js?raw";
import booking from "./starters/booking.html?raw";
import bookingServer from "./starters/booking-server.js?raw";
import salesHTML from "./starters/product-preview.html?raw";
import salesServer from "./starters/product-preview-server.js?raw";
import "./studio.css";

const providers = {
  nexus: "Nexus Auto",
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  anthropic: "Anthropic",
  openai: "OpenAI",
  vercel: "Vercel AI Gateway",
  fireworks: "Fireworks",
} satisfies Record<ProviderConfig["provider"], string>;

const models = {
  openrouter: {
    example: "deepseek/deepseek-v4.1-flash",
    catalog: "https://openrouter.ai/models",
  },
  gemini: {
    example: "gemini-4-hydrogen",
    catalog: "https://ai.google.dev/gemini-api/docs/models",
  },
  anthropic: {
    example: "claude-sonnet-5-5",
    catalog: "https://platform.claude.com/docs/en/about-claude/models/overview",
  },
  openai: {
    example: "gpt-6.3-astra",
    catalog: "https://developers.openai.com/api/docs/models",
  },
  vercel: {
    example: "anthropic/claude-opus-5",
    catalog: "https://vercel.com/ai-gateway/models",
  },
  fireworks: {
    example: "accounts/fireworks/models/glm-5p3-flash",
    catalog: "https://fireworks.ai/models",
  },
};

function emptyProvider(enabled: boolean): ProviderConfig {
  return { provider: enabled ? "nexus" : "openrouter", model: "", key: "" };
}
const skills: {
  title: string;
  html: string;
  server?: string;
  detail: string;
  icon: typeof Mail;
}[] = [
  {
    title: "Seat booking",
    html: booking,
    server: bookingServer,
    detail: "Sessions with real seat limits",
    icon: CalendarCheck,
  },
  {
    title: "Review changes",
    detail: "Approve suggested data corrections",
    html: cleanup,
    server: cleanupServer,
    icon: Database,
  },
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
const MAX_SERVER = 32000;
// Server source is never run here. Check shape only; the host sandbox runs it.
export function checkServer(code: unknown): string {
  if (code === undefined || code === null) return "";
  if (typeof code !== "string") throw Error("Server action must be text.");
  const source = code.trim();
  if (!source) return "";
  if (new Blob([source]).size > MAX_SERVER)
    throw Error("Keep the server action under 32 KB.");
  if (!/\bfunction\s+handle\s*\(/.test(source))
    throw Error(
      "The server action must define function handle(input, state, data, links).",
    );
  return source;
}
const hasServer = (app: { server?: string }) => !!app.server?.trim();
const previewSteps = (app: { html?: string; steps?: StepDef[] }) =>
  app.steps?.length ? app.steps : extractSteps(app.html || "");
function skillFile(app: {
  title: string;
  html: string;
  server?: string;
  steps?: StepDef[];
  aiLimit?: number;
}) {
  return {
    format: "untl/skill-v1",
    title: app.title,
    html: app.html,
    ...(hasServer(app) ? { server: app.server } : {}),
    ...(app.steps?.length ? { steps: app.steps } : {}),
    ...(app.aiLimit ? { aiLimit: app.aiLimit } : {}),
  };
}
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
  busy,
  title,
  close,
  children,
}: {
  busy?: boolean;
  title: string;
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
    d.showModal();
    return () => {
      try {
        d.close();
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
              ".studio-draft .studio-title, .studio-head .u-primary, .studio-head .u-icon, main button",
            ),
          ).find((el) => el.getClientRects().length > 0);
          fallback?.focus();
        }
      }, 0);
    };
  }, []);
  return (
    <dialog
      className="u-dialog studio-modal"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <button
        type="button"
        aria-label="Close"
        disabled={busy}
        className="u-icon u-close"
        onClick={close}
      >
        <X size={18} />
      </button>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
function BuildProgress({
  label,
  provider,
  step,
  startedAt,
  now,
  cancel,
}: {
  label: string;
  provider: string;
  step: BuildStage;
  startedAt: number;
  now: number;
  cancel: () => void;
}) {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    autoFocus(box.current, box.current);
  }, []);
  const stage =
    step === "sending"
      ? "Sending your request"
      : step === "waiting"
        ? `Waiting for ${provider}`
        : "Checking the result";
  return (
    <div className="studio-progress" ref={box} tabIndex={-1}>
      <RefreshCw size={15} className="spin" aria-hidden="true" />
      <span className="studio-progress-text">
        <strong>{label}</strong>
        <span>
          <span aria-live="polite">{stage}</span>
          {" · "}
          <span aria-hidden="true">{seconds} s</span>
        </span>
      </span>
      <button type="button" className="studio-tool" onClick={cancel}>
        Cancel
      </button>
    </div>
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
  const [config, update] = useState(() =>
    current.provider === "nexus" && !enabled ? emptyProvider(false) : current,
  );
  const details = config.provider === "nexus" ? null : models[config.provider];
  const name = providers[config.provider];
  const model = config.model.trim();
  const key = config.key.trim();
  const modelError =
    model && !/^[a-zA-Z0-9_./:-]+$/.test(model)
      ? "Copy the exact model ID without spaces."
      : model && config.provider === "vercel" && !model.includes("/")
        ? "Include the provider name before the slash."
        : "";
  const keyError =
    key && !/^[!-~]+$/.test(key)
      ? "Paste just the key, without spaces or an authorization prefix."
      : "";
  const ready = details
    ? !!(key && model && !keyError && !modelError)
    : enabled;

  return (
    <form
      className="provider-config"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) apply({ provider: config.provider, model, key });
      }}
    >
      <p>
        Choose a model to build and edit apps. Reusing a skill costs no model
        tokens.
      </p>
      <label>
        Provider
        <select
          value={config.provider}
          onChange={(event) => {
            const provider = event.target.value as ProviderConfig["provider"];
            update({ provider, model: "", key: "" });
          }}
        >
          {Object.entries(providers).map(([id, label]) =>
            id === "nexus" && !enabled ? null : (
              <option key={id} value={id}>
                {label}
              </option>
            ),
          )}
        </select>
      </label>
      {details ? (
        <div key={config.provider}>
          <div className="provider-field">
            <div className="provider-caption">
              <label htmlFor="untl-provider-model">Model ID</label>
              <a
                className="u-link"
                href={details.catalog}
                target="_blank"
                rel="noopener noreferrer"
              >
                Browse models <ExternalLink size={13} />
              </a>
            </div>
            <input
              id="untl-provider-model"
              required
              maxLength={140}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={config.model}
              placeholder={details.example}
              aria-invalid={!!modelError}
              aria-describedby={modelError ? "provider-model-error" : undefined}
              onChange={(e) => update({ ...config, model: e.target.value })}
            />
            {modelError && (
              <p role="alert" id="provider-model-error">
                {modelError}
              </p>
            )}
          </div>
          <label>
            API key
            <input
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={1024}
              value={config.key}
              onChange={(e) => update({ ...config, key: e.target.value })}
              required
              aria-invalid={!!keyError}
              aria-describedby={
                keyError ? "provider-key-error" : "provider-privacy"
              }
              placeholder={"Your " + name + " API key"}
            />
          </label>
          {keyError && (
            <p role="alert" id="provider-key-error">
              {keyError}
            </p>
          )}
          <p id="provider-privacy">
            Untl keeps one key in this tab until you refresh or sign out. When
            you generate, revise or repair, Untl’s server forwards your key to{" "}
            {name}. Provider charges may apply.
          </p>
        </div>
      ) : (
        <p>
          Generation uses the host’s Fireworks account and its usage allowance.
        </p>
      )}
      <div className="u-row">
        {current.key && (
          <button
            type="button"
            className="u-link"
            onClick={() => apply(emptyProvider(enabled))}
          >
            Forget key
          </button>
        )}
        <button className="u-primary" disabled={!ready}>
          Use {name}
        </button>
      </div>
    </form>
  );
}
function SaveSkill({
  app,
  refresh,
}: {
  app: {
    title: string;
    html: string;
    server?: string;
    steps?: StepDef[];
    aiLimit?: number;
  };
  refresh?: () => Promise<void>;
}) {
  const [sharing, share] = useState(false);
  const transfer = useMemo(() => {
    try {
      const spec = unpackSpec(app.html);
      return spec && reviewAction(spec) === (app.server ?? "").trim()
        ? portable(spec)
        : null;
    } catch {
      return null;
    }
  }, [app.html, app.server]);
  const [last, remember] = useState("");
  const [saving, mark] = useState(false),
    [error, fail] = useState("");
  const fingerprint =
    app.title + "\u0000" + app.html + "\u0000" + (app.server ?? "");
  const saved = last === fingerprint;
  async function save() {
    mark(true);
    fail("");
    try {
      await api("/api/skills", {
        title: app.title,
        html: app.html,
        ...(hasServer(app) ? { server: app.server } : {}),
        ...(app.steps?.length ? { steps: app.steps } : {}),
        ...(app.aiLimit ? { aiLimit: app.aiLimit } : {}),
      });
      remember(fingerprint);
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
      {transfer && (
        <>
          <button
            className="studio-tool"
            onClick={() => share(true)}
            title="Share without data or code"
          >
            <Layers3 />
            Share template
          </button>
          {sharing && (
            <Modal title="Share template" close={() => share(false)}>
              <ExportLayout
                layout={transfer}
                onCancel={() => share(false)}
                onDownload={() => {
                  download("untl-layout", transfer);
                  share(false);
                }}
              />
            </Modal>
          )}
        </>
      )}
      <button
        className="studio-tool"
        title="Download skill JSON"
        aria-label="Download skill JSON"
        onClick={() => download("untl-skill", skillFile(app))}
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
  draftReturn: { current?: DraftReturn };
  restoreStored: boolean;
  refresh: () => Promise<void>;
  context: WorkspaceData;
  config: ProviderConfig;
  configure: () => void;
  initialPrompt: string;
  connect: (text: string) => void;
  legacy: () => void;
  fresh?: boolean;
  applyConfig: (c: ProviderConfig) => void;
  seed?: string;
  sales?: boolean;
  followUp?: boolean;
  reuse?: AppRun;
  again?: AppRun;
  launch: (app: AppRun) => void;
  owner?: string;
};
const starterPrompts: {
  label: string;
  detail: string;
  prompt: string;
  icon: typeof Timer;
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
const translateLanguages = ["Tamil", "Hindi", "Spanish", "French"];
type AutoCheck =
  | { phase: "idle" }
  | {
      phase: "checking";
      token: string;
      versionId: string;
      first: Sketch;
      firstVersionId: string;
      seq: number;
      viaNexus: boolean;
    }
  | {
      phase: "fixing";
      token: string;
      versionId: string;
      first: Sketch;
      firstVersionId: string;
      failure: CheckFailure;
      seq: number;
      controller: AbortController;
      viaNexus: boolean;
      repairReceipt?: Receipt;
      repairMs: number;
    }
  | { phase: "failed"; versionId: string; failure: CheckFailure; seq: number };
type FixNote = {
  versionId: string;
  failure: CheckFailure;
  first: Sketch;
  fixReceipt?: Receipt;
  fixMs: number;
  viaNexus: boolean;
};
export function Studio({
  draftReturn,
  restoreStored,
  refresh,
  context,
  config,
  configure,
  initialPrompt,
  connect,
  legacy,
  fresh,
  applyConfig,
  seed,
  sales,
  followUp,
  reuse,
  again,
  launch,
  owner,
}: Props) {
  const reusedDraft: Sketch | null =
    (reuse ?? again)
      ? {
          title: (reuse ?? again)!.title,
          html: (reuse ?? again)!.html,
          server: (reuse ?? again)!.server ?? "",
          model: reuse ? "Saved skill" : "Reused app",
          tokens: 0,
          ...((reuse ?? again)!.steps?.length
            ? {
                steps: (reuse ?? again)!.steps,
                ...((reuse ?? again)!.aiLimit
                  ? { aiLimit: (reuse ?? again)!.aiLimit }
                  : {}),
              }
            : {}),
          ...((reuse ?? again)!.assistant
            ? { assistant: (reuse ?? again)!.assistant }
            : {}),
          ...((reuse ?? again)!.embed
            ? { embed: (reuse ?? again)!.embed }
            : {}),
        }
      : null;
  const [prompt, write] = useState(initialPrompt),
    [revision, edit] = useState("");
  const [draft, update] = useState<Sketch | null>(() => reusedDraft);
  const [draftVersions, setDraftVersions] = useState<DraftVersion[]>(() =>
    reusedDraft
      ? [
          {
            id: newVersionId(),
            sketch: reusedDraft,
            label: "Reused app",
            at: Date.now(),
          },
        ]
      : [],
  );
  const [viewing, setViewing] = useState<number | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const projectRef = useRef<string | null>(null);
  const lastProjectFile = useRef<string>("");
  const saveTimer = useRef<number | undefined>(undefined);
  const pendingSave = useRef<{
    file: string;
    message: string;
    author: "You" | "Nexus";
  } | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const ownerKey = owner || "local";
  // The fields on screen win. The launch panel can pass an explicit assistant
  // (null turns it off) and allowed sites; otherwise the draft's file is used.
  const draftFileOf = (
    s: Sketch,
    aiLimit = s.aiLimit,
    choices?: { assistant?: Assistant | null; embed?: Embed | null },
  ) => {
    let file: AppFile | null = null;
    try {
      if (s.file) file = parseAppFile(s.file);
    } catch {
      // A file that cannot be read adds nothing.
    }
    const rawAssistant =
      choices && Object.hasOwn(choices, "assistant")
        ? choices.assistant
        : ((s.assistant as Assistant | undefined) ?? file?.assistant);
    const assistant: Assistant | null = rawAssistant
      ? {
          name: rawAssistant.name,
          instruction: rawAssistant.instruction ?? "",
          ...(rawAssistant.suggestions?.length
            ? { suggestions: rawAssistant.suggestions }
            : {}),
          actions: rawAssistant.actions === true,
        }
      : null;
    const embed =
      choices && Object.hasOwn(choices, "embed")
        ? choices.embed
        : (s.embed ?? file?.embed);
    return fileFromParts({
      title: s.title.trim() || "Untitled app",
      html: s.html,
      server: s.server,
      steps: s.steps,
      aiLimit: aiLimit ?? file?.aiLimit,
      theme: file?.theme,
      assistant,
      embed,
    });
  };
  const saveProjectFile = async (
    file: string,
    message: string,
    author: "You" | "Nexus",
  ) => {
    try {
      let id = projectRef.current;
      if (id) {
        try {
          await api("/api/projects/" + id + "/versions", {
            file,
            message: message || "Draft saved",
            author,
          });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          id = null;
        }
      }
      if (!id) {
        const created = await api<{ project: { id: string } }>("/api/projects", {
          file,
          message: message || "Generated",
          author,
        });
        id = created.project.id;
        projectRef.current = id;
        setProjectId(id);
      }
      lastProjectFile.current = file;
    } catch {
      // The draft stays in this browser if the project save fails.
    }
  };
  const startPendingSave = () => {
    if (saving.current || !pendingSave.current) return;
    const job = pendingSave.current;
    pendingSave.current = null;
    saving.current = saveProjectFile(job.file, job.message, job.author).finally(
      () => {
        saving.current = null;
        if (pendingSave.current) startPendingSave();
      },
    );
  };
  const recordVersion = (
    file: string,
    message: string,
    author: "You" | "Nexus" = "You",
  ) => {
    if (file === lastProjectFile.current) return;
    pendingSave.current = { file, message, author };
    startPendingSave();
  };
  const flushSaves = async () => {
    if (saveTimer.current !== undefined) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
    }
    if (pendingSave.current && !saving.current) startPendingSave();
    if (saving.current) {
      await Promise.race([
        saving.current,
        new Promise<void>((resolve) => window.setTimeout(resolve, 5000)),
      ]);
    }
  };
  const ensureProject = async (file: string): Promise<string | null> => {
    if (projectRef.current) return projectRef.current;
    try {
      const created = await api<{ project: { id: string } }>("/api/projects", {
        file,
        message: "Created",
        author: "You",
      });
      projectRef.current = created.project.id;
      setProjectId(created.project.id);
      lastProjectFile.current = file;
      return created.project.id;
    } catch {
      return null;
    }
  };
  const reuseUntouched = useRef(!!reusedDraft);
  const [components, compose] = useState(false);
  const [snapshot, mount] = useState<Snapshot>(empty);
  const [advice, advise] = useState<{
    brief: string;
    advisors: { claude: boolean; openai: boolean };
    model: string;
    receipt?: Receipt;
  } | null>(null);
  const [guideLimit, setGuideLimit] = useState("");
  async function getAdvice() {
    setCancelled("");
    setGuideLimit("");
    work("Reviewing your request…");
    fail("");
    advise(null);
    try {
      advise(await api("/api/guide", { question: prompt, selection }));
    } catch (e) {
      const blocked = nexusLimit(e);
      if (blocked)
        setGuideLimit(
          `${withoutKeyStep(blocked.message)} Your request is still here.`,
        );
      else fail((e as Error).message);
    } finally {
      work("");
    }
  }
  const [versions, setVersions] = useState<Record<string, number>>({});
  function acceptSnapshot(snap: Snapshot, approved: Selection[]) {
    mount(snap);
    advise(null);
    setVersions(
      Object.fromEntries(
        (context.products ?? [])
          .filter((p) => approved.some((s) => s.id === p.datasetId))
          .map((p) => [p.id, p.version]),
      ),
    );
  }
  const [selection, select] = useState<Selection[]>(() => {
    if (seed) return [{ id: seed, fields: [] }];
    if (again) return reuseSelection(again, context.datasets);
    return [];
  });
  const [pending, pick] = useState(selection);
  const [modal, open] = useState<
    "scope" | "publish" | "source" | "layout" | "stock" | null
  >(followUp ? "stock" : seed ? "scope" : null);
  const [error, fail] = useState(""),
    [limit, setLimit] = useState(""),
    [busy, work] = useState("");
  const [aiLimit, setAiLimit] = useState<number | null>(null);
  const chosenAiLimit = aiLimit ?? draft?.aiLimit ?? 200;
  const [deadline, until] = useState(() =>
    local(
      Date.now() +
        (again
          ? Math.min(
              365 * 86400000,
              Math.max(3600000, again.deadline - again.createdAt),
            )
          : 86400000),
    ),
  );
  const [frame, reset] = useState(0);
  useEffect(() => {
    if (!again) return;
    try {
      acceptSnapshot(preview(context, selection), selection);
    } catch {
      /* keep the preview empty when the saved data cannot be matched */
    }
    reset((x) => x + 1);
    // Only the first open of a reused app fills the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [code, setCode] = useState("");
  const [serverCode, setServerCode] = useState("");
  const [removing, remove] = useState("");
  const [removingDraft, setRemovingDraft] = useState("");
  const [removingBusy, setRemovingBusy] = useState(false);
  const removingLock = useRef(false);
  const [outdated, setOutdated] = useState(false);
  const [translating, translateMenu] = useState(false);
  const translateRef = useRef<HTMLDivElement>(null);
  const translateBtn = useRef<HTMLButtonElement>(null);
  const translateReturn = useRef(false);
  const moveTranslate = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!translating) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    );
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : e.key === "ArrowDown"
            ? at < 0
              ? 0
              : (at + 1) % items.length
            : at <= 0
              ? items.length - 1
              : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  useEffect(() => {
    if (busy || !translateReturn.current) return;
    translateReturn.current = false;
    translateBtn.current?.focus();
  }, [busy]);
  useEffect(() => {
    if (!translating) return;
    const away = (e: PointerEvent) => {
      if (!translateRef.current?.contains(e.target as Node))
        translateMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        translateMenu(false);
        translateBtn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [translating]);
  const [fault, markFault] = useState("");
  const [appError, markAppError] = useState("");
  const clearFault = () => {
    markFault("");
    markAppError("");
  };
  const [auto, setAuto] = useState<AutoCheck>({ phase: "idle" });
  const autoRef = useRef<AutoCheck>({ phase: "idle" });
  autoRef.current = auto;
  const autoSeq = useRef(0);
  const [fixNote, setFixNote] = useState<FixNote | null>(null);
  const applyAuto = (next: AutoCheck) => {
    autoRef.current = next;
    setAuto(next);
  };
  function stopAuto() {
    autoSeq.current += 1;
    const current = autoRef.current;
    if (current.phase === "fixing") current.controller.abort();
    applyAuto({ phase: "idle" });
    setFixNote(null);
  }
  const latestId = draftVersions[draftVersions.length - 1]?.id ?? "";
  const latestIdRef = useRef(latestId);
  latestIdRef.current = latestId;
  const [before, remember] = useState<Sketch | null>(null);
  const [buildRun, setBuildRun] = useState<{
    label: string;
    provider: string;
    step: BuildStage;
    startedAt: number;
    controller: AbortController;
  } | null>(null);
  const [done, setDone] = useState<{ label: string; ms: number } | null>(null);
  const [cancelled, setCancelled] = useState("");
  const [clock, setClock] = useState(() => Date.now());
  const buildController = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!buildRun) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [buildRun]);
  useEffect(
    () => () => {
      buildController.current?.abort();
      const current = autoRef.current;
      if (current.phase === "fixing") current.controller.abort();
    },
    [],
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const revisionRef = useRef<HTMLInputElement>(null);
  const draftBoxRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const returning = draftReturn.current;
    if (reuse || seed || followUp || again) return;
    const saved = returning
      ? returning.saved
      : restoreStored ? claimStoredDraft(ownerKey) : null;
    if (returning) {
      compose(returning.components);
      write(returning.prompt);
      edit(returning.revision);
      markFault(returning.fault);
      markAppError(returning.appError);
    }
    if (!saved) return;
    const draft = saved.draft;
    if (draft) {
      const list = saved.versions.slice(-MAX_VERSIONS);
      setDraftVersions(
        list.map((version, index) =>
          index === list.length - 1 ? { ...version, sketch: draft } : version,
        ),
      );
      update(draft);
    }
    if (saved.selection.length) {
      select(saved.selection);
      pick(saved.selection);
      try {
        mount(preview(context, saved.selection));
      } catch {
        // The dataset may have changed since the draft was saved.
      }
    }
    if (Object.keys(saved.productVersions).length)
      setVersions(saved.productVersions);
    if (saved.project) {
      projectRef.current = saved.project;
      setProjectId(saved.project);
    }
    reset((x) => x + 1);
    // Restore once on entry. Subsequent context refreshes must not reset edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!draft || !draftVersions.length) return;
    setDraftVersions((prev) => {
      const last = prev[prev.length - 1];
      if (!last) return prev;
      const sketch = last.sketch;
      if (
        sketch.title === draft.title &&
        sketch.html === draft.html &&
        (sketch.server ?? "") === (draft.server ?? "")
      )
        return prev;
      return [...prev.slice(0, -1), { ...last, sketch: draft }];
    });
  }, [draft, draftVersions.length]);
  useEffect(() => {
    if (reuseUntouched.current) return;
    if (!draftVersions.length || !draft) return;
    const list = draftVersions.map((version, index) =>
      index === draftVersions.length - 1
        ? { ...version, sketch: draft }
        : version,
    );
    saveStoredDraft(ownerKey, list, draft, selection, versions, projectId);
  }, [draftVersions, draft, ownerKey, selection, versions, projectId]);
  useEffect(() => {
    if (reuseUntouched.current || !draft) return;
    const file = draftFileOf(draft);
    if (file === lastProjectFile.current) return;
    if (saveTimer.current !== undefined)
      window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      if (file === lastProjectFile.current) return;
      pendingSave.current = { file, message: "Draft saved", author: "You" };
      startPendingSave();
    }, 1500);
    return () => {
      if (saveTimer.current !== undefined) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  useEffect(() => {
    if (reuse || seed || followUp || again) return;
    draftReturn.current = {
      components,
      prompt,
      revision,
      fault: auto.phase === "fixing" ? auto.failure.info : fault,
      appError: auto.phase === "fixing" ? auto.failure.message : appError,
      saved: {
        draft,
        versions: draftVersions,
        selection,
        productVersions: versions,
        project: projectId,
      },
    };
  }, [
    draftReturn, reuse, seed, followUp, again, prompt, revision, fault, appError,
    draft, draftVersions, selection, versions, projectId, auto, components,
  ]);
  const active = providers[config.provider];
  const fieldCount = selection.reduce((acc, s) => acc + s.fields.length, 0);
  const needsKey =
    config.provider === "nexus"
      ? !context.enabled
      : !config.key || !config.model;
  const providerLabel = needsKey ? "Add API key" : active;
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
        ? plural(selection.length, "source") +
          " · " +
          plural(fieldCount, "field")
        : "Attach data"}
      <ChevronDown size={13} />
    </button>
  );
  const providerBtn = (
    <button
      type="button"
      className="studio-provider"
      title={needsKey ? "Choose a provider and model" : config.model || active}
      disabled={!!busy}
      onClick={configure}
    >
      <Sparkles size={15} />
      {providerLabel}
      <ChevronDown size={13} />
    </button>
  );
  function changeSelection() {
    stopAuto();
    const valid = pending.filter((s) => s.fields.length);
    try {
      const snap = preview(context, valid);
      if (sales && !draft) {
        if (valid.length !== 1 || valid[0].id !== seed)
          throw Error("Choose at least one field from this product view.");
        const name = Object.keys(snap.data)[0];
        if (!snap.data[name]?.length)
          throw Error("Sync some records before building a preview.");
        start(
          {
            title: clipUnits(name + " preview", 100),
            html: salesHTML,
            server: salesServer,
            model: "Sales preview",
            tokens: 0,
          },
          "Sales preview",
        );
      }
      setOutdated(false);
      acceptSnapshot(snap, valid);
      select(valid);
      clearFault();
      reset((x) => x + 1);
      open(null);
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }
  function start(s: Sketch, label = "Draft", keepPrevious = true) {
    stopAuto();
    setAiLimit(null);
    const id = newVersionId();
    remember(keepPrevious ? draft : null);
    reuseUntouched.current = false;
    clearFault();
    update(s);
    setDraftVersions((prev) =>
      [...prev, { id, sketch: s, label, at: Date.now() }].slice(
        -MAX_VERSIONS,
      ),
    );
    setViewing(null);
    reset((x) => x + 1);
    fail("");
    setLimit("");
    setDone(null);
    setCancelled("");
    open(null);
    return id;
  }
  async function openAgentDraft(d: { id: string }) {
    work("Opening draft…");
    fail("");
    setLimit("");
    try {
      const saved = await api<{
        id: string;
        title: string;
        html: string;
        server?: string;
        selection?: Selection[];
        receipt?: Receipt;
      }>("/api/agent-drafts/" + d.id);
      const wanted = (saved.selection ?? []).filter((s) => {
        const source = context.datasets.find((x) => x.id === s.id);
        return (
          source &&
          s.fields.length > 0 &&
          s.fields.every((f) => source.fields.includes(f))
        );
      });
      const snap = preview(context, wanted);
      const server = checkServer(saved.server);
      acceptSnapshot(snap, wanted);
      select(wanted);
      start(
        {
          title: saved.title,
          html: saved.html,
          server,
          model: "Drafted by an agent",
          tokens: 0,
          receipt: saved.receipt,
          agentDraftId: saved.id,
        },
        "Drafted by an agent",
        false,
      );
      edit("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  async function build(
    repair = false,
    request?: { text: string; nexus?: boolean; label?: string },
  ) {
    const viaNexus =
      (repair && context.enabled) || (!!request?.nexus && context.enabled);
    const text = (
      request?.text ?? (repair ? fault : draft ? revision : prompt)
    ).trim();
    if (!text || busy) return;
    if (!viaNexus && needsKey) {
      configure();
      return;
    }
    const label =
      request?.label ??
      (repair
        ? "Fixing the error"
        : draft
          ? "Revising your app"
          : "Building your app");
    const providerName = viaNexus ? "Nexus Auto" : active;
    if (!draft) {
      if (saveTimer.current !== undefined) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
      }
      pendingSave.current = null;
      projectRef.current = null;
      lastProjectFile.current = "";
      setProjectId(null);
    }
    stopAuto();
    const controller = new AbortController();
    const submittedRevision = !request && !repair ? revision : null;
    buildController.current = controller;
    setDone(null);
    setCancelled("");
    setBuildRun({
      label,
      provider: providerName,
      step: "sending",
      startedAt: Date.now(),
      controller,
    });
    work(label + "…");
    fail("");
    setLimit("");
    try {
      await flushSaves();
      const snap = preview(context, selection);
      const prior = draft ? unpackSpec(draft.html) : null;
      const structured = draft ? !!prior : components && selection.length > 0;
      const response = await postBuild<
        Sketch & { manifest?: unknown; autoFix?: string }
      >(
        "/api/generate",
        {
          prompt: text,
          components: structured,
          previous: prior ? JSON.stringify(prior) : draft?.html || "",
          previousServer: structured ? "" : draft?.server || "",
          ...(!structured && draft?.steps?.length ? { previousSteps: draft.steps } : {}),
          selection,
          repair,
          ...(viaNexus ? { provider: "nexus", model: "", key: "" } : config),
        },
        controller,
        (step) =>
          setBuildRun((run) =>
            run && run.controller === controller ? { ...run, step } : run,
          ),
      );
      if (structured) {
        const spec = parseSpec(response.manifest);
        bindSpec(spec, snap);
        response.title = spec.title;
        response.html = packSpec(spec);
        response.server = reviewAction(spec);
      }
      acceptSnapshot(snap, selection);
      const ms = response.receipt?.ms;
      const versionLabel = repair
        ? "Fixed"
        : request?.label
          ? request.label.replace(/^Translating/, "Translated")
          : draft
            ? "Revised"
            : "Built";
      const { autoFix, ...generated } = response;
      const sketch: Sketch = {
        ...generated,
        ...(draft?.agentDraftId ? { agentDraftId: draft.agentDraftId } : {}),
        server: checkServer(response.server ?? draft?.server ?? ""),
        ...(response.steps?.length
          ? { steps: response.steps }
          : draft?.steps?.length
            ? { steps: draft.steps }
            : {}),
      };
      const versionId = start(sketch, versionLabel);
      if (!structured && !repair) {
        const message = (
          submittedRevision ??
          (draft ? revision : prompt) ??
          ""
        ).trim();
        const file =
          typeof response.file === "string" && response.file
            ? response.file
            : draftFileOf(sketch);
        void recordVersion(file, message || "Generated", "Nexus");
      }
      if (!repair && !structured && typeof autoFix === "string" && autoFix) {
        applyAuto({
          phase: "checking",
          token: autoFix,
          versionId,
          first: sketch,
          firstVersionId: versionId,
          seq: autoSeq.current,
          viaNexus: buildUsedNexus({
            receiptSource: response.receipt?.source,
            enabled: context.enabled,
            provider: config.provider,
            nexusRequest: !!request?.nexus,
          }),
        });
      }
      if (
        !translateReturn.current &&
        (document.activeElement === document.body ||
          (document.activeElement as HTMLElement | null)?.classList.contains(
            "studio-progress",
          ))
      )
        window.setTimeout(
          () => autoFocus(titleRef.current, draftBoxRef.current),
          0,
        );
      edit((current) =>
        submittedRevision !== null && current === submittedRevision
          ? ""
          : current,
      );
      if (typeof ms === "number") {
        const verb = repair
          ? "Fixed"
          : request?.label
            ? "Translated"
            : draft
              ? "Revised"
              : "Built";
        setDone({ label: verb, ms });
      }
    } catch (e) {
      const aborted =
        e instanceof DOMException
          ? e.name === "AbortError"
          : (e as Error)?.name === "AbortError";
      if (aborted) {
        setCancelled(
          draft || repair
            ? "Cancelled. Your draft and request are still here."
            : "Cancelled. Your prompt is still here.",
        );
      } else {
        const blocked = nexusLimit(e);
        if (blocked) setLimit(blocked.message);
        else fail((e as Error).message);
      }
      window.setTimeout(() => {
        if (translateReturn.current) return;
        const field = draft
          ? (revisionRef.current ?? titleRef.current)
          : input.current;
        autoFocus(field, draftBoxRef.current);
      }, 0);
    } finally {
      if (buildController.current === controller)
        buildController.current = null;
      setBuildRun((run) => (run?.controller === controller ? null : run));
      work("");
    }
  }
  function finalFailure(
    versionId: string,
    failure: CheckFailure,
    seq: number,
  ) {
    applyAuto({ phase: "failed", versionId, failure, seq });
    markFault(failure.info);
    markAppError(failure.message);
  }
  async function repairAuto(
    a: Extract<AutoCheck, { phase: "checking" }>,
    failure: CheckFailure,
  ) {
    // Only a build that used Nexus Auto gets an automatic Nexus repair. A
    // build made with the person's own key shows the existing Fix choice.
    if (!a.viaNexus) {
      finalFailure(a.versionId, failure, a.seq);
      return;
    }
    const viaNexus = true;
    const controller = new AbortController();
    const startedAt = Date.now();
    applyAuto({
      phase: "fixing",
      token: a.token,
      versionId: a.versionId,
      first: a.first,
      firstVersionId: a.firstVersionId,
      failure,
      seq: a.seq,
      controller,
      viaNexus,
      repairMs: 0,
    });
    try {
      const response = await postBuild<Sketch & { manifest?: unknown }>(
        "/api/generate",
        {
          prompt: failure.info,
          components: false,
          previous: a.first.html,
          previousServer: a.first.server || "",
          selection,
          repair: true,
          autoFix: a.token,
          provider: "nexus",
          model: "",
          key: "",
        },
        controller,
        () => {},
      );
      if (autoSeq.current !== a.seq) return;
      const sketch: Sketch = {
        ...response,
        ...(a.first.agentDraftId
          ? { agentDraftId: a.first.agentDraftId }
          : {}),
        server: checkServer(response.server ?? a.first.server ?? ""),
        ...(response.steps?.length
          ? { steps: response.steps }
          : a.first.steps?.length
            ? { steps: a.first.steps }
            : {}),
      };
      const repairedId = start(sketch, "Fixed");
      applyAuto({
        phase: "fixing",
        token: a.token,
        versionId: repairedId,
        first: a.first,
        firstVersionId: a.firstVersionId,
        failure,
        seq: autoSeq.current,
        controller,
        viaNexus,
        repairReceipt: response.receipt,
        repairMs: response.receipt?.ms ?? Date.now() - startedAt,
      });
    } catch (e) {
      if (autoSeq.current !== a.seq) return;
      const aborted =
        e instanceof DOMException
          ? e.name === "AbortError"
          : (e as Error)?.name === "AbortError";
      if (!aborted) {
        const blocked = nexusLimit(e);
        if (blocked) setLimit(blocked.message);
      }
      finalFailure(a.versionId, failure, a.seq);
    }
  }
  function handleChecked(result: CheckResult) {
    const a = autoRef.current;
    if (a.phase === "idle" || a.phase === "failed") return;
    const decision = decideCheck(
      a.phase === "checking"
        ? {
            phase: "checking",
            token: a.token,
            versionId: a.versionId,
            viaNexus: a.viaNexus,
          }
        : { phase: "fixing", versionId: a.versionId },
      latestIdRef.current,
      result,
    );
    if (decision === "ignore") return;
    if (decision === "pass") {
      if (a.phase === "checking") {
        applyAuto({ phase: "idle" });
        return;
      }
      applyAuto({ phase: "idle" });
      setFixNote({
        versionId: a.versionId,
        failure: a.failure,
        first: a.first,
        fixReceipt: a.repairReceipt,
        fixMs: a.repairMs,
        viaNexus: a.viaNexus,
      });
      clearFault();
      return;
    }
    if (result.ok) return;
    if (decision === "repair" && a.phase === "checking") {
      void repairAuto(a, result.failure);
      return;
    }
    if (a.phase === "checking") {
      finalFailure(a.versionId, result.failure, a.seq);
      return;
    }
    // The repair ran once and still failed. Keep the better version.
    if (pickBetter(a.failure, result.failure) === "second") {
      finalFailure(a.versionId, result.failure, a.seq);
      return;
    }
    applyAuto({
      phase: "failed",
      versionId: a.firstVersionId,
      failure: a.failure,
      seq: a.seq,
    });
    update(a.first);
    setDraftVersions((list) => {
      const at = list.findIndex((v) => v.id === a.firstVersionId);
      return at >= 0 ? list.slice(0, at + 1) : list;
    });
    setViewing(null);
    remember(null);
    markFault(a.failure.info);
    markAppError(a.failure.message);
    reset((x) => x + 1);
  }
  const againPlan = useMemo(() => (again ? reusePlan(again) : null), [again]);
  const noAccessLeft = !!againPlan && againPlan.assignments.length === 0;
  const [access, setAccess] = useState<{
    plan: AccessPlan | null;
    valid: boolean;
  }>(() => ({ plan: againPlan, valid: true }));
  const [embedHost, setEmbedHost] = useState(() => again?.embedOrigin ?? "");
  const [site, setSite] = useState(
    () => !!againPlan && again?.customDomain === true,
  );
  const [askOn, setAskOn] = useState(false);
  const [askName, setAskName] = useState("");
  const [askInstruction, setAskInstruction] = useState("");
  const [sites, setSites] = useState<string[]>([""]);
  useEffect(() => {
    if (modal !== "publish" || !draft) return;
    setAskOn(!!(draft.assistant || draft.steps?.length));
    setAskName(
      draft.assistant?.name ||
        ("Ask " + (draft.title.trim() || "this app")).slice(0, 60),
    );
    setAskInstruction(draft.assistant?.instruction || "");
    const origins = embedOriginsOfDraft(draft);
    setSites(origins.length ? origins : [""]);
    // Fill the panel from the draft each time it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal]);
  const [allowPublic, confirmPublic] = useState(false);
  const editAccess = useCallback((plan: AccessPlan | null, valid: boolean) => {
    setAccess({ plan, valid });
    if (plan) confirmPublic(false);
    else {
      setEmbedHost("");
      setSite(false);
    }
  }, []);
  const layout = useMemo(() => {
    try {
      return draft && unpackSpec(draft.html);
    } catch {
      return null;
    }
  }, [draft]);
  // Only the data required by this version travels to the hosted app.
  const stock = useMemo(() => {
    try {
      return draft && stockSpec(draft.html);
    } catch {
      return null;
    }
  }, [draft]);
  const launchSelection = useMemo(() => {
    if (stock)
      return selection
        .filter((s) =>
          context.datasets.some(
            (d) => d.id === s.id && d.name === stock.source,
          ),
        )
        .map((s) => ({
          id: s.id,
          fields: s.fields.filter((f) => stockFields(stock).includes(f)),
        }));
    if (!layout) return selection;
    const source = context.datasets.find((d) => d.name === layout.source);
    return selection
      .filter((s) => s.id === source?.id)
      .map((s) => ({
        id: s.id,
        fields: s.fields.filter((f) => layout.fields.includes(f)),
      }));
  }, [selection, layout, stock, context.datasets]);
  const hasData = context.runtime === "aws" && launchSelection.length > 0;
  const customDomain = hasData && !!access.plan && site;
  const address = site ? siteOrigin(embedHost) : hostOrigin(embedHost);
  const extrasShown = !stock && !(hasData && access.plan) && !site;
  const launchSites = embedChoiceOf(sites, context.runtime === "aws");
  const askChoice: Assistant | null = askOn
    ? {
        name: (
          askName.trim() || "Ask " + (draft?.title.trim() || "this app")
        ).slice(0, 60),
        instruction: askInstruction.trim(),
        ...(draft?.assistant?.suggestions?.length
          ? { suggestions: draft.assistant.suggestions }
          : {}),
        actions: draft?.assistant?.actions === true,
      }
    : null;
  const canLaunch =
    (!hasData ||
      (access.valid &&
        (access.plan !== null
          ? (!site && !embedHost) || !!address
          : !stock && allowPublic))) &&
    !(extrasShown && launchSites.invalid);
  const [trial, test] = useState<Candidate>();
  const requiresTest =
    context.runtime === "aws" && (!!draft?.server?.trim() || customDomain);
  function clearSavedDraft() {
    draftReturn.current = undefined;
    stopAuto();
    update(null);
    setDraftVersions([]);
    setViewing(null);
    remember(null);
    setDone(null);
    setCancelled("");
    reuseUntouched.current = false;
    clearStoredDraft(ownerKey);
  }
  function finishLaunch(app: AppRun) {
    clearSavedDraft();
    launch(app);
  }
  async function publish(preview = false) {
    if (!draft || busy || !canLaunch) return;
    work("Launching…");
    fail("");
    try {
      const spec = unpackSpec(draft.html);
      if (spec) {
        bindSpec(spec, snapshot);
        if (reviewAction(spec) !== (draft.server || "").trim())
          throw Error(
            "This component view needs its original review action. Generate a new layout.",
          );
        if (access.plan) {
          const root = context.datasets.find(
            (d) => d.id === access.plan?.sourceId,
          );
          if (
            root?.name !== spec.source ||
            access.plan.assignments.some((a) =>
              spec.fields.some((f) => !a.fields.includes(f)),
            )
          ) {
            throw Error(
              "Choose " +
                spec.source +
                " as the primary dataset and include these fields for each person: " +
                spec.fields.join(", ") +
                ".",
            );
          }
        }
      }
      await flushSaves();
      const file = draftFileOf(
        draft,
        draft.steps?.length && location.hostname !== "demo.untl.fyi"
          ? chosenAiLimit
          : undefined,
        {
          ...(extrasShown ? { assistant: askChoice } : {}),
          ...(extrasShown
            ? {
                embed: launchSites.origins.length
                  ? { origins: launchSites.origins }
                  : null,
              }
            : {}),
        },
      );
      const project = await ensureProject(file);
      const candidate = {
        retentionDays: context.retentionDays,
        selection: launchSelection,
        productVersions: layout
          ? Object.fromEntries(
              Object.entries(versions).filter(([id]) =>
                context.products?.some(
                  (p) =>
                    p.id === id &&
                    launchSelection.some((s) => s.id === p.datasetId),
                ),
              ),
            )
          : versions,
        embedOrigin: hasData && access.plan && embedHost ? address : undefined,
        customDomain: customDomain || undefined,
        accessPlan: hasData ? (access.plan ?? undefined) : undefined,
        title: draft.title.trim(),
        html: draft.html,
        file,
        ...(project ? { project } : {}),
        server: draft.server?.trim() || "",
        ...(draft.steps?.length
          ? {
              steps: draft.steps,
              ...(location.hostname === "demo.untl.fyi"
                ? {}
                : { aiLimit: chosenAiLimit }),
            }
          : {}),
        ...(extrasShown
          ? askChoice
            ? { assistant: askChoice }
            : {}
          : draft.assistant
            ? { assistant: draft.assistant }
            : {}),
        ...(extrasShown && launchSites.origins.length
          ? { embed: { origins: launchSites.origins } }
          : {}),
        deadline: +new Date(deadline),
        ...(draft.agentDraftId ? { draftId: draft.agentDraftId } : {}),
      };
      if (preview || requiresTest) {
        test(candidate);
        return;
      }
      finishLaunch(await api<AppRun>("/api/apps", candidate));
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        Object.keys(versions).length
      )
        setOutdated(true);
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  const latestVersion = draftVersions.length - 1;
  const autoBusy =
    (auto.phase === "checking" || auto.phase === "fixing") &&
    auto.versionId === latestId;
  const viewingOlder = viewing !== null && viewing < latestVersion && !!draft;
  const shown: Sketch = viewingOlder
    ? (draftVersions[viewing]?.sketch ?? draft!)
    : draft!;
  function keepVersion(index: number) {
    const chosen = draftVersions[index];
    if (!chosen || busy || autoBusy) return;
    stopAuto();
    reuseUntouched.current = false;
    update(chosen.sketch);
    setDraftVersions(draftVersions.slice(0, index + 1));
    setViewing(null);
    remember(null);
    clearFault();
    reset((x) => x + 1);
    setDone(null);
    setCancelled("");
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
    <section
      ref={draftBoxRef}
      tabIndex={-1}
      className={draft ? "studio studio-draft" : "studio start"}
    >
      {!modal && alert}
      {!modal && limit && (
        <NexusLimit
          message={
            draft
              ? `${limit} Your draft is still here to edit, save as a skill or launch.`
              : limit
          }
          offer={draft ? ["keys"] : ["skills", "template", "keys"]}
          onPath={(path) => {
            if (path === "skills") {
              setLimit("");
              document
                .getElementById("studio-skills")
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            } else if (path === "template") open("layout");
            else configure();
          }}
          close={() => setLimit("")}
        />
      )}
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
              className="studio-request"
              autoFocus
              maxLength={4000}
              aria-label="Describe your app"
              value={prompt}
              onChange={(e) => {
                write(e.target.value);
                advise(null);
                setGuideLimit("");
                setCancelled("");
              }}
              disabled={!!busy && !buildRun}
              placeholder="Build a launch countdown with a checklist for the team…"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void build();
              }}
            />
            <div className="tools">
              {scopeBtn}
              {providerBtn}
              {context.voice === true && (
                <VoiceMic
                  endpoint="/api/voice"
                  label="Speak your app idea"
                  disabled={!!busy}
                  onText={(text) => {
                    write((current) =>
                      (current.trim() ? current.trimEnd() + " " : "") + text,
                    );
                    advise(null);
                    setGuideLimit("");
                    setCancelled("");
                  }}
                />
              )}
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
          {selection.length > 0 && (
            <div className="component-mode">
              <button
                type="button"
                disabled={!!busy}
                aria-pressed={components}
                onClick={() => compose(!components)}
              >
                Component view
              </button>
              <span>
                {components
                  ? "Compose a review queue, comparison, summary or table with shadcn/ui."
                  : "Use a structured layout for connected records."}
              </span>
            </div>
          )}
          {context.guidance && config.provider === "nexus" && (
            <details className="studio-guidance">
              <summary>Plan with Claude, OpenAI and Nexus</summary>
              <p>
                Shares this request and selected view and field names with all
                three providers. No rows or source code are added. Uses the
                private operator’s model budget.
              </p>
              {advice ? (
                <>
                  <p role="status">{advice.brief}</p>
                  <p>
                    {[
                      advice.advisors.claude && "Claude",
                      advice.advisors.openai && "OpenAI",
                    ]
                      .filter(Boolean)
                      .join(" + ") || "No advisors available"}{" "}
                    ·{" "}
                    {advice.receipt
                      ? receiptLine(advice.receipt)
                      : `Nexus Auto · ${advice.model}`}
                  </p>
                  <button
                    className="u-link"
                    onClick={() => {
                      write(advice.brief);
                      advise(null);
                      input.current?.focus();
                    }}
                  >
                    Use this brief
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="u-link"
                    disabled={!!busy || !prompt.trim()}
                    onClick={getAdvice}
                  >
                    Review my request
                  </button>
                  {guideLimit && (
                    <NexusLimit
                      message={guideLimit}
                      offer={["skills", "template"]}
                      onPath={(path) => {
                        setGuideLimit("");
                        if (path === "skills")
                          document
                            .getElementById("studio-skills")
                            ?.scrollIntoView({
                              behavior: "smooth",
                              block: "start",
                            });
                        else open("layout");
                      }}
                      close={() => setGuideLimit("")}
                    />
                  )}
                </>
              )}
            </details>
          )}
          {buildRun && !draft ? (
            <BuildProgress
              label={buildRun.label}
              provider={buildRun.provider}
              step={buildRun.step}
              startedAt={buildRun.startedAt}
              now={clock}
              cancel={() => buildRun.controller.abort()}
            />
          ) : (
            <div className="composehint" role="status">
              {busy ||
                (needsKey
                  ? "Add a model key to generate an app, or start with a skill below."
                  : config.key
                    ? `${config.model} uses your ${active} key. Rows stay in Untl.`
                    : "Only your request and approved schema go to the model. Rows stay here.")}
            </div>
          )}
          {cancelled && !busy && !draft && !buildRun ? (
            <p className="studio-build-note" role="status">
              {cancelled}
            </p>
          ) : null}
          {context.agentDrafts && context.agentDrafts.length > 0 && (
            <section className="studio-saved">
              <div className="u-row">
                <h3>Drafted by an agent</h3>
                <span className="studio-note">
                  Preview, then launch it yourself
                </span>
              </div>
              {context.agentDrafts.map((d) => (
                <div key={d.id} className="u-row">
                  <button
                    className="studio-use"
                    disabled={!!busy}
                    onClick={() => void openAgentDraft(d)}
                  >
                    <Sparkles size={17} />
                    <span>{d.title}</span>
                    <ArrowRight size={15} />
                  </button>
                  {removingDraft === d.id ? (
                    <>
                      <button
                        className="u-link"
                        disabled={removingBusy}
                        onClick={async () => {
                          if (removingLock.current) return;
                          removingLock.current = true;
                          setRemovingBusy(true);
                          try {
                            await api(
                              "/api/agent-drafts/" + d.id + "/remove",
                              {},
                            );
                            setRemovingDraft("");
                            await refresh();
                          } catch (e) {
                            fail((e as Error).message);
                          } finally {
                            removingLock.current = false;
                            setRemovingBusy(false);
                          }
                        }}
                      >
                        Remove draft
                      </button>
                      <button
                        onClick={() => setRemovingDraft("")}
                        disabled={removingBusy}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      className="u-icon"
                      title="Remove draft"
                      aria-label={"Remove draft " + d.title}
                      onClick={() => setRemovingDraft(d.id)}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          {fresh && (
            <div className="starter-prompts">
              <h3>Or start with one of these</h3>
              <div className="starter-grid">
                {starterPrompts.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    disabled={!!busy}
                    onClick={() => {
                      write(p.prompt);
                      advise(null);
                      setGuideLimit("");
                      if (context.enabled)
                        applyConfig({ provider: "nexus", model: "", key: "" });
                      input.current?.focus();
                    }}
                  >
                    <p.icon size={16} />
                    <span>
                      <strong>{p.label}</strong>
                      <small>{p.detail}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="u-row" id="studio-ai-apps">
            <h3>AI apps</h3>
            <span className="studio-note">
              Records and AI steps that run inside the app
            </span>
          </div>
          <div className="starters">
            {aiApps.map((s) => (
              <button
                key={s.title}
                disabled={!!busy}
                onClick={() => {
                  if (busy) return;
                  acceptSnapshot(preview(context, selection), selection);
                  start(
                    {
                      title: s.title,
                      html: s.html,
                      steps: s.steps,
                      assistant: s.assistant,
                      model: "Ready-made skill",
                      tokens: 0,
                    },
                    "AI app",
                  );
                }}
              >
                <s.icon size={20} />
                <strong>{s.title}</strong>
                <span>{s.detail}</span>
              </button>
            ))}
          </div>
          <div className="u-row" id="studio-skills">
            <h3>Start from a skill</h3>
            <span className="studio-note">Reuse without generation</span>
          </div>
          <div className="starters">
            <button disabled={!!busy} onClick={() => open("stock")}>
              <PackageCheck size={20} />
              <strong>Stock count</strong>
              <span>Recount only the differences</span>
            </button>
            {skills.map((s) => (
              <button
                key={s.title}
                disabled={!!busy}
                onClick={() => {
                  try {
                    acceptSnapshot(preview(context, selection), selection);
                    start(
                      { ...s, model: "Built-in skill", tokens: 0 },
                      s.title,
                    );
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
          <section className="studio-saved">
            <h3>Ready-made apps</h3>
            <div className="u-row">
              <span className="studio-note">
                Eight ready-made jobs with fictional sample data. Open one with
                no model call.
              </span>
            </div>
            <div className="starters">
              {readyMade.map((s) => (
                <button
                  key={s.title}
                  disabled={!!busy}
                  onClick={async () => {
                    if (busy) return;
                    work("Opening ready-made app…");
                    fail("");
                    try {
                      const html = await s.load();
                      acceptSnapshot(preview(context, selection), selection);
                      start(
                        {
                          title: s.title,
                          html,
                          model: "Ready-made skill",
                          tokens: 0,
                        },
                        "Ready-made skill",
                      );
                    } catch (e) {
                      fail(
                        (e as Error)?.message ||
                          "Could not open this ready-made app. Try again.",
                      );
                    } finally {
                      work("");
                    }
                  }}
                >
                  <s.icon size={20} />
                  <strong>{s.title}</strong>
                  <span>{s.detail}</span>
                </button>
              ))}
            </div>
          </section>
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
                          server?: string;
                          steps?: StepDef[];
                          aiLimit?: number;
                        }>("/api/skills/" + s.id);
                        acceptSnapshot(preview(context, selection), selection);
                        start(
                          {
                            title: saved.title,
                            html: saved.html,
                            server: checkServer(saved.server),
                            ...(cleanSteps(saved.steps).length
                              ? { steps: cleanSteps(saved.steps) }
                              : {}),
                            ...(saved.aiLimit ? { aiLimit: saved.aiLimit } : {}),
                            model: "Saved skill",
                            tokens: 0,
                          },
                          "Saved skill",
                        );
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
                        disabled={removingBusy}
                        onClick={async () => {
                          if (removingLock.current) return;
                          removingLock.current = true;
                          setRemovingBusy(true);
                          try {
                            await api("/api/skills/" + s.id + "/remove", {});
                            remove("");
                            await refresh();
                          } catch (e) {
                            fail((e as Error).message);
                          } finally {
                            removingLock.current = false;
                            setRemovingBusy(false);
                          }
                        }}
                      >
                        Remove skill
                      </button>
                      <button
                        onClick={() => remove("")}
                        disabled={removingBusy}
                      >
                        Cancel
                      </button>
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
          <div className="lt-actions">
            <button
              className="studio-bring"
              disabled={!!busy}
              onClick={() => open("layout")}
            >
              <Layers3 size={16} />
              Import template
              <ChevronRight size={15} />
            </button>
            <button
              className="studio-bring"
              onClick={() => {
                setCode("");
                setServerCode("");
                open("source");
              }}
              disabled={!!busy}
            >
              <FileCode2 size={16} />
              Use your own HTML or skill JSON
              <ChevronRight size={15} />
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="studio-head">
            <button
              className="u-icon"
              title="Back to request"
              aria-label="Back to request"
              onClick={() => {
                stopAuto();
                update(null);
                fail("");
                setDone(null);
                setCancelled("");
                setDraftVersions([]);
                setViewing(null);
                remember(null);
                if (!reuseUntouched.current) clearStoredDraft(ownerKey);
                reuseUntouched.current = false;
              }}
              disabled={!!busy}
            >
              <ArrowLeft size={18} />
            </button>
            <input
              ref={titleRef}
              className="studio-title"
              maxLength={100}
              aria-label="App name"
              title={viewingOlder ? undefined : "Click to edit the app name"}
              placeholder="App name"
              value={shown.title}
              readOnly={viewingOlder}
              onChange={(e) => {
                if (autoBusy) stopAuto();
                if (!viewingOlder) update({ ...draft, title: e.target.value });
                setDone(null);
                setCancelled("");
              }}
            />
            <button
              className="u-icon"
              title="View and edit HTML"
              aria-label="App source"
              disabled={!!busy || viewingOlder}
              onClick={() => {
                setCode(draft.html);
                setServerCode(draft.server ?? "");
                open("source");
              }}
            >
              <Braces size={18} />
            </button>
            <button
              className="u-primary"
              onClick={() => {
                fail("");
                try {
                  if (againPlan && !launchSelection.length)
                    throw Error(
                      "The assigned data for this app is missing from this workspace. Attach data again before launching.",
                    );
                  if (stock) {
                    if (context.runtime !== "aws")
                      throw Error(
                        "Stock count needs the hosted Untl server. Build a custom app instead.",
                      );
                    if (draft.server?.trim() !== stockServer)
                      throw Error(
                        "Open Stock count again to restore its server action.",
                      );
                    stockRows(stock, snapshot);
                  }
                  const spec = unpackSpec(draft.html);
                  if (spec) {
                    bindSpec(spec, snapshot);
                    if (
                      spec.blocks.includes("review") &&
                      context.runtime !== "aws"
                    )
                      throw Error(
                        "Review layouts need the hosted Untl server. Build a custom app instead.",
                      );
                  } else if (
                    draft.server?.trim() &&
                    context.runtime !== "aws"
                  )
                    throw Error(
                      "This app needs the hosted Untl server to run its server action. Build a browser-only app or use the hosted server.",
                    );
                } catch (e) {
                  fail((e as Error).message);
                  return;
                }
                if (!again) editAccess(null, true);
                confirmPublic(false);
                open("publish");
              }}
              disabled={
                !draft.title.trim() ||
                !!busy ||
                !!fault ||
                viewingOlder ||
                autoBusy
              }
            >
              Launch <ArrowRight size={16} />
            </button>
          </div>
          <div className="studio-line">
            <span>
              Preview · changes here are temporary
              {draft.agentDraftId && <> · Drafted by an agent</>}
              {hasServer(shown) && (
                <>
                  {" "}
                  · <Server size={13} /> Server action runs after launch
                </>
              )}
            </span>
            <span>
              {shown.receipt
                ? receiptLine(shown.receipt)
                : `${shown.model} · ${plural(shown.tokens, "token")}`}
            </span>
          </div>
          {again && <RunAgainNote app={again} datasets={context.datasets} />}
          {againPlan && !launchSelection.length && (
            <p className="studio-warning">
              The assigned data for this app is missing from this workspace.
              Attach data again before launching.
            </p>
          )}
          {noAccessLeft &&
            access.plan !== null &&
            (!access.valid || access.plan.assignments.length === 0) && (
              <p className="studio-warning">
                Nobody from last time still has access. Choose people before
                launching.
              </p>
            )}
          {draftVersions.length > 1 ? (
            <VersionPanel
              versions={draftVersions}
              draft={draft}
              viewing={viewing}
              disabled={!!busy || !!buildRun || autoBusy}
              onView={(index) => {
                if (!busy && !autoBusy) setViewing(index);
              }}
              onKeep={keepVersion}
              onLatest={() => {
                if (!busy && !autoBusy) setViewing(null);
              }}
            />
          ) : null}
          {buildRun && draft && !viewingOlder ? (
            <BuildProgress
              label={buildRun.label}
              provider={buildRun.provider}
              step={buildRun.step}
              startedAt={buildRun.startedAt}
              now={clock}
              cancel={() => buildRun.controller.abort()}
            />
          ) : null}
          {autoBusy && !viewingOlder ? (
            <p className="studio-build-note" role="status">
              <RefreshCw size={13} className="spin" aria-hidden="true" />
              Checking the app
            </p>
          ) : null}
          {fixNote && fixNote.versionId === latestId && !autoBusy && !viewingOlder ? (
            <>
              <p className="studio-build-note is-done" role="status">
                <Check size={13} aria-hidden="true" />
                {fixedLine(
                  fixNote.failure,
                  fixNote.viaNexus ? "Nexus" : active,
                )}
              </p>
              {fixNote.first.receipt || fixNote.fixReceipt ? (
                <div className="studio-check-receipts">
                  {fixNote.first.receipt ? (
                    <span>Before fix: {receiptLine(fixNote.first.receipt)}</span>
                  ) : null}
                  {fixNote.fixReceipt ? (
                    <span>Fix: {receiptLine(fixNote.fixReceipt)}</span>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
          {done && !busy && !buildRun && !viewingOlder ? (
            <p className="studio-build-note is-done" role="status">
              <Check size={13} aria-hidden="true" />
              {done.label} in {(done.ms / 1000).toFixed(1)} s
            </p>
          ) : null}
          {cancelled && !busy && !buildRun && !viewingOlder ? (
            <p className="studio-build-note" role="status">
              {cancelled}
            </p>
          ) : null}
          {fault && !viewingOlder && (
            <div className="studio-line studio-warning">
              <span>This app hit an error: {appError}</span>
              <button
                className="u-link"
                disabled={!!busy}
                onClick={() => void build(true)}
              >
                {context.enabled
                  ? "Fix with Nexus"
                  : needsKey
                    ? "Add API key"
                    : `Repair with ${active}`}
              </button>
            </div>
          )}
          {codeOpen && draft && !viewingOlder ? (
            <CodeView
              mode="draft"
              projectId={projectId}
              initialFile={draftFileOf(shown)}
              preview={(parsed) => (
                <Frame
                  key={writeAppFile(parsed)}
                  html={writeAppFile(parsed)}
                  scope={snapshot}
                  server={parsed.server.trim().length > 0}
                  records={
                    parsed.steps.length
                      ? {
                          mode: "preview",
                          steps: parsed.steps as StepDef[],
                          preview: (body) => api("/api/steps/preview", body),
                        }
                      : undefined
                  }
                />
              )}
              onProject={(id) => {
                projectRef.current = id;
                setProjectId(id);
              }}
              onApply={(parsed, label) => {
                const canonical = writeAppFile(parsed);
                lastProjectFile.current = canonical;
                const next: Sketch = {
                  ...draft,
                  title: parsed.title,
                  html: parsed.html,
                  server: parsed.server,
                  steps: parsed.steps as StepDef[],
                  aiLimit: parsed.aiLimit,
                  assistant: parsed.assistant ?? undefined,
                  embed: parsed.embed ?? undefined,
                  file: canonical,
                  model: "Code edit",
                  tokens: 0,
                };
                start(next, label || "Code edit");
              }}
              onClose={() => setCodeOpen(false)}
            />
          ) : (
          <Frame
            onFault={(info, message) => {
              if (viewingOlder) return;
              const current = autoRef.current;
              if (current.phase === "checking" || current.phase === "fixing")
                return;
              markFault(info);
              markAppError(message || info);
            }}
            check={autoBusy && !viewingOlder}
            onChecked={handleChecked}
            html={shown.file ? draftFileOf({ ...shown, title: "Preview" }) : shown.html}
            scope={snapshot}
            server={hasServer(shown)}
            records={
              previewSteps(shown).length
                ? {
                    mode: "preview",
                    steps: previewSteps(shown),
                    preview: (body) => api("/api/steps/preview", body),
                  }
                : undefined
            }
            key={
              frame +
              ":" +
              (viewingOlder ? draftVersions[viewing!]?.id : latestId)
            }
          />
          )}
          {viewingOlder ? (
            <div className="studio-revise studio-revise-view">
              <small>
                Viewing version {viewing! + 1}. Keep this version to revise,
                save or launch it.
              </small>
            </div>
          ) : (
            <div className="studio-revise">
              <div className="studio-controls">
                {before && (
                  <button
                    className="u-link"
                    disabled={!!busy}
                    onClick={() => {
                      stopAuto();
                      reuseUntouched.current = false;
                      if (draftVersions.length >= 2) {
                        update(draftVersions[draftVersions.length - 2].sketch);
                        setDraftVersions((list) => list.slice(0, -1));
                        setViewing(null);
                        remember(null);
                      } else if (before) {
                        update(before);
                        remember(null);
                      }
                      clearFault();
                      reset((s) => s + 1);
                      setDone(null);
                      setCancelled("");
                    }}
                  >
                    Undo change
                  </button>
                )}
                {!viewingOlder && (
                  <button
                    className="studio-tool"
                    onClick={() => setCodeOpen((v) => !v)}
                  >
                    <FileCode2 size={15} />
                    Code
                  </button>
                )}
                {stock ? (
                  <button className="studio-tool" onClick={() => open("stock")}>
                    Map inventory
                  </button>
                ) : (
                  scopeBtn
                )}
                {!stock && providerBtn}
                {layout && (
                  <label className="rg-theme">
                    Theme
                    <select
                      value={layout.theme}
                      aria-label="App theme"
                      onChange={(e) => {
                        const next = parseSpec({
                          ...layout,
                          theme: e.target.value,
                        });
                        start(
                          {
                            ...draft,
                            html: packSpec(next),
                            model: "Local edit",
                            tokens: 0,
                          },
                          "Theme change",
                        );
                      }}
                    >
                      <option value="forest">Forest</option>
                      <option value="ink">Ink</option>
                      <option value="cobalt">Cobalt</option>
                    </select>
                  </label>
                )}
                <SaveSkill app={draft} refresh={refresh} />
              </div>
              {stock ? (
                <small>
                  This count uses the built-in rules. Reviewers see only
                  assigned items. Use Map inventory to change the data.
                </small>
              ) : (
                <>
                  {" "}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void build();
                    }}
                  >
                    <input
                      ref={revisionRef}
                      aria-label="Request changes"
                      placeholder="Ask for a change…"
                      maxLength={4000}
                      value={revision}
                      onChange={(e) => {
                        edit(e.target.value);
                        setCancelled("");
                      }}
                      disabled={!!busy && !buildRun}
                    />
                    <button
                      className="u-primary"
                      disabled={!revision.trim() || !!busy}
                    >
                      {busy || "Revise"}
                    </button>
                  </form>
                  {context.enabled && (
                    <div
                      className="studio-translate"
                      ref={translateRef}
                      onKeyDown={moveTranslate}
                    >
                      <button
                        ref={translateBtn}
                        type="button"
                        className="studio-tool"
                        aria-haspopup="menu"
                        aria-expanded={translating}
                        disabled={!!busy}
                        onClick={() => {
                          const opening = !translating;
                          translateMenu(opening);
                          if (opening)
                            window.requestAnimationFrame(() =>
                              translateRef.current
                                ?.querySelector<HTMLButtonElement>(
                                  '[role="menuitem"]:not(:disabled)',
                                )
                                ?.focus(),
                            );
                        }}
                      >
                        <Languages size={15} />
                        Translate
                        <ChevronDown size={13} />
                      </button>
                      {translating && (
                        <div
                          className="studio-translate-menu"
                          role="menu"
                          aria-label="Translate to"
                        >
                          {translateLanguages.map((language) => (
                            <button
                              key={language}
                              type="button"
                              role="menuitem"
                              disabled={!!busy}
                              onClick={() => {
                                translateMenu(false);
                                translateReturn.current = true;
                                void build(false, {
                                  text: `Translate every visible label, button, placeholder and message to ${language}; keep the code, ids, data keys and behaviour unchanged.`,
                                  nexus: true,
                                  label: `Translating to ${language}`,
                                });
                              }}
                            >
                              {language}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  <small>
                    Revisions send this app, the names and structure of any
                    attached data, and your change request to{" "}
                    {config.provider === "nexus" ? "Nexus Auto" : active}.
                  </small>
                </>
              )}
            </div>
          )}
        </>
      )}
      {modal === "scope" && (
        <Modal
          title={
            sales && !draft ? "Choose what the prospect can see" : "Attach data"
          }
          close={() => open(null)}
        >
          {sales && !draft && (
            <p>
              Select only fields safe to share. The preview uses a copy of this
              view. Feedback stays in Untl until you approve it.
            </p>
          )}
          <Scope
            context={
              sales && !draft
                ? {
                    ...context,
                    datasets: context.datasets.filter((d) => d.id === seed),
                  }
                : context
            }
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
            <button
              className="u-primary"
              disabled={
                !!sales && !draft && !pending.some((s) => s.fields.length)
              }
              onClick={changeSelection}
            >
              {sales && !draft
                ? "Build preview"
                : pending.some((s) => s.fields.length)
                  ? "Use selected fields"
                  : "Continue without data"}
            </button>
          </div>
        </Modal>
      )}
      {trial && (
        <Rehearsal
          original={trial}
          config={config}
          provider={active}
          canRepair={!layout && !stock && !needsKey}
          onBack={() => test(undefined)}
          onAddKey={configure}
          launch={finishLaunch}
        />
      )}
      {modal === "publish" && draft && (
        <Modal title="Launch this app" close={() => open(null)}>
          <strong className="launch-title">{draft.title}</strong>
          {hasData && (
            <AccessEditor
              stock={stock?.expected}
              context={context}
              selection={launchSelection}
              deadline={+new Date(deadline)}
              initial={access.plan ?? undefined}
              onChange={editAccess}
            />
          )}
          {noAccessLeft &&
            access.plan !== null &&
            (!access.valid || access.plan.assignments.length === 0) && (
              <p className="studio-warning">
                Nobody from last time still has access. Choose people before
                launching.
              </p>
            )}
          {hasData && access.plan && location.hostname !== "demo.untl.fyi" && (
            <>
              <div
                className="site-modes"
                role="group"
                aria-label="Where people open this app"
              >
                <button
                  type="button"
                  aria-pressed={!site}
                  onClick={() => {
                    if (site) {
                      setSite(false);
                      setEmbedHost("");
                    }
                  }}
                >
                  Link or embed
                </button>
                <button
                  type="button"
                  aria-pressed={site}
                  onClick={() => {
                    if (!site) {
                      setSite(true);
                      setEmbedHost("");
                    }
                  }}
                >
                  Custom domain
                </button>
              </div>
              <label>
                {site ? "Dedicated subdomain" : "Embed on a website (optional)"}
                <input
                  type={site ? "text" : "url"}
                  placeholder={
                    site
                      ? "review.example.com"
                      : "https://workspace.example.com"
                  }
                  value={embedHost}
                  onChange={(e) => setEmbedHost(e.target.value.trim())}
                />
              </label>
              {embedHost && !address ? (
                <p role="alert">
                  {site
                    ? "Use a dedicated subdomain without a port, path or wildcard."
                    : "Enter an exact HTTPS origin without a path or wildcard."}
                </p>
              ) : (
                <p>
                  {site
                    ? "After launch, verify a DNS record and have the operator set up HTTPS. Assigned people sign in to Untl. Their usual links still work."
                    : "Allow this site to display the app after the participant signs in and approves. Leave blank for link sharing only."}
                </p>
              )}
            </>
          )}
          {stock ? (
            <p>
              Each mismatch opens one recount. The last required entry closes
              the app. At the deadline, unfinished items stay pending.
            </p>
          ) : hasData && access.plan ? (
            <p className="studio-note">
              Everyone gets the same app code. Keep private values in assigned
              fields and out of the code and title.
            </p>
          ) : context.runtime === "aws" ? (
            <div className="studio-warning studio-reach">
              <strong>Public link on the internet.</strong> Anyone who gets the
              link can open this app without signing in, see the attached data
              and change the saved answers until access ends. Do not attach
              personal, customer or secret data.
              {hasData && (
                <label className="public-consent">
                  <input
                    type="checkbox"
                    checked={allowPublic}
                    onChange={(e) => confirmPublic(e.target.checked)}
                  />{" "}
                  I approve sharing all attached fields with anyone who has the
                  link.
                </label>
              )}
            </div>
          ) : (
            <p>
              Private link. It works for people who can reach this server. They
              can see the data you attached and change the saved answers.
            </p>
          )}
          <p>
            Closing the app, or reaching the end time, stops the link and keeps
            the final answers here. Data a guest already saw cannot be recalled.
            {hasServer(draft) &&
              " The app's server action runs on the host for every guest action and decides what is saved."}
          </p>
          <div className="studio-summary">
            {launchSelection.length
              ? launchSelection.map((s) => (
                  <p key={s.id}>
                    <strong>
                      {context.datasets.find((d) => d.id === s.id)?.name}
                    </strong>{" "}
                    · {s.fields.join(", ")}
                  </p>
                ))
              : "No data attached"}
          </div>
          {draft.steps?.length ? (
            <div className="ai-steps">
              <h3>AI steps in this app</h3>
              <ul className="ai-steps-list">
                {draft.steps.map((step) => (
                  <li key={step.name}>
                    <strong>
                      {step.label || step.name}
                      {step.kind === "all"
                        ? " (all records)"
                        : step.auto
                          ? " (runs on each new record)"
                          : " (one record)"}
                    </strong>
                    <details>
                      <summary>What it reads and returns</summary>
                      <p>Reads: {step.input.join(", ")}</p>
                      <p>
                        Returns:{" "}
                        {Object.entries(step.output)
                          .map(
                            ([key, type]) =>
                              key + " (" + outputLabel(type) + ")",
                          )
                          .join(", ")}
                      </p>
                    </details>
                  </li>
                ))}
              </ul>
              {location.hostname === "demo.untl.fyi" ? (
                <p className="studio-note">
                  AI limit: 60 calls on this demo workspace.
                </p>
              ) : (
                <div className="ai-limit">
                  <span>AI calls allowed in this app</span>
                  <div
                    className="ai-limit-options"
                    role="group"
                    aria-label="AI calls allowed in this app"
                  >
                    {[50, 200, 1000].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={chosenAiLimit === n}
                        onClick={() => setAiLimit(n)}
                      >
                        {n.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <p className="studio-note">
                Guests can run these steps by name only. They cannot change
                instructions or pick a model. Launching approves these steps.
              </p>
            </div>
          ) : null}
          {extrasShown && (
            <>
              <LaunchAssistantFields
                on={askOn}
                name={askName}
                instruction={askInstruction}
                onToggle={setAskOn}
                onName={setAskName}
                onInstruction={setAskInstruction}
              />
              <LaunchSites
                hosted={context.runtime === "aws"}
                sites={sites}
                onChange={setSites}
              />
            </>
          )}
          <label>
            End access at local time
            <input
              type="datetime-local"
              value={deadline}
              onChange={(e) => until(e.target.value)}
            />
          </label>
          {context.retentionDays ? (
            <p>
              Archive deletion is scheduled for {period(context.retentionDays)}.
            </p>
          ) : null}
          <p>
            Changes made in the preview are not saved. Use only data you can
            share and apps you trust.
          </p>
          {alert}
          <div className="studio-footer">
            <button className="u-link" onClick={() => open(null)}>
              Keep editing
            </button>
            {!requiresTest && context.runtime === "aws" && !outdated && (
              <button
                className="studio-tool"
                disabled={
                  !!busy || !canLaunch || !(+new Date(deadline) > Date.now())
                }
                onClick={() => void publish(true)}
              >
                Preview privately
              </button>
            )}
            <button
              className="u-primary"
              disabled={
                !!busy ||
                (!outdated &&
                  (!canLaunch || !(+new Date(deadline) > Date.now())))
              }
              onClick={
                outdated
                  ? async () => {
                      work("Refreshing…");
                      try {
                        await refresh();
                        choose();
                      } catch {
                        fail("Could not refresh the view. Try again.");
                      } finally {
                        work("");
                      }
                    }
                  : () => void publish()
              }
            >
              {busy ||
                (outdated
                  ? "Review latest data"
                  : requiresTest
                    ? "Test before launch"
                    : "Launch app")}
            </button>
          </div>
        </Modal>
      )}
      {modal === "stock" && (
        <Modal title="Stock count" close={() => open(null)}>
          <StockSetup
            datasets={context.datasets}
            initial={selection[0]?.id}
            connect={() => connect(prompt)}
            use={(spec, id) => {
              const scope = [{ id, fields: stockFields(spec) }];
              acceptSnapshot(preview(context, scope), scope);
              select(scope);
              pick(scope);
              setOutdated(false);
              start(
                {
                  title: "Stock count",
                  html: stockHtml(spec),
                  server: stockServer,
                  model: "Stock count",
                  tokens: 0,
                },
                "Stock count",
              );
            }}
          />
        </Modal>
      )}
      {modal === "layout" && (
        <Modal title="Import template" close={() => open(null)}>
          <LayoutBinder
            datasets={context.datasets}
            connect={() => connect(prompt)}
            onUse={(spec, id) => {
              const approved = [{ id, fields: spec.fields }];
              const snap = preview(context, approved);
              select(approved);
              pick(approved);
              acceptSnapshot(snap, approved);
              editAccess(null, true);
              confirmPublic(false);
              until(local(Date.now() + 86400000));
              setOutdated(false);
              edit("");
              write("");
              setCode("");
              setServerCode("");
              start(
                {
                  title: spec.title,
                  html: packSpec(spec),
                  server: reviewAction(spec),
                  model: "Imported layout",
                  tokens: 0,
                },
                "Imported layout",
              );
            }}
          />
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
          <label className="studio-label" htmlFor="studio-html">
            App HTML
          </label>
          <textarea
            id="studio-html"
            aria-label="HTML or skill JSON"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="u-code"
            spellCheck={false}
          />
          <p>
            Use <code>untl.data</code> for selected rows,{" "}
            <code>untl.links</code> for relationships and{" "}
            <code>await untl.save(next)</code> to update shared state. Apps with
            a server action call <code>await untl.run(input)</code> instead.
          </p>
          <details className="studio-server" open={!!serverCode.trim()}>
            <summary>
              <Server size={14} />
              Server action (optional)
            </summary>
            <p>
              Define <code>function handle(input, state, data, links)</code>{" "}
              that returns <code>{"{ state, output }"}</code>. The host runs it
              in a sandbox for each <code>untl.run</code> call, so guests cannot
              skip its checks. Keep it pure: no network, timers or async. It
              never runs in this preview.
            </p>
            <textarea
              aria-label="Server action source"
              value={serverCode}
              onChange={(e) => setServerCode(e.target.value)}
              className="u-code"
              spellCheck={false}
              placeholder={
                "function handle(input, state, data, links) {\n  return { state, output: null };\n}"
              }
            />
          </details>
          {alert}
          <div className="studio-footer">
            <button className="u-link" onClick={() => open(null)}>
              Cancel
            </button>
            <button
              className="u-primary"
              onClick={() => {
                try {
                  let input = code.trim().startsWith("{")
                    ? JSON.parse(code)
                    : {
                        format: "untl/skill-v1",
                        title: draft?.title || "Custom app",
                        html: code,
                      };
                  if (input?.version === "untl/ui-v1") {
                    const spec = parseSpec(input);
                    input = {
                      format: "untl/skill-v1",
                      title: spec.title,
                      html: packSpec(spec),
                      server: reviewAction(spec),
                    };
                    setServerCode("");
                  }
                  if (
                    !input ||
                    input.format !== "untl/skill-v1" ||
                    typeof input.html !== "string" ||
                    typeof input.title !== "string" ||
                    !/^\s*<(?:!doctype html|html)/i.test(input.html) ||
                    !/<\/html>\s*$/i.test(input.html) ||
                    new Blob([input.html]).size > 160000
                  )
                    throw Error("Use a complete HTML document under 160 KB.");
                  // A skill file brings its own server action unless you typed one.
                  const stockInput = stockSpec(input.html);
                  const spec = unpackSpec(input.html);
                  const server = stockInput
                    ? stockServer
                    : spec
                      ? reviewAction(spec)
                      : checkServer(
                          serverCode.trim() ? serverCode : input.server,
                        );
                  acceptSnapshot(preview(context, selection), selection);
                  start(
                    {
                      title: clipUnits(input.title, 100),
                      html: input.html.trim(),
                      server,
                      ...(cleanSteps(input.steps).length
                        ? { steps: cleanSteps(input.steps) }
                        : {}),
                      ...(typeof input.aiLimit === "number"
                        ? { aiLimit: input.aiLimit }
                        : {}),
                      ...(draft?.agentDraftId && !code.trim().startsWith("{")
                        ? { agentDraftId: draft.agentDraftId }
                        : {}),
                      model: "Local skill",
                      tokens: 0,
                    },
                    "Local skill",
                  );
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

type RunProps = {
  id: string;
  guest?: boolean;
  participant?: boolean;
  request?: EmbedRequest;
  back?: () => void;
  refresh?: () => Promise<void>;
  nexusEnabled?: boolean;
  evidence?: () => void;
  reuse?: (app: AppRun) => void;
  again?: (app: AppRun) => void;
  onUse?: (id: string, again?: boolean) => void;
};
export function CustomApp({
  id,
  guest,
  participant,
  request = api,
  back,
  refresh,
  nexusEnabled = false,
  evidence,
  reuse,
  again,
  onUse,
}: RunProps) {
  const [sheets, showSheets] = useState(false),
    [sheetBusy, setSheetBusy] = useState(false);
  const results = useResultDownload();
  const [ownerRecords, setOwnerRecords] = useState<OwnerRecordsData | null>(null);
  const [app, set] = useState<AppRun>(),
    [error, fail] = useState(""),
    [message, notice] = useState("");
  const [copy, copied] = useState(false),
    [close, confirm] = useState(false),
    [saving, busy] = useState(false),
    [frame, reset] = useState(0);
  const [expired, blocked] = useState(false),
    [newer, stale] = useState(false),
    [updated, setUpToDate] = useState(false);
  const [appCodeOpen, setAppCodeOpen] = useState(false);
  const [appProject, setAppProject] = useState<string | null>(null);
  const [appProjectFile, setAppProjectFile] = useState<string | null>(null);
  const typing = useRef(false);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data && typeof data === "object" && "untlTyping" in data)
        typing.current = data.untlTyping === true;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const [summarizing, setSummarizing] = useState(false),
    [summaryError, setSummaryError] = useState(""),
    [summaryLimit, setSummaryLimit] = useState(""),
    [noKeyNote, setNoKeyNote] = useState(false);
  const [question, setQuestion] = useState(""),
    [asking, setAsking] = useState(false),
    [askError, setAskError] = useState(""),
    [askLimit, setAskLimit] = useState(""),
    [askNoKey, setAskNoKey] = useState(false);
  const [table, choose] = useState<number | null>(null),
    [name, rename] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusedApp = useRef<string | null>(null);
  const [embedded, setEmbedded] = useState(false);
  const [appHeight, setAppHeight] = useState(0);
  useEffect(() => {
    setEmbedded(!!guest && window.parent !== window);
  }, [guest]);
  useEffect(() => {
    if (!guest || window.parent === window) return;
    let last = 0;
    const send = () => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      if (height === last || height < 120) return;
      last = height;
      window.parent.postMessage({ untl: 1, type: "height", height }, "*");
    };
    send();
    const timer = window.setInterval(send, 800);
    window.addEventListener("resize", send);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", send);
    };
  }, [guest]);
  useEffect(() => {
    if (!app || guest || participant || focusedApp.current === app.id) return;
    focusedApp.current = app.id;
    if (document.activeElement === document.body)
      window.setTimeout(() => autoFocus(null, headingRef.current), 0);
  }, [app]);
  const path = participant
    ? "/api/participate/" + id
    : guest
      ? "/api/share/" + id
      : "/api/apps/" + id;
  const load = useCallback(async () => {
    try {
      const latest = await request<AppRun>(path);
      set(latest);
      reset((f) => f + 1);
      stale(false);
      setUpToDate(false);
      fail("");
      notice("");
    } catch (e) {
      if (
        participant &&
        e instanceof ApiError &&
        [401, 403].includes(e.status)
      ) {
        set(undefined);
        fail(e.message);
      } else if (e instanceof ApiError && e.status === 410) blocked(true);
      else fail((e as Error).message);
    }
  }, [path, participant, request]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!app || guest || app.accessPlan || !previewSteps(app).length) {
      setOwnerRecords(null);
      return;
    }
    let done = false;
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const fetchRecords = () =>
      loadOwnerRecords(app.id, request)
        .then((data) => {
          if (done) return;
          const present = hasRecords(data);
          setOwnerRecords(present ? data : null);
          if (!present || app.closedAt) stop();
          else if (timer === undefined)
            timer = window.setInterval(fetchRecords, 3000);
        })
        .catch(() => {});
    void fetchRecords();
    return () => {
      done = true;
      stop();
    };
  }, [app?.id, app?.version, app?.closedAt, app?.accessPlan, guest, request]);
  const finished = !!app?.closedAt;
  useEffect(() => {
    if (!appCodeOpen || guest || !app || finished || app.accessPlan) return;
    let live = true;
    (async () => {
      try {
        const reply = await request<{
          project: { id: string };
          file?: string | null;
        }>("/api/apps/" + app.id + "/project", {});
        if (!live) return;
        setAppProject(reply.project.id);
        setAppProjectFile(reply.file ?? null);
      } catch {
        if (!live) return;
        setAppProjectFile(
          app.html.includes('id="untl-app"')
            ? app.html
            : fileFromParts({
                title: app.title,
                html: app.html,
                server: app.server,
                steps: app.steps?.length ? app.steps : extractSteps(app.html),
                aiLimit: app.aiLimit,
              }),
        );
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appCodeOpen, app?.id, app?.project, guest, finished, app?.accessPlan, request]);
  useEffect(() => {
    if (!app || expired || finished) return;
    let done = false;
    let polling = false;
    const poll = async () => {
      if (polling || done) return;
      polling = true;
      try {
        const r = await request<{
          closed: boolean;
          version: number;
          view?: string;
          release?: number;
        }>(path + "/status");
        if (done) return;
        if (!r.closed && Number(r.release || 0) > Number(app.release || 0)) {
          if (typing.current || updated) setUpToDate(true);
          else await load();
          return;
        }
        if (r.closed || (participant && r.view !== app.view)) {
          if (guest) blocked(true);
          else {
            await load();
            await refresh?.();
          }
        } else if (r.version > app.version) {
          if (participant) {
            set(undefined);
            await load();
          } else if (app.accessPlan) await load();
          else stale(true);
        }
      } catch (e) {
        if (
          !done &&
          e instanceof ApiError &&
          (e.status === 410 || (participant && [401, 403].includes(e.status)))
        )
          blocked(true);
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(poll, 8000);
    const end = setTimeout(
      () => {
        if (participant && Date.now() >= app.deadline) {
          set(undefined);
          void load();
        } else void poll();
      },
      Math.min(2147483647, Math.max(50, app.deadline - Date.now() + 100)),
    );
    window.addEventListener("focus", poll);
    return () => {
      done = true;
      clearTimeout(end);
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [
    app,
    expired,
    finished,
    guest,
    load,
    refresh,
    path,
    participant,
    request,
    updated,
  ]);
  async function summarize() {
    if (summarizing) return;
    setSummaryError("");
    setSummaryLimit("");
    if (!nexusEnabled) {
      setNoKeyNote(true);
      return;
    }
    setNoKeyNote(false);
    setSummarizing(true);
    try {
      const reply = await request<{ summary: AppSummaryNote }>(
        path + "/summary",
        {},
      );
      set((current) =>
        current ? { ...current, summary: reply.summary } : current,
      );
      notice("");
    } catch (e) {
      const limited = nexusLimit(e);
      if (limited) setSummaryLimit(limited.message);
      else setSummaryError((e as Error).message);
    } finally {
      setSummarizing(false);
    }
  }
  async function askQuestion() {
    const q = question.trim();
    if (!q || asking) return;
    setAskError("");
    setAskLimit("");
    if (!nexusEnabled) {
      setAskNoKey(true);
      return;
    }
    setAskNoKey(false);
    setAsking(true);
    try {
      const reply = await request<{
        answer: AppQuestionNote;
        questions: AppQuestionNote[];
      }>(path + "/question", { question: q });
      set((current) =>
        current ? { ...current, questions: reply.questions } : current,
      );
      setQuestion("");
      notice("");
    } catch (e) {
      const limited = nexusLimit(e);
      if (limited) setAskLimit(limited.message);
      else setAskError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }
  const token = guest ? id : app?.token;
  const voiceListen = useListen(
    app?.voice && token ? "/api/voice/" + token : "",
  );
  const writePath = participant ? path : "/api/share/" + token;
  const save = async (state: SharedState) => {
    if (!app || finished || !token) throw Error("This app has closed.");
    if (app.serverEnabled ?? hasServer(app))
      throw Error("This app saves through its server action.");
    try {
      const r = await request<{ version: number }>(writePath, {
        view: participant ? app.view : undefined,
        state,
        version: app.version,
      });
      set({ ...app, state, version: r.version });
      notice("Saved");
      stale(false);
    } catch (e) {
      lost(e);
      if (e instanceof ApiError && e.status === 409) stale(true);
      throw e;
    }
  };
  const lost = (e: unknown) => {
    if (
      e instanceof ApiError &&
      (e.status === 410 || (participant && [401, 403].includes(e.status)))
    ) {
      if (guest) blocked(true);
      else void load();
    }
  };
  // The host runs the app's server action. A version conflict means someone
  // else acted first: read the latest version and send the same input once more.
  const run = async (input: Record<string, unknown>) => {
    if (!app || finished || !token) throw Error("This app has closed.");
    const send = (version: number) =>
      request<ActionResult>(writePath + "/action", {
        input,
        version,
        view: participant ? app.view : undefined,
      });
    let result: ActionResult;
    try {
      try {
        result = await send(app.version);
      } catch (e) {
        if (participant || !(e instanceof ApiError && e.status === 409))
          throw e;
        const latest = await request<{ version: number }>(path + "/status");
        result = await send(latest.version);
      }
    } catch (e) {
      lost(e);
      if (e instanceof ApiError && e.status === 409) stale(true);
      throw e;
    }
    set((a) => a && { ...a, state: result.state, version: result.version });
    notice("Saved");
    stale(false);
    return { state: result.state, output: result.output };
  };
  if (expired)
    return (
      <section className="zero">
        <Clock3 />
        <h2>{participant ? "Your access has ended" : "This app has closed"}</h2>
        <p>
          {participant
            ? "Contact the organizer if you still need access. Saved results stay with them."
            : "The organizer kept the results. This link is no longer active."}
        </p>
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
  if (
    guest &&
    app.assistant &&
    !app.accessPlan &&
    new URLSearchParams(location.search).get("view") === "assistant"
  )
    return (
      <AssistantPanel
        fullPage
        token={id}
        config={app.assistant}
        request={request}
        voice={app.voice === true}
        onClose={
          window.parent === window
            ? () => {
                const url = new URL(location.href);
                url.searchParams.delete("view");
                location.replace(url.toString());
              }
            : undefined
        }
      />
    );
  const tables = resultTables(app.state);
  const tableNames = tables.map((table) =>
    plainTableName(
      table.name,
      tables.map((item) => item.name),
    ),
  );
  const origin = (app.guestOrigin || location.origin).replace(/\/+$/, "");
  const url = origin + "/a/" + token;
  const external = origin !== location.origin;
  const serverApp = app.serverEnabled ?? hasServer(app);
  return (
    <section
      className={
        guest
          ? "studio studio-shared" + (embedded ? " is-embedded" : "")
          : "studio studio-run"
      }
    >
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
        <h1 ref={headingRef} tabIndex={-1}>
          {app.title}
        </h1>
        {!guest && !finished && (
          <>
            {!app.accessPlan && (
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
              </>
            )}
            <button
              className="studio-tool"
              onClick={() => setAppCodeOpen((v) => !v)}
            >
              <FileCode2 size={15} />
              Code
            </button>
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
        {!guest && app.verification && (
          <span title="The owner reviewed this version before launch. Only the tested examples were checked.">
            {app.verification.checks.length}{" "}
            {app.verification.checks.length === 1 ? "view" : "views"} reviewed
            {app.verification.checks.every((c) => c.compared)
              ? " · Replay matched"
              : ""}
          </span>
        )}
        <span role="status">
          {newer && !finished
            ? "New version ready"
            : message ||
              (app.accessPlan
                ? "Assigned access"
                : app.version === 0
                  ? ownerRecords
                    ? ownerRecords.records.length +
                      (ownerRecords.records.length === 1 ? " record" : " records")
                    : guest
                      ? ""
                      : finished
                        ? "No saves"
                        : "No saves yet"
                  : app.version + (app.version === 1 ? " save" : " saves"))}
        </span>
      </div>
      {!guest && !finished && !app.accessPlan && (
        <p className={external ? "studio-warning studio-reach" : "studio-note"}>
          {external
            ? "Public link. Anyone who has it can open this app on the internet without signing in, and change the saved answers until access ends."
            : "Private link. It works for people who can reach this server."}
          {serverApp &&
            " Guest actions go through the server action, which decides what is saved."}
        </p>
      )}
      {!guest && !finished && !app.accessPlan && <EmbedLinkSnippet app={app} />}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {updated && !finished && (
        <p role="status" className="studio-warning">
          This app was updated.{" "}
          <button
            className="u-link"
            onClick={() => {
              setUpToDate(false);
              void load();
            }}
          >
            Reload
          </button>
        </p>
      )}
      {newer && !finished && (
        <p role="status" className="studio-warning">
          {guest
            ? "Another viewer saved changes. Reloading will replace your local edits."
            : "A newer version is ready. Reload to see the latest answers. Reloading replaces anything you typed here but did not save."}{" "}
          <button className="u-link" onClick={load}>
            {guest ? "Reload app" : "Show latest"}
          </button>
        </p>
      )}
      {!guest && app.accessPlan && Array.isArray(app.state.inventory) && (
        <StockReport
          app={app}
          again={
            onUse && refresh
              ? async (id) => {
                  await refresh();
                  onUse(id, true);
                }
              : undefined
          }
          reuse={
            tables.some((t) => t.name === "inventory")
              ? () => {
                  rename(clipUnits(app.title + " results", 100));
                  choose(tables.findIndex((t) => t.name === "inventory"));
                }
              : undefined
          }
        />
      )}
      {!guest && app.accessPlan && <AccessManager app={app} reload={load} />}
      {!finished && !app.accessPlan && appCodeOpen && !guest && appProjectFile !== null && (
        <CodeView
          mode="app"
          projectId={appProject ?? app.project ?? null}
          appId={app.id}
          appRelease={app.release}
          initialFile={appProjectFile}
          preview={(parsed) => {
            const steps = (parsed.steps as StepDef[]).length
              ? (parsed.steps as StepDef[])
              : extractSteps(writeAppFile(parsed));
            return (
              <Frame
                key={writeAppFile(parsed)}
                scope={app}
                initial={app.state}
                html={writeAppFile(parsed)}
                server={parsed.server.trim().length > 0}
                records={
                  steps.length
                    ? {
                        mode: "preview",
                        initial: (ownerRecords?.records ?? []).slice(0, 50),
                        steps,
                        preview: (body) => api("/api/steps/preview", body),
                      }
                    : undefined
                }
              />
            );
          }}
          onProject={(id) => setAppProject(id)}
          onReleased={load}
          onClose={() => setAppCodeOpen(false)}
        />
      )}
      {!finished && !app.accessPlan && !(appCodeOpen && !guest) && (
        <Frame
          key={frame}
          scope={app}
          initial={app.state}
          html={app.html}
          server={serverApp}
          onSave={save}
          onRun={run}
          records={
            token
              ? {
                  mode: "live",
                  token,
                  request,
                  steps: app.steps?.length
                    ? app.steps
                    : extractSteps(app.html),
                }
              : undefined
          }
          assist={!!app.assistant}
          onListen={
            token && app.voice && !finished ? voiceListen.listen : undefined
          }
          onHeight={embedded ? setAppHeight : undefined}
          height={embedded && appHeight ? appHeight : undefined}
          onAsk={
            token && app.assistant && !finished
              ? async (question) => {
                  const reply = await request<{
                    answer: string;
                    actions: unknown[];
                  }>("/api/assist/" + token, { question, turns: [] });
                  return {
                    answer: reply.answer,
                    actions: reply.actions || [],
                  };
                }
              : undefined
          }
        />
      )}
      {guest &&
        token &&
        app.assistant &&
        !finished &&
        !app.accessPlan && (
          <AssistantLauncher
            token={token}
            config={app.assistant}
            request={request}
            voice={app.voice === true}
          />
        )}
      {voiceListen.sheet}
      {!guest && !app.accessPlan && ownerRecords && (
        <section className="studio-records">
          <h2>Records</h2>
          <RecordsPanel
            data={ownerRecords}
            aiLimit={app.aiLimit}
            appTitle={app.title}
          />
        </section>
      )}
      {!guest && (
        <>
          {(tables.length > 0 || app.summary || !!app.questions?.length) && (
            <section className="studio-summary-panel">
              {tables.length === 0 ? (
                <h2>Saved Nexus notes</h2>
              ) : (
                <div className="studio-summary-head">
                  <div>
                    <h2>Summarize results</h2>
                    <p>
                      Send the title, field names and up to 200 rows to Nexus
                      Auto.
                    </p>
                  </div>
                  <button
                    className="studio-tool"
                    disabled={summarizing}
                    onClick={() => void summarize()}
                  >
                    <Sparkles size={15} />
                    {summarizing ? "Summarizing…" : "Summarize results"}
                  </button>
                </div>
              )}
              {noKeyNote && (
                <p className="studio-note studio-summary-note">
                  Summarize results uses Nexus Auto, which is off on this
                  server. The{" "}
                  <a className="u-link" href={"#report/" + app.id}>
                    Results report
                  </a>{" "}
                  still works for CSV, print and PDF.
                </p>
              )}
              {summaryLimit && (
                <NexusLimit
                  message={`${withoutKeyStep(summaryLimit)} Summarize results uses Nexus Auto only. The Results report, CSV and print still work.`}
                  offer={["report"]}
                  onPath={() => {
                    location.hash = "report/" + app.id;
                  }}
                  close={() => setSummaryLimit("")}
                />
              )}
              {summaryError && (
                <p className="error" role="alert">
                  {summaryError}
                </p>
              )}
              {app.summary && (
                <div className="studio-summary-text">
                  <ResultNote
                    note={app.summary}
                    version={app.version}
                    newer={newer && !finished}
                  >
                    <p>{app.summary.text}</p>
                    {app.summary.capped && (
                      <small>
                        Based on {app.summary.rows} of {app.summary.totalRows}{" "}
                        rows.
                      </small>
                    )}
                    <small className="studio-summary-receipt">
                      {receiptLine(app.summary.receipt)}
                    </small>
                  </ResultNote>
                </div>
              )}
              <div className="studio-ask">
                {tables.length > 0 && (
                  <form
                    className="studio-ask-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void askQuestion();
                    }}
                  >
                    <label htmlFor="studio-ask-question">
                      Ask about these results
                    </label>
                    <div className="studio-ask-row">
                      <input
                        id="studio-ask-question"
                        value={question}
                        maxLength={300}
                        placeholder="Who has not voted?"
                        onChange={(event) => setQuestion(event.target.value)}
                      />
                      <button
                        className="studio-tool"
                        type="submit"
                        disabled={asking || !question.trim()}
                      >
                        <Sparkles size={15} />
                        {asking ? "Asking…" : "Ask"}
                      </button>
                    </div>
                  </form>
                )}
                {askNoKey && (
                  <p className="studio-note studio-summary-note">
                    Ask about these results uses Nexus Auto, which is off on
                    this server. Your question is still here. The{" "}
                    <a className="u-link" href={"#report/" + app.id}>
                      Results report
                    </a>{" "}
                    still works.
                  </p>
                )}
                {askLimit && (
                  <NexusLimit
                    message={`${withoutKeyStep(askLimit)} Ask about these results uses Nexus Auto only. Your question is still here.`}
                    offer={["report"]}
                    onPath={() => {
                      location.hash = "report/" + app.id;
                    }}
                    close={() => setAskLimit("")}
                  />
                )}
                {askError && (
                  <p className="error" role="alert">
                    {askError}
                  </p>
                )}
                {app.questions && app.questions.length > 0 && (
                  <div className="studio-ask-answers">
                    {app.questions.map((item, i) => (
                      <div
                        className="studio-summary-text"
                        key={item.at + "-" + i}
                      >
                        <strong>{item.question}</strong>
                        <ResultNote
                          note={item}
                          version={app.version}
                          newer={newer && !finished}
                        >
                          <p>{item.answer}</p>
                          {item.capped && (
                            <small>
                              Based on {item.rows} of {item.totalRows} rows.
                            </small>
                          )}
                          <small className="studio-summary-receipt">
                            {receiptLine(item.receipt)}
                          </small>
                        </ResultNote>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
          {finished && !app.accessPlan && (
            <div className="studio-archive">
              <h2>Saved results</h2>
              <p>
                Guest access ended. Start another app using the saved data or
                reuse this app’s code.
              </p>
              {tables.map((t, i) => (
                <div className="u-row" key={i}>
                  <span>
                    {tableNames[i]} · {plural(t.rows.length, "row")}
                  </span>
                  <button
                    className="u-link"
                    onClick={() => {
                      rename(clipUnits(app.title + " " + tableNames[i], 100));
                      choose(i);
                    }}
                  >
                    Use as a source <ArrowRight size={15} />
                  </button>
                </div>
              ))}
              {app.destinations?.map((target) => (
                <Delivery
                  key={target.id}
                  app={app}
                  target={target}
                  reload={load}
                />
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
          {finished && !guest && <Decision app={app} />}
          {finished && sheets && (
            <Modal
              title="Send to Google Sheets"
              close={() => {
                if (!sheetBusy) showSheets(false);
              }}
              busy={sheetBusy}
            >
              <SheetDelivery
                id={app.id}
                assigned={!!app.accessPlan}
                busy={sheetBusy}
                onBusy={setSheetBusy}
              />
            </Modal>
          )}
          <div className="studio-controls">
            {evidence && !guest && !participant && (
              <button className="studio-tool" onClick={evidence}>
                <FileText size={15} />
                Evidence and charges
              </button>
            )}
            {finished && app.version > 0 && (
              <button className="studio-tool" onClick={() => showSheets(true)}>
                <ExternalLink />
                Send to Sheets
              </button>
            )}
            {finished && (
              <button className="studio-tool" onClick={() => again?.(app)}>
                <RefreshCw />
                Run again
              </button>
            )}
            <button className="studio-tool" onClick={() => reuse?.(app)}>
              <Layers3 />
              Reuse app
            </button>
            {(newer || tables.length > 0 || oversizedTables(app.state) > 0) && (
              <a
                className="studio-tool"
                href={"#report/" + app.id}
                target={finished ? undefined : "_blank"}
                rel="noopener"
                title={finished ? undefined : "Open results in a new tab"}
              >
                <FileText size={15} />
                Results report
              </a>
            )}
            <SaveSkill app={app} refresh={refresh} />
            <button
              className="studio-tool"
              disabled={results.pending || (!app.version && !newer)}
              onClick={(event) =>
                void results.downloadLatest(event.currentTarget, app, (latest) => {
                  download("untl-results", latest.state);
                })
              }
            >
              <Download />
              {results.pending ? "Downloading…" : "Export state"}
            </button>
          </div>
          {results.error && <p className="error" role="alert">{results.error}</p>}
          <p className="studio-note">
            Reuse starts with fresh data. Skills contain source code and title.
            Review them before sharing.
          </p>
          {finished && back && (
            <ArchiveControls
              app={app}
              onDeleted={() => {
                back();
                void refresh?.().catch(() => {});
              }}
              exportFile={() => {
                const {
                  id,
                  title,
                  createdAt,
                  deadline,
                  closedAt,
                  version,
                  html,
                  server,
                  state,
                  data,
                  links,
                  accessPlan,
                  verification,
                  deleteAfter,
                } = app;
                download("untl-archive", {
                  format: "untl/archive-v1",
                  id,
                  title,
                  createdAt,
                  deadline,
                  closedAt,
                  version,
                  html,
                  server,
                  state,
                  data,
                  links,
                  accessPlan,
                  verification,
                  deleteAfter,
                });
              }}
            />
          )}
        </>
      )}
      {close && (
        <Modal title="Close this app?" close={() => confirm(false)}>
          <p>
            All guest links will stop working.{" "}
            {app.retentionDays
              ? "Untl deletes this archive " + period(app.retentionDays) + "."
              : "Saved changes stay in this workspace."}{" "}
            Closing cannot be undone.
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
          <p className="studio-note">
            Fields:{" "}
            {Object.keys(tables[table].rows[0]).map(plainFieldName).join(", ")}
          </p>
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
                    key: app.accessPlan && t.name === "inventory" ? "id" : "",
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

// Locate the exact array in the saved state. A display label may contain dots
// or a suffix to distinguish two similarly named result tables.
function resultPath(
  state: unknown,
  target: unknown,
  path: string[] = [],
): string[] | null {
  if (state === target) return path;
  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    path.length === 4
  )
    return null;
  for (const [key, value] of Object.entries(state)) {
    const hit = resultPath(value, target, [...path, key]);
    if (hit) return hit;
  }
  return null;
}
function Delivery({
  app,
  target,
  reload,
}: {
  app: AppRun;
  target: NonNullable<AppRun["destinations"]>[number];
  reload: () => Promise<void>;
}) {
  const [chosen, choose] = useState<number | null>(null);
  const [fields, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const tables = resultTables(app.state)
    .map((t) => ({ ...t, path: resultPath(app.state, t.rows) }))
    .filter((t) => t.path);
  if (!tables.length) return null;
  const rawNames = tables.map((table) => table.name);
  const readable = readableTables(tables);
  const current = chosen === null ? null : tables[chosen];
  const readableCurrent = current
    ? readable.find((table) => table.rawName === current.name)
    : undefined;
  const close = () => {
    if (!busy) choose(null);
  };
  async function send() {
    if (!current || busy || !fields.length) return;
    setBusy(true);
    fail("");
    try {
      await api("/api/products/" + target.id + "/approve", {
        appId: app.id,
        path: current.path,
        fields,
      });
      choose(null);
      await reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="delivery">
      <h3>Send results to {target.name}</h3>
      <p>
        Review what goes back to your product. Only approved fields go to its
        feedback table.
      </p>
      {tables.map((t, i) => {
        const status = target.deliveries.find(
          (d) => JSON.stringify(d.path) === JSON.stringify(t.path),
        );
        return (
          <div className="u-row" key={i}>
            <span>
              {plainTableName(t.name, rawNames)} ·{" "}
              {plural(t.rows.length, "row")}
            </span>
            {status ? (
              <span role="status">
                {status.delivered ? (
                  "Delivered"
                ) : (
                  <>
                    Queued for sync{" "}
                    <button className="u-link" onClick={() => void reload()}>
                      Refresh
                    </button>
                  </>
                )}
              </span>
            ) : (
              <button
                className="u-link"
                onClick={() => {
                  select([]);
                  fail("");
                  choose(i);
                }}
              >
                Review feedback <ArrowRight size={15} />
              </button>
            )}
          </div>
        );
      })}
      {current && (
        <Modal title={"Send to " + target.name + "?"} close={close}>
          <p>
            Choose the fields to send from{" "}
            {plainTableName(current.name, rawNames)}. Your product receives the
            selected rows, app name, app ID and approval time on the next sync.
            This cannot be undone.
          </p>
          <div className="delivery-fields">
            {Object.keys(current.rows[0]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={fields.includes(k)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...fields, k]
                        : fields.filter((f) => f !== k),
                    )
                  }
                />
                {plainFieldName(k)}
              </label>
            ))}
          </div>
          {fields.length > 0 && (
            <div className="delivery-preview">
              <table>
                <thead>
                  <tr>
                    {fields.map((f) => (
                      <th key={f}>{plainFieldName(f)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {current.rows.map((row, i) => (
                    <tr key={i}>
                      {fields.map((f) => (
                        <td key={f}>
                          {String(
                            readableCurrent?.rows[i]?.[f] ?? row[f] ?? "",
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="studio-footer">
            <button className="u-link" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="u-primary"
              disabled={busy || !fields.length}
              onClick={send}
            >
              {busy
                ? "Queueing…"
                : "Approve and send " + plural(current.rows.length, "row")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
