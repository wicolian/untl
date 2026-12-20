import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, demoEnd } from "./api";
import { isDemo } from "./Account";
import { optional } from "./optional";
import { untilView } from "./until";
import "./keepRunning.css";

// At the moment an app is close to its end, the owner is offered one plain
// choice: extend it (free within the plan), and on Pilot, when the workspace
// is over Pilot limits, the plan that fits. Nothing here runs when the server
// has billing off: only Extend is shown.

export const DAY = 86_400_000;
export const SOON_MS = 48 * 3_600_000;
function canExtend(app: KeepApp) {
  const end = demoEnd();
  return !app.closedAt && (end == null || app.deadline < end);
}

const ENTERPRISE =
  "https://github.com/wicolian/untl/issues/new?title=Enterprise%20plan";

export type Plan = {
  id: "free" | "design" | "team" | "enterprise";
  name: string;
  priceCents: number;
  yearlyCents?: number;
  fromYearlyCents?: number;
  contactOnly?: boolean;
  activeApps: number | null;
  externalUsers: number | null;
};

export type BillingInfo = {
  plans: Plan[];
  current: Plan & { plan: Plan["id"] };
  usage: { activeApps: number; externalUsers: number };
};

export type Deal = {
  id: string;
  name: string;
  stage: string;
  endedAt?: number | null;
};

let cached: Promise<BillingInfo | null> | undefined;
export function loadBilling(): Promise<BillingInfo | null> {
  cached ??= api<BillingInfo>("/api/billing").catch(() => null);
  return cached;
}

function useBilling() {
  const [billing, setBilling] = useState<BillingInfo | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void loadBilling().then((b) => alive && setBilling(b));
    return () => {
      alive = false;
    };
  }, []);
  return billing;
}

const normal = (stage: string) => stage.toLowerCase().replace(/[^a-z0-9]/g, "");

// CRM stages that mean the deal is near its decision, so the app is close to
// the end of its useful life. HubSpot ids and Salesforce labels both count.
const LATE_STAGES = new Set(["contractsent", "decisionmakerboughtin", "negotiationreview"]);

export function isLateStage(stage: string | null | undefined): boolean {
  return !!stage && LATE_STAGES.has(normal(stage));
}

export function stageLabel(stage: string): string {
  const key = normal(stage);
  if (key === "contractsent") return "Contract sent";
  if (key === "decisionmakerboughtin") return "Decision maker bought in";
  if (key === "negotiationreview") return "Negotiation";
  return stage.trim();
}

export function endsSoon(deadline: number | null | undefined, now = Date.now()): boolean {
  return typeof deadline === "number" && deadline > now && deadline - now <= SOON_MS;
}

export function daysLeft(deadline: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deadline - now) / DAY));
}

const priceOf = (p: Plan) =>
  p.contactOnly ? (p.fromYearlyCents ?? Number.MAX_SAFE_INTEGER) : p.priceCents;

export function planThatFits(
  plans: Plan[],
  counts: { activeApps: number; externalUsers: number },
): Plan | null {
  const paid = plans
    .filter((p) => p.id !== "free")
    .sort((a, b) => priceOf(a) - priceOf(b));
  return (
    paid.find(
      (p) =>
        (p.activeApps === null || p.activeApps >= counts.activeApps) &&
        (p.externalUsers === null || p.externalUsers >= counts.externalUsers),
    ) ?? null
  );
}

export function priceLabel(p: Plan): string {
  const dollars = (cents: number) =>
    "$" + (cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (p.fromYearlyCents) return `From ${dollars(p.fromYearlyCents)} a year`;
  if (p.yearlyCents) return `${dollars(p.priceCents)} a month or ${dollars(p.yearlyCents)} a year`;
  if (p.priceCents > 0) return `${dollars(p.priceCents)} a month`;
  return "";
}

function overPilot(billing: BillingInfo, addingApp = false): boolean {
  const limits = billing.current;
  if (limits.plan !== "free") return false;
  const apps = billing.usage.activeApps + (addingApp ? 1 : 0);
  const users = billing.usage.externalUsers;
  return (
    (limits.activeApps !== null && apps > limits.activeApps) ||
    (limits.externalUsers !== null && users > limits.externalUsers)
  );
}

/** A plain line naming the plan that fits, only on Pilot over its limits. */
export function PilotUpgradeLine({ addingApp = false }: { addingApp?: boolean }) {
  const billing = useBilling();
  if (!billing || !overPilot(billing, addingApp)) return null;
  const limits = billing.current;
  const counts = {
    activeApps: billing.usage.activeApps + (addingApp ? 1 : 0),
    externalUsers: billing.usage.externalUsers,
  };
  const fit = planThatFits(billing.plans, counts);
  if (!fit) return null;
  return (
    <p className="keep-upgrade" role="note">
      Pilot covers {limits.activeApps} active apps and {limits.externalUsers} outside users.{" "}
      {fit.contactOnly ? (
        <>
          {fit.name} covers any number of active apps and outside users.{" "}
          <a href={ENTERPRISE} target="_blank" rel="noreferrer">
            Talk to us
          </a>
        </>
      ) : (
        <>
          {fit.name} covers {fit.activeApps} active apps and {fit.externalUsers} outside users:{" "}
          {priceLabel(fit)}. <a href="#settings/plan">See plans</a>
        </>
      )}
    </p>
  );
}

function useDeal(id: string | undefined, enabled: boolean, given?: Deal | null) {
  const [deal, setDeal] = useState<Deal | null | undefined>(given);
  useEffect(() => {
    if (given !== undefined || !id || !enabled) return;
    let alive = true;
    void optional<{ deal: Deal | null }>(`/api/apps/${encodeURIComponent(id)}/deal`).then((r) => {
      if (!alive) return;
      setDeal(r.state === "ok" ? r.data.deal : null);
    });
    return () => {
      alive = false;
    };
  }, [id, enabled, given]);
  return given !== undefined ? given : deal;
}

export type KeepApp = {
  id: string;
  title: string;
  createdAt?: number;
  deadline: number;
  closedAt?: number | null;
};

/**
 * The "Keep it running?" prompt for one app near its end: the deadline is
 * within 48 hours, or its CRM deal reached a late stage. Extend is the one
 * primary action; the upgrade line appears only on Pilot over its limits.
 */
export function KeepRunningPrompt({
  app,
  onExtend,
  onChanged,
  onOpen,
  variant = "popover",
  deal: givenDeal,
}: {
  app: KeepApp;
  onExtend: (deadline: number) => Promise<void> | void;
  onChanged?: () => void;
  onOpen?: () => void;
  variant?: "banner" | "popover";
  deal?: Deal | null;
}) {
  const billing = useBilling();
  const live = canExtend(app);
  const expiry = demoEnd();
  const demo = isDemo || expiry != null;
  const deal = useDeal(app.id, live, givenDeal);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const now = Date.now();
  if (!live) return null;
  const near = endsSoon(app.deadline, now);
  const late = !!deal && !deal.endedAt && isLateStage(deal.stage);
  if (!near && !late) return null;
  // Same label the app card shows (UntilLine), so the banner and the card
  // never disagree about the day the app ends.
  const view = near
    ? untilView({ createdAt: app.createdAt ?? now, deadline: app.deadline, now })
    : null;
  const endLabel =
    view && view.tone === "soon" && view.relative === "tomorrow"
      ? "Ends tomorrow"
      : view?.label ?? "";
  const sentence = near
    ? `${app.title} ${endLabel.charAt(0).toLowerCase()}${endLabel.slice(1)}. Keep it running?`
    : `${app.title} is at ${stageLabel(deal!.stage)}. Keep it running?`;

  async function extend() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = Math.min(expiry ?? Infinity, Math.max(now, app.deadline || 0) + (demo ? DAY : 7 * DAY));
      await onExtend(next);
      setDone(demo ? "Ends with the demo." : "Extended 7 days.");
      onChanged?.();
    } catch (e) {
      setError((e as Error).message || "Could not extend the app. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`keep keep-${variant}`} role="note" aria-label="Keep this app running">
      <div className="keep-main">
        <p className="keep-say">{sentence}</p>
        <div className="keep-actions">
          <Button
            type="button"
            size="sm"
            variant={variant === "banner" ? "default" : "outline"}
            disabled={busy || !!done}
            onClick={() => void extend()}
          >
            {busy ? "Extending…" : done ? "Extended" : demo ? "Extend up to 1 day" : "Extend 1 week"}
          </Button>
          {onOpen && (
            <button type="button" className="u-link" onClick={onOpen}>
              Open app
            </button>
          )}
          <span className="keep-note" role="status">
            {error || done}
          </span>
        </div>
        {billing && overPilot(billing) && <PilotUpgradeLine />}
      </div>
    </div>
  );
}

/** The Home banner: the app nearest its end, or whose deal reached a late stage. */
export function KeepRunningBanner({
  apps,
  onChanged,
  onOpen,
}: {
  apps: KeepApp[];
  onChanged?: () => void;
  onOpen?: (id: string) => void;
}) {
  const [deals, setDeals] = useState<Record<string, Deal | null>>({});
  const live = apps.filter(canExtend);
  const ids = live.map((a) => a.id).join(",");
  useEffect(() => {
    let alive = true;
    for (const a of live.slice(0, 8)) {
      void optional<{ deal: Deal | null }>(`/api/apps/${encodeURIComponent(a.id)}/deal`).then((r) => {
        if (!alive) return;
        setDeals((d) => ({ ...d, [a.id]: r.state === "ok" ? r.data.deal : null }));
      });
    }
    return () => {
      alive = false;
    };
    // One read per set of apps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const now = Date.now();
  const near = live
    .filter((a) => endsSoon(a.deadline, now))
    .sort((a, b) => a.deadline - b.deadline)[0];
  const late = near
    ? undefined
    : live.find((a) => {
        const d = deals[a.id];
        return d && !d.endedAt && isLateStage(d.stage);
      });
  const chosen = near ?? late;
  if (!chosen) return null;
  return (
    <KeepRunningPrompt
      key={chosen.id}
      app={chosen}
      variant="banner"
      deal={deals[chosen.id]}
      onOpen={onOpen ? () => onOpen(chosen.id) : undefined}
      onChanged={onChanged}
      onExtend={async (deadline) => {
        await api("/api/apps/" + encodeURIComponent(chosen.id) + "/deadline", { deadline });
      }}
    />
  );
}
