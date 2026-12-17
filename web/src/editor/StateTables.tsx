import Papa from "papaparse";
import { Download } from "lucide-react";
import { plural } from "../plural";

const SHOWN = 50;

const timeKey = /^(at|time|when|date)$|(At|_at|Time|_time|Date|_date)$/;

function cell(value: unknown, key: string): string {
  if (value === null || value === undefined) return "";
  // Milliseconds since 1970 in a time-like column read as a local time.
  if (typeof value === "number" && value > 1e12 && value < 1e13 && timeKey.test(key))
    return new Date(value).toLocaleString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// "at" reads as "Time", "team_name" as "Team name".
function heading(key: string) {
  if (/^(at|when)$/i.test(key)) return "Time";
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A file name from the app title, safe on every system.
export function fileName(title: string) {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "untl-results";
}

function saveCsv(name: string, columns: string[], rows: Record<string, unknown>[]) {
  const text = Papa.unparse({
    fields: columns.map(heading),
    data: rows.map((row) => columns.map((c) => cell(row[c], c))),
  });
  const a = document.createElement("a");
  // A byte order mark so spreadsheet apps read accents and other scripts.
  a.href = URL.createObjectURL(new Blob(["\ufeff" + text], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// What guests saved, as plain tables. Read only: the app itself stays the
// place to change it.
export function StateTables({
  tables,
  names,
  fileBase,
  onSaved,
}: {
  tables: { name: string; rows: Record<string, unknown>[] }[];
  names: string[];
  fileBase: string;
  onSaved: (name: string) => void;
}) {
  return (
    <>
      {tables.map((table, i) => {
        if (!table.rows.length) return null;
        const columns = Array.from(
          new Set(table.rows.flatMap((row) => Object.keys(row))),
        );
        const shownColumns = columns.slice(0, 12);
        const rows = table.rows.slice(0, SHOWN);
        const csv = `${fileBase}${tables.length > 1 ? "-" + (i + 1) : ""}.csv`;
        return (
          <section className="ed-table" key={table.name}>
            <div className="ed-table-head">
              <h3>
                {names[i] || table.name}
                <span>{plural(table.rows.length, "record")}</span>
              </h3>
              <button
                type="button"
                className="studio-tool"
                onClick={() => {
                  saveCsv(csv, columns, table.rows);
                  onSaved(csv);
                }}
              >
                <Download size={15} aria-hidden="true" />
                Download CSV
              </button>
            </div>
            <div className="ed-table-wrap">
              <table>
                <thead>
                  <tr>
                    {shownColumns.map((c) => (
                      <th scope="col" key={c}>
                        {heading(c)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, r) => (
                    <tr key={r}>
                      {shownColumns.map((c) => (
                        <td key={c}>{cell(row[c], c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {table.rows.length > SHOWN && (
              <p className="ed-table-more">
                Showing {SHOWN} of {table.rows.length}. The CSV has all of them.
              </p>
            )}
          </section>
        );
      })}
    </>
  );
}
