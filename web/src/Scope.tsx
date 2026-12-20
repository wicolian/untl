import { plural } from "./plural";
import { useMemo, useState } from "react";
import {
  Database,
  Link2,
  KeyRound,
  Plus,
  CheckSquare,
  Square,
  ChevronRight,
  ChevronDown,
  Users,
  Eye,
} from "lucide-react";
import type { ContextData, Selection } from "./v2types";
import MapLink from "./MapLink";
import "./studio.css";

const PROVIDERS: Record<string, string> = {
  genie: "Databricks Genie",
  sheets: "Google Sheets",
  snowflake: "Snowflake",
  product: "Product view",
  csv: "CSV file",
  json: "JSON file",
  result: "Previous app",
};

const MAX = 8;

export default function Scope({
  context,
  value,
  onChange,
  onConnect,
  onRelink,
}: {
  context: ContextData;
  value: Selection[];
  onChange: (v: Selection[]) => void;
  onConnect: () => void;
  /** Reload the map after a link between two sources changes. */
  onRelink?: () => Promise<void> | void;
}) {
  const [open, setOpen] = useState<string | null>(value[0]?.id ?? null);
  const [linking, setLinking] = useState(false);
  const [linkNote, setLinkNote] = useState("");

  const byName = useMemo(() => {
    const m: Record<string, (typeof context.datasets)[number]> = {};
    for (const d of context.datasets) m[d.id] = d;
    return m;
  }, [context.datasets]);

  const picked = useMemo(() => {
    const m: Record<string, Selection> = {};
    for (const s of value) m[s.id] = s;
    return m;
  }, [value]);

  const toggle = (name: string) => {
    const d = byName[name];
    if (!d) return;
    if (picked[name]) {
      onChange(value.filter((s) => s.id !== name));
      if (open === name) setOpen(null);
    } else if (value.length < MAX) {
      onChange([...value, { id: name, fields: [] }]);
      setOpen(name);
    }
  };

  const setFields = (name: string, fields: string[]) => {
    onChange(value.map((s) => (s.id === name ? { ...s, fields } : s)));
  };

  const toggleField = (name: string, field: string) => {
    const cur = picked[name]?.fields ?? [];
    setFields(
      name,
      cur.includes(field) ? cur.filter((f) => f !== field) : [...cur, field],
    );
  };

  const isLinked = (e: (typeof context.edges)[number]) =>
    !!(
      picked[e.fromId]?.fields.includes(e.fromField) &&
      picked[e.toId]?.fields.includes(e.toField)
    );
  const missingSide = (e: (typeof context.edges)[number]) => !isLinked(e);
  const addKeys = (e: (typeof context.edges)[number]) => {
    onChange(
      value.map((s) => {
        const fields = new Set(s.fields);
        if (s.id === e.fromId) fields.add(e.fromField);
        if (s.id === e.toId) fields.add(e.toField);
        return { ...s, fields: [...fields] };
      }),
    );
  };
  if (!context.datasets.length) {
    return (
      <div className="scope-empty">
        <Database size={20} className="scope-empty-icon" />
        <p className="scope-empty-copy">
          Add a source or keep building without data.
        </p>
        <button type="button" className="scope-empty-btn" onClick={onConnect}>
          <Plus size={14} /> Add a connection
        </button>
      </div>
    );
  }

  return (
    <div className="scope-root">
      <p className="scope-hint">
        Choose fields from up to {MAX} sources. All app viewers can read the
        fields you select.
      </p>
      <ul className="scope-list">
        {context.datasets.map((d) => {
          const sel = picked[d.id];
          return (
            <li
              key={d.name}
              className={sel ? "scope-item scope-item-on" : "scope-item"}
            >
              <div className="scope-row">
                <button
                  type="button"
                  className="scope-check"
                  aria-label={"Include " + d.name}
                  aria-pressed={!!sel}
                  onClick={() => toggle(d.id)}
                  disabled={!sel && value.length >= MAX}
                  title={sel ? "Exclude dataset" : "Include dataset"}
                >
                  {sel ? <CheckSquare size={16} /> : <Square size={16} />}
                </button>
                <button
                  type="button"
                  className="scope-name"
                  aria-expanded={open === d.id}
                  onClick={() =>
                    sel ? setOpen(open === d.id ? null : d.id) : toggle(d.id)
                  }
                >
                  <span className="scope-title">{d.name}</span>
                  <span className="scope-meta">
                    <span className="scope-provider">
                      {PROVIDERS[d.provider] ?? d.provider}
                    </span>
                    <span className="scope-count">
                      {plural(d.rows.length, "row")}
                    </span>
                  </span>
                  {d.description && (
                    <span className="scope-desc">{d.description}</span>
                  )}
                </button>
                <button
                  type="button"
                  className="scope-caret"
                  aria-label="Toggle fields"
                  onClick={() =>
                    sel ? setOpen(open === d.id ? null : d.id) : toggle(d.id)
                  }
                >
                  {open === d.id ? (
                    <ChevronDown size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
              </div>
              {sel && open === d.id && (
                <div className="scope-fields">
                  <div className="scope-fieldbar">
                    <span className="scope-fieldcount">
                      {sel.fields.length} of {plural(d.fields.length, "field")}
                    </span>
                    <button
                      type="button"
                      className="scope-mini"
                      onClick={() => setFields(d.id, d.fields)}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="scope-mini"
                      onClick={() => setFields(d.id, [])}
                    >
                      Clear
                    </button>
                  </div>
                  <ul className="scope-fieldlist">
                    {d.fields.map((f) => (
                      <li key={f}>
                        <button
                          type="button"
                          className={
                            sel.fields.includes(f)
                              ? "scope-field scope-field-on"
                              : "scope-field"
                          }
                          aria-pressed={sel.fields.includes(f)}
                          onClick={() => toggleField(d.id, f)}
                        >
                          {sel.fields.includes(f) ? (
                            <CheckSquare size={14} />
                          ) : (
                            <Square size={14} />
                          )}
                          {f}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {(context.edges.length > 0 || (context.datasets.length >= 2 && onRelink)) && (
        <div className="scope-links">
          <h4 className="scope-links-title">
            <Link2 size={14} /> Relationships
          </h4>
          {context.edges.length === 0 && (
            <p className="scope-hint">
              No links yet. Link two sources so apps can join their records.
            </p>
          )}
          {context.edges.length > 0 && (
          <ul className="scope-linklist">
            {context.edges.map((e) => {
              const both = picked[e.fromId] && picked[e.toId];
              return (
                <li
                  key={e.id}
                  className={both ? "scope-link" : "scope-link scope-link-off"}
                >
                  <span className="scope-link-copy">
                    {byName[e.fromId]?.name}.{e.fromField} →{" "}
                    {byName[e.toId]?.name}.{e.toField} ({e.label})
                  </span>
                  {both && isLinked(e) && (
                    <span className="scope-link-ok">
                      <CheckSquare size={13} /> included
                    </span>
                  )}
                  {both && missingSide(e) && (
                    <button
                      type="button"
                      className="scope-link-add"
                      onClick={() => addKeys(e)}
                    >
                      <KeyRound size={13} /> Include keys on both sides
                    </button>
                  )}
                  {!both && (
                    <span className="scope-link-dim">Select both sources</span>
                  )}
                </li>
              );
            })}
          </ul>
          )}
          {context.datasets.length >= 2 && onRelink && (
            <button
              type="button"
              className="scope-link-add"
              onClick={() => {
                setLinkNote("");
                setLinking(true);
              }}
            >
              <Plus size={13} /> Link two sources
            </button>
          )}
          {linkNote && (
            <p className="scope-hint" role="status">
              {linkNote}
            </p>
          )}
        </div>
      )}
      {linking && context.datasets[0] && (
        <MapLink
          fromId={context.datasets[0].id}
          onClose={() => setLinking(false)}
          onChanged={async (made) => {
            await onRelink?.();
            if (made) {
              setLinking(false);
              setLinkNote("Link added. Both sources are linked on the map.");
            } else {
              setLinkNote("Link removed. Both sources stay.");
            }
          }}
        />
      )}
      <p className="scope-privacy">
        <Users size={13} /> The model sees names, descriptions, selected field
        labels, counts and relationships.
        <Eye size={13} /> Rows stay out of the prompt. Include only data you can
        share.
      </p>
    </div>
  );
}
