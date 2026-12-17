import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { type Request, countBy } from "@/lib/requests";

export function Summary({ items }: { items: Request[] }) {
  const byStatus = countBy(items, (r) => r.status);
  const done = byStatus.done ?? 0;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Card>
        <CardHeader><CardTitle className="text-sm">Open</CardTitle></CardHeader>
        <CardContent className="text-2xl font-semibold">{byStatus.open ?? 0}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-sm">In progress</CardTitle></CardHeader>
        <CardContent className="text-2xl font-semibold">{byStatus["in progress"] ?? 0}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-sm">Done</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <div className="text-2xl font-semibold">{pct}%</div>
          <Progress value={pct} />
        </CardContent>
      </Card>
    </div>
  );
}
