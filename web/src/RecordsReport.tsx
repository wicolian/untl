import { useMemo, useState } from "react";
import Papa from "papaparse";
import { Download, Search } from "lucide-react";
import { api } from "./api";
import { formatCost } from "./receipt";
import { plural } from "./plural";
import type { LiveRecord, StepDef } from "./liveTypes";
import type { EmbedRequest } from "./Embed";
import "./live.css";

export type OwnerRecordsData = {
  records: LiveRecord[];
  steps: StepDef[];
  ai: { calls: number; tokens: number; cost: number; failed: number };
  limit?: number;
};

const PAGE_ROWS = 50;

export async function loadOwnerRecords(
  id: string,
  request: EmbedRequest = api,
): Promise<OwnerRecordsData> {
  const raw = await request<{
    records?: LiveRecord[];
    steps?: StepDef[];
    ai?: {
      calls?: number;
      tokens?: number;
      cost?: number;
      costUsd?: number;
      failed?: number;
      limit?: number;
    };
    limit?: number;
  }>("/api/apps/" + encodeURIComponent(id) + "/records");
  const records = Array.isArray(raw?.records) ? raw.records : [];
  const steps = Array.isArray(raw?.steps) ? raw.steps : [];
  const ai = raw?.ai ?? {};
  return {
    records,
    steps,
    ai: {
      calls: Number(ai.calls) || 0,
      tokens: Number(ai.tokens) || 0,
      cost: Number(ai.cost ?? ai.costUsd) || 0,
      failed: Number(ai.failed) || 0,
    },
    limit: Number(ai.limit ?? raw?.limit) || undefined,
  };
}

export function hasRecords(data: OwnerRecordsData) {
  return (
    data.records.length > 0 ||
    data.steps.length > 0 ||
    data.ai.calls > 0
  );
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return String(value);
}

function timeText(ms: unknown) {
  if (typeof ms !== "number" || !isFinite(ms)) return "";
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

type Column = { key: string; label: string; step?: string; output?: string };

export function RecordsPanel({
  data,
  aiLimit,
  appTitle = "records",
}: {
  data: OwnerRecordsData;
  aiLimit?: number;
  appTitle?: string;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const fieldColumns = useMemo<Column[]>(() => {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const record of data.records) {
      for (const key of Object.keys(record.fields || {})) {
        if (seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
      }
    }
    return keys.map((key) => ({ key, label: key }));
  }, [data.records]);

  const aiColumns = useMemo<Column[]>(() => {
    const out: Column[] = [];
    const seen = new Set<string>();
    const steps: { name: string; label: string; keys: string[] }[] = [];
    for (const step of data.steps) {
      steps.push({
        name: step.name,
        label: step.label || step.name,
        keys: Object.keys(step.output || {}),
      });
    }
    const known = new Set(steps.map((s) => s.name));
    for (const record of data.records) {
      for (const [name, entry] of Object.entries(record.ai || {})) {
        if (known.has(name)) continue;
        known.add(name);
        steps.push({
          name,
          label: name,
          keys: Object.keys(entry?.output || {}),
        });
      }
    }
    for (const step of steps) {
      for (const key of step.keys) {
        const id = step.name + "." + key;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          key: id,
          label: step.label + ": " + key,
          step: step.name,
          output: key,
        });
      }
    }
    return out;
  }, [data.records, data.steps]);

  const sorted = useMemo(
    () =>
      data.records
        .slice()
        .sort((a, b) => (b.at || 0) - (a.at || 0) || (a.id < b.id ? 1 : -1)),
    [data.records],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((record) => {
      const parts: string[] = [
        record.id,
        timeText(record.at),
        ...fieldColumns.map((col) => text(record.fields?.[col.key])),
      ];
      for (const col of aiColumns) {
        const entry = record.ai?.[col.step!];
        if (entry?.output && col.output)
          parts.push(text(entry.output[col.output]));
      }
      return parts.join(" ").toLowerCase().includes(q);
    });
  }, [sorted, query, fieldColumns, aiColumns]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_ROWS));
  const current = Math.min(page, pages - 1);
  const rows = filtered.slice(current * PAGE_ROWS, current * PAGE_ROWS + PAGE_ROWS);

  function aiCell(record: LiveRecord, col: Column) {
    const entry = record.ai?.[col.step!];
    if (!entry) return "";
    if (entry.status === "running") return "Running…";
    if (entry.status === "failed") return "Failed";
    if (entry.output && col.output && col.output in entry.output)
      return text(entry.output[col.output]);
    return "";
  }

  function downloadCsv() {
    const header = [
      "Time",
      "Record id",
      ...fieldColumns.map((col) => col.label),
      ...aiColumns.map((col) => col.label),
    ];
    const rowsOut = filtered.map((record) => [
      new Date(record.at).toISOString(),
      record.id,
      ...fieldColumns.map((col) => text(record.fields?.[col.key])),
      ...aiColumns.map((col) => aiCell(record, col)),
    ]);
    const csv = Papa.unparse([header, ...rowsOut], { escapeFormulae: true });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download =
      appTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "records";
    link.download += "-records.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const limit = aiLimit ?? data.limit ?? 0;

  return (
    <section className="records-panel" aria-label="Records and AI results">
      <div className="records-stats">
        <div className="records-stat">
          <span>Records</span>
          <strong>{data.records.length.toLocaleString()}</strong>
        </div>
        <div className="records-stat">
          <span>AI calls</span>
          <strong>
            {data.ai.calls.toLocaleString()}
            {limit > 0 ? " of " + limit.toLocaleString() : ""}
          </strong>
          {data.ai.failed > 0 && (
            <small>{data.ai.failed} failed</small>
          )}
        </div>
        <div className="records-stat">
          <span>Tokens</span>
          <strong>{data.ai.tokens.toLocaleString()}</strong>
        </div>
        <div className="records-stat">
          <span>Cost</span>
          <strong>{formatCost(data.ai.cost)}</strong>
        </div>
      </div>
      <div className="records-tools">
        <label className="records-search">
          <Search size={14} aria-hidden="true" />
          <span className="sr-only">Search records</span>
          <input
            type="search"
            value={query}
            placeholder="Search records and AI outputs"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </label>
        <span className="records-count">
          {plural(filtered.length, "record")}
          {query.trim() ? " match" : ""}
        </span>
        <button
          className="studio-tool"
          type="button"
          disabled={filtered.length === 0}
          onClick={downloadCsv}
        >
          <Download size={14} />
          Download CSV
        </button>
      </div>
      {filtered.length === 0 ? (
        <div className="records-empty">
          {data.records.length === 0
            ? "No records yet. Records people add in the app appear here, newest first."
            : "No records match this search."}
        </div>
      ) : (
        <>
          <div className="records-table-wrap">
            <table className="records-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  {fieldColumns.map((col) => (
                    <th scope="col" key={"f-" + col.key}>
                      {col.label}
                    </th>
                  ))}
                  {aiColumns.map((col) => (
                    <th scope="col" key={"a-" + col.key} title={col.label}>
                      AI · {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((record) => (
                  <tr key={record.id}>
                    <td className="records-time">{timeText(record.at)}</td>
                    {fieldColumns.map((col) => (
                      <td
                        key={"f-" + col.key}
                        className={
                          text(record.fields?.[col.key]).length > 40
                            ? "is-long"
                            : undefined
                        }
                      >
                        {text(record.fields?.[col.key])}
                      </td>
                    ))}
                    {aiColumns.map((col) => (
                      <td key={"a-" + col.key}>{aiCell(record, col)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="records-pager">
            <span>
              Showing {current * PAGE_ROWS + 1} to{" "}
              {Math.min(filtered.length, current * PAGE_ROWS + PAGE_ROWS)} of{" "}
              {filtered.length}
            </span>
            <div className="records-pager-buttons">
              <button
                className="studio-tool"
                type="button"
                disabled={current === 0}
                onClick={() => setPage(current - 1)}
              >
                Previous
              </button>
              <button
                className="studio-tool"
                type="button"
                disabled={current >= pages - 1}
                onClick={() => setPage(current + 1)}
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
