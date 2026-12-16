import { useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, FormEvent } from "react";
import Papa from "papaparse";
import {
  AlertTriangle,
  ClipboardPaste,
  FileText,
  Lock,
  Upload,
  X,
} from "lucide-react";
import { api } from "./api";
import type { Item, Source } from "./types";
import "./import.css";

type Field = "id" | "title" | "detail" | "team";
type Mapping = Record<Field, number>; // column index, -1 = none
type Table = { fileName: string; headers: string[]; rows: string[][] };
type Repeats = "first" | "rename";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const LIMITS: Record<Field, number> = {
  id: 80,
  title: 200,
  detail: 2000,
  team: 120,
};

const FIELDS: { key: Field; label: string; hint: string }[] = [
  { key: "title", label: "Title", hint: "What each row is called. Required." },
  { key: "team", label: "Team", hint: "Who it belongs to." },
  { key: "detail", label: "Detail", hint: "A short description." },
  { key: "id", label: "ID", hint: "Keeps rows apart when titles repeat." },
];

const GUESSES: Record<Field, { exact: string[]; contains: string[] }> = {
  id: {
    exact: [
      "id",
      "key",
      "ref",
      "reference",
      "code",
      "slug",
      "no",
      "number",
      "item id",
      "project id",
    ],
    contains: [],
  },
  team: {
    exact: ["team", "team name", "group", "squad", "department", "dept"],
    contains: ["team", "department", "group"],
  },
  title: {
    exact: [
      "title",
      "name",
      "project",
      "project name",
      "item",
      "subject",
      "submission",
      "entry",
    ],
    contains: ["title", "project", "name"],
  },
  detail: {
    exact: [
      "detail",
      "details",
      "description",
      "desc",
      "summary",
      "notes",
      "about",
      "pitch",
      "abstract",
    ],
    contains: ["description", "detail", "summary", "note", "pitch"],
  },
};

const PERSONAL =
  /e-?mail|phone|mobile|\btel\b|address|salary|ssn|passport|birth|\bdob\b|password|token|secret/i;
const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const clean = (s: string | undefined, max: number) =>
  (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function guessMapping(headers: string[]): Mapping {
  const n = headers.map(norm);
  const used = new Set<number>();
  const pick = (field: Field) => {
    const g = GUESSES[field];
    let i = n.findIndex((h, k) => !used.has(k) && g.exact.includes(h));
    if (i < 0 && field === "id")
      i = n.findIndex((h, k) => !used.has(k) && / id$/.test(h));
    if (i < 0)
      i = n.findIndex(
        (h, k) =>
          !used.has(k) &&
          !PERSONAL.test(h) &&
          g.contains.some((c) => h.includes(c)),
      );
    if (i >= 0) used.add(i);
    return i;
  };
  // Team and ID first, so "team name" and "project id" do not become the title.
  const id = pick("id");
  const team = pick("team");
  const title = pick("title");
  const detail = pick("detail");
  return {
    id,
    team,
    title: title < 0 && headers.length === 1 ? 0 : title,
    detail,
  };
}

function parseCsv(text: string, fileName: string): Table {
  const out = Papa.parse<string[]>(text.replace(/^﻿/, ""), {
    skipEmptyLines: "greedy",
  });
  const all = out.data.filter(
    (r) => Array.isArray(r) && r.some((c) => String(c).trim() !== ""),
  );
  if (all.length === 0) {
    throw new Error(
      out.errors[0]?.message
        ? `Could not read this file: ${out.errors[0].message}.`
        : "This file is empty.",
    );
  }
  const width = Math.max(...all.map((r) => r.length));
  const headers = Array.from(
    { length: width },
    (_, i) => clean(all[0][i], 80) || `Column ${i + 1}`,
  );
  const rows = all.slice(1);
  if (rows.length === 0)
    throw new Error("Found a header row but no data rows below it.");
  if (rows.length > MAX_ROWS)
    throw new Error(
      `This file has ${rows.length.toLocaleString()} rows. Import up to ${MAX_ROWS.toLocaleString()} at a time.`,
    );
  return { fileName, headers, rows };
}

function buildItems(table: Table, map: Mapping, repeats: Repeats) {
  const cell = (row: string[], f: Field) =>
    map[f] < 0 ? "" : clean(row[map[f]], LIMITS[f]);
  const items: Item[] = [];
  const seen = new Map<string, number>();
  let noTitle = 0;
  let repeated = 0;
  let renamed = 0;
  const pending: { item: Item; needsId: boolean }[] = [];

  for (const row of table.rows) {
    const title = cell(row, "title");
    if (!title) {
      noTitle++;
      continue;
    }
    let id = cell(row, "id");
    const item: Item = {
      id,
      title,
      detail: cell(row, "detail"),
      team: cell(row, "team"),
    };
    if (id) {
      const key = id.toLowerCase();
      const count = seen.get(key) ?? 0;
      if (count > 0) {
        repeated++;
        if (repeats === "first") continue;
        let n = count + 1;
        while (seen.has(`${key}-${n}`)) n++;
        id = `${id}-${n}`;
        item.id = id;
        renamed++;
        seen.set(id.toLowerCase(), 1);
      }
      seen.set(key, count + 1);
    }
    pending.push({ item, needsId: !id });
  }

  // Generated IDs never collide with IDs from the file.
  let next = 1;
  const width =
    String(pending.length).length < 3 ? 3 : String(pending.length).length;
  for (const p of pending) {
    if (p.needsId) {
      let gen = "";
      do gen = `item-${String(next++).padStart(width, "0")}`;
      while (seen.has(gen));
      seen.set(gen, 1);
      p.item.id = gen;
    }
    items.push(p.item);
  }

  const titleCounts = new Map<string, number>();
  for (const it of items)
    titleCounts.set(
      it.title.toLowerCase(),
      (titleCounts.get(it.title.toLowerCase()) ?? 0) + 1,
    );
  const sameTitle = [...titleCounts.values()]
    .filter((c) => c > 1)
    .reduce((a, c) => a + c, 0);
  const generated = pending.filter((p) => p.needsId).length;
  return { items, noTitle, repeated, renamed, sameTitle, generated };
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export default function ImportSource({
  onImported,
  onCancel,
}: {
  onImported: (s: Source) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [table, setTable] = useState<Table | null>(null);
  const [map, setMap] = useState<Mapping>({
    id: -1,
    title: -1,
    detail: -1,
    team: -1,
  });
  const [name, setName] = useState("");
  const [repeats, setRepeats] = useState<Repeats>("first");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (text: string, fileName: string) => {
    try {
      const t = parseCsv(text, fileName);
      setTable(t);
      setMap(guessMapping(t.headers));
      setName(
        fileName
          ? fileName
              .replace(/\.(csv|tsv|txt)$/i, "")
              .replace(/[_-]+/g, " ")
              .trim()
          : "",
      );
      setRepeats("first");
      setReadError(null);
      setSubmitError(null);
    } catch (e) {
      setReadError(
        e instanceof Error ? e.message : "Could not read this file.",
      );
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setReadError(
        "This file is larger than 5 MB. Split it and import each part.",
      );
      return;
    }
    if (
      !/\.(csv|tsv|txt)$/i.test(file.name) &&
      !/csv|text|tab-separated/.test(file.type)
    ) {
      setReadError(
        `${file.name} is not a CSV file. Export the sheet as CSV and try again.`,
      );
      return;
    }
    load(await file.text(), file.name);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    void loadFile(e.dataTransfer.files[0]);
  };

  const result = useMemo(
    () => (table && map.title >= 0 ? buildItems(table, map, repeats) : null),
    [table, map, repeats],
  );

  const columnName = (i: number) => (table && i >= 0 ? table.headers[i] : "");
  const personalMapped = (["title", "detail", "team", "id"] as Field[]).filter(
    (f) => map[f] >= 0 && PERSONAL.test(columnName(map[f])),
  );
  const emailsInDetail = result
    ? result.items.filter(
        (it) => EMAIL_VALUE.test(it.detail) || EMAIL_VALUE.test(it.title),
      ).length
    : 0;
  const leftOut = table
    ? table.headers.filter((_, i) => !Object.values(map).includes(i))
    : [];

  const count = result?.items.length ?? 0;
  const canSubmit = !!result && count > 0 && name.trim() !== "" && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !result) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const source = await api<Source>("/api/sources", {
        name: name.trim().slice(0, 120),
        items: result.items,
      });
      onImported(source);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setSubmitError(
        status === 401
          ? "You were signed out. Sign in again, then import the file."
          : err instanceof Error && err.message
            ? `${err.message.replace(/[.\s]+$/, "")}. Nothing was saved.`
            : "Import failed. Nothing was saved. Try again.",
      );
      setBusy(false);
    }
  };

  const setField = (f: Field) => (e: ChangeEvent<HTMLSelectElement>) => {
    const i = Number(e.target.value);
    setMap((m) => {
      const next = { ...m, [f]: i };
      // One column feeds one field: clear it elsewhere.
      if (i >= 0) {
        for (const k of Object.keys(next) as Field[])
          if (k !== f && next[k] === i) next[k] = -1;
      }
      return next;
    });
  };

  const skipped = result
    ? result.noTitle + (repeats === "first" ? result.repeated : 0)
    : 0;

  return (
    <form
      className="imp"
      onSubmit={submit}
      aria-labelledby={`${uid}-dialog-title`}
      noValidate
    >
      <header className="imp-head">
        <h2 id={`${uid}-dialog-title`} className="imp-title">
          Import a list
        </h2>
        <p className="imp-sub">
          Bring in the projects, people or entries this app works through. A CSV
          with one row per item.
        </p>
      </header>

      {!table && (
        <div className="imp-pick">
          {!pasting ? (
            <div
              className={`imp-drop${dragging ? " is-over" : ""}`}
              onDragEnter={(e) => {
                e.preventDefault();
                dragDepth.current++;
                setDragging(true);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDragLeave={() => {
                dragDepth.current = Math.max(0, dragDepth.current - 1);
                if (dragDepth.current === 0) setDragging(false);
              }}
              onDrop={onDrop}
            >
              <Upload
                className="imp-drop-icon"
                size={20}
                strokeWidth={1.5}
                aria-hidden
              />
              <p className="imp-drop-line">Drop a CSV file here</p>
              <button
                type="button"
                className="imp-btn imp-btn-quiet"
                onClick={() => fileInput.current?.click()}
              >
                Choose file
              </button>
              <p className="imp-drop-meta">
                CSV, TSV or TXT, up to 5 MB. The first row names the columns.
              </p>
              <input
                ref={fileInput}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                className="imp-visually-hidden"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => {
                  void loadFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>
          ) : (
            <div className="imp-paste">
              <label htmlFor={`${uid}-paste`} className="imp-label">
                Paste CSV
              </label>
              <textarea
                id={`${uid}-paste`}
                className="imp-textarea"
                rows={8}
                spellCheck={false}
                autoFocus
                placeholder={
                  "title,team,detail\nRoute planner,Atlas,Plans delivery routes"
                }
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                aria-describedby={`${uid}-paste-hint`}
              />
              <p id={`${uid}-paste-hint`} className="imp-hint">
                Copy cells from a sheet, headers included. Tabs and commas both
                work.
              </p>
              <div className="imp-row-end">
                <button
                  type="button"
                  className="imp-btn imp-btn-quiet"
                  onClick={() => load(pasted, "")}
                  disabled={!pasted.trim()}
                >
                  Read pasted text
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            className="imp-link"
            onClick={() => {
              setPasting((p) => !p);
              setReadError(null);
            }}
          >
            {pasting ? (
              <Upload size={14} strokeWidth={1.5} aria-hidden />
            ) : (
              <ClipboardPaste size={14} strokeWidth={1.5} aria-hidden />
            )}
            {pasting ? "Upload a file instead" : "Paste from a sheet instead"}
          </button>
          {readError && (
            <p className="imp-error" role="alert">
              <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
              {readError}
            </p>
          )}
        </div>
      )}

      {table && (
        <div className="imp-map">
          <div className="imp-file">
            <FileText size={16} strokeWidth={1.5} aria-hidden />
            <span className="imp-file-name">
              {table.fileName || "Pasted text"}
            </span>
            <span className="imp-file-meta">
              {plural(table.rows.length, "row")},{" "}
              {plural(table.headers.length, "column")}
            </span>
            <button
              type="button"
              className="imp-icon-btn"
              aria-label="Remove file and choose another"
              onClick={() => {
                setTable(null);
                setSubmitError(null);
              }}
            >
              <X size={14} strokeWidth={1.5} aria-hidden />
            </button>
          </div>

          <div className="imp-field">
            <label htmlFor={`${uid}-name`} className="imp-label">
              List name
            </label>
            <input
              id={`${uid}-name`}
              className="imp-input"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="Spring demo day projects"
              aria-invalid={name.trim() === ""}
            />
          </div>

          <fieldset className="imp-fieldset">
            <legend className="imp-label">Columns</legend>
            <div className="imp-grid">
              {FIELDS.map((f) => (
                <div className="imp-grid-row" key={f.key}>
                  <label htmlFor={`${uid}-${f.key}`} className="imp-grid-label">
                    {f.label}
                    <span className="imp-grid-hint" id={`${uid}-${f.key}-hint`}>
                      {f.hint}
                    </span>
                  </label>
                  <div className="imp-select-wrap">
                    <select
                      id={`${uid}-${f.key}`}
                      className="imp-select"
                      value={map[f.key]}
                      onChange={setField(f.key)}
                      aria-describedby={`${uid}-${f.key}-hint`}
                      aria-invalid={f.key === "title" && map.title < 0}
                    >
                      <option value={-1}>
                        {f.key === "id"
                          ? "Generate IDs"
                          : f.key === "title"
                            ? "Choose a column"
                            : "Leave empty"}
                      </option>
                      {table.headers.map((h, i) => (
                        <option key={i} value={i}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>
          </fieldset>

          {map.title < 0 ? (
            <p className="imp-note" role="status">
              Choose the column that names each item to see a preview.
            </p>
          ) : (
            result && (
              <>
                <section
                  className="imp-preview"
                  aria-labelledby={`${uid}-preview`}
                >
                  <h3 id={`${uid}-preview`} className="imp-label">
                    Preview
                  </h3>
                  {count === 0 ? (
                    <p className="imp-note">
                      No rows have a value in {columnName(map.title)}. Choose
                      another column for Title.
                    </p>
                  ) : (
                    <div className="imp-table-wrap">
                      <table className="imp-table">
                        <thead>
                          <tr>
                            <th scope="col">ID</th>
                            <th scope="col">Title</th>
                            <th scope="col">Team</th>
                            <th scope="col">Detail</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.items.slice(0, 4).map((it) => (
                            <tr key={it.id}>
                              <td className="imp-mono">{it.id}</td>
                              <td>{it.title}</td>
                              <td>
                                {it.team || (
                                  <span className="imp-empty">None</span>
                                )}
                              </td>
                              <td>
                                {it.detail || (
                                  <span className="imp-empty">None</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {count > 4 && (
                        <p className="imp-more">
                          and {plural(count - 4, "more item")}
                        </p>
                      )}
                    </div>
                  )}
                </section>

                {map.id >= 0 && result.repeated > 0 && (
                  <fieldset className="imp-callout">
                    <legend className="imp-callout-title">
                      <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
                      {plural(
                        result.repeated,
                        "row reuses an ID",
                        "rows reuse an ID",
                      )}{" "}
                      from an earlier row
                    </legend>
                    <label className="imp-radio">
                      <input
                        type="radio"
                        name={`${uid}-repeats`}
                        checked={repeats === "first"}
                        onChange={() => setRepeats("first")}
                      />
                      Keep the first, skip the repeats
                    </label>
                    <label className="imp-radio">
                      <input
                        type="radio"
                        name={`${uid}-repeats`}
                        checked={repeats === "rename"}
                        onChange={() => setRepeats("rename")}
                      />
                      Keep all and add a number to repeated IDs
                    </label>
                  </fieldset>
                )}

                {map.id < 0 && result.sameTitle > 0 && (
                  <p className="imp-note">
                    {plural(result.sameTitle, "item shares", "items share")} a
                    title with another. Each gets its own ID, so they stay
                    separate.
                  </p>
                )}

                <div className="imp-privacy">
                  <Lock size={14} strokeWidth={1.5} aria-hidden />
                  <div>
                    <p>
                      Only ID, Title, Team and Detail are saved. People you
                      invite see Title, Team and Detail.
                    </p>
                    {leftOut.length > 0 && (
                      <p className="imp-quiet">
                        Not saved: {leftOut.slice(0, 4).join(", ")}
                        {leftOut.length > 4
                          ? ` and ${leftOut.length - 4} more`
                          : ""}
                        .
                      </p>
                    )}
                    {personalMapped.length > 0 && (
                      <p className="imp-warn">
                        {personalMapped
                          .map(
                            (f) =>
                              `${FIELDS.find((x) => x.key === f)?.label} uses “${columnName(map[f])}”`,
                          )
                          .join(", ")}
                        , which looks personal. Invited people will see it.
                      </p>
                    )}
                    {personalMapped.length === 0 && emailsInDetail > 0 && (
                      <p className="imp-warn">
                        {plural(
                          emailsInDetail,
                          "item contains",
                          "items contain",
                        )}{" "}
                        an email address that invited people will see.
                      </p>
                    )}
                  </div>
                </div>
              </>
            )
          )}
        </div>
      )}

      {submitError && (
        <p className="imp-error" role="alert">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
          {submitError}
        </p>
      )}

      <footer className="imp-foot">
        <p className="imp-summary" aria-live="polite">
          {result && count > 0
            ? [
                skipped > 0
                  ? `Skips ${plural(skipped, "row")}${result.noTitle ? ` (${result.noTitle} with no title)` : ""}.`
                  : "",
                result.renamed > 0
                  ? `Renames ${plural(result.renamed, "ID")}.`
                  : "",
                result.generated > 0 && map.id >= 0
                  ? `Generates ${plural(result.generated, "missing ID")}.`
                  : "",
              ]
                .filter(Boolean)
                .join(" ")
            : ""}
        </p>
        <div className="imp-actions">
          <button
            type="button"
            className="imp-btn imp-btn-quiet"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="imp-btn imp-btn-primary"
            disabled={!canSubmit}
            aria-busy={busy}
          >
            {busy
              ? "Importing…"
              : count > 0
                ? `Import ${plural(count, "item")}`
                : "Import"}
          </button>
        </div>
      </footer>
    </form>
  );
}
