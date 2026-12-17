import type { DataRow } from "./v2types";

export type RawTable = { name: string; rows: DataRow[] };

export type ReadableColumn = {
  key: string;
  label: string;
  reference?: { table: string; values: string[] };
};

export type ReadableTable = {
  name: string;
  rawName: string;
  columns: ReadableColumn[];
  rows: Record<string, DataRow[string]>[];
  rawRows: DataRow[];
  rawFields: string[];
  rawIds: { key: string; label: string }[];
};

const SMALL_COLUMN = 12;
const DISPLAY_FIELDS = [
  "name",
  "title",
  "label",
  "place",
  "option",
  "item",
  "session",
  "choice",
  "text",
  "value",
  "team",
  "email",
  "fullname",
];

function blank(value: unknown) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  );
}

export function cellText(value: unknown) {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function words(raw: string) {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._\-/\s]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function humanizeName(raw: string) {
  const parts = words(raw);
  if (!parts.length) return raw;
  return parts
    .map((word, index) =>
      index === 0
        ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
        : word.toLowerCase(),
    )
    .join(" ");
}

function leaf(raw: string) {
  const parts = raw.split(/[./]/).filter(Boolean);
  return parts[parts.length - 1] ?? raw;
}

// Plain table name from a code name such as "lunchpoll.options". When two
// tables share a leaf name, keep the parent words to tell them apart.
export function plainTableName(raw: string, allRaw: string[] = []) {
  const name = leaf(raw);
  const plain = humanizeName(name);
  const collision = allRaw.some(
    (other) =>
      other !== raw && leaf(other).toLowerCase() === name.toLowerCase(),
  );
  if (!collision) return plain;
  return humanizeName(raw);
}

export function plainFieldName(raw: string) {
  const name = raw.trim();
  if (!name) return raw;
  if (/^id$/i.test(name)) return "ID";
  const base = name.replace(/(?:Id|ID|_id|-id)$/, "");
  return humanizeName(base || name);
}

function fieldsOf(rows: DataRow[]) {
  const fields: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!fields.includes(key)) fields.push(key);
    }
  }
  return fields;
}

function idInfo(rows: DataRow[]) {
  const fields = fieldsOf(rows);
  const idField = fields.find((field) => field.toLowerCase() === "id") ?? null;
  const map = new Map<string, DataRow[]>();
  if (idField) {
    for (const row of rows) {
      if (blank(row[idField])) continue;
      const key = String(row[idField]);
      map.set(key, [...(map.get(key) ?? []), row]);
    }
  }
  const displayField =
    DISPLAY_FIELDS.map((wanted) =>
      fields.find((field) => field.toLowerCase() === wanted),
    ).find(Boolean) ??
    fields.find((field) => {
      if (field === idField) return false;
      if (/(?:Id|ID|_id|-id)$/.test(field)) return false;
      return rows.some(
        (row) => typeof row[field] === "string" && !blank(row[field]),
      );
    }) ??
    null;
  return { fields, idField, map, displayField };
}

function numericValues(values: string[]) {
  return values.every((value) => /^-?\d+(?:\.\d+)?$/.test(value.trim()));
}

function tableNameMatches(field: string, rawTableName: string) {
  const table = leaf(rawTableName).toLowerCase();
  const singular = table.endsWith("s") ? table.slice(0, -1) : table;
  const name = field.toLowerCase();
  return name === table || name === singular || name + "s" === table;
}

function uniqueValues(rows: DataRow[], field: string) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const value = row[field];
    if (blank(value)) continue;
    const text = cellText(value);
    if (!seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out;
}

// Turn raw result tables into readable ones: plain table and field names,
// values from a column that points at another table's id replaced by that
// row's name, and pure id columns hidden. Only resolves when every value in
// the column matches exactly one row in exactly one other table.
export function readableTables(tables: RawTable[]): ReadableTable[] {
  const rawNames = tables.map((table) => table.name);
  const names = tables.map((table) => plainTableName(table.name, rawNames));
  const infos = tables.map((table) => idInfo(table.rows));
  return tables.map((table, index) => {
    const info = infos[index];
    const rows = table.rows;
    const rawFields = info.fields;
    const nonEmpty = info.idField ? uniqueValues(rows, info.idField).length : 0;
    const idCount = info.idField
      ? rows.filter((row) => !blank(row[info.idField!])).length
      : 0;
    const hideId =
      !!info.idField &&
      rawFields.length > 1 &&
      idCount > 0 &&
      nonEmpty === idCount;
    const columns: ReadableColumn[] = [];
    const references = new Map<
      string,
      { targetIndex: number; display: string; values: string[] }
    >();
    for (const field of rawFields) {
      if (field === info.idField && hideId) continue;
      const values = rows
        .map((row) => row[field])
        .filter((value) => !blank(value))
        .map(cellText);
      const candidates: {
        targetIndex: number;
        display: string;
        values: string[];
      }[] = [];
      if (values.length) {
        infos.forEach((target, targetIndex) => {
          if (targetIndex === index) return;
          if (!target.idField || !target.displayField || !target.map.size)
            return;
          // A plain number column such as quantity can match numeric ids by
          // accident. Only treat it as a reference when the field name says so.
          if (
            numericValues(values) &&
            !/(?:Id|ID|_id|-id)$/.test(field) &&
            !tableNameMatches(field, tables[targetIndex].name)
          )
            return;
          const allMatch = values.every((value) => {
            const hits = target.map.get(value);
            if (!hits || hits.length !== 1) return false;
            return !blank(hits[0][target.displayField!]);
          });
          if (!allMatch) return;
          candidates.push({
            targetIndex,
            display: target.displayField,
            values: uniqueValues(tables[targetIndex].rows, target.displayField),
          });
        });
      }
      let reference: ReadableColumn["reference"];
      if (candidates.length === 1) {
        const found = candidates[0];
        references.set(field, found);
        reference = { table: names[found.targetIndex], values: found.values };
      }
      columns.push({ key: field, label: plainFieldName(field), reference });
    }
    const readableRows = rows.map((row) => {
      const out: Record<string, DataRow[string]> = {};
      for (const field of rawFields) {
        const ref = references.get(field);
        if (!ref) {
          out[field] = row[field];
          continue;
        }
        const hits = infos[ref.targetIndex].map.get(cellText(row[field]));
        out[field] =
          hits && hits.length === 1 ? hits[0][ref.display] : row[field];
      }
      return out;
    });
    return {
      name: names[index],
      rawName: table.name,
      columns,
      rows: readableRows,
      rawRows: rows,
      rawFields,
      rawIds: columns
        .filter((column) => column.reference)
        .map((column) => ({ key: column.key, label: column.label + " ID" })),
    };
  });
}

export function formatNumber(value: number) {
  if (!Number.isFinite(value)) return "";
  const rounded = Number(value.toFixed(4));
  return String(rounded);
}

export type GlanceCounts = {
  table: string;
  column: string;
  counts: { value: string; count: number }[];
};

export type GlanceNumbers = {
  table: string;
  column: string;
  sum: number;
  average: number;
  count: number;
};

export type Glance = { counts: GlanceCounts[]; numbers: GlanceNumbers[] };

// Convert only plausible Unix times in date columns. Keep raw rows and CSV exact.
export function resultTime(column: ReadableColumn, value: unknown) {
  if (column.reference || !/\b(at|timestamp|time|date)$/i.test(column.label)) return null;
  const text = cellText(value);
  if (!/^\d{10}(?:\d{3})?$/.test(text)) return null;
  const ms = Number(text) * (text.length === 10 ? 1000 : 1);
  return ms >= Date.UTC(2000, 0) && ms < Date.UTC(2100, 0) ? ms : null;
}

// Local summary for the top of the report: counts per value for small
// columns, sums and averages for number columns. No model call.
export function atAGlance(tables: RawTable[]): Glance {
  const counts: GlanceCounts[] = [];
  const numbers: GlanceNumbers[] = [];
  for (const table of readableTables(tables)) {
    for (const column of table.columns) {
      const values = table.rows
        .map((row) => row[column.key])
        .filter((value) => !blank(value))
        .map(cellText);
      if (!values.length) continue;
      if (values.some((value) => resultTime(column, value) !== null)) continue;
      const choice = /\b(votes?|polls?)\b/i.test(table.name) &&
        /^(choice|option|place|pick|candidate|vote)$/i.test(column.label);
      const numeric =
        !choice &&
        !column.reference &&
        values.every((value) => /^-?\d+(?:\.\d+)?$/.test(value.trim()));
      if (numeric) {
        const parsed = values.map((value) => Number(value));
        const sum = parsed.reduce((total, value) => total + value, 0);
        numbers.push({
          table: table.name,
          column: column.label,
          sum,
          average: sum / parsed.length,
          count: parsed.length,
        });
        continue;
      }
      const tally = new Map<string, number>();
      for (const value of values) tally.set(value, (tally.get(value) ?? 0) + 1);
      if (tally.size > SMALL_COLUMN) continue;
      // A column where every value is different says nothing at a glance,
      // unless it points at a list of choices such as poll options.
      if (!choice && !column.reference && tally.size === values.length) continue;
      if (column.reference && column.reference.values.length <= SMALL_COLUMN) {
        for (const value of column.reference.values) {
          if (!tally.has(value)) tally.set(value, 0);
        }
      }
      counts.push({
        table: table.name,
        column: column.label,
        counts: [...tally.entries()]
          .map(([value, count]) => ({ value, count }))
          .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      });
    }
  }
  counts.sort((a, b) => a.counts.length - b.counts.length);
  return { counts, numbers };
}
