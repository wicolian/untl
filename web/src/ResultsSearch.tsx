import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, RefreshCw, Search, Sparkles } from "lucide-react";
import { api } from "./api";
import { receiptLine } from "./receipt";
import { NexusLimit, nexusLimit, withoutKeyStep } from "./NexusLimit";
import { plural } from "./plural";
import {
  cellText,
  plainFieldName,
  plainTableName,
  readableTables,
  type ReadableTable,
  type RawTable,
} from "./readable";
import type { DataRow, Receipt } from "./v2types";
import "./search.css";

type Hit = {
  kind: "title" | "summary" | "answer" | "row" | "decision";
  appId: string;
  appTitle: string;
  date: number;
  text: string;
  table?: string;
  question?: string;
  row?: DataRow;
  actor?: string;
  sourceVersion?: number;
  reason?: string;
  result?: string;
};

type SearchApp = {
  id: string;
  title: string;
  closedAt: number;
  tables?: RawTable[];
};

type SearchReply = {
  query: string;
  hits: Hit[];
  totalHits: number;
  truncated: boolean;
  rowsAvailable: number;
  apps: SearchApp[];
};

function hitDisplay(
  hit: Hit,
  apps: SearchApp[],
  readableByApp: Map<string, ReadableTable[]>,
) {
  const app = apps.find((item) => item.id === hit.appId);
  const rawNames = app?.tables?.map((table) => table.name) ?? [];
  const plainTable = hit.table ? plainTableName(hit.table, rawNames) : "";
  if (hit.kind === "decision") {
    const text = hit.row
      ? Object.entries(hit.row)
          .filter(([, value]) => cellText(value).trim() !== "")
          .map(([key, value]) => `${plainFieldName(key)}: ${cellText(value)}`)
          .join(" · ")
      : "";
    return { table: hit.table ?? "", text };
  }
  if (hit.kind === "row" && hit.table && hit.row && app?.tables) {
    const table = readableByApp
      .get(hit.appId)
      ?.find((item) => item.rawName === hit.table);
    if (table) {
      const key = JSON.stringify(hit.row);
      const index = table.rawRows.findIndex(
        (row) => JSON.stringify(row) === key,
      );
      if (index >= 0) {
        const row = table.rows[index];
        const text = table.columns
          .map((column) => {
            const value = cellText(row[column.key]);
            return value.trim() ? `${column.label}: ${value}` : "";
          })
          .filter(Boolean)
          .join(" · ");
        return { table: table.name, text };
      }
    }
  }
  if (hit.kind === "row" && hit.text) {
    return {
      table: plainTable,
      text: hit.text
        .split(" · ")
        .map((part) => {
          const split = part.indexOf(": ");
          return split > 0
            ? plainFieldName(part.slice(0, split)) + part.slice(split)
            : part;
        })
        .join(" · "),
    };
  }
  return { table: plainTable, text: hit.text };
}

type AskReply = {
  answer: string;
  question: string;
  query: string;
  receipt: Receipt;
  apps: { id: string; title: string; closedAt: number }[];
  rows: number;
  totalRows: number;
  capped: boolean;
};

const kindLabels: Record<Hit["kind"], string> = {
  title: "Title",
  summary: "Summary",
  answer: "Answer",
  row: "Row",
  decision: "Decision",
};

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function ResultsSearch({
  open,
  nexusEnabled = false,
}: {
  open: (id: string) => void;
  nexusEnabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SearchReply>();
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<AskReply>();
  const [askError, setAskError] = useState("");
  const [askLimit, setAskLimit] = useState("");
  const [askNoKey, setAskNoKey] = useState(false);
  const askSeq = useRef(0);
  const readableByApp = useMemo(() => {
    const map = new Map<string, ReadableTable[]>();
    for (const app of result?.apps ?? []) {
      if (app.tables?.length) map.set(app.id, readableTables(app.tables));
    }
    return map;
  }, [result]);

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setResult(undefined);
      setError("");
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const reply = await api<SearchReply>("/api/search", { query: text });
        if (cancelled) return;
        setResult(reply);
        setError("");
      } catch (e) {
        if (cancelled) return;
        setResult(undefined);
        setError((e as Error).message);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  async function askAbout() {
    if (!result || asking) return;
    const asked = result.query;
    if (asked !== query.trim()) return;
    const seq = ++askSeq.current;
    setAnswer(undefined);
    setAskError("");
    setAskLimit("");
    setAskNoKey(false);
    if (!nexusEnabled) {
      setAskNoKey(true);
      return;
    }
    setAsking(true);
    try {
      const text = question.trim();
      const reply = await api<AskReply>(
        "/api/search/ask",
        text ? { query: asked, question: text } : { query: asked },
      );
      if (seq !== askSeq.current) return;
      setAnswer(reply);
    } catch (e) {
      if (seq !== askSeq.current) return;
      const limited = nexusLimit(e);
      if (limited) setAskLimit(limited.message);
      else setAskError((e as Error).message);
    } finally {
      if (seq === askSeq.current) setAsking(false);
    }
  }

  return (
    <section className="search-panel" aria-label="Search past results">
      <div className="search-box">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search past results"
          placeholder="Search closed apps: titles, summaries, answers and rows"
          maxLength={300}
          value={query}
          onChange={(event) => {
            askSeq.current++;
            setQuery(event.target.value);
            setResult(undefined);
            setAsking(false);
            setAnswer(undefined);
            setAskError("");
            setAskLimit("");
            setAskNoKey(false);
          }}
        />
        {searching && (
          <RefreshCw size={15} className="spin" aria-hidden="true" />
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="search-results">
          <p className="search-count" role="status">
            {result.totalHits === 0
              ? "No matching results in closed apps."
              : `${plural(result.totalHits, "hit")} in ${plural(result.apps.length, "app")}${
                  result.truncated
                    ? ` · showing the first ${result.hits.length}`
                    : ""
                }`}
          </p>
          {result.hits.length > 0 && (
            <div className="search-hits">
              {result.hits.map((hit, index) => {
                const display = hitDisplay(hit, result.apps, readableByApp);
                return (
                  <button
                    key={hit.appId + "-" + index}
                    type="button"
                    className="search-hit"
                    onClick={() => open(hit.appId)}
                  >
                    <span className="search-hit-main">
                      <span className="search-hit-title">
                        {hit.appTitle}
                        <span className={"tag search-kind " + hit.kind}>
                          {kindLabels[hit.kind]}
                        </span>
                      </span>
                      {hit.kind === "decision" ? (
                        <>
                          <small>
                            Recorded {date(hit.date)} · {hit.actor} · source
                            version {hit.sourceVersion}
                          </small>
                          <span className="search-hit-text" dir="auto">
                            Approved: {hit.result}
                          </span>
                          <span className="search-hit-text" dir="auto">
                            Reason: {hit.reason}
                          </span>
                          {display.text && (
                            <span
                              className="search-hit-evidence"
                              dir="auto"
                            >
                              Evidence
                              {display.table
                                ? ` (${display.table})`
                                : ""}
                              : {display.text}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <small>
                            Closed {date(hit.date)}
                            {display.table ? " · " + display.table : ""}
                          </small>
                          <span className="search-hit-text" dir="auto">
                            {display.text}
                          </span>
                        </>
                      )}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {result.hits.length > 0 && result.rowsAvailable === 0 && (
            <p className="search-note">No result rows to ask about.</p>
          )}
          {result.hits.length > 0 && result.rowsAvailable > 0 && (
            <form
              className="search-ask"
              onSubmit={(event) => {
                event.preventDefault();
                void askAbout();
              }}
            >
              <label htmlFor="search-ask-question">Ask about these</label>
              <div className="search-ask-row">
                <input
                  id="search-ask-question"
                  value={question}
                  maxLength={300}
                  placeholder="Who has not voted?"
                  onChange={(event) => setQuestion(event.target.value)}
                />
                <button type="submit" className="studio-tool" disabled={asking}>
                  <Sparkles size={15} />
                  {asking ? "Asking…" : "Ask about these"}
                </button>
              </div>
              {askNoKey && (
                <p className="search-note">
                  Ask about these results uses Nexus Auto, which is off on this
                  server. Your search results and question are still here.
                </p>
              )}
              {askLimit && (
                <NexusLimit
                  message={`${withoutKeyStep(askLimit)} Ask about these results uses Nexus Auto only. Your search results and question are still here.`}
                  offer={[]}
                  onPath={() => {}}
                  close={() => setAskLimit("")}
                />
              )}
              {askError && (
                <p className="error" role="alert">
                  {askError}
                </p>
              )}
              {answer && (
                <div className="search-answer">
                  <p>{answer.answer}</p>
                  <small>
                    Apps used: {answer.apps.map((app) => app.title).join(", ")}
                  </small>
                  {answer.capped && (
                    <small>
                      Based on {answer.rows} of {answer.totalRows} rows.
                    </small>
                  )}
                  <small className="search-receipt">
                    {receiptLine(answer.receipt)}
                  </small>
                </div>
              )}
            </form>
          )}
        </div>
      )}
    </section>
  );
}
