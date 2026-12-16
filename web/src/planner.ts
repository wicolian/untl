import type { Manifest, Source } from "./types";
import { intervalDeadline, parseManifest } from "./manifest";

const PLACEHOLDER_SOURCE_ID = "active";

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const toEpoch = (value: unknown, now: number): number => {
  if (typeof value !== "string")
    throw new Error("deadline must be a YYYY-MM-DDTHH:mm string.");
  const match = LOCAL_DATE.exec(value);
  if (!match) throw new Error("deadline must use YYYY-MM-DDTHH:mm.");
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (
    year < 1970 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59
  ) {
    throw new Error("deadline is not a valid date and time.");
  }
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    throw new Error("deadline is not a valid date and time.");
  }
  const epoch = date.getTime();
  if (!Number.isFinite(epoch))
    throw new Error("deadline is not a valid date and time.");
  if (epoch <= now) throw new Error("The deadline must be in the future.");
  if (epoch > now + 365 * 86_400_000)
    throw new Error("The deadline must be within the next 365 days.");
  return epoch;
};

const stripFences = (text: string): string => {
  const trimmed = text.trim();
  const fenced = /^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
};

export function readProposal(
  text: string,
  source: Source,
  now = Date.now(),
  prompt = "",
): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(stripFences(text));
  } catch {
    throw new Error("The proposal is not valid JSON.");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("The proposal must be a JSON object.");
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.error === "string")
    throw new Error(
      record.error.trim() || "The request could not be turned into a run.",
    );
  if (record.sourceId !== PLACEHOLDER_SOURCE_ID) {
    throw new Error(
      `The proposal must reference source "${PLACEHOLDER_SOURCE_ID}".`,
    );
  }
  const bound = {
    ...record,
    sourceId: source.id,
    deadline: intervalDeadline(prompt, now) ?? toEpoch(record.deadline, now),
  };
  return parseManifest(bound, [source], now);
}
