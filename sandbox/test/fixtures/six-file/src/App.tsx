import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Filters } from "@/components/Filters";
import { RequestForm } from "@/components/RequestForm";
import { RequestTable } from "@/components/RequestTable";
import { Summary } from "@/components/Summary";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { dataset, useSharedState } from "@/lib/untl";
import type { Request, Status } from "@/lib/requests";

export default function App() {
  const { state, patch, error } = useSharedState<{ requests?: Request[] }>();
  const requests = state.requests ?? [];
  const places = dataset<{ name?: string }>("Sites").map((r) => String(r.name ?? "")).filter(Boolean);
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [hideDone, setHideDone] = useState(false);
  const shown = useMemo(
    () => requests.filter((r) => (!urgentOnly || r.priority === "urgent") && (!hideDone || r.status !== "done")),
    [requests, urgentOnly, hideDone],
  );

  async function add(r: Request) {
    await patch({ requests: [...requests, r] });
    toast.success("Request saved");
  }
  function setStatus(id: string, status: Status) {
    void patch({ requests: requests.map((r) => (r.id === id ? { ...r, status } : r)) });
  }

  return (
    <TooltipProvider>
      <main className="mx-auto max-w-4xl space-y-4 p-4">
        <header className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Repair requests</h1>
          <RequestForm onAdd={add} places={places} />
        </header>
        {error && <p className="text-destructive text-sm">{error}</p>}
        <Tabs defaultValue="list">
          <TabsList>
            <TabsTrigger value="list">Requests</TabsTrigger>
            <TabsTrigger value="summary">Summary</TabsTrigger>
          </TabsList>
          <TabsContent value="list" className="space-y-3">
            <Filters urgentOnly={urgentOnly} setUrgentOnly={setUrgentOnly} hideDone={hideDone} setHideDone={setHideDone} />
            <RequestTable items={shown} onStatus={setStatus} />
          </TabsContent>
          <TabsContent value="summary">
            <Summary items={requests} />
          </TabsContent>
        </Tabs>
      </main>
    </TooltipProvider>
  );
}
