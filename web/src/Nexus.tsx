import { useEffect, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import type { Receipt, ReceiptsData } from "./v2types";
import "./nexus.css";

const names: Record<string, string> = {
  nexus: "Nexus Auto",
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  anthropic: "Anthropic",
  openai: "OpenAI",
  vercel: "Vercel AI Gateway",
  fireworks: "Fireworks",
};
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

export function providerLabel(provider: string) {
  return names[provider] ?? provider;
}
export function formatCost(cost: number) {
  if (!(cost > 0)) return "$0.00";
  const digits = Math.min(12, Math.max(4, Math.ceil(-Math.log10(cost)) + 2));
  const fixed = cost.toFixed(digits);
  const [whole, fraction] = fixed.split(".");
  const trimmed = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `$${whole}.${trimmed}`;
}
export function receiptLine(r: Receipt) {
  const head =
    r.source === "nexus"
      ? "Nexus Auto"
      : r.source === "byok"
        ? `Your ${providerLabel(r.provider)} key`
        : `Operator ${providerLabel(r.provider)} key`;
  const cost = r.costUsd != null ? ` · ${formatCost(r.costUsd)}` : "";
  return `${head} → ${r.model} · ${r.tokens.toLocaleString("en-US")} tokens · ${(r.ms / 1000).toFixed(1)} s${cost}`;
}
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export default function Nexus() {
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
      <div className="u-row nx-head">
        <div>
          <h1>Nexus</h1>
          <p>
            Model calls made in this workspace, newest first. Receipts keep no
            prompts and no rows.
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
      {error && (
        <div role="alert" className="error">
          <span>{error}</span>
          <button type="button" className="u-link" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}
      {data && (
        <>
          <div className="nx-totals">
            <div>
              <small>Calls</small>
              <strong>{data.totals.calls}</strong>
            </div>
            <div>
              <small>Tokens</small>
              <strong>{data.totals.tokens.toLocaleString("en-US")}</strong>
              <span className="nx-split">
                {data.totals.promptTokens.toLocaleString("en-US")} prompt ·{" "}
                {data.totals.completionTokens.toLocaleString("en-US")} completion
              </span>
            </div>
            {data.receipts.some((r) => r.costUsd != null) && (
              <div>
                <small>Cost</small>
                <strong>
                  {formatCost(
                    data.totals.costUsd ??
                      data.receipts.reduce(
                        (sum, r) => sum + (r.costUsd ?? 0),
                        0,
                      ),
                  )}
                </strong>
                <span className="nx-split">as reported by providers</span>
              </div>
            )}
            <div className="nx-models-tile">
              <small>Models used</small>
              {data.totals.models.length ? (
                <ul className="nx-models">
                  {data.totals.models.map((m) => (
                    <li key={m.source + ":" + m.model}>
                      <span>{m.model}</span>
                      <span>
                        {plural(m.calls, "call")}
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
                    <span className="nx-kind">
                      {kinds[r.kind] ?? r.kind}
                    </span>
                    <span className="nx-when">{when(r.at)}</span>
                  </div>
                  <p className="nx-line">{receiptLine(r)}</p>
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
              <h3>No model calls yet</h3>
              <p>
                Build an app with Nexus Auto and its receipt appears here.
                Saved skills and templates make no model call.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
