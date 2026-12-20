import { Section } from "@/kit/layout";
import { StatsBand } from "@/kit/hairline/stats-band";
import { call, type TableRow } from "@/lib/untl";
import { config, Empty, Records, words, Workspace } from "./Workspace";

const load = () => call<{ rows: TableRow[]; total: number }>("view");

export default function App() {
  return (
    <Workspace load={load}>
      {({ rows, total }, { manager, run }) => {
        if (!rows.length)
          return (
            <Empty
              title={`No ${config.label} rows yet`}
              manager={manager}
              action="Load sample usage"
              hint="Rows will appear when the connected data has them."
              onLoad={
                config.sample
                  ? () => run("load_sample", {}, "Sample usage loaded.")
                  : undefined
              }
            />
          );

        const numbers = config.cols.filter((c) => c.type === "number");
        const metric = numbers.find((c) => c.name === "events") ?? numbers[0];
        const group =
          config.cols.find((c) => c.name === "feature") ??
          config.cols.find((c) => c.type === "text" && c.name !== config.key) ??
          config.cols[0];
        const stats = [
          { label: "Records", value: total },
          ...numbers.slice(0, 2).map((c) => ({
            label:
              c.name === "active_users" ? "Active users (sum)" : words(c.name),
            value: rows.reduce(
              (sum, row) => sum + (Number(row[c.name]) || 0),
              0,
            ),
          })),
        ];
        const sums = new Map<string, number>();
        for (const row of rows) {
          const key = String(row[group.name] ?? "None");
          sums.set(
            key,
            (sums.get(key) ?? 0) + (metric ? Number(row[metric.name]) || 0 : 1),
          );
        }
        const ranked = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 8);
        const max = Math.max(1, ...ranked.map(([, value]) => Math.abs(value)));
        return (
          <>
            <div className="rounded-2xl border bg-card">
              <StatsBand stats={stats} />
              <Section
                className="border-t p-5 sm:p-6"
                title={`${metric ? words(metric.name) : "Records"} by ${group.name.replaceAll("_", " ")}`}
              >
                {ranked.map(([label, value]) => (
                  <div
                    key={label}
                    className="grid grid-cols-[minmax(5rem,1fr)_3fr_auto] items-center gap-4"
                  >
                    <span>{label}</span>
                    <div className="h-3 overflow-hidden rounded-sm bg-muted">
                      <div
                        className={
                          value < 0
                            ? "h-full bg-destructive"
                            : "h-full bg-primary dark:bg-[var(--success)]"
                        }
                        style={{ width: (Math.abs(value) * 100) / max + "%" }}
                      />
                    </div>
                    <span className="min-w-12 text-right font-medium tabular-nums">
                      {value.toLocaleString()}
                    </span>
                  </div>
                ))}
              </Section>
            </div>
            <Section
              title={words(config.label)}
              count={rows.length}
              description={
                total > rows.length
                  ? `Totals and chart use the first ${rows.length} of ${total} rows.`
                  : undefined
              }
            >
              <Records rows={rows} />
            </Section>
          </>
        );
      }}
    </Workspace>
  );
}
