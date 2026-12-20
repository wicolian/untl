import { useState, type FormEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { api } from "./api";
import type { Dataset } from "./v2types";

// /api/datasets creates a list. Never remove and recreate a source to edit
// its schema: apps and links refer to the original id.
export function MapFields({
  source,
  onCancel,
  onCreated,
}: {
  source: Dataset;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState(source.name + " copy");
  const [fields, setFields] = useState(source.fields);
  const [field, setField] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = field.trim();
  const duplicate = fields.includes(next);
  const add = () => {
    if (!next || duplicate || fields.length >= 40) return;
    setFields([...fields, next]);
    setField("");
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !fields.length || next) return;
    setBusy(true);
    setError("");
    try {
      const out = await api<Dataset>("/api/datasets", {
        name: name.trim(),
        provider: "json",
        fields,
        key: source.key,
        rows: source.rows.map((r) =>
          Object.fromEntries(fields.map((f) => [f, Object.hasOwn(r, f) ? r[f] : null])),
        ),
      });
      onCreated("list/" + out.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the list.");
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} className="mg-pop-form">
      <strong>Edit fields in a copy</strong>
      <p className="mg-quiet">
        Save a snapshot of {source.rows.length} records. New fields start empty. Apps and links keep
        using the original.
      </p>
      <label className="mg-field">
        <span>New list name</span>
        <input
          autoFocus
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <ul className="mg-properties">
        {fields.map((f) => (
          <li key={f}>
            <code>{f}</code>
            {f === source.key ? (
              <small>Key</small>
            ) : (
              <button
                className="mg-icon"
                type="button"
                aria-label={"Remove " + f}
                onClick={() => setFields(fields.filter((v) => v !== f))}
              >
                <Minus size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mg-inline">
        <input
          aria-label="New field name"
          placeholder="New field name"
          value={field}
          onChange={(e) => setField(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="mg-btn"
          onClick={add}
          disabled={!next || duplicate || fields.length >= 40}
        >
          <Plus size={14} /> Add field
        </button>
      </div>
      {duplicate && <p role="alert">That field is already in the list.</p>}
      {fields.length >= 40 && <p className="mg-quiet">A list can have up to 40 fields.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="mg-pop-btns">
        <button type="button" className="mg-btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className="mg-btn primary" disabled={busy || !!next || !fields.length || !name.trim()}>
          {busy ? "Saving…" : "Save copy"}
        </button>
      </div>
    </form>
  );
}
