import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Check, Copy, ExternalLink, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "../api";
import { copyText } from "../clipboard";
import { optional } from "../optional";
import { UntilLine } from "../UntilLine";
import { KeepRunningPrompt } from "../keepRunning";
import { humanizeName } from "../readable";
import { parseLocalInput } from "../time";
import { track } from "../analytics";
import type { SitePlan } from "../CustomDomain";
import type { AppRun } from "../v2types";
import { Fold } from "./Popover";
import { localTime } from "./PublishPanel";
import "./access.css";

// The Access sheet. One place for who may open an app, which rows each person
// sees, where it lives and when it ends, with a View-as check and the price
// before anything changes. It replaces the share popover.

type Who = "link" | "domain" | "people" | "deal";
type Match = "email" | "domain" | "company" | "list";
// The row rule as y27/rows stores it (GET and POST /api/apps/{id}/rows).
type Rule =
  | { kind: "all" }
  | { kind: "match"; field: string; by: Match; assign?: Record<string, string[]> };
type RowsReply = {
  rule: Rule | null;
  sentence: string;
  everyoneWithLink?: boolean;
  check?: { blocked?: boolean; message?: string | null };
};
type Deal = { id: string; name: string; stage?: string; company?: string };
type Contact = { email: string; name?: string };
type Impact = {
  sentence?: string;
  plan?: string;
  activeApps?: number;
  outsideUsers?: number;
  monthly?: number;
  within?: boolean;
};

const MATCH_WORDS: Record<Match, string> = {
  email: "their email",
  domain: "their email domain",
  company: "their company from the CRM contact",
  list: "a list you assign",
};

export function ruleSentence(r: Rule | null): string {
  if (!r) return "Only you see the rows.";
  if (r.kind === "all") return "Everyone sees all rows.";
  return `Each person sees rows where ${r.field} matches ${MATCH_WORDS[r.by]}.`;
}

// A starter names its default row rule in the page config ("defaultRule").
export function defaultRuleOf(html: string): Rule | null {
  const found = /"defaultRule"\s*:\s*(\{[^{}]*\})/.exec(html)?.[1];
  if (!found) return null;
  try {
    const value = JSON.parse(found) as Partial<Extract<Rule, { kind: "match" }>>;
    if (
      value.kind !== "match" ||
      typeof value.field !== "string" ||
      !value.field ||
      !(value.by && value.by in MATCH_WORDS)
    )
      return null;
    return { kind: "match", field: value.field, by: value.by as Match };
  } catch {
    return null;
  }
}

// Text fields of the app's declared tables: the fields a row rule may match on.
export function textFields(tables: Record<string, unknown> | undefined): string[] {
  const out = new Set<string>();
  for (const t of Object.values(tables ?? {})) {
    const cols = (t as { columns?: Record<string, { type?: string }> })?.columns ?? {};
    for (const [name, col] of Object.entries(cols)) if ((col?.type ?? "text") === "text") out.add(name);
  }
  return [...out];
}

function whoFrom(app: AppRun): Who {
  const p = app.site?.plan;
  if (p?.mode === "domain") return "domain";
  if (p?.mode === "emails") return "people";
  return "link";
}

const emailList = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];

export function AccessSheet({
  app,
  open,
  onOpenChange,
  url,
  justPublished,
  autoCopied,
  linkNote,
  onSaveEnds,
  embed,
  domain,
  assigned,
  reload,
  onCloseApp,
  loadFields,
  loadDefaultRule,
}: {
  app: AppRun;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url?: string;
  justPublished?: boolean;
  autoCopied?: boolean;
  linkNote: string;
  onSaveEnds?: (deadline: number) => Promise<void>;
  embed?: ReactNode;
  domain?: ReactNode;
  // Apps for chosen people manage access with their own list.
  assigned?: ReactNode;
  reload: () => Promise<void>;
  onCloseApp?: () => void;
  // The text fields a row rule may match on, read from the app file.
  loadFields?: () => Promise<string[]>;
  // The starter's default row rule, when its config names one.
  loadDefaultRule?: () => Promise<Rule | null>;
}) {
  const copyButton = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(!!autoCopied);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="as-scrim" />
        <DialogPrimitive.Content
          className="as-sheet"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            if (!copyButton.current) return;
            e.preventDefault();
            copyButton.current.focus();
          }}
        >
          <header className="as-head">
            <div>
              <DialogPrimitive.Title className="as-title">
                {justPublished ? "Your app is live" : "Access"}
              </DialogPrimitive.Title>
              <p className="as-sub">{app.title}</p>
            </div>
            <DialogPrimitive.Close className="as-x" aria-label="Close">
              <X size={18} />
            </DialogPrimitive.Close>
          </header>
          <div className="as-body">
            {url ? (
              <section className="as-sec as-link-sec">
                {justPublished && (
                  <p className="as-done" role="status">
                    <Check size={15} aria-hidden="true" />
                    {autoCopied ? "Link copied. Send it to your prospect." : "Copy the link and send it."}
                  </p>
                )}
                <div className="as-link">
                  <Input
                    readOnly
                    aria-label="App link"
                    value={url}
                    className="font-mono text-[13px]"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button
                    ref={copyButton}
                    type="button"
                    onClick={async () => {
                      const ok = await copyText(url);
                      setCopyFailed(!ok);
                      setCopied(ok);
                      if (ok) track("access_link_copied", {});
                    }}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                    {copied ? "Copied" : "Copy link"}
                  </Button>
                  <Button asChild variant="outline" size="icon" aria-label="Open the app">
                    <a href={url} target="_blank" rel="noreferrer">
                      <ExternalLink size={15} />
                    </a>
                  </Button>
                </div>
                {copyFailed && (
                  <p className="as-error" role="alert">
                    Could not copy. Select the link and copy it yourself.
                  </p>
                )}
                <p className="as-note">{linkNote}</p>
              </section>
            ) : (
              <p className="as-note as-sec">{linkNote}</p>
            )}
            <section className="as-sec">
              <h3>Who</h3>
              {assigned ?? <WhoPicker app={app} reload={reload} canConnect={!!domain} />}
            </section>
            <section className="as-sec">
              <h3>Rows</h3>
              <RowRule
                app={app}
                loadFields={loadFields}
                loadDefaultRule={loadDefaultRule}
              />
            </section>
            <section className="as-sec">
              <h3>View as</h3>
              <ViewAs app={app} />
            </section>
            {(embed || domain) && (
              <section className="as-sec">
                <h3>Where</h3>
                <div className="as-folds">
                  {domain && <Fold title="Your own address and sign-in">{domain}</Fold>}
                  {embed && <Fold title="Embed in your product or site">{embed}</Fold>}
                </div>
              </section>
            )}
            <section className="as-sec">
              <h3>Until</h3>
              <Until app={app} onSaveEnds={onSaveEnds} reload={reload} />
            </section>
          </div>
          <footer className="as-foot">
            <PriceImpact app={app} />
            {onCloseApp && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="as-close-app"
                onClick={onCloseApp}
              >
                <Square size={13} aria-hidden="true" />
                Close app
              </Button>
            )}
          </footer>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function WhoPicker({ app, reload, canConnect }: { app: AppRun; reload: () => Promise<void>; canConnect: boolean }) {
  const site = app.site;
  const [who, setWho] = useState<Who>(() => whoFrom(app));
  const [domain, setDomain] = useState(site?.plan.mode === "domain" ? site.plan.domain : "");
  const [people, setPeople] = useState(
    site?.plan.mode === "emails" ? site.plan.emails.join(", ") : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [crm, setCrm] = useState<"unknown" | "ok" | "missing">("unknown");
  const [query, setQuery] = useState("");
  const [deals, setDeals] = useState<Deal[]>([]);
  const [deal, setDeal] = useState<Deal | null>(null);
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      void optional<{ deals: Deal[] } | Deal[]>(
        "/api/crm/deals?q=" + encodeURIComponent(query.trim()),
      ).then((r) => {
        if (!alive) return;
        if (r.state === "missing") return setCrm("missing");
        if (r.state === "ok") {
          setCrm("ok");
          setDeals(Array.isArray(r.data) ? r.data : (r.data.deals ?? []));
        }
      });
    }, query ? 250 : 0);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [query]);
  async function pickDeal(d: Deal) {
    setDeal(d);
    setContacts(null);
    const r = await optional<{ contacts: Contact[] } | Contact[]>(
      `/api/crm/deals/${encodeURIComponent(d.id)}/contacts`,
    );
    const list = r.state === "ok" ? (Array.isArray(r.data) ? r.data : (r.data.contacts ?? [])) : [];
    setContacts(list);
    setPicked(new Set(list.map((c) => c.email.toLowerCase())));
  }
  const unavailable = (option: Who) =>
    (!site && option !== "link") || (option === "deal" && crm === "missing");
  const plan: SitePlan | null =
    who === "link"
      ? { mode: "open" }
      : who === "domain"
        ? domain.trim()
          ? { mode: "domain", domain: domain.trim().replace(/^@/, "").toLowerCase() }
          : null
        : who === "people"
          ? emailList(people).length
            ? { mode: "emails", emails: emailList(people) }
            : null
          : picked.size
            ? { mode: "emails", emails: [...picked] }
            : null;
  async function save() {
    if (!plan || !site) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      await api("/api/apps/" + app.id + "/domain", {
        method: "signin",
        hostname: site.host,
        signIn: plan,
      });
      await reload();
      setSaved(
        plan.mode === "open"
          ? "Saved. Anyone with the link can open it."
          : plan.mode === "domain"
            ? `Saved. People at ${plan.domain} sign in with their work email.`
            : `Saved. ${plan.emails.length === 1 ? "1 person signs" : plan.emails.length + " people sign"} in with their email.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const options: { id: Who; label: string; hint: string }[] = [
    { id: "link", label: "Anyone with the link", hint: "No sign-in. Fast for a first look." },
    { id: "domain", label: "People at an email domain", hint: "They sign in with a work email, such as acme.com." },
    { id: "people", label: "Named people", hint: "Only the emails you list." },
    {
      id: "deal",
      label: "Contacts on a CRM deal",
      hint: crm === "missing" ? "Needs HubSpot or Salesforce connected." : "Pick the deal; its contacts sign in.",
    },
  ];
  return (
    <div className="as-who">
      <div className="as-options" role="radiogroup" aria-label="Who may open it">
        {options.map((o) => (
          <label
            key={o.id}
            className={"as-option" + (who === o.id ? " is-on" : "") + (unavailable(o.id) ? " is-off" : "")}
          >
            <input
              type="radio"
              name="as-who"
              value={o.id}
              checked={who === o.id}
              disabled={unavailable(o.id)}
              onChange={() => {
                setWho(o.id);
                setSaved("");
                setError("");
              }}
            />
            <span>
              <strong>{o.label}</strong>
              <small>{o.hint}</small>
            </span>
          </label>
        ))}
      </div>
      {who === "domain" && (
        <label className="as-field">
          <span>Email domain</span>
          <Input
            value={domain}
            placeholder="acme.com"
            onChange={(e) => setDomain(e.target.value)}
          />
        </label>
      )}
      {who === "people" && (
        <label className="as-field">
          <span>Emails, separated by commas</span>
          <Input
            value={people}
            placeholder="dana@acme.com, lee@acme.com"
            onChange={(e) => setPeople(e.target.value)}
          />
        </label>
      )}
      {who === "deal" && crm === "ok" && (
        <div className="as-deal">
          <label className="as-field">
            <span>Deal</span>
            <Input
              value={query}
              placeholder="Search deals"
              onChange={(e) => {
                setQuery(e.target.value);
                setDeal(null);
                setContacts(null);
              }}
            />
          </label>
          {!deal && (
            <ul className="as-list">
              {deals.slice(0, 6).map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => void pickDeal(d)}>
                    <strong>{d.name}</strong>
                    {d.stage && <small>{d.stage}</small>}
                  </button>
                </li>
              ))}
              {deals.length === 0 && <li className="as-note">No deals match.</li>}
            </ul>
          )}
          {deal && contacts === null && <p className="as-note">Reading contacts on {deal.name}…</p>}
          {deal && contacts && (
            <ul className="as-list">
              {contacts.length === 0 && <li className="as-note">This deal has no contacts with an email.</li>}
              {contacts.map((c) => {
                const key = c.email.toLowerCase();
                return (
                  <li key={key}>
                    <label className="as-check">
                      <input
                        type="checkbox"
                        checked={picked.has(key)}
                        onChange={(e) =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (e.target.checked) n.add(key);
                            else n.delete(key);
                            return n;
                          })
                        }
                      />
                      {c.name ? `${c.name}, ${c.email}` : c.email}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {!site ? (
        <p className="as-note as-hold">
          {canConnect
            ? "To require email sign-in, open Where and connect your own address first."
            : "Email sign-in requires a hosted app with its own address."}
        </p>
      ) : (
        site && (
          <div className="as-actions">
            <Button type="button" size="sm" disabled={busy || !plan} onClick={() => void save()}>
              {busy ? "Saving…" : "Save who can open it"}
            </Button>
            {saved && (
              <span className="as-ok" role="status">
                {saved}
              </span>
            )}
          </div>
        )
      )}
      {error && (
        <p className="as-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function RowRule({
  app,
  loadFields,
  loadDefaultRule,
}: {
  app: AppRun;
  loadFields?: () => Promise<string[]>;
  loadDefaultRule?: () => Promise<Rule | null>;
}) {
  const path = `/api/apps/${encodeURIComponent(app.id)}/rows`;
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [reply, setReply] = useState<RowsReply | null>(null);
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<string[] | null>(null);
  const [suggested, setSuggested] = useState<Rule | null>(null);
  const [field, setField] = useState("");
  const [match, setMatch] = useState<Match>("email");
  const [assign, setAssign] = useState("");
  const [all, setAll] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void optional<RowsReply>(path).then((r) => {
      if (!alive) return;
      if (r.state === "ok") {
        setReply(r.data);
        setState("ok");
      } else setState(r.state === "missing" ? "missing" : "error");
    });
    return () => {
      alive = false;
    };
  }, [path]);
  useEffect(() => {
    if (!editing || fields !== null) return;
    let alive = true;
    Promise.all([
      (loadFields?.() ?? Promise.resolve([])).catch(() => [] as string[]),
      (loadDefaultRule?.() ?? Promise.resolve(null)).catch(() => null),
    ]).then(([list, rule]) => {
      if (!alive) return;
      setFields(list);
      setSuggested(rule);
    });
    return () => {
      alive = false;
    };
  }, [editing, fields, loadFields, loadDefaultRule]);
  // Each time the builder opens: the saved rule, else the starter's default
  // rule when its field is one the app has, else a likely field.
  useEffect(() => {
    if (!editing || fields === null) return;
    if (reply?.rule?.kind === "match") {
      setField(reply.rule.field);
      setMatch(reply.rule.by);
      return;
    }
    if (suggested?.kind === "match" && fields.includes(suggested.field)) {
      setField(suggested.field);
      setMatch(suggested.by);
      return;
    }
    setField(fields.find((f) => /email|owner|company|account|domain/i.test(f)) || fields[0] || "");
  }, [editing, fields, suggested, reply]);
  if (state === "loading") return <p className="as-note">Reading the row rule…</p>;
  if (state === "missing")
    return (
      <p className="as-note as-hold">
        {app.accessPlan
          ? "Each person sees only the rows assigned to them."
          : "Everyone who opens it sees all rows. A rule per person is not on this server yet."}
      </p>
    );
  if (state === "error" || !reply)
    return <p className="as-error">Could not read the row rule. Reload to try again.</p>;
  function parseAssign(): Record<string, string[]> | string {
    const out: Record<string, string[]> = {};
    for (const line of assign.split("\n")) {
      if (!line.trim()) continue;
      const [email, rest = ""] = line.split(/:(.*)/s);
      const values = rest.split(",").map((v) => v.trim()).filter(Boolean);
      if (!email.includes("@") || !values.length)
        return "Write one person per line: email, a colon, then their values.";
      out[email.trim().toLowerCase()] = values;
    }
    return Object.keys(out).length ? out : "Assign values to at least one email.";
  }
  async function save(rule: unknown) {
    setBusy(true);
    setError("");
    try {
      const next = await api<RowsReply>(path, { rule });
      setReply(next);
      setEditing(false);
      setConfirmAll(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit() {
    if (all) {
      if (!confirmAll) return setError("Tick the box to confirm everyone sees every row.");
      return void save({ kind: "all", confirm: true });
    }
    if (!field) return setError("Choose the field that holds each person's value.");
    if (match === "list") {
      const parsed = parseAssign();
      if (typeof parsed === "string") return setError(parsed);
      return void save({ kind: "match", field, by: "list", assign: parsed });
    }
    void save({ kind: "match", field, by: match });
  }
  const linkAll = reply.everyoneWithLink;
  return (
    <div className="as-rule">
      {!editing ? (
        <>
          <p className={"as-sentence" + (reply.rule?.kind === "all" || linkAll ? " is-all" : "")}>
            {reply.sentence || ruleSentence(reply.rule)}
          </p>
          {reply.rule?.kind === "match" && whoFrom(app) === "link" && (
            <p className="as-note as-hold as-warn" role="note">
              People opening the plain link see no rows. {app.site
                ? "Send them the sign-in link for your own address."
                : "Connect your own address so people can sign in."}
            </p>
          )}
          {reply.check?.blocked && reply.check.message && (
            <p className="as-note as-hold">{reply.check.message}</p>
          )}
          <span className="as-actions">
            <button type="button" className="u-link" onClick={() => setEditing(true)}>
              {reply.rule ? "Change the rule" : "Set a rule"}
            </button>
            {reply.rule && (
              <button type="button" className="u-link" disabled={busy} onClick={() => void save(null)}>
                Clear it
              </button>
            )}
          </span>
        </>
      ) : (
        <>
          <p className="as-sentence as-builder">
            Each person sees rows where{" "}
            <select aria-label="Field" value={field} disabled={all || !fields} onChange={(e) => setField(e.target.value)}>
              {fields === null && <option value="">reading fields</option>}
              {fields?.length === 0 && <option value="">no text fields</option>}
              {fields?.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>{" "}
            matches{" "}
            <select aria-label="Matches" value={match} disabled={all} onChange={(e) => setMatch(e.target.value as Match)}>
              {(Object.keys(MATCH_WORDS) as Match[]).map((m) => (
                <option key={m} value={m}>
                  {MATCH_WORDS[m]}
                </option>
              ))}
            </select>
            .
          </p>
          {match === "list" && !all && (
            <label className="as-field">
              <span>One person per line: email, a colon, then their values</span>
              <textarea
                className="as-textarea"
                rows={3}
                value={assign}
                placeholder={"dana@acme.com: Acme, Acme EU\nlee@globex.com: Globex"}
                onChange={(e) => setAssign(e.target.value)}
              />
            </label>
          )}
          <label className="as-check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Everyone sees all rows instead
          </label>
          {all && (
            <label className="as-check as-warn">
              <input type="checkbox" checked={confirmAll} onChange={(e) => setConfirmAll(e.target.checked)} />
              I understand every person who opens it sees every row.
            </label>
          )}
          <div className="as-actions">
            <Button type="button" size="sm" disabled={busy} onClick={submit}>
              {busy ? "Saving…" : "Save the rule"}
            </Button>
            <button type="button" className="u-link" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="as-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function ViewAs({ app }: { app: AppRun }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "missing">("idle");
  const [result, setResult] = useState<{
    email: string;
    rows: Record<string, unknown>[];
    sentence?: string;
    by?: string;
  } | null>(null);
  const [error, setError] = useState("");
  async function run() {
    const who = email.trim().toLowerCase();
    if (!who.includes("@")) {
      setError("Enter an email, such as dana@acme.com.");
      return;
    }
    setState("busy");
    setError("");
    const r = await optional<{
      sentence?: string;
      rows?: Record<string, unknown>[];
      tables?: Record<string, { rows: Record<string, unknown>[]; error?: string }>;
    }>(
      `/api/apps/${encodeURIComponent(app.id)}/view-as`,
      { email: who },
    );
    if (r.state === "missing") return setState("missing");
    setState("idle");
    if (r.state === "error") return setError(r.message);
    const tables = Object.entries(r.data.tables ?? {});
    const rows = r.data.rows ?? tables.flatMap(([, t]) => t.rows);
    setResult({
      email: who,
      rows,
      sentence: r.data.sentence,
      by: tables.map(([name, t]) => `${name} ${t.rows.length}`).join(", "),
    });
  }
  if (state === "missing")
    return (
      <p className="as-note as-hold">
        Checking what one person sees is not on this server yet. Open the link in a private window to try it.
      </p>
    );
  const cols = result?.rows.length ? Object.keys(result.rows[0]).filter((k) => !k.startsWith("_")).slice(0, 4) : [];
  return (
    <div className="as-viewas">
      <form
        className="as-link"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <label className="as-field">
          <span>Email to view as</span>
          <Input
            type="email"
            placeholder="dana@acme.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outline" disabled={state === "busy"}>
          {state === "busy" ? "Checking…" : "View as"}
        </Button>
      </form>
      {error && (
        <p className="as-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="as-viewas-out" role="status">
          <p>
            <strong>{result.email}</strong> sees {result.rows.length.toLocaleString()}{" "}
            {result.rows.length === 1 ? "row" : "rows"}
            {result.by ? ` (${result.by})` : ""}.
          </p>
          {/* The rule is already written above; repeat it only to explain an empty view. */}
          {result.sentence && result.rows.length === 0 && (
            <p className="as-note">{result.sentence}</p>
          )}
          {cols.length > 0 && (
            <table>
              <thead>
                <tr>
                  {cols.map((c) => (
                    <th key={c}>{humanizeName(c)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(0, 5).map((row, i) => (
                  <tr key={i}>
                    {cols.map((c) => (
                      <td key={c}>{String(row[c] ?? "")}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {result.rows.length > 5 && (
            <p className="as-note">Showing the first 5 of {result.rows.length.toLocaleString()}.</p>
          )}
        </div>
      )}
    </div>
  );
}

type EndKind = "date" | "deal" | "goal" | "manual";

function Until({
  app,
  onSaveEnds,
  reload,
}: {
  app: AppRun;
  onSaveEnds?: (deadline: number) => Promise<void>;
  reload?: () => Promise<void>;
}) {
  const [kind, setKind] = useState<EndKind>(app.end?.kind ?? "date");
  const [value, setValue] = useState(localTime(app.deadline));
  const [goal, setGoal] = useState(app.end?.kind === "goal" ? (app.end.label ?? "") : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [endRoute, setEndRoute] = useState<"unknown" | "missing">("unknown");
  // The CRM deal this app runs until, when one is set: the sheet opens on it.
  const [deal, setDeal] = useState<{ id: string; name: string; stage: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void optional<{ deal: { id: string; name: string; stage: string } | null }>(
      `/api/apps/${encodeURIComponent(app.id)}/deal`,
    ).then((r) => {
      if (!alive || r.state !== "ok" || !r.data.deal) return;
      setDeal(r.data.deal);
      // A saved end condition stays selected; a deal is only the default.
      if (!app.end || app.end.kind === "deal") setKind("deal");
    });
    return () => {
      alive = false;
    };
  }, [app.id, app.end]);
  useEffect(() => {
    if (!app.end) return;
    setKind(app.end.kind);
    if (app.end.kind === "goal") setGoal(app.end.label ?? "");
  }, [app.end]);
  async function save() {
    setError("");
    setNote("");
    if (kind === "date") {
      if (!onSaveEnds) return;
      const next = parseLocalInput(value);
      if (!Number.isFinite(next) || next <= Date.now()) {
        setError("Choose an end time in the future.");
        return;
      }
      setBusy(true);
      try {
        await onSaveEnds(next);
        setNote("Saved. The link stops working at that time.");
      } catch (e) {
        setError((e as Error).message || "Could not save the end time.");
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    const body =
      kind === "deal"
        ? { kind, ...(deal ? { dealId: deal.id, label: deal.name } : {}) }
        : kind === "goal"
          ? { kind, label: goal.trim() }
          : { kind };
    const r = await optional(`/api/apps/${encodeURIComponent(app.id)}/end`, body);
    setBusy(false);
    if (r.state === "missing") return setEndRoute("missing");
    if (r.state === "error") return setError(r.message);
    await reload?.().catch(() => {});
    setNote(
      kind === "deal"
        ? "Saved. It ends when the deal closes, won or lost. The date stays as the latest end."
        : kind === "goal"
          ? "Saved. It ends when you mark the goal met. The date stays as the latest end."
          : "Saved. It stays open until you close it. The date stays as the latest end.",
    );
  }
  const kinds: { id: EndKind; label: string }[] = [
    { id: "date", label: "A date" },
    { id: "deal", label: "Deal stage" },
    { id: "goal", label: "A goal" },
    { id: "manual", label: "By hand" },
  ];
  return (
    <div className="as-until">
      <UntilLine size="wide" createdAt={app.createdAt} deadline={app.deadline} closedAt={app.closedAt} />
      {onSaveEnds && (
        <KeepRunningPrompt app={app} variant="popover" onExtend={(next) => onSaveEnds(next)} />
      )}
      {app.end && app.end.kind !== "date" && (
        <p className="as-note">
          {app.end.kind === "deal"
            ? "Also ends when the deal closes, won or lost."
            : app.end.kind === "goal"
              ? `Also ends when the goal is met${app.end.label ? ": " + app.end.label : ""}.`
              : "Also ends when you close it by hand."}
        </p>
      )}
      <div className="as-seg" role="radiogroup" aria-label="It ends on">
        {kinds.map((k) => (
          <button
            key={k.id}
            type="button"
            role="radio"
            aria-checked={kind === k.id}
            className={kind === k.id ? "is-on" : ""}
            onClick={() => {
              setKind(k.id);
              setError("");
              setNote("");
            }}
          >
            {k.label}
          </button>
        ))}
      </div>
      {kind === "date" && (
        <label className="as-field">
          <span>Ends at</span>
          <Input
            type="datetime-local"
            value={value}
            min={localTime(Date.now() + 60000)}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      )}
      {kind === "goal" && (
        <label className="as-field">
          <span>The goal, in a few words</span>
          <Input value={goal} placeholder="Security review signed" onChange={(e) => setGoal(e.target.value)} />
        </label>
      )}
      {kind === "deal" && deal && (
        <p className="as-note">
          Ends when {deal.name} closes, won or lost. Now: {deal.stage}. The date above stays as the
          latest end.
        </p>
      )}
      {kind === "deal" && deal ? null : kind !== "date" && endRoute === "missing" ? (
        <p className="as-note as-hold">
          Ending on a deal stage, a goal or by hand is not on this server yet. The date above still
          applies.
        </p>
      ) : (
        <div className="as-actions">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || (kind === "date" && !onSaveEnds) || (kind === "goal" && !goal.trim())}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save the end"}
          </Button>
          {note && (
            <span className="as-ok" role="status">
              {note}
            </span>
          )}
        </div>
      )}
      {error && (
        <p className="as-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function PriceImpact({ app }: { app: AppRun }) {
  const [impact, setImpact] = useState<Impact | null>(null);
  useEffect(() => {
    let alive = true;
    void optional<Impact>("/api/billing/impact?app=" + encodeURIComponent(app.id)).then((r) => {
      if (alive && r.state === "ok") setImpact(r.data);
    });
    return () => {
      alive = false;
    };
  }, [app.id]);
  if (!impact) return <span />;
  const text =
    impact.sentence ??
    [
      impact.activeApps != null ? `${impact.activeApps} active ${impact.activeApps === 1 ? "app" : "apps"}` : "",
      impact.outsideUsers != null
        ? `${impact.outsideUsers} outside ${impact.outsideUsers === 1 ? "person" : "people"}`
        : "",
    ]
      .filter(Boolean)
      .join(", ") +
      (impact.plan ? ` on ${impact.plan}` : "") +
      (impact.monthly != null ? `, $${impact.monthly.toLocaleString()} a month` : "") +
      ".";
  return (
    <p className={"as-price" + (impact.within === false ? " is-over" : "")}>
      <span className="as-price-label">Price</span>
      {text}
    </p>
  );
}
