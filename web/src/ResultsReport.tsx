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
import { ResultNote } from "./ResultNote";
import { NexusLimit, nexusLimit, withoutKeyStep } from "./NexusLimit";
import { plural } from "./plural";
import { useResultDownload } from "./useResultDownload";
import { resultTables } from "./projection";
import { cellText, atAGlance, formatNumber, readableTables, resultTime } from "./readable";
import {
  csvFileName,
  missingItems,
  oversizedTables,
  readableCsv,
  reportTotals,
} from "./report";
import type { AppRun } from "./v2types";
import {
  RecordsPanel,
  loadOwnerRecords,
  hasRecords,
  type OwnerRecordsData,
} from "./RecordsReport";
import "./report.css";

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function ResultsReport({
  id,
  back,
  nexusEnabled = false,
}: {
  id: string;
  back: () => void;
  nexusEnabled?: boolean;
}) {
  const [app, setApp] = useState<AppRun>();
  const [ownerRecords, setOwnerRecords] = useState<OwnerRecordsData | null>(null);
  const results = useResultDownload();
  const [error, fail] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [summaryLimit, setSummaryLimit] = useState("");
  const [noKeyNote, setNoKeyNote] = useState(false);
  const [raw, setRaw] = useState(false);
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
    let done = false;
    loadOwnerRecords(id)
      .then((data) => {
        if (!done) setOwnerRecords(hasRecords(data) ? data : null);
      })
      .catch(() => {
        if (!done) setOwnerRecords(null);
      });
    return () => {
      done = true;
    };
  }, [id]);
  useEffect(() => {
    document.body.classList.add("report-open");
    window.scrollTo(0, 0);
    return () => document.body.classList.remove("report-open");
  }, []);
  const tables = useMemo(() => (app ? resultTables(app.state) : []), [app]);
  const big = useMemo(() => (app ? oversizedTables(app.state) : 0), [app]);
  const readable = useMemo(() => readableTables(tables), [tables]);
  const glance = useMemo(() => atAGlance(tables), [tables]);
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
        true,
      )
    : [];
  async function summarize() {
    setSummaryError("");
    setSummaryLimit("");
    if (!nexusEnabled) {
      setNoKeyNote(true);
      return;
    }
    setNoKeyNote(false);
    setSummarizing(true);
    try {
      await api("/api/apps/" + id + "/summary", {});
      // The last vote may have changed while the summary was being written.
      try {
        setApp(await api<AppRun>("/api/apps/" + id));
      } catch {
        setSummaryError(
          "Summary saved. Reload the report to see the latest results.",
        );
      }
    } catch (e) {
      const limited = nexusLimit(e);
      if (limited) setSummaryLimit(limited.message);
      else setSummaryError((e as Error).message);
    } finally {
      setSummarizing(false);
    }
  }
  function downloadCsv(latest: AppRun) {
    const rows = resultTables(latest.state);
    setApp((current) =>
      current && latest.version > current.version ? latest : current,
    );
    if (!rows.length) throw Error("There are no rows to download yet.");
    const blob = new Blob(["\uFEFF" + readableCsv(rows)], {
      type: "text/csv;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = csvFileName(latest.title);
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
  if (ownerRecords && hasRecords(ownerRecords)) {
    return (
      <article className="report report-records">
        <div className="report-actions">
          <button className="studio-tool" onClick={back}>
            <ArrowLeft size={15} />
            Back to app
          </button>
          <span className="report-actions-end">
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
        <RecordsPanel
          data={ownerRecords}
          aiLimit={app.aiLimit}
          appTitle={app.title}
        />
      </article>
    );
  }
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
            disabled={(!tables.length && !!app.closedAt) || results.pending || summarizing}
            onClick={(event) =>
              void results.downloadLatest(event.currentTarget, app, downloadCsv)
            }
          >
            <Download size={15} />
            {results.pending ? "Downloading…" : "Download CSV"}
          </button>
          <button className="u-primary" onClick={() => window.print()}>
            <Printer size={15} />
            Print or save PDF
          </button>
        </span>
      </div>
      {results.error && <p className="error" role="alert">{results.error}</p>}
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
      <section
        className="report-section report-glance"
        aria-label="At a glance"
      >
        <h2>At a glance</h2>
        {tables.length === 0 && (
          <p className="report-quiet">
            {big
              ? "The saved results have more than 500 rows and are not summarized here."
              : "No results to summarize yet."}
          </p>
        )}
        {(glance.counts.length > 0 || glance.numbers.length > 0) && (
          <dl className="report-glance-list">
            {glance.counts.map((item, index) => (
              <div key={"count-" + index}>
                <dt>
                  {item.table} · {item.column}
                </dt>
                <dd>
                  {item.counts.map((entry, entryIndex) => (
                    <span key={entryIndex}>
                      {entryIndex > 0 ? ", " : ""}
                      <span dir="auto">
                        {entry.value} {entry.count}
                      </span>
                    </span>
                  ))}
                </dd>
              </div>
            ))}
            {glance.numbers.map((item, index) => (
              <div key={"number-" + index}>
                <dt>
                  {item.table} · {item.column}
                </dt>
                <dd dir="auto">
                  Sum {formatNumber(item.sum)} · average{" "}
                  {formatNumber(item.average)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <dl className="report-dates report-saves">
          <div>
            <dt>First save</dt>
            <dd>
              {app.version === 0
                ? "No saves yet"
                : app.firstSave
                  ? date(app.firstSave)
                  : "Not recorded"}
            </dd>
          </div>
          <div>
            <dt>Last save</dt>
            <dd>
              {app.version === 0
                ? "No saves yet"
                : app.lastSave
                  ? date(app.lastSave)
                  : "Not recorded"}
            </dd>
          </div>
        </dl>
      </section>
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
        {app.summary && (
          <div className="report-summary">
            <ResultNote note={app.summary} version={app.version}>
              <p dir="auto">{app.summary.text}</p>
              {app.summary.capped && (
                <small>
                  Based on {app.summary.rows} of {app.summary.totalRows} rows.
                </small>
              )}
              <small className="report-receipt">
                {receiptLine(app.summary.receipt)}
              </small>
            </ResultNote>
          </div>
        )}
        {tables.length > 0 && app.summary?.resultVersion !== app.version && (
          <div className="report-missing-summary">
            <p>
              {app.summary
                ? "Updating sends the title, field names and up to 200 rows to Nexus Auto."
                : "No saved summary yet."}
            </p>
            {noKeyNote && (
              <p className="report-note">
                Summarize results uses Nexus Auto, which is off on this server.
                Download CSV or print this report instead.
              </p>
            )}
            {summaryLimit && (
              <NexusLimit
                message={`${withoutKeyStep(summaryLimit)} Summarize results uses Nexus Auto only. Download CSV or print this report instead.`}
                offer={[]}
                onPath={() => {}}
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
              disabled={summarizing || results.pending}
              onClick={() => void summarize()}
            >
              {summarizing ? (
                <RefreshCw size={15} className="spin" />
              ) : (
                <Sparkles size={15} />
              )}
              {summarizing
                ? "Summarizing…"
                : app.summary
                  ? "Update summary"
                  : "Summarize results"}
            </button>
          </div>
        )}
      </section>
      <section className="report-section">
        <div className="report-results-head">
          <h2>Results</h2>
          {tables.length > 0 && (
            <label className="report-raw-toggle">
              <input
                type="checkbox"
                checked={raw}
                onChange={(event) => setRaw(event.target.checked)}
              />
              Show raw values
            </label>
          )}
        </div>
        {tables.length === 0 ? (
          <p className="report-quiet">
            {big
              ? "The saved results have more than 500 rows and are not shown."
              : "No results are saved for this app."}
          </p>
        ) : raw ? (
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
                            <td key={field} dir="auto">
                              {cellText(row[field])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })
        ) : (
          readable.map((table, index) => (
            <div className="report-table" key={index}>
              <h3>
                {table.name} · {plural(table.rows.length, "row")}
              </h3>
              <div className="report-table-wrap">
                <table>
                  <thead>
                    <tr>
                      {table.columns.map((column) => (
                        <th key={column.key}>{column.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {table.columns.map((column) => {
                          const value = row[column.key];
                          const time = resultTime(column, value);
                          return (
                            <td key={column.key} dir="auto">
                              {time === null ? cellText(value) : date(time)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))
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
