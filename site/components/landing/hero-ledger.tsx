"use client";

import { cn } from "@/lib/utils";
import { Mark } from "@/components/icons";
import { Frame, Status } from "./frame";
import { usePhases } from "./motion";

/*
 * The app ledger from Studio, drawn in code so it stays sharp and can move.
 * The Northwind POC row plays the deal loop: the deal moves through its stages,
 * the prospect uses the app, the deal closes, the app ends and the result goes
 * to the CRM. Then it starts again.
 */

const PHASES = [
  { stage: "Discovery", fill: 0.16, toast: null },
  { stage: "Discovery", fill: 0.34, toast: { dot: "bg-verified", text: "ana@northwind.example signed in" } },
  { stage: "Proposal", fill: 0.56, toast: { dot: "bg-accent", text: "Submit a request, by ana@northwind.example" } },
  { stage: "Contract sent", fill: 0.8, toast: { dot: "bg-accent", text: "4 people, 14 opens, 9 actions" } },
  { stage: "Closed Won", fill: 1, toast: { dot: "bg-until-line", text: "Deal won. App ended. Result pushed to HubSpot." } },
] as const;
const MS = [1400, 2200, 2200, 2200, 3600];

function Track({ fill, ended, tone = "until", label, labelClass }: { fill: number; ended?: boolean; tone?: "until" | "quiet" | "danger"; label: string; labelClass?: string }) {
  const lineColor = tone === "quiet" ? "bg-graphite" : tone === "danger" ? "bg-danger" : "bg-until-line";
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="relative h-px flex-1 bg-line-strong">
        <span className="absolute -top-[3px] left-0 h-[7px] w-px bg-graphite" />
        <span
          className={cn("absolute inset-0 origin-left transition-transform duration-[900ms] ease-[cubic-bezier(.77,0,.175,1)]", lineColor)}
          style={{ transform: `scaleX(${fill})` }}
        />
      </span>
      <span
        className={cn(
          "size-[7px] flex-none rotate-45 border transition-colors duration-500",
          tone === "quiet" ? "border-graphite" : tone === "danger" ? "border-danger bg-danger" : "border-until-line",
          ended && (tone === "quiet" ? "bg-graphite" : "bg-until-line"),
          !ended && tone === "until" && "bg-paper",
        )}
      />
      <span className={cn("w-[132px] flex-none truncate font-mono text-[11.5px]", tone === "quiet" ? "text-quiet" : tone === "danger" ? "text-danger" : "text-until", labelClass)}>{label}</span>
    </div>
  );
}

export function HeroLedger() {
  const { ref, phase } = usePhases(PHASES.length, MS, 3);
  const p = PHASES[phase];
  const ended = phase === PHASES.length - 1;

  return (
    <div ref={ref} className="relative">
      <Frame
        label="app.untl.fyi / apps"
        right={<span className="font-mono text-[11px] text-quiet">Workspace: Acme Data</span>}
        bodyClassName="grid md:grid-cols-[188px_minmax(0,1fr)]"
      >
        {/* Studio side rail */}
        <aside className="hidden border-r border-line bg-panel p-3 md:block" aria-hidden="true">
          <div className="flex items-center gap-1.5 px-1 py-1 text-[14px] font-semibold text-ink">
            <Mark className="size-3.5 text-accent" />
            Untl
          </div>
          <div className="mt-3 rounded-[8px] bg-btn px-2.5 py-1.5 text-[12px] font-medium text-on">+ New app</div>
          <ul className="mt-3 space-y-0.5 text-[12.5px] text-body">
            <li className="flex items-center justify-between rounded-[6px] bg-hover px-2 py-1.5 text-ink">
              Apps <span className="font-mono text-[10.5px] text-verified">3 live</span>
            </li>
            <li className="px-2 py-1.5">Templates</li>
            <li className="px-2 py-1.5">Business map</li>
            <li className="px-2 py-1.5">Import</li>
          </ul>
        </aside>

        <div className="min-w-0 px-4 pt-5 pb-16 sm:px-7 sm:pt-6">
          <div className="flex items-center justify-between">
            <p className="text-[20px] font-semibold tracking-[-0.02em] text-ink sm:text-[22px]">Apps</p>
            <span className="rounded-[8px] bg-btn px-3 py-1.5 text-[12px] font-medium text-on">New app</span>
          </div>

          <div className="mt-4 text-[13px]" role="table" aria-label="A sample app ledger. The Northwind POC ends when its deal closes.">
            <div role="row" className="hidden grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_72px_minmax(0,1.25fr)] gap-4 border-b border-line-strong pb-2 font-mono text-[10.5px] tracking-wide text-quiet uppercase sm:grid">
              <span role="columnheader">App</span>
              <span role="columnheader">Who uses it</span>
              <span role="columnheader">Status</span>
              <span role="columnheader">Until</span>
            </div>

            {/* The row that plays the loop */}
            <div
              role="row"
              className="relative isolate grid grid-cols-1 gap-x-4 gap-y-2 border-b border-line py-3 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_72px_minmax(0,1.25fr)] sm:items-center"
            >
              <span aria-hidden="true" className="absolute inset-y-1 -right-2 -left-2 -z-10 rounded-[8px] bg-panel ring-1 ring-line sm:-right-3 sm:-left-3" />
              <span role="cell" className="flex min-w-0 items-center justify-between gap-2">
                <span className="truncate font-medium text-ink">Northwind POC: usage dashboard</span>
                <span className="sm:hidden"><Status state={ended ? "ended" : "live"} /></span>
              </span>
              <span role="cell" className="hidden min-w-0 truncate text-body sm:block">People at northwind.example</span>
              <span role="cell" className="hidden sm:block"><Status state={ended ? "ended" : "live"} /></span>
              <span role="cell" className="min-w-0">
                <Track fill={p.fill} ended={ended} label={ended ? "Ended: deal won" : "Until deal closes"} />
                <span className="mt-1.5 flex items-center gap-1.5 font-mono text-[10.5px] text-quiet">
                  HubSpot deal
                  <span key={p.stage} className="swap-in rounded-[5px] border border-line bg-paper px-1.5 py-px text-body">
                    {p.stage}
                  </span>
                </span>
              </span>
            </div>

            {[
              { app: "Globex POC: approval flow", who: "3 named emails", fill: 0.62, label: "Ends Jan 8, 2027", tone: "until" as const },
              { app: "Partner portal: Q1 summit", who: "Anyone with an email code", fill: 0.9, label: "Ends Dec 22", tone: "danger" as const },
              { app: "Initech POC: integration", who: "Only you", fill: 1, label: "Ended Dec 20", tone: "quiet" as const, ended: true },
            ].map((r) => (
              <div
                key={r.app}
                role="row"
                className="grid grid-cols-1 gap-x-4 gap-y-2 border-b border-line py-3 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_72px_minmax(0,1.25fr)] sm:items-center"
              >
                <span role="cell" className="flex min-w-0 items-center justify-between gap-2">
                  <span className={cn("truncate", r.ended ? "text-body" : "font-medium text-ink")}>{r.app}</span>
                  <span className="sm:hidden"><Status state={r.ended ? "ended" : "live"} /></span>
                </span>
                <span role="cell" className="hidden min-w-0 truncate text-body sm:block">{r.who}</span>
                <span role="cell" className="hidden sm:block"><Status state={r.ended ? "ended" : "live"} /></span>
                <span role="cell" className="min-w-0"><Track fill={r.fill} ended={r.ended} tone={r.tone} label={r.label} /></span>
              </div>
            ))}
          </div>
        </div>
      </Frame>

      {/* Usage and CRM events, the way Studio shows them */}
      <div aria-live="polite" className="pointer-events-none absolute right-3 bottom-3 left-3 flex justify-end sm:right-5 sm:bottom-4 sm:left-auto">
        {p.toast ? (
          <div key={phase} className="toast-in flex max-w-full items-center gap-2.5 rounded-[10px] border border-line-strong bg-panel px-3.5 py-2.5 text-[12.5px] text-ink shadow-lift">
            <span className={cn("size-1.5 flex-none rounded-full", p.toast.dot)} />
            <span className="truncate">{p.toast.text}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
