import { useState, type Dispatch, type SetStateAction } from "react";
import { ArrowRight, Download, ExternalLink, FileText, Sparkles } from "lucide-react";
import { api } from "../api";
import Decision from "../Decision";
import { NexusLimit, nexusLimit, withoutKeyStep } from "../NexusLimit";
import { plural } from "../plural";
import { RecordsPanel, type OwnerRecordsData } from "../RecordsReport";
import { oversizedTables } from "../report";
import { ResultNote } from "../ResultNote";
import { ArchiveControls } from "../Retention";
import { receiptLine } from "../receipt";
import { StockReport } from "../Stock";
import { useResultDownload } from "../useResultDownload";
import type { AppQuestionNote, AppRun, AppSummaryNote } from "../v2types";
import { Delivery } from "./Delivery";
import { download } from "./files";
import { StateTables, fileName } from "./StateTables";

type Request = typeof api;

// The Records tab of a live or closed app: what people saved, AI notes about
// it, and every download. Closed apps keep all of it here.
export function LiveRecords({
  app,
  setApp,
  path,
  request,
  load,
  refresh,
  back,
  ownerRecords,
  tables,
  tableNames,
  loadingOutcome,
  newer,
  nexusEnabled,
  onUseTable,
  onSheets,
  again,
  onUse,
}: {
  app: AppRun;
  setApp: Dispatch<SetStateAction<AppRun | undefined>>;
  path: string;
  request: Request;
  load: () => Promise<void>;
  refresh?: () => Promise<void>;
  back?: () => void;
  ownerRecords: OwnerRecordsData | null;
  tables: { name: string; rows: Record<string, unknown>[] }[];
  tableNames: string[];
  loadingOutcome?: boolean;
  newer: boolean;
  nexusEnabled: boolean;
  onUseTable: (index: number) => void;
  onSheets: () => void;
  again?: (app: AppRun) => void;
  onUse?: (id: string, again?: boolean) => void;
}) {
  const finished = !!app.closedAt;
  const results = useResultDownload();
  const [summarizing, setSummarizing] = useState(false),
    [summaryError, setSummaryError] = useState(""),
    [summaryLimit, setSummaryLimit] = useState(""),
    [noKeyNote, setNoKeyNote] = useState(false);
  const [question, setQuestion] = useState(""),
    [asking, setAsking] = useState(false),
    [askError, setAskError] = useState(""),
    [askLimit, setAskLimit] = useState(""),
    [askNoKey, setAskNoKey] = useState(false);
  async function summarize() {
    if (summarizing) return;
    setSummaryError("");
    setSummaryLimit("");
    if (!nexusEnabled) {
      setNoKeyNote(true);
      return;
    }
    setNoKeyNote(false);
    setSummarizing(true);
    try {
      const reply = await request<{ summary: AppSummaryNote }>(
        path + "/summary",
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
  async function askQuestion() {
    const q = question.trim();
    if (!q || asking) return;
    setAskError("");
    setAskLimit("");
    if (!nexusEnabled) {
      setAskNoKey(true);
      return;
    }
    setAskNoKey(false);
    setAsking(true);
    try {
      const reply = await request<{
        answer: AppQuestionNote;
        questions: AppQuestionNote[];
      }>(path + "/question", { question: q });
      setApp((current) =>
        current ? { ...current, questions: reply.questions } : current,
      );
      setQuestion("");
    } catch (e) {
      const limited = nexusLimit(e);
      if (limited) setAskLimit(limited.message);
      else setAskError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }
  // One count everywhere: the same number as the Records tab.
  const count = ownerRecords
    ? ownerRecords.records.length
    : tables.reduce((n, t) => n + t.rows.length, 0);
  const [saved, setSaved] = useState("");
  const showReport = newer || tables.length > 0 || oversizedTables(app.state) > 0;
  const empty =
    !ownerRecords &&
    !loadingOutcome &&
    (finished ? count === 0 : tables.length === 0) &&
    !app.summary &&
    !app.questions?.length &&
    !(app.accessPlan && Array.isArray(app.state.inventory));
  return (
    <div className="ed-records">
      <div className="ed-records-head">
        <div>
          <h2>{finished ? "Saved results" : "Records"}</h2>
          <p>
            {loadingOutcome
              ? "Loading records…"
              : count || ownerRecords
                ? plural(count, "record")
                : finished
                  ? "Nobody saved anything before it closed."
                  : "Answers people save appear here."}
          </p>
        </div>
        <div className="ed-records-tools">
          {showReport && (
            <a
              className="studio-tool"
              href={"#report/" + app.id}
              target={finished ? undefined : "_blank"}
              rel="noopener"
            >
              <FileText size={15} />
              Results report
            </a>
          )}
          {finished && app.version > 0 && (
            <button className="studio-tool" onClick={onSheets}>
              <ExternalLink size={15} />
              Send to Sheets
            </button>
          )}
          <button
            className="studio-tool"
            disabled={results.pending || (!app.version && !newer)}
            onClick={(event) =>
              void results.downloadLatest(event.currentTarget, app, (latest) => {
                download(fileName(app.title), latest.state);
                setSaved(fileName(app.title) + ".json");
              })
            }
          >
            <Download size={15} />
            {results.pending ? "Downloading…" : "Download all (JSON)"}
          </button>
        </div>
      </div>
      {saved && (
        <p className="ed-saved" role="status">
          Downloaded {saved}
        </p>
      )}
      {results.error && (
        <p className="error" role="alert">
          {results.error}
        </p>
      )}
      {app.accessPlan && Array.isArray(app.state.inventory) && (
        <StockReport
          app={app}
          again={
            onUse && refresh
              ? async (id) => {
                  await refresh();
                  onUse(id, true);
                }
              : undefined
          }
          reuse={
            tables.some((t) => t.name === "inventory")
              ? () => onUseTable(tables.findIndex((t) => t.name === "inventory"))
              : undefined
          }
        />
      )}
      {ownerRecords && (
        <RecordsPanel
          data={ownerRecords}
          aiLimit={app.aiLimit}
          appTitle={app.title}
        />
      )}
      {!ownerRecords && !(app.accessPlan && Array.isArray(app.state.inventory)) && (
        <StateTables
          tables={tables}
          names={tableNames}
          fileBase={fileName(app.title)}
          onSaved={setSaved}
        />
      )}
      {empty && !finished && (
        <div className="ed-empty">
          <strong>No records yet</strong>
          <p>Share the link. What people save shows up here, newest first.</p>
        </div>
      )}
      {empty && finished && (
        <div className="ed-empty">
          <strong>No records saved</strong>
          <p>Nobody saved anything before this app closed.</p>
        </div>
      )}
      {(tables.length > 0 || app.summary || !!app.questions?.length) && (
        <section className="studio-summary-panel">
          {tables.length > 0 && (
            <div className="studio-summary-head">
              <div>
                <h3>Summarize results</h3>
                <p>Sends the title, field names and up to 200 rows to Nexus Auto.</p>
              </div>
              <button
                className="studio-tool"
                disabled={summarizing}
                onClick={() => void summarize()}
              >
                <Sparkles size={15} />
                {summarizing ? "Summarizing…" : "Summarize"}
              </button>
            </div>
          )}
          {noKeyNote && (
            <p className="studio-note studio-summary-note">
              Summaries are off on this server. The{" "}
              <a className="u-link" href={"#report/" + app.id}>
                Results report
              </a>{" "}
              still works for CSV, print and PDF.
            </p>
          )}
          {summaryLimit && (
            <NexusLimit
              message={`${withoutKeyStep(summaryLimit)} Summaries use Nexus Auto only. The Results report, CSV and print still work.`}
              offer={["report"]}
              onPath={() => {
                location.hash = "report/" + app.id;
              }}
              close={() => setSummaryLimit("")}
            />
          )}
          {summaryError && (
            <p className="error" role="alert">
              {summaryError}
            </p>
          )}
          {app.summary && (
            <div className="studio-summary-text">
              <ResultNote
                note={app.summary}
                version={app.version}
                newer={newer && !finished}
              >
                <p>{app.summary.text}</p>
                {app.summary.capped && (
                  <small>
                    Based on {app.summary.rows} of {app.summary.totalRows} rows.
                  </small>
                )}
                <small className="studio-summary-receipt">
                  {receiptLine(app.summary.receipt)}
                </small>
              </ResultNote>
            </div>
          )}
          <div className="studio-ask">
            {tables.length > 0 && (
              <form
                className="studio-ask-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void askQuestion();
                }}
              >
                <label htmlFor="studio-ask-question">
                  Ask about these results
                </label>
                <div className="studio-ask-row">
                  <input
                    id="studio-ask-question"
                    value={question}
                    maxLength={300}
                    placeholder="Who has not voted?"
                    onChange={(event) => setQuestion(event.target.value)}
                  />
                  <button
                    className="studio-tool"
                    type="submit"
                    disabled={asking || !question.trim()}
                  >
                    <Sparkles size={15} />
                    {asking ? "Asking…" : "Ask"}
                  </button>
                </div>
              </form>
            )}
            {askNoKey && (
              <p className="studio-note studio-summary-note">
                Questions are off on this server. Your question is still
                here.
              </p>
            )}
            {askLimit && (
              <NexusLimit
                message={`${withoutKeyStep(askLimit)} Questions use Nexus Auto only. Your question is still here.`}
                offer={["report"]}
                onPath={() => {
                  location.hash = "report/" + app.id;
                }}
                close={() => setAskLimit("")}
              />
            )}
            {askError && (
              <p className="error" role="alert">
                {askError}
              </p>
            )}
            {app.questions && app.questions.length > 0 && (
              <div className="studio-ask-answers">
                {app.questions.map((item, i) => (
                  <div className="studio-summary-text" key={item.at + "-" + i}>
                    <strong>{item.question}</strong>
                    <ResultNote
                      note={item}
                      version={app.version}
                      newer={newer && !finished}
                    >
                      <p>{item.answer}</p>
                      {item.capped && (
                        <small>
                          Based on {item.rows} of {item.totalRows} rows.
                        </small>
                      )}
                      <small className="studio-summary-receipt">
                        {receiptLine(item.receipt)}
                      </small>
                    </ResultNote>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
      {finished &&
        !app.accessPlan &&
        (tables.length > 0 || !!app.destinations?.length || app.version > 0) && (
        <div className="studio-archive">
          {tables.map((t, i) => (
            <div className="u-row" key={i}>
              <span>
                {tableNames[i]} · {plural(t.rows.length, "row")}
              </span>
              <button className="u-link" onClick={() => onUseTable(i)}>
                Use as a source <ArrowRight size={15} />
              </button>
            </div>
          ))}
          {app.destinations?.map((target) => (
            <Delivery key={target.id} app={app} target={target} reload={load} />
          ))}
          {app.version > 0 && (
            <details>
              <summary>View saved JSON</summary>
              <pre>{JSON.stringify(app.state, null, 2)}</pre>
            </details>
          )}
        </div>
      )}
      {finished && <Decision app={app} />}
      {finished && again && (
        <p className="studio-note">
          Run again starts a new app with the same code.
        </p>
      )}
      {finished && back && (
        <ArchiveControls
          app={app}
          onDeleted={() => {
            back();
            void refresh?.().catch(() => {});
          }}
          exportFile={() => {
            const {
              id,
              title,
              createdAt,
              deadline,
              closedAt,
              version,
              html,
              server,
              state,
              data,
              links,
              accessPlan,
              verification,
              deleteAfter,
            } = app;
            download("untl-archive", {
              format: "untl/archive-v1",
              id,
              title,
              createdAt,
              deadline,
              closedAt,
              version,
              html,
              server,
              state,
              data,
              links,
              accessPlan,
              verification,
              deleteAfter,
            });
          }}
        />
      )}
    </div>
  );
}
