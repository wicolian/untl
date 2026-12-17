import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

type Rule = {
  version: number;
  createdAt: number;
  sample: number;
  outcomeDigest: string;
  modelCallsBefore: number;
  modelCallsAfter: number;
  eventsAfter: number;
};
type Row = {
  repo: string;
  kind: string;
  observed: number;
  reviewed: number;
  matched: number;
  misses: number;
  corrected: number;
  unreviewed: number;
  outcomes: number;
  modelCalls: number;
  tokens: number;
  basis: string;
  provable: boolean;
  rule: Rule | null;
};
type Shadow = {
  sample: { events: number; reviewed: number; unreviewed: number };
  coverage: Row[];
};
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Couldn’t save. Please try again.";
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function StandinShadow({
  item,
}: {
  item: { id: string; score: { compared: number; runs: number } };
}) {
  const path = "/api/standins/" + encodeURIComponent(item.id);
  const [data, setData] = useState<Shadow>();
  const [error, fail] = useState("");
  const [busy, work] = useState("");
  const load = useCallback(async () => {
    try {
      const result = await api<Shadow>(path + "/shadow");
      setData(result);
      fail("");
    } catch (e) {
      fail(message(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load, item.score.runs, item.score.compared]);
  async function freeze(repo: string, kind: string) {
    if (busy) return;
    work(repo + ":" + kind);
    fail("");
    try {
      setData(await api<Shadow>(path + "/rules", { repo, kind }));
    } catch (e) {
      fail(message(e));
    } finally {
      work("");
    }
  }
  return (
    <details className="si-api si-compare">
      <summary>Tool shadow and frozen rules</summary>
      <p>
        What the reviewed sample shows this stand-in covered, by repository and
        event kind. Untl stores counts, rules and outcome fingerprints only, not
        code or messages. Anything the sample did not show says Unknown.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading shadow…</p>}
      {data && (
        <>
          <p className="si-caption">
            Reviewed sample: {data.sample.reviewed} of {data.sample.events}{" "}
            recorded {data.sample.events === 1 ? "run" : "runs"} compared with
            the usual tool. {data.sample.unreviewed} not reviewed.
          </p>
          {data.coverage.map((r) => (
            <div className="si-entry" key={r.repo + ":" + r.kind}>
              <strong>
                {r.repo} · {r.kind}{" "}
                <span
                  className={
                    "tag " + (r.basis === "observed" ? "live" : "closed")
                  }
                >
                  {r.basis === "observed" ? "Observed" : "Not observed"}
                </span>
              </strong>
              <p>
                {r.observed} observed · {r.reviewed} reviewed · {r.matched}{" "}
                matched · {r.misses} missed · {r.corrected} corrected · {r.outcomes} distinct{" "}
                {r.outcomes === 1 ? "outcome" : "outcomes"} · {r.modelCalls}{" "}
                model {r.modelCalls === 1 ? "call" : "calls"}
                {r.basis === "not observed"
                  ? " · Unknown until a run is reviewed"
                  : ""}
              </p>
              {r.rule ? (
                <p className="si-caption si-receipt">
                  <strong>Frozen rule v{r.rule.version}</strong> from{" "}
                  {r.rule.sample} reviewed runs, {when(r.rule.createdAt)}.
                  Model calls before: {r.rule.modelCallsBefore}; after:{" "}
                  {r.rule.modelCallsAfter} across {r.rule.eventsAfter}{" "}
                  {r.rule.eventsAfter === 1 ? "run" : "runs"}. Replays without
                  a model call. Outcome fingerprint{" "}
                  <code>{r.rule.outcomeDigest.slice(0, 12)}…</code>
                </p>
              ) : r.provable ? (
                <button
                  className="u-link"
                  type="button"
                  disabled={!!busy}
                  onClick={() => void freeze(r.repo, r.kind)}
                >
                  {busy === r.repo + ":" + r.kind
                    ? "Freezing…"
                    : "Freeze as a rule that needs no model"}
                </button>
              ) : r.basis === "observed" ? (
                <p className="si-caption">
                  Not frozen. Needs at least two reviewed runs, all matched and
                  not corrected, with one identical outcome and zero model calls and tokens.
                </p>
              ) : null}
            </div>
          ))}
        </>
      )}
    </details>
  );
}
