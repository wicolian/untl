import { useMemo, useRef, useState } from "react";
import type { Run, Source } from "./types";
import { api } from "./api";
import { firstGlyph } from "./text";
import {
  ArrowLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  RotateCcw,
  ShieldCheck,
  Trophy,
  UserMinus,
  Users,
} from "lucide-react";
import Papa from "papaparse";
import { LimitedAccess } from "./LimitedAccess";
import { Reminders } from "./Reminders";
import { PeopleOwner } from "./PeopleOwner";
import "./room.css";
import { parseLocalInput } from "./time";
import { copyText } from "./clipboard";

type Tab = "guests" | "results";

const pad = (n: number) => String(n).padStart(2, "0");

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

function guestUrl(token: string): string {
  return `${window.location.origin}/g/${token}`;
}

export default function Room({
  run,
  source,
  runtime,
  onRefresh,
  onReuse,
  onAwards,
  onBack,
}: {
  run: Run;
  source: Source;
  runtime?: "aws" | "local";
  onRefresh: () => Promise<void>;
  onReuse: () => void;
  onAwards: () => void;
  onBack: () => void;
}) {
  const { manifest, status, guests, results } = run;
  const ownServer = runtime !== undefined && runtime !== "aws";
  const isLive = status === "live";
  const [tab, setTab] = useState<Tab>(isLive ? "guests" : "results");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extending, setExtending] = useState(false);
  const [deadlineInput, setDeadlineInput] = useState(() =>
    toLocalInput(manifest.deadline),
  );
  const [confirmClose, setConfirmClose] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [replacement, setReplacement] = useState("");
  const copyTimer = useRef<number | null>(null);

  const effectiveTab: Tab = isLive ? tab : "results";
  const total = run.total;
  const done = Math.min(run.done, total);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const outstanding = Math.max(total - done, 0);

  const ranked = useMemo(() => {
    const sorted = [...results];
    sorted.sort((a, b) => {
      if (a.rank === null && b.rank === null)
        return a.title.localeCompare(b.title);
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      return a.rank - b.rank;
    });
    return sorted;
  }, [results]);

  const unranked = ranked.filter((r) => !r.complete || r.rank === null);
  const isReview = manifest.kind === "review";
  const canAwards = isReview && run.resultSourceId !== null && !isLive;
  const kindLabel =
    manifest.kind === "review"
      ? "Review"
      : manifest.kind === "checkin"
        ? "Check-in"
        : "Awards";

  async function mutate(fn: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onRefresh();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(token: string) {
    try {
      if (!(await copyText(guestUrl(token)))) throw new Error("copy failed");
      setCopied(token);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setError(
        "Could not access the clipboard. Select and copy the link manually.",
      );
    }
  }

  async function submitExtend() {
    const next = parseLocalInput(deadlineInput);
    if (!Number.isFinite(next)) {
      setError("Enter a valid deadline.");
      return;
    }
    const ok = await mutate(() =>
      api<Run>(`/api/runs/${run.id}/extend`, { deadline: next }),
    );
    if (ok) setExtending(false);
  }

  async function submitClose() {
    const ok = await mutate(() => api<Run>(`/api/runs/${run.id}/close`, {}));
    if (ok) setConfirmClose(false);
  }

  async function submitReplace(original: string) {
    const name = replacement.trim();
    if (!name) {
      setError("Enter a replacement name.");
      return;
    }
    const ok = await mutate(() =>
      api<Run>(`/api/runs/${run.id}/replace`, {
        name: original,
        replacement: name,
      }),
    );
    if (ok) {
      setReplacing(null);
      setReplacement("");
    }
  }

  function downloadCsv() {
    const rows = ranked.map((r) => ({
      rank: r.rank ?? "",
      title: r.title,
      team: r.team,
      score: r.score ?? "",
      count: r.count,
      status: r.complete ? "complete" : "incomplete",
    }));
    const csv = Papa.unparse(rows, { escapeFormulae: true });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${manifest.title.replace(/[^\w-]+/g, "-").toLowerCase() || "results"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="rm-root">
      <nav className="rm-crumbs" aria-label="Breadcrumb">
        <button type="button" className="rm-crumb" onClick={onBack}>
          <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
          Apps
        </button>
        <ChevronRight size={14} className="rm-crumb-sep" aria-hidden="true" />
        <span className="rm-crumb-current">{kindLabel}</span>
      </nav>

      <header className="rm-head">
        <div className="rm-head-main">
          <h1 className="rm-title">{manifest.title}</h1>
          <span className={`rm-status ${isLive ? "is-live" : "is-closed"}`}>
            <span className="rm-status-dot" aria-hidden="true" />
            {isLive ? "Live" : "Closed"}
          </span>
        </div>
        <p className="rm-source">
          Source <span className="rm-source-name">{source.name}</span>
          {manifest.reviewers.length > 0 && isReview && (
            <>
              <span className="rm-dot" aria-hidden="true">
                ·
              </span>
              {manifest.reviewsPerItem} reviewer
              {manifest.reviewsPerItem === 1 ? "" : "s"} per item
            </>
          )}
          {manifest.kind === "checkin" && (
            <>
              <span className="rm-dot" aria-hidden="true">
                ·
              </span>
              {manifest.reviewers.length} staff
            </>
          )}
        </p>
      </header>

      <section className="rm-progress" aria-label="Progress">
        <div className="rm-progress-top">
          <div className="rm-progress-frac">
            <span className="rm-progress-num">{done}</span>
            <span className="rm-progress-den">/ {total}</span>
            <span className="rm-progress-label">tasks complete</span>
          </div>
          <span className="rm-progress-pct">{percent}%</span>
        </div>
        <div
          className="rm-strip"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-label={`${done} of ${total} tasks complete`}
        >
          {Array.from({ length: Math.min(total, 60) }, (_, i) => (
            <span
              key={i}
              className={`rm-strip-seg ${i < Math.round((done * Math.min(total, 60)) / total) ? "is-done" : ""}`}
              aria-hidden="true"
            />
          ))}
        </div>
        <div className="rm-progress-meta">
          <span className="rm-meta-item">
            <Clock size={14} strokeWidth={2} aria-hidden="true" />
            {isLive ? (
              <>Closes {formatWhen(manifest.deadline)}</>
            ) : run.closedAt !== null ? (
              <>Closed {formatWhen(run.closedAt)}</>
            ) : (
              "Closed"
            )}
          </span>
          {!isLive && run.reason && (
            <span className="rm-meta-item rm-meta-reason">
              {run.reason === "manual"
                ? "Closed by organizer"
                : run.reason === "expired"
                  ? "Deadline reached"
                  : "All tasks complete"}
            </span>
          )}
        </div>
      </section>

      {error && (
        <div className="rm-error" role="alert">
          {error}
        </div>
      )}

      <div className="rm-actions">
        {isLive && !extending && !confirmClose && (
          <>
            <button
              type="button"
              className="rm-btn"
              onClick={() => {
                setDeadlineInput(toLocalInput(manifest.deadline));
                setExtending(true);
              }}
              disabled={busy}
            >
              <Clock size={15} strokeWidth={2} aria-hidden="true" />
              Extend deadline
            </button>
            <button
              type="button"
              className="rm-btn"
              onClick={() => setConfirmClose(true)}
              disabled={busy}
            >
              <ShieldCheck size={15} strokeWidth={2} aria-hidden="true" />
              Close run
            </button>
          </>
        )}
        <button type="button" className="rm-btn rm-btn-ghost" onClick={onReuse}>
          <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
          Reuse setup
        </button>
      </div>

      {isLive && extending && (
        <div className="rm-inline-panel">
          <label className="rm-field">
            <span className="rm-field-label">New deadline</span>
            <input
              type="datetime-local"
              className="rm-input"
              value={deadlineInput}
              onChange={(e) => setDeadlineInput(e.target.value)}
            />
          </label>
          <div className="rm-inline-actions">
            <button
              type="button"
              className="rm-btn rm-btn-primary"
              onClick={submitExtend}
              disabled={busy}
            >
              {busy ? "Saving…" : "Save deadline"}
            </button>
            <button
              type="button"
              className="rm-btn rm-btn-ghost"
              onClick={() => setExtending(false)}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {isLive && confirmClose && (
        <div
          className="rm-inline-panel rm-panel-warn"
          role="group"
          aria-label="Confirm close"
        >
          <p className="rm-panel-text">
            {outstanding > 0 ? (
              <>
                <strong>{outstanding}</strong> task
                {outstanding === 1 ? "" : "s"} still outstanding. Closing
                revokes every guest link and locks the results as they stand.
              </>
            ) : (
              <>
                All tasks are complete. Closing revokes every guest link and
                locks the results.
              </>
            )}
          </p>
          <div className="rm-inline-actions">
            <button
              type="button"
              className="rm-btn rm-btn-danger"
              onClick={submitClose}
              disabled={busy}
            >
              {busy ? "Closing…" : "Close run"}
            </button>
            <button
              type="button"
              className="rm-btn rm-btn-ghost"
              onClick={() => setConfirmClose(false)}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="rm-tabs" role="tablist" aria-label="Run views">
        <button
          type="button"
          role="tab"
          id="rm-tab-guests"
          aria-selected={effectiveTab === "guests"}
          aria-controls="rm-panel-guests"
          className={`rm-tab ${effectiveTab === "guests" ? "is-active" : ""}`}
          onClick={() => setTab("guests")}
          disabled={!isLive}
          title={!isLive ? "Guest links are revoked after closing" : undefined}
        >
          <Users size={15} strokeWidth={2} aria-hidden="true" />
          Guest links
          <span className="rm-tab-count">{guests.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="rm-tab-results"
          aria-selected={effectiveTab === "results"}
          aria-controls="rm-panel-results"
          className={`rm-tab ${effectiveTab === "results" ? "is-active" : ""}`}
          onClick={() => setTab("results")}
        >
          <Trophy size={15} strokeWidth={2} aria-hidden="true" />
          Results
          <span className="rm-tab-count">{results.length}</span>
        </button>
      </div>

      {effectiveTab === "guests" && (
        <section
          id="rm-panel-guests"
          role="tabpanel"
          aria-labelledby="rm-tab-guests"
        >
          <p className="rm-guidance">
            <ShieldCheck size={15} strokeWidth={2} aria-hidden="true" />
            {location.hostname.endsWith(".ts.net")
              ? "Links work inside this private preview. Give each person only their own link."
              : "Anyone with a link can act as that guest. Share each link only with its owner."}
          </p>
          {guests.length === 0 ? (
            <div className="rm-empty">
              <p className="rm-empty-title">No guest links yet</p>
              <p className="rm-empty-body">
                Links appear here as soon as reviewers or staff are assigned to
                this run.
              </p>
            </div>
          ) : (
            <ul className="rm-guest-list">
              {guests.map((g) => {
                const initial = firstGlyph(g.name.trim()).toUpperCase() || "?";
                const finished = g.done >= g.total && g.total > 0;
                const isReplacing = replacing === g.token;
                return (
                  <li key={g.token} className="rm-guest">
                    <div className="rm-guest-row">
                      <div className="rm-guest-id">
                        <span className="rm-avatar" aria-hidden="true">
                          {initial}
                        </span>
                        <div className="rm-guest-text">
                          <span className="rm-guest-name">{g.name}</span>
                          <span className="rm-guest-work">
                            {g.done}/{g.total} {isReview ? "reviews" : "items"}
                            {finished && <span className="rm-pill">Done</span>}
                          </span>
                        </div>
                      </div>
                      <div className="rm-guest-actions">
                        <button
                          type="button"
                          className="rm-btn rm-btn-sm"
                          onClick={() => handleCopy(g.token)}
                          aria-label={`Copy private link for ${g.name}`}
                        >
                          <Copy size={14} strokeWidth={2} aria-hidden="true" />
                          {copied === g.token ? "Copied" : "Copy link"}
                        </button>
                        <a
                          className="rm-btn rm-btn-sm rm-btn-ghost"
                          href={guestUrl(g.token)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open guest link for ${g.name} in a new tab`}
                        >
                          <ExternalLink
                            size={14}
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          Open
                        </a>
                        {isReview && !finished && (
                          <button
                            type="button"
                            className="rm-btn rm-btn-sm rm-btn-ghost"
                            onClick={() => {
                              setReplacing(isReplacing ? null : g.token);
                              setReplacement("");
                            }}
                            disabled={busy && !isReplacing}
                            aria-expanded={isReplacing}
                          >
                            <UserMinus
                              size={14}
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            Replace
                          </button>
                        )}
                      </div>
                    </div>
                    {isReplacing && (
                      <form
                        className="rm-replace"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void submitReplace(g.name);
                        }}
                      >
                        <label className="rm-field rm-field-grow">
                          <span className="rm-field-label">
                            Replacement name for {g.name}
                          </span>
                          <input
                            type="text"
                            className="rm-input"
                            value={replacement}
                            onChange={(e) => setReplacement(e.target.value)}
                            placeholder="Full name"
                            autoFocus
                          />
                        </label>
                        <div className="rm-inline-actions">
                          <button
                            type="submit"
                            className="rm-btn rm-btn-primary rm-btn-sm"
                            disabled={busy}
                          >
                            {busy ? "Replacing…" : "Replace reviewer"}
                          </button>
                          <button
                            type="button"
                            className="rm-btn rm-btn-ghost rm-btn-sm"
                            onClick={() => setReplacing(null)}
                            disabled={busy}
                          >
                            Cancel
                          </button>
                        </div>
                        <p className="rm-hint">
                          {g.name}'s link is invalidated immediately. Completed
                          reviews are kept; only their outstanding work moves to{" "}
                          {replacement.trim() || "the replacement"}.
                        </p>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {ownServer && <Reminders run={run} />}
        </section>
      )}

      {effectiveTab === "results" && (
        <section
          id="rm-panel-results"
          role="tabpanel"
          aria-labelledby="rm-tab-results"
        >
          {!isLive && (
            <div className="rm-results-lead">
              {run.resultSourceId !== null ? (
                <p className="rm-lead-text">
                  <Trophy size={15} strokeWidth={2} aria-hidden="true" />
                  Reusable results are saved as a new source with only fully
                  completed items.
                </p>
              ) : (
                <p className="rm-lead-text rm-lead-muted">
                  {isReview
                    ? "No entry received all its reviews. You can still export the scores."
                    : "Guest links are closed. Download the final activity below."}
                </p>
              )}
              <div className="rm-actions">
                {canAwards && (
                  <button
                    type="button"
                    className="rm-btn rm-btn-primary"
                    onClick={onAwards}
                    disabled={busy}
                  >
                    <Trophy size={15} strokeWidth={2} aria-hidden="true" />
                    Create awards
                  </button>
                )}
                <button
                  type="button"
                  className="rm-btn"
                  onClick={downloadCsv}
                  disabled={ranked.length === 0}
                >
                  <Download size={15} strokeWidth={2} aria-hidden="true" />
                  Download CSV
                </button>
              </div>
            </div>
          )}

          {ranked.length === 0 ? (
            <div className="rm-empty">
              <p className="rm-empty-title">No results yet</p>
              <p className="rm-empty-body">
                {isLive
                  ? "Scores and check-ins appear here as guests submit their work."
                  : "This run has no items to report."}
              </p>
            </div>
          ) : (
            <>
              <div className="rm-table-wrap">
                <table className="rm-table">
                  <thead>
                    <tr>
                      {isReview && (
                        <th scope="col" className="rm-col-rank">
                          Rank
                        </th>
                      )}
                      <th scope="col">Item</th>
                      {isReview && (
                        <th scope="col" className="rm-col-score">
                          Score
                        </th>
                      )}
                      {isReview && (
                        <th scope="col" className="rm-col-count">
                          Count
                        </th>
                      )}
                      <th scope="col" className="rm-col-status">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map((r) => (
                      <tr
                        key={r.id}
                        className={!r.complete ? "is-unranked" : undefined}
                      >
                        {isReview && (
                          <td className="rm-col-rank">
                            {r.rank !== null ? (
                              <span className="rm-rank">{r.rank}</span>
                            ) : (
                              <span className="rm-rank rm-rank-empty">—</span>
                            )}
                          </td>
                        )}
                        <td>
                          <span className="rm-item-title">{r.title}</span>
                          <span className="rm-item-team">{r.team}</span>
                        </td>
                        {isReview && (
                          <td className="rm-col-score">
                            {r.score !== null ? r.score.toFixed(2) : "—"}
                          </td>
                        )}
                        {isReview && (
                          <td className="rm-col-count">{r.count}</td>
                        )}
                        <td className="rm-col-status">
                          {r.complete ? (
                            <span className="rm-pill rm-pill-ok">
                              {isReview
                                ? "Ranked"
                                : manifest.kind === "awards"
                                  ? "Accepted"
                                  : "Checked in"}
                            </span>
                          ) : (
                            <span className="rm-pill rm-pill-wait">
                              {isReview
                                ? "Unranked"
                                : isLive
                                  ? "Pending"
                                  : manifest.kind === "awards"
                                    ? "Unclaimed"
                                    : "Absent"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {isReview && unranked.length > 0 && (
                <p className="rm-hint rm-unranked-note">
                  {unranked.length} incomplete item
                  {unranked.length === 1 ? "" : "s"} remain unranked and are
                  excluded from reusable results.
                </p>
              )}
              {manifest.kind === "awards" && (
                <p className="rm-hint">
                  Award recipients acknowledge their certificate before the item
                  is marked done.
                </p>
              )}
            </>
          )}
          {ownServer && (
            <>
              <LimitedAccess run={run} />
              <PeopleOwner run={run} />
            </>
          )}
        </section>
      )}
    </div>
  );
}
