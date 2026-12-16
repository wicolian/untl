import type { Dataset, Edge } from "./v2types";

export type Suggestion = {
  fromId: string;
  fromField: string;
  toId: string;
  toField: string;
  matched: number;
  total: number;
  missing: number;
  unmatched: number;
  distinct: number;
  maxFanIn: number;
  ambiguous: boolean;
};

const norm = (f: string): string => f.toLowerCase().replace(/[_\s-]+/g, "");
const blank = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === "string" && v.trim() === "");

function stable(v: unknown): v is string | number {
  return (
    (typeof v === "string" && !!v.trim()) ||
    (typeof v === "number" && Number.isSafeInteger(v))
  );
}
type Candidate = { dataset: Dataset; keys: Set<string> };
function aliases(d: Dataset) {
  const key = norm(d.key),
    name = norm(d.name);
  if (!key || !name || !/(?:id|code|key|ref|number|uuid)$/.test(key)) return [];
  const stem = name.endsWith("ies")
    ? name.slice(0, -3) + "y"
    : name.replace(/s$/, "");
  const generic = ["id", "key", "code", "ref", "number", "uuid"].includes(key);
  return generic ? [...new Set([stem + key, name + key])] : [key];
}
// Compare each declared key independently. Two matching targets must not share
// evidence or silently win based on import order.
export function suggestLinks(datasets: Dataset[], edges: Edge[]): Suggestion[] {
  const index = new Map<string, Candidate[]>();
  for (const dataset of datasets) {
    if (
      !dataset.key ||
      !dataset.fields.includes(dataset.key) ||
      dataset.rows.length < 2
    )
      continue;
    const names = aliases(dataset);
    if (!names.length) continue;
    const keys = new Set<string>();
    for (const row of dataset.rows) {
      const value = row[dataset.key];
      if (!stable(value) || keys.has(String(value))) break;
      keys.add(String(value));
    }
    if (keys.size !== dataset.rows.length) continue;
    for (const alias of names) {
      const group = index.get(alias) ?? [];
      group.push({ dataset, keys });
      index.set(alias, group);
    }
  }
  const linked = new Set(
    edges.map((e) => JSON.stringify([e.fromId, e.fromField])),
  );
  const results: Suggestion[] = [];
  for (const from of datasets) {
    for (const field of from.fields) {
      if (field === from.key || linked.has(JSON.stringify([from.id, field])))
        continue;
      const targets = index.get(norm(field));
      if (!targets) continue;
      const values = new Map<string, number>();
      let missing = 0;
      for (const row of from.rows) {
        const v = row[field];
        if (blank(v)) missing++;
        if (stable(v)) values.set(String(v), (values.get(String(v)) ?? 0) + 1);
      }
      const total = from.rows.length;
      const choices: Suggestion[] = [];
      for (const { dataset: to, keys } of targets) {
        if (from.id === to.id) continue;
        let matched = 0,
          distinct = 0,
          maxFanIn = 0;
        for (const [value, n] of values)
          if (keys.has(value)) {
            matched += n;
            distinct++;
            maxFanIn = Math.max(maxFanIn, n);
          }
        if (distinct < 2 || matched < (total - missing) * 0.6) continue;
        choices.push({
          fromId: from.id,
          fromField: field,
          toId: to.id,
          toField: to.key,
          total,
          matched,
          missing,
          unmatched: total - missing - matched,
          distinct,
          maxFanIn,
          ambiguous: false,
        });
      }
      for (const suggestion of choices)
        results.push({ ...suggestion, ambiguous: choices.length > 1 });
    }
  }
  return results
    .sort(
      (a, b) =>
        Number(a.ambiguous) - Number(b.ambiguous) ||
        b.matched / b.total - a.matched / a.total ||
        b.matched - a.matched ||
        a.toId.localeCompare(b.toId),
    )
    .slice(0, 6);
}
