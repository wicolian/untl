import { Select } from "@/ui/Select";
import { api } from "./api";
import { clipUnits } from "./text";
import { useState, type KeyboardEvent } from "react";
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
        <Select
          value={source.id}
          onValueChange={(nextValue) => {
            pick(nextValue);
            assign({});
            fail("");
          }}
        >
          {options.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.rows.length} {d.rows.length === 1 ? "row" : "rows"}
            </option>
          ))}
        </Select>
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
            <Select
              value={map[role]}
              disabled={role === "key"}
              onValueChange={(nextValue) => {
                assign({ ...values, [role]: nextValue });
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
            </Select>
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
  onPreviewState,
  onRun,
  language: forced,
  hideSwitch,
}: {
  spec: StockSpec;
  scope: Snapshot;
  initial?: SharedState;
  onPreviewState?: (state: SharedState) => Promise<void>;
  onRun?: Run;
  language?: "ta" | "en";
  hideSwitch?: boolean;
}) {
  const [own, setLanguage] = useState<"ta" | "en">("en");
  const language = forced ?? own;
  const [quantity, enter] = useState("");
  const [busy, wait] = useState(false);
  const [problem, fail] = useState("");
  const [sample, draft] = useState<Count[]>(() =>
    onPreviewState && Array.isArray(initial?.counts) ? initial.counts : [],
  );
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
        const next = recount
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
            ];
        await onPreviewState?.({ counts: next });
        draft(next);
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
          {!hideSwitch && (
            <button
              onClick={() => setLanguage(language === "ta" ? "en" : "ta")}
            >
              {language === "ta" ? "English" : "தமிழ்"}
            </button>
          )}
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

const reportCopy = {
  en: {
    tabs: "Views for this job",
    lead: "Site lead",
    finance: "Finance",
    supplier: "Supplier",
    complete: "Count complete",
    partial: "Partial count",
    reconcile: "Inventory reconciliation",
    next: "Start next count",
    reuse: "Use results as data",
    settled: (s: number, t: number, p: number, d: number) =>
      `${s} of ${t} settled · ${p} pending · ${d} with a final difference`,
    recountDone: "Recount complete",
    recountClosed: "Recount closed",
    recountOpen: "Recount in progress",
    remaining: (n: number, t: number) => `${n} remaining of ${t}`,
    all: "All items",
    exceptions: "Exceptions",
    none: "No discrepancies reported.",
    heads: [
      "Site",
      "Item",
      "Expected",
      "First count",
      "Recount",
      "Final",
      "Difference",
    ],
    recount: "Recount due",
    pending: "Pending",
    supplierName: "Supplier check",
    question: (item: string, site: string) =>
      `How many units of ${item} can you supply to ${site}?`,
    answer: "Units you can supply",
    save: "Save answer",
    preview: "Preview only. Nothing is sent to the supplier.",
    saved: "Recorded in this preview only.",
    noItem: "No item to ask about yet.",
    lang: "தமிழ்",
    snapshot: "New inventory snapshot",
    snapshotNote:
      "The last confirmed quantities become the new expectations. Pending items keep their original expectations. Choose new reviewers and an end time before launch.",
    follow: (n: number) => `Differences and pending (${n})`,
    records: (n: number) => `All records (${n})`,
    dataset: "Dataset name",
    cancel: "Cancel",
    saving: "Saving…",
    openSaved: "Open saved data",
    saveNext: "Save and prepare count",
    leadPreview: "Site lead counter preview",
  },
  ta: {
    tabs: "இந்த பணியின் காட்சிகள்",
    lead: "தள மேலாளர்",
    finance: "நிதி",
    supplier: "சப்ளையர்",
    complete: "எண்ணிக்கை முடிந்தது",
    partial: "பகுதி எண்ணிக்கை",
    reconcile: "சரக்கு ஒப்பீடு",
    next: "அடுத்த எண்ணிக்கையைத் தொடங்கு",
    reuse: "முடிவுகளை தரவாகப் பயன்படுத்து",
    settled: (s: number, t: number, p: number, d: number) =>
      `${t}-இல் ${s} முடிந்தது · ${p} நிலுவையில் · ${d} இறுதி வேறுபாடு`,
    recountDone: "மறு எண்ணிக்கை முடிந்தது",
    recountClosed: "மறு எண்ணிக்கை மூடப்பட்டது",
    recountOpen: "மறு எண்ணிக்கை நடக்கிறது",
    remaining: (n: number, t: number) => `${t}-இல் ${n} மீதம்`,
    all: "அனைத்து பொருட்கள்",
    exceptions: "விதிவிலக்குகள்",
    none: "வேறுபாடுகள் இல்லை.",
    heads: [
      "இடம்",
      "பொருள்",
      "எதிர்பார்த்தது",
      "முதல் எண்ணிக்கை",
      "மறு எண்ணிக்கை",
      "இறுதி",
      "வேறுபாடு",
    ],
    recount: "மறு எண்ணிக்கை தேவை",
    pending: "நிலுவையில்",
    supplierName: "சப்ளையர் சரிபார்ப்பு",
    question: (item: string, site: string) =>
      `${site} இடத்திற்கு ${item} எத்தனை யூனிட் வழங்க முடியும்?`,
    answer: "வழங்கக்கூடிய அளவு",
    save: "பதில் சேமி",
    preview: "முன்னோட்டம் மட்டும். சப்ளையருக்கு எதுவும் அனுப்பப்படவில்லை.",
    saved: "இந்த முன்னோட்டத்தில் மட்டும் பதிவானது.",
    noItem: "இன்னும் கேட்க பொருள் இல்லை.",
    lang: "English",
    snapshot: "புதிய சரக்கு பட்டியல்",
    snapshotNote:
      "கடைசியாக உறுதி செய்யப்பட்ட அளவுகள் புதிய எதிர்பார்ப்புகள். நிலுவையில் உள்ள பொருட்கள் பழைய எதிர்பார்ப்பை வைத்திருக்கும். புதிய சரிபார்ப்பாளர்களையும் கடைசி நேரத்தையும் தேர்ந்தெடுத்து தொடங்குங்கள்.",
    follow: (n: number) => `வேறுபாடுகள் மற்றும் நிலுவை (${n})`,
    records: (n: number) => `அனைத்து பதிவுகள் (${n})`,
    dataset: "தரவுத்தொகுப்பு பெயர்",
    cancel: "ரத்து செய்",
    saving: "சேமிக்கிறது…",
    openSaved: "சேமித்த தரவை திற",
    saveNext: "சேமித்து அடுத்த எண்ணிக்கையை தயார் செய்",
    leadPreview: "தள மேலாளர் எண்ணிக்கை முன்னோட்டம்",
  },
} as const;

function SupplierView({
  row,
  language,
}: {
  row: Result;
  language: "ta" | "en";
}) {
  const words = reportCopy[language];
  const [units, enter] = useState("");
  const [saved, mark] = useState(false);
  return (
    <div className="stock-supplier" lang={language}>
      <h3>{words.supplierName}</h3>
      <p className="stock-question">{words.question(row.item, row.site)}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (units) mark(true);
        }}
      >
        <label>
          {words.answer}
          <input
            inputMode="numeric"
            autoComplete="off"
            value={units}
            placeholder="0"
            maxLength={8}
            onChange={(e) => {
              if (/^\d{0,8}$/.test(e.target.value)) {
                enter(e.target.value);
                mark(false);
              }
            }}
          />
        </label>
        <button type="submit" disabled={!units}>
          {words.save}
        </button>
      </form>
      {saved && <p role="status">{words.saved}</p>}
      <small>{words.preview}</small>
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
  const [language, setLanguage] = useState<"ta" | "en">("en");
  const [view, setView] = useState<"lead" | "finance" | "supplier">(
    "finance",
  );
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
  const words = reportCopy[language];
  const views = ["lead", "finance", "supplier"] as const;
  const labels = { lead: words.lead, finance: words.finance, supplier: words.supplier };
  function tabKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const at = views.indexOf(view);
    const next =
      views[
        (at + (e.key === "ArrowRight" ? 1 : views.length - 1)) % views.length
      ];
    setView(next);
    document.getElementById("stock-tab-" + next)?.focus();
  }
  const pending = rows.filter((r) => r.final === null).length;
  const differences = rows.filter((r) => r.status === "variance").length;
  const remaining = rows.filter((r) => r.status === "recount").length;
  const follow = rows.filter((r) => r.status !== "matched");
  const subset = exceptions && follow.length ? follow : rows;
  const spec = stockSpec(app.html);
  const leadScope: Snapshot | null = spec
    ? {
        data: {
          [spec.source]: rows.map((r) => ({
            [spec.key]: r.id,
            [spec.site]: r.site,
            [spec.item]: r.item,
            [spec.expected]: r.expected,
          })),
        },
        links: [],
      }
    : null;
  const target = rows.find((r) => r.status === "variance") ?? rows[0];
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
    <section
      className="stock-report"
      aria-label={words.reconcile}
      lang={language}
    >
      <div className="stock-heading">
        <h2>
          {app.state.completedAt
            ? words.complete
            : app.closedAt
              ? words.partial
              : words.reconcile}
        </h2>
        <button
          onClick={() => setLanguage(language === "ta" ? "en" : "ta")}
          aria-label={language === "ta" ? "Switch to English" : "தமிழுக்கு மாற்று"}
        >
          {words.lang}
        </button>
        {app.closedAt && again && (
          <button
            onClick={() => {
              edit(!runAgain);
              setView("finance");
            }}
            aria-expanded={runAgain}
          >
            <RotateCcw size={14} />
            {words.next}
          </button>
        )}
        {app.closedAt && reuse && (
          <button onClick={reuse}>
            {words.reuse} <ArrowRight size={15} />
          </button>
        )}
      </div>
      <div className="stock-views" role="tablist" aria-label={words.tabs}>
        {views.map((name) => (
          <button
            key={name}
            id={"stock-tab-" + name}
            role="tab"
            aria-selected={view === name}
            aria-controls={"stock-panel-" + name}
            tabIndex={view === name ? 0 : -1}
            onClick={() => setView(name)}
            onKeyDown={tabKey}
          >
            {labels[name]}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="stock-panel-finance"
        aria-labelledby="stock-tab-finance"
        tabIndex={0}
        hidden={view !== "finance"}
      >
          {runAgain && (
            <section className="stock-next">
              <h3>{words.snapshot}</h3>
              <p>{words.snapshotNote}</p>
              <div className="stock-filter">
                <button
                  disabled={!follow.length || !!created || busy}
                  aria-pressed={!!follow.length && exceptions}
                  onClick={() => restrict(true)}
                >
                  {words.follow(follow.length)}
                </button>
                <button
                  disabled={!!created || busy}
                  aria-pressed={!follow.length || !exceptions}
                  onClick={() => restrict(false)}
                >
                  {words.records(rows.length)}
                </button>
              </div>
              <label>
                {words.dataset}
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
                  {words.cancel}
                </button>
                <button
                  className="u-primary"
                  disabled={busy || !title.trim()}
                  onClick={save}
                >
                  {busy
                    ? words.saving
                    : created
                      ? words.openSaved
                      : words.saveNext}
                </button>
              </div>
              {problem && <p role="alert">{problem}</p>}
            </section>
          )}
          <p>
            {words.settled(
              rows.length - pending,
              rows.length,
              pending,
              differences,
            )}
          </p>
          {child && (
            <p className="stock-child">
              <RotateCcw size={15} />
              {child.closedAt
                ? words.recountDone
                : app.closedAt
                  ? words.recountClosed
                  : words.recountOpen}{" "}
              · {words.remaining(remaining, child.items.length)}
            </p>
          )}
          <div className="stock-filter">
            {[words.all, words.exceptions].map((label, i) => (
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
                {words.heads.map((v) => (
                  <TableHead key={v}>{v}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows
                .filter(
                  (row) =>
                    !only ||
                    row.recount !== null ||
                    row.status === "recount",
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
                        ? words.recount
                        : r.status === "pending"
                          ? words.pending
                          : (r.variance! > 0 ? "+" : "") + r.variance}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
          {only && !child?.items.length && <p>{words.none}</p>}
      </div>
      <div
        role="tabpanel"
        id="stock-panel-lead"
        aria-labelledby="stock-tab-lead"
        tabIndex={0}
        aria-label={words.leadPreview}
        hidden={view !== "lead"}
      >
        {spec && leadScope ? (
          <StockCounter
            spec={spec}
            scope={leadScope}
            language={language}
            hideSwitch
          />
        ) : (
          <p>{words.noItem}</p>
        )}
      </div>
      <div
        role="tabpanel"
        id="stock-panel-supplier"
        aria-labelledby="stock-tab-supplier"
        tabIndex={0}
        hidden={view !== "supplier"}
      >
        {target ? (
          <SupplierView row={target} language={language} />
        ) : (
          <p>{words.noItem}</p>
        )}
      </div>
    </section>
  );
}
