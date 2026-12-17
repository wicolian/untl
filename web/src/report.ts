import { plainFieldName, plainTableName, readableTables } from "./readable";
import type {
  AppQuestionNote,
  AppSummaryNote,
  DataRow,
  SharedState,
} from "./v2types";

export type ReportTable = { name: string; rows: DataRow[] };

export function reportTotals(
  tables: ReportTable[],
  saves: number,
  answers: number,
) {
  return {
    tables: tables.length,
    rows: tables.reduce((sum, table) => sum + table.rows.length, 0),
    saves,
    answers,
  };
}

function blank(value: unknown) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  );
}

// Count flat result arrays that are larger than the 500-row results limit and
// so do not appear in the results tables.
function oversized(value: unknown, depth: number, found: string[]): void {
  if (!value || typeof value !== "object" || depth > 4) return;
  if (Array.isArray(value)) {
    if (
      value.length > 500 &&
      value.every(
        (row) =>
          row &&
          typeof row === "object" &&
          !Array.isArray(row) &&
          Object.keys(row).length > 0 &&
          Object.values(row).every(
            (cell) =>
              cell === null ||
              typeof cell === "string" ||
              typeof cell === "number" ||
              typeof cell === "boolean",
          ),
      )
    ) {
      found.push("over 500 rows");
    }
    return;
  }
  for (const child of Object.values(value)) oversized(child, depth + 1, found);
}

export function oversizedTables(state: SharedState): number {
  const found: string[] = [];
  oversized(state, 0, found);
  return found.length;
}

export function missingItems(
  tables: ReportTable[],
  state: SharedState,
  version: number,
  summary?: AppSummaryNote,
  questions?: AppQuestionNote[],
  closed = true,
  readable = false,
): string[] {
  const items: string[] = [];
  const big = oversizedTables(state);
  const rawNames = tables.map((table) => table.name);
  if (version === 0) {
    items.push(
      closed
        ? "No saved changes. The app closed without any results."
        : "No saved changes yet.",
    );
  }
  if (!tables.length && !big) {
    items.push("No result tables were found in the saved state.");
  }
  for (const table of tables) {
    const fields = table.rows.length ? Object.keys(table.rows[0]) : [];
    const empty = fields
      .map((field) => ({
        field,
        count: table.rows.filter((row) => blank(row[field])).length,
      }))
      .filter((entry) => entry.count > 0);
    const tableLabel = readable
      ? plainTableName(table.name, rawNames)
      : table.name;
    for (const entry of empty) {
      const fieldLabel = readable ? plainFieldName(entry.field) : entry.field;
      items.push(
        `${tableLabel}: ${fieldLabel} is empty in ${entry.count} of ${table.rows.length} ${
          table.rows.length === 1 ? "row" : "rows"
        }.`,
      );
    }
  }
  if (!summary) {
    items.push("No saved summary yet.");
  } else if (summary.resultVersion !== version) {
    items.push("No verified summary for these results.");
  }
  if (summary?.capped) {
    const left = Math.max(0, summary.totalRows - summary.rows);
    items.push(
      `The saved summary used ${summary.rows} of ${summary.totalRows} rows; ${left} ${
        left === 1 ? "row was" : "rows were"
      } left out.`,
    );
  }
  for (const item of questions ?? []) {
    if (item.resultVersion !== version) {
      items.push(`The saved answer to “${item.question}” may not reflect these results.`);
    }
    if (item.capped) {
      const left = Math.max(0, item.totalRows - item.rows);
      items.push(
        `The answer to “${item.question}” used ${item.rows} of ${item.totalRows} rows; ${left} ${
          left === 1 ? "row was" : "rows were"
        } left out.`,
      );
    }
  }
  if (big) {
    items.push(
      `${big} result ${big === 1 ? "table has" : "tables have"} more than 500 rows and ${
        big === 1 ? "is" : "are"
      } not shown.`,
    );
  }
  return items;
}

// A CSV cell. Cells that could be read as a spreadsheet formula are prefixed
// with a single quote, then any cell with a quote, comma or line break is
// wrapped in double quotes with inner quotes doubled.
export function csvCell(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (typeof value !== "number" && /^[=+\-@]/.test(text.trimStart()))
    text = "'" + text;
  if (/[",\r\n]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
  return text;
}

export function resultsCsv(tables: ReportTable[]): string {
  const lines: string[] = [];
  tables.forEach((table, index) => {
    if (index) lines.push("");
    lines.push(csvCell(table.name));
    const fields: string[] = [];
    for (const row of table.rows) {
      for (const key of Object.keys(row)) {
        if (!fields.includes(key)) fields.push(key);
      }
    }
    lines.push(fields.map(csvCell).join(","));
    for (const row of table.rows) {
      lines.push(fields.map((field) => csvCell(row[field])).join(","));
    }
  });
  return lines.join("\r\n") + (lines.length ? "\r\n" : "");
}

// CSV for people: plain table and field names, resolved names in reference
// columns, hidden pure id columns, and each reference column's raw id in a
// final column.
export function readableCsv(tables: ReportTable[]): string {
  const lines: string[] = [];
  readableTables(tables).forEach((table, index) => {
    if (index) lines.push("");
    lines.push(csvCell(table.name));
    const header = [
      ...table.columns.map((column) => column.label),
      ...table.rawIds.map((column) => column.label),
    ];
    lines.push(header.map(csvCell).join(","));
    table.rows.forEach((row, rowIndex) => {
      const cells = table.columns.map((column) => csvCell(row[column.key]));
      for (const raw of table.rawIds) {
        cells.push(csvCell(table.rawRows[rowIndex][raw.key]));
      }
      lines.push(cells.join(","));
    });
  });
  return lines.join("\r\n") + (lines.length ? "\r\n" : "");
}

export function csvFileName(title: string): string {
  const base = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return (base || "untl-app") + "-results.csv";
}
