import { useEffect, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import { formatCost, receiptLine, receiptModel } from "./receipt";
import type { ReceiptsData } from "./v2types";
import "./nexus.css";

export { formatCost, providerLabel, receiptLine } from "./receipt";

const kinds: Record<string, string> = {
  plan: "Plan",
  app: "App",
  revision: "Revision",
  repair: "Repair",
  components: "Component layout",
  action: "Server action repair",
  guide: "Guide",
  adviser: "Adviser",
  summary: "Results summary",
  question: "Results question",
  search: "Search answer",
};

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

// bare: only the list of calls, for the AI model group in Settings.
export default function Nexus({ bare = false }: { bare?: boolean } = {}) {
  const [data, setData] = useState<ReceiptsData | null>(null);
  const [error, fail] = useState("");
  const [busy, work] = useState(false);
  async function load() {
    work(true);
    try {
      setData(await api<ReceiptsData>("/api/receipts"));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  if (!data && !error)
    return (
      <section className="nx">
        <p className="nx-quiet">Opening Nexus receipts…</p>
      </section>
    );
  return (
    <section className="nx">
      {!bare && (
        <div className="u-row nx-head">
          <div>
            <h1>Nexus</h1>
            <p>
              Totals cover the latest 50 receipts in this workspace. A build can
              include several replies. Receipts contain no prompts or rows.
            </p>
          </div>
          <button
            type="button"
            className="u-link"
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw size={14} />
            {busy ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="error">
          <span>{error}</span>
          <button type="button" className="u-link" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}
      {!bare && data?.nexus?.state === "open" && (
        <p role="status" className="nx-meta nx-breaker">
          {data.nexus.text ??
            "Nexus Auto is slow or down. Builds use the backup model until it recovers."}
          {data.nexus.reason ? ` Last failure: ${data.nexus.reason}.` : ""}
        </p>
      )}
      {data && (
        <>
          {!bare && (
            <div className="nx-totals">
              <div>
                <small>Receipts</small>
                <strong>{data.receipts.length}</strong>
              </div>
              <div>
                <small>Reported tokens</small>
                <strong>{data.totals.tokens.toLocaleString("en-US")}</strong>
                <span className="nx-split">
                  {data.totals.promptTokens.toLocaleString("en-US")} prompt ·{" "}
                  {data.totals.completionTokens.toLocaleString("en-US")}{" "}
                  completion
                </span>
              </div>
              {data.receipts.some((r) => r.costUsd != null) && (
                <div>
                  <small>Reported cost</small>
                  <strong>
                    {formatCost(
                      data.totals.costUsd ??
                        data.receipts.reduce(
                          (sum, r) => sum + (r.costUsd ?? 0),
                          0,
                        ),
                    )}
                  </strong>
                  <span className="nx-split">
                    {data.receipts.filter((r) => r.costUsd != null).length} of{" "}
                    {plural(data.receipts.length, "receipt")} priced
                  </span>
                </div>
              )}
              <div className="nx-models-tile">
                <small>Receipts by final model</small>
                {data.totals.models.length ? (
                  <ul className="nx-models">
                    {data.totals.models.map((m) => (
                      <li key={m.source + ":" + m.model}>
                        <span>{receiptModel(m.source, m.model)}</span>
                        <span>
                          {plural(m.calls, "receipt")}
                          {m.source === "byok"
                            ? " · your key"
                            : m.source === "operator"
                              ? " · operator key"
                              : " · Nexus"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <strong>None yet</strong>
                )}
              </div>
            </div>
          )}
          {data.receipts.length ? (
            <div className="nx-list">
              {data.receipts.map((r, i) => (
                <div className="nx-row" key={`${r.at}-${i}`}>
                  <div className="nx-row-top">
                    <span className={"nx-tag " + r.source}>
                      {r.source === "nexus"
                        ? "Nexus Auto"
                        : r.source === "byok"
                          ? "Your key"
                          : "Operator key"}
                    </span>
                    {r.ultrafast && (
                      <span className="nx-tag fast">Ultra-fast</span>
                    )}
                    <span className="nx-kind">{kinds[r.kind] ?? r.kind}</span>
                    <span className="nx-when">{when(r.at)}</span>
                  </div>
                  <p className="nx-line">{receiptLine(r)}</p>
                  {r.fallback && (
                    <p className="nx-meta">
                      Backup model answered: {r.fallback}
                    </p>
                  )}
                  {!!r.priorModels?.length && (
                    <p className="nx-meta">
                      Earlier {r.priorModels.length === 1 ? "reply" : "replies"}{" "}
                      from{" "}
                      {r.priorModels
                        .map((m) => receiptModel(r.source, m))
                        .join(", ")}
                    </p>
                  )}
                  <p className="nx-meta">
                    {r.promptTokens.toLocaleString("en-US")} prompt ·{" "}
                    {r.completionTokens.toLocaleString("en-US")} completion ·{" "}
                    {r.ms.toLocaleString("en-US")} ms
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <div className="zero nx-empty">
              <Sparkles size={26} />
              <h3>No receipts yet</h3>
              <p>
                Build an app with Nexus Auto and its receipt appears here. Saved
                skills and templates make no model call.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
