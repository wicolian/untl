"use client";

import { cn } from "@/lib/utils";
import { usePhases } from "./motion";

/*
 * The deal loop as five steps on one rail. One stage shows the active step:
 * real Studio screenshots where Studio has the screen, drawn panels for the
 * prospect's side and the usage feed. Steps advance on their own while on
 * screen; a click holds one.
 */

const STEPS = [
  { name: "Connect", line: "Your product data read only, and the CRM deal." },
  { name: "Build", line: "Open a POC starter and shape it on the prospect." },
  { name: "Prospect signs in", line: "On your domain, by email code. Only their rows." },
  { name: "Usage", line: "Who opened it, what they did, and when." },
  { name: "Push to CRM", line: "The deal closes, the app ends, the result goes to the deal." },
];
const MS = [4200, 4200, 4200, 4200, 5200];

function Shot({ name, alt, pos = "object-left-top" }: { name: string; alt: string; pos?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/shots/${name}-light.webp`} alt={alt} width={1440} height={900} loading="lazy" decoding="async" className={cn("block h-full w-full object-cover dark:hidden", pos)} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/shots/${name}-dark.webp`} alt={alt} width={1440} height={900} loading="lazy" decoding="async" className={cn("hidden h-full w-full object-cover dark:block", pos)} />
    </>
  );
}

function Connect() {
  const rows = [
    { name: "Product database", kind: "Postgres, read only", state: "Connected", n: "12 tables" },
    { name: "HubSpot", kind: "CRM", state: "Connected", n: "42 open deals" },
    { name: "Demo dataset", kind: "CSV", state: "Connected", n: "3 files" },
  ];
  return (
    <div className="grid h-full place-items-center bg-well p-4 sm:p-10">
      <div className="w-full max-w-[580px] rounded-[12px] border border-line-strong bg-panel p-4 shadow-lift sm:p-6">
        <p className="text-[15px] font-semibold text-ink">Sources</p>
        <ul className="mt-3 divide-y divide-line text-[13px]">
          {rows.map((r, i) => (
            <li key={r.name} className="stage-item flex items-center gap-3 py-2.5" style={{ animationDelay: `${120 + i * 110}ms` }}>
              <span className="grid size-7 flex-none place-items-center rounded-[7px] border border-line bg-paper font-mono text-[11px] text-body">{r.name[0]}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{r.name}</span>
                <span className="block truncate font-mono text-[11px] text-quiet">{r.kind}</span>
              </span>
              <span className="hidden font-mono text-[11px] text-quiet sm:block">{r.n}</span>
              <span className="inline-flex items-center gap-1.5 text-[12px] text-verified">
                <span className="size-1.5 rounded-full bg-verified" />
                {r.state}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function SignIn() {
  return (
    <div className="grid h-full place-items-center bg-well p-4 sm:p-10">
      <div className="w-full max-w-[380px]">
        <p className="mb-2 text-center font-mono text-[11px] text-quiet">poc.acmedata.com</p>
        <div className="rounded-[12px] border border-line-strong bg-panel p-5 shadow-lift">
          <p className="text-[16px] font-semibold tracking-[-0.01em] text-ink">Northwind usage dashboard</p>
          <p className="mt-1 text-[13px] text-body">Enter the code we sent to ana@northwind.example.</p>
          <div className="mt-4 flex gap-1.5">
            {"482913".split("").map((d, i) => (
              <span key={i} className="grid h-10 flex-1 place-items-center rounded-[8px] border border-line-strong bg-paper font-mono text-[16px] text-ink">
                <span className="stage-item" style={{ animationDelay: `${200 + i * 120}ms` }}>{d}</span>
              </span>
            ))}
          </div>
          <div className="stage-item mt-4 rounded-[9px] bg-btn py-2.5 text-center text-[13px] font-medium text-on" style={{ animationDelay: "1000ms" }}>
            Sign in
          </div>
          <p className="mt-3 text-[12px] leading-5 text-quiet">Only people at northwind.example can sign in. Each person sees only their rows.</p>
        </div>
      </div>
    </div>
  );
}

function Usage() {
  const tiles = [
    { k: "People", v: "4" },
    { k: "Opens", v: "14" },
    { k: "Actions", v: "9" },
    { k: "Saves", v: "3" },
  ];
  const feed = [
    { who: "ana@northwind.example", what: "Submit a request", when: "2 min ago" },
    { who: "li@northwind.example", what: "Opened", when: "18 min ago" },
    { who: "ana@northwind.example", what: "Saved a view", when: "1 h ago" },
    { who: "Link visitor", what: "Opened", when: "3 h ago" },
  ];
  return (
    <div className="grid h-full place-items-center bg-well p-4 sm:p-10">
      <div className="w-full max-w-[620px] rounded-[12px] border border-line-strong bg-panel p-4 shadow-lift sm:p-6">
        <p className="text-[15px] font-semibold text-ink">Usage</p>
        <div className="mt-3 grid grid-cols-4 divide-x divide-line rounded-[9px] border border-line">
          {tiles.map((t, i) => (
            <div key={t.k} className="px-3 py-2.5">
              <p className="font-mono text-[10px] tracking-wide text-quiet uppercase">{t.k}</p>
              <p className="stage-item mt-1 font-mono text-[20px] text-ink" style={{ animationDelay: `${100 + i * 90}ms` }}>{t.v}</p>
            </div>
          ))}
        </div>
        <ul className="mt-3 divide-y divide-line text-[12.5px]">
          {feed.map((f, i) => (
            <li key={i} className="stage-item grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]" style={{ animationDelay: `${450 + i * 110}ms` }}>
              <span className="truncate text-ink">{f.who}</span>
              <span className="hidden truncate text-body sm:block">{f.what}</span>
              <span className="font-mono text-[11px] text-quiet">{f.when}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Push() {
  return (
    <div className="relative h-full">
      <div className="absolute inset-0 opacity-40">
        <Shot name="close" alt="" />
      </div>
      <div className="relative grid h-full place-items-center p-4 sm:p-10">
        <div className="stage-item w-full max-w-[500px] rounded-[12px] border border-line-strong bg-panel p-4 shadow-lift sm:p-6">
          <div className="flex items-center justify-between">
            <p className="text-[14px] font-semibold text-ink">Note on HubSpot deal</p>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-verified">
              <span className="size-1.5 rounded-full bg-verified" />
              Pushed
            </span>
          </div>
          <pre className="mt-3 overflow-hidden rounded-[8px] border border-line bg-well p-3 font-mono text-[11.5px] leading-[1.65] whitespace-pre-wrap text-body">
{`Untl POC: approval flow: Northwind
Status: closed
Usage: 4 people, 14 opens, 9 actions, 3 saves.
Top actions: Submit a request (5).`}
          </pre>
          <p className="mt-3 text-[12px] text-quiet">The app ended on Closed Won. Its records stay on the map.</p>
        </div>
      </div>
    </div>
  );
}

export function DealLoop() {
  const { ref, phase, pick, manual, inView, reduced } = usePhases(STEPS.length, MS, 4);
  const playing = inView && !manual && !reduced;

  return (
    <div ref={ref}>
      {/* The rail */}
      <ol className="relative grid grid-cols-5 gap-2 sm:gap-4" aria-label="The deal loop">
        <span aria-hidden="true" className="absolute top-[11px] right-[10%] left-[10%] h-px bg-line-strong" />
        <span
          aria-hidden="true"
          className="absolute top-[11px] left-[10%] h-px origin-left bg-until-line transition-transform duration-700 ease-[cubic-bezier(.77,0,.175,1)]"
          style={{ width: "80%", transform: `scaleX(${phase / (STEPS.length - 1)})` }}
        />
        {STEPS.map((s, i) => {
          const on = i === phase;
          const done = i < phase;
          return (
            <li key={s.name} className="relative">
              <button type="button" onClick={() => pick(i)} aria-current={on ? "step" : undefined} className="group flex w-full flex-col items-center text-center">
                <span
                  className={cn(
                    "relative z-10 grid size-[23px] place-items-center rounded-full border bg-paper font-mono text-[10.5px] transition-colors duration-300",
                    on ? "border-until-line text-until" : done ? "border-until-line bg-until-line text-paper" : "border-line-strong text-quiet group-hover:text-ink",
                  )}
                >
                  {i + 1}
                </span>
                <span className={cn("mt-2.5 text-[12px] leading-tight font-medium transition-colors sm:text-[14px]", on ? "text-ink" : "text-quiet group-hover:text-body")}>{s.name}</span>
                <span className="mt-2 hidden h-[2px] w-12 overflow-hidden rounded-full bg-line sm:block">
                  {on ? <span key={`${phase}-${playing}`} className={cn("block h-full origin-left bg-until-line", playing ? "step-timer" : "")} style={{ animationDuration: `${MS[i]}ms` }} /> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* The stage */}
      <div className="mt-8 overflow-hidden rounded-[14px] border border-line-strong bg-paper shadow-lift">
        <div className="flex h-9 items-center gap-3 border-b border-line bg-panel px-3.5">
          <span className="font-mono text-[11px] text-quiet">{String(phase + 1).padStart(2, "0")} / 05</span>
          <span key={phase} className="swap-in min-w-0 truncate text-[12.5px] text-body">{STEPS[phase].line}</span>
        </div>
        <div className="relative aspect-[4/5] sm:aspect-auto sm:h-[460px]">
          <div key={phase} className="stage-in absolute inset-0">
            {phase === 0 ? <Connect /> : null}
            {phase === 1 ? (
              <Shot
                name="contract"
                pos="object-[72%_0] sm:object-left-top"
                alt="Untl Studio with a Sales POC draft in the middle and the Contract panel on the right: what it reads, what it may do, who signs in, and when it ends."
              />
            ) : null}
            {phase === 2 ? <SignIn /> : null}
            {phase === 3 ? <Usage /> : null}
            {phase === 4 ? <Push /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
