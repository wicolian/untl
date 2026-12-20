import { Select } from "@/ui/Select";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "./api";
import { resultTables } from "./projection";
import { cellText, plainFieldName } from "./readable";
import type { AppRun, DataRow } from "./v2types";
import "./decision.css";

type Decision = {
  id: string;
  appId: string;
  actor: string;
  at: number;
  sourceVersion: number;
  result: string;
  reason: string;
  evidence: { table?: string; row: DataRow };
};

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

function rowText(row: DataRow) {
  return Object.entries(row)
    .filter(([, value]) => value !== null && cellText(value).trim() !== "")
    .map(([key, value]) => `${plainFieldName(key)}: ${cellText(value)}`)
    .join(" · ");
}

export default function Decision({ app }: { app: AppRun }) {
  const tables = useMemo(() => resultTables(app.state), [app.state]);
  const options = useMemo(() => {
    const list: { table: string; row: DataRow; label: string }[] = [];
    for (const table of tables) {
      for (const row of table.rows) {
        list.push({
          table: table.name,
          row,
          label: `${table.name}: ${rowText(row).slice(0, 90)}`,
        });
      }
    }
    return list;
  }, [tables]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [result, setResult] = useState(
    (app.summary?.text || app.title).slice(0, 500),
  );
  const [reason, setReason] = useState("");
  const [pick, setPick] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [open, setOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{ decisions: Decision[] }>(`/api/apps/${app.id}/decisions`)
      .then((reply) => {
        if (alive) setDecisions(reply.decisions);
      })
      .catch((e) => {
        if (alive) setLoadError((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [app.id]);

  async function save() {
    if (busy) return;
    const chosen = options[Number(pick)];
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      const saved = await api<Decision>(`/api/apps/${app.id}/decisions`, {
        result,
        reason,
        evidence: { table: chosen.table, row: chosen.row },
      });
      setDecisions((list) => [saved, ...list]);
      setReason("");
      setFormOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const label =
    decisions.length > 0
      ? `Record a decision · ${decisions.length} recorded`
      : "Record a decision";
  const showForm = options.length > 0 && (decisions.length === 0 || formOpen);
  return (
    <section
      className={"decision-panel" + (open ? "" : " is-closed")}
      aria-label="Decision history"
    >
      <button
        type="button"
        className="decision-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown
          size={15}
          className={open ? "decision-chev" : "decision-chev is-closed"}
          aria-hidden="true"
        />
        {label}
      </button>
      {open && (
        <>
          <p>
            Record what you approved, why, and the exact result row behind it.
            Search on the Apps page finds it with the same row.
          </p>
          {loadError && (
            <p className="error" role="alert">
              {loadError}
            </p>
          )}
          {decisions.length > 0 && (
            <ul className="decision-list">
              {decisions.map((item) => (
                <li key={item.id}>
                  <strong dir="auto">{item.result}</strong>
                  <small>
                    {item.actor} · {date(item.at)} · source version{" "}
                    {item.sourceVersion}
                  </small>
                  <p dir="auto">Reason: {item.reason}</p>
                  <div className="decision-row" dir="auto">
                    Evidence
                    {item.evidence.table ? ` (${item.evidence.table})` : ""}:{" "}
                    {rowText(item.evidence.row)}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {showForm ? (
            <form
              className="decision-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <label>
                Approved result
                <input
                  value={result}
                  maxLength={500}
                  onChange={(event) => setResult(event.target.value)}
                />
              </label>
              <label>
                Reason
                <input
                  value={reason}
                  maxLength={500}
                  placeholder="Why you approved this result"
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <label>
                Evidence row
                <Select
                  value={pick}
                  onValueChange={(nextValue) => setPick(nextValue)}
                >
                  {options.map((option, index) => (
                    <option key={index} value={index}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </label>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div>
                <button
                  type="submit"
                  className="studio-tool"
                  disabled={busy || !result.trim() || !reason.trim()}
                >
                  {busy ? "Saving…" : "Record decision"}
                </button>
              </div>
            </form>
          ) : options.length === 0 ? (
            <p>This app has no result rows to cite as evidence.</p>
          ) : (
            <div>
              <button
                type="button"
                className="u-link"
                onClick={() => setFormOpen(true)}
              >
                Record another decision
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
