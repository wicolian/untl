import { suggestLinks } from "./suggestLinks";
import { plural } from "./plural";
import { clipUnits } from "./text";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, FormEvent, ReactNode } from "react";
import Papa from "papaparse";
import {
  AlertTriangle,
  AppWindow,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Database,
  Eye,
  EyeOff,
  FileBraces,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Link,
  MessageSquare,
  Mic,
  Plug,
  RefreshCw,
  Plus,
  Search,
  Snowflake,
  Sparkles,
  Trash,
  Upload,
  X,
} from "lucide-react";
import { api } from "./api";
import { addLink, isLinked, linkTargets, matchLine, removeLink } from "./links";
import type { ContextData, DataRow, Dataset, Edge, Provider } from "./v2types";
import "./connections.css";
import { MobbinConnection } from "./Mobbin";
import ProductViews from "./ProductViews";
import LiveConnect, { isLiveSource } from "./LiveSources";
import { closeDialog, openDialog } from "./dialog";
import { copyText } from "./clipboard";
import {
  CATALOGUE,
  ENGINES,
  JOBS,
  SUGGESTED,
  connectionString,
  generatePassword,
  jobLabel,
  pluralName,
  proposeName,
  readOnlySnippet,
  type Engine,
  type FlowKind,
  type SourceEntry,
} from "./connectData";
import {
  HealthDot,
  healthLabel,
  useSourceHealth,
} from "./SourceHealth";
import SourceLogo from "./SourceLogo";
import type { Suggestion } from "./suggestLinks";

type Cell = string | number | boolean | null;
type Source =
  | "genie"
  | "snowflake"
  | "sheets"
  | "csv"
  | "json"
  | "fireflies"
  | "slack"
  | "openapi"
  | "mcp"
  | "hubspot"
  | "salesforce"
  | "zendesk"
  | "intercom"
  | "stripe"
  | "linear"
  | "notion"
  | "airtable"
  | "mysql"
  | "bigquery"
  | "posthog"
  | "gong";
type Remote = "genie" | "snowflake" | "sheets";
type Sample = {
  provider: Source;
  fields: string[];
  rows: DataRow[];
  description: string;
  origin: string;
  name: string;
};
type ConnectReply = {
  fields: string[];
  rows: DataRow[];
  description: string;
  origin: string;
};

const MAX_RECORDS = 500;
const MAX_FIELDS = 40;
const MAX_BYTES = 5 * 1024 * 1024;

const PROVIDER_LABEL: Record<Provider, string> = {
  genie: "Databricks Genie",
  snowflake: "Snowflake semantic view",
  sheets: "Google Sheets",
  csv: "CSV file",
  json: "JSON",
  result: "App result",
  product: "Product snapshot",
  fireflies: "Fireflies call recordings",
  slack: "Slack messages",
  openapi: "OpenAPI endpoint",
  mcp: "MCP tool",
  hubspot: "HubSpot records",
  salesforce: "Salesforce records",
  zendesk: "Zendesk tickets",
  intercom: "Intercom conversations",
  stripe: "Stripe records",
  linear: "Linear issues",
  notion: "Notion pages",
  airtable: "Airtable records",
  mysql: "MySQL rows",
  bigquery: "BigQuery rows",
  posthog: "PostHog events",
  gong: "Gong calls",
};

const SOURCES: {
  id: Source;
  title: string;
  line: string;
  icon: ReactNode;
}[] = [
  {
    id: "genie",
    title: "Databricks Genie",
    line: "Ask a Genie space one question and keep the answer table.",
    icon: <Sparkles size={18} />,
  },
  {
    id: "snowflake",
    title: "Snowflake semantic view",
    line: "Pull named dimensions and metrics from one semantic view.",
    icon: <Snowflake size={18} />,
  },
  {
    id: "sheets",
    title: "Google Sheets",
    line: "Read one range from one spreadsheet.",
    icon: <FileSpreadsheet size={18} />,
  },
  {
    id: "fireflies",
    title: "Call recordings (Fireflies)",
    line: "Keep recent meetings as Call records you can refresh.",
    icon: <Mic size={18} />,
  },
  {
    id: "slack",
    title: "Slack channels",
    line: "Keep messages from chosen channels. Read only.",
    icon: <MessageSquare size={18} />,
  },
  {
    id: "csv",
    title: "CSV file",
    line: "Upload or paste a table. Review fields before saving.",
    icon: <FileText size={18} />,
  },
  {
    id: "json",
    title: "JSON array",
    line: "Paste or upload an array of flat records.",
    icon: <FileBraces size={18} />,
  },
];

/* ---------- small data helpers ---------- */

const text = (v: Cell | undefined) =>
  v === null || v === undefined ? "" : String(v);
const blank = (v: Cell | undefined) =>
  v === null || v === undefined || (typeof v === "string" && v.trim() === "");

function isUnique(rows: DataRow[], field: string): boolean {
  if (rows.length === 0) return false;
  const seen = new Set<string>();
  for (const r of rows) {
    const v = r[field];
    if (blank(v)) return false;
    const k = text(v);
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

function slug(name: string): string {
  return (
    name
      .replace(/\.[a-z0-9]+$/i, "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "data"
  );
}

function when(n: number): string {
  const ms = n < 1e12 ? n * 1000 : n;
  return new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

function toCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  return JSON.stringify(v);
}

function checkSize(fields: string[], rows: DataRow[]) {
  if (rows.length === 0)
    throw new Error("No records found. Check the source has data rows.");
  if (rows.length > MAX_RECORDS)
    throw new Error(
      `This has ${plural(rows.length, "record")}. Untl keeps at most ${MAX_RECORDS}. Filter it down and try again.`,
    );
  if (fields.length === 0) throw new Error("No columns found.");
}

/** Headers trimmed, blanks named, repeats numbered. Numeric columns become numbers. */
function fromTable(headers: string[], body: string[][]) {
  const used = new Map<string, number>();
  const fields = headers.map((h, i) => {
    const base = h.trim() || `column_${i + 1}`;
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n === 0 ? base : `${base}_${n + 1}`;
  });
  const numeric = fields.map((_, i) => {
    let any = false;
    for (const r of body) {
      const v = (r[i] ?? "").trim();
      if (v === "") continue;
      if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v)) return false;
      any = true;
    }
    return any;
  });
  const rows = body
    .filter((r) => r.some((c) => c.trim() !== ""))
    .map((r) => {
      const row: DataRow = {};
      fields.forEach((f, i) => {
        const v = (r[i] ?? "").trim();
        row[f] = v === "" ? null : numeric[i] ? Number(v) : v;
      });
      return row;
    });
  return { fields, rows };
}

function parseCsv(raw: string) {
  const out = Papa.parse<string[]>(raw.replace(/^﻿/, ""), {
    skipEmptyLines: "greedy",
  });
  if (out.errors.length && out.data.length === 0)
    throw new Error(`Could not read this CSV: ${out.errors[0].message}`);
  const [headers, ...body] = out.data;
  if (!headers) throw new Error("This CSV is empty.");
  return fromTable(headers, body);
}

function parseJson(raw: string) {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(
      "This is not valid JSON. Check for a missing comma or quote.",
    );
  }
  if (!Array.isArray(value) && value && typeof value === "object") {
    const inner = Object.values(value as Record<string, unknown>).find(
      Array.isArray,
    );
    if (inner) value = inner;
  }
  if (!Array.isArray(value))
    throw new Error('Expected an array of records, like [{"id": 1}].');
  const fields: string[] = [];
  const rows: DataRow[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Every item in the array must be an object of fields.");
    const row: DataRow = {};
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
      if (!fields.includes(k)) fields.push(k);
      row[k] = toCell(v);
    }
    rows.push(row);
  }
  for (const r of rows) for (const f of fields) if (!(f in r)) r[f] = null;
  return { fields, rows };
}

/* ---------- sample pair ---------- */

const SAMPLE_TEAMS: DataRow[] = [
  { id: "T1", name: "Harbor Lights", city: "Chennai", lead: "Asha" },
  { id: "T2", name: "Quiet Engines", city: "Pune", lead: "Ravi" },
  { id: "T3", name: "Paper Kites", city: "Kochi", lead: "Meera" },
  { id: "T4", name: "North Desk", city: "Delhi", lead: "Kabir" },
];
const SAMPLE_REGS: DataRow[] = [
  ["R01", "T1", "Asha", "Lead"],
  ["R02", "T1", "Dev", "Engineer"],
  ["R03", "T1", "Nila", "Designer"],
  ["R04", "T2", "Ravi", "Lead"],
  ["R05", "T2", "Ishaan", "Engineer"],
  ["R06", "T3", "Meera", "Lead"],
  ["R07", "T3", "Tara", "Engineer"],
  ["R08", "T3", "Omar", "Analyst"],
  ["R09", "T4", "Kabir", "Lead"],
  ["R10", "T4", "Zoya", "Designer"],
].map(([id, team, person, role]) => ({
  registration_id: id,
  team_id: team,
  person,
  role,
}));

/* ---------- page ---------- */

export default function Connections({
  context,
  onRefresh,
  onUse,
  onPreview,
}: {
  context: ContextData;
  onRefresh: () => Promise<void>;
  onUse: (id: string) => void;
  onPreview?: (id: string) => void;
}) {
  const { datasets, edges, products = [] } = context;
  const attached = new Set(products.map((p) => p.datasetId));
  const snapshots = datasets.filter((d) => !attached.has(d.id));
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const health = useSourceHealth();
  const [flow, setFlow] = useState<"database" | "openapi" | "mcp" | null>(null);
  const [addPreset, setAddPreset] = useState<Source | null>(null);
  const [naming, setNaming] = useState<{
    datasets: Dataset[];
    edges?: Edge[];
    suggestions?: Suggestion[];
  } | null>(null);
  const [namingBusy, setNamingBusy] = useState(false);
  const [namingError, setNamingError] = useState("");

  const byId = useMemo(
    () => new Map(datasets.map((d) => [d.id, d])),
    [datasets],
  );
  const suggested = useMemo(
    () => suggestLinks(datasets, edges),
    [datasets, edges],
  );
  const [reviewing, review] = useState("");
  const [relation, rename] = useState("");
  const linkCount = (id: string) =>
    edges.filter((e) => e.fromId === id || e.toId === id).length;

  async function run(tag: string, work: () => Promise<unknown>) {
    setBusy(tag);
    setError("");
    try {
      await work();
      await onRefresh();
      setConfirm(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  const seed = () =>
    run("seed", async () => {
      const teams = await api<Dataset>("/api/datasets", {
        name: "teams",
        provider: "json",
        description:
          "Sample data. One record per hackathon team, with its home city and team lead.",
        fields: ["id", "name", "city", "lead"],
        rows: SAMPLE_TEAMS,
        key: "id",
        origin: "Untl sample",
      });
      const regs = await api<Dataset>("/api/datasets", {
        name: "registrations",
        provider: "json",
        description:
          "Sample data. One record per person registered, with the team they joined and their role.",
        fields: ["registration_id", "team_id", "person", "role"],
        rows: SAMPLE_REGS,
        key: "registration_id",
        origin: "Untl sample",
      });
      await addLink({
        fromId: regs.id,
        fromField: "team_id",
        toId: teams.id,
        toField: "id",
        label: "registered for",
      });
      setFresh(regs.id);
    });

  function openFlow(kind: FlowKind) {
    if (kind === "database" || kind === "openapi" || kind === "mcp") {
      setFlow(kind);
      return;
    }
    setAddPreset(kind as Source);
    setAdding(true);
  }

  async function loadSample() {
    setBusy("sample");
    setError("");
    try {
      const out = await api<{ datasets: Dataset[]; edges: Edge[] }>(
        "/api/sources/sample",
        {},
      );
      await onRefresh();
      setNaming({ datasets: out.datasets, edges: out.edges });
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load the sample data.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function afterSave(saved: Dataset) {
    setFlow(null);
    await onRefresh();
    const all = [...datasets.filter((d) => d.id !== saved.id), saved];
    const proposals = suggestLinks(all, edges).filter(
      (s) => s.fromId === saved.id || s.toId === saved.id,
    );
    if (proposals.length > 0) setNaming({ datasets: all, suggestions: proposals });
    else setFresh(saved.id);
  }

  async function confirmNaming() {
    if (!naming) return;
    if (!naming.suggestions) {
      setNaming(null);
      return;
    }
    setNamingBusy(true);
    setNamingError("");
    try {
      for (const s of naming.suggestions) {
        await addLink({
          fromId: s.fromId,
          fromField: s.fromField,
          toId: s.toId,
          toField: s.toField,
          label: "belongs to",
        });
      }
      await onRefresh();
      setNaming(null);
    } catch (e) {
      setNamingError(
        e instanceof Error ? e.message : "Could not save the links.",
      );
    } finally {
      setNamingBusy(false);
    }
  }

  const takenNames = [...snapshots, ...products].map((d) =>
    d.name.toLowerCase(),
  );

  return (
    <div className="cx">
      <header className="cx-head">
        <div className="cx-head-text">
          <h1 className="cx-title">Connections</h1>
          <p className="cx-sub">
            Choose what apps can read. Sync approved fields from your product or
            save a one-time snapshot.
          </p>
        </div>
        {datasets.length > 0 && (
          <button className="cx-btn" onClick={() => setAdding(true)}>
            <Plus size={16} /> Add data
          </button>
        )}
      </header>

      <MobbinConnection />

      <ConnectHome
        onOpen={openFlow}
        onSample={loadSample}
        sampleBusy={busy === "sample"}
        health={health}
      />

      <ProductViews
        products={products}
        datasets={byId}
        onRefresh={onRefresh}
        onUse={onUse}
        onPreview={onPreview}
        preview={(d) => <Preview fields={d.fields} rows={d.rows} />}
      />

      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
          <button
            className="u-icon"
            aria-label="Dismiss"
            onClick={() => setError("")}
          >
            <X size={14} />
          </button>
        </p>
      )}

      {datasets.length === 0 ? (
        <section className="cx-empty">
          <div className="cx-empty-icon">
            <Database size={22} />
          </div>
          <h2>Import a snapshot</h2>
          <p>
            Upload CSV or JSON, import once from Google Sheets, Snowflake or
            Databricks Genie, or keep Fireflies calls and Slack messages you
            can refresh. Review the fields before saving.
          </p>
          <div className="cx-empty-actions">
            <button className="cx-btn" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add data
            </button>
            <button
              className="u-link"
              onClick={seed}
              disabled={busy === "seed"}
            >
              {busy === "seed" ? "Adding samples…" : "Try two sample datasets"}
            </button>
          </div>
          <p className="cx-quiet">
            The samples link 4 fictional teams to 10 registrations.
          </p>
        </section>
      ) : snapshots.length > 0 ? (
        <section className="cx-section" aria-labelledby="cx-sets">
          <div className="cx-section-head">
            <h2 id="cx-sets">Saved snapshots</h2>
            <span className="cx-count">{snapshots.length}</span>
          </div>
          <ul className="cx-sets">
            {snapshots.map((d) => {
              const links = linkCount(d.id);
              const isOpen = open === d.id;
              return (
                <li
                  key={d.id}
                  className={"cx-set" + (fresh === d.id ? " cx-fresh" : "")}
                >
                  <div className="cx-set-main">
                    <div className="cx-set-icon">
                      <SourceIcon provider={d.provider} />
                    </div>
                    <div className="cx-set-text">
                      <div className="cx-set-name">
                        <strong>{d.name}</strong>
                        {d.origin === "Untl sample" && (
                          <span className="cx-tag">Sample</span>
                        )}
                      </div>
                      <p className="cx-meta">
                        {d.origin === "Disconnected product snapshot"
                          ? d.origin
                          : PROVIDER_LABEL[d.provider]}
                        , {plural(d.rows.length, "record")},{" "}
                        {plural(d.fields.length, "field")}
                        {d.key ? (
                          <>
                            , key <code>{d.key}</code>
                          </>
                        ) : (
                          ", no key"
                        )}
                        , saved {when(d.createdAt)}
                        {d.refreshedAt
                          ? `, refreshed ${when(d.refreshedAt)}`
                          : ""}
                      </p>
                      {d.description && (
                        <p className="cx-desc">{d.description}</p>
                      )}
                    </div>
                    <div className="cx-set-actions">
                      <button
                        className="cx-btn"
                        aria-expanded={isOpen}
                        onClick={() => setOpen(isOpen ? null : d.id)}
                      >
                        <ChevronDown
                          size={15}
                          className={isOpen ? "cx-flip" : ""}
                        />
                        {isOpen ? "Hide" : "Inspect"}
                      </button>
                      {isLiveSource(d.provider) && (
                        <button
                          className="cx-btn"
                          disabled={busy === `refresh-${d.id}`}
                          onClick={() =>
                            run(`refresh-${d.id}`, () =>
                              api(
                                `/api/datasets/${encodeURIComponent(d.id)}/refresh`,
                                {},
                              ),
                            )
                          }
                        >
                          <RefreshCw size={15} />
                          {busy === `refresh-${d.id}` ? "Refreshing…" : "Refresh"}
                        </button>
                      )}
                      <button className="cx-btn" onClick={() => onUse(d.id)}>
                        <AppWindow size={15} /> Use in new app
                      </button>
                      <button
                        className="u-icon"
                        aria-label={`Remove ${d.name}`}
                        onClick={() => setConfirm(d.id)}
                      >
                        <Trash size={15} />
                      </button>
                    </div>
                  </div>
                  {confirm === d.id && (
                    <Confirm
                      busy={busy === d.id}
                      action="Remove dataset"
                      onCancel={() => setConfirm(null)}
                      onConfirm={() =>
                        run(d.id, () =>
                          api(
                            `/api/datasets/${encodeURIComponent(d.id)}/remove`,
                            {},
                          ),
                        )
                      }
                    >
                      Remove <strong>{d.name}</strong>?{" "}
                      {links > 0 &&
                        `This also removes ${links} relationship${links > 1 ? "s" : ""}. `}
                      Apps you already shared keep their own copy.
                    </Confirm>
                  )}
                  {isOpen && <Preview fields={d.fields} rows={d.rows} />}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {datasets.length > 0 && (
        <section className="cx-section" aria-labelledby="cx-rels">
          <div className="cx-section-head">
            <h2 id="cx-rels">Relationships</h2>
            <span className="cx-count">{edges.length}</span>
          </div>
          <p className="cx-quiet cx-section-sub">
            Links describe how records connect. Each app still needs approval
            for the fields it uses.
          </p>
          {suggested.length > 0 && (
            <section
              className="cx-suggest"
              aria-label="Suggested relationships"
            >
              <h3>
                <Sparkles size={16} /> Suggested links
              </h3>
              <p className="cx-quiet">
                Based on field names and matching keys in your saved records.
                Review each link before adding it.
              </p>
              {suggested.map((link) => {
                const {
                  fromId,
                  fromField,
                  toId,
                  toField,
                  total,
                  matched,
                  missing,
                  unmatched,
                  distinct,
                  maxFanIn,
                  ambiguous,
                } = link;
                const from = byId.get(fromId)!,
                  to = byId.get(toId)!;
                const key = JSON.stringify([fromId, fromField, toId, toField]);
                const expanded = reviewing === key;
                return (
                  <article key={key}>
                    <div className="cx-proposal">
                      <span className="cx-edge-path">
                        <code>
                          {from.name}.{fromField}
                        </code>
                        <ArrowRight size={15} />
                        <code>
                          {to.name}.{toField}
                        </code>
                      </span>
                      <span className="cx-quiet">
                        {matched} of {total} match
                      </span>
                      <button
                        className="cx-btn"
                        aria-expanded={expanded}
                        disabled={!!busy}
                        onClick={() => {
                          review(expanded ? "" : key);
                          rename("Links to " + to.name);
                        }}
                      >
                        {expanded ? "Cancel" : "Review link"}
                      </button>
                    </div>
                    {ambiguous && (
                      <p className="cx-hint-warn">
                        More than one dataset matches this field. Check which
                        one owns these records.
                      </p>
                    )}
                    {expanded && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (busy || !relation.trim()) return;
                          if (
                            await run("edge-new", () =>
                              addLink({
                                fromId,
                                fromField,
                                toId,
                                toField,
                                label: relation.trim(),
                              }),
                            )
                          )
                            review("");
                        }}
                      >
                        <div className="cx-coverage">
                          <div
                            style={{ width: (100 * matched) / total + "%" }}
                          />
                        </div>
                        <p>
                          {matched} matching rows point to{" "}
                          {plural(distinct, "unique record")} in {to.name}.{" "}
                          {missing} blank and {unmatched} unmatched. Rows
                          without a match stay unlinked.
                        </p>
                        <p>
                          {maxFanIn > 1 ? (
                            <>
                              <strong>Many to one.</strong> Up to {maxFanIn}{" "}
                              rows share a record. Summing values from {to.name}{" "}
                              after joining could count them more than once.
                            </>
                          ) : (
                            <>
                              <strong>One to one in this snapshot.</strong> Each
                              matched row points to a different record.
                            </>
                          )}
                        </p>
                        <p className="cx-quiet">
                          This saves a relationship only. Assigned apps can
                          include matching {to.name} records when both joining
                          fields are approved.
                        </p>
                        <div className="cx-edge-foot">
                          <label className="cx-field cx-grow">
                            <span className="cx-label">Relationship name</span>
                            <input
                              className="cx-input"
                              value={relation}
                              disabled={!!busy}
                              onChange={(e) => rename(e.target.value)}
                              maxLength={256}
                              required
                            />
                          </label>
                          <button
                            type="submit"
                            className="u-primary"
                            disabled={!!busy || !relation.trim()}
                          >
                            {busy === "edge-new" ? "Adding…" : "Confirm link"}
                          </button>
                        </div>
                      </form>
                    )}
                  </article>
                );
              })}
            </section>
          )}
          <RelationMap datasets={datasets} edges={edges} hot={hot} />
          {edges.length > 0 && (
            <ul className="cx-edges">
              {edges.map((e) => {
                const from = byId.get(e.fromId);
                const to = byId.get(e.toId);
                if (!from || !to) return null;
                const tag = "edge:" + e.id;
                return (
                  <li
                    key={e.id}
                    className="cx-edge"
                    onMouseEnter={() => setHot(e.id)}
                    onMouseLeave={() => setHot(null)}
                  >
                    <div className="cx-edge-row">
                      <Link size={15} className="cx-quiet-icon" />
                      <span className="cx-edge-path">
                        <code>
                          {from.name}.{e.fromField}
                        </code>
                        <ArrowRight size={13} />
                        <code>
                          {to.name}.{e.toField}
                        </code>
                      </span>
                      <span className="cx-edge-label">{e.label}</span>
                      <span className="cx-quiet cx-edge-match">
                        {matchLine(from, e.fromField, to, e.toField)}
                      </span>
                      <button
                        className="u-icon"
                        aria-label={`Remove link ${from.name} to ${to.name}`}
                        onClick={() => setConfirm(tag)}
                      >
                        <Trash size={15} />
                      </button>
                    </div>
                    {confirm === tag && (
                      <Confirm
                        busy={busy === tag}
                        action="Remove link"
                        onCancel={() => setConfirm(null)}
                        onConfirm={() =>
                          run(tag, () => removeLink(e.id))
                        }
                      >
                        New apps will no longer know that {from.name} {e.label}{" "}
                        {to.name}. Both datasets stay.
                      </Confirm>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <EdgeForm
            datasets={datasets}
            edges={edges}
            busy={busy === "edge-new"}
            onAdd={(body) =>
              run("edge-new", () => addLink(body))
            }
          />
        </section>
      )}

      {adding && (
        <AddDialog
          taken={takenNames}
          initial={addPreset}
          onClose={() => {
            setAdding(false);
            setAddPreset(null);
          }}
          onSaved={async (d) => {
            await onRefresh();
            setFresh(d.id);
            setAdding(false);
            setAddPreset(null);
          }}
        />
      )}

      {flow === "database" && (
        <Dialog label="Connect a database" onClose={() => setFlow(null)}>
          <DatabaseFlow
            onClose={() => setFlow(null)}
            onDone={() => {
              setFlow(null);
              void onRefresh();
              void health.refresh();
            }}
          />
        </Dialog>
      )}
      {flow === "openapi" && (
        <Dialog label="Connect an OpenAPI source" onClose={() => setFlow(null)}>
          <OpenApiFlow
            taken={takenNames}
            onBack={() => setFlow(null)}
            onSaved={afterSave}
          />
        </Dialog>
      )}
      {flow === "mcp" && (
        <Dialog label="Connect an MCP server" onClose={() => setFlow(null)}>
          <McpFlow
            taken={takenNames}
            onBack={() => setFlow(null)}
            onSaved={afterSave}
          />
        </Dialog>
      )}
      {naming && (
        <NamingDialog
          datasets={naming.datasets}
          edges={naming.edges}
          suggestions={naming.suggestions}
          busy={namingBusy}
          error={namingError}
          onConfirm={() => void confirmNaming()}
          onClose={() => setNaming(null)}
        />
      )}
    </div>
  );
}

function SourceIcon({ provider }: { provider: Provider }) {
  switch (provider) {
    case "product":
      return <Plug size={17} />;
    case "genie":
      return <Sparkles size={17} />;
    case "snowflake":
      return <Snowflake size={17} />;
    case "sheets":
      return <FileSpreadsheet size={17} />;
    case "csv":
      return <FileText size={17} />;
    case "json":
      return <FileBraces size={17} />;
    case "fireflies":
      return <Mic size={17} />;
    case "slack":
      return <MessageSquare size={17} />;
    default:
      return <AppWindow size={17} />;
  }
}

function Confirm({
  children,
  action,
  busy,
  onCancel,
  onConfirm,
}: {
  children: ReactNode;
  action: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="cx-confirm" role="group" aria-live="polite">
      <p>{children}</p>
      <div className="cx-confirm-actions">
        <button className="cx-btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className="cx-danger" onClick={onConfirm} disabled={busy}>
          {busy ? "Removing…" : action}
        </button>
      </div>
    </div>
  );
}

function Preview({
  fields,
  rows,
  limit = 6,
}: {
  fields: string[];
  rows: DataRow[];
  limit?: number;
}) {
  if (fields.length === 0)
    return (
      <p className="cx-preview-empty">
        Approve at least one field to see what apps will receive.
      </p>
    );
  return (
    <div className="cx-preview">
      <div className="cx-table-wrap">
        <table className="cx-table">
          <thead>
            <tr>
              {fields.map((f) => (
                <th key={f} scope="col">
                  {f}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((r, i) => (
              <tr key={i}>
                {fields.map((f) => (
                  <td key={f} className={blank(r[f]) ? "cx-null" : ""}>
                    {blank(r[f]) ? "empty" : text(r[f])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cx-quiet">
        Showing {Math.min(limit, rows.length)} of{" "}
        {plural(rows.length, "record")}.
      </p>
    </div>
  );
}

/* ---------- relationship map ---------- */

const NW = 168;
const NH = 50;

function RelationMap({
  datasets,
  edges,
  hot,
}: {
  datasets: Dataset[];
  edges: Edge[];
  hot: string | null;
}) {
  const W = 776;
  const H = datasets.length <= 2 ? 150 : datasets.length <= 4 ? 230 : 290;
  const shown = datasets.slice(0, 12);
  const pos = new Map<string, { x: number; y: number }>();
  const n = shown.length;
  shown.forEach((d, i) => {
    if (n === 1) pos.set(d.id, { x: W / 2, y: H / 2 });
    else {
      const a = Math.PI + (i * 2 * Math.PI) / n;
      pos.set(d.id, {
        x: W / 2 + (W / 2 - NW / 2 - 12) * Math.cos(a),
        y: H / 2 + (H / 2 - NH / 2 - 12) * Math.sin(a),
      });
    }
  });
  const pairs = new Map<string, number>();
  const linked = new Set(edges.flatMap((e) => [e.fromId, e.toId]));
  const summary =
    edges.length === 0
      ? `${n} datasets, not linked yet`
      : `${n} datasets with ${edges.length} links`;

  return (
    <figure className="cx-map">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={summary}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <marker
            id="cx-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 1 L9 5 L0 9 z" className="cx-arrowhead" />
          </marker>
          <marker
            id="cx-arrow-hot"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 1 L9 5 L0 9 z" className="cx-arrowhead-hot" />
          </marker>
        </defs>
        {edges.map((e) => {
          const p = pos.get(e.fromId);
          const q = pos.get(e.toId);
          if (!p || !q) return null;
          const isHot = hot === e.id;
          const cls = "cx-link" + (isHot ? " cx-link-hot" : "");
          const label = `${e.fromField} → ${e.toField}`;
          if (e.fromId === e.toId) {
            const x = p.x + NW / 2 - 20;
            const y = p.y - NH / 2;
            return (
              <g key={e.id} className={cls}>
                <path
                  d={`M${x} ${y} C ${x + 10} ${y - 40}, ${x + 50} ${y - 10}, ${x + 20} ${y + 6}`}
                  fill="none"
                  markerEnd={`url(#${isHot ? "cx-arrow-hot" : "cx-arrow"})`}
                />
                <text x={x + 30} y={y - 26} className="cx-link-text">
                  {label}
                </text>
              </g>
            );
          }
          const key = [e.fromId, e.toId].sort().join("|");
          const k = pairs.get(key) ?? 0;
          pairs.set(key, k + 1);
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const len = Math.hypot(dx, dy) || 1;
          const off = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 16;
          const ox = (-dy / len) * off;
          const oy = (dx / len) * off;
          const clip = (sx: number, sy: number) =>
            Math.min(
              NW / 2 / Math.max(Math.abs(sx), 1e-6),
              NH / 2 / Math.max(Math.abs(sy), 1e-6),
            );
          const t = clip(dx, dy) + 3 / len;
          const x1 = p.x + ox + dx * t;
          const y1 = p.y + oy + dy * t;
          const x2 = q.x + ox - dx * t;
          const y2 = q.y + oy - dy * t;
          return (
            <g key={e.id} className={cls}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                markerEnd={`url(#${isHot ? "cx-arrow-hot" : "cx-arrow"})`}
              />
              <text
                x={(x1 + x2) / 2}
                y={(y1 + y2) / 2 - 6}
                textAnchor="middle"
                className="cx-link-text"
              >
                {label}
              </text>
            </g>
          );
        })}
        {shown.map((d) => {
          const p = pos.get(d.id)!;
          const name =
            d.name.length > 20 ? clipUnits(d.name, 19) + "…" : d.name;
          return (
            <g
              key={d.id}
              className={"cx-node" + (linked.has(d.id) ? "" : " cx-node-alone")}
              transform={`translate(${p.x - NW / 2} ${p.y - NH / 2})`}
            >
              <title>{d.name}</title>
              <rect width={NW} height={NH} rx={9} />
              <text x={14} y={21} className="cx-node-name">
                {name}
              </text>
              <text x={14} y={38} className="cx-node-meta">
                {plural(d.rows.length, "record")}
                {d.key ? `, key ${d.key}` : ""}
              </text>
            </g>
          );
        })}
      </svg>
      {datasets.length > shown.length && (
        <figcaption className="cx-quiet">
          The map shows the first {shown.length} datasets. Every link is listed
          below.
        </figcaption>
      )}
      {edges.length === 0 && datasets.length > 1 && (
        <figcaption className="cx-quiet">
          No links yet. Add one below so apps can join these datasets.
        </figcaption>
      )}
    </figure>
  );
}

function EdgeForm({
  datasets,
  edges,
  busy,
  onAdd,
}: {
  datasets: Dataset[];
  edges: Edge[];
  busy: boolean;
  onAdd: (body: Omit<Edge, "id">) => Promise<boolean>;
}) {
  const uid = useId();
  const [fromId, setFromId] = useState("");
  const [fromField, setFromField] = useState("");
  const [toId, setToId] = useState("");
  const [toField, setToField] = useState("");
  const [label, setLabel] = useState("");

  const from = datasets.find((d) => d.id === fromId);
  const to = datasets.find((d) => d.id === toId);
  const targets = useMemo(() => linkTargets(to), [to]);

  useEffect(() => {
    setToField(targets[0] ?? "");
  }, [targets]);

  const dupe = isLinked(edges, { fromId, fromField, toId, toField });
  const ready =
    !!from && !!to && !!fromField && !!toField && label.trim() !== "" && !dupe;

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!ready) return;
    if (
      await onAdd({ fromId, fromField, toId, toField, label: label.trim() })
    ) {
      setFromField("");
      setLabel("");
    }
  }

  return (
    <form className="cx-edge-form" onSubmit={submit}>
      <p className="cx-form-title">Add a link</p>
      <div className="cx-edge-grid">
        <label className="cx-field">
          <span className="cx-label">Records in</span>
          <select
            className="cx-input"
            value={fromId}
            onChange={(e) => {
              setFromId(e.target.value);
              setFromField("");
            }}
          >
            <option value="">Choose dataset</option>
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="cx-field">
          <span className="cx-label">use the field</span>
          <select
            className="cx-input"
            value={fromField}
            disabled={!from}
            onChange={(e) => setFromField(e.target.value)}
          >
            <option value="">Choose field</option>
            {from?.fields.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
        <label className="cx-field">
          <span className="cx-label">to point to one record in</span>
          <select
            className="cx-input"
            value={toId}
            onChange={(e) => setToId(e.target.value)}
          >
            <option value="">Choose dataset</option>
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="cx-field">
          <span className="cx-label">by its saved key</span>
          <select
            className="cx-input"
            value={toField}
            disabled={!to || targets.length === 0}
            onChange={(e) => setToField(e.target.value)}
          >
            {targets.length === 0 && (
              <option value="">Choose a dataset with a key</option>
            )}
            {targets.map((f) => (
              <option key={f} value={f}>
                {f}
                {to?.key === f ? " (key)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="cx-edge-foot">
        <label className="cx-field cx-grow" htmlFor={`${uid}-label`}>
          <span className="cx-label">What the link means</span>
          <input
            id={`${uid}-label`}
            className="cx-input"
            value={label}
            maxLength={60}
            placeholder={
              from && to
                ? `${from.name} belongs to ${to.name}`
                : "registered for"
            }
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <button className="u-primary" type="submit" disabled={!ready || busy}>
          {busy ? "Linking…" : "Add link"}
        </button>
      </div>
      {to && targets.length === 0 && (
        <p className="cx-hint-warn">
          <AlertTriangle size={14} /> {to.name} has no field with a different,
          non-empty value in every record, so nothing can point to it. Add it
          again with a unique key.
        </p>
      )}
      {dupe && <p className="cx-hint-warn">This link already exists.</p>}
      {from && to && fromField && toField && !dupe && (
        <p className="cx-quiet">
          {matchLine(from, fromField, to, toField)}: records in {from.name}{" "}
          whose {fromField} is found in {to.name}.{toField}.
        </p>
      )}
    </form>
  );
}

/* ---------- add dialog ---------- */

function Dialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) openDialog(d);
    return () => {
      if (d?.open) closeDialog(d);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="cx-dialog"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <button className="u-icon cx-close" aria-label="Close" onClick={onClose}>
        <X size={18} />
      </button>
      {children}
    </dialog>
  );
}

function AddDialog({
  taken,
  initial,
  onClose,
  onSaved,
}: {
  taken: string[];
  initial?: Source | null;
  onClose: () => void;
  onSaved: (d: Dataset) => Promise<void>;
}) {
  return (
    <Dialog label="Add data" onClose={onClose}>
      <AddDataSteps taken={taken} initial={initial} onSaved={onSaved} />
    </Dialog>
  );
}

/**
 * The add-data steps without a frame: choose a source, read or fetch a
 * sample, approve fields, save. Settings > Connections shows it in a dialog;
 * the business map shows it in a sheet over the canvas.
 */
export function AddDataSteps({
  taken,
  initial,
  onSaved,
  title = "Add data",
  sub = "Choose where it comes from. Next you approve the fields apps may read.",
  footer,
}: {
  /** Names already in use, lowercase. */
  taken: string[];
  /** A source to open on, when a card picked one. */
  initial?: Source | null;
  onSaved: (d: Dataset) => Promise<void>;
  title?: string;
  sub?: string;
  /** Shown under the source list on the first step only. */
  footer?: ReactNode;
}) {
  const [source, setSource] = useState<Source | null>(initial ?? null);
  const [sample, setSample] = useState<Sample | null>(null);

  return (
    <>
      {sample ? (
        <Review
          sample={sample}
          taken={taken}
          onBack={() => setSample(null)}
          onSaved={onSaved}
        />
      ) : source === "genie" ||
        source === "snowflake" ||
        source === "sheets" ? (
        <Connect
          provider={source}
          onBack={() => setSource(null)}
          onFetched={setSample}
        />
      ) : source && isLiveSource(source) ? (
        <LiveConnect
          provider={source}
          onBack={() => setSource(null)}
          onFetched={setSample}
          head={(title, sub, back) => (
            <DialogHead
              title={title}
              sub={sub}
              onBack={back}
              step="Step 1 of 2"
            />
          )}
        />
      ) : source === "csv" || source === "json" ? (
        <FileStep
          kind={source}
          onBack={() => setSource(null)}
          onRead={setSample}
        />
      ) : (
        <div className="cx-step">
          <DialogHead title={title} sub={sub} />
          <div className="cx-sources">
            {SOURCES.map((s) => (
              <button
                key={s.id}
                className="cx-source"
                onClick={() => setSource(s.id)}
              >
                <span className="cx-source-icon">{s.icon}</span>
                <span className="cx-source-text">
                  <strong>{s.title}</strong>
                  <span>{s.line}</span>
                </span>
                <ArrowRight size={15} className="cx-quiet-icon" />
              </button>
            ))}
          </div>
          {footer}
        </div>
      )}
    </>
  );
}

function DialogHead({
  title,
  sub,
  onBack,
  step,
}: {
  title: string;
  sub: string;
  onBack?: () => void;
  step?: string;
}) {
  return (
    <header className="cx-dialog-head">
      {onBack && (
        <button type="button" className="cx-back" onClick={onBack}>
          <ChevronLeft size={15} /> Back
        </button>
      )}
      {step && <span className="cx-step-tag">{step}</span>}
      <h2 className="cx-dialog-title">{title}</h2>
      <p className="cx-sub">{sub}</p>
    </header>
  );
}

const CONNECT_COPY: Record<
  Remote,
  {
    title: string;
    host?: { label: string; hint: string; placeholder: string };
    resource: { label: string; hint: string; placeholder: string };
    question: { label: string; hint: string; placeholder: string };
    token: { label: string; hint: string };
    note: string;
  }
> = {
  genie: {
    title: "Ask Databricks Genie",
    host: {
      label: "Workspace URL",
      hint: "The address you open Databricks at.",
      placeholder: "https://adb-1234567890123456.7.azuredatabricks.net",
    },
    resource: {
      label: "Genie space ID",
      hint: "In the space URL after /genie/rooms/. You can paste the whole URL.",
      placeholder: "01ef2a3b4c5d6e7f8a9b0c1d2e3f4a5b",
    },
    question: {
      label: "Question",
      hint: "Genie starts a new conversation with this question and runs its SQL. It can take up to a minute.",
      placeholder: "Registrations per team this month",
    },
    token: {
      label: "Access token",
      hint: "A Databricks personal access token or OAuth token that can use this space.",
    },
    note: "This creates a conversation in Genie. Untl imports the answer table and space description for your review.",
  },
  snowflake: {
    title: "Read a Snowflake semantic view",
    host: {
      label: "Account host",
      hint: "Your account address, without https://.",
      placeholder: "myorg-myaccount.snowflakecomputing.com",
    },
    resource: {
      label: "Semantic view",
      hint: "Full name: database, schema and view.",
      placeholder: "ANALYTICS.EVENTS.REGISTRATIONS_VIEW",
    },
    question: {
      label: "Dimensions",
      hint: "Dimension names from the view, separated by commas. To add metrics, put them after a bar: dimensions | metrics.",
      placeholder: "teams.team_name, teams.city | registrations.total_people",
    },
    token: {
      label: "OAuth access token",
      hint: "A short-lived Snowflake OAuth token for a role that can read this view.",
    },
    note: "Untl builds the query from these names. You cannot send your own SQL.",
  },
  sheets: {
    title: "Read Google Sheets",
    resource: {
      label: "Spreadsheet ID",
      hint: "The long part of the URL between /d/ and /edit. You can paste the whole URL.",
      placeholder: "1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvWxYz",
    },
    question: {
      label: "Range",
      hint: "An A1 range. The first row must be the column names.",
      placeholder: "Sheet1!A1:F200",
    },
    token: {
      label: "OAuth access token",
      hint: "A Google OAuth token with read-only Sheets access.",
    },
    note: "Untl reads this one range once.",
  },
};

function tidyResource(provider: Remote, v: string): string {
  const s = v.trim();
  if (provider === "sheets") {
    const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : s;
  }
  if (provider === "genie") {
    const m = s.match(/\/rooms\/([A-Za-z0-9]+)/);
    return m ? m[1] : s;
  }
  return s;
}

function tidyHost(provider: Remote, v: string): string {
  const s = v.trim().replace(/\/+$/, "");
  if (provider === "snowflake") return s.replace(/^https?:\/\//i, "");
  if (provider === "genie" && s && !/^https?:\/\//i.test(s))
    return "https://" + s;
  return s;
}

function Connect({
  provider,
  onBack,
  onFetched,
}: {
  provider: Remote;
  onBack: () => void;
  onFetched: (s: Sample) => void;
}) {
  const uid = useId();
  const copy = CONNECT_COPY[provider];
  const [host, setHost] = useState("");
  const [resource, setResource] = useState("");
  const [question, setQuestion] = useState("");
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // The token lives in this component only. Clear it when the step closes.
  useEffect(() => () => setToken(""), []);

  const ready =
    (!copy.host || host.trim() !== "") &&
    resource.trim() !== "" &&
    question.trim() !== "" &&
    token.trim() !== "";

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!ready || busy) return;
    const secret = token.trim();
    setToken("");
    setShow(false);
    setBusy(true);
    setError("");
    try {
      const res = tidyResource(provider, resource);
      const out = await api<ConnectReply>("/api/connect", {
        provider,
        host: copy.host ? tidyHost(provider, host) : "",
        resource: res,
        question: question.trim(),
        token: secret,
      });
      checkSize(out.fields, out.rows);
      onFetched({
        provider,
        fields: out.fields,
        rows: out.rows,
        description: out.description,
        origin: out.origin || res,
        name: slug(
          provider === "snowflake" ? (res.split(".").pop() ?? res) : question,
        ),
      });
    } catch (e) {
      setError(
        (e instanceof Error ? e.message : "Could not fetch data.") +
          " The token was cleared for safety. Paste it again to retry.",
      );
    } finally {
      setBusy(false);
    }
  }

  const field = (
    key: "host" | "resource" | "question",
    value: string,
    set: (v: string) => void,
  ) => {
    const c = copy[key];
    if (!c) return null;
    return (
      <div className="cx-field">
        <label className="cx-label" htmlFor={`${uid}-${key}`}>
          {c.label}
        </label>
        <input
          id={`${uid}-${key}`}
          className="cx-input"
          value={value}
          placeholder={c.placeholder}
          spellCheck={false}
          autoComplete="off"
          aria-describedby={`${uid}-${key}-hint`}
          onChange={(e) => set(e.target.value)}
        />
        <p id={`${uid}-${key}-hint`} className="cx-hint">
          {c.hint}
        </p>
      </div>
    );
  };

  return (
    <form className="cx-step" onSubmit={submit} autoComplete="off">
      <DialogHead
        title={copy.title}
        sub={copy.note}
        onBack={onBack}
        step="Step 1 of 2"
      />
      {field("host", host, setHost)}
      {field("resource", resource, setResource)}
      {field("question", question, setQuestion)}
      <div className="cx-field">
        <label className="cx-label" htmlFor={`${uid}-token`}>
          {copy.token.label}
        </label>
        <div className="cx-secret">
          <KeyRound size={15} className="cx-quiet-icon" />
          <input
            id={`${uid}-token`}
            className="cx-input cx-secret-input"
            type={show ? "text" : "password"}
            value={token}
            spellCheck={false}
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            aria-describedby={`${uid}-token-hint`}
            onChange={(e) => setToken(e.target.value)}
          />
          <button
            type="button"
            className="u-icon"
            aria-label={show ? "Hide token" : "Show token"}
            onClick={() => setShow(!show)}
          >
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
        <p id={`${uid}-token-hint`} className="cx-hint">
          {copy.token.hint} It is sent once for this pull, then cleared. Untl
          never saves it.
        </p>
      </div>
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        <span className="cx-quiet">
          At most {MAX_RECORDS} records and {MAX_FIELDS} fields.
        </span>
        <button className="u-primary" type="submit" disabled={!ready || busy}>
          {busy ? "Fetching sample…" : "Fetch sample"}
        </button>
      </footer>
    </form>
  );
}

function FileStep({
  kind,
  onBack,
  onRead,
}: {
  kind: "csv" | "json";
  onBack: () => void;
  onRead: (s: Sample) => void;
}) {
  const uid = useId();
  const [paste, setPaste] = useState("");
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  function take(raw: string, origin: string) {
    setError("");
    try {
      const { fields, rows } = kind === "csv" ? parseCsv(raw) : parseJson(raw);
      checkSize(fields, rows);
      onRead({
        provider: kind,
        fields,
        rows,
        description: "",
        origin,
        // Files name the dataset from the file name; pasted rows from their
        // first column, so the default is never just "data".
        name: slug(origin === "Pasted" ? (fields[0] ?? "") : origin),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read this data.");
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError("This file is over 5 MB. Trim it and try again.");
      return;
    }
    take(await file.text(), file.name);
  }

  return (
    <div className="cx-step">
      <DialogHead
        title={kind === "csv" ? "Upload a CSV" : "Add a JSON array"}
        sub="It is read in this browser. Nothing is sent until you approve fields and save."
        onBack={onBack}
        step="Step 1 of 2"
      />
      <div
        className={"cx-drop" + (drag ? " cx-drop-on" : "")}
        onDragOver={(e: DragEvent) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e: DragEvent) => {
          e.preventDefault();
          setDrag(false);
          void readFile(e.dataTransfer.files[0]);
        }}
      >
        <Upload size={18} className="cx-quiet-icon" />
        <p>Drop a {kind === "csv" ? ".csv" : ".json"} file here</p>
        <button
          type="button"
          className="cx-btn"
          onClick={() => input.current?.click()}
        >
          Choose file
        </button>
        <p className="cx-hint">
          Up to {MAX_RECORDS} records
          {kind === "csv" ? ", first row as column names" : ""}.
        </p>
        <input
          ref={input}
          type="file"
          className="cx-hidden"
          accept={kind === "csv" ? ".csv,text/csv" : ".json,application/json"}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            void readFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      <div className="cx-field">
        <label className="cx-label" htmlFor={`${uid}-paste`}>
          Or paste {kind === "csv" ? "CSV" : "JSON"}
        </label>
        <textarea
          id={`${uid}-paste`}
          className="cx-input cx-textarea"
          value={paste}
          spellCheck={false}
          placeholder={
            kind === "csv"
              ? "id,name,city\nT1,Harbor Lights,Chennai"
              : '[{"id": "T1", "name": "Harbor Lights"}]'
          }
          onChange={(e) => setPaste(e.target.value)}
        />
      </div>
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        <span />
        <button
          className="u-primary"
          disabled={paste.trim() === ""}
          onClick={() => take(paste, "Pasted")}
        >
          Read pasted data
        </button>
      </footer>
    </div>
  );
}

function Review({
  sample,
  taken,
  onBack,
  onSaved,
}: {
  sample: Sample;
  taken: string[];
  onBack: () => void;
  onSaved: (d: Dataset) => Promise<void>;
}) {
  const uid = useId();
  const [name, setName] = useState(() => {
    const base = sample.name;
    if (!taken.includes(base.toLowerCase())) return base;
    for (let i = 2; i < 100; i++) {
      const next = `${base}_${i}`;
      if (!taken.includes(next.toLowerCase())) return next;
    }
    return base;
  });
  const [meaning, setMeaning] = useState(sample.description);
  const [picked, setPicked] = useState<string[]>([]);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const info = useMemo(
    () =>
      sample.fields.map((f) => {
        const vals: string[] = [];
        let empty = 0;
        for (const r of sample.rows) {
          if (blank(r[f])) empty++;
          else if (vals.length < 3 && !vals.includes(text(r[f])))
            vals.push(text(r[f]));
        }
        return { f, vals, empty, unique: isUnique(sample.rows, f) };
      }),
    [sample],
  );

  const fields = sample.fields.filter((f) => picked.includes(f));
  const rows = useMemo(
    () =>
      sample.rows
        .map((r) => {
          const o: DataRow = {};
          for (const f of fields) o[f] = r[f] ?? null;
          return o;
        })
        .filter((r) => fields.some((f) => !blank(r[f]))),
    [sample, picked],
  );
  const dropped = sample.rows.length - rows.length;
  const keyOptions = info.filter((i) => picked.includes(i.f) && i.unique);

  useEffect(() => {
    if (key && !picked.includes(key)) setKey("");
  }, [picked, key]);

  const cleanName = name.trim();
  const nameError =
    cleanName === ""
      ? "Give it a name apps can refer to."
      : taken.includes(cleanName.toLowerCase())
        ? "A dataset with this name exists. Choose another."
        : "";
  const tooMany = fields.length > MAX_FIELDS;
  const missing =
    !cleanName
      ? "Add a name apps can refer to."
      : nameError
        ? nameError
        : meaning.trim() === ""
          ? "Add what this data means."
          : fields.length === 0
            ? "Approve at least one field."
            : tooMany
              ? `Pick at most ${MAX_FIELDS} fields.`
              : rows.length === 0
                ? "Approve a field with values in at least one record."
                : "";
  const ready = !missing;

  function toggle(f: string) {
    setPicked((p) => (p.includes(f) ? p.filter((x) => x !== f) : [...p, f]));
  }

  async function save(ev: FormEvent) {
    ev.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const keyOk = key && isUnique(rows, key) ? key : "";
      const saved = await api<Dataset>("/api/datasets", {
        name: cleanName,
        provider: sample.provider,
        description: meaning.trim(),
        fields,
        rows,
        key: keyOk,
        origin: sample.origin,
      });
      await onSaved(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
      setBusy(false);
    }
  }

  return (
    <form className="cx-step" onSubmit={save}>
      <DialogHead
        title="Approve what apps may read"
        sub={`${plural(sample.rows.length, "record")} and ${plural(sample.fields.length, "field")} from ${PROVIDER_LABEL[sample.provider]}. Nothing is checked yet: pick only the fields an app needs.`}
        onBack={onBack}
        step="Step 2 of 2"
      />

      <div className="cx-two">
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-name`}>
            Name
          </label>
          <input
            id={`${uid}-name`}
            className="cx-input"
            value={name}
            maxLength={60}
            aria-invalid={!!nameError}
            aria-describedby={`${uid}-name-hint`}
            onChange={(e) => setName(e.target.value)}
          />
          <p
            id={`${uid}-name-hint`}
            className={nameError && cleanName ? "cx-hint-warn" : "cx-hint"}
          >
            {nameError && cleanName
              ? nameError
              : `Apps read it as untl.data["${cleanName || "name"}"].`}
          </p>
        </div>
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-key`}>
            Unique key
          </label>
          <select
            id={`${uid}-key`}
            className="cx-input"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          >
            <option value="">No key</option>
            {keyOptions.map((i) => (
              <option key={i.f} value={i.f}>
                {i.f}
              </option>
            ))}
          </select>
          <p className="cx-hint">
            {keyOptions.length
              ? "One value per record. Other datasets can link to it."
              : "Approve a field with a different value in every record to use it as a key."}
          </p>
        </div>
      </div>

      <div className="cx-field">
        <label className="cx-label" htmlFor={`${uid}-meaning`}>
          What this data means
        </label>
        <textarea
          id={`${uid}-meaning`}
          className="cx-input cx-textarea cx-textarea-short"
          value={meaning}
          maxLength={500}
          placeholder="One record per person registered for the event, with their team and role."
          onChange={(e) => setMeaning(e.target.value)}
        />
        <p className="cx-hint">
          Apps are built from this. Say what one record is and anything a reader
          would misread.
        </p>
      </div>

      <fieldset className="cx-fields">
        <legend className="cx-fields-head">
          <span className="cx-label">Fields apps may read</span>
          <span className="cx-quiet">
            {fields.length} of {sample.fields.length} approved
            {tooMany && `, max ${MAX_FIELDS}`}
          </span>
          <span className="cx-fields-tools">
            <button
              type="button"
              className="u-link"
              onClick={() => setPicked(sample.fields.slice(0, MAX_FIELDS))}
            >
              Select all
            </button>
            <button
              type="button"
              className="u-link"
              onClick={() => setPicked([])}
            >
              Clear
            </button>
          </span>
        </legend>
        <ul className="cx-field-list">
          {info.map((i) => {
            const on = picked.includes(i.f);
            return (
              <li key={i.f}>
                <label className={"cx-pick" + (on ? " cx-pick-on" : "")}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggle(i.f)}
                  />
                  <span className="cx-box" aria-hidden>
                    {on && <Check size={12} />}
                  </span>
                  <code className="cx-pick-name">{i.f}</code>
                  <span className="cx-pick-sample">
                    {i.vals.length ? i.vals.join(", ") : "all empty"}
                  </span>
                  {i.unique && <span className="cx-tag">unique</span>}
                  {i.empty > 0 && !i.unique && (
                    <span className="cx-quiet cx-pick-empty">
                      {i.empty} empty
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <div>
        <p className="cx-label">What apps will receive</p>
        <Preview fields={fields} rows={rows} limit={5} />
      </div>

      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        {ready ? (
          <span className="cx-quiet">
            {`Saves ${plural(rows.length, "record")} with ${plural(fields.length, "field")}${dropped ? `. ${plural(dropped, "empty record")} skipped` : ""}.`}
          </span>
        ) : (
          <span className="cx-hint-warn" role="status">
            {missing}
          </span>
        )}
        <button className="u-primary" type="submit" disabled={!ready || busy}>
          {busy ? "Saving…" : "Save dataset"}
        </button>
      </footer>
    </form>
  );
}


/* ---------- connect flow: job, suggested sources, catalogue, health ---------- */

function ConnectHome({
  onOpen,
  onSample,
  sampleBusy,
  health,
}: {
  onOpen: (kind: FlowKind) => void;
  onSample: () => Promise<void>;
  sampleBusy: boolean;
  health: ReturnType<typeof useSourceHealth>;
}) {
  const [job, setJob] = useState<string | null | undefined>(undefined);
  const [showJobs, setShowJobs] = useState(false);
  const [search, setSearch] = useState("");
  const [requested, setRequested] = useState<
    Record<string, "busy" | "done" | "error">
  >({});
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ job: string | null }>("/api/workspace/job")
      .then((r) => setJob(r.job))
      .catch(() => setJob(null));
  }, []);

  async function pick(id: string) {
    setError("");
    try {
      const r = await api<{ job: string }>("/api/workspace/job", { job: id });
      setJob(r.job);
      setShowJobs(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your choice.");
    }
  }

  async function request(entry: SourceEntry) {
    setRequested((r) => ({ ...r, [entry.id]: "busy" }));
    try {
      await api("/api/sources/request", { name: entry.title });
      setRequested((r) => ({ ...r, [entry.id]: "done" }));
    } catch {
      setRequested((r) => ({ ...r, [entry.id]: "error" }));
    }
  }

  const suggested = SUGGESTED[job ?? "other"]
    .map((id) => CATALOGUE.find((c) => c.id === id))
    .filter((c): c is SourceEntry => !!c);
  const query = search.trim().toLowerCase();
  const results = query
    ? CATALOGUE.filter((c) =>
        `${c.title} ${c.line} ${c.category}`.toLowerCase().includes(query),
      )
    : CATALOGUE;
  const categories = [...new Set(results.map((c) => c.category))];

  const action = (entry: SourceEntry) => {
    const state = requested[entry.id];
    if (!entry.flow) {
      if (state === "done")
        return (
          <span className="cf-done" title="We will email you when it is ready.">
            <Check size={14} /> Requested
          </span>
        );
      return (
        <button
          type="button"
          className="cx-btn"
          disabled={state === "busy"}
          onClick={() => void request(entry)}
        >
          {state === "busy"
            ? "Requesting…"
            : state === "error"
              ? "Try again"
              : "Request"}
        </button>
      );
    }
    const h = health.byId(entry.health);
    const connected = h && h.status !== "missing";
    return (
      <>
        {connected && h && (
          <span className="cf-done">
            <HealthDot status={h.status} />
            {healthLabel(h.status)}
          </span>
        )}
        <button
          type="button"
          className="cx-btn"
          onClick={() => onOpen(entry.flow!)}
        >
          {connected ? "Open" : "Connect"}
        </button>
      </>
    );
  };

  return (
    <div className="cf">
      {job === null && (
        <section className="cx-section" aria-labelledby="cf-job">
          <div className="cx-section-head">
            <h2 id="cf-job">What will you build first?</h2>
          </div>
          <p className="cx-quiet">
            Pick one. Untl puts the six most likely sources first.
          </p>
          <div className="cf-jobs">
            {JOBS.map((j) => (
              <button
                key={j.id}
                type="button"
                className="cf-job"
                onClick={() => void pick(j.id)}
              >
                <strong>{j.label}</strong>
                <span>{j.hint}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="cx-section" aria-labelledby="cf-suggested">
        <div className="cx-section-head">
          <h2 id="cf-suggested">Suggested for {jobLabel(job)}</h2>
          {job && (
            <button
              type="button"
              className="u-link"
              onClick={() => setShowJobs((v) => !v)}
            >
              {showJobs ? "Close" : "Change job"}
            </button>
          )}
        </div>
        {showJobs && job && (
          <div className="cf-jobs">
            {JOBS.map((j) => (
              <button
                key={j.id}
                type="button"
                className="cf-job"
                onClick={() => void pick(j.id)}
              >
                <strong>{j.label}</strong>
                <span>{j.hint}</span>
              </button>
            ))}
          </div>
        )}
        <div className="cf-grid">
          {suggested.map((entry) => (
            <article className="cf-card" key={entry.id}>
              <div className="cf-card-name">
                <SourceLogo id={entry.id} fallback={entry.flow === "csv" ? <FileSpreadsheet size={16} /> : undefined} />
                <strong>{entry.title}</strong>
              </div>
              <p className="cf-card-line">{entry.line}</p>
              <div className="cf-card-actions">{action(entry)}</div>
            </article>
          ))}
        </div>
        <div className="cf-sample">
          <span className="cf-sample-icon" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <p>
            <strong>No data yet? Try a sample SaaS dataset.</strong>
            <span>Accounts, contacts, deals, tickets and product usage, linked. Made-up rows.</span>
          </p>
          <button
            type="button"
            className="cx-btn"
            onClick={() => void onSample()}
            disabled={sampleBusy}
          >
            {sampleBusy ? "Loading…" : "Load sample"}
          </button>
        </div>
      </section>

      <section className="cx-section" aria-labelledby="cf-all">
        <div className="cx-section-head">
          <h2 id="cf-all">All sources</h2>
          <span className="cx-count">{results.length}</span>
        </div>
        <div className="cf-search">
          <Search size={15} className="cx-quiet-icon" />
          <input
            className="cx-input"
            aria-label="Search sources"
            placeholder="Search sources, such as HubSpot or Snowflake"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <p className="cx-quiet">
          A source with Request cannot be connected by Untl yet. Requesting
          tells us which one to build next.
        </p>
        {categories.map((cat) => (
          <div className="cf-cat" key={cat}>
            <div className="cf-cat-head">{cat}</div>
            {results
              .filter((c) => c.category === cat)
              .map((entry) => (
                <div className="cf-row" key={entry.id}>
                  <SourceLogo id={entry.id} fallback={entry.flow === "csv" ? <FileSpreadsheet size={16} /> : undefined} />
                  <div className="cf-row-text">
                    <strong>{entry.title}</strong>
                    <span>{entry.line}</span>
                  </div>
                  <div className="cf-row-actions">{action(entry)}</div>
                </div>
              ))}
          </div>
        ))}
        {error && (
          <p className="cx-error" role="alert">
            <AlertTriangle size={15} /> {error}
          </p>
        )}
      </section>

      <SourceHealthStrip health={health} />
    </div>
  );
}

function SourceHealthStrip({
  health,
}: {
  health: ReturnType<typeof useSourceHealth>;
}) {
  const connected = (health.sources ?? []).filter(
    (s) => s.status !== "missing",
  );
  return (
    <div className="cf-health" aria-label="Source health">
      <strong className="cx-label">Source health</strong>
      {health.sources === null && !health.error ? (
        <span className="cx-quiet">Checking sources…</span>
      ) : connected.length === 0 ? (
        <span className="cx-quiet">No sources connected yet.</span>
      ) : (
        connected.map((s) => (
          <span className="cf-health-item" key={s.id}>
            <SourceLogo id={s.id} />
            <HealthDot status={s.status} />
            <span>{s.name}</span>
            {s.label && <span className="cf-quiet">{s.label}</span>}
            <span className="cx-quiet">
              {healthLabel(s.status)}
              {s.detail ? `: ${s.detail}` : ""}
            </span>
          </span>
        ))
      )}
      <button
        type="button"
        className="cx-btn"
        onClick={() => void health.refresh()}
        disabled={health.busy}
      >
        <RefreshCw size={14} />
        {health.busy ? "Checking…" : "Check again"}
      </button>
      {health.error && <span className="cx-error">{health.error}</span>}
    </div>
  );
}

/* ---------- connect flow: database ---------- */

function plainDbError(message: string): string {
  if (
    /private address|cloud metadata|only public addresses|link-local|shared|reserved|localhost/i.test(
      message,
    )
  ) {
    return `${message} A private address is inside your own network, such as 10.x, 192.168.x or localhost. Untl's server can reach only public addresses. Use a public endpoint, allow this server's address through your firewall, or connect through an OpenAPI URL or an MCP server.`;
  }
  return message;
}

function DatabaseFlow({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: () => void;
}) {
  const uid = useId();
  const [engine, setEngine] = useState<Engine>("postgres");
  const [mode, setMode] = useState<"string" | "snippet">("snippet");
  const [password, setPassword] = useState(() => generatePassword());
  const [copied, setCopied] = useState<"" | "snippet" | "password">("");
  const [url, setUrl] = useState("");
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [database, setDatabase] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ label: string; tables: number } | null>(
    null,
  );
  const snippet = readOnlySnippet(engine, password);
  const info = ENGINES.find((e) => e.id === engine)!;

  async function copy(what: "snippet" | "password", text: string) {
    if (await copyText(text)) {
      setCopied(what);
      window.setTimeout(() => setCopied(""), 1800);
    }
  }

  async function test(ev: FormEvent) {
    ev.preventDefault();
    if (busy || !info.liveTest) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      if (engine === "postgres") {
        const out = await api<{ label: string; tables: number }>(
          "/api/connections/postgres",
          { url: url.trim() },
        );
        setResult({ label: out.label, tables: out.tables });
      } else if (engine === "snowflake") {
        const out = await api<{ label: string; tables: number }>(
          "/api/connections/snowflake",
          {
            host: host.trim(),
            user: user.trim(),
            password: dbPassword,
            database: database.trim(),
            warehouse: warehouse.trim(),
            role: role.trim(),
          },
        );
        setResult({ label: out.label, tables: out.tables });
      }
    } catch (e) {
      setError(
        plainDbError(
          e instanceof Error ? e.message : "Could not connect to the database.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  const ready =
    engine === "postgres"
      ? url.trim() !== ""
      : engine === "snowflake"
        ? host.trim() !== "" &&
          user.trim() !== "" &&
          dbPassword !== "" &&
          database.trim() !== ""
        : false;

  return (
    <form className="cx-step" onSubmit={test} autoComplete="off">
      <DialogHead
        title="Connect a database"
        sub="Untl only reads. The connection stays encrypted on the server and never reaches a page."
        onBack={onClose}
      />
      <div className="cf-tabs" role="group" aria-label="Database engine">
        {ENGINES_MAP(engine, setEngine, setResult, setError)}
      </div>
      <div className="cf-tabs" role="group" aria-label="Connection method">
        <button
          type="button"
          className="cf-tab"
          aria-pressed={mode === "snippet"}
          onClick={() => setMode("snippet")}
        >
          Make me a read-only user
        </button>
        <button
          type="button"
          className="cf-tab"
          aria-pressed={mode === "string"}
          onClick={() => setMode("string")}
        >
          Paste a connection string
        </button>
      </div>

      {mode === "snippet" ? (
        <div className="cf-snippet">
          <p className="cx-hint">
            Run this once as a database admin. It creates a user that can only
            read. The password was generated in this browser. Use it as is, or
            change it here and in the snippet.
          </p>
          <div className="cx-field">
            <label className="cx-label" htmlFor={`${uid}-pw`}>
              Password
            </label>
            <div className="cx-secret">
              <KeyRound size={15} className="cx-quiet-icon" />
              <input
                id={`${uid}-pw`}
                className="cx-input cx-secret-input"
                value={password}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) =>
                  setPassword(e.target.value.replace(/['\\]/g, ""))
                }
              />
              <button
                type="button"
                className="u-icon"
                aria-label="New password"
                onClick={() => setPassword(generatePassword())}
              >
                <RefreshCw size={15} />
              </button>
              <button
                type="button"
                className="u-icon"
                aria-label="Copy password"
                onClick={() => void copy("password", password)}
              >
                {copied === "password" ? (
                  <Check size={15} />
                ) : (
                  <KeyRound size={15} />
                )}
              </button>
            </div>
          </div>
          <pre className="cf-code" aria-label="Read-only user SQL">
            {snippet}
          </pre>
          <div className="cf-card-actions">
            <button
              type="button"
              className="cx-btn"
              onClick={() => void copy("snippet", snippet)}
            >
              {copied === "snippet" ? (
                <>
                  <Check size={15} /> Copied
                </>
              ) : (
                "Copy SQL"
              )}
            </button>
            <span className="cx-quiet">
              Then switch to Paste a connection string and fill in your host,
              database and this password.
            </span>
          </div>
        </div>
      ) : (
        <>
          {engine === "postgres" && (
            <div className="cx-field">
              <label className="cx-label" htmlFor={`${uid}-url`}>
                Connection string
              </label>
              <input
                id={`${uid}-url`}
                className="cx-input"
                value={url}
                spellCheck={false}
                autoComplete="off"
                placeholder={connectionString("postgres", "your-password")}
                onChange={(e) => setUrl(e.target.value)}
              />
              <p className="cx-hint">
                Untl tests it live and scans the schema. Only public addresses
                can be reached.
              </p>
            </div>
          )}
          {engine === "snowflake" && (
            <>
              <div className="cx-field">
                <label className="cx-label" htmlFor={`${uid}-host`}>
                  Account host
                </label>
                <input
                  id={`${uid}-host`}
                  className="cx-input"
                  value={host}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="org-account.snowflakecomputing.com"
                  onChange={(e) => setHost(e.target.value)}
                />
              </div>
              <div className="cx-two">
                <div className="cx-field">
                  <label className="cx-label" htmlFor={`${uid}-user`}>
                    User
                  </label>
                  <input
                    id={`${uid}-user`}
                    className="cx-input"
                    value={user}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="untl_reader"
                    onChange={(e) => setUser(e.target.value)}
                  />
                </div>
                <div className="cx-field">
                  <label className="cx-label" htmlFor={`${uid}-dbpw`}>
                    Password
                  </label>
                  <input
                    id={`${uid}-dbpw`}
                    className="cx-input"
                    type="password"
                    value={dbPassword}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => setDbPassword(e.target.value)}
                  />
                </div>
              </div>
              <div className="cx-two">
                <div className="cx-field">
                  <label className="cx-label" htmlFor={`${uid}-db`}>
                    Database
                  </label>
                  <input
                    id={`${uid}-db`}
                    className="cx-input"
                    value={database}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="yourdb"
                    onChange={(e) => setDatabase(e.target.value)}
                  />
                </div>
                <div className="cx-field">
                  <label className="cx-label" htmlFor={`${uid}-wh`}>
                    Warehouse (optional)
                  </label>
                  <input
                    id={`${uid}-wh`}
                    className="cx-input"
                    value={warehouse}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="COMPUTE_WH"
                    onChange={(e) => setWarehouse(e.target.value)}
                  />
                </div>
              </div>
              <div className="cx-field">
                <label className="cx-label" htmlFor={`${uid}-role`}>
                  Role (optional)
                </label>
                <input
                  id={`${uid}-role`}
                  className="cx-input"
                  value={role}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="UNTL_READER"
                  onChange={(e) => setRole(e.target.value)}
                />
              </div>
            </>
          )}
          {engine === "mysql" && (
            <p className="cx-hint">
              Live test for MySQL is not ready yet. Copy the read-only user
              snippet, or connect through an OpenAPI URL or an MCP server.{" "}
              <button
                type="button"
                className="u-link"
                onClick={() => setMode("snippet")}
              >
                Show the snippet
              </button>
            </p>
          )}
        </>
      )}

      {result && (
        <p className="cf-result" role="status">
          <Check size={15} /> Connected to {result.label}.{" "}
          {plural(result.tables, "table")} found.
        </p>
      )}
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        <span className="cx-quiet">Read only. Untl never writes to it.</span>
        {result ? (
          <button type="button" className="u-primary" onClick={onDone}>
            Done
          </button>
        ) : !info.liveTest ? (
          <button type="button" className="u-primary" disabled>
            Test connection
          </button>
        ) : (
          <button type="submit" className="u-primary" disabled={!ready || busy}>
            {busy ? "Testing and scanning…" : "Test connection"}
          </button>
        )}
      </footer>
    </form>
  );
}

function ENGINES_MAP(
  active: Engine,
  set: (e: Engine) => void,
  clearResult: (r: null) => void,
  clearError: (e: string) => void,
) {
  return ENGINES.map((e) => (
    <button
      type="button"
      key={e.id}
      className="cf-tab"
      aria-pressed={active === e.id}
      onClick={() => {
        set(e.id);
        clearResult(null);
        clearError("");
      }}
    >
      {e.label}
    </button>
  ));
}

/* ---------- connect flow: OpenAPI ---------- */

type EndpointInfo = {
  method: string;
  path: string;
  summary: string;
  fields: { name: string; type: string }[];
  query: string[];
};

type PreviewReply = {
  fields: string[];
  rows: DataRow[];
  description: string;
  origin: string;
  name: string;
};

function OpenApiFlow({
  taken,
  onBack,
  onSaved,
}: {
  taken: string[];
  onBack: () => void;
  onSaved: (d: Dataset) => Promise<void>;
}) {
  const uid = useId();
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [endpoints, setEndpoints] = useState<EndpointInfo[] | null>(null);
  const [picked, setPicked] = useState("");
  const [sample, setSample] = useState<Sample | null>(null);

  useEffect(() => () => setToken(""), []);

  async function connect(ev: FormEvent) {
    ev.preventDefault();
    if (busy || !url.trim()) return;
    setBusy("connect");
    setError("");
    try {
      const secret = token.trim();
      setToken("");
      setShow(false);
      const out = await api<{ label: string; endpoints: EndpointInfo[] }>(
        "/api/sources/openapi",
        { url: url.trim(), token: secret || undefined },
      );
      setEndpoints(out.endpoints);
      setPicked(out.endpoints[0]?.path ?? "");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read the OpenAPI document.",
      );
    } finally {
      setBusy("");
    }
  }

  async function fetchSample(ev: FormEvent) {
    ev.preventDefault();
    if (!picked || busy) return;
    setBusy("preview");
    setError("");
    try {
      const out = await api<PreviewReply>("/api/sources/openapi/preview", {
        path: picked,
      });
      checkSize(out.fields, out.rows);
      const endpoint = endpoints?.find((e) => e.path === picked);
      const raw = out.name || picked.split("/").filter(Boolean).pop() || "";
      setSample({
        provider: "openapi",
        fields: out.fields,
        rows: out.rows,
        description: out.description || endpoint?.summary || "",
        origin: out.origin,
        name: proposeName(raw),
      });
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not fetch a sample from this endpoint.",
      );
    } finally {
      setBusy("");
    }
  }

  if (sample)
    return (
      <Review
        sample={sample}
        taken={taken}
        onBack={() => setSample(null)}
        onSaved={onSaved}
      />
    );

  if (!endpoints) {
    return (
      <form className="cx-step" onSubmit={connect} autoComplete="off">
        <DialogHead
          title="Connect your product API"
          sub="Paste the address of an OpenAPI 3 JSON document. Untl lists the GET endpoints that return records."
          onBack={onBack}
          step="Step 1 of 2"
        />
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-url`}>
            OpenAPI URL
          </label>
          <input
            id={`${uid}-url`}
            className="cx-input"
            value={url}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://api.example.com/openapi.json"
            onChange={(e) => setUrl(e.target.value)}
          />
          <p className="cx-hint">
            https only. Private and cloud metadata addresses are refused, and
            redirects are not followed.
          </p>
        </div>
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-token`}>
            Bearer token (optional)
          </label>
          <div className="cx-secret">
            <KeyRound size={15} className="cx-quiet-icon" />
            <input
              id={`${uid}-token`}
              className="cx-input cx-secret-input"
              type={show ? "text" : "password"}
              value={token}
              spellCheck={false}
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              onChange={(e) => setToken(e.target.value)}
            />
            <button
              type="button"
              className="u-icon"
              aria-label={show ? "Hide token" : "Show token"}
              onClick={() => setShow(!show)}
            >
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <p className="cx-hint">
            Sent as Authorization: Bearer. Untl stores it encrypted on the
            server and never shows it again.
          </p>
        </div>
        {error && (
          <p className="cx-error" role="alert">
            <AlertTriangle size={15} /> {error}
          </p>
        )}
        <footer className="cx-dialog-foot">
          <span className="cx-quiet">Only GET endpoints are read.</span>
          <button
            className="u-primary"
            type="submit"
            disabled={!url.trim() || !!busy}
          >
            {busy === "connect" ? "Reading document…" : "Read endpoints"}
          </button>
        </footer>
      </form>
    );
  }

  return (
    <form className="cx-step" onSubmit={fetchSample}>
      <DialogHead
        title="Pick a list endpoint"
        sub="These GET endpoints return an array of records. Pick one to turn into a list."
        onBack={() => {
          setEndpoints(null);
          setError("");
        }}
        step="Step 2 of 2"
      />
      <div className="cf-endpoints" role="radiogroup" aria-label="Endpoints">
        {endpoints.map((e) => (
          <button
            type="button"
            key={e.path}
            className="cf-endpoint"
            role="radio"
            aria-checked={picked === e.path}
            aria-pressed={picked === e.path}
            onClick={() => setPicked(e.path)}
          >
            <span className="cf-endpoint-path">GET {e.path}</span>
            <span className="cf-endpoint-text">
              <span>
                {e.summary || "No summary"}
                {e.fields.length > 0
                  ? `, ${plural(e.fields.length, "field")}`
                  : ""}
              </span>
            </span>
          </button>
        ))}
      </div>
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        <span className="cx-quiet">
          {picked ? `GET ${picked}` : "Pick an endpoint."}
        </span>
        <button className="u-primary" type="submit" disabled={!picked || !!busy}>
          {busy === "preview" ? "Fetching sample…" : "Fetch sample"}
        </button>
      </footer>
    </form>
  );
}

/* ---------- connect flow: MCP ---------- */

type McpTool = {
  name: string;
  description: string;
  args: { name: string; type: string; required: boolean; description: string }[];
};

type McpResource = { uri: string; name: string; description: string };

function McpFlow({
  taken,
  onBack,
  onSaved,
}: {
  taken: string[];
  onBack: () => void;
  onSaved: (d: Dataset) => Promise<void>;
}) {
  const uid = useId();
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tools, setTools] = useState<McpTool[] | null>(null);
  const [resources, setResources] = useState<McpResource[]>([]);
  const [picked, setPicked] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [sample, setSample] = useState<Sample | null>(null);

  useEffect(() => () => setToken(""), []);

  async function connect(ev: FormEvent) {
    ev.preventDefault();
    if (busy || !url.trim()) return;
    setBusy("connect");
    setError("");
    try {
      const secret = token.trim();
      setToken("");
      setShow(false);
      const out = await api<{
        label: string;
        tools: McpTool[];
        resources: McpResource[];
      }>("/api/sources/mcp", { url: url.trim(), token: secret || undefined });
      setTools(out.tools);
      setResources(out.resources);
      setPicked(out.tools[0]?.name ?? "");
      setArgs({});
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not reach the MCP server.",
      );
    } finally {
      setBusy("");
    }
  }

  const tool = tools?.find((t) => t.name === picked);

  async function fetchSample(ev: FormEvent) {
    ev.preventDefault();
    if (!picked || !tool || busy) return;
    const filled: Record<string, string | number | boolean> = {};
    for (const arg of tool.args) {
      const raw = (args[arg.name] ?? "").trim();
      if (raw === "") {
        if (arg.required) {
          setError(`Fill in ${arg.name}.`);
          return;
        }
        continue;
      }
      if (arg.type === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          setError(`${arg.name} must be a number.`);
          return;
        }
        filled[arg.name] = n;
      } else if (arg.type === "boolean") {
        if (raw !== "true" && raw !== "false") {
          setError(`${arg.name} must be true or false.`);
          return;
        }
        filled[arg.name] = raw === "true";
      } else {
        filled[arg.name] = raw;
      }
    }
    setBusy("preview");
    setError("");
    try {
      const out = await api<PreviewReply>("/api/sources/mcp/preview", {
        tool: picked,
        args: filled,
      });
      checkSize(out.fields, out.rows);
      setSample({
        provider: "mcp",
        fields: out.fields,
        rows: out.rows,
        description: out.description || tool.description || "",
        origin: out.origin,
        name: proposeName(out.name || picked),
      });
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not fetch a sample from this tool.",
      );
    } finally {
      setBusy("");
    }
  }

  if (sample)
    return (
      <Review
        sample={sample}
        taken={taken}
        onBack={() => setSample(null)}
        onSaved={onSaved}
      />
    );

  if (!tools) {
    return (
      <form className="cx-step" onSubmit={connect} autoComplete="off">
        <DialogHead
          title="Connect an MCP server"
          sub="Paste the address of a remote MCP server (streamable HTTP). Untl lists its read tools and resources."
          onBack={onBack}
          step="Step 1 of 2"
        />
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-url`}>
            MCP server URL
          </label>
          <input
            id={`${uid}-url`}
            className="cx-input"
            value={url}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://mcp.example.com/mcp"
            onChange={(e) => setUrl(e.target.value)}
          />
          <p className="cx-hint">
            https only. Private and cloud metadata addresses are refused, and
            redirects are not followed.
          </p>
        </div>
        <div className="cx-field">
          <label className="cx-label" htmlFor={`${uid}-token`}>
            Bearer token (optional)
          </label>
          <div className="cx-secret">
            <KeyRound size={15} className="cx-quiet-icon" />
            <input
              id={`${uid}-token`}
              className="cx-input cx-secret-input"
              type={show ? "text" : "password"}
              value={token}
              spellCheck={false}
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              onChange={(e) => setToken(e.target.value)}
            />
            <button
              type="button"
              className="u-icon"
              aria-label={show ? "Hide token" : "Show token"}
              onClick={() => setShow(!show)}
            >
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <p className="cx-hint">
            Sent as Authorization: Bearer. Untl stores it encrypted on the
            server and never shows it again.
          </p>
        </div>
        {error && (
          <p className="cx-error" role="alert">
            <AlertTriangle size={15} /> {error}
          </p>
        )}
        <footer className="cx-dialog-foot">
          <span className="cx-quiet">Read tools only. Write tools are not listed.</span>
          <button
            className="u-primary"
            type="submit"
            disabled={!url.trim() || !!busy}
          >
            {busy === "connect" ? "Connecting…" : "List tools"}
          </button>
        </footer>
      </form>
    );
  }

  return (
    <form className="cx-step" onSubmit={fetchSample}>
      <DialogHead
        title="Pick a read tool"
        sub="The tool's JSON result becomes a list. Tools that need no arguments, or only fixed values, are listed."
        onBack={() => {
          setTools(null);
          setError("");
        }}
        step="Step 2 of 2"
      />
      <div className="cf-endpoints" role="radiogroup" aria-label="Read tools">
        {tools.map((t) => (
          <button
            type="button"
            key={t.name}
            className="cf-endpoint"
            role="radio"
            aria-checked={picked === t.name}
            aria-pressed={picked === t.name}
            onClick={() => {
              setPicked(t.name);
              setArgs({});
              setError("");
            }}
          >
            <span className="cf-endpoint-path">{t.name}</span>
            <span className="cf-endpoint-text">
              <span>{t.description || "No description"}</span>
            </span>
          </button>
        ))}
      </div>
      {resources.length > 0 && (
        <div className="cx-field">
          <span className="cx-label">Resources on this server</span>
          <ul className="cf-sentences">
            {resources.map((r) => (
              <li className="cf-sentence" key={r.uri}>
                <strong>{r.name || r.uri}</strong>
                <span className="cx-quiet">{r.description || r.uri}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {tool && tool.args.length > 0 && (
        <div className="cf-args">
          <span className="cx-label">Fixed values for this tool</span>
          {tool.args.map((arg) => (
            <div className="cx-field" key={arg.name}>
              <label className="cx-label" htmlFor={`${uid}-${arg.name}`}>
                {arg.name}
                {arg.required ? " (required)" : ""}
                <span className="cx-quiet"> {arg.type}</span>
              </label>
              <input
                id={`${uid}-${arg.name}`}
                className="cx-input"
                value={args[arg.name] ?? ""}
                spellCheck={false}
                autoComplete="off"
                placeholder={arg.description}
                onChange={(e) =>
                  setArgs((a) => ({ ...a, [arg.name]: e.target.value }))
                }
              />
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <footer className="cx-dialog-foot">
        <span className="cx-quiet">
          {picked ? `Tool ${picked}` : "Pick a tool."}
        </span>
        <button className="u-primary" type="submit" disabled={!picked || !!busy}>
          {busy === "preview" ? "Calling tool…" : "Fetch sample"}
        </button>
      </footer>
    </form>
  );
}

/* ---------- connect flow: map naming in 30 seconds ---------- */

export function NamingDialog({
  datasets,
  edges,
  suggestions,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  datasets: Dataset[];
  edges?: Edge[];
  suggestions?: Suggestion[];
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const byId = new Map(datasets.map((d) => [d.id, d]));
  const sentences: { key: string; text: string }[] = suggestions
    ? suggestions.flatMap((s) => {
        const from = byId.get(s.fromId);
        const to = byId.get(s.toId);
        if (!from || !to) return [];
        return [
          {
            key: `${s.fromId}:${s.fromField}:${s.toId}`,
            text: `${to.name} has many ${pluralName(from.name)}`,
          },
        ];
      })
    : (edges ?? []).flatMap((e) => {
        const from = byId.get(e.fromId);
        const to = byId.get(e.toId);
        if (!from || !to) return [];
        return [
          {
            key: e.id,
            text: `${to.name} has many ${pluralName(from.name)}`,
          },
        ];
      });

  return (
    <Dialog label="Your map is ready" onClose={onClose}>
      <div className="cx-step">
        <DialogHead
          title="Your map is ready"
          sub="Untl named the objects and proposed the links. One click confirms them. You can edit any link later on Connections."
        />
        {sentences.length === 0 ? (
          <p className="cx-quiet">
            Untl named the objects. Add links later on Connections.
          </p>
        ) : (
          <ul className="cf-sentences" aria-label="Proposed links">
            {sentences.map((s) => (
              <li className="cf-sentence" key={s.key}>
                <Link size={14} className="cx-quiet-icon" /> {s.text}
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="cx-error" role="alert">
            <AlertTriangle size={15} /> {error}
          </p>
        )}
        <footer className="cx-dialog-foot">
          <span className="cx-quiet">Edits come later on this page.</span>
          <button
            type="button"
            className="u-primary"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "Saving…" : "Looks right"}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}
