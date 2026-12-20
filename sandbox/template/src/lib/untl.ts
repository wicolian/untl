// Typed access to the Untl bridge. Locked: the agent may import this file but not change it.
//
// The page runs in a sandboxed frame. Before any script of the page runs, the host defines
// window.untl (see web/src/frameBoot.ts). Nothing here talks to the network: every call goes
// through that bridge, so saved data survives a reload and every viewer sees the same state.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** One row of an attached dataset. Only the selected columns are present. */
export type Row = Readonly<Record<string, unknown>>;
/** A relationship between two attached datasets. */
export type Link = Readonly<{ from: string; fromField: string; to: string; toField: string; label: string }>;
export type Fields = Record<string, unknown>;

/** The result of an AI step on one record. */
export type AiResult = Readonly<{
  status: "running" | "done" | "failed";
  output?: Readonly<Record<string, unknown>>;
  error?: string;
}>;

/** The result of a write action (`act`) on one record. */
export type ActionDone = Readonly<{
  status: "running" | "done" | "failed";
  at?: number;
  url?: string;
  error?: string;
}>;

/** A live record. `at` and `updated` are milliseconds since 1970. */
export type UntlRecord<F extends Fields = Fields> = Readonly<{
  id: string;
  at: number;
  updated?: number;
  v: number;
  fields: Readonly<F>;
  ai?: Readonly<Record<string, AiResult>>;
  done?: Readonly<Record<string, ActionDone>>;
}>;

/** One outside connection as the page may know it. Labels only, never tokens. */
export type ConnectionInfo = Readonly<{ status: string; label: string }>;

/** The connection statuses of this app: "connected", "public" or "missing". */
export type Connections = Readonly<{
  github: ConnectionInfo;
  slack: ConnectionInfo;
  notes: ConnectionInfo;
  postgres: ConnectionInfo;
  http: ConnectionInfo;
  jira: ConnectionInfo;
}>;

/** The output of an "all" step, by step name. */
export type StepReport = Readonly<{ output: Readonly<Record<string, unknown>>; at: number; count: number }>;
export type AiAllowance = Readonly<{ used: number; limit: number; available: boolean }>;

/** A change the assistant proposes. Apply it only after the person chooses Apply. */
export type AssistAction = Readonly<
  | { op: "add"; fields: Readonly<Fields>; label: string }
  | { op: "update"; id: string; fields: Readonly<Fields>; label: string }
  | { op: "run"; step: string; id?: string; label: string }
>;

/** Apply one assistant action. Call it only from the person's Apply click. */
export function applyAction(action: AssistAction): Promise<unknown> {
  if (action.op === "add") return records.add({ ...action.fields });
  if (action.op === "update") return records.update(action.id, { ...action.fields });
  if (action.op === "run" && action.id) return records.run(action.step, action.id);
  if (action.op === "run") return records.report(action.step);
  return Promise.reject(new Error("Unknown action."));
}

type RecordsBridge = {
  readonly all: readonly UntlRecord[];
  onChange(fn: (records: readonly UntlRecord[]) => void): () => void;
  readonly ready: Promise<readonly UntlRecord[]>;
  add(fields: Fields, options?: { auto?: boolean }): Promise<UntlRecord>;
  update(id: string, fields: Fields): Promise<UntlRecord>;
  run(step: string, id: string): Promise<UntlRecord>;
  report(step: string): Promise<StepReport>;
  readonly reports: Readonly<Record<string, StepReport>>;
  readonly ai: AiAllowance;
};

/** One row of an app table. `id` is set by the server; other keys are the table's columns. */
export type UntlRow = Readonly<{ id: string } & Record<string, Json>>;

/** @deprecated Saved projects only. Use UntlRow alongside the TableRow component. */
export type TableRow = UntlRow;

/** This app's tables and server functions. Writes only happen through call(). */
export type TablesBridge = {
  read(name: string): Promise<readonly UntlRow[]>;
  call(name: string, input: Record<string, unknown>, options?: ActionOptions): Promise<unknown>;
};

/** What a named action may ask for besides its input (see "reason" and "confirm" in src/untl.json). */
export type ActionOptions = { reason?: string; confirmed?: boolean };

/** The signed-in person opening this app. Present when the app is shared with
 * the workspace or its owners; undefined on a public link. */
export type UntlUser = Readonly<{
  id: string;
  email: string;
  name?: string;
  role?: string;
}>;

/** Someone who can open this app, by name and email. Only present for an app
 * shared with the workspace or its owners, never on a public link. */
export type UntlPerson = Readonly<{
  id: string;
  name: string;
  email: string;
  role: string;
}>;

/** The bridge exactly as the host defines it on window.untl. */
export type UntlBridge = {
  readonly data: Readonly<Record<string, readonly Row[]>>;
  readonly links: readonly Link[];
  readonly state: Readonly<Record<string, unknown>>;
  readonly server: boolean;
  save(next: Record<string, unknown>): Promise<Record<string, unknown>>;
  run(input: Record<string, unknown>): Promise<unknown>;
  readonly user?: UntlUser;
  readonly people?: readonly UntlPerson[];
  readonly records?: RecordsBridge;
  readonly tables?: TablesBridge;
  readonly connections?: Connections;
  act?(action: string, id: string): Promise<UntlRecord>;
  connect?(name: string): void;
  ask?(question: string): Promise<{ answer: string; actions: AssistAction[] }>;
  listen?(): Promise<{ text: string; language: string }>;
};

declare global {
  interface Window {
    readonly untl?: UntlBridge;
  }
}

/** The bridge, or undefined when the page is opened outside Untl. */
export function bridge(): UntlBridge | undefined {
  return typeof window === "undefined" ? undefined : window.untl;
}

/** The signed-in person opening this app, or undefined on a public link or in
 * preview. Stamp every write with this person: never hard-code "team". */
export function viewer(): UntlUser | undefined {
  const user = bridge()?.user;
  return user && typeof user.email === "string" ? user : undefined;
}

/** The display name of the signed-in person, or a fallback the page asks for
 * on a public link where nobody signs in. */
export function viewerName(fallback?: string): string {
  const user = viewer();
  return (user?.name || user?.email || fallback || "").trim();
}

/** People who can open this app: workspace members for a workspace-shared app,
 * owners for an owner-only preview. Empty on a public link, where there is no
 * list to show. Use it for owner pickers instead of asking for emails. */
export function people(): readonly UntlPerson[] {
  const list = bridge()?.people;
  return Array.isArray(list) ? list : [];
}

function need(): UntlBridge {
  const b = bridge();
  if (!b) throw new Error("Open this app in Untl to load and save data.");
  return b;
}

// ---------------------------------------------------------------- attached data (read only)

/** Rows of one attached dataset by its name. Empty when the dataset is missing. */
export function dataset<T extends Row = Row>(name: string): readonly T[] {
  const rows = bridge()?.data?.[name];
  return Array.isArray(rows) ? (rows as readonly T[]) : [];
}

/** Names of the attached datasets. */
export function datasetNames(): string[] {
  return Object.keys(bridge()?.data ?? {});
}

/** Relationships between attached datasets. */
export function links(): readonly Link[] {
  return bridge()?.links ?? [];
}

// ---------------------------------------------------------------- shared state

/** True when this app changes state only through its server action (use runAction). */
export function hasServerAction(): boolean {
  return bridge()?.server === true;
}

/** The saved shared state, the same for every viewer. Read only: save a new object instead. */
export function readState<T extends object = Record<string, unknown>>(): Readonly<T> {
  return (bridge()?.state ?? {}) as Readonly<T>;
}

const stateListeners = new Set<() => void>();
function notifyState() {
  for (const fn of [...stateListeners]) fn();
}

// One write at a time. Patches made while a save is running are merged into the next save,
// so quick clicks are never lost and two saves never race.
let pendingPatch: Record<string, unknown> | null = null;
let pendingWaiters: { resolve: (s: Record<string, unknown>) => void; reject: (e: unknown) => void }[] = [];
let writing = false;

async function flush() {
  if (writing || !pendingPatch) return;
  writing = true;
  const patch = pendingPatch;
  const waiters = pendingWaiters;
  pendingPatch = null;
  pendingWaiters = [];
  try {
    const saved = await need().save({ ...readState(), ...patch });
    notifyState();
    for (const w of waiters) w.resolve(saved);
  } catch (error) {
    notifyState();
    for (const w of waiters) w.reject(error);
  } finally {
    writing = false;
    void flush();
  }
}

/**
 * Save some keys of the shared state and keep every other key. Call it only after the
 * person acts (a click, a submit), never while the page loads. Resolves with the saved state.
 */
export function patchState(patch: Record<string, unknown>): Promise<Readonly<Record<string, unknown>>> {
  if (hasServerAction()) {
    return Promise.reject(new Error("This app saves through its server action. Use runAction(input)."));
  }
  pendingPatch = { ...(pendingPatch ?? {}), ...patch };
  const done = new Promise<Record<string, unknown>>((resolve, reject) => pendingWaiters.push({ resolve, reject }));
  void flush();
  return done;
}

/** Replace the whole shared state. Prefer patchState, which keeps keys you do not name. */
export async function saveState<T extends Record<string, unknown>>(next: T): Promise<Readonly<T>> {
  const saved = await need().save(next);
  notifyState();
  return saved as T;
}

/** Call the app's server action. The host updates the shared state from its result. */
export async function runAction<O = unknown>(input: Record<string, unknown>): Promise<O> {
  const output = await need().run(input);
  notifyState();
  return output as O;
}

function subscribeState(fn: () => void) {
  stateListeners.add(fn);
  return () => {
    stateListeners.delete(fn);
  };
}

/**
 * The shared state as React state. `patch` saves keys (see patchState); `saving` is true while a
 * write runs; `error` holds the last failed write so the page can show a small notice.
 */
export function useSharedState<T extends object = Record<string, unknown>>() {
  const state = useSyncExternalStore(subscribeState, () => readState<T>(), () => ({}) as Readonly<T>);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(0);
  const track = useCallback(async <R,>(work: () => Promise<R>): Promise<R | undefined> => {
    live.current += 1;
    setSaving(true);
    setError(null);
    try {
      return await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      live.current -= 1;
      if (live.current === 0) setSaving(false);
    }
  }, []);
  const patch = useCallback((p: Partial<T>) => track(() => patchState(p as Record<string, unknown>)), [track]);
  const run = useCallback(<O,>(input: Record<string, unknown>) => track(() => runAction<O>(input)), [track]);
  return { state, patch, run, saving, error } as const;
}

// ---------------------------------------------------------------- live records and AI steps

/** True when this app was launched with live records (it has AI steps). */
export function recordsAvailable(): boolean {
  return !!bridge()?.records;
}

function recordsApi(): RecordsBridge {
  const r = bridge()?.records;
  // This sentence also marks the page as one that uses untl.records, which the host looks for.
  if (!r) throw new Error("This app has no live records. Give it at least one AI step to use untl.records.");
  return r;
}

export const records = {
  /** All records, oldest first. */
  all: <F extends Fields = Fields>() => (bridge()?.records?.all ?? []) as readonly UntlRecord<F>[],
  /** Resolves once the first page of records has loaded. */
  ready: () => recordsApi().ready,
  /** Add a record. Record steps with auto on start by themselves after the add. */
  add: <F extends Fields>(fields: F, options?: { auto?: boolean }) =>
    recordsApi().add(fields, options) as Promise<UntlRecord<F>>,
  /** Change some fields of one record. */
  update: <F extends Fields>(id: string, fields: Partial<F>) =>
    recordsApi().update(id, fields as Fields) as Promise<UntlRecord<F>>,
  /** Run a record step again on one record (for a "Run again" button). */
  run: (step: string, id: string) => recordsApi().run(step, id),
  /** Run an "all" step and get its report (from a button only). */
  report: (step: string) => recordsApi().report(step),
  /** Latest report of each "all" step. */
  reports: () => bridge()?.records?.reports ?? {},
  /** AI allowance for this app. */
  ai: (): AiAllowance => bridge()?.records?.ai ?? { used: 0, limit: 0, available: false },
  /** Call fn after every change. Returns a function that stops listening. */
  onChange: (fn: (all: readonly UntlRecord[]) => void) => recordsApi().onChange(fn),
};

/** Live records as React state, redrawn on every change. */
export function useRecords<F extends Fields = Fields>() {
  const [all, setAll] = useState<UntlRecord<F>[]>(() => records.all<F>().slice());
  const [ready, setReady] = useState(false);
  const available = recordsAvailable();
  useEffect(() => {
    if (!available) return;
    const stop = records.onChange((list) => setAll(list.slice() as UntlRecord<F>[]));
    void records.ready().then(() => setReady(true));
    return stop;
  }, [available]);
  return {
    records: all,
    ready: available ? ready : true,
    available,
    add: records.add<F>,
    update: records.update<F>,
    run: records.run,
    report: records.report,
    reports: records.reports(),
    ai: records.ai(),
  } as const;
}

// ---------------------------------------------------------------- app tables and server functions

/** True when this app has server tables and functions (in preview or after launch). */
export function tablesAvailable(): boolean {
  return !!bridge()?.tables;
}

function tablesApi(): TablesBridge {
  const t = bridge()?.tables;
  if (!t) throw new Error("Launch the app to load its tables and server functions.");
  return t;
}

/** Read every row of one table, oldest first. */
export async function readTable<T extends UntlRow = UntlRow>(name: string): Promise<T[]> {
  if (typeof name !== "string" || !name) throw new Error("Name the table to read.");
  return (await tablesApi().read(name)).slice() as T[];
}

/**
 * Call one server function from src/untl.json with a plain object input. The function runs
 * on the server with its own transaction and enforces the app's rules. Resolves with its
 * JSON result; rejects with the plain message it threw.
 */
export async function call<O = unknown>(
  fn: string,
  input: Record<string, unknown> = {},
  options?: ActionOptions,
): Promise<O> {
  if (typeof fn !== "string" || !fn) throw new Error("Name the server function to call.");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Function input must be a plain object.");
  return (await (options ? tablesApi().call(fn, input, options) : tablesApi().call(fn, input))) as O;
}

/**
 * Rows of one app table as React state, refreshed every 2 seconds and after refresh().
 * Preview rows last until the preview reloads.
 * Call refresh() after a successful call() when you want the change at once.
 */
export function useTable<T extends UntlRow = UntlRow>(name: string) {
  const available = tablesAvailable();
  const [rows, setRows] = useState<T[]>([]);
  const [ready, setReady] = useState(!available);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const refresh = useCallback(async () => {
    if (!tablesAvailable()) return;
    try {
      const next = await readTable<T>(name);
      if (!live.current) return;
      setRows(next);
      setError(null);
    } catch (e) {
      if (!live.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (live.current) setReady(true);
    }
  }, [name]);
  useEffect(() => {
    live.current = true;
    if (!available) {
      setRows([]);
      setReady(true);
      return () => {
        live.current = false;
      };
    }
    setReady(false);
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 2000);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [available, refresh]);
  return { rows, ready, available, error, refresh } as const;
}

// ---------------------------------------------------------------- connections and actions

const MISSING: ConnectionInfo = Object.freeze({ status: "missing", label: "" });

/** Connection statuses of this app. Labels only, never tokens or ids. */
export function connections(): Connections {
  const c = bridge()?.connections;
  return {
    github: c?.github ?? MISSING,
    slack: c?.slack ?? MISSING,
    notes: c?.notes ?? MISSING,
    postgres: c?.postgres ?? MISSING,
    http: c?.http ?? MISSING,
    jira: c?.jira ?? MISSING,
  } as Connections;
}

/** Connection statuses as React state, redrawn when the host sends new ones. */
export function useConnections(): Connections {
  const [state, setState] = useState<Connections>(() => connections());
  const available = recordsAvailable();
  useEffect(() => {
    if (!available) return;
    const refresh = () => setState(connections());
    const stop = records.onChange(refresh);
    void records.ready().then(refresh);
    return stop;
  }, [available]);
  return state;
}

/** Ask the host to open the connect panel for "github", "postgres", "http", "jira" or "notes". */
export function connect(name: string): void {
  bridge()?.connect?.(name);
}

/**
 * Run a write action from src/untl.json on one record, such as posting a review.
 * The host shows what will be posted and where, outside the page, and posts only
 * after the owner confirms. Guests get "Only the app's owner can do this."
 */
export async function act(action: string, id: string): Promise<UntlRecord> {
  const b = bridge();
  if (!b?.act) throw new Error("Posting is not available here.");
  return b.act(action, id);
}

// ---------------------------------------------------------------- assistant and voice

/** True when the app may ask the assistant. */
export function canAsk(): boolean {
  return typeof bridge()?.ask === "function";
}

/** Ask the assistant about this app's records (under 500 characters). */
export function ask(question: string): Promise<{ answer: string; actions: AssistAction[] }> {
  const b = need();
  if (!b.ask) return Promise.reject(new Error("The assistant is off for this app."));
  return b.ask(question);
}

/** True when voice input is on. Hide the Speak button when it is false. */
export function canListen(): boolean {
  return typeof bridge()?.listen === "function";
}

/** Record speech and return the text. Rejects with "Cancelled" when the person stops. */
export function listen(): Promise<{ text: string; language: string }> {
  const b = need();
  if (!b.listen) return Promise.reject(new Error("Voice input is off for this app."));
  return b.listen();
}
