import { useEffect, useRef, useState } from "react";
import { ChevronRight, RefreshCw, Search, Sparkles } from "lucide-react";
import { api } from "./api";
import { receiptLine } from "./receipt";
import { NexusLimit, nexusLimit } from "./NexusLimit";
import { plural } from "./plural";
import type { Receipt } from "./v2types";
import "./search.css";

type Hit = {
  kind: "title" | "summary" | "answer" | "row";
  appId: string;
  appTitle: string;
  date: number;
  text: string;
  table?: string;
  question?: string;
};

type SearchReply = {
  query: string;
  hits: Hit[];
  totalHits: number;
  truncated: boolean;
  rowsAvailable: number;
  apps: { id: string; title: string; closedAt: number }[];
};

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
};

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function ResultsSearch({
  open,
  nexusEnabled = false,
  onAddKey,
}: {
  open: (id: string) => void;
  nexusEnabled?: boolean;
  onAddKey?: () => void;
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
              {result.hits.map((hit, index) => (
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
                    <small>
                      Closed {date(hit.date)}
                      {hit.table ? " · " + hit.table : ""}
                    </small>
                    <span className="search-hit-text">{hit.text}</span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              ))}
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
                  Add a model key to ask about these results.{" "}
                  <button type="button" className="u-link" onClick={onAddKey}>
                    Model keys
                  </button>
                </p>
              )}
              {askLimit && (
                <NexusLimit
                  message={askLimit}
                  offer={["keys"]}
                  onPath={() => onAddKey?.()}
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
