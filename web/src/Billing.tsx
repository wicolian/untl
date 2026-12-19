import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { api, ApiError } from "./api";

type Plan = {
  id: "free" | "design" | "team" | "enterprise";
  name: string;
  priceCents: number;
  yearlyCents?: number;
  fromYearlyCents?: number;
  contactOnly?: boolean;
  lockMonths?: number;
  builders: number | null;
  activeApps: number | null;
  externalUsers: number | null;
  features: string[];
};
type Overage = {
  activeApps: number;
  externalUsers: number;
  monthlyCents: number;
};
type BillingState = {
  month: string;
  plans: Plan[];
  current: Plan & {
    plan: Plan["id"];
    spendLimitCents: number;
    callCostCents: number;
  };
  usage: {
    calls: number;
    spendCents: number;
    spendLeftCents: number;
    builders: number;
    activeApps: number;
    externalUsers: number;
    overage: Overage;
  };
  pilotEndsAt?: number;
  portal: boolean;
  stripeMode: "test" | "unconfigured";
};

const ENTERPRISE = "https://github.com/wicolian/untl/issues/new?title=Enterprise%20plan";
const dollars = (cents: number) =>
  "$" + (cents / 100).toLocaleString("en-US", { maximumFractionDigits: cents % 100 === 0 ? 0 : 2 });

function planPrice(p: Plan) {
  if (p.fromYearlyCents) return `From ${dollars(p.fromYearlyCents)}/yr`;
  if (p.priceCents === 0) return "Free";
  if (p.yearlyCents) return `${dollars(p.priceCents)}/mo or ${dollars(p.yearlyCents)}/yr`;
  return `${dollars(p.priceCents)}/mo`;
}

// Plan, metered usage and the monthly AI spend ceiling for this workspace.
// Renders nothing when the server has billing off (self-host, demo, tests).
export function Billing() {
  const [state, setState] = useState<BillingState | null>(null);
  const [ceiling, setCeiling] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  // "off": this server has no billing (404). Any other text is a read error.
  const [missing, setMissing] = useState("");

  async function load() {
    try {
      const next = await api<BillingState>("/api/billing");
      setState(next);
      setCeiling((next.current.spendLimitCents / 100).toFixed(2));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing("off");
      else setMissing((e as Error).message || "Could not read your plan. Try again.");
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
          const names: Record<string, string> = {
            free: "Pilot",
            design: "Design partner",
            team: "Team",
            enterprise: "Enterprise",
          };
          setNote(`You are on ${names[done.plan] || done.plan} now.`);
        } catch (e) {
          setNote(e instanceof Error ? e.message : "Could not confirm checkout.");
        }
      }
      await load();
    })();
  }, []);
  if (!state) {
    if (missing === "off")
      return (
        <p className="set-quiet">
          This server has no plan or billing to manage.
        </p>
      );
    return (
      <p className={missing ? "error" : "set-quiet"} role={missing ? "alert" : "status"}>
        {missing || "Reading your plan…"}
      </p>
    );
  }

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
  const pilotLeft =
    state.pilotEndsAt !== undefined
      ? Math.max(0, Math.ceil((state.pilotEndsAt - Date.now()) / 86_400_000))
      : undefined;
  const planNow =
    current.plan === "free"
      ? pilotLeft === undefined
        ? "Free for 14 days from your first AI build"
        : `${pilotLeft} ${pilotLeft === 1 ? "day" : "days"} left`
      : planPrice(current);
  const meter = (label: string, used: number, included: number | null) => (
    <div className="plan-now">
      <div>
        <strong>{label}</strong>
        <span>
          {used} of {included === null ? "unlimited" : included} used this month
        </span>
      </div>
      {included !== null && (
        <div className="plan-meter" aria-label={`${label} used this month`}>
          <span style={{ width: `${Math.min(100, (used / Math.max(1, included)) * 100)}%` }} />
        </div>
      )}
    </div>
  );
  return (
    <section id="settings-plan" className="settings-section">
      <h2>Plan</h2>
      <p className="settings-lede">
        Priced per active app and outside user. No credits, no seats.
      </p>
      <div className="plan-now">
        <div>
          <strong>{current.name}</strong>
          <span>{planNow}</span>
        </div>
      </div>
      <div style={{ display: "grid", gap: 10, margin: "12px 0 16px", maxWidth: 540 }}>
        {meter("Active apps", usage.activeApps, current.activeApps)}
        {meter("External users", usage.externalUsers, current.externalUsers)}
        <span className="settings-note">
          {usage.builders} {usage.builders === 1 ? "builder" : "builders"} in this workspace
          {current.builders === null ? "" : ` of ${current.builders} included`}.
        </span>
        {usage.overage.monthlyCents > 0 && (
          <span className="settings-note">
            Over the plan: {usage.overage.activeApps} extra active app
            {usage.overage.activeApps === 1 ? "" : "s"} and {usage.overage.externalUsers} extra
            external user{usage.overage.externalUsers === 1 ? "" : "s"},{" "}
            {dollars(usage.overage.monthlyCents)} this month.
          </span>
        )}
      </div>
      <div
        className="plan-grid"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", maxWidth: 960 }}
      >
        {state.plans.map((p) => (
          <div
            key={p.id}
            className={"plan-card" + (p.id === current.plan ? " current" : "")}
          >
            <div className="plan-head">
              <strong>{p.name}</strong>
              <span>{planPrice(p)}</span>
            </div>
            <ul>
              {p.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            {p.id === current.plan ? (
              <span className="plan-tag">Current plan</span>
            ) : p.contactOnly ? (
              <a className="studio-tool" href={ENTERPRISE} target="_blank" rel="noreferrer">
                Talk to us
              </a>
            ) : p.priceCents > 0 ? (
              <>
                <button
                  className="u-primary"
                  disabled={!!busy || state.stripeMode !== "test"}
                  onClick={() => go("/api/billing/checkout", { plan: p.id })}
                >
                  {p.yearlyCents ? "Upgrade monthly" : `Choose ${p.name}`}
                  <ArrowUpRight size={15} />
                </button>
                {p.yearlyCents ? (
                  <button
                    className="studio-tool"
                    disabled={!!busy || state.stripeMode !== "test"}
                    onClick={() =>
                      go("/api/billing/checkout", { plan: p.id, interval: "year" })
                    }
                  >
                    Yearly, {dollars(p.yearlyCents)}
                  </button>
                ) : null}
              </>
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
        <button className="studio-tool" disabled={!!busy} onClick={saveCeiling}>
          Save
        </button>
      </label>
      <p id="plan-ceiling-help" className="settings-note">
        A safety control, not a price. {dollars(usage.spendCents)} of{" "}
        {dollars(current.spendLimitCents)} used. AI builds stop at the ceiling; templates,
        saved skills and live apps keep working.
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
          <span className="settings-note">Checkout is not set up on this server.</span>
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
