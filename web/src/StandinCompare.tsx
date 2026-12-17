import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

type Row = {
  eventId: string;
  createdAt: number;
  summary: string;
  outcome: string;
  matched: boolean | null;
  corrected: boolean | null;
  costMicros: number;
  inputTokens: number;
  outputTokens: number;
  modelCalls: number;
  latencyMs: number | null;
};
type Comparison = {
  standin: { id: string; status: string };
  counts: {
    runs: number;
    compared: number;
    uncompared: number;
    matched: number;
    misses: number;
    corrected: number;
    correctionUnknown: number;
    latencyMeasured: number;
    latencyUnknown: number;
    latencyAvgMs: number | null;
    modelCalls: number;
    modelRuns: number;
    costMicros: number;
    inputTokens: number;
    outputTokens: number;
    costPerRunMicros: number | null;
  };
  rows: Row[];
  baseline: {
    vendorPerRunMicros: number | null;
    vendorMonthlyMicros: number | null;
    runtimeMonthlyMicros: number | null;
    note: string | null;
    updatedAt: number;
  } | null;
  savings: {
    status: "ready" | "unknown";
    reason?: string;
    vendorCostMicros?: number;
    standinCostMicros?: number;
    savingsMicros?: number;
    basis?: string;
  };
  decision: { keep: "standin" | "tool"; note: string | null; at: number } | null;
};
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
const money = (micros: number | null | undefined) =>
  micros === null || micros === undefined
    ? "Unknown"
    : usd.format(micros / 1_000_000);
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Couldn’t save. Please try again.";
const numberOrNull = (text: string) => {
  const value = text.trim();
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
};

export default function StandinCompare({
  item,
}: {
  item: { id: string; status: string; score: { runs: number } };
}) {
  const path = "/api/standins/" + encodeURIComponent(item.id);
  const runs = item.score.runs;
  const filled = useRef(false);
  const [data, setData] = useState<Comparison>();
  const [error, fail] = useState("");
  const [busy, work] = useState(false);
  const [perRun, setPerRun] = useState("");
  const [monthly, setMonthly] = useState("");
  const [runtime, setRuntime] = useState("");
  const [baselineNote, setBaselineNote] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const fill = useCallback((next: Comparison) => {
    setData(next);
    setPerRun(
      next.baseline?.vendorPerRunMicros != null
        ? String(next.baseline.vendorPerRunMicros / 1_000_000)
        : "",
    );
    setMonthly(
      next.baseline?.vendorMonthlyMicros != null
        ? String(next.baseline.vendorMonthlyMicros / 1_000_000)
        : "",
    );
    setRuntime(
      next.baseline?.runtimeMonthlyMicros != null
        ? String(next.baseline.runtimeMonthlyMicros / 1_000_000)
        : "",
    );
    setBaselineNote(next.baseline?.note ?? "");
  }, []);
  useEffect(() => {
    let current = true;
    fail("");
    api<Comparison>(path + "/comparison")
      .then((result) => {
        if (!current) return;
        if (filled.current) {
          setData(result);
        } else {
          fill(result);
          filled.current = true;
        }
      })
      .catch((e) => {
        if (current) fail(message(e));
      });
    return () => {
      current = false;
    };
  }, [path, runs, fill]);
  async function saveBaseline() {
    if (busy) return;
    const values = {
      vendorPerRunUsd: numberOrNull(perRun),
      vendorMonthlyUsd: numberOrNull(monthly),
      runtimeMonthlyUsd: numberOrNull(runtime),
    };
    if (Object.values(values).some((v) => Number.isNaN(v))) {
      fail("Enter costs as numbers in US dollars, or leave them blank.");
      return;
    }
    work(true);
    fail("");
    try {
      fill(
        await api<Comparison>(path + "/baseline", {
          ...values,
          note: baselineNote.trim() || undefined,
        }),
      );
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  async function decide(keep: "standin" | "tool") {
    if (busy) return;
    work(true);
    fail("");
    try {
      // Keep any unsaved cost fields; only the decision changes.
      setData(
        await api<Comparison>(path + "/decision", {
          keep,
          note: decisionNote.trim() || undefined,
        }),
      );
      setDecisionNote("");
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  const c = data?.counts;
  return (
    <details className="si-api si-compare">
      <summary>Comparison and decision</summary>
      <p>
        Same inputs, side by side. Every number shows its counts. Anything
        without a real baseline says Unknown.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading comparison…</p>}
      {data && c && (
        <>
          <dl className="si-compare-table">
            <div>
              <dt>Coverage</dt>
              <dd>
                {c.compared} of {c.runs} {c.runs === 1 ? "run" : "runs"} compared
                <small>{c.uncompared} without a comparison</small>
              </dd>
            </div>
            <div>
              <dt>Misses</dt>
              <dd>
                {c.compared
                  ? `${c.misses} of ${c.compared} compared`
                  : "Unknown"}
                <small>
                  {c.compared
                    ? `${c.matched} matched the usual tool`
                    : "No compared run yet"}
                </small>
              </dd>
            </div>
            <div>
              <dt>Human corrections</dt>
              <dd>
                {c.corrected} corrected
                <small>
                  {c.correctionUnknown} of {c.runs} not marked
                </small>
              </dd>
            </div>
            <div>
              <dt>Time per run</dt>
              <dd>
                {c.latencyAvgMs !== null
                  ? `${(c.latencyAvgMs / 1000).toFixed(1)} s average`
                  : "Unknown"}
                <small>
                  {c.latencyMeasured} measured, {c.latencyUnknown} unknown
                </small>
              </dd>
            </div>
            <div>
              <dt>Model calls recorded</dt>
              <dd>
                {c.modelCalls} {c.modelCalls === 1 ? "call" : "calls"}
                <small>
                  {c.modelRuns} of {c.runs} runs used a model
                </small>
              </dd>
            </div>
            <div>
              <dt>Cost</dt>
              <dd>
                {money(c.costMicros)} total
                <small>
                  {money(c.costPerRunMicros)} per run ·{" "}
                  {(c.inputTokens + c.outputTokens).toLocaleString()} tokens
                </small>
              </dd>
            </div>
            <div>
              <dt>Usual tool baseline</dt>
              <dd>
                {data.baseline
                  ? [
                      data.baseline.vendorPerRunMicros != null &&
                        `${money(data.baseline.vendorPerRunMicros)} per run`,
                      data.baseline.vendorMonthlyMicros != null &&
                        `${money(data.baseline.vendorMonthlyMicros)} a month`,
                      data.baseline.runtimeMonthlyMicros != null &&
                        `${money(data.baseline.runtimeMonthlyMicros)} runtime a month`,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "Unknown"}
                <small>
                  {data.baseline
                    ? `Typed by you on ${date(data.baseline.updatedAt)}${
                        data.baseline.note ? ` · ${data.baseline.note}` : ""
                      }`
                    : "No costs typed yet"}
                </small>
              </dd>
            </div>
            <div>
              <dt>Savings</dt>
              <dd>
                {data.savings.status === "ready"
                  ? `${money(data.savings.savingsMicros)} over ${c.runs} ${
                      c.runs === 1 ? "run" : "runs"
                    }`
                  : "Unknown"}
                <small>
                  {data.savings.status === "ready"
                    ? `Vendor ${money(data.savings.vendorCostMicros)} minus stand-in ${money(data.savings.standinCostMicros)}. Decision aid only, not revenue.`
                    : data.savings.reason}
                </small>
              </dd>
            </div>
          </dl>
          <details className="si-api">
            <summary>
              {data.rows.length < c.runs
                ? `Latest ${data.rows.length} of ${c.runs} runs`
                : `Runs behind these counts (${c.runs})`}
            </summary>
            {data.rows.map((r) => (
              <div className="si-entry" key={r.eventId}>
                <strong>{r.eventId}</strong>
                <span>
                  {r.matched === null
                    ? "No comparison"
                    : r.matched
                      ? "Matched"
                      : "Different"}{" "}
                  ·{" "}
                  {r.corrected === null
                    ? "Correction not marked"
                    : r.corrected
                      ? "Corrected"
                      : "Not corrected"}{" "}
                  · {r.latencyMs === null ? "Time unknown" : `${(r.latencyMs / 1000).toFixed(1)} s`}{" "}
                  · {r.modelCalls} model {r.modelCalls === 1 ? "call" : "calls"}{" "}
                  · {money(r.costMicros)}
                </span>
              </div>
            ))}
          </details>
          <h4>Costs you can verify</h4>
          <p>
            Savings are computed only from costs you type here. Untl never
            guesses a price.
          </p>
          <div className="si-fields">
            <label>
              Usual tool, USD per run
              <input
                type="number"
                min="0"
                step="0.000001"
                value={perRun}
                onChange={(e) => setPerRun(e.target.value)}
              />
            </label>
            <label>
              Usual tool, USD per month
              <input
                type="number"
                min="0"
                step="0.01"
                value={monthly}
                onChange={(e) => setMonthly(e.target.value)}
              />
            </label>
            <label>
              Runtime, USD per month
              <input
                type="number"
                min="0"
                step="0.01"
                value={runtime}
                onChange={(e) => setRuntime(e.target.value)}
              />
            </label>
            <label>
              Note
              <input
                value={baselineNote}
                maxLength={500}
                onChange={(e) => setBaselineNote(e.target.value)}
              />
            </label>
          </div>
          <button
            className="u-link"
            type="button"
            disabled={busy}
            onClick={() => void saveBaseline()}
          >
            Save typed costs
          </button>
          <h4>Keep or cancel</h4>
          <p>
            Record your decision. Untl never cancels a subscription or closes a
            stand-in by itself.
          </p>
          <label>
            Decision note <small>(optional)</small>
            <input
              value={decisionNote}
              maxLength={500}
              onChange={(e) => setDecisionNote(e.target.value)}
            />
          </label>
          <div className="si-actions">
            <button
              className="u-primary"
              type="button"
              disabled={busy}
              onClick={() => void decide("standin")}
            >
              Keep stand-in
            </button>
            <button
              className="u-link"
              type="button"
              disabled={busy}
              onClick={() => void decide("tool")}
            >
              Keep the tool
            </button>
          </div>
          {data.decision && (
            <p className="si-caption si-receipt">
              <strong>
                {data.decision.keep === "standin"
                  ? "You chose to keep the stand-in"
                  : "You chose to keep the usual tool"}
              </strong>{" "}
              on {date(data.decision.at)}.
              {data.decision.note ? ` Note: ${data.decision.note}.` : ""} Nothing
              was cancelled. Hand back or switch back yourself.
            </p>
          )}
        </>
      )}
    </details>
  );
}
