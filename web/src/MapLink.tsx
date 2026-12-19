import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  KeyRound,
  Link2,
  Plus,
  Trash,
  X,
} from "lucide-react";
import { api } from "./api";
import { closeDialog, openDialog } from "./dialog";
import { addLink, bestLink, isLinked, linkTargets, matchLine, removeLink } from "./links";
import { Button } from "@/components/ui/button";
import type { ContextData, Edge } from "./v2types";
import { track } from "./analytics";

/**
 * Link one connected list to another, right from the business map. It reads
 * the lists from /api/context and writes through the same owner-only edges API
 * and the same rules as the Connections page (see links.ts).
 */
export default function MapLink({
  fromId,
  edgeId,
  onClose,
  onChanged,
  onAddData,
}: {
  /** The list the owner started from (a dataset id, without "list/"). */
  fromId: string;
  /** Set when the owner opened the dialog by choosing a line on the canvas. */
  edgeId?: string;
  onClose: () => void;
  /** Reload the map. `fresh` is the id of a link just made. */
  onChanged: (fresh?: string) => void;
  onAddData?: () => void;
}) {
  const uid = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [ctx, setCtx] = useState<ContextData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(edgeId ?? "");
  const [status, setStatus] = useState("");

  const [from, setFrom] = useState(fromId);
  const [fromField, setFromField] = useState("");
  const [to, setTo] = useState("");
  const [label, setLabel] = useState("");

  const load = useCallback(() => {
    setLoadError("");
    return api<ContextData>("/api/context")
      .then(setCtx)
      .catch((e: Error) => setLoadError(e.message));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) openDialog(d);
    return () => {
      if (d?.open) closeDialog(d);
    };
  }, []);

  const datasets = ctx?.datasets ?? [];
  const edges = ctx?.edges ?? [];
  const byId = useMemo(() => new Map(datasets.map((d) => [d.id, d])), [datasets]);
  const start = byId.get(fromId);
  const a = byId.get(from);
  const b = byId.get(to);
  const toField = linkTargets(b)[0] ?? "";
  const mine = edges.filter((e) => e.fromId === fromId || e.toId === fromId);
  const others = datasets.filter((d) => d.id !== from);
  const dupe = !!a && !!b && !!fromField && !!toField &&
    isLinked(edges, { fromId: from, fromField, toId: to, toField });
  // A blank meaning falls back to the hint shown in the field.
  const meaning = label.trim() || (a && b ? `${a.name} belongs to ${b.name}` : "");
  const ready = !!a && !!b && !!fromField && !!toField && meaning !== "" && !dupe;
  // Open ready to go: when one field clearly points to another list's key,
  // choose it, so the happy path is one click on Add link.
  const guessed = useRef(false);
  useEffect(() => {
    if (!ctx || edgeId || guessed.current) return;
    guessed.current = true;
    const guess = bestLink(byId.get(fromId), ctx.datasets, ctx.edges);
    if (!guess) return;
    setFromField(guess.fromField);
    setTo(guess.toId);
  }, [ctx, edgeId, byId, fromId]);

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!ready || busy) return;
    setBusy("add");
    setError("");
    try {
      const made = await addLink({
        fromId: from,
        fromField,
        toId: to,
        toField,
        label: meaning,
      });
      track("list_linked");
      onChanged(made.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the link.");
    } finally {
      setBusy("");
    }
  }

  async function remove(e: Edge) {
    setBusy("rm:" + e.id);
    setError("");
    try {
      await removeLink(e.id);
      onChanged();
      // Opened from a line on the canvas: that line was the whole job.
      if (edgeId) return onClose();
      await load();
      setConfirm("");
      setStatus("Link removed. Both lists stay.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the link.");
    } finally {
      setBusy("");
    }
  }

  const name = (id: string) => byId.get(id)?.name ?? "a list";
  const title = start ? `Link ${start.name}` : "Link a list";

  return (
    <dialog
      ref={ref}
      className="u-dialog ml"
      aria-labelledby={`${uid}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <button className="u-icon u-close" aria-label="Close" onClick={onClose}>
        <X size={18} />
      </button>
      <h2 id={`${uid}-title`}>{title}</h2>
      <p className="ml-lede">
        Point a field in one list to one record in another. Every app that
        reads both lists gets the link.
      </p>

      {loadError ? (
        <div className="error" role="alert">
          {loadError}
          <button className="u-link" onClick={load}>
            Try again
          </button>
        </div>
      ) : !ctx ? (
        <p className="ml-quiet" aria-busy="true">
          Opening your lists…
        </p>
      ) : !start ? (
        <p className="ml-quiet">This list is no longer connected.</p>
      ) : (
        <>
          {mine.length > 0 && (
            <section className="ml-section" aria-labelledby={`${uid}-now`}>
              <h3 id={`${uid}-now`}>Links now</h3>
              <ul className="ml-edges">
                {mine.map((e) => {
                  const f = byId.get(e.fromId);
                  const t = byId.get(e.toId);
                  const asking = confirm === e.id;
                  return (
                    <li key={e.id} className={asking ? "asking" : ""}>
                      <div className="ml-edge">
                        <Link2 size={14} className="ml-icon" />
                        <span className="ml-path">
                          <code>
                            {name(e.fromId)}.{e.fromField}
                          </code>
                          <ArrowRight size={12} aria-label="points to" />
                          <code>
                            {name(e.toId)}.{e.toField}
                          </code>
                        </span>
                        <span className="ml-meaning">{e.label}</span>
                        {f && t && (
                          <span className="ml-quiet">
                            {matchLine(f, e.fromField, t, e.toField)}
                          </span>
                        )}
                        {!asking && (
                          <button
                            className="u-icon"
                            aria-label={`Remove link ${name(e.fromId)}.${e.fromField} to ${name(e.toId)}`}
                            onClick={() => setConfirm(e.id)}
                          >
                            <Trash size={15} />
                          </button>
                        )}
                      </div>
                      {asking && (
                        <div className="ml-confirm" role="group" aria-label="Remove this link">
                          <p>
                            Apps will no longer know that {name(e.fromId)}{" "}
                            {e.label || "links to"} {name(e.toId)}. Both lists
                            stay.
                          </p>
                          <div>
                            <button
                              className="ml-btn"
                              onClick={() => setConfirm("")}
                              disabled={!!busy}
                              autoFocus
                            >
                              Keep
                            </button>
                            <button
                              className="ml-danger"
                              onClick={() => remove(e)}
                              disabled={!!busy}
                            >
                              {busy === "rm:" + e.id ? "Removing…" : "Remove link"}
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {edgeId ? null : datasets.length < 2 ? (
            <div className="ml-empty">
              <p>
                <strong>No other connected list to link to yet.</strong> Add a
                second list, such as Orders, then link it to {start.name} here.
              </p>
              {onAddData && (
                <button className="ml-btn" onClick={onAddData}>
                  <Plus size={14} />
                  Add a list
                </button>
              )}
            </div>
          ) : (
            <form className="ml-section ml-form" onSubmit={submit}>
              <h3>New link</h3>
              <div className="ml-grid">
                <label className="ml-field">
                  <span>Records in</span>
                  <select
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value);
                      setFromField("");
                      if (e.target.value === to) setTo("");
                    }}
                  >
                    {datasets.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ml-field">
                  <span>use the field</span>
                  <select
                    value={fromField}
                    onChange={(e) => setFromField(e.target.value)}
                  >
                    <option value="">Choose a field</option>
                    {a?.fields.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="u-icon ml-swap"
                  aria-label="Swap the two lists"
                  title="Swap the two lists"
                  disabled={!to}
                  onClick={() => {
                    setFrom(to);
                    setTo(from);
                    setFromField("");
                  }}
                >
                  <ArrowLeftRight size={15} />
                </button>
                <label className="ml-field">
                  <span>to point to one record in</span>
                  <select value={to} onChange={(e) => setTo(e.target.value)}>
                    <option value="">Choose a list</option>
                    {others.map((d) => (
                      <option key={d.id} value={d.id} disabled={!d.key}>
                        {d.name}
                        {d.key ? "" : " (no key)"}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ml-field">
                  <span>by its key</span>
                  <p className="ml-key" aria-live="polite">
                    {toField ? (
                      <>
                        <KeyRound size={13} />
                        <code>{toField}</code>
                      </>
                    ) : (
                      <span className="ml-quiet">Choose a list first</span>
                    )}
                  </p>
                </div>
              </div>
              <label className="ml-field" htmlFor={`${uid}-label`}>
                <span>What the link means</span>
                <small id={`${uid}-meaning`} className="ml-quiet">
                  Optional. Leave it blank to use the hint.
                </small>
                <input
                  id={`${uid}-label`}
                  value={label}
                  maxLength={60}
                  placeholder={a && b ? `${a.name} belongs to ${b.name}` : "For example, placed by"}
                  aria-describedby={`${uid}-meaning`}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <div className="ml-foot" aria-live="polite">
                {others.length > 0 && others.every((d) => !d.key) ? (
                  <p className="ml-warn">
                    <AlertTriangle size={14} />
                    No other list has a unique key, so nothing can point to it.
                    Add the list again with a key.
                  </p>
                ) : dupe ? (
                  <p className="ml-warn">
                    <AlertTriangle size={14} />
                    This link already exists.
                  </p>
                ) : a && b && fromField && toField ? (
                  <p className="ml-quiet">
                    {matchLine(a, fromField, b, toField)}: records in {a.name}{" "}
                    whose {fromField} is found in {b.name}.{toField}.
                  </p>
                ) : (
                  <p className="ml-quiet">
                    Choose a field and the list it points to.
                  </p>
                )}
                <Button type="submit" disabled={!ready || !!busy}>
                  {busy === "add" ? "Linking…" : "Add link"}
                </Button>
              </div>
            </form>
          )}
          {error && (
            <p className="ml-warn" role="alert">
              <AlertTriangle size={14} />
              {error}
            </p>
          )}
          <p className="ml-status" role="status">
            {status}
          </p>
        </>
      )}
    </dialog>
  );
}

