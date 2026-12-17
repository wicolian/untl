import { api } from "./api";
import { clipUnits } from "./text";
import { useState } from "react";
import {
  ArrowRight,
  Check,
  Box,
  Minus,
  Plus,
  MapPin,
  RotateCcw,
  CheckCircle2,
} from "lucide-react";
import type { AppRun, Dataset, Snapshot, SharedState } from "./v2types";
import action from "../../runtime/stock-action.js?raw";
import {
  Card,
  CardTitle,
  CardHeader,
  CardContent,
  CardFooter,
} from "./ui/card";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./ui/table";
import "./stock.css";

export type StockSpec = {
  source: string;
  key: string;
  item: string;
  site: string;
  expected: string;
};
type Line = { id: string; site: string; item: string };
type Count = {
  id: string;
  count: number;
  recount: number | null;
  mismatch: boolean;
};
type Result = Line & {
  expected: number;
  count: number | null;
  recount: number | null;
  final: number | null;
  variance: number | null;
  status: "matched" | "pending" | "variance" | "recount";
};
const prefix =
  '<!doctype html><html><body><script type="application/json" id="untl-stock-v1">';
const suffix = "</script></body></html>";
export const stockServer = action.trim();
export function stockSpec(html: string): StockSpec | null {
  if (!html.startsWith(prefix)) return null;
  try {
    const map = JSON.parse(html.slice(prefix.length, -suffix.length));
    if (
      html.endsWith(suffix) &&
      map &&
      Object.keys(map).sort().join(",") === "expected,item,key,site,source" &&
      Object.values(map).every((v) => typeof v === "string" && v.trim()) &&
      new Set(stockFields(map)).size === 4
    )
      return map;
  } catch {
    /* Invalid layouts never reach the renderer. */
  }
  throw Error("Choose the stock count skill again to rebuild its field map.");
}
export function stockFields(spec: StockSpec) {
  return [spec.key, spec.site, spec.item, spec.expected];
}
export function stockHtml(spec: StockSpec) {
  return prefix + JSON.stringify(spec).replaceAll("<", "\\u003c") + suffix;
}
export function stockRows(spec: StockSpec, scope: Snapshot): Line[] {
  const rows = scope.data[spec.source];
  if (!rows?.length || rows.length > 100)
    throw Error("Choose a dataset with 1 to 100 inventory records.");
  const used = new Set<string>();
  return rows.map((row) => {
    const id = String(row[spec.key]);
    const value = row[spec.expected];
    if (
      used.has(id) ||
      [spec.key, spec.site, spec.item].some(
        (f) =>
          !["number", "string"].includes(typeof row[f]) ||
          !String(row[f]).trim(),
      )
    )
      throw Error("Each row needs a unique ID, site and item.");
    if (
      !(
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 99999999
      ) &&
      !(typeof value === "string" && /^[0-9]{1,8}$/.test(value))
    )
      throw Error("Use whole expected quantities between 0 and 99,999,999.");
    used.add(id);
    return { id, site: String(row[spec.site]), item: String(row[spec.item]) };
  });
}

export function StockSetup({
  datasets,
  initial,
  connect,
  use,
}: {
  datasets: Dataset[];
  initial?: string;
  connect: () => void;
  use: (spec: StockSpec, id: string) => void;
}) {
  const options = datasets.filter(
    (d) =>
      d.key && d.fields.length >= 4 && d.rows.length && d.rows.length <= 100,
  );
  const [selected, pick] = useState(initial || "");
  const source = options.find((d) => d.id === selected) ?? options[0];
  const [values, assign] = useState<Record<string, string>>({});
  const [error, fail] = useState("");
  if (!source)
    return (
      <>
        <p>
          Connect 1 to 100 inventory rows with a unique ID, site, item and
          expected quantity. Use a separate ID for each item at each site.
        </p>
        <button className="u-primary" onClick={connect}>
          Connect inventory
        </button>
      </>
    );
  const guess = (role: string, pattern: RegExp) =>
    values[role] ??
    source.fields.find((f) => f !== source.key && pattern.test(f)) ??
    "";
  const map: StockSpec = {
    source: source.name,
    key: source.key,
    site: guess("site", /^(site|warehouse|location|branch|store)$/i),
    item: guess("item", /^(item|name|product|sku|product name)$/i),
    expected: guess(
      "expected",
      /^(expected|in stock|units|stock|qty|quantity|balance)$/i,
    ),
  };
  const fields = stockFields(map);
  return (
    <div className="stock-setup">
      <p>
        People count their own items without seeing expected quantities. Only
        mismatches get a second count. The app closes after all counts or at the
        deadline.
      </p>
      <label>
        Inventory dataset
        <select
          value={source.id}
          onChange={(e) => {
            pick(e.target.value);
            assign({});
            fail("");
          }}
        >
          {options.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.rows.length} {d.rows.length === 1 ? "row" : "rows"}
            </option>
          ))}
        </select>
      </label>
      <div className="stock-map">
        {(["key", "site", "item", "expected"] as const).map((role) => (
          <label key={role}>
            {
              {
                key: "Record ID",
                site: "Site",
                item: "Item",
                expected: "Expected quantity",
              }[role]
            }
            <select
              value={map[role]}
              disabled={role === "key"}
              onChange={(e) => {
                assign({ ...values, [role]: e.target.value });
                fail("");
              }}
            >
              <option value="">Choose a field</option>
              {source.fields.map((f) => (
                <option
                  key={f}
                  value={f}
                  disabled={map[role] !== f && fields.includes(f)}
                >
                  {f}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <p>
        Only these four fields are attached. The server compares quantities. You
        choose recipients before launch.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="studio-footer">
        <button className="u-link" onClick={connect}>
          Connect data
        </button>
        <button
          className="u-primary"
          disabled={fields.includes("") || new Set(fields).size !== 4}
          onClick={() => {
            try {
              stockRows(map, {
                data: { [source.name]: source.rows },
                links: [],
              });
              use(map, source.id);
            } catch (e) {
              fail((e as Error).message);
            }
          }}
        >
          Preview count <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );
}
const copy = {
  en: {
    name: "Item count",
    first: "How many units are here?",
    second: "Count this item again",
    note: "The first count differed from the inventory record. Enter a fresh count.",
    submit: "Save count",
    again: "Save recount",
    done: "Count complete",
    saved: "Your assigned items are counted.",
    unit: "Units",
    pending: "left",
    busy: "Saving…",
    preview: "Preview only",
    more: "Add one",
    less: "Remove one",
    fail: "Could not save. Check your connection and try again.",
  },
  ta: {
    name: "சரக்கு எண்ணிக்கை",
    first: "எத்தனை இருக்கிறது?",
    second: "இதை மறுபடியும் எண்ணுங்கள்",
    note: "முதல் எண்ணிக்கை பதிவோடு பொருந்தவில்லை. மீண்டும் எண்ணிப் பதிவு செய்யுங்கள்.",
    submit: "சேமி",
    again: "புதிய எண்ணிக்கையைச் சேமி",
    done: "எண்ணி முடித்துவிட்டீர்கள்",
    saved: "உங்களுக்கான எல்லா பொருட்களையும் எண்ணிவிட்டீர்கள்.",
    unit: "எண்ணிக்கை",
    pending: "மீதம்",
    busy: "சேமிக்கிறது…",
    preview: "முன்னோட்டம் மட்டும்",
    more: "ஒன்று கூட்டு",
    less: "ஒன்று குறை",
    fail: "சேமிக்க முடியவில்லை. இணைய இணைப்பைச் சரிபார்த்து மீண்டும் முயலுங்கள்.",
  },
};
type Run = (
  input: Record<string, unknown>,
) => Promise<{ state: SharedState; output: unknown }>;
export function StockCounter({
  spec,
  scope,
  initial,
  onRun,
}: {
  spec: StockSpec;
  scope: Snapshot;
  initial?: SharedState;
  onRun?: Run;
}) {
  const [language, setLanguage] = useState<"ta" | "en">("en");
  const [quantity, enter] = useState("");
  const [busy, wait] = useState(false);
  const [problem, fail] = useState("");
  const [sample, draft] = useState<Count[]>([]);
  const words = copy[language];
  let rows: Line[];
  try {
    rows =
      "serverEnabled" in scope
        ? (scope.data.Inventory as Line[])
        : stockRows(spec, scope);
    if (!rows?.length) throw Error("Choose your inventory data.");
  } catch (e) {
    return (
      <div className="studio-frame rg-error" role="alert">
        {(e as Error).message}
      </div>
    );
  }
  const counts = onRun ? ((initial?.counts as Count[]) ?? []) : sample;
  const pending = rows.filter(
    (row) =>
      !counts.some(
        (c) => c.id === row.id && (!c.mismatch || c.recount !== null),
      ),
  );
  const current = pending[0];
  const recount = !!current && counts.some((c) => c.id === current.id);
  async function save() {
    if (!current || busy || !quantity) return;
    const value = Number(quantity);
    wait(true);
    fail("");
    try {
      if (onRun) {
        const result = await onRun({
          id: current.id,
          quantity: value,
          round: recount ? 2 : 1,
        });
        if (!(result.output as { ok: boolean })?.ok) throw Error(words.fail);
      } else {
        const expected = Number(
          scope.data[spec.source].find(
            (r) => String(r[spec.key]) === current.id,
          )?.[spec.expected],
        );
        draft(
          recount
            ? counts.map((c) =>
                c.id === current.id ? { ...c, recount: value } : c,
              )
            : [
                ...counts,
                {
                  id: current.id,
                  count: value,
                  recount: null,
                  mismatch: expected !== value,
                },
              ],
        );
      }
      enter("");
    } catch (e) {
      fail(language === "ta" ? words.fail : (e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="studio-frame stock-counter" lang={language}>
      <div className="stock-inner">
        <div className="stock-heading">
          <span>
            <Box size={18} />
            {words.name}
          </span>
          <button onClick={() => setLanguage(language === "ta" ? "en" : "ta")}>
            {language === "ta" ? "English" : "தமிழ்"}
          </button>
        </div>
        <div className="stock-progress">
          <progress
            value={rows.length - pending.length}
            max={rows.length}
            aria-label={words.name}
          />
          <span>
            {pending.length} {words.pending}
          </span>
        </div>
        <Card>
          {current ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <CardHeader>
                <small>
                  <MapPin size={14} /> {current.site} · {current.id}
                </small>
                <CardTitle>{current.item}</CardTitle>
              </CardHeader>
              <CardContent>
                <div aria-live="polite">
                  <h3>{recount ? words.second : words.first}</h3>
                  {recount && (
                    <p>
                      <RotateCcw size={14} /> {words.note}
                    </p>
                  )}
                </div>
                <div className="stock-step">
                  <button
                    type="button"
                    disabled={busy || !Number(quantity)}
                    aria-label={words.less}
                    onClick={() => enter(String(Number(quantity) - 1))}
                  >
                    <Minus />
                  </button>
                  <input
                    key={current.id + String(recount)}
                    aria-label={words.unit}
                    inputMode="numeric"
                    autoComplete="off"
                    value={quantity}
                    placeholder="0"
                    maxLength={8}
                    disabled={busy}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => {
                      if (/^\d{0,8}$/.test(e.target.value))
                        enter(e.target.value);
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy || Number(quantity) >= 99999999}
                    aria-label={words.more}
                    onClick={() => enter(String(Number(quantity) + 1))}
                  >
                    <Plus />
                  </button>
                </div>
                {problem && <p role="alert">{problem}</p>}
              </CardContent>
              <CardFooter>
                <button type="submit" disabled={busy || !quantity}>
                  {busy ? words.busy : recount ? words.again : words.submit}
                  <Check size={18} />
                </button>
              </CardFooter>
            </form>
          ) : (
            <div className="stock-done" role="status">
              <CheckCircle2 size={32} />
              <h2>{words.done}</h2>
              <p>{words.saved}</p>
            </div>
          )}
        </Card>
        {!onRun && <small>{words.preview}</small>}
      </div>
    </div>
  );
}

export function StockReport({
  app,
  reuse,
  again,
}: {
  app: AppRun;
  again?: (id: string) => Promise<void>;
  reuse?: () => void;
}) {
  const [only, filter] = useState(false);
  const [runAgain, edit] = useState(false);
  const [exceptions, restrict] = useState(true);
  const [title, setTitle] = useState(
    clipUnits(app.title + " follow-up", 100),
  );
  const [busy, wait] = useState(false);
  const [problem, fail] = useState("");
  const [created, remember] = useState("");
  const rows = app.state.inventory as Result[] | undefined;
  if (!rows?.length) return null;
  const pending = rows.filter((r) => r.final === null).length;
  const differences = rows.filter((r) => r.status === "variance").length;
  const remaining = rows.filter((r) => r.status === "recount").length;
  const follow = rows.filter((r) => r.status !== "matched");
  const subset = exceptions && follow.length ? follow : rows;
  async function save() {
    if (!again || busy) return;
    wait(true);
    fail("");
    try {
      let id = created;
      if (!id) {
        const saved = await api<Dataset>("/api/datasets", {
          name: title.trim(),
          description: "Follow-up inventory from " + app.title,
          provider: "result",
          origin: app.id,
          key: "id",
          fields: ["id", "site", "item", "expected"],
          rows: subset.map((r) => ({
            id: r.id,
            site: r.site,
            item: r.item,
            expected: r.final ?? r.expected,
          })),
        });
        id = saved.id;
        remember(id);
      }
      await again(id);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const child = app.state.recount as
    { closedAt: number | null; items: unknown[] } | undefined;
  return (
    <section className="stock-report" aria-label="Inventory reconciliation">
      <div className="stock-heading">
        <h2>
          {app.state.completedAt
            ? "Count complete"
            : app.closedAt
              ? "Partial count"
              : "Inventory reconciliation"}
        </h2>
        {app.closedAt && again && (
          <button onClick={() => edit(!runAgain)} aria-expanded={runAgain}>
            <RotateCcw size={14} />
            Start next count
          </button>
        )}
        {app.closedAt && reuse && (
          <button onClick={reuse}>
            Use results as data <ArrowRight size={15} />
          </button>
        )}
      </div>
      {runAgain && (
        <section className="stock-next">
          <h3>New inventory snapshot</h3>
          <p>
            The last confirmed quantities become the new expectations. Pending
            items keep their original expectations. Choose new reviewers and an
            end time before launch.
          </p>
          <div className="stock-filter">
            <button
              disabled={!follow.length || !!created || busy}
              aria-pressed={!!follow.length && exceptions}
              onClick={() => restrict(true)}
            >
              Differences and pending ({follow.length})
            </button>
            <button
              disabled={!!created || busy}
              aria-pressed={!follow.length || !exceptions}
              onClick={() => restrict(false)}
            >
              All records ({rows.length})
            </button>
          </div>
          <label>
            Dataset name
            <input
              disabled={!!created || busy}
              value={title}
              maxLength={100}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="studio-footer">
            <button
              disabled={busy}
              className="u-link"
              onClick={() => edit(false)}
            >
              Cancel
            </button>
            <button
              className="u-primary"
              disabled={busy || !title.trim()}
              onClick={save}
            >
              {busy
                ? "Saving…"
                : created
                  ? "Open saved data"
                  : "Save and prepare count"}
            </button>
          </div>
          {problem && <p role="alert">{problem}</p>}
        </section>
      )}
      <p>
        {rows.length - pending} of {rows.length} settled · {pending} pending ·{" "}
        {differences} with a final difference
      </p>
      {child && (
        <p className="stock-child">
          <RotateCcw size={15} />
          {child.closedAt
            ? "Recount complete"
            : app.closedAt
              ? "Recount closed"
              : "Recount in progress"}{" "}
          · {remaining} remaining of {child.items.length}
        </p>
      )}
      <div className="stock-filter">
        {["All items", "Exceptions"].map((label, i) => (
          <button
            key={label}
            aria-pressed={only === !!i}
            onClick={() => filter(!!i)}
          >
            {label}
          </button>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            {[
              "Site",
              "Item",
              "Expected",
              "First count",
              "Recount",
              "Final",
              "Difference",
            ].map((v) => (
              <TableHead key={v}>{v}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows
            .filter(
              (row) =>
                !only || row.recount !== null || row.status === "recount",
            )
            .map((r) => (
              <TableRow key={r.id}>
                <TableCell>{r.site}</TableCell>
                <TableCell>
                  {r.item}
                  <small>{r.id}</small>
                </TableCell>
                {[r.expected, r.count, r.recount, r.final].map((n, i) => (
                  <TableCell key={i}>{n ?? "—"}</TableCell>
                ))}
                <TableCell>
                  {r.status === "recount"
                    ? "Recount due"
                    : r.status === "pending"
                      ? "Pending"
                      : (r.variance! > 0 ? "+" : "") + r.variance}
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
      {only && !child?.items.length && <p>No discrepancies reported.</p>}
    </section>
  );
}
