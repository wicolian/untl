import { useCallback, useEffect, useState } from "react";
import type { Run } from "./types";
import { api, ApiError } from "./api";
import { Copy, Trash2 } from "lucide-react";
import "./limited.css";
import { parseLocalInput } from "./time";
import { copyText } from "./clipboard";

type Access = {
  id: string;
  person: string;
  purpose: string;
  fields: string[];
  expiresAt: number;
  createdAt: number;
  expired: boolean;
};

const LABELS: Record<string, string> = {
  title: "Item title",
  team: "Team",
  detail: "Detail",
  rank: "Rank",
  complete: "Complete",
};

function when(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function LimitedAccess({ run }: { run: Run }) {
  const [items, setItems] = useState<Access[]>([]);
  const [person, setPerson] = useState("");
  const [purpose, setPurpose] = useState("");
  const [fields, setFields] = useState<string[]>(["title", "rank"]);
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ items: Access[] }>(
        `/api/runs/${run.id}/limited`,
      );
      setItems(data.items);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setHidden(true);
        return;
      }
      setError(e instanceof Error ? e.message : "Could not load access links.");
    }
  }, [run.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (hidden) return null;

  const toggle = (field: string) =>
    setFields((prev) =>
      prev.includes(field)
        ? prev.filter((f) => f !== field)
        : [...prev, field],
    );

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setLink(null);
    try {
      const expiresAt = parseLocalInput(until);
      if (!Number.isFinite(expiresAt))
        throw new Error("Choose an end date and time.");
      const made = await api<{ token: string }>(
        `/api/runs/${run.id}/limited`,
        { person, purpose, fields, expiresAt },
      );
      setLink(`${window.location.origin}/l/${made.token}`);
      setPerson("");
      setPurpose("");
      setUntil("");
      setCopied(false);
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create the link.",
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/runs/${run.id}/limited/${id}/delete`, {});
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete it.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      if (!(await copyText(link))) throw new Error("copy failed");
      setCopied(true);
    } catch {
      setError("Copy the link from the box above.");
    }
  };

  return (
    <section className="lim-panel" aria-labelledby="lim-title">
      <div className="lim-head">
        <h2 id="lim-title">Time-limited access</h2>
        <p>
          Share chosen fields with a named supplier or auditor until an end
          date. The link opens a read-only page. Deleting it removes the record
          and the link at once. A link also stops working when the run closes.
          The record stays in this workspace's database.
        </p>
      </div>
      <form className="lim-form" onSubmit={create}>
        <label className="lim-field">
          <span>Person</span>
          <input
            type="text"
            value={person}
            maxLength={120}
            onChange={(e) => setPerson(e.target.value)}
            placeholder="Name and company"
            required
          />
        </label>
        <label className="lim-field">
          <span>Purpose</span>
          <input
            type="text"
            value={purpose}
            maxLength={300}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="Why they need this"
            required
          />
        </label>
        <label className="lim-field">
          <span>End date</span>
          <input
            type="datetime-local"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            required
          />
        </label>
        <fieldset className="lim-fields">
          <legend>Fields to share</legend>
          {Object.entries(LABELS).map(([key, label]) => (
            <label key={key} className="lim-check">
              <input
                type="checkbox"
                checked={fields.includes(key)}
                onChange={() => toggle(key)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <div className="lim-actions">
          <button
            type="submit"
            className="rm-btn rm-btn-primary rm-btn-sm"
            disabled={busy || fields.length === 0}
          >
            {busy ? "Saving…" : "Create access link"}
          </button>
          {error && (
            <span className="lim-error" role="alert">
              {error}
            </span>
          )}
        </div>
      </form>
      {link && (
        <div className="lim-link" role="status">
          <span className="lim-link-label">
            Link for {items[0]?.person || "the recipient"}, shown once:
          </span>
          <code>{link}</code>
          <button
            type="button"
            className="rm-btn rm-btn-sm"
            onClick={() => void copy()}
          >
            <Copy size={14} aria-hidden="true" />
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      )}
      {items.length > 0 && (
        <ul className="lim-list">
          {items.map((a) => (
            <li key={a.id} className="lim-row">
              <div className="lim-row-main">
                <strong>{a.person}</strong>
                <span className="lim-purpose">{a.purpose}</span>
                <span className="lim-meta">
                  {a.fields.map((f) => LABELS[f] || f).join(", ")} · until{" "}
                  {when(a.expiresAt)}
                  {a.expired && <span className="lim-pill">Ended</span>}
                </span>
              </div>
              <button
                type="button"
                className="rm-btn rm-btn-sm rm-btn-ghost"
                onClick={() => void remove(a.id)}
                disabled={busy}
                aria-label={`Delete access for ${a.person}`}
              >
                <Trash2 size={14} aria-hidden="true" />
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
