import { shortDate, untilView, type UntilInput } from "./until";
import { cn } from "@/lib/utils";
import "./until.css";

// Cards, ledger rows and the guest footer share the compact deadline.
// Only the expanded view needs an elapsed-time track.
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
  const at = input.end?.at ?? input.deadline;
  const tomorrow = v.tone === "soon" && v.relative === "tomorrow";
  const dateFirst = v.fixedEnd && (v.tone === "open" || v.tone === "soon");
  const detail =
    at && (tomorrow || (v.tone === "today" && v.progress < 1))
      ? shortDate(at, input.now)
      : dateFirst && size !== "row"
        ? v.relative
        : "";

  return (
    <span
      className={cn("until", `until-${size}`, `is-${v.tone}`, className)}
      role="img"
      aria-label={v.sentence}
      title={v.sentence}
    >
      {showLabel && (
        <span className="until-caption" aria-hidden="true">
          <span className="until-label">{tomorrow ? "Ends tomorrow" : v.label}</span>
          {detail && <span className="until-meta">{detail}</span>}
        </span>
      )}
      {v.fixedEnd && (size === "wide" || !showLabel) && (
        <span className="until-track" aria-hidden="true">
          <span className="until-done" style={{ width: v.progress * 100 + "%" }} />
        </span>
      )}
    </span>
  );
}
