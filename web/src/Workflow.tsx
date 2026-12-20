import { Select } from "@/ui/Select";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  ArrowRight,
  Check,
  ClipboardCopy,
  Download,
  RotateCcw,
} from "lucide-react";
import type { Manifest, Source } from "./types";
import { parseManifest } from "./manifest";
import "./workflow.css";
import { parseLocalInput } from "./time";
import { copyText } from "./clipboard";

type View = "flow" | "blocks" | "json";
type NodeId = "source" | "assign" | "gather" | "expiry" | "results";

const KINDS: Manifest["kind"][] = ["review", "checkin", "awards"];
const KIND_LABEL: Record<Manifest["kind"], string> = {
  review: "Review",
  checkin: "Check-in",
  awards: "Awards",
};

function isoDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromIso(value: string): number {
  const t = parseLocalInput(value);
  return Number.isFinite(t) ? t : 0;
}

function csv(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export default function Workflow({
  manifest,
  source,
  onChange,
}: {
  manifest: Manifest;
  source: Source;
  onChange: (next: Manifest) => void;
}) {
  const [view, setView] = useState<View>("flow");
  const [selected, setSelected] = useState<NodeId>("source");
  const [jsonText, setJsonText] = useState("");
  const [jsonDirty, setJsonDirty] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [jsonOk, setJsonOk] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const lastApplied = useRef<string | null>(null);

  const isReview = manifest.kind === "review";
  const itemCount = source.items.length;
  const total = isReview
    ? itemCount * manifest.reviewsPerItem
    : manifest.kind === "awards"
      ? manifest.topN
      : itemCount;
  const expiry =
    manifest.deadline > 0
      ? new Date(manifest.deadline).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : "Not set";

  const serialized = useMemo(
    () => JSON.stringify(manifest, null, 2),
    [manifest],
  );

  useEffect(() => {
    if (view !== "json") return;
    if (jsonDirty) return;
    if (lastApplied.current === serialized) return;
    setJsonText(serialized);
  }, [view, jsonDirty, serialized]);

  useEffect(() => {
    if (!copyNote) return;
    const t = window.setTimeout(() => setCopyNote(null), 2000);
    return () => window.clearTimeout(t);
  }, [copyNote]);

  function update(patch: Partial<Manifest>) {
    onChange({ ...manifest, ...patch });
    setJsonOk(null);
  }

  function changeKind(kind: Manifest["kind"]) {
    if (kind === manifest.kind) return;
    update({
      kind,
      reviewsPerItem: 1,
      topN: 1,
      rubric: kind === "review" ? ["Overall quality"] : [],
      reviewers:
        kind === "awards"
          ? []
          : manifest.reviewers.length
            ? manifest.reviewers
            : ["Staff"],
    });
  }

  function switchView(next: View) {
    if (next === view) return;
    setJsonError(null);
    setJsonOk(null);
    if (next === "json") {
      if (!jsonDirty) {
        setJsonText(serialized);
        lastApplied.current = null;
      }
    } else {
      setJsonDirty(false);
    }
    setView(next);
  }

  function applyJson() {
    try {
      const next = parseManifest(jsonText, [source]);
      onChange(next);
      lastApplied.current = JSON.stringify(next, null, 2);
      setJsonDirty(false);
      setJsonError(null);
      setJsonOk("Applied to the draft.");
    } catch (err) {
      setJsonOk(null);
      setJsonError(err instanceof Error ? err.message : "Invalid JSON.");
    }
  }

  function resetJson() {
    setJsonText(serialized);
    setJsonDirty(false);
    setJsonError(null);
    setJsonOk("Reverted to the current draft.");
  }

  async function copyJson() {
    try {
      if (!(await copyText(serialized))) throw new Error("copy failed");
      setCopyNote("Copied manifest JSON.");
    } catch {
      setCopyNote("Copy unavailable. Select the text in the JSON tab instead.");
    }
  }

  function downloadJson() {
    const blob = new Blob([serialized], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `manifest-${manifest.sourceId || "draft"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function nodeKey(e: KeyboardEvent<HTMLButtonElement>, id: NodeId) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const order: NodeId[] = ["source", "assign", "gather", "expiry", "results"];
    const idx = order.indexOf(id);
    const next =
      order[
        (idx + (e.key === "ArrowRight" ? 1 : order.length - 1)) % order.length
      ];
    setSelected(next);
    const el = e.currentTarget
      .closest(".wf-strip")
      ?.querySelector<HTMLButtonElement>(`[data-node="${next}"]`);
    el?.focus();
  }

  const nodes: { id: NodeId; title: string; fact: string }[] = [
    {
      id: "source",
      title: "Source",
      fact: `${itemCount} item${itemCount === 1 ? "" : "s"}`,
    },
    {
      id: "assign",
      title: "Assign",
      fact:
        manifest.kind === "awards"
          ? "Recipients"
          : `${manifest.reviewers.length} ${isReview ? "judges" : "staff"}`,
    },
    {
      id: "gather",
      title: "Gather",
      fact: isReview
        ? `${manifest.reviewsPerItem} per item`
        : manifest.kind === "awards"
          ? "Acknowledgments"
          : "Shared list",
    },
    { id: "expiry", title: "Expiry", fact: expiry },
    {
      id: "results",
      title: "Results",
      fact: isReview
        ? "Ranked list"
        : manifest.kind === "awards"
          ? `Top ${manifest.topN} awards`
          : "Closed results",
    },
  ];

  const emptyItems = itemCount === 0;

  return (
    <section className="wf-root" aria-label="Workflow editor">
      <header className="wf-head">
        <div className="wf-tabs" role="tablist" aria-label="Workflow view">
          {(["flow", "blocks", "json"] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              className={`wf-tab${view === v ? " wf-tab-on" : ""}`}
              onClick={() => switchView(v)}
            >
              {v === "flow" ? "Flow" : v === "blocks" ? "Blocks" : "{} JSON"}
            </button>
          ))}
        </div>
        <div className="wf-actions">
          <button
            type="button"
            className="wf-icon-btn"
            onClick={copyJson}
            title="Copy manifest JSON"
          >
            <ClipboardCopy size={16} aria-hidden="true" />
            <span>Copy</span>
          </button>
          <button
            type="button"
            className="wf-icon-btn"
            onClick={downloadJson}
            title="Download manifest JSON"
          >
            <Download size={16} aria-hidden="true" />
            <span>Download</span>
          </button>
        </div>
      </header>
      {copyNote && (
        <p className="wf-note" role="status">
          {copyNote}
        </p>
      )}

      {emptyItems && (
        <p className="wf-empty">
          The selected source has no items yet. Add items to the source before
          starting this run.
        </p>
      )}

      {view === "flow" && (
        <>
          <div className="wf-strip" role="list" aria-label="Workflow graph">
            {nodes.map((n, i) => (
              <div className="wf-strip-cell" role="listitem" key={n.id}>
                <button
                  type="button"
                  data-node={n.id}
                  aria-pressed={selected === n.id}
                  className={`wf-node${selected === n.id ? " wf-node-on" : ""}`}
                  onClick={() => setSelected(n.id)}
                  onKeyDown={(e) => nodeKey(e, n.id)}
                >
                  <span className="wf-node-title">{n.title}</span>
                  <span className="wf-node-fact">{n.fact}</span>
                </button>
                {i < nodes.length - 1 && (
                  <span className="wf-arrow" aria-hidden="true">
                    <ArrowRight size={16} />
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="wf-inspector" aria-label="Node inspector">
            {selected === "source" && (
              <>
                <h3 className="wf-insp-title">Source</h3>
                <dl className="wf-facts">
                  <div className="wf-fact">
                    <dt>Source</dt>
                    <dd>{source.name || "Unnamed source"}</dd>
                  </div>
                  <div className="wf-fact">
                    <dt>Items</dt>
                    <dd>{itemCount}</dd>
                  </div>
                  <div className="wf-fact">
                    <dt>Work total</dt>
                    <dd>{total}</dd>
                  </div>
                </dl>
                <p className="wf-help">
                  Edit your request to choose a different source.
                </p>
              </>
            )}

            {selected === "assign" && (
              <>
                <h3 className="wf-insp-title">Assign</h3>
                <div className="wf-field">
                  <label className="wf-label" htmlFor="wf-kind">
                    Flow type
                  </label>
                  <Select
                    id="wf-kind"
                    className="wf-input"
                    value={manifest.kind}
                    onValueChange={(nextValue) =>
                      changeKind(nextValue as Manifest["kind"])
                    }
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABEL[k]}
                      </option>
                    ))}
                  </Select>
                </div>
                {manifest.kind !== "awards" && (
                  <div className="wf-field">
                    <label className="wf-label" htmlFor="wf-reviewers">
                      {isReview ? "Reviewer names" : "Staff names"} (comma
                      separated)
                    </label>
                    <input
                      id="wf-reviewers"
                      className="wf-input"
                      type="text"
                      defaultValue={manifest.reviewers.join(", ")}
                      onChange={(e) =>
                        update({ reviewers: csv(e.target.value) })
                      }
                      placeholder="Alex, Bea, Chen"
                    />
                    <span className="wf-hint">
                      {manifest.reviewers.length} of 50
                    </span>
                  </div>
                )}
                {isReview && (
                  <div className="wf-field">
                    <label className="wf-label" htmlFor="wf-rpi">
                      Reviews per item
                    </label>
                    <input
                      id="wf-rpi"
                      className="wf-input"
                      type="number"
                      min={1}
                      max={50}
                      step={1}
                      disabled={!isReview}
                      value={manifest.reviewsPerItem}
                      onChange={(e) =>
                        update({
                          reviewsPerItem: Math.max(
                            1,
                            Math.min(
                              50,
                              Math.round(Number(e.target.value) || 1),
                            ),
                          ),
                        })
                      }
                    />
                    <span className="wf-hint">
                      {isReview
                        ? "Each item goes to this many different reviewers."
                        : "Non-review flows use 1."}
                    </span>
                  </div>
                )}
              </>
            )}

            {selected === "gather" && (
              <>
                <h3 className="wf-insp-title">Gather</h3>
                {isReview ? (
                  <>
                    <div className="wf-field">
                      <label className="wf-label" htmlFor="wf-rubric">
                        Rubric (1–8 criteria, one per line)
                      </label>
                      <textarea
                        id="wf-rubric"
                        className="wf-textarea"
                        rows={4}
                        defaultValue={manifest.rubric.join("\n")}
                        onChange={(e) =>
                          update({
                            rubric: e.target.value
                              .split("\n")
                              .map((s) => s.trim())
                              .filter((s) => s.length > 0),
                          })
                        }
                        placeholder={"Clarity\nImpact"}
                      />
                      <span className="wf-hint">
                        {manifest.rubric.length} of 1–8 criteria. Scores are 1–5
                        per criterion.
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="wf-help">
                    {manifest.kind === "checkin"
                      ? "Named staff share one check-in list. The first check-in per item counts."
                      : "Recipients acknowledge an award. Each recipient gets one item link with their award and rank."}
                  </p>
                )}
              </>
            )}

            {selected === "expiry" && (
              <>
                <h3 className="wf-insp-title">Expiry</h3>
                <div className="wf-field">
                  <label className="wf-label" htmlFor="wf-deadline">
                    Deadline
                  </label>
                  <input
                    id="wf-deadline"
                    className="wf-input"
                    type="datetime-local"
                    value={isoDate(manifest.deadline)}
                    onChange={(e) =>
                      update({ deadline: fromIso(e.target.value) })
                    }
                  />
                  <span className="wf-hint">
                    Guest links expire at this time. Closed runs revoke all
                    links.
                  </span>
                </div>
              </>
            )}

            {selected === "results" && (
              <>
                <h3 className="wf-insp-title">Results</h3>
                <p className="wf-help">
                  {isReview
                    ? "Fully reviewed entries are ranked by average score. Use the saved list to issue awards."
                    : "The workspace keeps a record of completed items."}
                </p>
                {manifest.kind === "awards" && (
                  <div className="wf-field">
                    <label className="wf-label" htmlFor="wf-topn">
                      Top N
                    </label>
                    <input
                      id="wf-topn"
                      className="wf-input"
                      type="number"
                      min={1}
                      max={Math.max(1, itemCount)}
                      step={1}
                      value={manifest.topN}
                      onChange={(e) =>
                        update({
                          topN: Math.max(
                            1,
                            Math.min(
                              Math.max(1, itemCount),
                              Math.round(Number(e.target.value) || 1),
                            ),
                          ),
                        })
                      }
                    />
                    <span className="wf-hint">
                      {isReview
                        ? "Awards are derived from closed review results."
                        : "Selected recipients for awards, in order."}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {view === "blocks" && (
        <div className="wf-blocks">
          <p className="wf-sentence">
            <span className="wf-block">Run</span> a{" "}
            <span className="wf-block wf-block-in">
              {KIND_LABEL[manifest.kind]}
            </span>
            <ArrowRight
              size={14}
              className="wf-inline-arrow"
              aria-hidden="true"
            />
            <span className="wf-block">from</span>{" "}
            <span className="wf-block wf-block-in">
              {source.name || "source"}
            </span>{" "}
            ({itemCount} items)
          </p>

          {manifest.kind !== "awards" && (
            <div className="wf-block-row">
              <span className="wf-block">Assign</span>
              <label className="wf-sr" htmlFor="wf-b-reviewers">
                Reviewers
              </label>
              <input
                id="wf-b-reviewers"
                className="wf-input wf-input-inline"
                type="text"
                defaultValue={manifest.reviewers.join(", ")}
                onChange={(e) => update({ reviewers: csv(e.target.value) })}
                placeholder="Reviewer names, comma separated"
              />
              {isReview && (
                <>
                  {" "}
                  <label className="wf-sr" htmlFor="wf-b-rpi">
                    Reviews per item
                  </label>
                  <input
                    id="wf-b-rpi"
                    className="wf-input wf-input-num"
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    disabled={!isReview}
                    value={manifest.reviewsPerItem}
                    onChange={(e) =>
                      update({
                        reviewsPerItem: Math.max(
                          1,
                          Math.min(50, Math.round(Number(e.target.value) || 1)),
                        ),
                      })
                    }
                  />
                  <span className="wf-block">review(s) per item</span>
                </>
              )}
            </div>
          )}
          {isReview && (
            <div className="wf-block-row">
              <span className="wf-block">Gather</span>
              <label className="wf-sr" htmlFor="wf-b-rubric">
                Rubric criteria
              </label>
              <input
                id="wf-b-rubric"
                className="wf-input wf-input-inline"
                type="text"
                defaultValue={manifest.rubric.join(", ")}
                onChange={(e) => update({ rubric: csv(e.target.value) })}
                placeholder="Criteria, comma separated (1–8)"
              />
              <span className="wf-block">criteria</span>
            </div>
          )}

          <div className="wf-block-row">
            <span className="wf-block">Expire</span>
            <label className="wf-sr" htmlFor="wf-b-deadline">
              Deadline
            </label>
            <input
              id="wf-b-deadline"
              className="wf-input wf-input-inline"
              type="datetime-local"
              value={isoDate(manifest.deadline)}
              onChange={(e) => update({ deadline: fromIso(e.target.value) })}
            />
          </div>

          {manifest.kind === "awards" && (
            <div className="wf-block-row">
              <span className="wf-block">Results</span>
              <label className="wf-sr" htmlFor="wf-b-topn">
                Top N
              </label>
              <input
                id="wf-b-topn"
                className="wf-input wf-input-num"
                type="number"
                min={1}
                max={Math.max(1, itemCount)}
                step={1}
                value={manifest.topN}
                onChange={(e) =>
                  update({
                    topN: Math.max(
                      1,
                      Math.min(
                        Math.max(1, itemCount),
                        Math.round(Number(e.target.value) || 1),
                      ),
                    ),
                  })
                }
              />
              <span className="wf-block">top recipients</span>
            </div>
          )}
        </div>
      )}

      {view === "json" && (
        <div className="wf-json">
          <label className="wf-label" htmlFor="wf-json-text">
            Manifest JSON
          </label>
          <textarea
            id="wf-json-text"
            className="wf-textarea wf-json-text"
            spellCheck={false}
            value={jsonText}
            onChange={(e) => {
              setJsonText(e.target.value);
              setJsonDirty(true);
              setJsonOk(null);
              setJsonError(null);
            }}
          />
          <div className="wf-json-bar">
            <button
              type="button"
              className="wf-btn wf-btn-primary"
              onClick={applyJson}
            >
              <Check size={16} aria-hidden="true" />
              <span>Apply</span>
            </button>
            <button type="button" className="wf-btn" onClick={resetJson}>
              <RotateCcw size={16} aria-hidden="true" />
              <span>Reset</span>
            </button>
            {jsonDirty && (
              <span className="wf-hint">
                Unapplied edits. Apply to update the draft.
              </span>
            )}
            {jsonOk && (
              <span className="wf-ok" role="status">
                {jsonOk}
              </span>
            )}
          </div>
          {jsonError && (
            <p className="wf-error" role="alert">
              Invalid manifest: {jsonError}
            </p>
          )}
          <p className="wf-help">
            Edits here only change the draft when you press Apply. If Apply
            fails, fix the reported field and try again, or press Reset to
            return to the current draft.
          </p>
        </div>
      )}
    </section>
  );
}
