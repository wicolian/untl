import { Handshake } from "lucide-react";
import { AppHeader, PageBody, Section } from "@/kit/layout";
import { MapTable } from "@/components/MapTable";
import { RegistrationForm } from "@/components/RegistrationForm";
import { FollowUps } from "@/components/FollowUps";
import { DATA, OBJECTS } from "@/map-config";

export default function App() {
  return (
    <div className="min-h-dvh bg-background">
      <AppHeader
        title="Partner portal"
        description="Register for the Q1 summit and see partner accounts"
        icon={<Handshake />}
      />
      <PageBody>
        <RegistrationForm />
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
