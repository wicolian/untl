import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentStep, ProjectMessage } from "./agentBuild";
import type { BuildCursor } from "./editor/agui";
import type { Ask } from "./editor/asks";
import type { Turn } from "./editor/Conversation";
import { receiptLine } from "./receipt";
import type { Sketch } from "./v2types";
import { useWorkspaceId } from "./role";

export type PendingBuild = BuildCursor & { request: string; startedAt: number };
type Log = Pick<Turn, "version" | "work" | "workMs" | "meta">;
type Chat = {
  messages: ProjectMessage[];
  asks: Ask[];
  last?: Log;
  run?: PendingBuild;
};

export function mergeChat<T extends { id: string | number; at: number }>(...lists: T[][]): T[] {
  return [...new Map(lists.flat().map(item => [item.id, item])).values()]
    .sort((a, b) => a.at - b.at);
}

export function messageTurn(m: ProjectMessage): Turn {
  return { id: "m" + m.id, request: m.question, answer: "", markdown: m.answer,
    at: m.at, meta: !m.author || m.author === "Nexus" ? "Nexus Auto" : m.author };
}

function visibleSteps(steps?: AgentStep[]) {
  return steps?.slice(-200).map(({ id, kind, state, text, ms, detail, previewUrl }) =>
    ({ id, kind, state, text: kind === "reason" || kind === "think" ? "" : text, ms,
      ...(kind === "cite" ? { detail } : {}),
      ...(kind === "build" && previewUrl && /^events\?preview=\d+$/.test(previewUrl) ? { previewUrl } : {}) }));
}

// Only the text and cards shown in the conversation. Never serialize a run
// input, project file, selection, API credentials or preview rows.
function snapshot(chat: Chat): Chat {
  const latest = new Set([...chat.messages, ...chat.asks].sort((a, b) => a.at - b.at).slice(-200));
  const messages = chat.messages.filter(m => latest.has(m))
    .map(({ id, at, question, answer, author }) => ({ id, at, question, answer, author }));
  const asks = chat.asks.filter(a => latest.has(a)).map(a => {
    if (a.tool === "ask_access") return { ...a, args: { ...a.args, rows: [] } };
    if (a.tool === "ask_api") return {
      ...a, args: { ...a.args, url: undefined, path: undefined },
      result: a.result && "endpoint" in a.result
        ? { ...a.result, endpoint: "", path: "", params: [] } : a.result,
    };
    return a;
  });
  const last = chat.last && { ...chat.last, work: visibleSteps(chat.last.work) };
  const run = chat.run && { ...chat.run, steps: visibleSteps(chat.run.steps) };
  return JSON.parse(JSON.stringify({ messages, asks, last, run }, (name, value) => {
    if (/^(key|secret|token|authorization|password|images)$/i.test(name)) return undefined;
    if (typeof value !== "string" || name === "runId") return value;
    return value
      .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[hidden]@")
      .replace(/(https?:\/\/[^\s?#]+)[?#]\S+/gi, "$1")
      .replace(/(bearer\s+|(?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"'&]+/gi, "$1[hidden]")
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\b[\da-f]{64}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi, "[hidden]");
  }));
}

let database: Promise<IDBDatabase> | undefined;
async function transaction<T>(action: (store: IDBObjectStore) => IDBRequest<T>) {
  try {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("untl-chat", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("threads");
      open.onsuccess = () => resolve(open.result);
      open.onerror = open.onblocked = () => reject();
    });
    const db = await database;
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("threads", "readwrite");
      const request = action(tx.objectStore("threads"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject();
    });
  } catch {
    // Storage may be denied or full. The editor still works in memory.
    return undefined;
  }
}

const get = (workspace: string, key: string) =>
  transaction<Chat>(store => store.get([workspace, key]));
function put(workspace: string, key: string, chat: Chat, previous?: string) {
  return transaction(store => {
    const request = store.put(snapshot(chat), [workspace, key]);
    if (previous && previous !== key && (previous.startsWith("new:") || key.startsWith("app:")))
      store.delete([workspace, previous]);
    return request;
  });
}

export function deleteAppChat(id: string | number | undefined, app: string) {
  if (id != null) return transaction(store => store.delete([String(id), "app:" + app]));
}

// /context lists all retained apps, including closed ones. A retention sweep
// can remove an app while the browser is away. Sign out removes drafts too.
const generation = new Map<string, number>();
export function clearChat(id?: string | number, retained?: Set<string>) {
  if (id == null) return;
  const workspace = String(id);
  if (!retained) generation.set(workspace, (generation.get(workspace) ?? 0) + 1);
  return transaction(store => {
    const range = IDBKeyRange.bound([workspace], [workspace, []]);
    const request = store.openKeyCursor(range);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const [, key] = cursor.key as string[];
      if (!retained || (key.startsWith("app:") && !retained.has(key.slice(4)))) store.delete(cursor.key);
      cursor.continue();
    };
    return request;
  });
}

export function useChat(key: string) {
  const id = useWorkspaceId();
  const workspace = String(id);
  const [messages, setMessages] = useState<ProjectMessage[]>([]);
  const [asks, setAsks] = useState<Ask[]>([]);
  const [last, setLast] = useState<Log>();
  const [run, setRun] = useState<PendingBuild>();
  const [resume, setResume] = useState<PendingBuild>();
  const [loaded, setLoaded] = useState("");
  const previous = useRef(key);
  const epoch = useRef(generation.get(workspace));
  const scope = useRef(workspace);
  const moved = useRef(false);
  const populated = useRef(false);
  const checkpoint = useRef<BuildCursor | undefined>(undefined);
  const flush = useRef<() => void>(() => {});
  useEffect(() => {
    if (id == null || scope.current !== workspace) return;
    let active = true;
    void get(workspace, key).then(saved => {
      if (!active) return;
      if (saved) {
        populated.current = true;
        setMessages(list => mergeChat(saved.messages, list));
        setAsks(list => mergeChat(saved.asks, list));
        setLast(current => current ?? saved.last);
        setRun(current => current ?? saved.run);
        setResume(saved.run);
      }
      setLoaded(key);
    });
    return () => { active = false; };
  }, [workspace, id, key]);

  useLayoutEffect(() => {
    if (loaded !== key || moved.current || scope.current !== workspace) return;
    if (!populated.current && !messages.length && !asks.length && !last && !run) return;
    populated.current = true;
    const save = () => {
      if (moved.current || epoch.current !== generation.get(workspace)) return;
      void put(workspace, key, { messages, asks, last, run }, previous.current).then(saved => {
        if (saved && key.startsWith("new:") && location.hash === "#create" && !moved.current)
          history.replaceState({ ...history.state, untlChat: key.slice(4) }, "");
      });
      previous.current = key;
      checkpoint.current = run;
      flush.current = () => {};
    };
    flush.current = save;
    // A reload can beat pagehide writes. Commit the first cursor, the first
    // completed step, terminal state and key transitions before paint.
    const prior = checkpoint.current;
    if (previous.current !== key || prior?.runId !== run?.runId ||
        (run?.steps.length && !prior?.steps.length)) return save();
    const timer = window.setTimeout(save, 100);
    return () => window.clearTimeout(timer);
  }, [loaded, key, workspace, messages, asks, last, run]);
  useEffect(() => {
    const save = () => flush.current();
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);

  function reset() {
    flush.current();
    setMessages([]);
    setAsks([]);
    setLast(undefined);
    setRun(undefined);
    setResume(undefined);
    populated.current = false;
    previous.current = "";
  }
  function publish(app: string) {
    moved.current = true;
    if (id != null && epoch.current === generation.get(workspace))
      return put(workspace, "app:" + app, { messages, asks, last }, previous.current);
  }
  function addMessages(incoming: ProjectMessage[] = []) {
    if (incoming.length) setMessages(list => mergeChat(list, incoming));
  }
  function recordBuild(version: number | undefined, sketch: Sketch) {
    const { work, receipt } = sketch;
    setLast({ version, work, workMs: receipt?.ms,
      meta: receipt ? receiptLine({ ...receipt, costUsd: undefined }) : sketch.model });
  }
  return { messages, addMessages, asks, setAsks, last, recordBuild, setRun, resume, setResume, publish, reset };
}
