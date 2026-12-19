import { ClipboardCheck } from "lucide-react";
import { AppHeader, PageBody, Section } from "@/kit/layout";
import { StatCard } from "@/kit/stat-card";
import { MapTable } from "@/components/MapTable";
import { ApprovalQueue } from "@/components/ApprovalQueue";
import { NotesPanel } from "@/components/NotesPanel";
import { FollowUps } from "@/components/FollowUps";
import { DATA, OBJECTS, STATS } from "@/map-config";

export default function App() {
  return (
    <div className="min-h-dvh bg-background">
      <AppHeader
        title="Discount approvals"
        description="Requests above the discount limit, decided in one place"
        icon={<ClipboardCheck />}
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
        <ApprovalQueue />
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
