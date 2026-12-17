import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useSharedState } from "@/lib/untl";

// The agent replaces this file. It is a working example: a counter saved in shared state.
export default function App() {
  const { state, patch, saving, error } = useSharedState<{ count?: number }>();
  const count = state.count ?? 0;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center p-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>Untl app</CardTitle>
          <CardDescription>Everyone with the link sees the same count.</CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <span className="text-3xl font-semibold tabular-nums">{count}</span>
          <Button onClick={() => patch({ count: count + 1 })} disabled={saving}>
            Add one
          </Button>
          {error && <span className="text-destructive text-sm">{error}</span>}
        </CardContent>
      </Card>
    </main>
  );
}
