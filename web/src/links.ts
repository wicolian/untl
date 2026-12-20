// Links between two connected datasets. Connections and the business map both
// make and remove links through these helpers, so there is one link API and
// one set of rules on the client. The server checks the same rules again.
import { api } from "./api";
import type { DataRow, Dataset, Edge } from "./v2types";

export type NewLink = Omit<Edge, "id">;
type Cell = DataRow[string];

const text = (v: Cell | undefined) =>
  v === null || v === undefined ? "" : String(v);
const blank = (v: Cell | undefined) =>
  v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** The fields another dataset can point to: only its saved unique key. */
export function linkTargets(to: Dataset | undefined): string[] {
  return to?.key ? [to.key] : [];
}

/** True when this exact link (same fields, same direction) already exists. */
export function isLinked(edges: Edge[], l: Omit<NewLink, "label">): boolean {
  return edges.some(
    (e) =>
      e.fromId === l.fromId &&
      e.fromField === l.fromField &&
      e.toId === l.toId &&
      e.toField === l.toField,
  );
}

/** Lowercase, trim and collapse spaces, so names match across sources. */
export const loose = (v: Cell | undefined) =>
  text(v).trim().toLowerCase().replace(/\s+/g, " ");

/** How many records in `from` find a record in `to` through these fields.
 *  Exact values match first; names also match ignoring case and spacing. */
export function matchLine(from: Dataset, ff: string, to: Dataset, tf: string) {
  const exact = new Set(to.rows.map((r) => text(r[tf])));
  const byName = new Set(to.rows.map((r) => loose(r[tf])).filter(Boolean));
  const filled = from.rows.filter((r) => !blank(r[ff]));
  const hit = filled.filter(
    (r) => exact.has(text(r[ff])) || byName.has(loose(r[ff])),
  ).length;
  return `${hit} of ${from.rows.length} match`;
}

export const addLink = (l: NewLink) => api<Edge>("/api/edges", l);

export const removeLink = (id: string) =>
  api(`/api/edges/${encodeURIComponent(id)}/remove`, {});

/**
 * The most likely link from one list: the field whose values are found as the
 * key of another list most often. Needs most filled values to match, so a
 * weak guess is never offered. Returns null when nothing clears that bar.
 */
export function bestLink(
  from: Dataset | undefined,
  datasets: Dataset[],
  edges: Edge[],
): { fromField: string; toId: string; toField: string } | null {
  if (!from) return null;
  let best: { fromField: string; toId: string; toField: string; hit: number } | null = null;
  for (const to of datasets) {
    if (to.id === from.id) continue;
    const toField = linkTargets(to)[0];
    if (!toField) continue;
    const keys = new Set(to.rows.map((r) => text(r[toField])));
    const looseKeys = new Set(to.rows.map((r) => loose(r[toField])).filter(Boolean));
    for (const field of from.fields) {
      if (field === from.key) continue;
      if (isLinked(edges, { fromId: from.id, fromField: field, toId: to.id, toField })) continue;
      const filled = from.rows.filter((r) => !blank(r[field]));
      if (filled.length === 0) continue;
      // Exact key matches win; name-like fields can also match ignoring case and spacing.
      const exactHit = filled.filter((r) => keys.has(text(r[field]))).length;
      const looseHit = filled.filter((r) => looseKeys.has(loose(r[field]))).length;
      const hit = Math.max(exactHit, looseHit);
      if (hit / filled.length < 0.8) continue;
      if (!best || hit > best.hit) best = { fromField: field, toId: to.id, toField, hit };
    }
  }
  return best && { fromField: best.fromField, toId: best.toId, toField: best.toField };
}
