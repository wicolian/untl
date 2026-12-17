import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { Copy, Download, Link2Off } from "lucide-react";
import "./guest.css";
import "./people2.css";
import { copyText } from "./clipboard";

type RecordData = {
  displayName: string;
  role: string;
  verifiedRole: boolean;
  verificationNote: string;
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
  shareActive: boolean;
  shareExpiresAt: number | null;
  updatedAt: number;
  history: { kind: string; detail: string; createdAt: number }[];
};

function when(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function RecordOwn({ token }: { token: string }) {
  const [record, setRecord] = useState<RecordData | null>(null);
  const [missing, setMissing] = useState<"gone" | "notfound" | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const seeded = useRef(false);
  const base = `/api/record-own/${encodeURIComponent(token)}`;

  const load = useCallback(
    async (seed = false) => {
      try {
        const data = await api<{ record: RecordData }>(base);
        setRecord(data.record);
        if (seed || !seeded.current) {
          setName(data.record.displayName);
          setNote(data.record.note);
          seeded.current = true;
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 410) setMissing("gone");
        else setMissing("notfound");
      }
    },
    [base],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  const act = async (path: string, body: unknown, seed = false) => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{
        record?: RecordData;
        shareToken?: string | null;
        shareExpiresAt?: number | null;
      }>(path, body);
      if (result.shareToken) {
        setShareUrl(
          `${window.location.origin}/r/${result.shareToken}`,
        );
      } else if (path.endsWith("/share")) {
        setShareUrl(null);
      }
      await load(seed);
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    try {
      if (!(await copyText(value))) throw new Error("copy failed");
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setError("Could not copy. Select the text yourself.");
    }
  };

  const exportJson = () => {
    if (!record) return "";
    return JSON.stringify(
      {
        format: "untl-work-record-v1",
        displayName: record.displayName,
        role: record.role,
        verifiedRole: record.verifiedRole,
        verificationNote: record.verificationNote,
        job: record.job,
        evidence: record.evidence,
        items: record.items,
        note: record.note,
        exportedAt: new Date().toISOString(),
      },
      null,
      2,
    );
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

  if (deleted) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <h1>Your record was deleted</h1>
          <p>
            The record, its history, this private link and any share link are
            gone.
          </p>
        </div>
      </main>
    );
  }
  if (missing) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <Link2Off size={20} aria-hidden="true" />
          <h1>This private record link is not available</h1>
          <p>
            {missing === "gone"
              ? "The link has ended."
              : "Check the whole link, or it may have been deleted."}
          </p>
        </div>
      </main>
    );
  }
  if (!record) {
    return (
      <main className="rec-page">
        <div className="rec-card rec-missing">
          <p role="status">Opening your record…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="rec-page">
      <div className="rec-card">
        <p className="rec-kicker">Your private work record</p>
        <h1>{record.displayName}</h1>
        <p className="rec-verify">
          Role and counts come from answers saved in Untl. Untl does not check
          who the person is.
        </p>
        <dl className="rec-grid">
          <dt>Job</dt>
          <dd>{record.job.title}</dd>
          <dt>Role</dt>
          <dd>{record.role}</dd>
          <dt>Evidence source</dt>
          <dd>
            {record.evidence.source}: {record.evidence.done} of{" "}
            {record.evidence.total} answers saved
            {record.evidence.completed ? " · completed" : " · not finished"}
          </dd>
          {record.items && (
            <>
              <dt>Item titles</dt>
              <dd>{record.items.length ? record.items.join(", ") : "None"}</dd>
            </>
          )}
          {record.note && (
            <>
              <dt>Note</dt>
              <dd>{record.note}</dd>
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
            onClick={() =>
              void act(`${base}/correct`, { displayName: name, note }, true)
            }
          >
            Save correction
          </button>
        </div>
        <div className="rec-actions">
          <button
            type="button"
            className="gv-btn"
            disabled={busy}
            onClick={() => void act(`${base}/share`, { share: true })}
          >
            {record.shareActive ? "Create a new share link" : "Create share link"}
          </button>
          {record.shareActive && (
            <button
              type="button"
              className="gv-btn"
              disabled={busy}
              onClick={() => void act(`${base}/share`, { share: false })}
            >
              Stop sharing
            </button>
          )}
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
            onClick={async () => {
              const ok = await act(`${base}/delete`, {});
              if (ok) setDeleted(true);
            }}
          >
            Delete record
          </button>
        </div>
        {record.shareActive && record.shareExpiresAt && (
          <p className="rec-foot">
            Sharing is on until {when(record.shareExpiresAt)}.
            {shareUrl
              ? " The new link is shown below; the previous link stops working."
              : " Create a new share link if you need the address again."}
          </p>
        )}
        {shareUrl && (
          <div className="rec-share">
            <span>Anyone with this link can read this record until it ends:</span>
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
        {record.history.length > 1 && (
          <ul className="rec-history" aria-label="Record history">
            {record.history.map((h, i) => (
              <li key={i}>
                <span>{h.kind === "opt-in" ? "Created" : "Correction"}</span>{" "}
                {h.detail}
              </li>
            ))}
          </ul>
        )}
        {error && <p className="rec-error">{error}</p>}
      </div>
    </main>
  );
}
