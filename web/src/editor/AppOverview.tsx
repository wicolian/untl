import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "../api";
import { optional } from "../optional";
import { whoUses } from "../AppLedger";
import { UntilLine } from "../UntilLine";
import { untilView } from "../until";
import { parseLocalInput } from "../time";
import type { State } from "../types";
import type { AppRun } from "../v2types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { localTime } from "./PublishPanel";
import { KeepRunningPrompt } from "../keepRunning";
import "./overview.css";

// The top of an app's page. In this order: what the app is and whose it is,
// who uses it and what they see, when it ends, how it is used, then the three
// things an owner does most: open it, share it, extend or close it.

const DAY = 86_400_000;

type Usage = {
  summary?: { opens?: number; saves?: number; people?: number; lastAt?: number | null };
};
type RowRule = { sentence?: string; rule?: unknown; everyoneWithLink?: boolean };

// The signed-in person, read once per page load.
let me: Promise<State["user"] | null> | null = null;
function signedIn() {
  me ??= api<State>("/api/state")
    .then((s) => s.user ?? null)
    .catch(() => {
      me = null;
      return null;
    });
  return me;
}

// One line about the app, from the app itself: its meta description, or the
// first paragraph of its header. Nothing is made up when neither is there.
export function describeApp(html: string): string {
  if (!html || typeof DOMParser === "undefined") return "";
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const meta = doc.querySelector('meta[name="description"]')?.getAttribute("content");
    const text = (meta || doc.querySelector("header p")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > 240 ? text.slice(0, 239).trimEnd() + "…" : text;
  } catch {
    return "";
  }
}

const ms = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
};

export function ago(at: number, now = Date.now()) {
  const s = Math.max(0, now - at);
  if (s < 60_000) return "just now";
  if (s < 3_600_000) return `${Math.round(s / 60_000)} min ago`;
  if (s < DAY) return `${Math.round(s / 3_600_000)} h ago`;
  if (s < 2 * DAY) return "yesterday";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function AppOverview({
  app,
  title,
  onTitle,
  onTitleDone,
  back,
  url,
  records,
  version,
  pending,
  onUpdate,
  updating,
  onShare,
  shareOpen,
  onSaveEnds,
  onClose,
  onAgain,
  more,
}: {
  app: AppRun;
  title: string;
  onTitle?: (value: string) => void;
  onTitleDone?: () => void;
  back: () => void;
  url?: string;
  records: number | null;
  version?: number;
  /** A newer version guests do not see yet. */
  pending: number | null;
  onUpdate: () => void;
  updating: boolean;
  onShare: () => void;
  shareOpen: boolean;
  onSaveEnds?: (deadline: number) => Promise<void>;
  onClose: () => void;
  onAgain?: () => void;
  more: ReactNode;
}) {
  const finished = !!app.closedAt;
  const assigned = !!app.accessPlan;
  const [owner, setOwner] = useState<State["user"] | null | undefined>(undefined);
  // undefined while reading; null when this server does not count use.
  const [usage, setUsage] = useState<Usage["summary"] | null | undefined>(undefined);
  const [lastAction, setLastAction] = useState(0);
  const [rule, setRule] = useState<RowRule | null>(null);
  const description = useMemo(() => describeApp(app.html), [app.html]);
  // The Access sheet opens without a trigger of its own; when it closes,
  // focus comes back to Share unless something else took it.
  const shareButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(shareOpen);
  useEffect(() => {
    if (wasOpen.current && !shareOpen)
      window.setTimeout(() => {
        const at = document.activeElement;
        if (!at || at === document.body) shareButton.current?.focus();
      }, 0);
    wasOpen.current = shareOpen;
  }, [shareOpen]);

  useEffect(() => {
    let alive = true;
    void signedIn().then((u) => alive && setOwner(u));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    const id = encodeURIComponent(app.id);
    void optional<Usage>(`/api/apps/${id}/usage`).then(
      (r) => alive && setUsage(r.state === "ok" ? (r.data.summary ?? null) : null),
    );
    void optional<{ entries?: Record<string, unknown>[] } | Record<string, unknown>[]>(
      `/api/apps/${id}/activity`,
    ).then((r) => {
      if (!alive || r.state !== "ok") return;
      const list = Array.isArray(r.data) ? r.data : (r.data.entries ?? []);
      setLastAction(list.reduce((m, e) => Math.max(m, ms(e.at ?? e.time ?? e.createdAt)), 0));
    });
    void optional<RowRule>(`/api/apps/${id}/rows`).then(
      (r) => alive && setRule(r.state === "ok" ? r.data : null),
    );
    return () => {
      alive = false;
    };
  }, [app.id, app.version, app.closedAt]);

  // Who uses it, and which rows they see: the same facts the Contract reads.
  const who = finished ? "No one. The link no longer opens." : whoUses(app) + ".";
  const allRows = rule?.sentence
    ? !!rule.everyoneWithLink || (rule.rule as { kind?: string } | null)?.kind === "all"
    : !assigned;
  const rows = finished
    ? ""
    : allRows
      ? "Everyone sees all rows."
      : (rule?.sentence ?? "Each person sees only the rows assigned to them.");

  const last = Math.max(ms(usage?.lastAt), lastAction, ms(app.lastSave));
  const tallies = [
    usage ? count(usage.opens ?? 0, "open", "opens") : "",
    usage ? count(usage.saves ?? 0, "save", "saves") : "",
    records !== null ? count(records, "record", "records") : "",
    usage ? count(usage.people ?? 0, "person", "people") : "",
  ].filter(Boolean);

  const openReason = finished
    ? "Closed apps no longer open."
    : assigned
      ? "Only the people you chose can open it, after they sign in."
      : !url
        ? "This app has no link yet."
        : "";

  const ownerName = owner?.name?.trim() || owner?.email || "";

  // Who and when float in a small card over the corner of the stage, like a
  // status toast, so the app keeps the height. Folded, it is one line.
  const [factsOpen, setFactsOpen] = useState(() => {
    try {
      return localStorage.getItem("untl-app-facts") === "open";
    } catch {
      return false;
    }
  });
  function foldFacts(open: boolean) {
    setFactsOpen(open);
    try {
      localStorage.setItem("untl-app-facts", open ? "open" : "folded");
    } catch {
      /* private mode: the choice lasts for this page only */
    }
  }
  const ends = untilView({ createdAt: app.createdAt, deadline: app.deadline, closedAt: app.closedAt });

  return (
    <header className="ov" aria-label="About this app">
      <div className="ov-head">
        <button type="button" className="ed-icon ov-back" onClick={back} aria-label="All apps" title="All apps">
          <ArrowLeft size={18} />
        </button>
        <div className="ov-id">
          <div className="ov-name">
            <input
              className="ov-title"
              aria-label="App name"
              title={onTitle ? "Rename" : title}
              maxLength={100}
              placeholder="App name"
              value={title}
              readOnly={!onTitle}
              size={Math.max(6, Math.min(48, title.length + 1))}
              onChange={(e) => onTitle?.(e.target.value)}
              onBlur={() => onTitleDone?.()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
            <span className={"ed-state " + (finished ? "is-closed" : "is-live")}>
              {finished ? "Closed" : "Live"}
            </span>
          </div>
          <p className="ov-sub">
            {description && (
              <span className="ov-desc" title={description}>
                {description}
              </span>
            )}
            <span className="ov-owner">
              Owner: {owner === undefined ? "…" : ownerName ? `${ownerName} (you)` : "you"}
            </span>
          </p>
        </div>
        <div className="ov-actions">
          {more}
          <TooltipProvider delayDuration={200}>
            {openReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className="ov-btn"
                    aria-disabled="true"
                    aria-describedby="ov-open-why"
                    onClick={(e) => e.preventDefault()}
                  >
                    Open
                    <ArrowUpRight aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent id="ov-open-why" className="ov-tip" sideOffset={6}>
                  {openReason}
                </TooltipContent>
              </Tooltip>
            ) : (
              <Button asChild variant="outline" className="ov-btn">
                <a href={url} target="_blank" rel="noreferrer">
                  Open
                  <ArrowUpRight aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </Button>
            )}
          </TooltipProvider>
          {finished ? (
            onAgain && (
              <Button type="button" className="ov-btn" onClick={onAgain}>
                Run again
              </Button>
            )
          ) : (
            <>
              <EndControl app={app} onSaveEnds={onSaveEnds} onClose={onClose} />
              {pending !== null && (
                <Button type="button" className="ov-btn" disabled={updating} onClick={onUpdate}>
                  {updating ? "Updating…" : `Update to version ${pending}`}
                </Button>
              )}
              <Button
                ref={shareButton}
                type="button"
                variant={pending !== null ? "outline" : "default"}
                className="ov-btn"
                aria-expanded={shareOpen}
                aria-haspopup="dialog"
                onClick={onShare}
              >
                Share
              </Button>
            </>
          )}
        </div>
      </div>
      {/* A closed app's header already says Closed and when it ended. */}
      {!finished && (
      <aside className={"ov-float" + (factsOpen ? " is-open" : "")} aria-label="Who and when">
        {factsOpen ? (
          <>
            <div className="ov-float-head">
              <strong>Who and when</strong>
              <button
                type="button"
                className="ed-icon ov-float-fold"
                aria-expanded="true"
                aria-label="Fold"
                title="Fold"
                onClick={() => foldFacts(false)}
              >
                <ChevronDown size={16} />
              </button>
            </div>
          <dl className="ov-facts">
            <div className="ov-fact">
              <dt>Who uses it</dt>
              <dd>
                {who}
                {rows && <span className="ov-sub">{rows}</span>}
              </dd>
            </div>
            <div className="ov-fact">
              <dt>{finished ? "Ended" : "Ends"}</dt>
              <dd>
                <UntilLine
                  size="wide"
                  createdAt={app.createdAt}
                  deadline={app.deadline}
                  closedAt={app.closedAt}
                />
              </dd>
            </div>
            <div className="ov-fact">
              <dt>Status</dt>
              <dd>
                {finished
                  ? version
                    ? `Version ${version} was the last one live.`
                    : "Closed."
                  : version
                    ? `Version ${version} is live.`
                    : "Live."}
                {tallies.length > 0 && <span className="ov-sub">{tallies.join(", ")}.</span>}
                <span className="ov-sub">
                  {usage === undefined
                    ? "Reading activity…"
                    : last
                      ? `Last activity ${ago(last)}.`
                      : "No activity yet."}
                </span>
              </dd>
            </div>
          </dl>
          </>
        ) : (
          <button
            type="button"
            className="ov-float-pill"
            aria-expanded="false"
            title="Who uses it, when it ends, and how it is used"
            onClick={() => foldFacts(true)}
          >
            <span className={"ov-float-dot " + (finished ? "is-closed" : "is-" + ends.tone)} aria-hidden="true" />
            <span className="ov-float-who">{finished ? "Closed" : whoUses(app)}</span>
            <span className={"ov-float-ends is-" + ends.tone}>{ends.label}</span>
            <ChevronUp size={15} aria-hidden="true" />
          </button>
        )}
      </aside>
      )}
    </header>
  );
}

// Extend: move the end later. Closing sits here too, one step away, and only
// the confirm step looks dangerous.
function EndControl({
  app,
  onSaveEnds,
  onClose,
}: {
  app: AppRun;
  onSaveEnds?: (deadline: number) => Promise<void>;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(() => localTime(app.deadline));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      setValue(localTime(app.deadline));
      setError("");
    }
  }, [open, app.deadline]);
  const limit = Date.now() + 365 * DAY;
  const from = Math.max(app.deadline, Date.now());
  async function save(next: number) {
    if (!onSaveEnds) return;
    if (!Number.isFinite(next) || next <= Date.now()) {
      setError("Choose an end time in the future.");
      return;
    }
    if (next > limit) {
      setError("Choose an end time within 365 days.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSaveEnds(next);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message || "Could not save the end time.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="ov-btn">
          {onSaveEnds ? "Extend" : "Close"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="ov-pop">
        <h2 className="ov-pop-title">{onSaveEnds ? "Change the end" : "Close this app"}</h2>
        <UntilLine size="wide" createdAt={app.createdAt} deadline={app.deadline} closedAt={app.closedAt} />
        {onSaveEnds && (
          <KeepRunningPrompt
            app={app}
            variant="popover"
            onExtend={(next) => onSaveEnds(next)}
          />
        )}
        {onSaveEnds ? (
          <>
            <div className="ov-pop-row">
              {[7, 30].map((days) => (
                <Button
                  key={days}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || from + days * DAY > limit}
                  onClick={() => void save(from + days * DAY)}
                >
                  Add {days} days
                </Button>
              ))}
            </div>
            <form
              className="ov-pop-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save(parseLocalInput(value));
              }}
            >
              <label>
                <span>Or end at</span>
                <input
                  type="datetime-local"
                  value={value}
                  min={localTime(Date.now() + 60_000)}
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Saving…" : "Save the end"}
              </Button>
            </form>
            {error && (
              <p className="ov-pop-error" role="alert">
                {error}
              </p>
            )}
            <p className="ov-pop-note">After the end the link stops working. Results stay here.</p>
          </>
        ) : (
          <p className="ov-pop-note">
            The end of an app for chosen people cannot change here. You can close it early.
          </p>
        )}
        <div className="ov-pop-foot">
          <button
            type="button"
            className="u-link"
            onClick={() => {
              setOpen(false);
              onClose();
            }}
          >
            Close the app now
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// The facts that used to sit in the app's own header, now at the top of the
// Activity tab: who uses it, which rows they see, when it ends, how it is used.
export function AppFacts({
  app,
  records,
  version,
}: {
  app: AppRun;
  records: number | null;
  version?: number;
}) {
  const finished = !!app.closedAt;
  const assigned = !!app.accessPlan;
  const [usage, setUsage] = useState<Usage["summary"] | null | undefined>(undefined);
  const [rule, setRule] = useState<RowRule | null>(null);
  const [lastAction, setLastAction] = useState(0);
  useEffect(() => {
    let alive = true;
    const id = encodeURIComponent(app.id);
    void optional<Usage>(`/api/apps/${id}/usage`).then(
      (r) => alive && setUsage(r.state === "ok" ? (r.data.summary ?? null) : null),
    );
    void optional<{ entries?: Record<string, unknown>[] } | Record<string, unknown>[]>(
      `/api/apps/${id}/activity`,
    ).then((r) => {
      if (!alive || r.state !== "ok") return;
      const list = Array.isArray(r.data) ? r.data : (r.data.entries ?? []);
      setLastAction(list.reduce((m, e) => Math.max(m, ms(e.at ?? e.time ?? e.createdAt)), 0));
    });
    void optional<RowRule>(`/api/apps/${id}/rows`).then(
      (r) => alive && setRule(r.state === "ok" ? r.data : null),
    );
    return () => {
      alive = false;
    };
  }, [app.id, app.version, app.closedAt]);
  const who = finished ? "No one. The link no longer opens." : whoUses(app) + ".";
  const allRows = rule?.sentence
    ? !!rule.everyoneWithLink || (rule.rule as { kind?: string } | null)?.kind === "all"
    : !assigned;
  const rows = finished
    ? ""
    : allRows
      ? "Everyone sees all rows."
      : (rule?.sentence ?? "Each person sees only the rows assigned to them.");
  const last = Math.max(ms(usage?.lastAt), lastAction, ms(app.lastSave));
  const tallies = [
    usage ? count(usage.opens ?? 0, "open", "opens") : "",
    usage ? count(usage.saves ?? 0, "save", "saves") : "",
    records !== null ? count(records, "record", "records") : "",
    usage ? count(usage.people ?? 0, "person", "people") : "",
  ].filter(Boolean);
  return (
    <dl className="ed-facts" aria-label="About this app">
      <div>
        <dt>Who uses it</dt>
        <dd>
          {who}
          {rows && <span>{rows}</span>}
        </dd>
      </div>
      <div>
        <dt>{finished ? "Ended" : "Ends"}</dt>
        <dd>
          <UntilLine
            size="wide"
            createdAt={app.createdAt}
            deadline={app.deadline}
            closedAt={app.closedAt}
          />
        </dd>
      </div>
      <div>
        <dt>Status</dt>
        <dd>
          {finished
            ? version
              ? `Version ${version} was the last one live.`
              : "Closed."
            : version
              ? `Version ${version} is live.`
              : "Live."}
          {tallies.length > 0 && <span>{tallies.join(", ")}.</span>}
          <span>
            {usage === undefined
              ? "Reading activity…"
              : last
                ? `Last activity ${ago(last)}.`
                : "No activity yet."}
          </span>
        </dd>
      </div>
    </dl>
  );
}
