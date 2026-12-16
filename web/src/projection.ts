import type {
  ContextData,
  DataRow,
  Selection,
  SharedState,
  Snapshot,
} from "./v2types";

const MAX_RESULT_ROWS = 500;
const DANGEROUS_KEYS = new Set(["constructor", "prototype", "__proto__"]);

function isSafeKey(key: string): boolean {
  return !DANGEROUS_KEYS.has(key);
}

function isFlatRecord(value: unknown): value is DataRow {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  return Object.entries(value).every(
    ([k, v]) =>
      isSafeKey(k) &&
      (typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean" ||
        v === null),
  );
}

export function preview(
  context: ContextData,
  selection: Selection[],
): Snapshot {
  const byId = new Map(context.datasets.map((d) => [d.id, d]));
  const names = new Set<string>();
  const picked = new Map<
    string,
    { dataset: ContextData["datasets"][number]; fields: string[] }
  >();

  for (const sel of selection) {
    const dataset = byId.get(sel.id);
    if (!dataset) throw new Error(`Unknown dataset: ${sel.id}`);
    if (!isSafeKey(dataset.name))
      throw new Error(`Invalid dataset name: ${dataset.name}`);
    if (names.has(dataset.name))
      throw new Error(`Duplicate dataset name: ${dataset.name}`);
    names.add(dataset.name);
    if (sel.fields.length === 0)
      throw new Error(`No fields selected for ${dataset.name}`);
    const seen = new Set<string>();
    const fields: string[] = [];
    for (const field of sel.fields) {
      if (!isSafeKey(field)) throw new Error(`Invalid field name: ${field}`);
      if (!dataset.fields.includes(field))
        throw new Error(`Unknown field ${field} in ${dataset.name}`);
      if (seen.has(field))
        throw new Error(`Duplicate field ${field} in ${dataset.name}`);
      seen.add(field);
      fields.push(field);
    }
    picked.set(dataset.name, { dataset, fields });
  }

  const data = Object.fromEntries(
    [...picked.entries()].map(([name, { dataset, fields }]) => [
      name,
      dataset.rows.map((row) =>
        Object.fromEntries(fields.map((field) => [field, row[field] ?? null])),
      ),
    ]),
  );

  const links = context.edges.flatMap((edge) => {
    const from = byId.get(edge.fromId);
    const to = byId.get(edge.toId);
    if (!from || !to) return [];
    const fromPick = picked.get(from.name);
    const toPick = picked.get(to.name);
    if (!fromPick || !toPick) return [];
    if (
      !fromPick.fields.includes(edge.fromField) ||
      !toPick.fields.includes(edge.toField)
    )
      return [];
    return [
      {
        from: from.name,
        fromField: edge.fromField,
        to: to.name,
        toField: edge.toField,
        label: edge.label,
      },
    ];
  });

  return { data, links };
}

export function resultTables(
  state: SharedState,
): { name: string; rows: DataRow[] }[] {
  if (isFlatRecord(state) && Object.keys(state).length)
    return [{ name: "Results", rows: [state] }];
  const tables: { name: string; rows: DataRow[] }[] = [];
  // A literal top-level key can also be a nested table's display path.
  const usedNames = new Set(Object.keys(state));
  const nextSuffix = new Map<string, number>();

  function nestedName(path: string[]): string {
    const label = path.join(".");
    let name = label;
    let suffix = nextSuffix.get(label) ?? 2;
    while (usedNames.has(name)) name = `${label} (${suffix++})`;
    nextSuffix.set(label, suffix);
    usedNames.add(name);
    return name;
  }

  const rowsFor = (value: unknown): DataRow[] | null => {
    if (!Array.isArray(value)) return null;
    if (value.length === 0 || value.length > MAX_RESULT_ROWS) return null;
    if (!value.every(isFlatRecord)) return null;
    const firstFields = Object.keys(value[0]);
    if (firstFields.length === 0) return null;
    const sameFields = value.every((row) => {
      const keys = Object.keys(row);
      return (
        keys.length === firstFields.length &&
        firstFields.every((f) => Object.prototype.hasOwnProperty.call(row, f))
      );
    });
    return sameFields ? value : null;
  };

  const MAX_DEPTH = 4;

  function visit(record: object, path: string[]) {
    for (const [key, value] of Object.entries(record)) {
      if (!isSafeKey(key) || !value || typeof value !== "object") continue;
      const parts = [...path, key];
      if (Array.isArray(value)) {
        const rows = rowsFor(value);
        if (rows)
          tables.push({ name: path.length ? nestedName(parts) : key, rows });
      } else if (
        !path.length &&
        isFlatRecord(value) &&
        Object.keys(value).length
      ) {
        tables.push({ name: key, rows: [value] });
      } else if (parts.length < MAX_DEPTH) {
        // Follow namespaces to tables, never promote nested settings or flatten rows.
        visit(value, parts);
      }
    }
  }

  visit(state, []);
  return tables;
}
