import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { api, ApiError } from "./api";

type Plan = {
  id: "free" | "team" | "scale";
  name: string;
  priceCents: number;
  monthlyCalls: number;
  trialDays: number;
  features: string[];
};
type BillingState = {
  month: string;
  plans: Plan[];
  current: {
    plan: Plan["id"];
    name: string;
    monthlyCalls: number;
    spendLimitCents: number;
    callCostCents: number;
  };
  usage: { calls: number; callsLeft: number; spendCents: number };
  pilotEndsAt?: number;
  portal: boolean;
  stripeMode: "test" | "unconfigured";
};

const dollars = (cents: number) =>
  "$" + (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);

// Plan, usage and the monthly AI spend ceiling for this workspace. Renders
// nothing when the server has billing off (self-host, demo, tests).
export function Billing() {
  const [state, setState] = useState<BillingState | null>(null);
  const [ceiling, setCeiling] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");

  async function load() {
    try {
      const next = await api<BillingState>("/api/billing");
      setState(next);
      setCeiling((next.current.spendLimitCents / 100).toFixed(2));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setState(null);
    }
  }
  useEffect(() => {
    const session = new URLSearchParams(location.hash.split("?")[1] || "").get(
      "session",
    );
    (async () => {
      if (session) {
        try {
          const done = await api<{ plan: string }>("/api/billing/confirm", {
            sessionId: session,
          });
          setNote(`You are on ${done.plan === "scale" ? "Scale" : "Team"} now.`);
        } catch (e) {
          setNote(e instanceof Error ? e.message : "Could not confirm checkout.");
        }
      }
      await load();
    })();
  }, []);
  if (!state) return null;

  async function go(path: string, body: unknown) {
    setBusy(path);
    setNote("");
    try {
      const out = await api<{ url: string }>(path, body);
      location.assign(out.url);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Try again.");
      setBusy("");
    }
  }
  async function saveCeiling() {
    const cents = Math.round(Number(ceiling) * 100);
    if (!Number.isFinite(cents) || cents < 0) {
      setNote("Enter an amount in dollars, for example 20.");
      return;
    }
    setBusy("limits");
    try {
      await api("/api/billing/limits", { spendLimitCents: cents });
      setNote("Spend ceiling saved.");
      await load();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy("");
    }
  }

  const { current, usage } = state;
  const used = Math.min(1, usage.calls / Math.max(1, current.monthlyCalls));
  const pilotLeft =
    state.pilotEndsAt !== undefined
      ? Math.max(0, Math.ceil((state.pilotEndsAt - Date.now()) / 86_400_000))
      : undefined;
  return (
    <section id="settings-plan" className="settings-section">
      <h2>Plan</h2>
      <p className="settings-lede">
        What this workspace pays and how much AI it may use this month.
      </p>
      <div className="plan-now">
        <div>
          <strong>{current.name}</strong>
          <span>
            {current.plan === "free"
              ? pilotLeft === undefined
                ? "Free for 14 days from your first AI build"
                : `${pilotLeft} ${pilotLeft === 1 ? "day" : "days"} left`
              : `${dollars(state.plans.find((p) => p.id === current.plan)?.priceCents ?? 0)} a month`}
          </span>
        </div>
        <div className="plan-meter" aria-label="AI builds used this month">
          <span style={{ width: `${used * 100}%` }} />
        </div>
        <span className="settings-note">
          {usage.calls} of {current.monthlyCalls} AI builds used in {state.month}.
          At the limit, templates and saved skills still work.
        </span>
      </div>
      <div className="plan-grid">
        {state.plans.map((p) => (
          <div
            key={p.id}
            className={"plan-card" + (p.id === current.plan ? " current" : "")}
          >
            <div className="plan-head">
              <strong>{p.name}</strong>
              <span>
                {p.priceCents === 0 ? "Free" : `${dollars(p.priceCents)}/mo`}
              </span>
            </div>
            <ul>
              {p.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            {p.id === current.plan ? (
              <span className="plan-tag">Current plan</span>
            ) : p.priceCents > 0 ? (
              <button
                className="u-primary"
                disabled={!!busy || state.stripeMode !== "test"}
                onClick={() => go("/api/billing/checkout", { plan: p.id })}
              >
                Upgrade to {p.name}
                <ArrowUpRight size={15} />
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <label className="plan-ceiling">
        <span>Monthly AI spend ceiling</span>
        <span className="plan-input">
          $
          <input
            inputMode="decimal"
            value={ceiling}
            onChange={(e) => setCeiling(e.target.value)}
            aria-describedby="plan-ceiling-help"
          />
        </span>
        <button
          className="studio-tool"
          disabled={!!busy}
          onClick={saveCeiling}
        >
          Save
        </button>
      </label>
      <p id="plan-ceiling-help" className="settings-note">
        {dollars(usage.spendCents)} of {dollars(current.spendLimitCents)} used.
        Every AI build checks this first and stops at the ceiling.
      </p>
      <div className="settings-links">
        {state.portal && (
          <button
            className="studio-tool"
            disabled={!!busy}
            onClick={() => go("/api/billing/portal", {})}
          >
            Manage billing
          </button>
        )}
        {state.stripeMode !== "test" && (
          <span className="settings-note">
            Checkout is not set up on this server.
          </span>
        )}
      </div>
      {note && (
        <p className="settings-note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
