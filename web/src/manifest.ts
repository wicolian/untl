import type { Manifest, Source } from "./types";
import { clipUnits } from "./text";

const DAY = 86_400_000;
const MAX_TITLE = 80;
const MAX_NAME = 60;
const MAX_CRITERIA = 8;
const MAX_REVIEWERS = 50;

type Kind = Manifest["kind"];

const clean = (value: string): string =>
  value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (message: string): never => {
  throw new Error(message);
};

const text = (value: unknown, label: string, max: number): string => {
  if (typeof value !== "string") fail(`${label} must be text.`);
  const trimmed = (value as string).trim();
  if (!trimmed) fail(`${label} cannot be empty.`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed))
    fail(`${label} cannot contain control characters.`);
  if (trimmed.length > max)
    fail(`${label} must be ${max} characters or fewer.`);
  return trimmed;
};

const integer = (
  value: unknown,
  label: string,
  min: number,
  max: number,
): number => {
  if (typeof value !== "number" || !Number.isInteger(value))
    fail(`${label} must be a whole number.`);
  const n = value as number;
  if (n < min || n > max) fail(`${label} must be between ${min} and ${max}.`);
  return n;
};

const labelList = (
  value: unknown,
  label: string,
  maxLength: number,
): string[] => {
  if (!Array.isArray(value)) fail(`${label} must be a list.`);
  const seen = new Set<string>();
  const list = (value as unknown[]).map((entry, index) => {
    const item = text(entry, `${label} ${index + 1}`, maxLength);
    const key = item.toLowerCase();
    if (seen.has(key)) fail(`${label} "${item}" is listed more than once.`);
    seen.add(key);
    return item;
  });
  return list;
};

const sourceFor = (sourceId: string, sources: Source[]): Source => {
  const source = sources.find((entry) => entry.id === sourceId);
  if (!source) return fail("Choose an existing source for this run.");
  if (!Array.isArray(source.items) || source.items.length === 0)
    fail("The selected source has no items to work with.");
  return source as Source;
};

const validateDeadline = (value: unknown, now: number): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    fail("Set a deadline as a valid future time.");
  const deadline = value as number;
  if (deadline <= now) fail("The deadline must be in the future.");
  if (deadline > now + 365 * DAY)
    fail("The deadline must be within the next 365 days.");
  return deadline;
};

const keysAllowed = (
  input: Record<string, unknown>,
  allowed: string[],
  label: string,
): void => {
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length > 0)
    fail(
      `${label} has unknown field${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}.`,
    );
};

export function parseManifest(
  input: unknown,
  sources: Source[],
  now = Date.now(),
): Manifest {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      fail("Manifest is not valid JSON.");
    }
  }
  if (!isRecord(raw)) fail("Manifest must be a JSON object.");
  const record = raw as Record<string, unknown>;
  keysAllowed(
    record,
    [
      "version",
      "kind",
      "title",
      "sourceId",
      "reviewers",
      "reviewsPerItem",
      "rubric",
      "deadline",
      "topN",
    ],
    "Manifest",
  );

  if (record.version !== 1) fail("Manifest version must be 1.");
  const kind = record.kind;
  if (kind !== "review" && kind !== "checkin" && kind !== "awards") {
    fail("Manifest kind must be review, checkin or awards.");
  }
  const manifestKind = kind as Kind;

  const title = text(record.title, "Title", MAX_TITLE);
  if (typeof record.sourceId !== "string")
    fail("Choose an existing source for this run.");
  const source = sourceFor(record.sourceId as string, sources);
  const deadline = validateDeadline(record.deadline, now);

  const reviewers = labelList(record.reviewers, "Reviewer", MAX_NAME);
  if (manifestKind === "awards") {
    if (reviewers.length !== 0) fail("Awards runs do not take reviewers.");
  } else if (reviewers.length < 1 || reviewers.length > MAX_REVIEWERS) {
    fail(`Add between 1 and ${MAX_REVIEWERS} reviewers.`);
  }

  const rubric = labelList(record.rubric, "Rubric criterion", MAX_NAME);
  if (manifestKind === "review") {
    if (rubric.length < 1 || rubric.length > MAX_CRITERIA) {
      fail(`Add between 1 and ${MAX_CRITERIA} rubric criteria.`);
    }
  } else if (rubric.length !== 0) {
    fail(
      `${manifestKind === "awards" ? "Awards" : "Check-in"} runs do not take a rubric.`,
    );
  }

  let reviewsPerItem = 1;
  if (manifestKind === "review") {
    reviewsPerItem = integer(
      record.reviewsPerItem,
      "Reviews per item",
      1,
      reviewers.length,
    );
  } else if (
    record.reviewsPerItem !== undefined &&
    record.reviewsPerItem !== 1
  ) {
    fail("Only review runs can assign multiple reviews per item.");
  }

  let topN = 1;
  if (manifestKind === "awards") {
    topN = integer(record.topN, "Top N", 1, source.items.length);
  } else if (record.topN !== undefined && record.topN !== 1) {
    fail("Only awards runs select a top N.");
  }

  return {
    version: 1,
    kind: manifestKind,
    title,
    sourceId: source.id,
    reviewers,
    reviewsPerItem,
    rubric,
    deadline,
    topN,
  };
}

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const SMALL_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
};

const toNumber = (token: string | undefined): number | null => {
  if (!token) return null;
  if (/^\d+$/.test(token)) return Number(token);
  const lower = token.toLowerCase();
  return lower in SMALL_WORDS ? SMALL_WORDS[lower] : null;
};

const atClock = (base: number, hour: number, minute: number): number => {
  const date = new Date(base);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
};

export const intervalDeadline = (
  prompt: string,
  now: number,
): number | undefined => {
  const lower = prompt.toLowerCase();

  const relative = lower.match(
    /\bin\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty)\s+(minutes?|mins?|hours?|hrs?|days?)\b/,
  );
  if (relative) {
    const amount = toNumber(relative[1]) ?? 1;
    const unit = relative[2];
    const span = unit.startsWith("min")
      ? 60_000
      : unit.startsWith("hour") || unit.startsWith("hr")
        ? 3_600_000
        : DAY;
    return now + amount * span;
  }
};
const parseDeadline = (prompt: string, now: number): number => {
  const lower = prompt.toLowerCase();
  const relative = intervalDeadline(prompt, now);
  if (relative !== undefined) return relative;
  const clock = lower.match(/(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  const parseClock = (): { hour: number; minute: number } | null => {
    if (!clock) return null;
    let hour = Number(clock[1]);
    const minute = clock[2] ? Number(clock[2]) : 0;
    const suffix = clock[3];
    if (hour < 1 || hour > 12 || minute > 59) return null;
    if (suffix === "pm" && hour !== 12) hour += 12;
    if (suffix === "am" && hour === 12) hour = 0;
    return { hour, minute };
  };
  const time = parseClock();

  if (/\btonight\b/.test(lower) || /\btoday\b/.test(lower)) {
    const target = time
      ? atClock(now, time.hour, time.minute)
      : atClock(now, 18, 0);
    return target > now ? target : now + 3_600_000;
  }

  const weekdayMatch = lower.match(
    /\b(?:on|by|until|till|before)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/,
  );
  if (weekdayMatch) {
    const targetDay = WEEKDAYS.indexOf(weekdayMatch[1]);
    const current = new Date(now);
    let delta = (targetDay - current.getDay() + 7) % 7;
    if (delta === 0 && atClock(now, time?.hour ?? 18, time?.minute ?? 0) <= now)
      delta = 7;
    const base = now + delta * DAY;
    const target = time
      ? atClock(base, time.hour, time.minute)
      : atClock(base, 18, 0);
    return target;
  }

  const tomorrow = atClock(
    now + DAY,
    time ? time.hour : 18,
    time ? time.minute : 0,
  );
  if (tomorrow > now) return tomorrow;
  return atClock(now + 2 * DAY, time ? time.hour : 18, time ? time.minute : 0);
};

const STOP_LABELS = new Set([
  "create",
  "make",
  "start",
  "open",
  "set",
  "up",
  "run",
  "a",
  "an",
  "the",
  "new",
  "room",
  "session",
  "judging",
  "judge",
  "review",
  "reviews",
  "checkin",
  "check-in",
  "check",
  "in",
  "awards",
  "award",
  "printable",
  "for",
  "with",
  "until",
  "till",
  "by",
  "on",
  "at",
  "in",
  "top",
  "reviews",
  "per",
  "project",
  "item",
  "each",
  "close",
  "closes",
  "closing",
  "deadline",
  "guests",
  "guest",
  "people",
  "team",
  "teams",
  "applications",
  "submissions",
  "entries",
  "and",
  "to",
  "of",
]);

const pickReviewers = (prompt: string): string[] => {
  const found: string[] = [];
  const push = (name: string): void => {
    const cleaned = clean(name)
      .replace(/^(?:with|and|by)\s+/i, "")
      .trim();
    if (!cleaned || cleaned.length > MAX_NAME) return;
    if (STOP_LABELS.has(cleaned.toLowerCase())) return;
    if (!/^[A-Za-z][A-Za-z' .-]*$/.test(cleaned)) return;
    if (
      found.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())
    )
      return;
    found.push(cleaned);
  };

  const listMatch = prompt.match(
    /\b(?:with|reviewers?|judges?|staff|by|and)\s*:?\s*([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?(?:\s*(?:,|\band\b|&)\s*[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)*)/,
  );
  if (listMatch) {
    for (const part of listMatch[1].split(/\s*(?:,|\band\b|&)\s*/)) push(part);
  }
  return found.slice(0, MAX_REVIEWERS);
};

const pickKind = (prompt: string): Kind => {
  const lower = prompt.toLowerCase();
  if (
    /\b(award|awards|certificates?|winners?|prizes?|top\s+\d+|top\s+(?:one|two|three|four|five|ten))\b/.test(
      lower,
    )
  )
    return "awards";
  if (
    /\b(check[\s-]?in|attendance|guests?|tickets?|admission|sign\s+in)\b/.test(
      lower,
    ) &&
    !/\b(review|reviews|judg|scor)/.test(lower)
  )
    return "checkin";
  if (/\b(review|judg|scor|rubric|evaluat)/.test(lower)) return "review";
  throw new Error(
    "Choose a review, check-in or award template to get started.",
  );
};

const pickCount = (prompt: string, patterns: RegExp[]): number | null => {
  for (const pattern of patterns) {
    const match = prompt.toLowerCase().match(pattern);
    if (match) {
      const value = toNumber(match[1]);
      if (value !== null) return value;
    }
  }
  return null;
};

const pickRubric = (prompt: string, kind: Kind): string[] => {
  if (kind !== "review") return [];
  const lower = prompt.toLowerCase();
  const criteria: string[] = [];
  const add = (entry: string): void => {
    const cleaned = clean(entry)
      .replace(/^and\s+/i, "")
      .replace(/[.]$/, "");
    if (!cleaned || cleaned.length > MAX_NAME) return;
    if (
      criteria.some(
        (existing) => existing.toLowerCase() === cleaned.toLowerCase(),
      )
    )
      return;
    criteria.push(cleaned);
  };
  const match = prompt.match(
    /\b(?:rubric|criteria|score on|scored on|rate on|graded on)\s*(?:is|are|:)?\s*([^.;]+)/i,
  );
  if (match) {
    for (const part of match[1].split(/\s*(?:,|and|&|\/)\s*/)) add(part);
  } else if (/\brubric|criteria\b/.test(lower)) {
    add("Overall quality");
  }
  if (criteria.length === 0) add("Overall quality");
  return criteria.slice(0, MAX_CRITERIA);
};

const titleFor = (kind: Kind, source: Source): string => {
  const subject = clean(source.name) || "Applications";
  const title =
    kind === "review"
      ? `${subject} review`
      : kind === "checkin"
        ? `${subject} check-in`
        : `${subject} awards`;
  return title.length > MAX_TITLE
    ? `${clipUnits(title, MAX_TITLE - 1).trimEnd()}…`
    : title;
};

export function draftManifest(
  prompt: string,
  source: Source,
  now = Date.now(),
): Manifest {
  const kind = pickKind(prompt);
  const deadline = parseDeadline(prompt, now);
  const reviewers = kind === "awards" ? [] : pickReviewers(prompt);
  if (kind !== "awards" && reviewers.length === 0) {
    const requested = prompt.match(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(judges|reviewers|staff)\b/i,
    );
    const count = requested ? (toNumber(requested[1]) ?? 1) : 1;
    if (count < 1 || count > MAX_REVIEWERS)
      throw new Error("Choose between 1 and 50 people.");
    for (let i = 1; i <= count; i++)
      reviewers.push((kind === "review" ? "Reviewer " : "Staff ") + i);
  }

  const rubric = pickRubric(prompt, kind);

  let reviewsPerItem = 1;
  if (kind === "review") {
    const wanted = pickCount(prompt, [
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:reviews?|judg(?:es?|ings?)|reviewers?|ratings?)\s+(?:per|for each|each|per item|per project)\b/,
      /\bper\s+(?:item|project|entry)[,\s]+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:reviews?|judg(?:es?|ings?))\b/,
    ]);
    const fallback = reviewers.length;
    reviewsPerItem = wanted ?? fallback;
    reviewsPerItem = Math.min(
      Math.max(1, reviewsPerItem),
      Math.max(1, reviewers.length),
    );
  }

  let topN = 1;
  if (kind === "awards") {
    const wanted = pickCount(prompt, [
      /\btop\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/,
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:winners?|recipients?|awards?)\b/,
    ]);
    const limit = Math.max(1, source.items.length);
    topN = Math.min(Math.max(1, wanted ?? 3), limit);
  }

  return {
    version: 1,
    kind,
    title: titleFor(kind, source),
    sourceId: source.id,
    reviewers,
    reviewsPerItem,
    rubric,
    deadline,
    topN,
  };
}
