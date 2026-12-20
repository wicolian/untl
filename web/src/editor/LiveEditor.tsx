import { mergeChat, messageTurn, useChat, type PendingBuild } from "../chatStore";
import { KeepRunningPrompt } from "../keepRunning";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  ExternalLink,
  FileText,
  GitBranch,
  Languages,
  Layers3,
  Square,
} from "lucide-react";
import { api, ApiError } from "../api";
import { AccessManager } from "../Assignments";
import { postBuild, type BuildStage } from "../build";
import ProjectCode from "../project/ProjectCode";
import CodeView, { type ProjectVersion } from "../CodeView";
import { EmbedLinkSnippet } from "../EmbedLinkSnippet";
import { EmbedAuth } from "../EmbedAuth";
import { SiteDomain } from "../CustomDomain";
import Frame from "../Frame";
import type { PreviewTables } from "../frameBoot";
import { fileFromParts, parseAppFile, writeAppFile, type AppFile } from "../appFile";
import { extractSteps, usesRecords, type StepDef } from "../liveTypes";
import {
  isProject,
  runAgentBuild,
  type AgentStep,
  type ProjectMessage,
} from "../agentBuild";
import { NexusLimit, nexusLimit } from "../NexusLimit";
import { plainFieldName, plainTableName } from "../readable";
import { period } from "../Retention";
import { SheetDelivery } from "../SheetDelivery";
import type { OwnerRecordsData } from "../RecordsReport";
import { clipUnits } from "../text";
import type { AppRun, Sketch } from "../v2types";
import { Composer, Conversation, type Progress, type Turn } from "./Conversation";
import { askId, plainReason, type Ask, type AskAnswer } from "./asks";
import { EditorShell, isCodeTab, type Device, type ViewTab } from "./EditorShell";
import { hasServer, takePublished } from "./files";
import { HistoryView } from "./HistoryView";
import { LiveRecords } from "./LiveRecords";
import { Modal } from "./Modal";
import GitHubSync from "./GitHubSync";
import { MoreMenu, type MenuItem } from "./MoreMenu";
import { AccessSheet, defaultRuleOf, textFields } from "./AccessSheet";
import { ActivityFeed } from "./Activity";
import { ClosePage, type AppOutcome } from "./ClosePage";
import { optional } from "../optional";
import { useSkillActions } from "./skill";
import { useCodeGuard } from "./codeGuard";
import { Updating, useBuildPreview } from "./BuildPreview";
import { suggestFor } from "./suggest";
import { endsLine } from "./PublishPanel";
import { Contract } from "./Contract";
import { SharePanel } from "./SharePanel";
import { Button } from "@/components/ui/button";

type Request = <T>(path: string, body?: unknown) => Promise<T>;

const translateLanguages = ["Tamil", "Hindi", "Spanish", "French"];
// Version messages that describe how a version was made, not what was asked.
const plainMessages: Record<string, string> = {
  "From running app": "Published",
  "Draft saved": "Saved the draft",
  Generated: "Built the app",
  Created: "Started the app",
  "Code edit": "Saved a code edit",
  "Theme edit": "Changed the theme",
  "Imported file": "Imported a file",
};

export function endsIn(deadline: number, now = Date.now()) {
  const left = deadline - now;
  if (left <= 0) return "ending now";
  const minutes = Math.round(left / 60000);
  if (minutes < 60) return `ends in ${minutes} min`;
  const hours = Math.round(left / 3600000);
  if (hours < 48) return `ends in ${hours} h`;
  return `ends in ${Math.round(left / 86400000)} days`;
}

function sketchFrom(file: string, app: AppRun): AppRun {
  const parts = parseAppFile(file);
  return {
    ...app,
    title: parts.title,
    html: parts.html,
    server: parts.server,
    steps: parts.steps as StepDef[],
    aiLimit: parts.aiLimit,
    ...(parts.assistant ? { assistant: parts.assistant } : {}),
    ...(parts.embed ? { embed: parts.embed } : {}),
  };
}

// The owner's editor for a running or closed app. Guests never see this.
// Who can open a workspace-shared app, shown in the share panel and the
// Access sheet in place of the public link and sign-in pickers.
function SharedAccess({ app }: { app: AppRun }) {
  return (
    <p className="studio-note">
      {app.shareWith === "owner"
        ? "Only owners of this workspace can open this link after signing in. It is a private preview."
        : "Only members of this workspace can open this link after signing in. Nobody outside the workspace can."}
    </p>
  );
}

export function LiveEditor({
  app,
  setApp,
  load,
  refresh,
  back,
  request,
  path,
  nexusEnabled,
  evidence,
  reuse,
  again,
  onUse,
  ownerRecords,
  tables,
  tableNames,
  newer,
  updated,
  onReloadUpdated,
  message,
  error,
  fail,
  liveFrame,
  voiceSheet,
}: {
  app: AppRun;
  setApp: Dispatch<SetStateAction<AppRun | undefined>>;
  load: () => Promise<void>;
  refresh?: () => Promise<void>;
  back?: () => void;
  request: Request;
  path: string;
  nexusEnabled: boolean;
  evidence?: () => void;
  reuse?: (app: AppRun) => void;
  again?: (app: AppRun) => void;
  onUse?: (id: string, again?: boolean) => void;
  ownerRecords: OwnerRecordsData | null;
  tables: { name: string; rows: Record<string, unknown>[] }[];
  tableNames: string[];
  newer: boolean;
  updated: boolean;
  onReloadUpdated: () => void;
  message: string;
  error: string;
  fail: (message: string) => void;
  liveFrame: ReactNode;
  voiceSheet: ReactNode;
}) {
  const finished = !!app.closedAt;
  const assigned = !!app.accessPlan;
  // Shared with the workspace (or only its owners): the link opens on this
  // origin, where the member's session is checked.
  const shared = !!app.shareWith;
  const canChange = !finished && !assigned && !shared;
  const origin = (shared || !app.guestOrigin ? location.origin : app.guestOrigin).replace(
    /\/+$/,
    "",
  );
  const url = app.token ? origin + "/a/" + app.token : "";
  const external = origin !== location.origin;
  const serverApp = app.serverEnabled ?? hasServer(app);
  const [published] = useState(() => takePublished(app.id));
  const [share, setShare] = useState(!!published);
  const [accessSheet, setAccessSheet] = useState(false);
  const [tab, setTab] = useState<ViewTab>(finished ? "outcome" : "preview");
  const [device, setDevice] = useState<Device>("desktop");
  const [showApp, bumpApp] = useState(0);
  // The rows a closed app kept. The app read carries them when it closed on
  // this server; the outcome route has them for any closed app. Loaded once
  // here and shared by the Outcome tab, the Records tab and the header count.
  const [outcome, setOutcome] = useState<AppOutcome | null>(app.outcome ?? null);
  const [outcomeDone, setOutcomeDone] = useState(!!app.outcome || !finished);
  useEffect(() => {
    if (app.outcome) {
      setOutcome(app.outcome);
      setOutcomeDone(true);
      return;
    }
    if (!finished) {
      setOutcome(null);
      setOutcomeDone(true);
      return;
    }
    let live = true;
    setOutcomeDone(false);
    void optional<AppOutcome>(
      `/api/apps/${encodeURIComponent(app.id)}/outcome`,
    ).then((r) => {
      if (!live) return;
      if (r.state === "ok") setOutcome(r.data);
      setOutcomeDone(true);
    });
    return () => {
      live = false;
    };
  }, [app.id, app.outcome, finished]);
  const [closing, confirmClose] = useState(false);
  const [closingBusy, setClosingBusy] = useState(false);
  const [sheets, showSheets] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [table, chooseTable] = useState<number | null>(null);
  const [tableName, setTableName] = useState("");
  const [tableBusy, setTableBusy] = useState(false);
  const [tableError, setTableError] = useState("");
  // Project versions: the history behind chat changes and Update.
  const [project, setProject] = useState<string | null>(app.project ?? null);
  const [githubProject, setGithubProject] = useState<string | null>(null);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const chat = useChat("app:" + app.id);
  const { messages, asks, setAsks, last } = chat;
  const [codeFile, setCodeFile] = useState<string | null>(null);
  const [previewN, setPreviewN] = useState<number | null>(null);
  const [previewFile, setPreviewFile] = useState<{ n: number; file: string } | null>(null);
  const [revision, setRevision] = useState("");
  const [title, setTitle] = useState(app.title);
  const [run, setRun] = useState<{
    label: string;
    request: string;
    step: BuildStage | "saving";
    startedAt: number;
    controller: AbortController;
    work?: AgentStep[];
  } | null>(null);
  const bundle = useBuildPreview(run);
  const [clock, setClock] = useState(() => Date.now());
  const [busy, setBusy] = useState("");
  const [changeError, setChangeError] = useState("");
  // The last change that failed, so its retry card can run it again.
  const [failed, setFailed] = useState<{ text: string; label: string } | null>(null);
  const [limit, setLimit] = useState("");
  const [refused, setRefused] = useState<number | null>(null);
  const [done, setDone] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const skill = useSkillActions(app, refresh);
  const codeGuard = useCodeGuard();

  useEffect(() => setTitle(app.title), [app.title]);
  useEffect(() => {
    if (!run) return;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [run]);
  const runRef = useRef<AbortController | null>(null);
  useEffect(() => () => runRef.current?.abort("detach"), []);
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(""), 5000);
    return () => window.clearTimeout(t);
  }, [done]);

  const loadVersions = useCallback(
    async (id: string | null) => {
      if (!id) return [];
      try {
        const reply = await request<{
          versions: ProjectVersion[];
          messages?: ProjectMessage[];
        }>("/api/projects/" + id);
        setVersions(reply.versions);
        chat.addMessages(reply.messages);
        return reply.versions;
      } catch {
        return [];
      }
    },
    [request],
  );
  useEffect(() => {
    void loadVersions(project);
  }, [project, loadVersions]);

  // The project behind a live app. Made on first need, never on open.
  const ensureProject = useCallback(async () => {
    const reply = await request<{
      project: { id: string };
      versions: ProjectVersion[];
      messages?: ProjectMessage[];
      file?: string | null;
    }>("/api/apps/" + app.id + "/project", {});
    setProject(reply.project.id);
    setVersions(reply.versions);
    chat.addMessages(reply.messages);
    return reply;
  }, [app.id, request]);

  const liveVersion = versions.find((v) => v.live);
  // An ended POC can show its released source without reopening the link
  // or allowing a new version. Never show a later, unpublished draft here.
  const archivedVersion =
    finished && !assigned && project && isProject(app.html) && app.html.includes('id="untl-poc"')
      ? liveVersion?.n
      : undefined;
  const latest = versions[versions.length - 1];
  const pendingN = canChange && latest && liveVersion && !latest.live ? latest.n : null;
  const shownN = previewN ?? pendingN;

  // The file shown in the preview when it is not the version guests see.
  useEffect(() => {
    if (!project || shownN === null || shownN === liveVersion?.n) {
      setPreviewFile(null);
      return;
    }
    if (previewFile?.n === shownN) return;
    let live = true;
    request<{ file: string }>("/api/projects/" + project + "/versions/" + shownN)
      .then((r) => live && setPreviewFile({ n: shownN, file: r.file }))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, shownN, liveVersion?.n]);

  const codeOpen = isCodeTab(tab);
  // Code tab: the project file, made from the running app the first time.
  useEffect(() => {
    if (!codeOpen || !canChange) return;
    let live = true;
    ensureProject()
      .then(async (reply) => {
        if (!live) return;
        const last = reply.versions[reply.versions.length - 1];
        if (last && !last.live) {
          const r = await request<{ file: string }>(
            "/api/projects/" + reply.project.id + "/versions/" + last.n,
          );
          if (live) setCodeFile(r.file);
        } else setCodeFile(reply.file ?? null);
      })
      .catch(() => {
        if (!live) return;
        setCodeFile(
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
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeOpen, canChange, app.id, app.release]);

  async function baseFile(): Promise<{ project: string; file: string; parts: AppFile }> {
    const reply = await ensureProject();
    const last = reply.versions[reply.versions.length - 1];
    let file = reply.file ?? "";
    if (last && (!last.live || !file)) {
      file = (
        await request<{ file: string }>(
          "/api/projects/" + reply.project.id + "/versions/" + last.n,
        )
      ).file;
    }
    return { project: reply.project.id, file, parts: parseAppFile(file) };
  }

  async function saveVersion(projectId: string, file: string, messageText: string, author: "You" | "Nexus") {
    const reply = await request<{ version: ProjectVersion }>(
      "/api/projects/" + projectId + "/versions",
      { file, message: messageText.slice(0, 120), author },
    );
    await loadVersions(projectId);
    setPreviewN(null);
    setRefused(null);
    setTab("preview");
    bumpApp((n) => n + 1);
    return reply.version;
  }

  // Ask for a change: build it, keep it as the newest version, show it. Guests
  // keep the version they have until Update.
  useEffect(() => {
    if (!chat.resume || run || !canChange || !nexusEnabled) return;
    chat.setResume(undefined);
    void change(chat.resume.request, undefined, chat.resume);
  }, [chat.resume, canChange, nexusEnabled]);

  async function change(text: string, label = "Making the change", resume?: PendingBuild) {
    const ask = text.trim();
    if (!ask || run || !canChange) return;
    if (!nexusEnabled) {
      setChangeError(
        "Chat edits are off on this server. Open Code to change the app by hand.",
      );
      return;
    }
    const controller = new AbortController();
    runRef.current = controller;
    const startedAt = resume?.startedAt ?? Date.now();
    setChangeError("");
    setLimit("");
    setDone("");
    setFailed(null);
    setRun({ label, request: ask, step: "sending", startedAt, controller });
    try {
      const base = resume ? null : await baseFile();
      const ready = (n: number) => {
        setRevision((current) => (current.trim() === ask ? "" : current));
        setDone(
          `Version ${n} is ready (took ${Math.round((Date.now() - startedAt) / 1000)} s). Guests see it after you click Update.`,
        );
      };
      if (!base || isProject(base.parts.html)) {
        const show = (steps: AgentStep[]) =>
          setRun((r) =>
            r && r.controller === controller ? { ...r, work: steps } : r,
          );
        show([]);
        const built = await runAgentBuild(
          { prompt: ask, selection: [], project: base?.project ?? project },
          controller.signal,
          show,
          { resume, checkpoint: cursor => chat.setRun({ ...cursor, request: ask, startedAt }) },
        );
        // A pure question: no version was made. Show the saved answer in chat.
        if (!built.sketch) {
          setRevision((current) => (current.trim() === ask ? "" : current));
          if (built.message) chat.addMessages([built.message]);
          await loadVersions(built.project);
          return;
        }
        chat.recordBuild(built.version, built.sketch);
        await loadVersions(built.project);
        setPreviewN(null);
        setRefused(null);
        setTab("preview");
        bumpApp((n) => n + 1);
        if (built.version) ready(built.version);
        return;
      }
      const response = await postBuild<Sketch>(
        "/api/generate",
        {
          prompt: ask,
          components: false,
          previous: base.parts.html,
          previousServer: base.parts.server,
          ...(base.parts.steps.length ? { previousSteps: base.parts.steps } : {}),
          selection: [],
          repair: false,
          provider: "nexus",
          model: "",
          key: "",
        },
        controller,
        (step) => setRun((r) => (r && r.controller === controller ? { ...r, step } : r)),
      );
      setRun((r) => (r && r.controller === controller ? { ...r, step: "saving" } : r));
      let made: AppFile;
      if (typeof response.file === "string" && response.file) {
        const p = parseAppFile(response.file);
        made = {
          ...p,
          theme: p.theme ?? base.parts.theme,
          assistant: p.assistant ?? base.parts.assistant,
          embed: p.embed ?? base.parts.embed,
          aiLimit: base.parts.aiLimit,
        };
      } else {
        made = {
          ...base.parts,
          title: response.title?.trim() || base.parts.title,
          html: response.html,
          server: (response.server ?? base.parts.server) || "",
          steps: response.steps?.length ? response.steps : base.parts.steps,
        };
      }
      const file = fileFromParts(made);
      const version = await saveVersion(base.project, file, ask, "Nexus");
      chat.recordBuild(version.n, response);
      ready(version.n);
    } catch (e) {
      const aborted =
        e instanceof DOMException
          ? e.name === "AbortError"
          : (e as Error)?.name === "AbortError";
      if (aborted) setChangeError("Stopped. Your request is still here.");
      else {
        const blocked = nexusLimit(e);
        if (blocked) setLimit(blocked.message);
        else {
          // The failure is a card in the chat: the reason in plain words and
          // one button to run the same change again. An open retry card for an
          // older failure is replaced, so only one waits at a time.
          const reason = plainReason((e as Error).message, e instanceof ApiError ? e.status : 0);
          setAsks((list) => [
            ...list.filter((a) => a.result || a.tool !== "ask_retry"),
            { id: askId(), at: Date.now(), request: ask, tool: "ask_retry", args: { reason, request: ask } },
          ]);
          setFailed({ text: ask, label });
        }
      }
    } finally {
      setRun((r) => (r?.controller === controller ? null : r));
      if (runRef.current === controller) {
        runRef.current = null;
        chat.setRun(undefined);
      }
    }
  }

  async function release(n: number) {
    if (!project || busy) return;
    setBusy("Updating…");
    setChangeError("");
    setRefused(null);
    try {
      await request("/api/apps/" + app.id + "/release", { project, version: n });
      await load();
      await loadVersions(project);
      setPreviewN(null);
      setDone(`Guests now see version ${n}.`);
      void refresh?.().catch(() => {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 400 && /launch the new version/i.test(e.message))
        setRefused(n);
      else setChangeError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function restore(n: number) {
    if (!project || busy) return;
    setBusy("Restoring…");
    setChangeError("");
    try {
      await request("/api/projects/" + project + "/restore", { n });
      await loadVersions(project);
      setPreviewN(null);
      setTab("preview");
      setDone(`Restored version ${n} as a new version. Guests still see version ${liveVersion?.n ?? 1}.`);
    } catch (e) {
      setChangeError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function rename() {
    const next = title.trim();
    if (!next || next === app.title || !canChange) {
      setTitle(app.title);
      return;
    }
    try {
      const base = await baseFile();
      await saveVersion(base.project, fileFromParts({ ...base.parts, title: next }), "Renamed to " + next, "You");
    } catch (e) {
      setChangeError((e as Error).message);
      setTitle(app.title);
    }
  }

  // A card in the chat was answered. Try again runs the same change; Dismiss
  // keeps the request in the box.
  function answerAsk(id: string, result: AskAnswer) {
    const ask = asks.find((a) => a.id === id);
    setAsks((list) => list.map((a) => (a.id === id ? ({ ...a, result } as Ask) : a)));
    if (ask?.tool !== "ask_retry" || result.kind !== "retry") return;
    const same = failed?.text === ask.args.request ? failed : null;
    setFailed(null);
    if (result.again) void change(ask.args.request, same?.label);
  }

  async function changeEnds(next: number) {
    const updated = await request<AppRun>(path + "/deadline", {
      deadline: next,
    });
    setApp(updated);
    setClock(Date.now());
    setDone(`Ends ${endsLine(updated.deadline)}.`);
    void refresh?.().catch(() => {});
  }

  async function publishAsNew(n: number) {
    if (!project || !reuse) return;
    try {
      const r = await request<{ file: string }>("/api/projects/" + project + "/versions/" + n);
      reuse(sketchFrom(r.file, app));
    } catch (e) {
      setChangeError((e as Error).message);
    }
  }

  const turns: Turn[] = useMemo(() => {
    if (!versions.length && !messages.length)
      return [
        {
          id: "live",
          answer: finished ? "Published. The app is closed now." : "Published.",
          version: app.release || 1,
          at: app.createdAt,
          tag: finished ? undefined : "Guests see this",
          tagLive: true,
        },
      ];
    const versionTurns = versions.map((v) => {
      const plain = plainMessages[v.message];
      const restored = /^Restored version \d+/.test(v.message);
      const turn: Turn = {
        id: String(v.n),
        request: plain || restored ? undefined : v.message,
        answer: plain ?? (restored ? undefined : v.said?.summary) ?? (restored ? v.message + "." : v.author === "Nexus" ? (v.n === versions[0].n ? "Built the app." : "Made the change.") : "Saved your change."),
        markdown: v.said?.answer || undefined,
        version: v.n,
        at: v.at,
        meta: v.author === "Nexus" ? "Nexus Auto" : v.author,
        plan: v.said?.plan,
        needs: v.said?.needs,
        cannot: v.said?.cannot,
        ...(last?.version === v.n ? last : {}),
        tagLive: v.live,
        tag: v.live
          ? finished
            ? "Last live version"
            : "Guests see this"
          : v.n === pendingN
            ? "Not sent to guests yet"
            : undefined,
      };
      return turn;
    });
    return mergeChat(versionTurns, messages.map(messageTurn));
  }, [versions, messages, last, finished, pendingN, app.release, app.createdAt]);
  const latestVersionId =
    [...turns].reverse().find((t) => t.version !== undefined)?.id ??
    turns[turns.length - 1]?.id ??
    null;

  const progress: Progress | null = run
    ? {
        label: run.label,
        work: run.work,
        seconds: Math.max(0, Math.floor((clock - run.startedAt) / 1000)),
        onStop: () => run.controller.abort(),
        steps: (
          [
            ["sending", "Sending your request"],
            ["waiting", "Nexus Auto is writing the change"],
            ["checking", "Checking the result"],
            ["saving", "Saving it as a new version"],
          ] as const
        ).map(([, label], i, all) => {
          const at = all.findIndex(([s]) => s === run.step);
          return { label, state: i < at ? "done" : i === at ? "now" : "next" };
        }),
      }
    : null;

  // An app with a server action keeps records even before the first one.
  const keeps =
    !!(app.server || app.serverEnabled) || /\buntl\.save\b/.test(app.html || "");
  // A closed app's Records tab reads the kept tables from the outcome: the
  // owner table route refuses closed apps, and the outcome has the rows.
  const recordTables = finished ? (outcome?.tables ?? []) : tables;
  const recordTableNames = finished
    ? recordTables.map((t) =>
        plainTableName(
          t.name,
          recordTables.map((item) => item.name),
        ),
      )
    : tableNames;
  const records = finished
    ? (outcome?.records ?? null)
    : !assigned && !keeps && !ownerRecords && tables.length === 0 && !app.summary && !app.questions?.length
      ? null
      : ownerRecords
        ? ownerRecords.records.length
        : tables.reduce((n, t) => n + t.rows.length, 0);
  const tabs: { id: ViewTab; count?: number }[] = [
    ...(finished ? [{ id: "outcome" as const }] : [{ id: "preview" as const }]),
    ...(canChange || archivedVersion ? [{ id: "split" as const }, { id: "code" as const }] : []),
    ...(records !== null || finished ? [{ id: "records" as const, count: records ?? undefined }] : []),
    ...(!finished ? [{ id: "activity" as const }] : []),
    { id: "history" as const },
  ];

  const linkNote = assigned
    ? "Only the people you chose can open it. They sign in first."
    : app.shareWith === "owner"
      ? "Only owners of this workspace can open it after signing in. This is a private preview."
      : app.shareWith === "workspace"
        ? "Only members of this workspace can open it after signing in. Nobody outside the workspace can."
        : external
          ? "Anyone with the link. The link is public: people can open it and save answers until it ends."
          : "Anyone with the link. Works for people who can reach this server.";
  const verified = app.verification
    ? ` ${app.verification.checks.length} ${app.verification.checks.length === 1 ? "view" : "views"} reviewed before launch${app.verification.checks.every((c) => c.compared) ? ", replay matched" : ""}.`
    : "";
  // Facts the old share panel gave beside the end date; they stay next to the link.
  const linkFacts = (serverApp ? " Its server action decides what is saved." : "") + verified;

  // Rare things. Open, Share, Extend and Close are on the page itself.
  const moreItems: MenuItem[] = [
    ...(canChange && nexusEnabled
      ? [
          { heading: "Translate" },
          ...translateLanguages.map((language) => ({
            label: "Translate to " + language,
            icon: Languages,
            disabled: !!run,
            onSelect: () =>
              void change(
                `Translate every visible label, button, placeholder and message to ${language}; keep the code, ids, data keys and behaviour unchanged.`,
                `Translating to ${language}`,
              ),
          })),
          { heading: "App" },
        ]
      : []),
    ...(canChange
      ? [
          {
            label: "GitHub",
            icon: GitBranch,
            onSelect: () => {
              void ensureProject()
                .then((r) => setGithubProject(r.project.id))
                .catch(() => {});
            },
          },
        ]
      : []),
    ...(reuse ? [{ label: "Reuse as a new app", icon: Layers3, onSelect: () => reuse(app) }] : []),
    ...skill.items,
    { label: "Results report", icon: FileText, onSelect: () => window.open("#report/" + app.id, "_blank", "noopener") },
    ...(finished && app.version > 0
      ? [{ label: "Send to Sheets", icon: ExternalLink, onSelect: () => showSheets(true) }]
      : []),
    ...(evidence ? [{ label: "Evidence and charges", icon: FileText, onSelect: evidence }] : []),
    ...(!finished ? [{ label: "Close app", icon: Square, onSelect: () => confirmClose(true) }] : []),
  ];

  const ends = finished
    ? "Ended."
    : assigned
      ? "Ends when the deal closes."
      : `Until ${endsLine(app.deadline)}.`;
  // Share is a small popover: the link, who can open it, Access settings.
  // It sits inside the top bar next to its button, like the draft editor's
  // Publish popover, so the editor's stacking context keeps it above the stage.
  const openAccess = () => {
    setShare(false);
    setAccessSheet(true);
  };
  const sharePanel = finished ? null : (
    <SharePanel
      onClose={() => setShare(false)}
      title={title}
      url={assigned ? undefined : url}
      justPublished={!!published}
      autoCopied={published?.copied}
      linkNote={linkNote + linkFacts}
      ends={ends}
      ownerLine="Owner: you"
      onOpenAccess={openAccess}
      access={
        assigned ? (
          <AccessManager app={app} reload={load} />
        ) : shared ? (
          <SharedAccess app={app} />
        ) : undefined
      }
    />
  );
  const shareSheet = finished ? null : (
    <>
      <AccessSheet
        app={app}
        open={accessSheet}
        onOpenChange={setAccessSheet}
        url={assigned ? undefined : url}
        justPublished={false}
        autoCopied={false}
        linkNote={linkNote + linkFacts}
        onSaveEnds={assigned ? undefined : changeEnds}
        embed={
          !assigned && !shared && app.token ? (
            <>
              <EmbedLinkSnippet app={app} bare />
              <EmbedAuth app={app} />
            </>
          ) : undefined
        }
        domain={!assigned && !shared && app.token ? <SiteDomain app={app} reload={load} /> : undefined}
        assigned={
          assigned ? (
            <AccessManager app={app} reload={load} />
          ) : shared ? (
            <SharedAccess app={app} />
          ) : undefined
        }
        reload={load}
        loadFields={async () => textFields((await baseFile()).parts.tables)}
        loadDefaultRule={async () => defaultRuleOf((await baseFile()).parts.html)}
        onCloseApp={() => {
          setAccessSheet(false);
          confirmClose(true);
        }}
      />
    </>
  );

  const leaveCode = () => !codeOpen || codeGuard.leave();
  const previewParsed = useMemo(() => {
    if (!previewFile) return null;
    try {
      return parseAppFile(previewFile.file);
    } catch {
      return null;
    }
  }, [previewFile]);
  const showingOther = shownN !== null && shownN !== liveVersion?.n && !finished;

  const banner = (
    <>
      {changeError && (
        <div className="ed-bar is-error" role="alert">
          <span>{changeError}</span>
          <span className="ed-bar-actions">
            <button className="u-link" onClick={() => setChangeError("")}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      {error && (
        <div className="ed-bar is-error" role="alert">
          <span>{error}</span>
          <button className="u-link" onClick={() => fail("")}>
            Dismiss
          </button>
        </div>
      )}
      {refused !== null && (
        <div className="ed-bar is-warn" role="alert">
          <span>
            This change alters how the app saves, so it needs a new app. Guests
            keep version {liveVersion?.n ?? 1} and its records.
          </span>
          {reuse && (
            <button className="u-link" onClick={() => void publishAsNew(refused)}>
              Publish as a new app
            </button>
          )}
        </div>
      )}
      {updated && !finished && (
        <div className="ed-bar" role="status">
          <span>This app was updated.</span>
          <button className="u-link" onClick={onReloadUpdated}>
            Reload
          </button>
        </div>
      )}
      {newer && !finished && (
        <div className="ed-bar" role="status">
          <span>New answers came in. Reloading replaces anything typed here but not saved.</span>
          <button className="u-link" onClick={() => void load()}>
            Show latest
          </button>
        </div>
      )}
      {tab === "preview" && showingOther && refused === null && (
        <div className="ed-bar is-pending" role="status">
          <span>
            {shownN === pendingN
              ? `Previewing version ${shownN}. Guests still see version ${liveVersion?.n ?? 1}.`
              : `Previewing version ${shownN}. Guests see version ${liveVersion?.n ?? 1}.`}
          </span>
          {shownN === pendingN ? (
            <button
              className="u-link"
              disabled={!!busy || !!run}
              onClick={() => void release(pendingN!)}
            >
              Update
            </button>
          ) : (
            <span className="ed-bar-actions">
              <button className="u-link" disabled={!!busy} onClick={() => void restore(shownN!)}>
                Restore
              </button>
              <button className="u-link" onClick={() => setPreviewN(liveVersion?.n ?? null)}>
                Show what guests see
              </button>
            </span>
          )}
        </div>
      )}
    </>
  );

  const appPreview = (parsed: AppFile) => {
    // Split view runs the draft against in-memory tables, never the live
    // endpoints. An ended app has no active data link.
    if (archivedVersion || (parsed.tables && parsed.html.includes('id="untl-poc"'))) {
      const html = writeAppFile(parsed);
      return (
        <Frame
          key={html}
          scope={{ data: {}, links: [] }}
          html={html}
          preview={{
            tables: parsed.tables,
            functions: parsed.functions as PreviewTables["functions"],
          }}
        />
      );
    }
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
          usesRecords(parsed.html, steps)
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
  };
  let stage: ReactNode;
  if (tab === "outcome")
    stage = (
      <ClosePage
        app={app}
        tables={recordTables}
        outcome={outcome}
        again={again}
        reuse={reuse}
        onRecords={() => setTab("records")}
      />
    );
  else if (tab === "activity")
    stage = (
      <div className="ed-activity">
        <ActivityFeed
          app={app}
          versions={versions}
          records={records}
          version={liveVersion?.n ?? (app.release || undefined)}
        />
      </div>
    );
  else if (tab === "records")
    stage = (
      <LiveRecords
        app={app}
        setApp={setApp}
        path={path}
        request={request}
        load={load}
        refresh={refresh}
        back={back}
        ownerRecords={ownerRecords}
        tables={recordTables}
        tableNames={recordTableNames}
        loadingOutcome={finished && !outcomeDone}
        newer={newer}
        nexusEnabled={nexusEnabled}
        onUseTable={(i) => {
          setTableName(clipUnits(app.title + " " + (recordTableNames[i] ?? "results"), 100));
          setTableError("");
          chooseTable(i);
        }}
        onSheets={() => showSheets(true)}
        again={again}
        onUse={onUse}
      />
    );
  else if (tab === "history")
    stage = (
      <HistoryView
        project={project}
        versions={versions}
        busy={!!busy || !!run}
        onPreview={finished ? undefined : (n) => {
          setPreviewN(n);
          setTab("preview");
        }}
        onRestore={canChange ? (n) => void restore(n) : undefined}
        onRelease={canChange ? (n) => void release(n) : undefined}
      />
    );
  else if (codeOpen && (canChange || archivedVersion))
    stage =
      !archivedVersion && codeFile === null ? (
        <div className="ed-empty">
          <strong>Opening the code…</strong>
        </div>
      ) : (
        <ProjectCode
          archivedVersion={archivedVersion}
          split={tab === "split"}
          onPreview={() => setTab("split")}
          projectId={project}
          refresh={versions.length}
          preview={(file) => appPreview(parseAppFile(file))}
          onSaved={() => void loadVersions(project)}
          onDirty={codeGuard.onDirty}
          fallback={archivedVersion || codeFile === null ? (
            <p className="ed-empty">This version has no project files.</p>
          ) : (
            <CodeView
              split={tab === "split"}
              mode="app"
              projectId={project}
              appId={app.id}
              appRelease={app.release}
              pendingVersion={pendingN}
              liveHref={url}
              initialFile={codeFile}
              preview={appPreview}
              onProject={(id) => setProject(id)}
              onApply={() => void loadVersions(project)}
              onReleased={async () => {
                await load();
                await loadVersions(project);
              }}
              onClose={() => {
                setTab("preview");
                void loadVersions(project);
              }}
              bare
              onDirty={codeGuard.onDirty}
            />
          )}
        />
      );
  else if (tab === "preview" && bundle && previewN === null)
    stage = (
      <>
        <Frame key={bundle.url} scope={app} html={bundle.html} preview={bundle.preview} />
        <Updating />
      </>
    );
  else if (showingOther && previewParsed) {
    const steps = (previewParsed.steps as StepDef[]).length
      ? (previewParsed.steps as StepDef[])
      : extractSteps(writeAppFile(previewParsed));
    stage = (
      <Frame
        key={"v" + shownN}
        scope={app}
        initial={app.state}
        html={writeAppFile(previewParsed)}
        server={previewParsed.server.trim().length > 0}
        records={
          usesRecords(previewParsed.html, steps)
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
  } else if (showingOther)
    stage = (
      <div className="ed-empty">
        <strong>Opening version {shownN}…</strong>
      </div>
    );
  else stage = liveFrame;

  const endsShort = new Date(app.deadline).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  return (
    <>
      {githubProject && (
        <Modal title="GitHub" close={() => setGithubProject(null)}>
          <GitHubSync
            projectId={githubProject}
            refresh={versions.length}
            onPulled={() => {
              void loadVersions(githubProject);
              bumpApp((n) => n + 1);
            }}
          />
        </Modal>
      )}
      <EditorShell
        label="App editor"
        back={() => {
          if (codeOpen && !codeGuard.leave()) return;
          back?.();
        }}
        backLabel="All apps"
        title={title}
        onTitle={canChange ? setTitle : undefined}
        onTitleDone={() => void rename()}
        titleReadOnly={!canChange}
        state={finished ? "Closed" : `Live, ends ${endsShort}`}
        onSaveEnds={finished || assigned ? undefined : changeEnds}
        untilExtra={
          !finished && !assigned ? (
            <KeepRunningPrompt app={app} variant="popover" onExtend={changeEnds} />
          ) : undefined
        }
        onCloseApp={finished ? undefined : () => confirmClose(true)}
        contract={
          <Contract
            app={app}
            version={liveVersion?.n}
            versions={versions.length}
            onAccess={finished ? undefined : openAccess}
            onHistory={() => {
              if (leaveCode()) setTab("history");
            }}
            onCode={() => setTab("code")}
            onPreview={() => {
              if (leaveCode()) setTab("preview");
            }}
          />
        }
        tone={finished ? "closed" : "live"}
        initialPane="app"
        chatEnabled={canChange && nexusEnabled}
        tabs={tabs}
        tab={tab}
        onTab={(t) => {
          if (codeOpen && !isCodeTab(t) && !codeGuard.leave()) return;
          setTab(t);
          if (t === "preview") setPreviewN(null);
        }}
        device={device}
        onDevice={setDevice}
        onReload={() => bumpApp((n) => n + 1)}
        openHref={finished || !url ? undefined : url}
        primary={
          finished ? (
            again ? (
              <Button type="button" className="ed-primary" onClick={() => again(app)}>
                Run again
              </Button>
            ) : null
          ) : pendingN !== null ? (
            <>
              <div className="ed-publish">
                <Button
                  type="button"
                  variant="outline"
                  className="ed-primary"
                  aria-expanded={share}
                  aria-haspopup="dialog"
                  onClick={() => setShare((v) => !v)}
                >
                  Share
                </Button>
                {share && sharePanel}
              </div>
              <Button
                type="button"
                className="ed-primary"
                disabled={busy === "Updating…" || !!run}
                onClick={() => void release(pendingN)}
              >
                {busy === "Updating…" ? "Updating…" : `Update to version ${pendingN}`}
              </Button>
            </>
          ) : (
            <div className="ed-publish">
              <Button
                type="button"
                className="ed-primary"
                aria-expanded={share}
                aria-haspopup="dialog"
                onClick={() => setShare((v) => !v)}
              >
                Share
              </Button>
              {share && sharePanel}
            </div>
          )
        }
        more={<MoreMenu items={moreItems} />}
        showApp={showApp}
        banner={banner}
        chat={
          <Conversation
            turns={turns}
            asks={asks}
            onAnswer={answerAsk}
            viewing={previewN !== null ? String(previewN) : pendingN !== null ? String(pendingN) : null}
            latestId={latestVersionId}
            onView={
              finished
                ? undefined
                : (id) => {
                    if (!leaveCode()) return;
                    const n = Number(id);
                    setTab("preview");
                    bumpApp((x) => x + 1);
                    if (id === "live" || n === liveVersion?.n) setPreviewN(liveVersion?.n ?? null);
                    else setPreviewN(n);
                  }
            }
            onRestore={canChange && project ? (id) => void restore(Number(id)) : undefined}
            restoreDisabled={!!busy || !!run}
            pending={run?.request}
            progress={progress}
            notes={
              <>
                {limit && (
                  <NexusLimit
                    message={`${limit} Your request is still here.`}
                    offer={[]}
                    onPath={() => {}}
                    close={() => setLimit("")}
                  />
                )}
                {done && (
                  <p className="ed-note is-done" role="status">
                    {done}
                  </p>
                )}
                {message && !done && (
                  <p className="ed-note" role="status">
                    {message === "Saved"
                      ? "Saved from the preview. It is a real record in Records."
                      : message}
                  </p>
                )}
              </>
            }
            suggestions={
              canChange && nexusEnabled && !revision.trim()
                ? suggestFor(app.html, undefined, turns[0]?.request).filter(
                    (s) => !turns.some((t) => t.request === s),
                  )
                : []
            }
            onSuggest={(text) => {
              setRevision(text);
              window.requestAnimationFrame(() => input.current?.focus());
            }}
            composer={
              <Composer
                value={revision}
                onChange={(v) => {
                  setRevision(v);
                  setChangeError("");
                }}
                onSend={() => void change(revision)}
                onStop={() => run?.controller.abort()}
                busy={!!run}
                disabled={!canChange || !nexusEnabled}
                placeholder={
                  !canChange
                    ? "This app cannot change"
                    : nexusEnabled
                      ? "Ask for a change…"
                      : "Chat edits are off"
                }
                inputRef={input}
              />
            }
          />
        }
      >
        {stage}
      </EditorShell>
      {shareSheet}
      {skill.modal}
      {voiceSheet}
      {closing && (
        <Modal title="Close this app?" close={() => confirmClose(false)}>
          <p>
            The link stops working.{" "}
            {app.retentionDays
              ? "Untl deletes the results " + period(app.retentionDays) + "."
              : "The results stay here."}{" "}
            Closing cannot be undone.
          </p>
          <div className="studio-footer">
            <button className="u-link" onClick={() => confirmClose(false)}>
              Cancel
            </button>
            <button
              className="ed-confirm-danger"
              disabled={closingBusy}
              onClick={async () => {
                setClosingBusy(true);
                try {
                  const closed = await api<AppRun>(path + "/close", {});
                  setApp(closed);
                  setTab("outcome");
                  await refresh?.();
                } catch (e) {
                  fail((e as Error).message);
                } finally {
                  setClosingBusy(false);
                  confirmClose(false);
                }
              }}
            >
              {closingBusy ? "Closing…" : "Close and keep results"}
            </button>
          </div>
        </Modal>
      )}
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
      {table !== null && recordTables[table] && (
        <Modal title="Save results as data" close={() => chooseTable(null)}>
          <p>
            Only save fields you may reuse. You can pick fields before
            attaching this source.
          </p>
          <label>
            Source name
            <input
              maxLength={100}
              value={tableName}
              onChange={(e) => setTableName(e.target.value)}
            />
          </label>
          <p className="studio-note">
            Fields: {Object.keys(recordTables[table].rows[0]).map(plainFieldName).join(", ")}
          </p>
          {tableError && <p role="alert">{tableError}</p>}
          <div className="studio-footer">
            <button className="u-link" onClick={() => chooseTable(null)}>
              Cancel
            </button>
            <button
              disabled={tableBusy || !tableName.trim()}
              className="u-primary"
              onClick={async () => {
                const t = recordTables[table];
                setTableBusy(true);
                try {
                  const s = await api<{ id: string }>("/api/datasets", {
                    name: tableName.trim(),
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
                  setTableError((e as Error).message);
                } finally {
                  setTableBusy(false);
                }
              }}
            >
              Save and use
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

