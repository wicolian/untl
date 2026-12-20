// Untl kit: one number with what it means. A metric never stands alone: it carries its period
// (hint), a comparison (delta) and, when there is history, a sparkline.
import type * as React from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { NumberRoll } from "@/kit/hairline/number-roll";
import { Sparkline } from "@/kit/charts";
import { cn } from "@/lib/utils";

export type StatCardProps = {
  label: string;
  /** A number rolls to its value; a string is shown as it is. */
  value: number | string;
  /** Intl.NumberFormat options for a number, e.g. { style: "currency", currency: "USD" }. */
  format?: Intl.NumberFormatOptions;
  /** Change against the previous period in percent, e.g. 12.5 or -3. */
  delta?: number;
  /** When a fall is good news (costs, late items), set this so a fall shows green. */
  lowerIsBetter?: boolean;
  /** The period or source, e.g. "Last 30 days". */
  hint?: string;
  trend?: number[];
  icon?: React.ReactNode;
  className?: string;
};

export function StatCard({ label, value, format, delta, lowerIsBetter, hint, trend, icon, className }: StatCardProps) {
  const good = delta === undefined ? null : lowerIsBetter ? delta <= 0 : delta >= 0;
  return (
    <Card className={cn("min-w-0 gap-3 p-5 shadow-none sm:p-6", className)}>
      <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        {icon && <span className="[&_svg]:size-4">{icon}</span>}
        <span className="wrap-anywhere">{label}</span>
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0 overflow-hidden text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
          {typeof value === "number" ? <NumberRoll value={value} format={format} /> : value}
        </div>
        {trend && <Sparkline values={trend} className="mb-1 hidden shrink-0 sm:block" />}
      </div>
      {(delta !== undefined || hint) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {delta !== undefined && (
            <span className={cn("inline-flex items-center gap-0.5 font-medium tabular-nums", good ? "text-[var(--success)]" : "text-destructive")}>
              {delta >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
              {Math.abs(delta).toFixed(Math.abs(delta) < 10 ? 1 : 0)}%
            </span>
          )}
          {hint && <span className="wrap-anywhere">{hint}</span>}
        </div>
      )}
    </Card>
  );
}
