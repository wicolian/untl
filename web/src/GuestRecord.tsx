import { useEffect, useState } from "react";
import type { Guest } from "./types";
import { api, ApiError } from "./api";
import { Copy } from "lucide-react";
import "./people2.css";
import { copyText } from "./clipboard";

type RecordSummary = {
  displayName: string;
  role: string;
  job: { title: string; kind: string };
  evidence: { done: number; total: number; completed: boolean };
};

type State =
  | { optIn: false }
  | {
      optIn: true;
      record: RecordSummary;
      recordToken?: string;
      recordLinkShownBefore?: boolean;
    };

export function GuestRecord({
  token,
  guest,
}: {
  token: string;
  guest: Guest;
}) {
  const finished = guest.total > 0 && guest.done >= guest.total;
  const ownServer = guest.ownServer === true;
  const offer = guest.recordOffer;
  const [state, setState] = useState<State | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const base = `/api/guest/${encodeURIComponent(token)}/record`;

  useEffect(() => {
    if (!finished || !ownServer || offer) return;
    api<State>(base)
      .then(setState)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) setHidden(true);
      });
  }, [finished, ownServer, offer, base]);

  const current: State | null = state ?? (offer ? { optIn: false } : null);
  if (!finished || !ownServer || hidden || !current) return null;

  const optIn = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const url = offer
        ? `/api/record-offer/${encodeURIComponent(offer)}`
        : base;
      const next = await api<State>(url, { optIn: true });
      setState(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the record.");
    } finally {
      setBusy(false);
    }
  };

  if (!current.optIn) {
    return (
      <section className="rec" aria-labelledby="rec-title">
        <h2 id="rec-title">Your work record</h2>
        <p>
          Get a private record of your finished work: the job, your role and
          the evidence source. Company data is left out unless the organizer
          allows it. Untl gives you a separate private link, shown once, to
          view, correct, share or delete the record.
        </p>
        <button
          type="button"
          className="gv-btn"
          disabled={busy}
          onClick={() => void optIn()}
        >
          {busy ? "Creating…" : "Get a private work record"}
        </button>
        {error && <p className="rec-error">{error}</p>}
      </section>
    );
  }

  const link = current.recordToken
    ? `${window.location.origin}/record/${current.recordToken}`
    : null;
  const copy = async () => {
    if (!link) return;
    try {
      if (!(await copyText(link))) throw new Error("copy failed");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copy the link from the box yourself.");
    }
  };

  return (
    <section className="rec" aria-labelledby="rec-title">
      <h2 id="rec-title">Your private work record</h2>
      {link ? (
        <>
          <p>
            Your private record link is shown once. Keep it private: it opens
            the page where you can view, correct, share, download or delete
            the record. Untl does not keep a copy of this link.
          </p>
          <div className="rec-share">
            <code>{link}</code>
            <button
              type="button"
              className="gv-btn"
              onClick={() => void copy()}
            >
              <Copy size={14} aria-hidden="true" />
              {copied ? "Copied" : "Copy private link"}
            </button>
            <a className="gv-btn" href={link}>
              Open record
            </a>
          </div>
        </>
      ) : (
        <p>
          Your private work record exists. Open the private link you saved when
          you created it to view, correct, share or delete the record.
        </p>
      )}
      {error && <p className="rec-error">{error}</p>}
    </section>
  );
}
