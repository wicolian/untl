import { Select } from "@/ui/Select";
import { useEffect, useState } from "react";
import type { Guest } from "./types";
import { api, ApiError } from "./api";
import "./people2.css";

type Candidate = { id: string; title: string; team: string };
type HistoryRow = {
  id: number;
  inputId: number;
  kind: string;
  itemId: string | null;
  confidence: string;
  text: string;
  createdAt: number;
};
type Read = {
  inputId: number;
  original: string;
  read: { itemId: string | null; title: string; confidence: string };
};

const CONFIDENCE: Record<string, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

export function GuestForward({
  token,
  guest,
  onGuest,
}: {
  token: string;
  guest: Guest;
  onGuest: (g: Guest) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [text, setText] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [read, setRead] = useState<Read | null>(null);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const base = `/api/guest/${encodeURIComponent(token)}/forward`;

  useEffect(() => {
    if (guest.ownServer !== true) return;
    let live = true;
    api<{ candidates: Candidate[]; history: HistoryRow[] }>(base)
      .then((data) => {
        if (!live) return;
        setCandidates(data.candidates);
        setHistory(data.history);
      })
      .catch((e: unknown) => {
        if (live && e instanceof ApiError && e.status === 404) setHidden(true);
      });
    return () => {
      live = false;
    };
  }, [base]);

  const paste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api<{
        inputId: number;
        original: string;
        read: Read["read"];
        candidates: Candidate[];
        history: HistoryRow[];
      }>(base, { consent, text });
      setRead({ inputId: next.inputId, original: next.original, read: next.read });
      setChosen(next.read.itemId ?? next.candidates[0]?.id ?? "");
      setCandidates(next.candidates);
      setHistory(next.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the message.");
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!read || !chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api<{
        guest: Guest;
        candidates: Candidate[];
        history: HistoryRow[];
      }>(`${base}/${read.inputId}/confirm`, { itemId: chosen });
      setCandidates(next.candidates);
      setHistory(next.history);
      setRead(null);
      setText("");
      setChosen("");
      setConsent(false);
      onGuest(next.guest);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save that check-in.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (guest.ownServer !== true || hidden) return null;

  return (
    <section className="fwd" aria-labelledby="fwd-title">
      <h2 id="fwd-title">Forwarded message</h2>
      <p className="fwd-hint">
        Paste a message someone forwarded to you. Untl reads a candidate by a
        simple text match, not a model, and you confirm or correct it before
        anyone is checked in. The original and each correction stay in the
        history.
      </p>
      <form className="fwd-form" onSubmit={paste}>
        <label className="fwd-consent">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          I agree to let Untl read this message on this page. It is not sent to
          a model or anywhere else.
        </label>
        <textarea
          value={text}
          maxLength={2000}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste the forwarded message"
          aria-label="Forwarded message"
          disabled={!consent || busy}
        />
        <button
          type="submit"
          className="gv-btn is-primary"
          disabled={!consent || !text.trim() || busy}
        >
          {busy && !read ? "Reading…" : "Read message"}
        </button>
      </form>
      {error && (
        <p className="fwd-error" role="alert">
          {error}
        </p>
      )}
      {read && (
        <div className="fwd-read">
          <p className="fwd-kicker">What Untl read</p>
          {read.read.itemId ? (
            <p>
              <strong>{read.read.title}</strong> · How sure:{" "}
              <strong>{CONFIDENCE[read.read.confidence] || read.read.confidence}</strong>
            </p>
          ) : (
            <p>
              No match found. How sure:{" "}
              <strong>Low</strong>
            </p>
          )}
          <label className="fwd-pick">
            <span>Confirm or correct the match</span>
            <Select
              value={chosen}
              onValueChange={(nextValue) => setChosen(nextValue)}
            >
              <option value="">Choose a person</option>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.team ? ` · ${c.team}` : ""}
                </option>
              ))}
            </Select>
          </label>
          <button
            type="button"
            className="gv-btn is-primary"
            disabled={!chosen || busy}
            onClick={() => void confirm()}
          >
            {busy ? "Saving…" : "Confirm and check in"}
          </button>
        </div>
      )}
      {history.length > 0 && (
        <ul className="fwd-history" aria-label="Message history">
          {history.map((row) => (
            <li key={row.id} className={`fwd-row is-${row.kind}`}>
              <span className="fwd-kind">
                {row.kind === "original"
                  ? "Original message"
                  : row.kind === "correction"
                    ? "Corrected to"
                    : "Confirmed as"}
              </span>
              <span className="fwd-text">{row.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
