// The Until line: every app on Untl has a start, a now and an end condition.
// This file turns an app's dates and end condition into the words and the
// positions the line draws. No React here, so the ledger, the Access sheet
// and the end-user footer all say the same thing.

export type EndCondition =
  | { kind: "date"; at: number }
  | { kind: "deal"; label?: string; at?: number }
  | { kind: "goal"; label?: string; at?: number }
  | { kind: "manual"; at?: number };

export type UntilInput = {
  createdAt: number;
  // The end date. A deal, goal or manual end may still carry a backstop date.
  deadline?: number | null;
  closedAt?: number | null;
  end?: EndCondition;
  now?: number;
};

export type UntilTone = "open" | "soon" | "today" | "ended";

export type UntilView = {
  tone: UntilTone;
  // 0..1 position of "now" on the track; 1 when ended.
  progress: number;
  // Whether the end has a fixed point in time (a date) or stays open.
  fixedEnd: boolean;
  // Short label for the end marker: "Ends 14 Jan", "Until the deal closes".
  label: string;
  // Relative time: "in 3 days", "today", "2 days ago".
  relative: string;
  // A full sentence for screen readers and tooltips.
  sentence: string;
};

const DAY = 86_400_000;

export function shortDate(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function relativeDays(ms: number, now = Date.now()): string {
  const startOf = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((startOf(ms) - startOf(now)) / DAY);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days > 0) return days < 60 ? `in ${days} days` : `in ${Math.round(days / 30)} months`;
  const ago = -days;
  return ago < 60 ? `${ago} days ago` : `${Math.round(ago / 30)} months ago`;
}

function openLabel(end: EndCondition): string {
  if (end.kind === "deal")
    return end.label ? `Until ${end.label} closes` : "Until the deal closes";
  if (end.kind === "goal") return end.label ? `Until ${end.label}` : "Until the goal is met";
  return "Until you close it";
}

export function untilView(input: UntilInput): UntilView {
  const now = input.now ?? Date.now();
  const start = input.createdAt;
  const end: EndCondition =
    input.end ??
    (input.deadline ? { kind: "date", at: input.deadline } : { kind: "manual" });
  const endAt =
    end.kind === "date" ? end.at : (end.at ?? input.deadline ?? null) || null;
  if (input.closedAt) {
    const when = shortDate(input.closedAt, now);
    return {
      tone: "ended",
      progress: 1,
      fixedEnd: true,
      label: `Ended ${when}`,
      relative: relativeDays(input.closedAt, now),
      sentence: `Started ${shortDate(start, now)}. Ended ${when}.`,
    };
  }
  if (end.kind === "date" || (endAt && end.kind === "manual")) {
    const at = endAt!;
    const span = Math.max(1, at - start);
    const progress = Math.min(1, Math.max(0, (now - start) / span));
    const rel = relativeDays(at, now);
    const left = at - now;
    const tone: UntilTone =
      left <= 0 ? "today" : rel === "today" ? "today" : left < 3 * DAY ? "soon" : "open";
    const when = shortDate(at, now);
    const label = left <= 0 ? `Ends now` : rel === "today" ? "Ends today" : `Ends ${when}`;
    return {
      tone,
      progress,
      fixedEnd: true,
      label,
      relative: rel,
      sentence: `Started ${shortDate(start, now)}. ${label}${rel === "today" || left <= 0 ? "" : `, ${rel}`}.`,
    };
  }
  // Deal, goal or manual end with no date: the line stays open past now.
  const label = openLabel(end);
  const backstop = endAt ? ` At the latest ${shortDate(endAt, now)}.` : "";
  return {
    tone: "open",
    progress: 0.7,
    fixedEnd: false,
    label,
    relative: endAt ? relativeDays(endAt, now) : "",
    sentence: `Started ${shortDate(start, now)}. ${label}.${backstop}`,
  };
}
