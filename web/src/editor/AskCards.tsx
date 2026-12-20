import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ToolCallMessagePartComponent } from "@assistant-ui/react";
import {
  AlertTriangle,
  Check,
  Database,
  Eye,
  KeyRound,
  LoaderCircle,
  MessageCircleQuestion,
  Plug,
  RotateCcw,
  Send,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "../api";
import { optional } from "../optional";
import { localTime } from "./PublishPanel";
import { parseLocalInput } from "../time";
import {
  emailList,
  listName,
  readCsv,
  ruleLine,
  viewAs,
  whoLine,
  type AccessAnswer,
  type AccessAskArgs,
  type ApiAnswer,
  type ApiAskArgs,
  type DataAnswer,
  type DataAskArgs,
  type DataSource,
  type IntentAnswer,
  type IntentAskArgs,
  type KeyAnswer,
  type KeyAskArgs,
  type Match,
  type PublishAnswer,
  type PublishAskArgs,
  type RetryAnswer,
  type RetryAskArgs,
  type RowRule,
  type Who,
} from "./asks";
import "./asks.css";

// What the cards may ask of the page around them. All optional: a card
// without a handler hides that control.
type AskPage = {
  // Open the full publish panel, for the options the inline card leaves out.
  onMorePublish?: () => void;
};
export const AskPageContext = createContext<AskPage>({});

type Render<A, R> = {
  args: A;
  result?: R;
  addResult: (result: R) => void;
};

// One card frame: icon, title, a sentence, then the body. Answered cards fold
// to one line so the thread stays short.
function Card({
  icon,
  title,
  tone,
  children,
  done,
}: {
  icon: ReactNode;
  title: string;
  tone?: "error";
  children?: ReactNode;
  done?: ReactNode;
}) {
  const id = useId();
  if (done)
    return (
      <div className="ask ask-done" role="status">
        <Check size={14} aria-hidden="true" />
        <span>{done}</span>
      </div>
    );
  return (
    <section className={"ask" + (tone ? " is-" + tone : "")} aria-labelledby={id}>
      <header className="ask-head">
        <span className="ask-icon" aria-hidden="true">
          {icon}
        </span>
        <h3 id={id}>{title}</h3>
      </header>
      {children}
    </section>
  );
}

function Problem({ text }: { text: string }) {
  return text ? (
    <p className="ask-error" role="alert">
      {text}
    </p>
  ) : null;
}

const messageOf = (e: unknown, fallback: string) =>
  e instanceof ApiError || e instanceof Error ? e.message || fallback : fallback;

/* ---------------------------------------------------------------- data */

// Small marks for the suggested sources: the brand colour and an initial, not
// the brand's logo file.
const MARKS: Record<string, { bg: string; fg: string; text: string }> = {
  hubspot: { bg: "#ff7a59", fg: "#fff", text: "H" },
  salesforce: { bg: "#00a1e0", fg: "#fff", text: "S" },
  postgres: { bg: "#336791", fg: "#fff", text: "Pg" },
  google: { bg: "#0f9d58", fg: "#fff", text: "G" },
  csv: { bg: "var(--well)", fg: "var(--ink)", text: "CSV" },
};

function Mark({ id }: { id: string }) {
  const m = MARKS[id] ?? { bg: "var(--well)", fg: "var(--ink)", text: id.slice(0, 1).toUpperCase() };
  return (
    <span className="ask-mark" style={{ background: m.bg, color: m.fg }} aria-hidden="true">
      {m.text}
    </span>
  );
}

type OAuthState = "unknown" | "missing" | Record<string, { configured: boolean; status: string }>;

function useOAuth(): OAuthState {
  const [state, setState] = useState<OAuthState>("unknown");
  useEffect(() => {
    let alive = true;
    void optional<{ providers: Record<string, { configured: boolean; status: string }> }>(
      "/api/oauth/status",
    ).then((r) => {
      if (!alive) return;
      setState(r.state === "ok" ? r.data.providers : "missing");
    });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

function DataCard({ args, result, addResult }: Render<DataAskArgs, DataAnswer>) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const oauth = useOAuth();
  const file = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!result) first.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) {
    const done =
      result.via === "skip"
        ? "Building without data. You can attach data later."
        : result.via === "sample"
          ? `Using sample data (${result.name}). Swap it for real data before you share the app.`
          : result.via === "list"
            ? `Using ${result.name}.`
            : result.via === "csv"
              ? `Uploaded ${result.name} and attached it.`
              : `Connected ${result.name}.`;
    return <Card icon={null} title="" done={done} />;
  }
  async function run(label: string, job: () => Promise<DataAnswer>) {
    setBusy(label);
    setError("");
    try {
      addResult(await job());
    } catch (e) {
      setError(messageOf(e, "That did not work. Try again."));
    } finally {
      setBusy("");
    }
  }
  const oauthFor = (s: DataSource) =>
    oauth === "unknown" || oauth === "missing" ? null : (oauth[s.id] ?? null);
  async function connectOAuth(s: DataSource) {
    const reply = await api<{ url: string }>(`/api/oauth/${s.id}/start`, {});
    // A small window keeps this page and the typed request in place.
    const popup = window.open(reply.url, "untl-oauth", "width=520,height=700");
    if (!popup) throw new Error("The sign-in window was blocked. Allow pop-ups for Untl, then try again.");
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => window.setTimeout(r, 1500));
      const r = await optional<{ providers: Record<string, { status: string }> }>("/api/oauth/status");
      if (r.state === "ok" && r.data.providers[s.id]?.status === "connected") {
        popup.close();
        return { kind: "data", via: "oauth", name: s.name } as DataAnswer;
      }
      if (popup.closed && i > 1) break;
    }
    throw new Error(`${s.name} did not finish connecting. Try again.`);
  }
  async function uploadCsv(f: File) {
    if (f.size > 5 * 1024 * 1024) throw new Error("This file is larger than 5 MB. Upload a smaller CSV.");
    const { fields, rows } = readCsv(await f.text());
    const name = listName(f.name);
    const saved = await api<{ id: string; name: string; fields: string[] }>("/api/datasets", {
      name,
      provider: "csv",
      fields,
      rows,
      description: "",
      origin: "Uploaded in the build chat",
    });
    return { kind: "data", via: "csv", name: saved.name, datasetId: saved.id, fields: saved.fields } as DataAnswer;
  }
  return (
    <Card icon={<Database size={15} />} title={args.title}>
      <p className="ask-why">{args.why}</p>
      <div className="ask-sources" role="group" aria-label="Suggested sources">
        {args.sources.map((s) => (
          <button
            key={s.id}
            type="button"
            className="ask-source"
            aria-expanded={open === s.id}
            disabled={!!busy}
            onClick={() => {
              setError("");
              if (s.via === "csv") file.current?.click();
              else setOpen(open === s.id ? null : s.id);
            }}
          >
            <Mark id={s.id} />
            {s.name}
          </button>
        ))}
      </div>
      <input
        ref={file}
        type="file"
        accept=".csv,text/csv"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void run("Uploading…", () => uploadCsv(f));
        }}
      />
      {open &&
        (() => {
          const s = args.sources.find((x) => x.id === open)!;
          if (s.via === "database")
            return (
              <form
                className="ask-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!url.trim()) return;
                  void run("Connecting…", async () => {
                    const r = await api<{ label?: string; tables?: number }>("/api/connections/postgres", {
                      url: url.trim(),
                    });
                    return { kind: "data", via: "database", name: r.label ? `Postgres (${r.label})` : "Postgres" };
                  });
                }}
              >
                <label className="sr-only" htmlFor="ask-db-url">
                  Postgres connection string
                </label>
                <Input
                  id="ask-db-url"
                  autoFocus
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="postgres://reader:password@host:5432/db"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={!!busy || !url.trim()}>
                  Connect
                </Button>
                <p className="ask-small">Use a read-only user. Untl reads table and column names; apps run SELECT queries only.</p>
              </form>
            );
          const state = oauthFor(s);
          if (!state || !state.configured)
            return (
              <p className="ask-small ask-hold">
                One-click {s.name} sign-in is not set up on this server yet. Paste a database string, upload a CSV
                or use sample data instead.
              </p>
            );
          return (
            <div className="ask-row">
              <Button size="sm" autoFocus disabled={!!busy} onClick={() => void run("Waiting for " + s.name + "…", () => connectOAuth(s))}>
                <Mark id={s.id} />
                {state.status === "connected" ? `Use ${s.name}` : `Connect ${s.name}`}
              </Button>
              <p className="ask-small">Opens a small sign-in window. This page stays open.</p>
            </div>
          );
        })()}
      {args.lists.length > 0 && (
        <div className="ask-lists">
          <span className="ask-label">Or use a list you have</span>
          <div role="group" aria-label="Lists in this workspace">
            {args.lists.map((l) => (
              <button
                key={l.id}
                type="button"
                className="ask-chip"
                disabled={!!busy}
                onClick={() =>
                  addResult({ kind: "data", via: "list", name: l.name, datasetId: l.id, fields: l.fields })
                }
              >
                {l.name}
                <small>{l.rows} rows</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <Problem text={error} />
      <div className="ask-actions">
        <Button
          ref={first}
          size="sm"
          variant="outline"
          disabled={!!busy}
          onClick={() =>
            void run("Adding sample data…", async () => {
              const r = await api<{ dataset: { id: string; name: string; fields: string[] } }>("/api/builds/sample", {
                subject: args.subject,
              });
              return {
                kind: "data",
                via: "sample",
                name: r.dataset.name,
                datasetId: r.dataset.id,
                fields: r.dataset.fields,
              };
            })
          }
        >
          Use sample data
        </Button>
        <button type="button" className="u-link" disabled={!!busy} onClick={() => addResult({ kind: "data", via: "skip" })}>
          Build without data
        </button>
        {busy && (
          <span className="ask-busy" role="status">
            <LoaderCircle size={13} className="spin" aria-hidden="true" />
            {busy}
          </span>
        )}
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- api */

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function ApiCard({ args, result, addResult }: Render<ApiAskArgs, ApiAnswer>) {
  const [url, setUrl] = useState(args.url ?? "");
  const [secret, setSecret] = useState("");
  const [header, setHeader] = useState("Authorization");
  const [method, setMethod] = useState(args.method ?? "GET");
  const [path, setPath] = useState(args.path ?? "/");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!result) first.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) {
    return (
      <Card
        icon={null}
        title=""
        done={"cancel" in result ? "No API connected. Your request is still here." : `Connected ${result.name}. The key stays on the server.`}
      />
    );
  }
  const cleanPath = path.trim() || "/";
  const ready = /^https:\/\/[^\s/]+/i.test(url.trim()) && !!secret.trim() && cleanPath.startsWith("/");
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const reply = await api<{ label: string; endpoint: string; method: string; path: string; params: string[] }>(
        "/api/connections/http/quick",
        {
          url: url.trim().replace(/\/+$/, ""),
          secret: secret.trim(),
          header: header.trim() || "Authorization",
          method,
          path: cleanPath,
        },
      );
      addResult({
        kind: "api",
        via: "http",
        name: reply.label,
        endpoint: reply.endpoint,
        method: reply.method,
        path: reply.path,
        params: reply.params ?? [],
      });
    } catch (e) {
      setError(messageOf(e, "That did not work. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card icon={<Plug size={15} />} title={args.title}>
      <p className="ask-why">{args.why}</p>
      <form
        className="ask-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void submit();
        }}
      >
        <label className="ask-wide">
          <span className="ask-label">Base URL</span>
          <Input
            ref={first}
            type="url"
            spellCheck={false}
            placeholder="https://api.example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label>
          <span className="ask-label">Method</span>
          <select className="ask-select" value={method} onChange={(e) => setMethod(e.target.value)}>
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="ask-label">Request path</span>
          <Input
            spellCheck={false}
            placeholder="/posts/1"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
        </label>
        <label>
          <span className="ask-label">Header name</span>
          <Input spellCheck={false} placeholder="Authorization" value={header} onChange={(e) => setHeader(e.target.value)} />
        </label>
        <label>
          <span className="ask-label">API key or secret</span>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </label>
        <Problem text={error} />
        <p className="ask-small ask-wide">
          Use {"{name}"} in the path for values the app sends, such as /posts/{"{id}"}. The key is sealed on the server
          and never reaches the page.
        </p>
        <div className="ask-actions ask-wide">
          <Button type="submit" size="sm" disabled={!ready || busy}>
            {busy ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}
            Connect API
          </Button>
          <button type="button" className="u-link" onClick={() => addResult({ kind: "api", cancel: true })}>
            Not now
          </button>
        </div>
      </form>
    </Card>
  );
}

/* ---------------------------------------------------------------- key */

function KeyCard({ args, result, addResult }: Render<KeyAskArgs, KeyAnswer>) {
  const [provider, setProvider] = useState(args.provider);
  const [model, setModel] = useState(args.model);
  const [key, setKey] = useState("");
  const keyBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!result) keyBox.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) {
    const done =
      "nexus" in result
        ? "Switched to Nexus Auto."
        : "cancel" in result
          ? "No key added. Your request is still here."
          : `Using your ${args.providers.find((p) => p.id === result.provider)?.name ?? result.provider} key with ${result.model}.`;
    return <Card icon={null} title="" done={done} />;
  }
  const chosen = args.providers.find((p) => p.id === provider);
  const modelError =
    provider === "vercel" && model.trim() && !model.includes("/") ? "Include the provider name before the slash." : "";
  const ready = !!key.trim() && !!model.trim() && !modelError && /^[\x21-\x7e]+$/.test(key.trim());
  return (
    <Card icon={<KeyRound size={15} />} title="This model needs a key">
      <p className="ask-why">{args.reason}</p>
      <form
        className="ask-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) addResult({ kind: "key", provider, model: model.trim(), key: key.trim() });
        }}
      >
        <label>
          <span className="ask-label">Provider</span>
          <select className="ask-select" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {args.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="ask-label">Model ID</span>
          <Input
            value={model}
            spellCheck={false}
            placeholder={chosen?.example ?? "model-id"}
            aria-invalid={!!modelError}
            onChange={(e) => setModel(e.target.value)}
          />
        </label>
        <label className="ask-wide">
          <span className="ask-label">API key</span>
          <Input
            ref={keyBox}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <Problem text={modelError} />
        <p className="ask-small ask-wide">The key stays in this browser tab and goes only to {chosen?.name ?? "the provider"}.</p>
        <div className="ask-actions ask-wide">
          <Button type="submit" size="sm" disabled={!ready}>
            Use this key
          </Button>
          {args.nexus && (
            <Button type="button" size="sm" variant="outline" onClick={() => addResult({ kind: "key", nexus: true })}>
              Use Nexus Auto instead
            </Button>
          )}
          <button type="button" className="u-link" onClick={() => addResult({ kind: "key", cancel: true })}>
            Not now
          </button>
        </div>
      </form>
    </Card>
  );
}

/* ---------------------------------------------------------------- access */

const WHO: { id: Who; label: string }[] = [
  { id: "link", label: "Anyone with the link" },
  { id: "domain", label: "An email domain" },
  { id: "people", label: "Named people" },
  { id: "deal", label: "Contacts on a CRM deal" },
];
const MATCHES: { id: Match; label: string }[] = [
  { id: "email", label: "their email" },
  { id: "domain", label: "their email domain" },
  { id: "company", label: "their company (CRM)" },
];

type Deal = { id: string; name: string; stage?: string };

function AccessCard({ args, result, addResult }: Render<AccessAskArgs, AccessAnswer>) {
  const { onMorePublish } = useContext(AskPageContext);
  const [who, setWho] = useState<Who>("link");
  const [domain, setDomain] = useState("");
  const [people, setPeople] = useState("");
  const [dealQuery, setDealQuery] = useState("");
  const [deals, setDeals] = useState<Deal[] | "missing" | null>(null);
  const [deal, setDeal] = useState<Deal | null>(null);
  const starterRule =
    args.defaultRule && args.fields.includes(args.defaultRule.field)
      ? args.defaultRule
      : null;
  const guess =
    starterRule?.field ??
    args.fields.find((f) => /email/i.test(f)) ??
    args.fields.find((f) => /domain|company|account/i.test(f)) ??
    "";
  const [field, setField] = useState(guess);
  const [by, setBy] = useState<Match>(
    starterRule?.by ??
      (/domain|company|account/i.test(guess) && !/email/i.test(guess)
        ? "domain"
        : "email"),
  );
  const [allRows, setAllRows] = useState(false);
  const [as, setAs] = useState("");
  const [shown, setShown] = useState<{ email: string; rows: Record<string, unknown>[] | null } | null>(null);
  const [until, setUntil] = useState(localTime(args.until));
  const [dealEnds, setDealEnds] = useState(false);
  const groupId = useId();
  const firstRadio = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!result) firstRadio.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) {
    if ("cancel" in result) return <Card icon={null} title="" done="Not published. Your draft is still here." />;
    return (
      <Card icon={null} title="" done={whoLine(result) + (result.rows ? " " + ruleLine(result.rule, result.who) : "")} />
    );
  }
  const rule: RowRule = allRows ? { kind: "all" } : field ? { kind: "match", field, by } : null;
  const end = parseLocalInput(until);
  const whoOk =
    who === "link" ||
    (who === "domain" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(domain.trim().replace(/^@/, ""))) ||
    (who === "people" && emailList(people).length > 0) ||
    (who === "deal" && !!deal);
  const ready = whoOk && end > Date.now();
  async function findDeals() {
    const r = await optional<{ deals?: Deal[] } | Deal[]>("/api/crm/deals?q=" + encodeURIComponent(dealQuery.trim()));
    if (r.state === "missing") return setDeals("missing");
    if (r.state === "error") return setDeals([]);
    setDeals(Array.isArray(r.data) ? r.data : (r.data.deals ?? []));
  }
  return (
    <Card icon={<Users size={15} />} title="Who can use it?">
      <p className="ask-why">Choose before you publish. You can change it later in Access.</p>
      <fieldset className="ask-fieldset">
        <legend className="ask-label" id={groupId}>
          Who signs in
        </legend>
        <div className="ask-radios">
          {WHO.map((w, i) => {
            const off = w.id !== "link" && !args.signIn;
            return (
              <label key={w.id} className={"ask-radio" + (who === w.id ? " is-on" : "") + (off ? " is-off" : "")}>
                <input
                  ref={i === 0 ? firstRadio : undefined}
                  type="radio"
                  name={groupId}
                  checked={who === w.id}
                  disabled={off}
                  onChange={() => setWho(w.id)}
                />
                {w.label}
              </label>
            );
          })}
        </div>
        {!args.signIn && (
          <p className="ask-small">
            Sign-in by email needs the app on your own address. Add one under Where, then choose people here. Until
            then it opens by link, and a row rule shows link visitors no rows.
          </p>
        )}
        {who === "domain" && (
          <Input aria-label="Email domain" placeholder="acme.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
        )}
        {who === "people" && (
          <Input
            aria-label="Emails"
            placeholder="ana@acme.com, raj@acme.com"
            value={people}
            onChange={(e) => setPeople(e.target.value)}
          />
        )}
        {who === "deal" && (
          <div className="ask-deal">
            <form
              className="ask-row"
              onSubmit={(e) => {
                e.preventDefault();
                void findDeals();
              }}
            >
              <Input aria-label="Find a deal" placeholder="Deal or company" value={dealQuery} onChange={(e) => setDealQuery(e.target.value)} />
              <Button type="submit" size="sm" variant="outline">
                Find
              </Button>
            </form>
            {deals === "missing" && <p className="ask-small ask-hold">Connect HubSpot or Salesforce first to pick a deal.</p>}
            {Array.isArray(deals) &&
              (deals.length ? (
                <div role="group" aria-label="Deals" className="ask-chips">
                  {deals.slice(0, 5).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={"ask-chip" + (deal?.id === d.id ? " is-on" : "")}
                      aria-pressed={deal?.id === d.id}
                      onClick={() => setDeal(d)}
                    >
                      {d.name}
                      {d.stage && <small>{d.stage}</small>}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="ask-small">No deal matches. Try the company name.</p>
              ))}
          </div>
        )}
      </fieldset>
      <div className="ask-block">
        <span className="ask-label">Which rows each person sees</span>
        {args.fields.length ? (
          <div className="ask-sentence">
            <span>Each person sees rows where</span>
            <select
              className="ask-select is-inline"
              aria-label="Field"
              value={allRows ? "*" : field}
              onChange={(e) => {
                setAllRows(e.target.value === "*");
                if (e.target.value !== "*") setField(e.target.value);
              }}
            >
              {!field && !allRows && <option value="">(choose a field)</option>}
              {args.fields.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
              <option value="*">(everyone sees all rows)</option>
            </select>
            {!allRows && field && (
              <>
                <span>matches</span>
                <select className="ask-select is-inline" aria-label="Matches" value={by} onChange={(e) => setBy(e.target.value as Match)}>
                  {MATCHES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
        ) : (
          <p className="ask-small">This app has no tables with people in them, so there is no row rule to set.</p>
        )}
        {args.fields.length > 0 && (
          <p className="ask-rule" aria-live="polite">
            {ruleLine(rule, who)}
          </p>
        )}
        {rule && (
          <form
            className="ask-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (as.trim()) setShown({ email: as.trim(), rows: viewAs(args.rows, rule, as) });
            }}
          >
            <Input aria-label="View as email" placeholder="View as ana@acme.com" value={as} onChange={(e) => setAs(e.target.value)} />
            <Button type="submit" size="sm" variant="outline" disabled={!as.trim()}>
              <Eye size={14} aria-hidden="true" />
              View as
            </Button>
          </form>
        )}
        {shown && (
          <p className="ask-small" role="status">
            {shown.rows === null
              ? `The app makes these rows after it opens. Check ${shown.email} with View as in Access once it is published.`
              : shown.rows.length === 0
                ? `${shown.email} sees no rows.`
                : `${shown.email} sees ${shown.rows.length} of ${args.rows.length} rows, for example ${String(
                    Object.values(shown.rows[0])[0] ?? "",
                  )}.`}
          </p>
        )}
      </div>
      <div className="ask-block">
        <span className="ask-label">Until</span>
        <div className="ask-row">
          <Input type="datetime-local" aria-label="End date" value={until} onChange={(e) => setUntil(e.target.value)} />
          {who === "deal" && (
            <label className="ask-check">
              <input type="checkbox" checked={dealEnds} onChange={(e) => setDealEnds(e.target.checked)} />
              or when the deal closes
            </label>
          )}
        </div>
      </div>
      <div className="ask-actions">
        <Button
          size="sm"
          disabled={!ready}
          onClick={() =>
            addResult({
              kind: "access",
              who,
              ...(who === "domain" ? { domain: domain.trim().replace(/^@/, "").toLowerCase() } : {}),
              ...(who === "people" ? { emails: emailList(people) } : {}),
              ...(who === "deal" && deal ? { deal: { id: deal.id, name: deal.name } } : {}),
              rule: args.fields.length ? rule : null,
              rows: args.fields.length > 0,
              until: { kind: dealEnds && who === "deal" ? "deal" : "date", at: end },
            })
          }
        >
          Continue
        </Button>
        {onMorePublish && (
          <button type="button" className="u-link" onClick={onMorePublish}>
            More options
          </button>
        )}
        <button type="button" className="u-link" onClick={() => addResult({ kind: "access", cancel: true })}>
          Not now
        </button>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- publish */

type Impact = { sentence?: string; plan?: string; monthly?: number; within?: boolean };

function PublishCard({ args, result, addResult }: Render<PublishAskArgs, PublishAnswer>) {
  const [impact, setImpact] = useState<Impact | null>(null);
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result) return;
    go.current?.focus({ preventScroll: true });
    let alive = true;
    void optional<Impact>("/api/billing/impact?new=1").then((r) => {
      if (alive && r.state === "ok") setImpact(r.data);
    });
    return () => {
      alive = false;
    };
  }, [result]);
  if (result)
    return <Card icon={null} title="" done={result.confirmed ? "Publishing…" : "Not published. Your draft is still here."} />;
  const price =
    impact &&
    (impact.sentence ??
      [impact.plan, impact.monthly != null ? `$${impact.monthly.toLocaleString()} a month` : ""].filter(Boolean).join(", "));
  return (
    <Card icon={<Send size={15} />} title={`Publish ${args.title}?`}>
      <ul className="ask-lines">
        {args.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {price && (
        <p className={"ask-price" + (impact?.within === false ? " is-over" : "")}>
          <span>Price</span>
          {price}
        </p>
      )}
      <div className="ask-actions">
        <Button ref={go} size="sm" onClick={() => addResult({ kind: "publish", confirmed: true })}>
          Publish
        </Button>
        <button type="button" className="u-link" onClick={() => addResult({ kind: "publish", confirmed: false })}>
          Not yet
        </button>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- retry */

function RetryCard({ args, result, addResult }: Render<RetryAskArgs, RetryAnswer>) {
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!result) again.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) return <Card icon={null} title="" done={result.again ? "Trying again." : "Stopped. Your request is still here."} />;
  return (
    <Card icon={<AlertTriangle size={15} />} title={args.repair ? "The fix did not finish" : "That step failed"} tone="error">
      <p className="ask-why">{args.reason}</p>
      <div className="ask-actions">
        <Button ref={again} size="sm" onClick={() => addResult({ kind: "retry", again: true })}>
          <RotateCcw size={14} aria-hidden="true" />
          Try again
        </Button>
        <button type="button" className="u-link" onClick={() => addResult({ kind: "retry", again: false })}>
          Dismiss
        </button>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- intent */

// One short question from the intent step, when something essential is
// missing. The answer goes back into the build as a note; the build carries
// on when the person answers or chooses to build anyway.
function IntentCard({ args, result, addResult }: Render<IntentAskArgs, IntentAnswer>) {
  const [answer, setAnswer] = useState("");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!result) box.current?.focus({ preventScroll: true });
  }, [result]);
  if (result) {
    const done =
      "skip" in result
        ? "Building with what you gave."
        : `Building for: ${result.answer}`;
    return <Card icon={null} title="" done={done} />;
  }
  const ready = answer.trim().length > 0;
  return (
    <Card icon={<MessageCircleQuestion size={15} />} title={args.question}>
      {args.who && args.job && (
        <p className="ask-why">
          Understood: {args.job} for {args.who}.
        </p>
      )}
      <form
        className="ask-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) addResult({ kind: "intent", answer: answer.trim() });
        }}
      >
        <label className="sr-only" htmlFor="ask-intent-answer">
          Your answer
        </label>
        <Input
          id="ask-intent-answer"
          ref={box}
          value={answer}
          placeholder="Type your answer"
          onChange={(e) => setAnswer(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!ready}>
          Continue
        </Button>
      </form>
      <div className="ask-actions">
        <button
          type="button"
          className="u-link"
          onClick={() => addResult({ kind: "intent", skip: true })}
        >
          Build it anyway
        </button>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- tools */

// The five ask cards as assistant-ui tool UIs, for MessagePrimitive.Parts
// `components.tools.by_name`. A tool-call part with one of these names renders
// its card; the card's addResult goes to the runtime's onAddToolResult.
const tool =
  <A, R>(Inner: (p: Render<A, R>) => ReactNode): ToolCallMessagePartComponent =>
  (p) => <Inner {...(p as unknown as Render<A, R>)} />;

export const askTools: Record<string, ToolCallMessagePartComponent> = {
  ask_data: tool(DataCard),
  ask_api: tool(ApiCard),
  ask_key: tool(KeyCard),
  ask_access: tool(AccessCard),
  ask_publish: tool(PublishCard),
  ask_retry: tool(RetryCard),
  ask_intent: tool(IntentCard),
};
