import { BarChart, LineChart, type ChartRow, type ChartSeries } from "@/kit/charts";
import { Section } from "@/kit/layout";
import { StatsBand } from "@/kit/hairline/stats-band";
import { call, type TableRow } from "@/lib/untl";
import { config, Empty, Records, words, Workspace } from "./Workspace";

const load = () => call<{ rows: TableRow[]; total: number }>("view");
const fmt = (v: number) => v.toLocaleString();
const plain = (key: string) => key.replaceAll("_", " ");
const count = (n: number, name: string) => {
  const label = name.toLowerCase();
  return `${n.toLocaleString()} ${n === 1 && label.endsWith("s") ? label.slice(0, -1) : label}`;
};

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
        const date = config.cols.find((c) => c.type === "date");
        const metricName = metric ? words(metric.name) : "Records";
        const valueOf = (row: TableRow) =>
          metric ? Number(row[metric.name]) || 0 : 1;
        const groupOf = (row: TableRow) => String(row[group.name] ?? "None");
        const dateOf = (row: TableRow) =>
          date ? String(row[date.name] ?? "").trim() : "";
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
        const byDate = new Map<string, Map<string, number>>();
        for (const row of rows) {
          const key = groupOf(row);
          const value = valueOf(row);
          sums.set(key, (sums.get(key) ?? 0) + value);
          const day = dateOf(row);
          if (!day) continue;
          const perGroup = byDate.get(day) ?? new Map<string, number>();
          perGroup.set(key, (perGroup.get(key) ?? 0) + value);
          byDate.set(day, perGroup);
        }
        const ranked = [...sums].sort((a, b) => b[1] - a[1]);
        const bars = ranked.slice(0, 8);
        const dates = [...byDate.keys()].sort();

        let takeaway = "";
        const [topLabel, topValue] = ranked[0] ?? ["", 0];
        if (topValue > 0 && (ranked.length >= 2 || dates.length >= 2)) {
          let change = "";
          if (dates.length >= 2) {
            const latest = dates[dates.length - 1];
            const prior = dates[dates.length - 2];
            const now = byDate.get(latest)?.get(topLabel) ?? 0;
            const before = byDate.get(prior)?.get(topLabel) ?? 0;
            if (before > 0 && now >= 0) {
              const pct = Math.round(((now - before) / before) * 100);
              const period =
                date?.name === "week"
                  ? "the week before"
                  : `the previous ${date ? plain(date.name) : "date"}`;
              change =
                pct === 0
                  ? `, about the same as ${period}`
                  : pct > 0
                    ? `, up ${pct}% from ${period}`
                    : `, down ${Math.abs(pct)}% from ${period}`;
            }
          }
          takeaway = `${topLabel} is the most used ${plain(group.name)}: ${count(topValue, metric ? metric.name : "record")}${change}.`;
        }

        const trendGroups = ranked
          .slice(0, 4)
          .filter(([label]) => dates.some((d) => byDate.get(d)?.has(label)));
        const showTrend = dates.length >= 2 && trendGroups.length > 0;
        const trendSeries: ChartSeries[] = showTrend
          ? trendGroups.map(([label], i) => ({ key: `s${i}`, label }))
          : [];
        const trendRows: ChartRow[] = showTrend
          ? dates.map((day) => {
              const row: ChartRow = { label: day };
              trendGroups.forEach(([label], i) => {
                row[`s${i}`] = byDate.get(day)?.get(label) ?? 0;
              });
              return row;
            })
          : [];

        return (
          <>
            <div className="rounded-2xl border bg-card">
              {takeaway && (
                <p className="border-b px-5 py-4 text-base font-medium text-balance sm:px-6 sm:text-lg">
                  {takeaway}
                </p>
              )}
              <StatsBand stats={stats} />
              {showTrend && (
                <Section
                  className="border-t p-5 sm:p-6"
                  title={`${metricName} by ${date ? plain(date.name) : "date"}`}
                >
                  <LineChart
                    rows={trendRows}
                    series={trendSeries}
                    area={trendSeries.length === 1}
                    format={fmt}
                    height={220}
                  />
                </Section>
              )}
              <Section
                className="border-t p-5 sm:p-6"
                title={`${metricName} by ${plain(group.name)}`}
              >
                <BarChart
                  data={bars.map(([label, value]) => ({ label, value }))}
                  format={fmt}
                  height={240}
                />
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
