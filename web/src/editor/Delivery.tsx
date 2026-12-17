import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { api } from "../api";
import { plural } from "../plural";
import { resultTables } from "../projection";
import { plainFieldName, plainTableName, readableTables } from "../readable";
import type { AppRun } from "../v2types";
import { Modal } from "./Modal";

// Locate the exact array in the saved state. A display label may contain dots
// or a suffix to distinguish two similarly named result tables.
function resultPath(
  state: unknown,
  target: unknown,
  path: string[] = [],
): string[] | null {
  if (state === target) return path;
  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    path.length === 4
  )
    return null;
  for (const [key, value] of Object.entries(state)) {
    const hit = resultPath(value, target, [...path, key]);
    if (hit) return hit;
  }
  return null;
}
export function Delivery({
  app,
  target,
  reload,
}: {
  app: AppRun;
  target: NonNullable<AppRun["destinations"]>[number];
  reload: () => Promise<void>;
}) {
  const [chosen, choose] = useState<number | null>(null);
  const [fields, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const tables = resultTables(app.state)
    .map((t) => ({ ...t, path: resultPath(app.state, t.rows) }))
    .filter((t) => t.path);
  if (!tables.length) return null;
  const rawNames = tables.map((table) => table.name);
  const readable = readableTables(tables);
  const current = chosen === null ? null : tables[chosen];
  const readableCurrent = current
    ? readable.find((table) => table.rawName === current.name)
    : undefined;
  const close = () => {
    if (!busy) choose(null);
  };
  async function send() {
    if (!current || busy || !fields.length) return;
    setBusy(true);
    fail("");
    try {
      await api("/api/products/" + target.id + "/approve", {
        appId: app.id,
        path: current.path,
        fields,
      });
      choose(null);
      await reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="delivery">
      <h3>Send results to {target.name}</h3>
      <p>
        Review what goes back to your product. Only approved fields go to its
        feedback table.
      </p>
      {tables.map((t, i) => {
        const status = target.deliveries.find(
          (d) => JSON.stringify(d.path) === JSON.stringify(t.path),
        );
        return (
          <div className="u-row" key={i}>
            <span>
              {plainTableName(t.name, rawNames)} ·{" "}
              {plural(t.rows.length, "row")}
            </span>
            {status ? (
              <span role="status">
                {status.delivered ? (
                  "Delivered"
                ) : (
                  <>
                    Queued for sync{" "}
                    <button className="u-link" onClick={() => void reload()}>
                      Refresh
                    </button>
                  </>
                )}
              </span>
            ) : (
              <button
                className="u-link"
                onClick={() => {
                  select([]);
                  fail("");
                  choose(i);
                }}
              >
                Review feedback <ArrowRight size={15} />
              </button>
            )}
          </div>
        );
      })}
      {current && (
        <Modal title={"Send to " + target.name + "?"} close={close}>
          <p>
            Choose the fields to send from{" "}
            {plainTableName(current.name, rawNames)}. Your product receives the
            selected rows, app name, app ID and approval time on the next sync.
            This cannot be undone.
          </p>
          <div className="delivery-fields">
            {Object.keys(current.rows[0]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={fields.includes(k)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...fields, k]
                        : fields.filter((f) => f !== k),
                    )
                  }
                />
                {plainFieldName(k)}
              </label>
            ))}
          </div>
          {fields.length > 0 && (
            <div className="delivery-preview">
              <table>
                <thead>
                  <tr>
                    {fields.map((f) => (
                      <th key={f}>{plainFieldName(f)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {current.rows.map((row, i) => (
                    <tr key={i}>
                      {fields.map((f) => (
                        <td key={f}>
                          {String(
                            readableCurrent?.rows[i]?.[f] ?? row[f] ?? "",
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="studio-footer">
            <button className="u-link" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="u-primary"
              disabled={busy || !fields.length}
              onClick={send}
            >
              {busy
                ? "Queueing…"
                : "Approve and send " + plural(current.rows.length, "row")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
