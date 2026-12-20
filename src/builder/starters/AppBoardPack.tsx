import { Presentation } from "lucide-react";
import { AppHeader, PageBody, Section } from "@/kit/layout";
import { StatCard } from "@/kit/stat-card";
import { BarChart, LineChart } from "@/kit/charts";
import { MapTable } from "@/components/MapTable";
import { BoardPack } from "@/components/BoardPack";
import { NotesPanel } from "@/components/NotesPanel";
import { FollowUps } from "@/components/FollowUps";
import { CHART, DATA, OBJECTS, STATS } from "@/map-config";
import { formatMoney, formatNumber } from "@/lib/map";

export default function App() {
  return (
    <div className="min-h-dvh bg-background">
      <AppHeader
        title="Board pack review"
        description="Approve each section, then close the pack at the board meeting"
        icon={<Presentation />}
      />
      <PageBody>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {STATS.map((stat) => (
            <StatCard
              key={stat.label}
              label={stat.label}
              value={stat.value}
              format={
                stat.format === "money"
                  ? { style: "currency", currency: "USD", maximumFractionDigits: 0 }
                  : { maximumFractionDigits: stat.format === "int" ? 0 : 1 }
              }
              hint={stat.hint}
            />
          ))}
        </div>
        <Section title="Board pack" description="Sign off each item before the meeting.">
          <BoardPack />
        </Section>
        <Section title={CHART.title}>
          <div className="rounded-xl border bg-card p-4">
            {CHART.kind === "line" ? (
              <LineChart
                data={CHART.rows}
                format={CHART.format === "money" ? formatMoney : formatNumber}
                emptyText="No rows yet"
              />
            ) : (
              <BarChart
                data={CHART.rows}
                format={CHART.format === "money" ? formatMoney : formatNumber}
                emptyText="No rows yet"
              />
            )}
          </div>
        </Section>
        {OBJECTS.map((object) => (
          <Section key={object.name} title={object.label} count={DATA[object.name].length}>
            <MapTable
              rows={DATA[object.name]}
              columns={object.columns}
              emptyTitle={`No ${object.label.toLowerCase()} yet`}
              emptyHint="Rows from the connected map show here."
            />
          </Section>
        ))}
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <NotesPanel />
          <FollowUps />
        </div>
      </PageBody>
    </div>
  );
}
