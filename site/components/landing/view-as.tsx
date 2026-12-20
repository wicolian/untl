import { cn } from "@/lib/utils";
import { Reveal } from "./motion";

/*
 * One app, two prospects. The same page, the same rule, different rows.
 * The owner table on top holds every row; each panel shows only the rows
 * whose company matches the person signed in.
 */

const ALL = [
  { account: "Northwind HQ", company: "Northwind", seats: 120, active: 88 },
  { account: "Globex Labs", company: "Globex", seats: 60, active: 22 },
  { account: "Northwind EU", company: "Northwind", seats: 40, active: 31 },
  { account: "Globex Corp", company: "Globex", seats: 300, active: 212 },
  { account: "Northwind APAC", company: "Northwind", seats: 25, active: 19 },
];

const PEOPLE = [
  { email: "ana@northwind.example", company: "Northwind", dot: "bg-accent" },
  { email: "li@globex.example", company: "Globex", dot: "bg-until-line" },
];

function Table({ rows, showCompany = false }: { rows: typeof ALL; showCompany?: boolean }) {
  return (
    <table className="w-full text-left text-[12.5px]">
      <thead>
        <tr className="border-b border-line-strong font-mono text-[10px] tracking-wide text-quiet uppercase">
          <th className="py-1.5 pr-3 font-normal">Account</th>
          {showCompany ? <th className="hidden py-1.5 pr-3 font-normal sm:table-cell">Company</th> : null}
          <th className="py-1.5 pr-3 text-right font-normal">Seats</th>
          <th className="py-1.5 text-right font-normal">Weekly active</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.account} className="row-in border-b border-line last:border-0" style={{ transitionDelay: `${300 + i * 90}ms` }}>
            <td className="py-2 pr-3 text-ink">
              <span className="inline-flex items-center gap-2">
                {showCompany ? <span className={cn("size-1.5 rounded-full", r.company === "Northwind" ? "bg-accent" : "bg-until-line")} /> : null}
                {r.account}
              </span>
            </td>
            {showCompany ? <td className="hidden py-2 pr-3 text-body sm:table-cell">{r.company}</td> : null}
            <td className="py-2 pr-3 text-right font-mono text-body">{r.seats}</td>
            <td className="py-2 text-right font-mono text-body">{r.active}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ViewAs() {
  return (
    <Reveal className="view-as">
      {/* Owner, in Studio */}
      <div className="mx-auto max-w-[620px] rounded-[14px] border border-line bg-panel p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[13px] font-medium text-ink">You, in Studio</p>
          <span className="font-mono text-[11px] text-quiet">all 5 rows</span>
        </div>
        <div className="mt-2">
          <Table rows={ALL} showCompany />
        </div>
      </div>

      {/* The rule */}
      <div className="relative mx-auto flex max-w-[860px] flex-col items-center py-6">
        <span aria-hidden="true" className="absolute top-0 bottom-0 left-1/2 w-px bg-line-strong" />
        <p className="relative rounded-full border border-line-strong bg-paper px-4 py-2 text-center text-[13px] text-ink">
          Each person sees rows where <span className="font-mono text-accent">company</span> matches their company
        </p>
      </div>

      {/* Two prospects, same app */}
      <div className="grid gap-5 md:grid-cols-2">
        {PEOPLE.map((p) => {
          const rows = ALL.filter((r) => r.company === p.company);
          const seats = rows.reduce((a, r) => a + r.seats, 0);
          const active = rows.reduce((a, r) => a + r.active, 0);
          return (
            <div key={p.email} className="overflow-hidden rounded-[14px] border border-line-strong bg-paper shadow-lift">
              <div className="flex h-9 items-center gap-2 border-b border-line bg-panel px-3.5">
                <span className={cn("size-1.5 rounded-full", p.dot)} />
                <span className="truncate font-mono text-[11px] text-body">{p.email}</span>
                <span className="ml-auto font-mono text-[11px] text-quiet">poc.acmedata.com</span>
              </div>
              <div className="p-4 sm:p-5">
                <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Usage dashboard</p>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div className="rounded-[9px] border border-line bg-panel px-3 py-2">
                    <p className="font-mono text-[10px] tracking-wide text-quiet uppercase">Seats</p>
                    <p className="mt-0.5 font-mono text-[22px] text-ink">{seats}</p>
                  </div>
                  <div className="rounded-[9px] border border-line bg-panel px-3 py-2">
                    <p className="font-mono text-[10px] tracking-wide text-quiet uppercase">Weekly active</p>
                    <p className="mt-0.5 font-mono text-[22px] text-ink">{active}</p>
                  </div>
                </div>
                <div className="mt-3">
                  <Table rows={rows} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Reveal>
  );
}
