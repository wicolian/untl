import type { Manifest, Source } from "./types";
import { parseManifest } from "./manifest";
import { clipUnits } from "./text";

const MINUTE = 60_000;
const MAX_DURATION_MINUTES = 365 * 24 * 60;
const MAX_PEOPLE = 50;
const MAX_CRITERIA = 8;
const MAX_TITLE = 80;

const PORTABLE_KEYS = [
  "format",
  "kind",
  "people",
  "reviewsPerItem",
  "rubric",
  "durationMinutes",
  "topN",
] as const;

const FORMAT = "untl/v1";

type Kind = Manifest["kind"];

const fail = (message: string): never => {
  throw new Error(message);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isKind = (value: unknown): value is Kind =>
  value === "review" || value === "checkin" || value === "awards";

const wholeNumber = (
  value: unknown,
  label: string,
  min: number,
  max: number,
): number => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value)
  ) {
    fail(`${label} must be a whole number.`);
  }
  const n = value as number;
  if (n < min || n > max) fail(`${label} must be between ${min} and ${max}.`);
  return n;
};

const cleanLabel = (value: string): string =>
  value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const titleFor = (kind: Kind, source: Source): string => {
  const subject = cleanLabel(source.name) || "Untitled source";
  const suffix =
    kind === "review"
      ? " review"
      : kind === "checkin"
        ? " check-in"
        : " awards";
  const full = `${subject}${suffix}`;
  if (full.length <= MAX_TITLE) return full;
  const room = MAX_TITLE - suffix.length;
  return `${clipUnits(subject, Math.max(1, room)).trimEnd()}${suffix}`;
};

const placeholders = (kind: Kind, people: number): string[] => {
  if (kind === "awards") return [];
  const base = kind === "checkin" ? "Staff" : "Reviewer";
  return Array.from({ length: people }, (_, index) => `${base} ${index + 1}`);
};

export function exportTemplate(m: Manifest, now = Date.now()): string {
  const remaining = m.deadline - now;
  const minutes =
    remaining > 0 ? Math.max(1, Math.ceil(remaining / MINUTE)) : 24 * 60;
  const payload = {
    format: FORMAT,
    kind: m.kind,
    people: m.kind === "awards" ? 0 : m.reviewers.length,
    reviewsPerItem: m.kind === "review" ? m.reviewsPerItem : 1,
    rubric: m.kind === "review" ? [...m.rubric] : [],
    durationMinutes: Math.min(minutes, MAX_DURATION_MINUTES),
    topN: m.kind === "awards" ? m.topN : 1,
  };
  return JSON.stringify(payload, null, 2);
}

export function importTemplate(
  text: string,
  source: Source,
  now = Date.now(),
): Manifest {
  if (typeof text !== "string" || text.trim() === "")
    fail("Paste a template to import.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail("Template is not valid JSON.");
  }
  if (!isRecord(raw)) fail("Template must be a JSON object.");

  const record = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter(
    (key) => !(PORTABLE_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length > 0) {
    fail(
      `Template has unsupported field${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}.`,
    );
  }
  const missingKeys = PORTABLE_KEYS.filter((key) => !(key in record));
  if (missingKeys.length > 0) {
    fail(
      `Template is missing field${missingKeys.length === 1 ? "" : "s"}: ${missingKeys.join(", ")}.`,
    );
  }

  if (record.format !== FORMAT) fail(`Template format must be "${FORMAT}".`);
  if (!isKind(record.kind))
    fail("Template kind must be review, checkin or awards.");
  const kind = record.kind as Kind;

  const people = wholeNumber(record.people, "People", 0, MAX_PEOPLE);
  if (kind === "awards") {
    if (people !== 0) fail("Awards templates cannot include people.");
  } else if (people < 1) {
    fail(
      `${kind === "checkin" ? "Check-in" : "Review"} templates need at least 1 person.`,
    );
  }

  const reviewsPerItem = wholeNumber(
    record.reviewsPerItem,
    "Reviews per item",
    1,
    MAX_PEOPLE,
  );
  if (kind !== "review" && reviewsPerItem !== 1) {
    fail("Only review templates can assign multiple reviews per item.");
  }
  if (kind === "review" && reviewsPerItem > people) {
    fail("Reviews per item cannot exceed the number of people.");
  }

  if (!Array.isArray(record.rubric)) fail("Rubric must be a list.");
  const rubricEntries = record.rubric as unknown[];
  if (kind === "review") {
    if (rubricEntries.length < 1 || rubricEntries.length > MAX_CRITERIA) {
      fail(
        `Review templates need between 1 and ${MAX_CRITERIA} rubric criteria.`,
      );
    }
  } else if (rubricEntries.length !== 0) {
    fail(
      `${kind === "checkin" ? "Check-in" : "Awards"} templates cannot include a rubric.`,
    );
  }
  const rubric = rubricEntries.map((entry, index) => {
    if (typeof entry !== "string")
      fail(`Rubric criterion ${index + 1} must be text.`);
    const label = (entry as string).trim();
    if (!label) fail(`Rubric criterion ${index + 1} cannot be empty.`);
    if (label.length > 60)
      fail(`Rubric criterion ${index + 1} must be 60 characters or fewer.`);
    return label;
  });

  const durationMinutes = wholeNumber(
    record.durationMinutes,
    "Duration in minutes",
    1,
    MAX_DURATION_MINUTES,
  );

  const topN = wholeNumber(record.topN, "Top N", 1, 5000);
  if (kind !== "awards" && topN !== 1)
    fail("Only awards templates can select a top N.");
  if (kind === "awards" && topN > source.items.length) {
    fail(`Top N cannot exceed the source item count (${source.items.length}).`);
  }

  const deadline = now + durationMinutes * MINUTE;
  const draft: Manifest = {
    version: 1,
    kind,
    title: titleFor(kind, source),
    sourceId: source.id,
    reviewers: placeholders(kind, people),
    reviewsPerItem,
    rubric,
    deadline,
    topN,
  };

  return parseManifest(draft, [source], now);
}
