import { cn } from "@/lib/utils";

/*
 * Any builder in: four ways an app arrives, one manifest (untl.json), and the
 * four things every app gets before anyone outside opens it. The dashes move
 * left to right; with reduced motion they stand still.
 */

const IN = [
  { name: "Claude", how: "artifact or HTML page" },
  { name: "Lovable", how: "zip export" },
  { name: "v0", how: "zip export" },
  { name: "Codex", how: "public GitHub repo" },
];
const OUT = [
  { name: "Email-code sign-in", how: "on your domain" },
  { name: "A row rule", how: "checked on the server" },
  { name: "Named actions", how: "the only way to write" },
  { name: "An end", how: "a date or the deal" },
];

// Four rows of 44px with 12px gaps: centres at 22, 78, 134, 190; middle 106.
const YS = [22, 78, 134, 190];

function Wires({ dir }: { dir: "in" | "out" }) {
  return (
    <svg viewBox="0 0 96 212" width="96" height="212" className="hidden text-line-strong lg:block" aria-hidden="true">
      {YS.map((y, i) => {
        const d = dir === "in" ? `M0 ${y} C 52 ${y}, 44 106, 96 106` : `M0 106 C 52 106, 44 ${y}, 96 ${y}`;
        return (
          <g key={y}>
            <path d={d} fill="none" stroke="currentColor" strokeWidth="1" />
            <path d={d} fill="none" stroke="var(--until-line)" strokeWidth="1.5" strokeLinecap="round" className="wire-dash" style={{ animationDelay: `${i * -0.45}s` }} />
          </g>
        );
      })}
    </svg>
  );
}

function Chip({ name, how, mono = false, tone = "in" }: { name: string; how: string; mono?: boolean; tone?: "in" | "out" }) {
  return (
    <div className="flex h-11 items-center gap-2.5 rounded-[10px] border border-line-strong bg-panel px-3">
      {tone === "in" ? (
        <span className="grid size-6 flex-none place-items-center rounded-[6px] bg-btn font-mono text-[10.5px] font-semibold text-on">{name.slice(0, 2)}</span>
      ) : (
        <span className="grid size-6 flex-none place-items-center rounded-[6px] border border-verified/30 bg-verified-tint text-verified">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
        </span>
      )}
      <span className="min-w-0 leading-tight">
        <span className={cn("block truncate text-[13px] font-medium text-ink", mono && "font-mono")}>{name}</span>
        <span className="block truncate text-[11.5px] text-quiet">{how}</span>
      </span>
    </div>
  );
}

function Down() {
  return (
    <div className="flex justify-center py-3 lg:hidden" aria-hidden="true">
      <span className="h-8 w-px bg-line-strong" />
    </div>
  );
}

export function Builders({ manifest }: { manifest: string }) {
  return (
    <div className="grid items-center lg:grid-cols-[minmax(0,1fr)_96px_minmax(0,1.35fr)_96px_minmax(0,1fr)]">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-1" aria-label="Where apps come from">
        {IN.map((x) => (
          <li key={x.name}><Chip {...x} /></li>
        ))}
      </ul>
      <Wires dir="in" />
      <Down />
      <div className="overflow-hidden rounded-[14px] border border-line-strong bg-panel shadow-lift">
        <div className="flex h-9 items-center border-b border-line px-3.5">
          <span className="font-mono text-[11.5px] text-ink">untl.json</span>
          <span className="ml-auto font-mono text-[11px] text-quiet">the contract</span>
        </div>
        <div className="manifest" dangerouslySetInnerHTML={{ __html: manifest }} />
      </div>
      <Down />
      <Wires dir="out" />
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-1" aria-label="What every app gets">
        {OUT.map((x) => (
          <li key={x.name}><Chip {...x} tone="out" /></li>
        ))}
      </ul>
    </div>
  );
}
