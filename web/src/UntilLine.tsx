import { untilView, type UntilInput } from "./until";
import { cn } from "@/lib/utils";
import "./until.css";

// The Until line. A thin track from created to the end condition, with a
// tick for now. Amber marks the end; red only when it ends today; graphite
// once it has ended. One component for the ledger, the studio header, the
// Access sheet, the end-user footer and the close page.
export function UntilLine({
  size = "row",
  showLabel = true,
  className,
  ...input
}: UntilInput & {
  size?: "row" | "wide" | "inline";
  showLabel?: boolean;
  className?: string;
}) {
  const v = untilView(input);
  const pct = Math.round(v.progress * 1000) / 10;
  return (
    <span
      className={cn("until", `until-${size}`, `is-${v.tone}`, !v.fixedEnd && "is-open-end", className)}
      title={v.sentence}
    >
      <span className="until-track" role="img" aria-label={v.sentence}>
        <span className="until-start" />
        <span className="until-done" style={{ width: pct + "%" }} />
        <span className="until-now" style={{ left: pct + "%" }} />
        <span className="until-end" />
      </span>
      {showLabel && (
        <span className="until-label" aria-hidden="true">
          {v.label}
          {v.relative && v.tone !== "today" && v.fixedEnd && v.tone !== "ended" && (
            <span className="until-rel">{v.relative}</span>
          )}
        </span>
      )}
    </span>
  );
}
