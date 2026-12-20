import { ApiError } from "./api";
import type {
  LiveRecord,
  RecordAi,
  RecordsAi,
  RecordsPage,
  RecordsReply,
  StepDef,
  StepReport,
} from "./liveTypes";

export type RecordsRequest = <T>(path: string, body?: unknown) => Promise<T>;

/** What the host does for `untl.act` and `untl.connect`. Missing means the page may not. */
export type FrameHands = {
  /** Live: run a write action on a record. Preview: on the in-memory record. Resolves to the action result. */
  act?: (action: string, record: LiveRecord) => Promise<RecordDone>;
  connect?: (name: string) => void;
  connections?: Record<string, { status: string; label: string }>;
  /** Preview only: real feed rows for the draft, nothing stored. */
  load?: () => Promise<LiveRecord[]>;
  /** Live owner only: pull the feeds now. Resolves to the records whose automatic steps the page runs. */
  sync?: () => Promise<string[]>;
};

export type RecordDone = {
  status: "running" | "done" | "failed";
  at?: number;
  url?: string;
  error?: string;
};

export type FrameRecords =
  | ({
      mode: "live";
      token: string;
      request: RecordsRequest;
      steps: StepDef[];
    } & FrameHands)
  | ({
      mode: "preview";
      steps: StepDef[];
      initial?: LiveRecord[];
      saveRows?: (rows: LiveRecord[]) => Promise<void>;
      preview: (body: Record<string, unknown>) => Promise<{
        output: Record<string, unknown>;
        head?: string;
        receipt?: { model?: string; tokens?: number; ms?: number };
      }>;
    } & FrameHands);

type ChildMessage = {
  id: string;
  op: "add" | "update" | "run" | "report" | "act";
  action?: string;
  fields?: Record<string, unknown>;
  rid?: string;
  step?: string;
  auto?: boolean;
};

const AUTO_DELAY_MS = 250;
const POLL_MS = 3000;
const HIDDEN_POLL_MS = 15000;
const PAGE_SIZE = 25;
const MAX_RUNS = 4;
const BUSY_TRIES = 5;

// A short rate limit is normal when many steps start together. Wait, then go on.
async function patient<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      const busy =
        error instanceof ApiError && error.status === 429 && /few seconds/i.test(error.message);
      if (!busy || attempt >= BUSY_TRIES) throw error;
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 2000));
    }
  }
}

function plainError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "");
  return message || "Could not complete that request. Try again.";
}

function hashFields(record: LiveRecord, step: StepDef): string {
  const values = step.input.map((name) =>
    record.fields[name] === undefined ? null : record.fields[name],
  );
  const text = JSON.stringify(values);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export class RecordsController {
  private map = new Map<string, LiveRecord>();
  private feedIds = new Set<string>();
  private pages = new Map<number, RecordsPage>();
  private reports: Record<string, StepReport> = {};
  private ai: RecordsAi = { used: 0, limit: 0, available: true };
  private connections: Record<string, { status: string; label: string }> = {};
  private steps: StepDef[];
  private count = 0;
  private more = false;
  private loaded = false;
  private used = false;
  private mutation = 0;
  private closed = false;
  private timer: number | undefined;
  private active = 0;
  private queue: (() => void)[] = [];
  private polling = false;
  private previewSeq = 0;
  private lastPush: string | null = null;
  // Runs by "step:record", so the page and the host never start the same one twice.
  private runs = new Map<string, Promise<LiveRecord>>();

  constructor(
    private cfg: FrameRecords,
    private send: (message: Record<string, unknown>) => void,
  ) {
    this.steps = cfg.steps;
    if (cfg.connections) this.connections = cfg.connections;
  }

  /** `untl.connect(name)`: the host opens its connect panel, owner only. */
  connect(name: string) {
    this.cfg.connect?.(name);
  }

  // `untl.act(action, id)`: the host confirms outside the frame, then posts.
  private async act(id: string, action: string, rid: string) {
    try {
      const record = this.map.get(rid);
      if (!record) throw new Error("That record was not found.");
      if (!this.cfg.act) throw new Error("Only the app's owner can do this.");
      const set = (done: RecordDone) => {
        const latest = this.map.get(rid) || record;
        const next = { ...latest, done: { ...(latest.done || {}), [action]: done } };
        this.map.set(rid, next);
        this.push();
        return next;
      };
      const done = await this.cfg.act(action, record);
      const next = set(done);
      if (done.status === "failed") throw new Error(done.error || "The action failed.");
      this.reply(id, { record: next });
    } catch (error) {
      this.reply(id, { error: plainError(error) });
    }
  }

  start() {
    if (this.cfg.mode === "preview") {
      for (const record of this.cfg.initial ?? []) {
        this.map.set(record.id, JSON.parse(JSON.stringify(record)));
        const seq = Number(String(record.id).replace(/^r/, ""));
        if (Number.isSafeInteger(seq) && seq > this.previewSeq)
          this.previewSeq = seq;
      }
      this.loaded = true;
      this.push();
      const load = this.cfg.load;
      if (load)
        void load().then((rows) => {
          if (this.closed) return;
          for (const row of rows) {
            const id = "r" + ++this.previewSeq;
            this.feedIds.add(id);
            this.map.set(id, { ...row, id });
            this.startAuto(id, true);
          }
          this.push();
        }, () => {});
      return;
    }
    // Apps with steps fetch at once. An app with no steps fetches only if it
    // touches untl.records, so old apps make no extra requests.
    if (this.steps.length > 0) void this.refresh();
    const sync = this.cfg.sync;
    if (sync)
      void sync().then(async (ids) => {
        if (this.closed || !ids.length) return;
        await this.refresh();
        // A new record, or one whose pull request moved: review it again.
        for (const id of ids) this.startAuto(id, true, true);
      }, () => {});
  }

  markUsed() {
    this.used = true;
    if (this.cfg.mode !== "live") return;
    if (!this.loaded) void this.refresh();
    else this.schedule();
  }

  stop() {
    this.closed = true;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
  }

  private all(): LiveRecord[] {
    return Array.from(this.map.values());
  }

  private push() {
    if (this.closed) return;
    const records = this.all();
    const key = JSON.stringify({ records, reports: this.reports, ai: this.ai, c: this.connections });
    if (key === this.lastPush) return;
    this.lastPush = key;
    this.send({
      push: "records",
      records,
      reports: this.reports,
      ai: this.ai,
      connections: this.connections,
    });
  }

  private reply(id: string, payload: Record<string, unknown>) {
    if (this.closed) return;
    this.send({ id, kind: "records", ...payload });
  }

  handle(message: ChildMessage) {
    this.used = true;
    const id = message.id;
    if (message.op === "act") {
      void this.act(id, message.action || "", message.rid || "");
      return;
    }
    if (this.cfg.mode === "preview") {
      void this.handlePreview(message).catch((error) => {
        this.reply(id, { error: plainError(error) });
      });
      return;
    }
    if (message.op === "add") {
      void this.add(id, message.fields || {}, message.auto);
      return;
    }
    if (message.op === "update") {
      void this.update(id, message.rid || "", message.fields || {});
      return;
    }
    if (message.op === "run" && !this.isAll(message.step || "")) {
      void this.run(id, message.step || "", message.rid || "");
      return;
    }
    if (message.op === "report" || message.op === "run") {
      void this.report(id, message.step || "");
      return;
    }
    this.reply(id, { error: "That record action is not supported." });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            const next = this.queue.shift();
            if (next) next();
          });
      };
      if (this.active < MAX_RUNS) start();
      else this.queue.push(start);
    });
  }

  // Keep connector data, action results and AI responses out of IndexedDB.
  private async saveRows() {
    if (this.closed || this.cfg.mode !== "preview" || !this.cfg.saveRows) return;
    await this.cfg.saveRows(this.all().filter(row => !this.feedIds.has(row.id))
      .map(({ id, at, updated, v, fields }) => ({ id, at, updated, v, fields })));
  }

  // Record steps still call the preview endpoint.
  private async handlePreview(message: ChildMessage) {
    const id = message.id;
    const cfg = this.cfg as Extract<FrameRecords, { mode: "preview" }>;
    if (message.op === "add") {
      const fields = message.fields || {};
      const record: LiveRecord = {
        id: "r" + ++this.previewSeq,
        at: Date.now(),
        updated: Date.now(),
        v: 1,
        fields: JSON.parse(JSON.stringify(fields)),
        ai: {},
      };
      this.map.set(record.id, record);
      this.loaded = true;
      await this.saveRows();
      this.push();
      this.reply(id, { record });
      this.startAuto(record.id, message.auto);
      return;
    }
    if (message.op === "update") {
      const current = this.map.get(message.rid || "");
      if (!current) throw new Error("That record was not found.");
      const next: LiveRecord = {
        ...current,
        fields: { ...current.fields, ...(message.fields || {}) },
        updated: Date.now(),
        v: current.v + 1,
      };
      this.map.set(next.id, next);
      await this.saveRows();
      this.push();
      this.reply(id, { record: next });
      return;
    }
    if (message.op === "run" && !this.isAll(message.step || "")) {
      const record = await this.once(message.step || "", message.rid || "");
      this.reply(id, { record });
      return;
    }
    if (message.op === "report" || message.op === "run") {
      const step = this.steps.find((item) => item.name === message.step);
      if (!step) throw new Error("This app has no step called " + message.step + ".");
      if (step.kind !== "all") throw new Error("Use run for a single-record step.");
      const records = this.all().map((record) => record.fields);
      const result = await this.enqueue(() =>
        cfg.preview({
          steps: cfg.steps,
          step: step.name,
          records,
        }),
      );
      const report: StepReport = {
        output: result.output || {},
        at: Date.now(),
        count: records.length,
      };
      this.reports = { ...this.reports, [step.name]: report };
      this.push();
      this.reply(id, { report });
      return;
    }
    throw new Error("That record action is not supported.");
  }

  private async previewRun(name: string, rid: string): Promise<LiveRecord> {
    const cfg = this.cfg as Extract<FrameRecords, { mode: "preview" }>;
    const step = this.steps.find((item) => item.name === name);
    if (!step) throw new Error("This app has no step called " + name + ".");
    if (step.kind !== "record") throw new Error("Use report for an all-records step.");
    const record = this.map.get(rid);
    if (!record) throw new Error("That record was not found.");
    const running: LiveRecord = {
      ...record,
      ai: { ...(record.ai || {}), [step.name]: { status: "running" } },
    };
    this.map.set(running.id, running);
    this.push();
    try {
      const result = await this.enqueue(() =>
        cfg.preview({
          steps: cfg.steps,
          step: step.name,
          fields: record.fields,
        }),
      );
      const latest = this.map.get(record.id) || running;
      const ai: RecordAi = {
        status: "done",
        ...(result.head ? { head: result.head } : {}),
        output: result.output || {},
        model: result.receipt?.model,
        tokens: result.receipt?.tokens,
        ms: result.receipt?.ms,
        forV: hashFields(record, step),
      };
      const done: LiveRecord = {
        ...latest,
        ai: { ...(latest.ai || {}), [step.name]: ai },
      };
      this.map.set(done.id, done);
      this.push();
      return done;
    } catch (error) {
      const latest = this.map.get(record.id) || running;
      const failed: LiveRecord = {
        ...latest,
        ai: {
          ...(latest.ai || {}),
          [step.name]: { status: "failed", error: plainError(error) },
        },
      };
      this.map.set(failed.id, failed);
      this.push();
      throw error;
    }
  }

  private isAll(name: string) {
    return this.steps.some((step) => step.name === name && step.kind === "all");
  }

  private once(step: string, rid: string): Promise<LiveRecord> {
    const key = step + ":" + rid;
    const current = this.runs.get(key);
    if (current) return current;
    const run =
      this.cfg.mode === "preview" ? this.previewRun(step, rid) : this.liveRun(step, rid);
    this.runs.set(key, run);
    const done = () => this.runs.delete(key);
    run.then(done, done);
    return run;
  }

  // Automatic steps start in order after an add, unless the page already ran them.
  private startAuto(rid: string, auto?: boolean, again = false) {
    if (auto === false || !rid) return;
    const steps = this.steps.filter((step) => step.auto && step.kind === "record");
    if (!steps.length) return;
    window.setTimeout(async () => {
      for (const step of steps) {
        if (this.closed) return;
        const entry = this.map.get(rid)?.ai?.[step.name];
        if (entry && (!again || entry.status === "running")) continue;
        try {
          await this.once(step.name, rid);
        } catch {
          return;
        }
      }
    }, AUTO_DELAY_MS);
  }

  // Live: the parent talks to the server; the sandbox never sees a URL or token.
  private liveConfig() {
    return this.cfg as Extract<FrameRecords, { mode: "live" }>;
  }

  private base() {
    return "/api/share/" + encodeURIComponent(this.liveConfig().token) + "/records";
  }

  private stepPath() {
    return "/api/steps/" + encodeURIComponent(this.liveConfig().token);
  }

  private request() {
    return this.liveConfig().request;
  }

  private rebuild() {
    const next = new Map<string, LiveRecord>();
    const keys = Array.from(this.pages.keys()).sort((a, b) => a - b);
    for (const key of keys) {
      const page = this.pages.get(key);
      if (!page) continue;
      for (const record of page.records) next.set(record.id, record);
    }
    this.map = next;
  }

  private schedule(immediate = false) {
    if (this.closed || this.cfg.mode !== "live") return;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    if (this.loaded && !this.used && this.steps.length === 0 && this.count === 0)
      return;
    const base = immediate
      ? 50
      : typeof document !== "undefined" && document.hidden
        ? HIDDEN_POLL_MS
        : POLL_MS;
    const wait = immediate ? base : base + Math.floor(Math.random() * 1000);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, wait);
  }

  private async refresh() {
    if (this.closed || this.polling || this.cfg.mode !== "live") return;
    this.polling = true;
    const startedMutation = this.mutation;
    try {
      const known = Array.from(this.pages.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([page, value]) => page + ":" + value.rev)
        .join(",");
      const query = known ? "?known=" + encodeURIComponent(known) : "";
      const reply = await this.request()<RecordsReply>(this.base() + query);
      if (this.closed) return;
      if (startedMutation !== this.mutation) {
        // A local change happened while this poll was in flight. Ask again so
        // the page never drops a record we already showed.
        this.polling = false;
        this.schedule(true);
        return;
      }
      if (reply && typeof reply === "object") {
        if (reply.pages && typeof reply.pages === "object") {
          for (const [key, page] of Object.entries(reply.pages)) {
            const index = Number(key);
            if (!Number.isInteger(index) || !page || !Array.isArray(page.records))
              continue;
            this.pages.set(index, { rev: Number(page.rev) || 0, records: page.records });
          }
          this.rebuild();
        }
        if (typeof reply.count === "number") this.count = reply.count;
        this.more = !!reply.more;
        if (Array.isArray(reply.steps)) this.steps = reply.steps;
        if (reply.ai && typeof reply.ai === "object") {
          this.ai = {
            used: Number(reply.ai.used) || 0,
            limit: Number(reply.ai.limit) || this.ai.limit,
            available: reply.ai.available !== false,
          };
        }
        if (reply.reports && typeof reply.reports === "object")
          this.reports = reply.reports;
        if (reply.connections && typeof reply.connections === "object")
          this.connections = reply.connections;
        this.loaded = true;
        this.push();
      }
    } catch {
      // Retry while a page is using records and has not loaded once yet.
      if (!this.loaded && this.used) {
        this.polling = false;
        this.schedule();
        return;
      }
    } finally {
      this.polling = false;
    }
    if (this.more && !this.closed) {
      this.schedule(true);
      return;
    }
    this.schedule();
  }

  private applyRecord(record: LiveRecord) {
    if (!record || typeof record.id !== "string") return;
    this.map.set(record.id, record);
    const keys = Array.from(this.pages.keys()).sort((a, b) => a - b);
    const last = keys.length ? keys[keys.length - 1] : 0;
    const page = this.pages.get(last);
    if (page) {
      const index = page.records.findIndex((item) => item.id === record.id);
      if (index >= 0) {
        const records = page.records.slice();
        records[index] = record;
        this.pages.set(last, { ...page, records });
      }
    }
  }

  private async add(id: string, fields: Record<string, unknown>, auto?: boolean) {
    try {
      const reply = await this.request()<{ record: LiveRecord }>(this.base(), {
        fields,
      });
      if (this.closed) return;
      this.mutation++;
      this.applyRecord(reply.record);
      if (typeof reply.record?.at === "number")
        this.count = Math.max(this.count, this.map.size);
      this.push();
      this.reply(id, { record: reply.record });
      this.schedule(true);
      this.startAuto(reply.record?.id, auto);
    } catch (error) {
      this.reply(id, { error: plainError(error) });
    }
  }

  private async update(id: string, rid: string, fields: Record<string, unknown>) {
    try {
      const reply = await this.request()<{ record: LiveRecord }>(
        this.base() + "/" + encodeURIComponent(rid),
        { fields },
      );
      if (this.closed) return;
      this.mutation++;
      this.applyRecord(reply.record);
      this.push();
      this.reply(id, { record: reply.record });
      this.schedule(true);
    } catch (error) {
      this.reply(id, { error: plainError(error) });
    }
  }

  private async liveRun(step: string, rid: string): Promise<LiveRecord> {
    const reply = await this.enqueue(() =>
      patient(() =>
        this.request()<{ record: LiveRecord }>(this.stepPath(), { step, id: rid }),
      ),
    );
    if (this.closed) return reply.record;
    this.mutation++;
    this.applyRecord(reply.record);
    this.push();
    this.schedule(true);
    return reply.record;
  }

  private async run(id: string, step: string, rid: string) {
    try {
      this.reply(id, { record: await this.once(step, rid) });
    } catch (error) {
      this.reply(id, { error: plainError(error) });
    }
  }

  private async report(id: string, step: string) {
    try {
      const reply = await this.enqueue(() =>
        patient(() => this.request()<{ report: StepReport }>(this.stepPath(), { step })),
      );
      if (this.closed) return;
      this.mutation++;
      if (reply.report) {
        this.reports = { ...this.reports, [step]: reply.report };
        this.push();
      }
      this.reply(id, { report: reply.report });
      this.schedule(true);
    } catch (error) {
      this.reply(id, { error: plainError(error) });
    }
  }
}

export const RECORD_PAGE_SIZE = PAGE_SIZE;
