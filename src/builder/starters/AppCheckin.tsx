import { DoorOpen } from "lucide-react";
import { AppHeader, PageBody, Section } from "@/kit/layout";
import { StatCard } from "@/kit/stat-card";
import { MapTable } from "@/components/MapTable";
import { CheckinDesk } from "@/components/CheckinDesk";
import { FollowUps } from "@/components/FollowUps";
import { DATA, OBJECTS, STATS } from "@/map-config";

export default function App() {
  return (
    <div className="min-h-dvh bg-background">
      <AppHeader
        title="Event check-in desk"
        description="Guests arrive at the door and the desk closes after the event"
        icon={<DoorOpen />}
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
        <Section title="Check-in desk" description="Check in arrivals, then close the desk after the event.">
          <CheckinDesk />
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
        <FollowUps />
      </PageBody>
    </div>
  );
}
