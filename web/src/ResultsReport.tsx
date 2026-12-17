import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Download,
  Printer,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { api } from "./api";
import { receiptLine } from "./receipt";
import { NexusLimit, nexusLimit } from "./NexusLimit";
import { plural } from "./plural";
import { resultTables } from "./projection";
import {
  csvFileName,
  missingItems,
  oversizedTables,
  reportTotals,
  resultsCsv,
} from "./report";
import type { AppRun, AppSummaryNote } from "./v2types";
import "./report.css";

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

function cellText(value: unknown) {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export default function ResultsReport({
  id,
  back,
  nexusEnabled = false,
  onAddKey,
}: {
  id: string;
  back: () => void;
  nexusEnabled?: boolean;
  onAddKey?: () => void;
}) {
  const [app, setApp] = useState<AppRun>();
  const [error, fail] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [summaryLimit, setSummaryLimit] = useState("");
  const load = useCallback(async () => {
    try {
      setApp(await api<AppRun>("/api/apps/" + id));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    document.body.classList.add("report-open");
    window.scrollTo(0, 0);
    return () => document.body.classList.remove("report-open");
  }, []);
  const tables = useMemo(() => (app ? resultTables(app.state) : []), [app]);
  const big = useMemo(() => (app ? oversizedTables(app.state) : 0), [app]);
  const totals = app
    ? reportTotals(tables, app.version, app.questions?.length ?? 0)
    : null;
  const missing = app
    ? missingItems(
        tables,
        app.state,
        app.version,
        app.summary,
        app.questions,
        !!app.closedAt,
      )
    : [];
  async function summarize() {
    setSummaryError("");
    setSummaryLimit("");
    if (!nexusEnabled) {
      onAddKey?.();
      return;
    }
    setSummarizing(true);
    try {
      const reply = await api<{ summary: AppSummaryNote }>(
        "/api/apps/" + id + "/summary",
        {},
      );
      setApp((current) =>
        current ? { ...current, summary: reply.summary } : current,
      );
    } catch (e) {
      const limited = nexusLimit(e);
      if (limited) setSummaryLimit(limited.message);
      else setSummaryError((e as Error).message);
    } finally {
      setSummarizing(false);
    }
  }
  function downloadCsv() {
    if (!app || !tables.length) return;
    const blob = new Blob(["\uFEFF" + resultsCsv(tables)], {
      type: "text/csv;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = csvFileName(app.title);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  if (!app)
    return (
      <div className="zero">
        {error || "Opening report…"}
        {error && (
          <>
            <button className="u-primary" onClick={() => void load()}>
              Try again
            </button>
            <button className="u-link" onClick={back}>
              Back to app
            </button>
          </>
        )}
      </div>
    );
  const ended = app.closedAt ?? app.deadline;
  return (
    <article className="report">
      <div className="report-actions">
        <button className="studio-tool" onClick={back}>
          <ArrowLeft size={15} />
          Back to app
        </button>
        <span className="report-actions-end">
          <button
            className="studio-tool"
            disabled={!tables.length}
            onClick={downloadCsv}
          >
            <Download size={15} />
            Download CSV
          </button>
          <button className="u-primary" onClick={() => window.print()}>
            <Printer size={15} />
            Print or save PDF
          </button>
        </span>
      </div>
      <header className="report-head">
        <small>Results report</small>
        <h1>{app.title}</h1>
        <dl className="report-dates">
          <div>
            <dt>Created</dt>
            <dd>{date(app.createdAt)}</dd>
          </div>
          <div>
            <dt>{app.closedAt ? "Closed" : "Ends"}</dt>
            <dd>{date(ended)}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{app.closedAt ? "Closed" : "Open"}</dd>
          </div>
        </dl>
      </header>
      {totals && (
        <section className="report-totals" aria-label="Totals">
          <div>
            <strong>{totals.tables}</strong>
            <span>{totals.tables === 1 ? "table" : "tables"}</span>
          </div>
          <div>
            <strong>{totals.rows}</strong>
            <span>{totals.rows === 1 ? "row" : "rows"}</span>
          </div>
          <div>
            <strong>{totals.saves}</strong>
            <span>{totals.saves === 1 ? "save" : "saves"}</span>
          </div>
          <div>
            <strong>{totals.answers}</strong>
            <span>{totals.answers === 1 ? "answer" : "answers"}</span>
          </div>
        </section>
      )}
      <section className="report-section">
        <h2>Saved Nexus summary</h2>
        {app.summary ? (
          <div className="report-summary">
            <p>{app.summary.text}</p>
            {app.summary.capped && (
              <small>
                Based on {app.summary.rows} of {app.summary.totalRows} rows.
              </small>
            )}
            <small className="report-receipt">
              {receiptLine(app.summary.receipt)}
            </small>
          </div>
        ) : (
          <div className="report-missing-summary">
            <p>No saved summary yet.</p>
            {summaryLimit && (
              <NexusLimit
                message={summaryLimit}
                offer={["keys"]}
                onPath={() => onAddKey?.()}
                close={() => setSummaryLimit("")}
              />
            )}
            {summaryError && (
              <p className="error" role="alert">
                {summaryError}
              </p>
            )}
            <button
              className="studio-tool"
              disabled={summarizing}
              onClick={() => void summarize()}
            >
              {summarizing ? (
                <RefreshCw size={15} className="spin" />
              ) : (
                <Sparkles size={15} />
              )}
              {summarizing
                ? "Summarizing…"
                : nexusEnabled
                  ? "Summarize results"
                  : "Add a model key to summarize"}
            </button>
          </div>
        )}
      </section>
      <section className="report-section">
        <h2>Results</h2>
        {tables.length === 0 ? (
          <p className="report-quiet">
            {big
              ? "The saved results have more than 500 rows and are not shown."
              : "No results are saved for this app."}
          </p>
        ) : (
          tables.map((table, index) => {
            const fields = table.rows.length ? Object.keys(table.rows[0]) : [];
            return (
              <div className="report-table" key={index}>
                <h3>
                  {table.name} · {plural(table.rows.length, "row")}
                </h3>
                <div className="report-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {fields.map((field) => (
                          <th key={field}>{field}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {fields.map((field) => (
                            <td key={field}>{cellText(row[field])}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })
        )}
      </section>
      <section className="report-section">
        <h2>What is missing</h2>
        {missing.length ? (
          <ul className="report-missing">
            {missing.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="report-quiet">
            Nothing is missing from the saved results.
          </p>
        )}
      </section>
    </article>
  );
}
