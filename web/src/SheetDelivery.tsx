import { Select } from "@/ui/Select";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ExternalLink,
  FileSpreadsheet,
  LockKeyhole,
} from "lucide-react";
import { api } from "./api";
import "./sheets.css";
import "./journal.css";

type Table = { path: string[]; columns: string[]; count: number };
type Receipt = {
  name: string;
  title: string;
  book: string;
  sheetId: number;
  count: number;
  at: number;
  version: number;
  fields: string[];
  key: string;
};
type Options = { tables: Table[]; receipts: Receipt[]; version: number };
type Draft = { book: string; title: string; sheetId: number; rows: string[][] };
type Preview = Draft & {
  fingerprint: string;
  review: string;
  existing: boolean;
  name: string;
};
const link = (r: Draft | Receipt) =>
  "https://docs.google.com/spreadsheets/d/" +
  encodeURIComponent(r.book) +
  "/edit#gid=" +
  r.sheetId;
function bookId(text: string) {
  const value = text.trim();
  const m = value.match(
    /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:[/?#]|$)/,
  );
  return m?.[1] || (/^[a-zA-Z0-9_-]{1,256}$/.test(value) ? value : "");
}
function Rows({ rows }: { rows: string[][] }) {
  const [page, set] = useState(0);
  const start = page * 10;
  return (
    <div>
      <div
        className="sheet-grid"
        role="region"
        aria-label="Proposed cells"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              {rows[0].map((f) => (
                <th key={f} scope="col">
                  {f}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start + 1, start + 11).map((r, i) => (
              <tr key={i}>
                {r.map((cell, j) => (
                  <td key={j}>{cell === "" ? <em>Empty</em> : cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 11 && (
        <div className="sheet-nav">
          <button
            type="button"
            disabled={!page}
            className="u-link"
            onClick={() => set(page - 1)}
          >
            Previous
          </button>
          <span>
            {start + 1}–{Math.min(start + 10, rows.length - 1)} of{" "}
            {rows.length - 1}
          </span>
          <button
            type="button"
            className="u-link"
            disabled={start + 11 >= rows.length}
            onClick={() => set(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
function ReceiptRow({ value: r }: { value: Receipt }) {
  return (
    <a
      className="sheet-receipt"
      href={link(r)}
      target="_blank"
      rel="noreferrer"
    >
      <Check size={15} />
      <span>
        <strong>{r.name}</strong> · {r.title}
        <small>
          {r.count} rows · Version {r.version} ·{" "}
          {new Date(r.at).toLocaleString()}
        </small>
      </span>
      <ExternalLink size={15} />
    </a>
  );
}

export function SheetDelivery({
  id,
  assigned,
  busy,
  onBusy,
}: {
  id: string;
  assigned: boolean;
  busy: boolean;
  onBusy: (active: boolean) => void;
}) {
  const path = "/api/apps/" + id + "/sheets";
  const [options, show] = useState<Options>();
  const [problem, fail] = useState("");
  const [index, choose] = useState(0),
    [key, identify] = useState("");
  const [fields, pick] = useState<string[]>([]);
  const [destination, setDestination] = useState("");
  const [preview, review] = useState<Preview>();
  const [draft, inspect] = useState<Draft>();
  const [receipt, finish] = useState<{ receipt: Receipt; outcome: string }>();
  const token = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [accepted, accept] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    api<Options>(path)
      .then((result) => {
        if (live) show(result);
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [path, attempt]);
  const table = options?.tables[index];
  const book = bookId(destination);
  const columns = [
    ...(key ? [key] : []),
    ...(table?.columns.filter((c) => c !== key && fields.includes(c)) || []),
  ];
  const ready = !!key && columns.length > 1 && columns.length <= 40;
  const selection = {
    path: table?.path,
    version: options?.version,
    key,
    fields: columns,
  };
  const error = problem && <p role="alert">{problem}</p>;
  function reset() {
    fail("");
    inspect(undefined);
    review(undefined);
    accept(false);
    if (token.current) token.current.value = "";
  }
  async function submit(mode: "draft" | "preview" | "approve") {
    if (
      !ready ||
      busy ||
      pending.current ||
      (mode === "approve" && (!preview || !accepted))
    )
      return;
    const secret = token.current?.value.trim() ?? "";
    if (mode !== "draft" && (!book || !secret)) {
      fail("Enter your spreadsheet and a Google access token.");
      return;
    }
    pending.current = true;
    onBusy(true);
    fail("");
    const body = {
      book,
      selection,
      token: mode === "draft" ? undefined : secret,
      action:
        mode === "approve"
          ? { mode, review: preview?.review, approved: true }
          : { mode },
    };
    try {
      if (mode === "draft") inspect(await api<Draft>(path, body));
      else if (mode === "preview") review(await api<Preview>(path, body));
      else finish(await api<{ receipt: Receipt; outcome: string }>(path, body));
    } catch (e) {
      fail((e as Error).message);
      accept(false);
      review(undefined);
      if (token.current) token.current.value = "";
    } finally {
      if (mode === "approve" && token.current) token.current.value = "";
      pending.current = false;
      onBusy(false);
    }
  }
  if (!options)
    return (
      <section className="sheet-export">
        {problem ? (
          <>
            {error}
            <button
              className="u-link"
              onClick={() => {
                fail("");
                retry(attempt + 1);
              }}
            >
              Try again
            </button>
          </>
        ) : (
          "Loading results…"
        )}
      </section>
    );
  if (receipt)
    return (
      <section className="sheet-export" role="status">
        <h3>
          {receipt.outcome === "created"
            ? "Results verified in Google Sheets"
            : "The results already match"}
        </h3>
        <p>
          {receipt.outcome === "created"
            ? "Untl read back every cell in the new tab."
            : "No duplicate rows were added."}
        </p>
        <ReceiptRow value={receipt.receipt} />
      </section>
    );
  return (
    <section className="sheet-export">
      {options.receipts.length > 0 && (
        <details>
          <summary>Verified deliveries ({options.receipts.length})</summary>
          {options.receipts.map((r) => (
            <ReceiptRow key={r.book + "-" + r.sheetId} value={r} />
          ))}
        </details>
      )}
      {!table ? (
        <p>
          There are no matching result tables yet. Export state is available for
          nested results. Sheets requires up to 500 rows with consistent
          columns.
        </p>
      ) : (
        <>
          <div className="sheet-intro">
            <FileSpreadsheet size={19} />
            <div>
              <strong>Final results · Version {options.version}</strong>
              <p>
                {assigned
                  ? "Current assignments only. Previous assignments and account details stay out of the export."
                  : "Choose the fields to send from this closed app."}
              </p>
            </div>
          </div>
          {!draft ? (
            <>
              <label>
                Result table
                <Select
                  value={index}
                  disabled={busy}
                  onValueChange={(nextValue) => {
                    reset();
                    choose(+nextValue);
                    identify("");
                    pick([]);
                  }}
                >
                  {options.tables.map((t, i) => (
                    <option key={i} value={i}>
                      {t.path.join(" → ") || "Results"} · {t.count} rows
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                Unique row key
                <Select
                  value={key}
                  disabled={busy}
                  onValueChange={(nextValue) => {
                    reset();
                    identify(nextValue);
                    pick(fields.filter((c) => c !== nextValue));
                  }}
                >
                  <option value="">Choose an identifier</option>
                  {table.columns.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              </label>
              <fieldset>
                <legend>Include in Google Sheets</legend>
                <div className="sheet-columns">
                  {table.columns.map((c) => (
                    <label key={c}>
                      <input
                        type="checkbox"
                        checked={columns.includes(c)}
                        disabled={c === key || busy}
                        onChange={(e) => {
                          reset();
                          pick(
                            e.target.checked
                              ? [...fields, c]
                              : fields.filter((f) => f !== c),
                          );
                        }}
                      />
                      {c}
                      {key === c && <LockKeyhole size={13} />}
                    </label>
                  ))}
                </div>
              </fieldset>
              <p>
                Choose a key and at least one other column. Untl adds the result
                version to each row.
              </p>
              {error}
              <div className="studio-footer">
                <button
                  className="u-primary"
                  disabled={busy || !ready}
                  onClick={() => submit("draft")}
                >
                  {busy ? "Preparing…" : "Preview rows"}
                  <ArrowRight size={16} />
                </button>
              </div>
            </>
          ) : (
            <>
              <strong className="sheet-change">
                {preview?.existing
                  ? "No changes"
                  : draft.rows.length - 1 + " rows to export"}{" "}
                · {draft.title}
              </strong>
              <p>
                {preview?.existing
                  ? "The existing tab matches exactly. Verify the delivery to save a receipt."
                  : "Untl will create a separate tab and write each value as text. Existing tabs will stay unchanged."}
              </p>
              <Rows rows={draft.rows} />
              <div hidden={!!preview}>
                <label>
                  Spreadsheet URL or ID
                  <input
                    disabled={busy}
                    autoComplete="off"
                    placeholder="https://docs.google.com/spreadsheets/d/…"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                  />
                </label>
                <label>
                  Google access token
                  <input
                    ref={token}
                    disabled={busy}
                    type="password"
                    autoComplete="off"
                    placeholder="Token with Sheets edit access"
                  />
                </label>
                <p>
                  Use a private test sheet. Anyone with access can read the new
                  tab. Untl discards the token when you finish or close this
                  dialog.
                </p>
              </div>
              {preview && (
                <>
                  <div className="sheet-destination">
                    <span>Destination</span>
                    <a
                      href={
                        "https://docs.google.com/spreadsheets/d/" +
                        preview.book +
                        "/edit"
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      {preview.name} <ExternalLink size={14} />
                    </a>
                  </div>
                  <details className="sheet-proof">
                    <summary>Delivery fingerprint for a waiting agent</summary>
                    <p>
                      Give this fingerprint to a trusted worker to track
                      delivery. It cannot authorize a write. Changes to the
                      selected results or spreadsheet produce a different
                      fingerprint.
                    </p>
                    <code>{preview.fingerprint}</code>
                  </details>
                  <label className="sheet-consent">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={accepted}
                      onChange={(e) => accept(e.target.checked)}
                    />
                    {preview.existing
                      ? "Verify this exact tab and record the delivery."
                      : "I approve sharing these rows with everyone who can access this spreadsheet."}
                  </label>
                </>
              )}
              {error}
              <div className="studio-footer">
                <button
                  className="u-link"
                  disabled={busy}
                  onClick={() => {
                    if (preview) {
                      review(undefined);
                      accept(false);
                      if (token.current) token.current.value = "";
                    } else reset();
                  }}
                >
                  {preview ? "Change destination" : "Change columns"}
                </button>
                <button
                  className="u-primary"
                  disabled={busy || (preview ? !accepted : !book)}
                  onClick={() => submit(preview ? "approve" : "preview")}
                >
                  {busy
                    ? "Checking…"
                    : preview
                      ? preview.existing
                        ? "Verify delivery"
                        : "Approve and write"
                      : "Check spreadsheet"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
