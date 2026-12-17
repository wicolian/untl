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

// What guests saved, as plain tables. Read only: the app itself stays the
// place to change it, and Download data gives the whole thing.
export function StateTables({
  tables,
  names,
}: {
  tables: { name: string; rows: Record<string, unknown>[] }[];
  names: string[];
}) {
  return (
    <>
      {tables.map((table, i) => {
        if (!table.rows.length) return null;
        const columns = Array.from(
          new Set(table.rows.flatMap((row) => Object.keys(row))),
        ).slice(0, 12);
        const rows = table.rows.slice(0, SHOWN);
        return (
          <section className="ed-table" key={table.name}>
            <h3>
              {names[i] || table.name}
              <span>{plural(table.rows.length, "row")}</span>
            </h3>
            <div className="ed-table-wrap">
              <table>
                <thead>
                  <tr>
                    {columns.map((c) => (
                      <th scope="col" key={c}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, r) => (
                    <tr key={r}>
                      {columns.map((c) => (
                        <td key={c}>{cell(row[c], c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {table.rows.length > SHOWN && (
              <p className="ed-table-more">
                Showing {SHOWN} of {table.rows.length}. Download data has all
                of them.
              </p>
            )}
          </section>
        );
      })}
    </>
  );
}
