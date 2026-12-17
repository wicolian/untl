import { useCallback, useEffect, useRef, useState } from "react";
import type { Guest } from "./types";
import { api } from "./api";
import { Copy, Download } from "lucide-react";
import "./people2.css";

type RecordData = {
  displayName: string;
  role: string;
  verifiedRole: boolean;
  job: { title: string; kind: string };
  evidence: {
    source: string;
    done: number;
    total: number;
    completed: boolean;
    completedAt: number | null;
  };
  items: string[] | null;
  note: string;
  shareToken: string | null;
  updatedAt: number;
  history: { kind: string; detail: string; createdAt: number }[];
};

type State = { optIn: false } | { optIn: true; record: RecordData };

export function GuestRecord({
  token,
  guest,
}: {
  token: string;
  guest: Guest;
}) {
  const finished = guest.total > 0 && guest.done >= guest.total;
  const [state, setState] = useState<State | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const seeded = useRef(false);
  const base = `/api/guest/${encodeURIComponent(token)}/record`;

  const load = useCallback(
    async (seed = false) => {
      try {
        const data = await api<State>(base);
        setState(data);
        if (data.optIn) {
          if (seed || !seeded.current) {
            setName(data.record.displayName);
            setNote(data.record.note);
            seeded.current = true;
          }
        } else {
          seeded.current = false;
        }
      } catch {
        setState(null);
      }
    },
    [base],
  );

  useEffect(() => {
    if (finished) void load(true);
  }, [finished, load]);

  if (!finished || !state) return null;

  const act = async (path: string, body: unknown) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(path, body);
      const reseed =
        path.endsWith("/correct") ||
        path.endsWith("/record") ||
        path.endsWith("/delete");
      await load(reseed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  };

  if (!state.optIn) {
    return (
      <section className="rec" aria-labelledby="rec-title">
        <h2 id="rec-title">Your work record</h2>
        <p>
          Get a private record of your finished work: the job, your verified
          role and the evidence source. Company data is left out unless the
          organizer allows it. You control sharing, corrections and deletion.
        </p>
        <button
          type="button"
          className="gv-btn"
          disabled={busy}
          onClick={() => void act(base, { optIn: true })}
        >
          {busy ? "Creating…" : "Get a private work record"}
        </button>
        {error && <p className="rec-error">{error}</p>}
      </section>
    );
  }

  const rec = state.record;
  const shareUrl = rec.shareToken
    ? `${window.location.origin}/r/${rec.shareToken}`
    : null;
  const exportJson = () => {
    const payload = {
      format: "untl-work-record-v1",
      displayName: rec.displayName,
      role: rec.role,
      verifiedRole: rec.verifiedRole,
      job: rec.job,
      evidence: rec.evidence,
      items: rec.items,
      note: rec.note,
      exportedAt: new Date().toISOString(),
    };
    return JSON.stringify(payload, null, 2);
  };
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setError("Could not copy. Select the text yourself.");
    }
  };
  const download = () => {
    const blob = new Blob([exportJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "untl-work-record.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rec" aria-labelledby="rec-title">
      <h2 id="rec-title">Your private work record</h2>
      <dl className="rec-grid">
        <dt>Job</dt>
        <dd>{rec.job.title}</dd>
        <dt>Role</dt>
        <dd>
          {rec.role}
          {rec.verifiedRole && <span className="rec-pill">Verified by Untl</span>}
        </dd>
        <dt>Evidence source</dt>
        <dd>
          {rec.evidence.source}: {rec.evidence.done} of {rec.evidence.total}{" "}
          answers saved
          {rec.evidence.completed ? " · completed" : " · not finished"}
        </dd>
        {rec.items && (
          <>
            <dt>Item titles</dt>
            <dd>{rec.items.length ? rec.items.join(", ") : "None"}</dd>
          </>
        )}
        {rec.note && (
          <>
            <dt>Note</dt>
            <dd>{rec.note}</dd>
          </>
        )}
      </dl>
      <div className="rec-correct">
        <label>
          <span>Your name on the record</span>
          <input
            type="text"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          <span>Note (optional)</span>
          <input
            type="text"
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="gv-btn"
          disabled={busy}
          onClick={() => void act(`${base}/correct`, { displayName: name, note })}
        >
          Save correction
        </button>
      </div>
      <div className="rec-actions">
        <button
          type="button"
          className="gv-btn"
          disabled={busy}
          onClick={() => void act(`${base}/share`, { share: !rec.shareToken })}
        >
          {rec.shareToken ? "Stop sharing" : "Create share link"}
        </button>
        <button
          type="button"
          className="gv-btn"
          onClick={() => void copy(exportJson(), "json")}
        >
          <Copy size={14} aria-hidden="true" />
          {copied === "json" ? "Copied" : "Copy JSON"}
        </button>
        <button type="button" className="gv-btn" onClick={download}>
          <Download size={14} aria-hidden="true" />
          Download JSON
        </button>
        <button
          type="button"
          className="gv-btn rec-danger"
          disabled={busy}
          onClick={() => void act(`${base}/delete`, {})}
        >
          Delete record
        </button>
      </div>
      {shareUrl && (
        <div className="rec-share">
          <span>Anyone with this link can read this record:</span>
          <code>{shareUrl}</code>
          <button
            type="button"
            className="gv-btn"
            onClick={() => void copy(shareUrl, "link")}
          >
            {copied === "link" ? "Copied" : "Copy link"}
          </button>
        </div>
      )}
      {rec.history.length > 1 && (
        <ul className="rec-history" aria-label="Record history">
          {rec.history.map((h, i) => (
            <li key={i}>
              <span>{h.kind === "opt-in" ? "Created" : "Correction"}</span>{" "}
              {h.detail}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="rec-error">{error}</p>}
    </section>
  );
}
