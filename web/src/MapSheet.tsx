import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { BusinessMapData } from "./BusinessMap";
import type { ContextData, DataRow } from "./v2types";
import { api } from "./api";
import { closeDialog, openDialog } from "./dialog";

type MapObject = BusinessMapData["objects"][number];

export function MapSheet({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const dismiss = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) onClose();
    else setClosing(true);
  };
  useLayoutEffect(() => {
    if (closing && !ref.current?.getAnimations().length) onClose();
  }, [closing, onClose]);
  useLayoutEffect(() => {
    const el = ref.current;
    openDialog(el);
    return () => closeDialog(el);
  }, []);
  return (
    <dialog
      ref={ref}
      className="bm-sheet"
      aria-label={title}
      data-closing={closing}
      onAnimationEnd={(e) => {
        if (e.target === ref.current && e.animationName === "map-close") onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onClick={(e) => {
        if (e.target === ref.current) dismiss();
      }}
    >
      <div className="bm-sheet-inner">
        <header>
          <h2>{title}</h2>
          <button className="mg-icon" aria-label="Close sheet" onClick={dismiss}>
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

// Only request rows through an existing owner endpoint. A shared object can
// expose a different subset of fields through each app that declares it.
export function MapRecords({ object, apps }: { object: MapObject; apps: BusinessMapData["apps"] }) {
  const app = apps.find((a) => a.id === object.app);
  const sources =
    object.kind === "table" && app?.appId
      ? [{ appId: app.appId, table: object.name, app: app.id }]
      : (object.usedBy ?? []).filter((u) => u.mode !== "none" && u.open);
  const [index, setIndex] = useState(0);
  const source = sources[index];
  // The live table route closes with the link. Only the owner outcome
  // retains app-owned rows. Shared objects still require a live grant.
  const archived = object.kind === "table" && app?.status === "closed";
  const path = source && "/api/apps/" + encodeURIComponent(source.appId) +
    (archived ? "/outcome" : "/tables/" + encodeURIComponent(source.table));
  const [rows, setRows] = useState<DataRow[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const list = object.kind === "list";
  useEffect(() => {
    let alive = true;
    setRows(null);
    setError("");
    if (!list && !path) return;
    const load = list
      ? api<ContextData>("/api/context").then((c) => {
          const ds = c.datasets.find((d) => "list/" + d.id === object.id);
          if (!ds) throw new Error("This list is no longer available.");
          return ds.rows;
        })
      : archived
        ? api<{ tables: { name: string; rows: DataRow[] }[] }>(path!).then((result) => {
            const table = result.tables.find((t) => t.name === object.name);
            if (!table) throw new Error("This table is not in the saved results.");
            return table.rows;
          })
        : api<{ rows: DataRow[] }>(path!).then((r) => r.rows);
    load
      .then((result) => {
        if (alive) setRows(result);
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [object.id, object.name, archived, list, path, attempt]);

  if (!list && !path)
    return (
      <p className="mg-quiet">
        {object.records === 0
          ? "No records yet."
          : "No live app has access to these records. Check the apps and permissions for this object."}
      </p>
    );
  const fields = [...new Set([...(list ? [] : ["id"]), ...object.fields.map((f) => f.name)])].filter(
    (f) => list || rows?.some((row) => Object.hasOwn(row, f)),
  );
  const filtered = rows?.filter((r) =>
    fields.some((f) =>
      String(r[f] ?? "")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ),
  );
  return (
    <div className="bm-records">
      {object.kind === "object" && (
        <label className="mg-field">
          <span>Rows and fields visible through</span>
          <select
            value={index}
            onChange={(e) => {
              setRows(null);
              setIndex(Number(e.target.value));
            }}
          >
            {sources.map((s, i) => (
              <option key={i} value={i}>
                {apps.find((a) => a.id === s.app)?.title ?? "App"} / {s.table}
              </option>
            ))}
          </select>
        </label>
      )}
      {error ? (
        <p role="alert">
          {error}{" "}
          <button className="u-link" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </button>
        </p>
      ) : !rows ? (
        <p role="status">Loading records…</p>
      ) : !rows.length ? (
        <p>No records yet. Rows will appear here when the source has data.</p>
      ) : (
        <>
          <label className="mg-field">
            <span>
              Search records ({filtered?.length} of {rows.length})
            </span>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {!filtered?.length ? (
            <p>
              No matches.{" "}
              <button className="u-link" onClick={() => setQuery("")}>
                Clear search
              </button>
            </p>
          ) : (
            <div className="bm-grid" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {fields.map((f) => (
                      <th key={f}>{f}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r, i) => (
                    <tr key={i}>
                      {fields.map((f) => (
                        <td key={f}>{String(r[f] ?? "")}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
