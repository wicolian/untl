import { clearPreview, useDraftPreview } from "./previewStore";
import { mergeChat, messageTurn, useChat, type PendingBuild } from "./chatStore";
import { Select } from "@/ui/Select";
import { ConnectSignInNote } from "./GuestConnect";
import {
  StockSetup,
  stockHtml,
  stockSpec,
  stockServer,
  stockRows,
  stockFields,
} from "./Stock";
import { period } from "./Retention";
import { BrandMark, MadeWith, PoweredBy, madeWith, pageBrand } from "./brand";
import { BrandReview, type Brand, type BrandImportResult } from "./brandUi";
import { brandDomainFromPrompt } from "./brandDetect";
import { siteOrigin } from "./CustomDomain";
import { LayoutBinder } from "./LayoutTransfer";
import Rehearsal, { type Candidate } from "./Rehearsal";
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
  isProject,
  runAgentBuild,
  type AgentStep,
  type ProjectMessage,
  type VersionSource,
} from "./agentBuild";
import {
  buildUsedNexus,
  decideCheck,
  fixedLine,
  pickBetter,
  type CheckFailure,
  type CheckResult,
} from "./appcheck";
import CodeView, { type ProjectVersion } from "./CodeView";
import ProjectCode from "./project/ProjectCode";
import { fileFromParts, parseAppFile, writeAppFile, type AppFile, type Assistant, type Embed } from "./appFile";
import { liveHands, previewHands } from "./hands";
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
} from "react";
import {
  Braces,
  Check,
  Clock3,
  Palette,
  RotateCcw,
  Trash2,
  CalendarCheck,
  Database,
  ExternalLink,
  Languages,
  Mail,
  MessageSquareText,
  Plus,
  RefreshCw,
  Server,
  X,
} from "lucide-react";
import { api, ApiError, setEmbedSession } from "./api";
import { receiptLine } from "./receipt";
import { NexusLimit, nexusLimit, withoutKeyStep } from "./NexusLimit";
import { AccessEditor, type AccessPlan, type ShareScope } from "./Assignments";

// A new app stays open for a week; a demo workspace keeps its 24 hour rule.
const defaultRunMs = () =>
  location.hostname === "demo.untl.fyi" ? 86400000 : 7 * 86400000;
import Frame from "./Frame";
import type { PreviewTables } from "./frameBoot";
import type { ActionExtras } from "./Frame";
import Scope from "./Scope";
import { preview, resultTables } from "./projection";
import { plainTableName } from "./readable";
import RunAgainNote from "./RunAgainNote";
import { reusePlan, reuseSelection } from "./reuse";
import type {
  AppRun,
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
import { cleanSteps, extractSteps, usesRecords, type StepDef } from "./liveTypes";
import { AssistantLauncher, AssistantPanel } from "./Assistant";
import { useListen } from "./Voice";
import { VoiceInput } from "./VoiceInput";
import {
  loadOwnerRecords,
  hasRecords,
  type OwnerRecordsData,
} from "./RecordsReport";
import { Home, templateByKey } from "./Home";
import cleanup from "./starters/cleanup.html?raw";
import cleanupServer from "./starters/cleanup-server.js?raw";
import booking from "./starters/booking.html?raw";
import bookingServer from "./starters/booking-server.js?raw";
import salesHTML from "./starters/product-preview.html?raw";
import salesServer from "./starters/product-preview-server.js?raw";
import "./studio.css";
import { Modal } from "./editor/Modal";
import { EditorShell, isCodeTab, type Device, type ViewTab } from "./editor/EditorShell";
import { UntilLine } from "./UntilLine";
import { DraftContract } from "./editor/Contract";
import "./guestpage.css";
import { Composer, Conversation, type Turn } from "./editor/Conversation";
import { PromptTools, type BrandChip } from "./PromptTools";
import { MoreMenu, type MenuItem } from "./editor/MoreMenu";
import { PublishPanel } from "./editor/PublishPanel";
import { HistoryView } from "./editor/HistoryView";
import { LiveEditor } from "./editor/LiveEditor";
import { useSkillActions } from "./editor/skill";
import { useCodeGuard } from "./editor/codeGuard";
import { ModelMenu } from "./editor/ModelMenu";
import { PreviewSkeleton, Updating, useBuildPreview } from "./editor/BuildPreview";
import { suggestFor } from "./editor/suggest";
import type { Inspiration } from "./Mobbin";
import { PlanPanel } from "./editor/PlanPanel";
import { parsePlan, planProblems, type Plan } from "./editor/plan";
import { PromptGallery } from "./PromptGallery";
import { describeChanges } from "./versions";
import { copyText, hasServer, markPublished } from "./editor/files";
import { parseLocalInput } from "./time";
import { track } from "./analytics";
import { restorePlan, savePlan } from "./editor/planDraft";
import { useRole, useWorkspaceId, VIEWER_NOTE } from "./role";
import { optional } from "./optional";
import { AskPageContext } from "./editor/AskCards";
import { RequestCheck } from "./editor/RequestCheck";
import {
  addAsk,
  askId,
  plainReason,
  ruleLine,
  untilLine,
  whoLine,
  type Ask,
  type AskAnswer,
  type AccessAnswer,
  type ApiAskArgs,
  type DataAskArgs,
} from "./editor/asks";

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
const previewSteps = (app: { html?: string; steps?: StepDef[] }) =>
  app.steps?.length ? app.steps : extractSteps(app.html || "");
// Apps with feeds read real rows in the draft preview too.
const sketchFile = (app: { file?: string; html?: string }): AppFile | null => {
  const text =
    app.file || (app.html?.includes('id="untl-app"') ? app.html : "");
  try {
    return text ? parseAppFile(text) : null;
  } catch {
    return null;
  }
};
const shownHands = (app: { file?: string; html?: string }) =>
  !!sketchFile(app)?.feeds?.length;
const draftHands = (app: { file?: string; html?: string }) => {
  const file = sketchFile(app);
  return file ? previewHands(file) : {};
};
// Declared tables and functions for the draft preview's in-memory runtime.
const draftPreview = (app: { file?: string; html?: string }): PreviewTables | undefined => {
  const file = sketchFile(app);
  if (!file || (!file.tables && !file.functions)) return undefined;
  return {
    tables: file.tables,
    functions: file.functions as PreviewTables["functions"],
  };
};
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
        <Select
          value={config.provider}
          onValueChange={(nextValue) => {
            const provider = nextValue as ProviderConfig["provider"];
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
        </Select>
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
type Props = {
  draftReturn: { current?: DraftReturn };
  initialProject?: string;
  restoreStored: boolean;
  refresh: () => Promise<void>;
  context: WorkspaceData;
  config: ProviderConfig;
  configure: (keep?: string) => void;
  initialPrompt: string;
  connect: (text: string) => void;
  legacy: () => void;
  applyConfig: (c: ProviderConfig) => void;
  seed?: string;
  sales?: boolean;
  followUp?: boolean;
  reuse?: AppRun;
  again?: AppRun;
  launch: (app: AppRun) => void;
  owner?: string;
  onAllTemplates: () => void;
  startTemplate?: string;
  startModal?: "layout" | "source";
  autoBuild?: boolean;
  // Called once the start options above were used, so a later visit to this
  // screen restores the draft instead of opening the template or building again.
  onStartUsed?: () => void;
  // A need card in the chat: open where that service is connected.
  onConnect?: (name: string) => void;
  // The provider with a saved key, kept while Nexus Auto is picked.
  keyedConfig?: ProviderConfig | null;
  // The request was sent from the composer; clear any saved copy too.
  onPromptSent?: () => void;
};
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
const versionAnswers: Record<string, string> = {
  Built: "Built the app.",
  Revised: "Made the change.",
  Fixed: "Fixed an error in the app.",
  "Code edit": "Saved your code edit.",
  "Theme change": "Changed the theme.",
  "Reused app": "Opened a copy of the app.",
  "Saved skill": "Opened your saved skill.",
  "AI app": "Opened the ready-made AI app.",
  "Ready-made skill": "Opened the ready-made app.",
  "Built-in skill": "Opened the skill.",
  "Local skill": "Opened your code.",
  "Imported layout": "Imported the template.",
  "Drafted by an agent": "Opened the draft an agent made.",
};
const isEditorOpen = (draft: unknown, run: unknown) => !!draft || !!run;
// A later hand edit or theme change keeps the draft's fields, not its story.
const byBuilder = (label: string) =>
  /^(Built|Revised|Fixed|Translated)/.test(label);
const versionAnswer = (label: string) =>
  versionAnswers[label] ?? (label.endsWith(".") ? label : label + ".");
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
  applyConfig,
  seed,
  sales,
  followUp,
  reuse,
  again,
  launch,
  owner,
  onAllTemplates,
  startTemplate,
  startModal,
  autoBuild,
  onStartUsed,
  onConnect,
  keyedConfig,
  initialProject,
  onPromptSent,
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
  const [mode, setModeState] = useState<"plan" | "build">(() => {
    try {
      return localStorage.getItem("untl.buildMode") === "plan" ? "plan" : "build";
    } catch {
      return "build";
    }
  });
  const setMode = (next: "plan" | "build") => {
    setModeState(next);
    try {
      localStorage.setItem("untl.buildMode", next);
    } catch {
      /* private mode: the choice lasts for this page only */
    }
  };
  const workspaceId = useWorkspaceId();
  const planOwner = JSON.stringify([owner, workspaceId]);
  const [restoredPlan] = useState(() =>
    restoreStored && !reuse && !again && !seed && !startTemplate && !autoBuild && !startModal
      ? restorePlan(planOwner, initialProject)
      : null,
  );
  const [plan, setPlan] = useState<Plan | null>(restoredPlan?.plan ?? null);
  const [planRequest, setPlanRequest] = useState(restoredPlan?.plan.purpose ?? "");
  // What is typed in the plan composer. Separate from the sent request so the
  // box clears as soon as a message goes out.
  const [planInput, setPlanInput] = useState(restoredPlan?.plan.purpose ?? "");
  const [planRun, setPlanRun] = useState<{
    controller: AbortController;
    startedAt: number;
  } | null>(null);
  const [planError, setPlanError] = useState("");
  const [inspiration, setInspiration] = useState<Inspiration>();
  const [approvedPlan, setApprovedPlan] = useState<Plan | null>(null);
  const planController = useRef<AbortController | null>(null);
  const planObjects = context.datasets.map((d) => ({
    name: d.name,
    fields: d.fields,
  }));
  const [draft, update] = useState<Sketch | null>(() => reusedDraft);
  useEffect(() => {
    const stage = document.querySelector(".studio-stage");
    if (!stage) return;
    stage.classList.toggle("studio-stage-wide", !!draft);
    return () => stage.classList.remove("studio-stage-wide");
  }, [draft]);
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
  const [projectId, setProjectId] = useState<string | null>(null);
  const [localChat, setLocalChat] = useState(() => (restoreStored && history.state?.untlChat) || newVersionId());
  const chatProject = projectId || initialProject;
  const chat = useChat(chatProject ? "draft:" + chatProject : "new:" + localChat);
  const { messages: answers, asks, setAsks, last } = chat;
  const [opened, setOpened] = useState<ProjectVersion[]>([]);
  const projectRef = useRef<string | null>(null);
  // A draft has its own address from the moment it has a project id.
  useEffect(() => {
    if (!projectId && !initialProject) return;
    const id = projectId || initialProject;
    if (!id) return;
    if (location.hash.startsWith("#app/") || location.hash === "#create/" + id) return;
    history.replaceState(null, "", "#create/" + id);
    // Let the workspace know this is a work screen (rail folded, full width).
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }, [projectId, initialProject]);
  const initialOpened = useRef(false);
  useEffect(() => {
    if (initialProject && !restoredPlan && !initialOpened.current && !projectId && !draft) {
      initialOpened.current = true;
      void openTemplateKey("project-" + initialProject);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProject]);
  const lastProjectFile = useRef<string>("");
  const saveTimer = useRef<number | undefined>(undefined);
  const pendingSave = useRef<{
    file: string;
    message: string;
    author: "You" | "Nexus";
    built?: Sketch;
  } | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const ownerKey = owner || "local";
  const viewer = useRole() === "viewer";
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
      tables: file?.tables,
      functions: file?.functions,
      feeds: file?.feeds,
      actions: file?.actions,
    });
  };
  function savedPreviewVersion(file: string, n: number) {
    setDraftVersions(list => {
      const last = list.at(-1);
      if (!last || draftFileOf(last.sketch) !== file || last.projectVersion === n) return list;
      return [...list.slice(0, -1), { ...last, projectVersion: n }];
    });
  }
  const saveProjectFile = async (
    file: string,
    message: string,
    author: "You" | "Nexus",
    built?: Sketch,
  ) => {
    try {
      let id = projectRef.current;
      if (id) {
        try {
          const saved = await api<{ version: ProjectVersion }>("/api/projects/" + id + "/versions", {
            file,
            message: message || "Draft saved",
            author,
          });
          savedPreviewVersion(file, saved.version.n);
          if (built) chat.recordBuild(saved.version.n, built);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          id = null;
        }
      }
      if (!id) {
        const created = await api<{ project: { id: string }; version: ProjectVersion }>("/api/projects", {
          file,
          message: message || "Generated",
          author,
        });
        savedPreviewVersion(file, created.version.n);
        if (built) chat.recordBuild(created.version.n, built);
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
    saving.current = saveProjectFile(job.file, job.message, job.author, job.built).finally(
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
    built?: Sketch,
  ) => {
    if (file === lastProjectFile.current) return;
    pendingSave.current = { file, message, author, built };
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
      const created = await api<{ project: { id: string }; version: ProjectVersion }>("/api/projects", {
        file,
        message: "Created",
        author: "You",
      });
      savedPreviewVersion(file, created.version.n);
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
    if (restoredPlan) return restoredPlan.selection.filter((s) =>
      context.datasets.some((d) => d.id === s.id),
    );
    if (seed) return [{ id: seed, fields: [] }];
    if (again) return reuseSelection(again, context.datasets);
    return [];
  });
  const [pending, pick] = useState(selection);
  const planProject = useRef(initialProject);
  const hadPlan = useRef(false);
  useEffect(() => {
    if (!plan && !hadPlan.current) return;
    hadPlan.current = !!plan;
    if (!savePlan(planOwner, planProject.current, plan ? { plan, selection } : null)) {
      setPlanError("This browser could not save your plan. Keep this tab open until you build.");
    }
  }, [plan, selection, planOwner]);
  // The plan and attached sources are also kept on the server with the draft,
  // so reopening the app or reloading in another tab restores both.
  const persistPromise = useRef<Promise<void> | null>(null);
  async function saveDraftToServer(nextPlan: Plan | null, nextSelection: Selection[]) {
    const existing = projectRef.current ?? planProject.current;
    if (!nextPlan && !existing) return;
    const body = {
      plan: nextPlan,
      selection: nextSelection,
      ...(nextPlan ? { title: nextPlan.purpose.slice(0, 48) } : {}),
    };
    try {
      if (existing) {
        await api("/api/projects/" + encodeURIComponent(existing) + "/draft", body);
        planProject.current = existing;
      } else {
        const created = await api<{ project: { id: string } }>("/api/projects/draft", body);
        projectRef.current = created.project.id;
        planProject.current = created.project.id;
        setProjectId(created.project.id);
        window.dispatchEvent(new Event("untl:projects"));
      }
    } catch {
      // The browser copy above still holds the plan until the build saves it.
    }
  }
  useEffect(() => {
    if (!plan && !hadPlan.current && !projectRef.current) return;
    const timer = window.setTimeout(() => {
      const job = saveDraftToServer(plan, selection).finally(() => {
        if (persistPromise.current === job) persistPromise.current = null;
      });
      persistPromise.current = job;
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, selection, planOwner]);
  // Why this draft cannot be published here, shown inside the Publish panel.
  const [publishBlock, setPublishBlock] = useState("");
  const [contractRequest, setContractRequest] = useState(0);
  const [modal, open] = useState<
    "scope" | "publish" | "source" | "layout" | "stock" | null
  >(
    startModal ?? (followUp ? "stock" : seed ? "scope" : null),
  );
  type BrandImportState =
    | { phase: "loading"; label: string }
    | { phase: "ready"; result: BrandImportResult }
    | { phase: "error"; message: string }
    | null;
  const [brandImport, setBrandImport] = useState<BrandImportState>(null);
  const [brandApplying, setBrandApplying] = useState(false);
  const [homeMention, setHomeMention] = useState(0);
  const [brandApplyError, setBrandApplyError] = useState("");
  const [brandApplied, setBrandApplied] = useState("");
  const brandPdfInput = useRef<HTMLInputElement>(null);
  async function startBrandImport(body: Record<string, string>, label: string) {
    setBrandApplyError("");
    setBrandImport({ phase: "loading", label });
    try {
      const result = await api<BrandImportResult>("/api/brand/import", body);
      setBrandImport({ phase: "ready", result });
    } catch (e) {
      setBrandImport({ phase: "error", message: (e as Error).message });
    }
  }
  function brandFile(f: File | undefined) {
    if (!f) return;
    if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
      if (f.size > 2_500_000) {
        setBrandImport({ phase: "error", message: "Use a PDF under 2.5 MB." });
        return;
      }
      const reader = new FileReader();
      reader.onerror = () =>
        setBrandImport({
          phase: "error",
          message: "Could not read that PDF. Choose another file.",
        });
      reader.onload = () => {
        const data = String(reader.result);
        const pdf = data.includes(";base64,") ? data.split(";base64,")[1] : data;
        void startBrandImport({ pdf, filename: f.name }, `Reading ${f.name}…`);
      };
      reader.readAsDataURL(f);
      return;
    }
    if (f.type === "text/plain" || /\.(txt|md)$/i.test(f.name)) {
      const reader = new FileReader();
      reader.onerror = () =>
        setBrandImport({
          phase: "error",
          message: "Could not read that file. Choose another file.",
        });
      reader.onload = () =>
        void startBrandImport(
          { text: String(reader.result), filename: f.name },
          `Reading ${f.name}…`,
        );
      reader.readAsText(f);
      return;
    }
    setBrandImport({
      phase: "error",
      message: "Choose a PDF, a plain text file, or paste the guidelines.",
    });
  }
  async function applyBrand(brand: Brand) {
    setBrandApplying(true);
    setBrandApplyError("");
    try {
      await api("/api/brand", { ...brand, logo: brand.logo || null });
      const source = brandImport?.phase === "ready" ? brandImport.result.source : null;
      setBrandImport(null);
      setBrandApplied(
        source?.kind === "domain"
          ? `Brand applied from ${source.url ?? "your website"}. New apps use it; ask for a change to re-theme this app.`
          : "Brand applied. New apps use it; ask for a change to re-theme this app.",
      );
    } catch (e) {
      setBrandApplyError((e as Error).message);
    } finally {
      setBrandApplying(false);
    }
  }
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
          : defaultRunMs()),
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
  const [outdated, setOutdated] = useState(false);
  // Set while a translation runs from the More menu, so focus stays put.
  const translateReturn = useRef(false);
  useEffect(() => {
    if (!busy) translateReturn.current = false;
  }, [busy]);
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
    request: string;
    provider: string;
    step: BuildStage;
    startedAt: number;
    controller: AbortController;
    work?: AgentStep[];
  } | null>(null);
  const bundle = useBuildPreview(buildRun);
  const [done, setDone] = useState<{ label: string; ms: number } | null>(null);
  // Inline asks in the build chat, and what to run once one is answered.
  type BuildRequest = { text: string; nexus?: boolean; label?: string; upgrade?: boolean; skipDifferentApp?: boolean };
  type Replay =
    | { repair: boolean; request?: BuildRequest }
    | { publish: { deadline: number; access: Extract<AccessAnswer, { who: string }> } };
  const checkingData = useRef(false);
  const replays = useRef<Record<string, Replay>>({});
  // The answers the next build carries to the builder as notes.
  const asked = useRef<unknown[]>([]);
  // The intent read from the request before a new app is built, with its text.
  const intentRef = useRef<{ prompt: string; value: unknown } | null>(null);
  // A build waiting for a page change (new data in the context, a new model
  // config) before it can start again with fresh state.
  const [resume, setResume] = useState<{
    repair: boolean;
    request?: BuildRequest;
    datasetId?: string;
  } | null>(null);
  const pendingAccess = useRef<Extract<AccessAnswer, { who: string }> | null>(null);
  const pushAsk = (ask: Omit<Ask, "id" | "at">, replay?: Replay) => {
    const id = askId();
    if (replay) replays.current[id] = replay;
    const next = { ...ask, id, at: Date.now() } as Ask;
    setAsks((list) => addAsk(list, next));
    return id;
  };
  const [cancelled, setCancelled] = useState("");
  // A change request the server thinks is a new app: show the choice card.
  const [newAppCheck, setNewAppCheck] = useState<{
    title: string;
    prompt: string;
  } | null>(null);
  const [tab, setTab] = useState<ViewTab>("preview");
  const [device, setDevice] = useState<Device>("desktop");
  const [showApp, bumpApp] = useState(0);
  const [projectVersions, setProjectVersions] = useState<ProjectVersion[]>([]);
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
      buildController.current?.abort("detach");
      const current = autoRef.current;
      if (current.phase === "fixing") current.controller.abort();
    },
    [],
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const revisionRef = useRef<HTMLTextAreaElement>(null);
  const planInputRef = useRef<HTMLTextAreaElement>(null);
  const draftBoxRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (restoredPlan) {
      setModeState("plan");
      write(restoredPlan.plan.purpose);
      return;
    }
    const returning = draftReturn.current;
    if (reuse || seed || followUp || again || (history.state?.untlChat && !returning) || (initialProject && !returning) || autoBuild || startTemplate) return;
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
  const choose = () => {
    pick(selection);
    open("scope");
    fail("");
  };
  const scopeChip = selection.length
    ? plural(selection.length, "source") + " · " + plural(fieldCount, "field")
    : null;
  const clearBrandImport = () => {
    setBrandImport(null);
    setBrandApplyError("");
  };
  const brandChip: BrandChip | null = brandImport
    ? brandImport.phase === "loading"
      ? { phase: "loading", text: brandImport.label }
      : brandImport.phase === "error"
        ? {
            phase: "error",
            text: brandImport.message,
            onClear: clearBrandImport,
          }
        : {
            phase: "ready",
            text:
              brandImport.result.source.filename ||
              brandImport.result.source.url ||
              "Brand guide",
            onClear: brandApplying ? undefined : clearBrandImport,
          }
    : null;
  const brandInput = (
    <input
      ref={brandPdfInput}
      type="file"
      hidden
      accept="application/pdf,.pdf,text/plain,.txt,.md"
      onChange={(e) => {
        brandFile(e.target.files?.[0]);
        e.target.value = "";
      }}
    />
  );
  function insertPlanMention() {
    setPlanRequest((current) =>
      current && !/\s$/.test(current) ? current + " @" : current + "@",
    );
    requestAnimationFrame(() => {
      const el = planInputRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }
  // The model choice opens in place; only Manage keys goes to Settings,
  // and it keeps the typed request.
  const providerBtn = (
    <ModelMenu
      config={config}
      names={providers}
      enabled={!!context.enabled}
      keyed={keyedConfig ?? null}
      disabled={!!busy}
      onPick={applyConfig}
      onManage={() => configure(draft ? undefined : prompt)}
    />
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
  function start(
    s: Sketch,
    label = "Draft",
    keepPrevious = true,
    request?: string,
    projectVersion?: number,
  ) {
    stopAuto();
    setAiLimit(null);
    const id = newVersionId();
    remember(keepPrevious ? draft : null);
    reuseUntouched.current = false;
    clearFault();
    update(s);
    setDraftVersions((prev) =>
      [
        ...prev,
        { id, projectVersion, sketch: s, label, at: Date.now(), ...(request ? { request } : {}) },
      ].slice(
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
    bumpApp((n) => n + 1);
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
  // A saved project, opened from the business map: its newest file, with
  // versions saved back to the same project.
  async function openProject(id: string) {
    work("Opening app…");
    fail("");
    setLimit("");
    try {
      const saved = await api<{
        versions: ProjectVersion[];
        messages?: ProjectMessage[];
        plan?: unknown;
        selection?: unknown;
      }>("/api/projects/" + encodeURIComponent(id));
      const savedSelection = Array.isArray(saved.selection)
        ? (saved.selection as Selection[]).filter((s) => {
            if (!s || typeof s.id !== "string" || !Array.isArray(s.fields)) return false;
            const source = context.datasets.find((x) => x.id === s.id);
            return (
              !!source &&
              s.fields.length > 0 &&
              s.fields.every((f) => typeof f === "string" && source.fields.includes(f))
            );
          })
        : [];
      projectRef.current = id;
      planProject.current = id;
      setProjectId(id);
      const latest = saved.versions[saved.versions.length - 1];
      if (!latest) {
        // A draft started from a plan has no version yet: restore the plan.
        let restored: Plan | null = null;
        try {
          if (saved.plan) restored = parsePlan(saved.plan);
        } catch {
          restored = null;
        }
        if (!restored) throw Error("This app has no saved version yet.");
        setPlan(restored);
        setPlanRequest(restored.purpose);
        if (savedSelection.length) {
          select(savedSelection);
          pick(savedSelection);
        }
        return;
      }
      const version = await api<{ file: string }>(
        "/api/projects/" + encodeURIComponent(id) + "/versions/" + latest.n,
      );
      chat.addMessages(saved.messages);
      setOpened(saved.versions);
      const parsed = parseAppFile(version.file);
      const file = writeAppFile(parsed);
      lastProjectFile.current = file;
      if (savedSelection.length) {
        select(savedSelection);
        pick(savedSelection);
      }
      start(
        {
          title: parsed.title,
          html: parsed.html,
          server: parsed.server,
          steps: parsed.steps as StepDef[],
          aiLimit: parsed.aiLimit,
          assistant: parsed.assistant ?? undefined,
          embed: parsed.embed ?? undefined,
          file,
          model: "Saved app",
          tokens: 0,
        },
        "Opened",
        false,
        undefined,
        latest.n,
      );
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  async function openTemplateKey(key: string) {
    if (key.startsWith("project-")) {
      await openProject(key.slice(8));
      return;
    }
    if (key.startsWith("draft-")) {
      await openAgentDraft({ id: key.slice(6) });
      return;
    }
    if (key.startsWith("saved-")) {
      work("Opening skill…");
      fail("");
      try {
        const saved = await api<{
          title: string;
          html: string;
          server?: string;
          steps?: StepDef[];
          aiLimit?: number;
        }>("/api/skills/" + key.slice(6));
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
      return;
    }
    const t = templateByKey(key);
    if (!t) return;
    if (t.kind === "guided") {
      legacy();
      return;
    }
    if (t.kind === "starter") {
      // The server builds the starter as a draft project; open it here.
      if (busy) return;
      work("Opening " + t.title + "…");
      fail("");
      try {
        const r = await api<{ project: string }>("/api/templates/starter", {
          id: key.slice("starter-".length),
        });
        await openProject(r.project);
      } catch (e) {
        fail((e as Error).message || "Could not open this template. Try again.");
        work("");
      }
      return;
    }
    if (t.kind === "ai") {
      const s = aiApps[Number(key.slice(3))];
      if (!s || busy) return;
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
      return;
    }
    if (t.kind === "skill") {
      if (key === "stock") {
        open("stock");
        return;
      }
      const s = skills[Number(key.slice(6))];
      if (!s || busy) return;
      try {
        acceptSnapshot(preview(context, selection), selection);
        start({ ...s, model: "Built-in skill", tokens: 0 }, s.title);
      } catch (e) {
        fail((e as Error).message);
      }
      return;
    }
    if (t.kind === "ready") {
      const s = readyMade[Number(key.slice(6))];
      if (!s || busy) return;
      work("Opening ready-made app…");
      fail("");
      try {
        const html = await s.load();
        acceptSnapshot(preview(context, selection), selection);
        start(
          { title: s.title, html, model: "Ready-made skill", tokens: 0 },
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
    }
  }
  const templateOpened = useRef(false);
  useEffect(() => {
    if (startTemplate && !templateOpened.current) {
      templateOpened.current = true;
      void openTemplateKey(startTemplate);
    }
    if (autoBuild && prompt.trim()) void build();
    if (startTemplate || autoBuild || startModal) onStartUsed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Plan mode: one call turns the request into an editable plan. No code yet.
  async function requestPlan(text: string) {
    const clean = text.trim();
    // A failed or refused send puts the text back in the composer.
    const giveBack = () => setPlanInput((current) => (current.trim() ? current : clean));
    if (!clean || busy || planRun) {
      if (clean) giveBack();
      return;
    }
    const brandUrl = brandDomainFromPrompt(clean);
    if (brandUrl) {
      void startBrandImport({ url: brandUrl }, `Reading ${brandUrl}…`);
      return;
    }
    if (!context.enabled) {
      fail("Plan mode needs Nexus Auto on this workspace. Switch to Build now or add a model key.");
      giveBack();
      return;
    }
    setPlanError("");
    setCancelled("");
    setLimit("");
    fail("");
    const controller = new AbortController();
    planController.current = controller;
    setPlanRequest(clean);
    setPlan(null);
    setPlanRun({ controller, startedAt: Date.now() });
    work("Planning your app…");
    try {
      let chosen = selection;
      if (!chosen.some((s) => s.fields.length)) {
        const check = await optional<{
          ask: DataAskArgs | null;
          attach?: Selection[];
          matched?: string;
        }>("/api/builds/ask", { prompt: clean, selection });
        if (controller.signal.aborted) return;
        if (check.state === "ok" && check.data.attach?.length) {
          const attach = check.data.attach.filter((a) =>
            context.datasets.some((d) => d.id === a.id),
          );
          if (attach.length) {
            select(attach);
            pick(attach);
            chosen = attach;
          }
        }
      }
      // The intent step runs first, so the plan is written for the right
      // person and audience. A plan is editable, so its question is not asked
      // here; the build that follows reuses this intent.
      if (intentRef.current?.prompt !== clean) {
        const read = await optional<{ intent: unknown }>("/api/builder/intent", {
          prompt: clean,
          selection: chosen,
        });
        if (controller.signal.aborted) return;
        intentRef.current =
          read.state === "ok" && read.data.intent ? { prompt: clean, value: read.data.intent } : null;
      }
      const intent = intentRef.current?.prompt === clean ? intentRef.current.value : undefined;
      const reply = await api<{ plan: unknown; mobbin?: Inspiration }>("/api/builder/plan", {
        prompt: clean,
        selection: chosen,
        ...(intent ? { intent } : {}),
      });
      if (controller.signal.aborted) return;
      setPlan(parsePlan(reply.plan));
      setInspiration(reply.mobbin);
      setApprovedPlan(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      giveBack();
      const blocked = nexusLimit(e);
      if (blocked) setLimit(blocked.message);
      else
        setPlanError(
          plainReason(
            (e as Error).message,
            e instanceof ApiError ? e.status : 0,
          ),
        );
    } finally {
      if (planController.current === controller) {
        planController.current = null;
        setPlanRun(null);
        work("");
      }
    }
  }
  // Approve and build: the approved plan is sent as the contract.
  function approvePlan() {
    if (!plan || busy || planRun) return;
    if (planProblems(plan, planObjects).length) return;
    setPlanError("");
    setApprovedPlan(plan);
    void build(false, { text: planRequest.trim() || plan.purpose, nexus: true }, false, plan);
  }
  useEffect(() => {
    if (!chat.resume || busy || buildRun || (initialProject && !draft)) return;
    chat.setResume(undefined);
    void build(false, { text: chat.resume.request }, true, undefined, chat.resume);
  }, [chat.resume, busy, !!buildRun, !!draft]);

  async function build(
    repair = false,
    request?: BuildRequest,
    skipAsk = false,
    approved?: Plan,
    reconnect?: PendingBuild,
  ) {
    // Never send a compiled project to the single-page editor, even if
    // Nexus was disabled after this project was created.
    const projectEdit = draft && (isProject(draft.html) || request?.upgrade);
    if (projectEdit && !context.enabled) {
      fail("Project edits need Nexus Auto. You can still edit the files in Code.");
      return;
    }
    const viaAgent = !!reconnect || context.enabled && (!!approved || !!projectEdit ||
      (!draft && config.provider === "nexus" && !(components && selection.length > 0)));
    const viaNexus =
      viaAgent ||
      (repair && context.enabled) ||
      (!!request?.nexus && context.enabled);
    const text = (
      request?.text ?? (repair ? fault : draft ? revision : prompt)
    ).trim();
    if (!text || busy) return;
    if (!repair && !reconnect) {
      const brandUrl = brandDomainFromPrompt(text);
      if (brandUrl) {
        void startBrandImport({ url: brandUrl }, `Reading ${brandUrl}…`);
        return;
      }
    }
    // The composer clears as soon as the message is sent. A failed send puts
    // the text back so nothing is lost.
    const submitted = !request && !repair && draft && revision === text ? revision : null;
    if (submitted !== null) edit("");
    const planForBuild = approved ?? (draft ? undefined : approvedPlan ?? undefined);
    // A new app whose request names data the map does not hold asks for it
    // in the chat first. A server without the check builds as before.
    if (!draft && !repair && !skipAsk && !planForBuild && !selection.some((s) => s.fields.length)) {
      // Two submissions can arrive before React commits the busy state.
      // Only one response may open a card or carry this build on.
      if (checkingData.current) return;
      checkingData.current = true;
      work("Checking your request…");
      const check = await optional<{
        ask: (DataAskArgs | ApiAskArgs) | null;
        attach?: Selection[];
        matched?: string;
      }>("/api/builds/ask", { prompt: text, selection });
      checkingData.current = false;
      work("");
      if (check.state === "ok" && check.data.ask) {
        const ask = check.data.ask;
        if (ask.kind === "api") {
          pushAsk({ tool: "ask_api", request: text, args: ask as ApiAskArgs }, { repair, request });
        } else {
          pushAsk({ tool: "ask_data", request: text, args: ask as DataAskArgs }, { repair, request });
        }
        return;
      }
      if (check.state === "ok" && check.data.attach?.length) {
        const attach = check.data.attach.filter((a) =>
          context.datasets.some((d) => d.id === a.id),
        );
        if (attach.length) {
          select(attach);
          pick(attach);
          asked.current = [{ kind: "data", via: "list", name: check.data.matched ?? "" }];
          setResume({ repair, request, datasetId: attach[0].id });
          return;
        }
      }
    }
    // The intent step: one fast call reads the request into who, the job,
    // audience, data and end condition. When something essential is missing
    // the chat asks one short question in a card.
    const answeredIntent = skipAsk && asks.some(a => a.tool === "ask_intent" && a.result);
    if (!reconnect && !answeredIntent && !draft && !repair && viaAgent && context.enabled && intentRef.current?.prompt !== text) {
      work("Reading your request…");
      const read = await optional<{
        intent: unknown;
        question?: string | null;
      }>("/api/builder/intent", { prompt: text, selection });
      work("");
      if (read.state === "ok" && read.data.intent) {
        intentRef.current = { prompt: text, value: read.data.intent };
        if (read.data.question) {
          const info = read.data.intent as { who?: string; job?: string };
          pushAsk(
            {
              tool: "ask_intent",
              request: text,
              args: {
                question: read.data.question,
                ...(info.who ? { who: info.who } : {}),
                ...(info.job ? { job: info.job } : {}),
              },
            },
            { repair, request },
          );
          return;
        }
      }
    }
    if (!viaNexus && needsKey) {
      pushAsk(
        {
          tool: "ask_key",
          request: text,
          args: {
            reason:
              config.provider === "nexus"
                ? "Nexus Auto is not on for this workspace. Add your own model key to build this; your request is kept."
                : `${active} needs a model ID and an API key to build this. Your request is kept.`,
            provider: config.provider === "nexus" ? "anthropic" : config.provider,
            model: config.model,
            providers: Object.entries(providers)
              .filter(([id]) => id !== "nexus")
              .map(([id, name]) => ({
                id,
                name,
                example: models[id as keyof typeof models]?.example,
              })),
            nexus: !!context.enabled,
          },
        },
        { repair, request },
      );
      return;
    }
    const label =
      request?.label ??
      (repair
        ? "Fixing the error"
        : request?.upgrade
          ? "Upgrading your app"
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
    const submittedRevision = (!request || request.upgrade) && !repair ? revision : null;
    buildController.current = controller;
    setDone(null);
    setCancelled("");
    setBuildRun({
      label,
      request: request?.label
        ? request.label.replace(/^Translating/, "Translate")
        : repair
          ? ""
          : text,
      provider: providerName,
      step: "sending",
      startedAt: reconnect?.startedAt ?? Date.now(),
      controller,
      ...(viaAgent ? { work: reconnect?.steps ?? [] } : {}),
    });
    work(label + "…");
    fail("");
    setLimit("");
    setNewAppCheck(null);
    try {
      if (!reconnect) await flushSaves();
      const snap = preview(context, selection);
      if (viaAgent) {
        const built = await buildProject(
          repair ? "Fix the error shown when the app ran." : text,
          controller,
          repair ? text : undefined,
          (steps) =>
            setBuildRun((run) =>
              run && run.controller === controller
                ? { ...run, work: steps }
                : run,
            ),
          planForBuild,
          reconnect,
          request?.skipDifferentApp,
        );
        if (built.check) {
          setNewAppCheck({
            title: draft?.title.trim() || built.check.title.trim() || "this app",
            prompt: built.check.suggestedPrompt,
          });
          return;
        }
        if (!built.sketch) {
          if (submitted !== null) edit((current) => (current.trim() ? current : submitted));
          return;
        }
        const sketch = built.sketch;
        setPlan(null);
        setApprovedPlan(null);
        setPlanRequest("");
        setPlanError("");
        acceptSnapshot(snap, selection);
        setTab("preview");
        const verb = repair ? "Fixed" : draft ? "Revised" : "Built";
        const versionId = start(
          sketch,
          request?.label
            ? request.label.replace(/^Translating/, "Translated")
            : verb,
          true,
          repair
            ? undefined
            : request?.label
              ? request.label.replace(/^Translating/, "Translate")
              : text,
          built.version,
        );
        // The app runs once in the preview. If it fails, the builder gets the
        // error and fixes it, one time.
        if (!repair && isProject(sketch.html))
          applyAuto({
            phase: "checking",
            token: "project",
            versionId,
            first: sketch,
            firstVersionId: versionId,
            seq: autoSeq.current,
            viaNexus: true,
          });
        edit((current) =>
          submittedRevision !== null && current === submittedRevision
            ? ""
            : current,
        );
        return;
      }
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
      track("app_generated", {
        duration_ms: ms ?? 0,
        model: response.receipt?.model ?? "",
        revision: !!draft,
        repair: !!repair,
      });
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
      // After a build the person sees the running app, whatever tab was open.
      setTab("preview");
      const versionId = start(
        sketch,
        versionLabel,
        true,
        repair
          ? undefined
          : request?.label
            ? request.label.replace(/^Translating/, "Translate")
            : text,
      );
      if (!structured && !repair) {
        const message = (
          submittedRevision ||
          (draft ? revision : prompt) ||
          ""
        ).trim();
        const file =
          typeof response.file === "string" && response.file
            ? response.file
            : draftFileOf(sketch);
        void recordVersion(file, message || "Generated", "Nexus", sketch);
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
      if (submitted !== null) edit((current) => (current.trim() ? current : submitted));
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
        const refused = e instanceof ApiError && e.code === "request_refused";
        if (blocked) setLimit(blocked.message);
        else if (refused) fail((e as Error).message);
        else
          // The failed step is a card in the chat: the reason in plain words
          // and one button to run the same step again.
          pushAsk(
            {
              tool: "ask_retry",
              args: {
                reason: plainReason(
                  (e as Error).message,
                  e instanceof ApiError ? e.status : 0,
                ),
                request: text,
                repair,
              },
            },
            { repair, request },
          );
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
  // One turn of the project builder. The server saves the version, so the draft
  // only has to remember which file is already saved.
  async function buildProject(
    prompt: string,
    controller: AbortController,
    fault: string | undefined,
    onSteps: (steps: AgentStep[]) => void,
    plan?: Plan,
    reconnect?: PendingBuild,
    skipDifferentApp = false,
  ): Promise<{
    sketch?: Sketch;
    version?: number;
    check?: { kind: "new_app"; suggestedPrompt: string; title: string };
  }> {
    const file = draft ? draftFileOf(draft) : "";
    // flushSaves can cancel the debounce before a new template or a recent
    // edit has reached the server. The builder reads the saved version.
    if (!reconnect && draft && saving.current)
      throw Error("Wait for your draft to save, then try again.");
    if (!reconnect && draft && projectRef.current && file !== lastProjectFile.current) {
      recordVersion(file, "Draft saved");
      await flushSaves();
      if (file !== lastProjectFile.current)
        throw Error("Wait for your draft to save, then try again.");
    }
    if (!draft) {
      if (persistPromise.current) await persistPromise.current;
      if (plan && !projectRef.current) await saveDraftToServer(plan, selection);
    }
    const project = draft
      ? (projectRef.current ?? (await ensureProject(file)))
      : (projectRef.current ?? null);
    if (draft && !project)
      throw Error("Your app could not be saved. Check your connection and try again.");
    const notes = asked.current;
    asked.current = [];
    const intent =
      intentRef.current?.prompt === prompt ? intentRef.current.value : undefined;
    intentRef.current = null;
    const startedAt = reconnect?.startedAt ?? Date.now();
    const built = await runAgentBuild(
      {
        prompt,
        selection,
        project,
        fault,
        asked: notes,
        intent,
        ...(plan ? { plan, mobbinTicket: inspiration?.ticket } : {}),
        ...(skipDifferentApp ? { skipDifferentApp: true } : {}),
      },
      controller.signal,
      onSteps,
      { resume: reconnect, checkpoint: cursor => chat.setRun({ ...cursor, request: prompt, startedAt }) },
    ).finally(() => chat.setRun(undefined));
    if (built.check) return { check: built.check };
    projectRef.current = built.project;
    setProjectId(built.project);
    const made = built.sketch;
    if (!made) {
      if (built.message) chat.addMessages([built.message]);
      else if (built.answer) chat.addMessages([{ id: -Date.now(), question: prompt, answer: built.answer, at: Date.now() }]);
      return {};
    }
    chat.recordBuild(built.version, made);
    // The project GET may already include the run that finished during reload.
    if (reconnect && built.version && (opened.at(-1)?.n ?? 0) >= built.version) return {};
    const sketch: Sketch = {
      ...made,
      ...(draft?.agentDraftId ? { agentDraftId: draft.agentDraftId } : {}),
      server: checkServer(made.server || draft?.server || ""),
      ...(draft?.embed ? { embed: draft.embed } : {}),
    };
    if (sketch.server === (made.server ?? "") && !draft?.embed)
      lastProjectFile.current = draftFileOf(sketch);
    return { sketch, version: built.version };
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
      if (a.token === "project") {
        const fixed = await buildProject(
          "Fix the error shown when the app ran.",
          controller,
          failure.info,
          () => {},
        );
        if (autoSeq.current !== a.seq) return;
        if (!fixed.sketch) {
          finalFailure(a.versionId, failure, a.seq);
          return;
        }
        const sketch = fixed.sketch;
        const repairedId = start(sketch, "Fixed", true, undefined, fixed.version);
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
          repairReceipt: sketch.receipt,
          repairMs: sketch.receipt?.ms ?? Date.now() - startedAt,
        });
        return;
      }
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
  // Who can open the app. Assigned keeps its own per-person plan in access.
  const [shareScope, setShareScope] = useState<ShareScope>(() =>
    againPlan || again?.accessPlan
      ? "assigned"
      : again?.shareWith === "workspace"
        ? "workspace"
        : "anyone",
  );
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
        Array.from("Ask " + (draft.title.trim() || "this app"))
          .slice(0, 60)
          .join(""),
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
  const assignedShare = shareScope === "assigned" || !!stock;
  const workspaceShare = shareScope === "workspace" && !stock;
  const customDomain = hasData && assignedShare && !!access.plan && site;
  const address = site ? siteOrigin(embedHost) : hostOrigin(embedHost);
  const extrasShown =
    !stock && !(hasData && assignedShare) && !site && !workspaceShare;
  const launchSites = embedChoiceOf(sites, context.runtime === "aws");
  const askChoice: Assistant | null = askOn
    ? {
        name: Array.from(
          askName.trim() || "Ask " + (draft?.title.trim() || "this app"),
        )
          .slice(0, 60)
          .join(""),
        instruction: askInstruction.trim(),
        ...(draft?.assistant?.suggestions?.length
          ? { suggestions: draft.assistant.suggestions }
          : {}),
        actions: draft?.assistant?.actions === true,
      }
    : null;
  const canLaunch =
    (workspaceShare
      ? true
      : !hasData ||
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
  async function finishLaunch(app: AppRun) {
    // Copy the guest link while the click that published is still fresh,
    // and open the app's Share panel with it.
    const link =
      app.token && !app.accessPlan
        ? (app.shareWith ? location.origin : app.guestOrigin || location.origin).replace(
            /\/+$/,
            "",
          ) +
          "/a/" +
          app.token
        : "";
    const copied = link ? await copyText(link) : false;
    markPublished(app.id, copied);
    if (projectRef.current) await clearPreview(workspaceId, projectRef.current);
    await chat.publish(app.id);
    clearSavedDraft();
    launch(app);
  }
  async function publish(
    preview: boolean | "owner" = false,
    inline?: { deadline: number; access: Extract<AccessAnswer, { who: string }> },
  ) {
    // "owner" publishes a private preview only the workspace's owners can open.
    const privateShare = preview === "owner";
    if (inline && draft && !busy && !canLaunch) {
      // The full panel says what is missing before this can go live.
      openPublish();
      return;
    }
    if (!draft || busy || !(privateShare || canLaunch)) return;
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
        if (assignedShare && access.plan) {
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
      const extrasFor = !privateShare && extrasShown;
      const file = draftFileOf(
        draft,
        draft.steps?.length && location.hostname !== "demo.untl.fyi"
          ? chosenAiLimit
          : undefined,
        {
          assistant: extrasFor ? askChoice : null,
          embed:
            extrasFor && launchSites.origins.length
              ? { origins: launchSites.origins }
              : null,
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
        embedOrigin:
          !privateShare && hasData && assignedShare && access.plan && embedHost
            ? address
            : undefined,
        customDomain: privateShare ? undefined : customDomain || undefined,
        accessPlan:
          !privateShare && hasData && assignedShare
            ? (access.plan ?? undefined)
            : undefined,
        ...(privateShare
          ? { shareWith: "owner" as const }
          : workspaceShare
            ? { shareWith: "workspace" as const }
            : {}),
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
        ...(extrasFor && askChoice ? { assistant: askChoice } : {}),
        ...(extrasFor && launchSites.origins.length
          ? { embed: { origins: launchSites.origins } }
          : {}),
        deadline: inline?.deadline ?? parseLocalInput(deadline),
        ...(draft.agentDraftId ? { draftId: draft.agentDraftId } : {}),
      };
      if ((preview && !privateShare) || requiresTest) {
        test(candidate);
        return;
      }
      const launched = await api<AppRun>("/api/apps", candidate);
      if (inline) await applyAccess(launched, inline.access);
      finishLaunch(launched);
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        Object.keys(versions).length
      )
        setOutdated(true);
      if (inline)
        pushAsk(
          {
            tool: "ask_retry",
            args: {
              reason: plainReason((e as Error).message, e instanceof ApiError ? e.status : 0),
              request: "Publish",
            },
          },
          { publish: inline },
        );
      else fail((e as Error).message);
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
  const shownVersion = draftVersions[viewingOlder ? viewing! : latestVersion];
  const previewStore = useDraftPreview(workspaceId, draft ? projectId : null,
    shownVersion?.projectVersion ?? shownVersion?.id, frame);
  const previewTables = shown && draftPreview(shown);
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
  // The editor opens as soon as the first build starts and stays for the draft.
  const waitingAsk = asks.some((a) => !a.result) || !!resume;
  const editorOpen =
    isEditorOpen(draft, buildRun) || waitingAsk || !!plan || !!planRun;
  const skill = useSkillActions(draft, refresh);
  const codeGuard = useCodeGuard();
  const codePreview = (parsed: AppFile) => (
    <Frame
      key={writeAppFile(parsed)}
      html={writeAppFile(parsed)}
      scope={snapshot}
      server={parsed.server.trim().length > 0}
      preview={
        parsed.tables || parsed.functions
          ? {
              tables: parsed.tables,
              functions: parsed.functions as PreviewTables["functions"],
            }
          : undefined
      }
      records={
        usesRecords(parsed.html, parsed.steps) || parsed.feeds?.length
          ? {
              mode: "preview",
              steps: parsed.steps as StepDef[],
              preview: (body) => api("/api/steps/preview", body),
              ...previewHands(parsed),
            }
          : undefined
      }
    />
  );
  useEffect(() => {
    if (tab !== "history" || !projectId) return;
    let live = true;
    api<{ versions: ProjectVersion[] }>("/api/projects/" + projectId)
      .then((r) => live && setProjectVersions(r.versions))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [tab, projectId, draftVersions.length]);
  function applyFile(parsed: AppFile, label: string, source?: VersionSource, version?: number) {
    if (!draft) return;
    const canonical = writeAppFile(parsed);
    lastProjectFile.current = canonical;
    start(
      {
        ...draft,
        title: parsed.title,
        html: parsed.html,
        server: parsed.server,
        steps: parsed.steps as StepDef[],
        aiLimit: parsed.aiLimit,
        assistant: parsed.assistant ?? undefined,
        embed: parsed.embed ?? undefined,
        file: canonical,
        model: source ? "Restored" : "Code edit",
        tokens: 0,
        // A version of a project brings back what the builder said about it.
        ...(source
          ? {
              receipt: undefined,
              plan: source.plan,
              needs: source.needs,
              cannot: source.cannot,
            }
          : {}),
      },
      label || "Code edit",
      true,
      undefined,
      version,
    );
  }
  async function restoreProject(n: number) {
    if (!projectId || busy) return;
    work("Restoring…");
    fail("");
    try {
      const reply = await api<{ version: ProjectVersion }>(
        "/api/projects/" + projectId + "/restore",
        { n },
      );
      const file = await api<{ file: string; source?: VersionSource | null }>(
        "/api/projects/" + projectId + "/versions/" + reply.version.n,
      );
      applyFile(
        parseAppFile(file.file),
        "Restored version " + n,
        file.source ?? undefined,
        reply.version.n,
      );
      setTab("preview");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  // The Access choices from the inline card, applied to the app just made:
  // the row rule, the deal end and, on a subdomain, who signs in.
  async function applyAccess(app: AppRun, a: Extract<AccessAnswer, { who: string }>) {
    const id = encodeURIComponent(app.id);
    if (a.rule)
      await optional(`/api/apps/${id}/rows`, {
        rule: a.rule.kind === "all" ? { kind: "all", confirm: true } : a.rule,
      });
    if (a.until.kind === "deal") await optional(`/api/apps/${id}/end`, { kind: "deal" });
    const plan =
      a.who === "domain" && a.domain
        ? { mode: "domain", domain: a.domain }
        : a.who === "people" && a.emails?.length
          ? { mode: "emails", emails: a.emails }
          : null;
    if (plan && app.site?.host)
      await optional(`/api/apps/${id}/domain`, {
        method: "signin",
        hostname: app.site.host,
        signIn: plan,
      });
  }
  function answerAsk(id: string, result: AskAnswer) {
    setAsks((list) => list.map((a) => (a.id === id ? ({ ...a, result } as Ask) : a)));
    const card = asks.find(a => a.id === id);
    const prior = asks.slice(0, asks.findIndex(a => a.id === id)).reverse().find(a => a.request);
    const text = card?.request ?? (card?.tool === "ask_retry" ? card.args.request : prior?.request);
    const replay = replays.current[id] ?? (text && text !== "Publish"
      ? { repair: false, request: { text } } : undefined);
    delete replays.current[id];
    const again = () => {
      if (!replay) return;
      if ("publish" in replay) void publish(false, replay.publish);
      else setResume({ repair: replay.repair, request: replay.request });
    };
    // Answered cards with nothing left to do fold away on the start screen.
    const closeIfIdle = () => {
      if (!draft) setAsks([]);
    };
    switch (result.kind) {
      case "data": {
        if (result.via === "skip") return again();
        asked.current = [{ kind: "data", via: result.via, name: result.name }];
        if (result.datasetId && replay && !("publish" in replay)) {
          const datasetId = result.datasetId;
          void refresh().finally(() =>
            setResume({ repair: replay.repair, request: replay.request, datasetId }),
          );
          return;
        }
        return again();
      }
      case "api": {
        if ("cancel" in result) return closeIfIdle();
        asked.current = [
          {
            kind: "api",
            via: "http",
            name: result.name,
            endpoint: result.endpoint,
            method: result.method,
            path: result.path,
            params: result.params,
          },
        ];
        return again();
      }
      case "key":
        if ("cancel" in result) return closeIfIdle();
        applyConfig(
          "nexus" in result
            ? { provider: "nexus", model: "", key: "" }
            : ({ provider: result.provider, model: result.model, key: result.key } as ProviderConfig),
        );
        return again();
      case "retry":
        if (result.again && !replay && text === "Publish") return openPublish();
        return result.again ? again() : closeIfIdle();
      case "intent": {
        if ("skip" in result) return again();
        asked.current = [...asked.current, { kind: "intent", answer: result.answer }];
        return again();
      }
      case "access": {
        if ("cancel" in result) return;
        pendingAccess.current = result;
        const lines = [
          whoLine(result),
          ...(result.rows ? [ruleLine(result.rule, result.who)] : []),
          untilLine(result),
        ];
        if (result.who !== "link")
          lines.push("You set who signs in on Access, which opens with the link right after publishing.");
        pushAsk({ tool: "ask_publish", args: { title: draft?.title.trim() || "this app", lines } });
        return;
      }
      case "publish": {
        const access = pendingAccess.current;
        if (!result.confirmed || !access) return;
        void publish(false, { deadline: access.until.at, access });
        return;
      }
    }
  }
  // Carry a build on once the page has what it waited for: a refreshed list
  // of data, the new selection, or a new model config.
  useEffect(() => {
    if (!resume || busy || buildRun) return;
    if (resume.datasetId) {
      const d = context.datasets.find((x) => x.id === resume.datasetId);
      if (!d) return;
      if (!selection.some((x) => x.id === d.id && x.fields.length)) {
        const chosen = [{ id: d.id, fields: d.fields }];
        select(chosen);
        pick(chosen);
        try {
          acceptSnapshot(preview(context, chosen), chosen);
        } catch {
          // The preview fills on the next build.
        }
        return;
      }
    }
    const next = resume;
    setResume(null);
    void build(next.repair, next.request, true);
    // build reads the current render's state on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, busy, buildRun, context, selection]);
  function openPublish() {
    if (modal === "publish") {
      open(null);
      return;
    }
    if (!draft) return;
    fail("");
    try {
      if (againPlan && !launchSelection.length)
        throw Error(
          "The assigned data for this app is missing from this workspace. Attach data again before publishing.",
        );
      if (stock) {
        if (context.runtime !== "aws")
          throw Error(
            "Stock count needs the hosted Untl server. Build a custom app instead.",
          );
        if (draft.server?.trim() !== stockServer)
          throw Error("Open Stock count again to restore its server action.");
        stockRows(stock, snapshot);
      }
      const spec = unpackSpec(draft.html);
      if (spec) {
        bindSpec(spec, snapshot);
        if (spec.blocks.includes("review") && context.runtime !== "aws")
          throw Error(
            "Review layouts need the hosted Untl server. Build a custom app instead.",
          );
      } else if (draft.server?.trim() && context.runtime !== "aws")
        throw Error(
          "This app saves through a server step that only runs on hosted Untl. Ask for a version that works in the browser, or publish it from hosted Untl.",
        );
    } catch (e) {
      // Open the panel anyway so the reason is seen where Publish was pressed.
      setPublishBlock((e as Error).message);
      open("publish");
      return;
    }
    setPublishBlock("");
    if (!again) editAccess(assignedShare ? access.plan : null, true);
    confirmPublic(false);
    open("publish");
  }
  function discardDraft() {
    if (projectRef.current) void clearPreview(workspaceId, projectRef.current);
    stopAuto();
    chat.reset();
    setLocalChat(newVersionId());
    setOpened([]);
    projectRef.current = null;
    setProjectId(null);
    history.replaceState(null, "", "#create");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    update(null);
    fail("");
    setDone(null);
    setCancelled("");
    setDraftVersions([]);
    setViewing(null);
    remember(null);
    setTab("preview");
    if (!reuseUntouched.current) clearStoredDraft(ownerKey);
    reuseUntouched.current = false;
  }
  function undoChange() {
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
  }
  const turns: Turn[] = useMemo(() => {
    // Older files are available through History. Only the opened file and
    // subsequent local edits can be previewed directly from this draft.
    const savedTurns = opened.map((v): Turn => ({
      id: "saved-" + v.id,
      at: v.at,
      version: v.n,
      historyOnly: true,
      request: v.author === "Nexus" ? v.message : undefined,
      answer: v.said?.summary ?? (v.author === "Nexus" ? "Built the app." : versionAnswer(v.message)),
      markdown: v.said?.answer,
      plan: v.said?.plan,
      needs: v.said?.needs,
      cannot: v.said?.cannot,
      meta: v.author,
      ...(last?.version === v.n ? last : {}),
    }));
    const versionTurns = draftVersions.map((v, i) => {
      if (v.label === "Opened" && savedTurns.length)
        return { ...savedTurns.pop()!, id: v.id, historyOnly: false };
      const prev = draftVersions[i - 1];
      const s = v.sketch;
      const turn: Turn = {
        id: v.id,
        request: v.request,
        answer: (byBuilder(v.label) && s.summary) || versionAnswer(v.label),
        markdown: s.answer || undefined,
        work: byBuilder(v.label) ? s.work : undefined,
        workMs: s.receipt?.ms,
        detail: prev ? describeChanges(prev.sketch, s)[0] : undefined,
        version: (opened.at(-1)?.n ?? 1) + i,
        at: v.at,
        // Quiet line: model, tokens, seconds. Cost lives in Evidence and charges.
        meta: s.receipt
          ? receiptLine({ ...s.receipt, costUsd: undefined })
          : s.tokens
            ? `${s.model} · ${plural(s.tokens, "token")}`
            : s.model,
        plan: s.plan,
        needs: s.needs,
        cannot: s.cannot,
      };
      return turn;
    });
    return mergeChat<Turn>(savedTurns, versionTurns, answers.map(messageTurn));
  }, [draftVersions, answers, last, opened]);
  const themes = ["forest", "ink", "cobalt"] as const;
  const draftMore: MenuItem[] = draft
    ? [
        ...(before
          ? [
              {
                label: "Undo last change",
                icon: RotateCcw,
                disabled: !!busy,
                onSelect: undoChange,
              },
            ]
          : []),
        ...(stock
          ? [{ label: "Map inventory", icon: Database, onSelect: () => open("stock") }]
          : [{ label: "Attach data", icon: Database, disabled: !!busy, onSelect: choose }]),
        {
          label: "Paste HTML or a skill file",
          icon: Braces,
          disabled: !!busy || viewingOlder,
          onSelect: () => {
            setCode(draft.html);
            setServerCode(draft.server ?? "");
            open("source");
          },
        },
        ...(layout
          ? [
              { heading: "Theme" },
              ...themes.map((theme) => ({
                label:
                  theme[0].toUpperCase() +
                  theme.slice(1) +
                  (layout.theme === theme ? " (current)" : ""),
                icon: layout.theme === theme ? Check : Palette,
                disabled: !!busy || layout.theme === theme,
                onSelect: () => {
                  const next = parseSpec({ ...layout, theme });
                  start(
                    { ...draft, html: packSpec(next), model: "Local edit", tokens: 0 },
                    "Theme change",
                  );
                },
              })),
            ]
          : []),
        ...(context.enabled && !stock
          ? [
              { heading: "Translate" },
              ...translateLanguages.map((language) => ({
                label: "Translate to " + language,
                icon: Languages,
                disabled: !!busy,
                onSelect: () => {
                  translateReturn.current = true;
                  void build(false, {
                    text: `Translate every visible label, button, placeholder and message to ${language}; keep the code, ids, data keys and behaviour unchanged.`,
                    nexus: true,
                    label: `Translating to ${language}`,
                  });
                },
              })),
            ]
          : []),
        { heading: "Keep" },
        ...skill.items,
        {
          label: "Discard draft",
          icon: Trash2,
          danger: true,
          disabled: !!busy,
          onSelect: discardDraft,
        },
      ]
    : [];
  const publishHint =
    hasData && !access.plan && stock
      ? "Choose who counts each item under Who can open it."
      : assignedShare && access.plan && !access.valid
        ? "Finish choosing people under Who can open it."
        : extrasShown && launchSites.invalid
          ? "Fix the website address under Allowed websites."
          : "";
  const fixLabel = context.enabled
    ? "Fix with Nexus"
    : needsKey
      ? "Add API key"
      : `Repair with ${active}`;
  const draftEditor = !editorOpen ? null : (
    <EditorShell
      label="App editor"
      back={() => {
        if (isCodeTab(tab) && !codeGuard.leave()) return;
        location.hash = "apps";
      }}
      backLabel="All apps"
      title={draft ? shown.title : "New app"}
      titleRef={titleRef}
      onTitle={
        draft && !viewingOlder
          ? (value) => {
              if (autoBusy) stopAuto();
              update({ ...draft, title: value });
              setDone(null);
              setCancelled("");
            }
          : undefined
      }
      titleReadOnly={!draft || viewingOlder}
      state={
        draft
          ? "Draft"
          : buildRun
            ? "Building"
            : planRun
              ? "Planning"
              : plan
                ? "Plan ready"
                : "Waiting for you"
      }
      tone={draft ? "draft" : plan || planRun || buildRun ? "busy" : "draft"}
      contract={
        draft ? (
        <DraftContract
          reads={selection
            .filter((x) => x.fields.length)
            .map((x) => ({
              name: context.datasets.find((d) => d.id === x.id)?.name ?? "A source",
              fields: x.fields,
            }))}
          {...(() => {
            try {
              const parts = draft?.file ? parseAppFile(draft.file) : null;
              return {
                tables: Object.keys(parts?.tables ?? {}),
                functions: Object.entries(parts?.functions ?? {}).map(([name, f]) => ({
                  name,
                  writes: ((f as { writes?: unknown })?.writes as string[] | undefined) ?? [],
                  ownerOnly: (f as { owner?: unknown; ownerOnly?: unknown })?.ownerOnly === true,
                })),
                writeActions: (parts?.actions ?? []).map((a) =>
                  typeof a === "string" ? a : String((a as { label?: string; tool?: string })?.label ?? (a as { tool?: string })?.tool ?? ""),
                ),
              };
            } catch {
              return { tables: [], functions: [], writeActions: [] };
            }
          })()}
          server={!!draft?.server?.trim()}
          steps={(draft?.steps ?? []).map((x) => ({ name: x.name, label: x.label }))}
          aiLimit={chosenAiLimit}
          ends={(() => {
            const t = parseLocalInput(deadline);
            return Number.isFinite(t) ? t : null;
          })()}
          version={draftVersions.length}
        />
        ) : undefined
      }
      tabs={
        draft ? [{ id: "preview" }, { id: "split" }, { id: "code" }, { id: "history" }] : buildRun ? [{ id: "preview" }] : []
      }
      tab={tab}
      onTab={(t) => {
        if (isCodeTab(tab) && !isCodeTab(t) && !codeGuard.leave()) return;
        setTab(t);
        if (t !== "preview") setViewing(null);
      }}
      device={device}
      onDevice={setDevice}
      plan={!draft && !buildRun && !!(plan || planRun)}
      contractRequest={contractRequest}
      onReload={() => reset((x) => x + 1)}
      previewData={draft && previewStore.ready ? {
        saved: previewStore.available,
        reset: async () => {
          await previewStore.reset();
          reset(x => x + 1);
        },
      } : undefined}
      chatEnabled={!stock || waitingAsk}
      initialPane={draft || plan || planRun ? "app" : "chat"}
      showApp={showApp}
      more={draft ? <MoreMenu items={draftMore} disabled={!draft} /> : null}
      primary={
        !draft ? null : (
        <div className="ed-publish">
          <button
            type="button"
            className="u-primary ed-primary"
            aria-expanded={modal === "publish"}
            title={
              viewer
                ? VIEWER_NOTE
                : fault
                ? "Fix the app error first"
                : viewingOlder
                  ? "Restore this version or go back to the latest first"
                  : undefined
            }
            onClick={openPublish}
            disabled={
              viewer ||
              !draft ||
              !draft.title.trim() ||
              (!!busy && modal !== "publish") ||
              !!fault ||
              viewingOlder ||
              autoBusy
            }
          >
            Publish
          </button>
          {modal === "publish" && draft && (
            <PublishPanel
              onClose={() => open(null)}
              title={draft.title.trim() || "this app"}
              canDo={
                (hasServer(draft) || (draft.steps?.length ?? 0) > 0
                  ? "Saves answers to its own tables."
                  : "Runs in this browser.") +
                " " +
                (launchSelection.length === 0
                  ? "Reads nothing from your map."
                  : `Reads ${launchSelection.length} ${launchSelection.length === 1 ? "list" : "lists"} from your map.`)
              }
              onDetails={() => {
                open(null);
                setContractRequest((n) => n + 1);
              }}
              hosted={context.runtime === "aws"}
              assigned={assignedShare && hasData && !!access.plan}
              share={
                stock
                  ? "assigned"
                  : workspaceShare
                    ? "workspace"
                    : assignedShare
                      ? "assigned"
                      : "anyone"
              }
              deadline={deadline}
              onDeadline={until}
              consent={
                context.runtime === "aws" &&
                hasData &&
                !assignedShare &&
                !stock &&
                !workspaceShare
                  ? { checked: allowPublic, onChange: confirmPublic }
                  : undefined
              }
              dataLine={launchSelection
                .map(
                  (s) =>
                    (context.datasets.find((d) => d.id === s.id)?.name ?? "data") +
                    ": " +
                    s.fields.join(", "),
                )
                .join("; ")}
              note={[
                stock
                  ? "Each mismatch opens one recount. The last required entry closes the app."
                  : "",
                hasServer(draft) ? "Its server action decides what is saved." : "",
                context.retentionDays
                  ? `Archive deletion is scheduled for ${period(context.retentionDays)}.`
                  : "",
              ]
                .filter(Boolean)
                .join(" ")}
              steps={draft.steps}
              aiLimit={chosenAiLimit}
              onAiLimit={setAiLimit}
              demo={location.hostname === "demo.untl.fyi"}
              chat={
                extrasShown ? (
                  <LaunchAssistantFields
                    on={askOn}
                    name={askName}
                    instruction={askInstruction}
                    onToggle={setAskOn}
                    onName={setAskName}
                    onInstruction={setAskInstruction}
                  />
                ) : undefined
              }
              chatOn={askOn}
              sites={
                extrasShown ? (
                  <LaunchSites
                    bare
                    hosted={context.runtime === "aws"}
                    sites={sites}
                    onChange={setSites}
                  />
                ) : undefined
              }
              sitesCount={launchSites.origins.length}
              access={
                hasData || !stock ? (
                  <>
                    <AccessEditor
                      stock={stock?.expected}
                      context={context}
                      selection={launchSelection}
                      deadline={parseLocalInput(deadline)}
                      initial={access.plan ?? undefined}
                      onChange={editAccess}
                      scope={shareScope}
                      onScope={setShareScope}
                      canAssign={hasData}
                    />
                    {assignedShare && access.plan && location.hostname !== "demo.untl.fyi" && (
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
                              site ? "review.example.com" : "https://workspace.example.com"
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
                          <p className="studio-note">
                            {site
                              ? "After publishing, verify a DNS record and ask your administrator to set up HTTPS. Assigned people sign in to Untl."
                              : "Allow this site to show the app after the person signs in and approves. Leave blank for link sharing only."}
                          </p>
                        )}
                      </>
                    )}
                    {assignedShare && access.plan && (
                      <p className="studio-note">
                        Everyone gets the same app code. Keep private values in
                        assigned fields and out of the code and title.
                      </p>
                    )}
                  </>
                ) : undefined
              }
              warning={
                noAccessLeft &&
                assignedShare &&
                access.plan !== null &&
                (!access.valid || access.plan.assignments.length === 0) ? (
                  <p className="ed-pub-error">
                    Nobody from last time still has access. Choose people under
                    Who can open it.
                  </p>
                ) : undefined
              }
              hint={publishHint}
              error={
                publishBlock ? (
                  <p className="ed-pub-error" role="alert">
                    {publishBlock}
                  </p>
                ) : (
                  alert || undefined
                )
              }
              busy={busy}
              primaryLabel={
                outdated ? "Review latest data" : requiresTest ? "Test, then publish" : "Publish"
              }
              primaryDisabled={
                !!publishBlock ||
                (!outdated && (!canLaunch || !(parseLocalInput(deadline) > Date.now())))
              }
              onPrimary={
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
              onPrivate={!outdated ? () => void publish("owner") : undefined}
              privateDisabled={
                !draft.title.trim() || !(parseLocalInput(deadline) > Date.now())
              }
            />
          )}
        </div>
        )
      }
      banner={
        viewingOlder ? (
          <div className="ed-bar is-pending" role="status">
            <span>
              Viewing version {viewing! + 1}. Restore it to change, save or
              publish it.
            </span>
            <span className="ed-bar-actions">
              <button
                className="u-link"
                disabled={!!busy || autoBusy}
                onClick={() => keepVersion(viewing!)}
              >
                Restore
              </button>
              <button className="u-link" onClick={() => setViewing(null)}>
                Back to latest
              </button>
            </span>
          </div>
        ) : null
      }
      chat={
        <AskPageContext.Provider value={{ onMorePublish: openPublish }}>
        <Conversation
          turns={draft ? turns : []}
          asks={draft || waitingAsk ? asks : []}
          onAnswer={answerAsk}
          onConnect={onConnect}
          viewing={viewing !== null ? (draftVersions[viewing]?.id ?? null) : null}
          latestId={latestId || null}
          onView={(vid) => {
            if (busy || autoBusy || (isCodeTab(tab) && !codeGuard.leave())) return;
            const index = draftVersions.findIndex((v) => v.id === vid);
            setTab("preview");
            setViewing(index < 0 || index === latestVersion ? null : index);
            bumpApp((n) => n + 1);
          }}
          onRestore={(vid) => {
            const index = draftVersions.findIndex((v) => v.id === vid);
            if (index >= 0) keepVersion(index);
          }}
          restoreDisabled={!!busy || autoBusy}
          pending={buildRun?.request || (!draft && planRequest) || undefined}
          progress={
            buildRun
              ? {
                  label: buildRun.label,
                  work: buildRun.work,
                  seconds: Math.max(0, Math.floor((clock - buildRun.startedAt) / 1000)),
                  onStop: () => buildRun.controller.abort(),
                  steps: (
                    [
                      ["sending", "Sending your request"],
                      ["waiting", `${buildRun.provider} is writing the app`],
                      ["checking", "Checking the result"],
                    ] as const
                  ).map(([, label], i, all) => {
                    const at = all.findIndex(([s]) => s === buildRun.step);
                    return {
                      label,
                      state: i < at ? "done" : i === at ? "now" : "next",
                    };
                  }),
                }
              : planRun
                ? {
                    label: "Making your plan",
                    seconds: Math.max(
                      0,
                      Math.floor((clock - planRun.startedAt) / 1000),
                    ),
                    onStop: () => planRun.controller.abort(),
                    steps: [
                      { label: "Reading your request", state: "now" as const },
                      {
                        label: "Writing a plan from the map",
                        state: "next" as const,
                      },
                    ],
                  }
                : null
          }
          notes={
            <>
              {newAppCheck && (
                <RequestCheck
                  title={newAppCheck.title}
                  busy={!!busy}
                  onStartNew={() => {
                    const text = newAppCheck.prompt;
                    setNewAppCheck(null);
                    discardDraft();
                    write(text);
                    requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLTextAreaElement>(".studio-request")
                        ?.focus(),
                    );
                  }}
                  onChangeAnyway={() => {
                    const text = newAppCheck.prompt;
                    setNewAppCheck(null);
                    void build(false, { text, skipDifferentApp: true });
                  }}
                />
              )}
              {!draft && plan && !buildRun && (
                <p className="ed-note is-done" role="status">
                  <Check size={13} aria-hidden="true" />
                  Plan ready. Edit it, then approve to build.
                </p>
              )}
              {!draft && planError && !planRun && !plan && (
                <div className="ed-note is-error" role="alert">
                  <span>{planError}</span>
                  <button
                    className="u-link"
                    disabled={!!busy}
                    onClick={() => void requestPlan(planRequest)}
                  >
                    Try again
                  </button>
                </div>
              )}
              {again && <RunAgainNote app={again} datasets={context.datasets} />}
              {againPlan && !launchSelection.length && (
                <p className="ed-note is-warn">
                  The assigned data for this app is missing from this
                  workspace. Attach data again before publishing.
                </p>
              )}
              {autoBusy && !viewingOlder && (
                <p className="ed-note" role="status">
                  <RefreshCw size={13} className="spin" aria-hidden="true" />
                  Checking the app
                </p>
              )}
              {fixNote && fixNote.versionId === latestId && !autoBusy && !viewingOlder && (
                <div className="ed-note is-done" role="status">
                  <span>
                    <Check size={13} aria-hidden="true" />
                    {fixedLine(fixNote.failure, fixNote.viaNexus ? "Nexus" : active)}
                  </span>
                  {fixNote.first.receipt && (
                    <small>Before fix: {receiptLine(fixNote.first.receipt)}</small>
                  )}
                  {fixNote.fixReceipt && (
                    <small>Fix: {receiptLine(fixNote.fixReceipt)}</small>
                  )}
                </div>
              )}
              {done && !busy && !buildRun && !viewingOlder && !draft?.receipt && (
                <p className="ed-note is-done" role="status">
                  <Check size={13} aria-hidden="true" />
                  {done.label} in {(done.ms / 1000).toFixed(1)} s
                </p>
              )}
              {cancelled && !busy && !buildRun && (
                <p className="ed-note" role="status">
                  {cancelled}
                </p>
              )}
              {fault && !viewingOlder && (
                <div className="ed-note is-error" role="alert">
                  <span>The app hit an error: {appError}</span>
                  <button
                    className="u-link"
                    disabled={!!busy}
                    onClick={() => void build(true)}
                  >
                    {fixLabel}
                  </button>
                </div>
              )}
              {modal !== "publish" && error && (
                <div className="ed-note is-error" role="alert">
                  <span>{error}</span>
                  <button className="u-link" onClick={() => fail("")}>
                    Dismiss
                  </button>
                </div>
              )}
              {brandApplied && (
                <div className="ed-note" role="status">
                  <span>{brandApplied}</span>
                  <button className="u-link" onClick={() => setBrandApplied("")}>
                    Dismiss
                  </button>
                </div>
              )}
              {modal !== "publish" && limit && (
                <NexusLimit
                  message={`${limit} Your draft is still here to edit, save as a skill or publish.`}
                  offer={["keys"]}
                  onPath={() => configure()}
                  close={() => setLimit("")}
                />
              )}
              {skill.error && (
                <div className="ed-note is-error" role="alert">
                  <span>{skill.error}</span>
                  <button className="u-link" onClick={skill.clearError}>
                    Dismiss
                  </button>
                </div>
              )}
            </>
          }
          suggestions={
            draft && !stock && !viewingOlder && !revision.trim()
              ? suggestFor(shown.html, undefined, draftVersions[0]?.request).filter(
                  (text) => !draftVersions.some((v) => v.request === text),
                )
              : []
          }
          onSuggest={(text) => {
            edit(text);
            window.requestAnimationFrame(() => revisionRef.current?.focus());
          }}
          empty={
            !draft && !planRequest && !planRun && !buildRun && !waitingAsk ? (
              <PromptGallery
                compact
                onPick={(text) => {
                  void requestPlan(text);
                }}
              />
            ) : undefined
          }
          composer={
            draft ? (
            <Composer
              value={revision}
              onChange={(value) => {
                edit(value);
                setCancelled("");
              }}
              onSend={() => void build()}
              onStop={() => buildRun?.controller.abort()}
              busy={!!buildRun}
              disabled={!draft || (!!busy && !buildRun) || viewingOlder || !!stock || (isProject(draft.html) && !context.enabled)}
              placeholder={
                stock
                  ? "Stock counts use built-in rules"
                  : viewingOlder
                    ? "Restore this version to change it"
                    : "Ask for a change…"
              }
              inputRef={revisionRef}
              tools={
                <div className="composer-tools">
                  {stock ? (
                    <button
                      type="button"
                      className="studio-tool"
                      onClick={() => open("stock")}
                    >
                      Map inventory
                    </button>
                  ) : (
                    <PromptTools
                      brandDisabled={!!busy || !!brandImport}
                      onPickBrand={() => brandPdfInput.current?.click()}
                      brandChip={brandChip}
                      scopeDisabled={!!busy}
                      onChooseScope={choose}
                      scopeChip={scopeChip}
                      extra={
                        <>
                          {providerBtn}
                          <VoiceInput
                            endpoint="/api/voice"
                            serverVoice={context.voice === true}
                            label="Hold to talk"
                            iconOnly
                            disabled={!!busy || !draft}
                            onText={(text) => {
                              edit((current) =>
                                (current.trim() ? current.trimEnd() + " " : "") +
                                text,
                              );
                              setCancelled("");
                            }}
                          />
                        </>
                      }
                    />
                  )}
                </div>
              }
              note={
                stock
                  ? "This count uses the built-in rules. Reviewers see only assigned items."
                  : !isProject(draft.html) && !viewingOlder ? (
                    <>
                      <div className="studio-simple">
                        <strong>Simple version</strong>
                        {context.enabled && (
                          <button
                            type="button"
                            className="u-link"
                            disabled={!!busy || !!buildRun}
                            onClick={() => void build(false, {
                              text: revision.trim() || "Rebuild this app as a React project. Keep its features and layout.",
                              upgrade: true,
                            })}
                          >
                            Upgrade to full app
                          </button>
                        )}
                      </div>
                      {context.enabled
                        ? revision.trim()
                          ? "Send keeps this page in HTML. Upgrade includes your change in a React project."
                          : "Upgrade to edit and download the React files."
                        : needsKey
                          ? "Add a model key to edit this page. Upgrading needs Nexus Auto."
                          : "This app uses one HTML page. Upgrading needs Nexus Auto."}
                    </>
                  ) : isProject(draft.html) && !context.enabled
                    ? "Project edits need Nexus Auto. You can still edit the files in Code."
                    : undefined
              }
            />
            ) : (
              <Composer
                value={planInput}
                onChange={(value) => {
                  setPlanInput(value);
                  setPlanError("");
                }}
                onSend={() => {
                  const text = planInput.trim();
                  if (!text) return;
                  setPlanInput("");
                  void requestPlan(text);
                }}
                onStop={() => planRun?.controller.abort()}
                busy={!!planRun}
                disabled={!!planRun || !!busy}
                placeholder="Describe an app. Type @ to use your map…"
                inputRef={planInputRef}
                tools={
                  <div className="composer-tools">
                    <PromptTools
                      mode={mode}
                      onPlan={() => setMode("plan")}
                      onBuild={() => {
                        setMode("build");
                        const text = planInput.trim();
                        setPlan(null);
                        setPlanInput("");
                        setPlanError("");
                        if (text) write(text);
                        if (text) void build(false, { text });
                      }}
                      onMention={insertPlanMention}
                      mentionDisabled={!!planRun || !!busy}
                      brandDisabled={!!busy || !!brandImport}
                      onPickBrand={() => brandPdfInput.current?.click()}
                      brandChip={brandChip}
                    />
                  </div>
                }
              />
            )
          }
        />
        </AskPageContext.Provider>
      }
    >
      {buildRun && tab === "preview" && bundle && !viewingOlder ? (
        <>
          <Frame key={frame + ":" + bundle.url} html={bundle.html} preview={bundle.preview} scope={preview(context, selection)} />
          <Updating />
        </>
      ) : !draft && buildRun ? (
        <PreviewSkeleton steps={buildRun.work} />
      ) : !draft && (plan || planRun || planError) ? (
        plan ? (
          <PlanPanel
            references={inspiration?.cards}
            plan={plan}
            objects={planObjects}
            onChange={(next) => setPlan(next)}
            onApprove={approvePlan}
            onBack={() => {
              write(planRequest);
              setPlanInput(planRequest);
              setPlan(null);
              setPlanRequest("");
              setPlanError("");
            }}
            busy={!!busy}
            error={planError}
          />
        ) : planRun ? (
          <div className="ed-building" role="status">
            <RefreshCw size={18} className="spin" aria-hidden="true" />
            <strong>Making your plan</strong>
            <p>Reading your request and the map. It shows here in a few seconds.</p>
          </div>
        ) : (
          <div className="ed-building" role="status">
            <strong>Plan not ready</strong>
            <p>{planError || "Try again."}</p>
            <button
              className="u-primary"
              disabled={!!busy}
              onClick={() => void requestPlan(planRequest)}
            >
              Try again
            </button>
          </div>
        )
      ) : isCodeTab(tab) && draft && !viewingOlder ? (
        <ProjectCode
          split={tab === "split"}
          onPreview={() => setTab("split")}
          projectId={projectId}
          refresh={draftVersions.length}
          preview={(file) => codePreview(parseAppFile(file))}
          onSaved={(file, label, n) => applyFile(parseAppFile(file), label, undefined, n)}
          onDirty={codeGuard.onDirty}
          fallback={
            <CodeView
              split={tab === "split"}
              mode="draft"
              projectId={projectId}
              initialFile={draftFileOf(shown)}
              preview={codePreview}
              onProject={(pid) => {
                projectRef.current = pid;
                setProjectId(pid);
              }}
              onApply={(parsed, label, n) => applyFile(parsed, label, undefined, n)}
              onClose={() => setTab("preview")}
              bare
              onDirty={codeGuard.onDirty}
            />
          }
        />
      ) : tab === "history" && draft ? (
        <HistoryView
          project={projectId}
          versions={projectVersions}
          busy={!!busy}
          onRestore={(n) => void restoreProject(n)}
        />
      ) : !draft ? (
        <div className="ed-building" role="status">
          <strong>Waiting for your answer</strong>
          <p>Answer the question in the chat and the build starts.</p>
        </div>
      ) : !previewStore.ready ? (
        <div className="ed-building" role="status">Loading preview…</div>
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
          initial={previewStore.entry?.state}
          onPreviewState={state => previewStore.save?.({ state }) ?? Promise.resolve()}
          preview={previewTables && {
            ...previewTables,
            saved: previewStore.entry?.tables,
            persist: !!previewStore.saveTables,
          }}
          onPreviewSave={previewStore.saveTables}
          records={
            usesRecords(shown.html, previewSteps(shown)) || shownHands(shown)
              ? {
                  mode: "preview",
                  steps: previewSteps(shown),
                  initial: previewStore.entry?.records,
                  saveRows: rows => previewStore.save?.({ records: rows }) ?? Promise.resolve(),
                  preview: (body) => api("/api/steps/preview", body),
                  ...draftHands(shown),
                }
              : undefined
          }
          key={previewStore.key + ":" + shownVersion?.id}
        />
      )}
    </EditorShell>
  );
  return (
    <section
      ref={draftBoxRef}
      tabIndex={-1}
      className={draft ? "studio studio-draft" : "studio start home"}
    >
      {!modal && !editorOpen && alert}
      {!modal && !editorOpen && brandApplied && (
        <div className="ed-note" role="status">
          <span>{brandApplied}</span>
          <button className="u-link" onClick={() => setBrandApplied("")}>
            Dismiss
          </button>
        </div>
      )}
      {!modal && !editorOpen && limit && (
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
              onAllTemplates();
            } else if (path === "template") open("layout");
            else configure(draft ? undefined : prompt);
          }}
          close={() => setLimit("")}
        />
      )}
      {!editorOpen ? (
        <Home
          mentions={context.datasets.map((d) => ({
            id: d.id,
            name: d.name,
            detail: plural(d.rows.length, "row") + ", " + plural(d.fields.length, "field"),
          }))}
          attached={selection
            .map((s) => context.datasets.find((d) => d.id === s.id)?.name)
            .filter((name): name is string => !!name)}
          onMention={(id) => {
            if (selection.some((s) => s.id === id)) return;
            const source = context.datasets.find((d) => d.id === id);
            if (!source) return;
            const next = [...selection, { id, fields: source.fields }];
            try {
              acceptSnapshot(preview(context, next), next);
              select(next);
            } catch (e) {
              fail(e instanceof Error ? e.message : "Could not attach this data.");
            }
          }}
          prompt={prompt}
          write={write}
          busy={busy}
          canBuild={!!prompt.trim()}
          planMode={mode === "plan"}
          focusMention={homeMention}
          onMode={(next) => {
            setMode(next);
            advise(null);
            setCancelled("");
          }}
          onPlanPrompt={(text) => {
            write(text);
            setMode("plan");
            advise(null);
            setCancelled("");
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLTextAreaElement>(".studio-request")
                ?.focus(),
            );
          }}
          build={() => {
            const text = prompt;
            if (!text.trim()) return;
            const wantsPlan =
              mode === "plan" ||
              selection.some((s) => s.fields.length > 0) ||
              /(^|\s)@[^\s@]+/.test(text);
            // The composer clears once the request is sent; the request is
            // kept in the plan, the build and any retry card.
            write("");
            onPromptSent?.();
            if (wantsPlan) void requestPlan(text);
            else void build(false, { text });
          }}
          onPromptChange={() => {
            advise(null);
            setGuideLimit("");
            setCancelled("");
          }}
          tools={
            <PromptTools
              onMention={() => {
                write((current) =>
                  current && !/\s$/.test(current) ? current + " @" : current + "@",
                );
                advise(null);
                setGuideLimit("");
                setCancelled("");
                setHomeMention((n) => n + 1);
              }}
              mentionDisabled={!!busy}
              brandDisabled={!!busy || !!brandImport}
              onPickBrand={() => brandPdfInput.current?.click()}
              brandChip={brandChip}
              scopeDisabled={!!busy}
              onChooseScope={choose}
              scopeChip={scopeChip}
              extra={
                <>
                  {providerBtn}
                  <VoiceInput
                    endpoint="/api/voice"
                    serverVoice={context.voice === true}
                    label="Hold to talk"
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
                </>
              }
            />
          }
          below={
            <>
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
                    Shares this request and selected view and field names with
                    all three providers. No rows or source code are added. Uses
                    your workspace’s AI budget.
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
                            if (path === "skills") onAllTemplates();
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
                      ? "Add a model key to generate an app, or start with a template."
                      : "Rows stay in Untl. Only your request and field names go to the model.")}
                </div>
              )}
              {cancelled && !busy && !draft && !buildRun ? (
                <p className="studio-build-note" role="status">
                  {cancelled}
                </p>
              ) : null}
            </>
          }
          onOpenTemplate={(key) => void openTemplateKey(key)}
        />
      ) : (
        draftEditor
      )}
      {brandInput}
      {brandImport?.phase === "ready" && (
        <Modal
          title="Import brand"
          busy={brandApplying}
          close={() => {
            if (!brandApplying) clearBrandImport();
          }}
        >
          <BrandReview
            result={brandImport.result}
            busy={brandApplying}
            error={brandApplyError}
            onApply={(brand) => void applyBrand(brand)}
            onCancel={clearBrandImport}
          />
        </Modal>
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
            onRelink={async () => {
              await refresh();
            }}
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
              until(local(Date.now() + defaultRunMs()));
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
                    new Blob([input.html]).size > 300000
                  )
                    throw Error("Use a complete HTML document under 300 KB.");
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
  // The app on its owner's own subdomain, for a signed-in person.
  site?: boolean;
};
export function CustomApp({
  id,
  guest,
  participant,
  site,
  request = api,
  back,
  refresh,
  nexusEnabled = false,
  evidence,
  reuse,
  again,
  onUse,
}: RunProps) {
  const [ownerRecords, setOwnerRecords] = useState<OwnerRecordsData | null>(null);
  useEffect(() => {
    const stage = document.querySelector(".studio-stage");
    if (!stage) return;
    stage.classList.add("studio-stage-wide");
    return () => stage.classList.remove("studio-stage-wide");
  }, []);
  const [app, set] = useState<AppRun>(),
    [error, fail] = useState(""),
    [message, notice] = useState("");
  const [frame, reset] = useState(0);
  const [expired, blocked] = useState(false),
    [newer, stale] = useState(false),
    [updated, setUpToDate] = useState(false);
  // A workspace-shared app opened without a session: ask the person to sign in.
  const [signIn, needSignIn] = useState(false);
  // Demo story apps on a demo workspace: the sample person sign-in on the
  // public link. The session lives only in this page; signing out hides the
  // block until the page is opened again.
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [demoHidden, setDemoHidden] = useState(false);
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
  const headingRef = useRef<HTMLHeadingElement>(null);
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
  const path = site
    ? "/api/site/app"
    : participant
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
      needSignIn(false);
    } catch (e) {
      if (
        participant &&
        e instanceof ApiError &&
        [401, 403].includes(e.status)
      ) {
        set(undefined);
        fail(e.message);
      } else if (
        guest &&
        !participant &&
        e instanceof ApiError &&
        e.status === 401
      ) {
        set(undefined);
        needSignIn(true);
      } else if (e instanceof ApiError && e.status === 410) blocked(true);
      else fail((e as Error).message);
    }
  }, [path, participant, guest, request]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!app || guest || app.accessPlan || !usesRecords(app.html, previewSteps(app))) {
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
          deadline?: number;
        }>(path + "/status?deadline=1");
        if (done) return;
        if (
          !r.closed &&
          typeof r.deadline === "number" &&
          r.deadline !== app.deadline
        ) {
          await load();
          return;
        }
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
  const token = site ? undefined : guest ? id : app?.token;
  const demoSignIn = async (email: string) => {
    if (demoBusy || !token) return;
    setDemoBusy(true);
    setDemoError("");
    try {
      setEmbedSession("");
      const out = await api<{ session: string; email: string }>(
        "/api/share/" + encodeURIComponent(token) + "/demo-identity",
        { email },
      );
      setEmbedSession(out.session);
      await load();
    } catch (e) {
      setEmbedSession("");
      setDemoError(
        (e as Error).message || "Could not sign in as the sample person.",
      );
    } finally {
      setDemoBusy(false);
    }
  };
  const demoLeave = async (hide: boolean) => {
    if (demoBusy) return;
    setDemoBusy(true);
    setDemoError("");
    setEmbedSession("");
    if (hide) setDemoHidden(true);
    try {
      await load();
    } finally {
      setDemoBusy(false);
    }
  };
  const voiceListen = useListen(
    app?.voice && token ? "/api/voice/" + token : "",
  );
  const writePath = participant || site ? path : "/api/share/" + token;
  const save = async (state: SharedState) => {
    if (!app || finished || !(site || token)) throw Error("This app has closed.");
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
    if (!app || finished || !(site || token)) throw Error("This app has closed.");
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
      <main className="guest-ended">
        <section>
          {pageBrand() ? (
            <BrandMark brand={pageBrand()!} size={28} />
          ) : (
            <img src="/mark.svg" width="28" height="28" alt="Untl" />
          )}
          <h1>{participant ? "Your access has ended" : "This app has ended"}</h1>
          <p>
            {participant
              ? "Ask the person who invited you if you still need it. What you saved stays with them."
              : "It was open for a set time, and that time is over. What people saved stays with the team that sent it."}
          </p>
          <p className="guest-ended-next">Need it again? Ask the person who sent you the link.</p>
          {madeWith() === true ? (
            <MadeWith />
          ) : madeWith() === null ? (
            <PoweredBy brand={pageBrand()} />
          ) : null}
        </section>
      </main>
    );
  if (signIn && guest && !participant)
    return (
      <main className="guest-ended">
        <section>
          {pageBrand() ? (
            <BrandMark brand={pageBrand()!} size={28} />
          ) : (
            <img src="/mark.svg" width="28" height="28" alt="Untl" />
          )}
          <h1>Sign in to open this app</h1>
          <p>This app is shared with a workspace. Sign in with your Untl account to open it.</p>
          <p className="guest-ended-next">
            <a className="u-primary" href="/">
              Sign in
            </a>
          </p>
        </section>
      </main>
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
  const serverApp = app.serverEnabled ?? hasServer(app);
  const liveFrame = (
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
              steps: app.steps?.length ? app.steps : extractSteps(app.html),
              ...liveHands(app.id, !guest),
            }
          : undefined
      }
      user={site ? app.user : app.viewer}
      people={app.viewer ? app.people : undefined}
      rowsScoped={
        guest && !site && !participant && !app.user && app.rowsScoped === true
          ? true
          : undefined
      }
      signInAt={
        guest && !site && !participant && !app.user ? app.signInAt : undefined
      }
      data={
        site
          ? {
              read: async (table: string) =>
                (
                  await request<{ rows: Record<string, unknown>[] }>(
                    "/api/site/tables/" + encodeURIComponent(table),
                  )
                ).rows,
              call: async (fn: string, input: Record<string, unknown>, extras?: ActionExtras) =>
                (
                  await request<{ output: unknown }>(
                    "/api/site/fn/" + encodeURIComponent(fn),
                    { input, ...extras },
                  )
                ).output,
            }
          : token
          ? {
              read: async (table: string) =>
                (
                  await request<{ rows: Record<string, unknown>[] }>(
                    (guest
                      ? "/api/share/" + encodeURIComponent(token)
                      : "/api/apps/" + encodeURIComponent(app.id)) +
                      "/tables/" +
                      encodeURIComponent(table),
                  )
                ).rows,
              call: async (fn: string, input: Record<string, unknown>, extras?: ActionExtras) =>
                (
                  await request<{ output: unknown }>(
                    (guest
                      ? "/api/share/" + encodeURIComponent(token)
                      : "/api/apps/" + encodeURIComponent(app.id)) +
                      "/fn/" +
                      encodeURIComponent(fn),
                    { input, ...extras },
                  )
                ).output,
            }
          : undefined
      }
      assist={!!app.assistant}
      onListen={token && app.voice && !finished ? voiceListen.listen : undefined}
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
  );
  // The owner gets the full-window editor. Guests keep the page below.
  if (!guest)
    return (
      <LiveEditor
        key={app.id}
        app={app}
        setApp={set}
        load={load}
        refresh={refresh}
        back={back}
        request={request}
        path={path}
        nexusEnabled={nexusEnabled}
        evidence={participant ? undefined : evidence}
        reuse={reuse}
        again={again}
        onUse={onUse}
        ownerRecords={ownerRecords}
        tables={tables}
        tableNames={tableNames}
        newer={newer}
        updated={updated}
        onReloadUpdated={() => {
          setUpToDate(false);
          void load();
        }}
        message={message}
        error={error}
        fail={fail}
        liveFrame={
          !finished && !app.accessPlan ? (
            liveFrame
          ) : (
            <div className="ed-empty">
              <strong>
                {finished ? "This app is closed" : "Each person opens their own view"}
              </strong>
              <p>
                {finished
                  ? "Its results are under Records."
                  : "See who has access under Share. Results are under Records."}
              </p>
            </div>
          )
        }
        voiceSheet={voiceListen.sheet}
      />
    );
  return (
    <section
      className={
        guest
          ? "studio studio-shared" + (embedded ? " is-embedded" : "")
          : "studio studio-run"
      }
    >
      <div className="studio-head">
        {guest &&
          (pageBrand() ? (
            <BrandMark brand={pageBrand()!} size={22} />
          ) : (
            <img src="/mark.svg" width="22" height="22" alt="Untl" />
          ))}
        <h1 ref={headingRef} tabIndex={-1}>
          {app.title}
        </h1>
      </div>
      {guest &&
        !site &&
        !participant &&
        token &&
        !finished &&
        app.demoIdentity &&
        !demoHidden && (
          <section className="demo-id" aria-label="Demo sign in">
            {app.demoSignedIn ? (
              <>
                <p>
                  <strong>Demo:</strong> Signed in as{" "}
                  <strong>{app.demoSignedIn}</strong>
                </p>
                <div className="demo-id-actions">
                  <button
                    type="button"
                    disabled={demoBusy}
                    onClick={() => void demoLeave(false)}
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    disabled={demoBusy}
                    onClick={() => void demoLeave(true)}
                  >
                    Sign out
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>
                  <strong>Demo:</strong> sign in as a sample person
                </p>
                <div className="demo-id-actions">
                  {app.demoIdentity.people.map((email) => (
                    <button
                      key={email}
                      type="button"
                      disabled={demoBusy}
                      onClick={() => void demoSignIn(email)}
                    >
                      Continue as {email}
                    </button>
                  ))}
                </div>
              </>
            )}
            {demoError && (
              <p className="demo-id-error" role="alert">
                {demoError}
              </p>
            )}
          </section>
        )}
      {guest && !site && !participant && app.signInAt && <ConnectSignInNote at={app.signInAt} />}
      <div className={"studio-line" + (guest ? " is-guest" : "")}>
        {!guest && (
          <span>
            <Clock3 size={13} />
            {finished
              ? "Closed " + date(app.closedAt!)
              : "Access ends " + date(app.deadline)}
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
      {!finished && !app.accessPlan && liveFrame}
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
      {guest && (
        <footer className="guest-foot">
          <UntilLine
            size="inline"
            createdAt={app.createdAt}
            deadline={app.deadline}
            closedAt={app.closedAt}
          />
          {madeWith() === true ? (
            <MadeWith />
          ) : madeWith() === null ? (
            <PoweredBy brand={pageBrand()} />
          ) : null}
        </footer>
      )}
      {voiceListen.sheet}
    </section>
  );
}
