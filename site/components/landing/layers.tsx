"use client";

import { cn } from "@/lib/utils";
import { usePhases } from "./motion";

/*
 * The three layers as one diagram: Business map, then scoped actions, then the
 * runtime. The active layer plays its own small scene. It steps on its own
 * while on screen; hover or click a layer to hold it.
 */

const LAYERS = [
  { n: "01", name: "Business map", line: "Sources become shared objects. Apps read the map, never a copy." },
  { n: "02", name: "Scoped actions", line: "Every write is a named action: who may run it, which tables, and a reason." },
  { n: "03", name: "Runtime", line: "Sign-in on your domain, rows checked on the server, and an end." },
];

function MapScene({ on }: { on: boolean }) {
  const sources = ["HubSpot", "Postgres", "Sheets"];
  const objects = ["Account", "Deal", "Contact"];
  return (
    <div className="relative grid h-full grid-cols-[1fr_auto_1fr] items-center gap-3 text-[12px]">
      <ul className="space-y-2">
        {sources.map((s) => (
          <li key={s} className="rounded-[7px] border border-line bg-paper px-2.5 py-1.5 font-mono text-[11px] text-body">{s}</li>
        ))}
      </ul>
      <svg width="34" height="96" viewBox="0 0 34 96" className="text-line-strong" aria-hidden="true">
        {[16, 48, 80].map((y) => (
          <path key={y} d={`M0 ${y} C 17 ${y}, 17 16, 34 16`} fill="none" stroke="currentColor" className={cn(on && "flow-dash")} strokeWidth="1" />
        ))}
      </svg>
      <ul className="space-y-2">
        {objects.map((o, i) => (
          <li
            key={o}
            className={cn(
              "rounded-[7px] border px-2.5 py-1.5 font-medium transition-colors duration-500",
              on && i === 0 ? "border-accent bg-tint text-accent" : "border-line-strong bg-panel text-ink",
            )}
          >
            {o}
          </li>
        ))}
      </ul>
      <p className={cn("absolute right-0 -bottom-1 left-0 text-center font-mono text-[10.5px] text-quiet transition-opacity duration-500", on ? "opacity-100" : "opacity-0")}>
        Account has many Deals
      </p>
    </div>
  );
}

function ActionScene({ on }: { on: boolean }) {
  return (
    <div className="flex h-full flex-col justify-center gap-2 text-[12px]">
      <div className="rounded-[8px] border border-line-strong bg-panel p-2.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-ink">Log a call</span>
          <span className="rounded-[5px] bg-well px-1.5 py-px font-mono text-[10px] text-quiet">action</span>
        </div>
        <dl className="mt-1.5 grid grid-cols-[52px_1fr] gap-y-0.5 font-mono text-[10.5px]">
          <dt className="text-quiet">who</dt><dd className="text-body">owner, user</dd>
          <dt className="text-quiet">writes</dt><dd className="text-body">calls</dd>
          <dt className="text-quiet">reason</dt><dd className="text-body">required</dd>
        </dl>
      </div>
      <div className={cn("log-line flex items-center gap-2 rounded-[7px] border border-line bg-paper px-2.5 py-1.5", on && "is-on")}>
        <span className="size-1.5 rounded-full bg-verified" />
        <span className="truncate text-body">ana@ ran Log a call: &ldquo;Demo follow-up&rdquo;</span>
      </div>
      <div className={cn("log-line flex items-center gap-2 rounded-[7px] border border-line bg-paper px-2.5 py-1.5 [transition-delay:500ms]", on && "is-on")}>
        <span className="size-1.5 rounded-full bg-danger" />
        <span className="truncate text-body">Write to accounts refused and undone</span>
      </div>
    </div>
  );
}

function RuntimeScene({ on }: { on: boolean }) {
  const code = "482913";
  return (
    <div className="flex h-full flex-col justify-center gap-2.5 text-[12px]">
      <div className="rounded-[8px] border border-line-strong bg-panel p-2.5">
        <p className="font-mono text-[10.5px] text-quiet">poc.acmedata.com</p>
        <p className="mt-0.5 text-ink">Code sent to ana@northwind.example</p>
        <div className="mt-2 flex gap-1">
          {code.split("").map((d, i) => (
            <span
              key={i}
              className="grid h-6 w-5 place-items-center rounded-[4px] border border-line bg-paper font-mono text-[11px] text-ink"
            >
              <span className={cn("code-digit", on && "is-on")} style={{ transitionDelay: on ? `${150 + i * 110}ms` : "0ms" }}>{d}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between rounded-[7px] border border-line bg-paper px-2.5 py-1.5">
        <span className="text-body">Rows ana can see</span>
        <span className="font-mono text-[11px] text-ink">3, all Northwind</span>
      </div>
      <div className="flex items-center gap-2 px-0.5">
        <span className="relative h-px flex-1 bg-line-strong">
          <span className="absolute inset-0 origin-left bg-until-line transition-transform duration-[1400ms] ease-[cubic-bezier(.77,0,.175,1)]" style={{ transform: `scaleX(${on ? 0.7 : 0.2})` }} />
        </span>
        <span className="size-[7px] rotate-45 border border-until-line bg-paper" />
        <span className="font-mono text-[10.5px] text-until">Until deal closes</span>
      </div>
    </div>
  );
}

const SCENES = [MapScene, ActionScene, RuntimeScene];
const MS = [4200, 4200, 4200];

export function Layers() {
  const { ref, phase, pick, manual, resume } = usePhases(3, MS, 2);

  return (
    <div ref={ref} onMouseLeave={() => manual && resume()}>
      <div className="relative grid gap-4 lg:grid-cols-3 lg:gap-10">
        {LAYERS.map((l, i) => {
          const Scene = SCENES[i];
          const on = phase === i;
          return (
            <button
              key={l.name}
              type="button"
              onMouseEnter={() => pick(i)}
              onFocus={() => pick(i)}
              onClick={() => pick(i)}
              aria-pressed={on}
              className={cn(
                "group relative flex flex-col rounded-[14px] border bg-panel p-4 text-left transition-[border-color,box-shadow,transform] duration-300 active:scale-[0.99]",
                on ? "border-line-strong shadow-lift" : "border-line",
              )}
            >
              <span className="flex items-baseline gap-2.5">
                <span className={cn("font-mono text-[11px] transition-colors", on ? "text-until" : "text-quiet")}>{l.n}</span>
                <span className="text-[17px] font-semibold tracking-[-0.015em] text-ink">{l.name}</span>
              </span>
              <span className="mt-3 block h-[220px] rounded-[10px] border border-line bg-well p-3">
                <Scene on={on} />
              </span>
              <span className="mt-3 block text-[14px] leading-6 text-body">{l.line}</span>
              {/* connector to the next layer */}
              {i < 2 ? (
                <span aria-hidden="true" className="absolute top-1/2 -right-10 hidden h-px w-10 overflow-hidden bg-line-strong lg:block">
                  <span className={cn("absolute inset-0 bg-until-line transition-transform duration-700 ease-out origin-left", on ? "scale-x-100" : "scale-x-0")} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <p className="mt-6 flex items-center gap-2 font-mono text-[11.5px] text-quiet">
        <span className="inline-block h-px w-6 bg-line-strong" />
        Your app sits on top: made in Untl, Claude, Lovable, v0 or Codex.
      </p>
    </div>
  );
}
