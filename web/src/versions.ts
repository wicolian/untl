import { plural } from "./plural";
import type { Selection, Sketch } from "./v2types";

export type DraftVersion = {
  projectVersion?: number;
  id: string;
  sketch: Sketch;
  label: string;
  at: number;
  // What the person asked for, shown in the editor's conversation.
  request?: string;
};

export const MAX_VERSIONS = 5;
const STORAGE_PREFIX = "untl-draft-versions:";
const claimedOwners = new Set<string>();

export function newVersionId() {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );
}

const decode = (s: string) =>
  s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");

function prettyJson(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

// Expand one-line structured layout or stock JSON so lines and text compare.
function expandJsonScripts(html: string) {
  return html.replace(
    /<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi,
    (_, body: string) => "\n" + prettyJson(body) + "\n",
  );
}

function jsonStrings(raw: string) {
  const out: string[] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === "string") {
      const clean = value.replace(/\s+/g, " ").trim();
      if (clean) {
        out.push(clean);
        if (key) out.push(`${key}: ${clean}`);
      }
    } else if (typeof value === "number" || typeof value === "boolean") {
      if (key) out.push(`${key}: ${String(value)}`);
    } else if (Array.isArray(value)) value.forEach((v) => walk(v, key));
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  try {
    walk(JSON.parse(raw), "");
  } catch {
    // Not JSON; the plain text pass still covers it.
  }
  return out;
}

function lines(html: string) {
  return expandJsonScripts(html)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// Visible text plus common readable attributes, without scripts or styles.
function textBits(html: string) {
  const structured: string[] = [];
  html.replace(
    /<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi,
    (_, body: string) => {
      structured.push(...jsonStrings(body));
      return "";
    },
  );
  const without = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, "\n");
  const bits: string[] = [...structured];
  const attr =
    /\b(?:placeholder|aria-label|title|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match: RegExpExecArray | null;
  while ((match = attr.exec(without))) {
    const value = decode(match[1] ?? match[2] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (value) bits.push(value);
  }
  const stripped = without.replace(/<[^>]+>/g, "\n");
  for (const raw of decode(stripped).split("\n")) {
    const value = raw.replace(/\s+/g, " ").trim();
    if (value) bits.push(value);
  }
  return bits;
}

function diffMultiset(older: string[], newer: string[]) {
  const counts = new Map<string, number>();
  for (const item of older) counts.set(item, (counts.get(item) ?? 0) + 1);
  const added: string[] = [];
  const removed: string[] = [];
  for (const item of newer) {
    const left = counts.get(item) ?? 0;
    if (left > 0) counts.set(item, left - 1);
    else added.push(item);
  }
  for (const [item, left] of counts)
    for (let i = 0; i < left; i++) removed.push(item);
  return { added, removed };
}

const short = (s: string) => (s.length > 72 ? s.slice(0, 69) + "..." : s);

// A short plain list of differences computed only from the code.
export function describeChanges(older: Sketch, newer: Sketch): string[] {
  const changes: string[] = [];
  const titleA = older.title.trim();
  const titleB = newer.title.trim();
  if (titleA !== titleB)
    changes.push(
      `Title changed from "${short(titleA)}" to "${short(titleB)}".`,
    );
  const serverA = (older.server ?? "").trim();
  const serverB = (newer.server ?? "").trim();
  if (serverA !== serverB)
    changes.push(
      !serverA
        ? "Server action added."
        : !serverB
          ? "Server action removed."
          : "Server action changed.",
    );
  const htmlA = older.html ?? "";
  const htmlB = newer.html ?? "";
  if (htmlA !== htmlB) {
    const before = changes.length;
    const code = diffMultiset(lines(htmlA), lines(htmlB));
    if (code.added.length || code.removed.length)
      changes.push(
        `${plural(code.added.length, "line")} added, ${code.removed.length} removed.`,
      );
    const text = diffMultiset(textBits(htmlA), textBits(htmlB));
    for (const item of text.added.slice(0, 3))
      changes.push(`New text: "${short(item)}"`);
    for (const item of text.removed.slice(0, 3))
      changes.push(`Removed text: "${short(item)}"`);
    const extra =
      Math.max(0, text.added.length - 3) +
      Math.max(0, text.removed.length - 3);
    if (extra)
      changes.push(`${extra} more text ${extra === 1 ? "change" : "changes"}.`);
    if (changes.length === before)
      changes.push("Code changed, with no visible text or title change.");
  }
  if (!changes.length) changes.push("No changes in the code.");
  return changes;
}

function validSketch(value: unknown): value is Sketch {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.title === "string" &&
    typeof s.html === "string" &&
    typeof s.model === "string" &&
    typeof s.tokens === "number"
  );
}

function validVersion(value: unknown): value is DraftVersion {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.label === "string" &&
    typeof v.at === "number" &&
    validSketch(v.sketch)
  );
}

function validSelection(value: unknown): value is Selection[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof (item as Selection).id === "string" &&
        Array.isArray((item as Selection).fields) &&
        (item as Selection).fields.every((f) => typeof f === "string"),
    )
  );
}

export type StoredDraft = {
  versions: DraftVersion[];
  draft: Sketch;
  selection: Selection[];
  productVersions: Record<string, number>;
  project: string | null;
};

// Only in memory. Never persist typed requests, pending edits or error text.
export type DraftReturn = {
  components: boolean;
  prompt: string;
  revision: string;
  fault: string;
  appError: string;
  saved: Omit<StoredDraft, "draft"> & { draft: Sketch | null };
};

// Each owner restores at most once per page load.
export function claimStoredDraft(owner: string): StoredDraft | null {
  if (claimedOwners.has(owner)) return null;
  claimedOwners.add(owner);
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + owner);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      versions?: unknown;
      draft?: unknown;
      selection?: unknown;
      productVersions?: unknown;
      project?: unknown;
    };
    if (!parsed || !Array.isArray(parsed.versions)) return null;
    const versions = parsed.versions
      .filter(validVersion)
      .slice(-MAX_VERSIONS);
    if (!versions.length) return null;
    const draft = validSketch(parsed.draft)
      ? parsed.draft
      : versions[versions.length - 1].sketch;
    const selection = validSelection(parsed.selection)
      ? parsed.selection
      : [];
    const productVersions: Record<string, number> = {};
    if (parsed.productVersions && typeof parsed.productVersions === "object")
      for (const [key, value] of Object.entries(
        parsed.productVersions as Record<string, unknown>,
      ))
        if (typeof value === "number") productVersions[key] = value;
    const project =
      typeof parsed.project === "string" && parsed.project
        ? parsed.project
        : null;
    return { versions, draft, selection, productVersions, project };
  } catch {
    return null;
  }
}

export function saveStoredDraft(
  owner: string,
  versions: DraftVersion[],
  draft: Sketch,
  selection: Selection[] = [],
  productVersions: Record<string, number> = {},
  project: string | null = null,
) {
  const key = STORAGE_PREFIX + owner;
  let list = versions.slice(-MAX_VERSIONS);
  while (list.length) {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          versions: list,
          draft,
          selection,
          productVersions,
          project,
        }),
      );
      return;
    } catch {
      list = list.slice(1);
    }
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private windows.
  }
}

export function clearStoredDraft(owner: string) {
  try {
    localStorage.removeItem(STORAGE_PREFIX + owner);
  } catch {
    // Storage can be unavailable in private windows.
  }
}
