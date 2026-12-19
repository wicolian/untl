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

/** How many records in `from` find a record in `to` through these fields. */
export function matchLine(from: Dataset, ff: string, to: Dataset, tf: string) {
  const targets = new Set(to.rows.map((r) => text(r[tf])));
  const filled = from.rows.filter((r) => !blank(r[ff]));
  const hit = filled.filter((r) => targets.has(text(r[ff]))).length;
  return `${hit} of ${from.rows.length} match`;
}

export const addLink = (l: NewLink) => api<Edge>("/api/edges", l);

export const removeLink = (id: string) =>
  api(`/api/edges/${encodeURIComponent(id)}/remove`, {});
