import { useEffect, useState } from "react";
import { Workflow } from "lucide-react";
import { api } from "../api";
import FlowView from "../FlowView";
import { optional } from "../optional";
import { whoUses } from "../AppLedger";
import { UntilLine } from "../UntilLine";
import type { BusinessMapData } from "../BusinessMap";
import type { AppRun } from "../v2types";
import "./contract.css";

// The Contract panel: in plain words, what this app may read, what it may do,
// who may sign in, which rows they see and when it ends. It is the page a
// buyer's security reviewer reads, so every line is a fact from the server.

type MapApp = BusinessMapData["apps"][number];
type RowRule = { sentence?: string; rule?: unknown; everyoneWithLink?: boolean };

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const list = (xs: string[]) =>
  xs.length <= 2 ? xs.join(" and ") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1];

export function Contract({
  app,
  version,
  versions,
  onAccess,
  onHistory,
  onCode,
  onPreview,
}: {
  app: AppRun;
  version?: number;
  versions?: number;
  onAccess?: () => void;
  onHistory?: () => void;
  /** Open the code editor, where actions, functions and feeds are declared. */
  onCode?: () => void;
  /** Open the preview tab, the app screen itself. */
  onPreview?: () => void;
}) {
  const [entry, setEntry] = useState<MapApp | null | undefined>(undefined);
  const [rule, setRule] = useState<RowRule | null | "missing">(null);
  const [flowOpen, setFlowOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    api<BusinessMapData>("/api/map")
      .then((m) => alive && setEntry(m.apps.find((a) => a.appId === app.id) ?? null))
      .catch(() => alive && setEntry(null));
    void optional<RowRule>(`/api/apps/${encodeURIComponent(app.id)}/rows`).then((r) => {
      if (!alive) return;
      setRule(r.state === "ok" ? r.data : r.state === "missing" ? "missing" : null);
    });
    return () => {
      alive = false;
    };
  }, [app.id, app.version]);
  const finished = !!app.closedAt;
  const reads: string[] = [];
  // Map objects the app asked for that the owner has not allowed yet.
  const waiting = (entry?.uses ?? []).filter((u) => u.access === "none" && u.asked);
  const own: string[] = [];
  const does: { text: string; confirm?: boolean }[] = [];
  if (entry) {
    for (const r of entry.reads)
      reads.push(`${cap(r.name || r.list.replace(/^list\//, ""))}: ${r.fields.slice(0, 4).join(", ")}${r.fields.length > 4 ? ` and ${r.fields.length - 4} more` : ""}`);
    for (const u of entry.uses ?? [])
      reads.push(
        `${cap(u.object.replace(/^map\//, ""))} on the map: ` +
          (u.access === "write"
            ? "may read and change"
            : u.access === "read"
              ? "may read"
              : u.asked
                ? `asks to ${u.asked === "write" ? "read and change" : "read"}, not allowed yet`
                : "no access"),
      );
    own.push(...entry.objects.map((o) => o.split("/").pop() ?? o));
    for (const a of entry.actions) does.push({ text: a.label || a.name, confirm: a.confirm });
    for (const f of entry.functions)
      if (f.writes.length)
        does.push({
          text: `${cap(f.name.replace(/[-_]/g, " "))}: changes ${list(f.writes)}${f.ownerOnly ? ", owner only" : ""}`,
        });
    for (const f of entry.feeds) reads.push(`${f.label || f.name} from ${f.source}`);
  }
  const served = rule && rule !== "missing" && rule.sentence ? rule : null;
  const ruleText = served
    ? served.sentence!
    : app.accessPlan
      ? "Each person sees only the rows assigned to them."
      : "Everyone who opens it sees all rows.";
  const allRows = served
    ? !!served.everyoneWithLink || (served.rule as { kind?: string } | null)?.kind === "all"
    : !app.accessPlan;
  return (
    <div className="ct" aria-label="What this app may do">
      <header className="ct-head">
        <h2>Contract</h2>
        <p>What this app may do, in plain words.</p>
        <button type="button" className="ct-flow-open" onClick={() => setFlowOpen(true)}>
          <Workflow size={14} aria-hidden="true" />
          See the flow
        </button>
      </header>
      <section className="ct-sec">
        <h3>Reads</h3>
        {entry === undefined ? (
          <p className="ct-quiet">Reading the map…</p>
        ) : reads.length ? (
          <ul>
            {reads.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : (
          <p>No data from your map. Only what people type into it.</p>
        )}
        {!finished && waiting.map((u) => (
          <a key={u.object} className="u-link" href={"#map/" + u.object}>
            Allow {u.object.replace(/^map\//, "")} on the map
          </a>
        ))}
        {own.length > 0 && (
          <p className="ct-quiet">
            Keeps its own {own.length === 1 ? "table" : "tables"}: {list(own)}.
          </p>
        )}
      </section>
      <section className="ct-sec">
        <h3>May do</h3>
        {does.length ? (
          <ul>
            {does.map((d) => (
              <li key={d.text}>
                {d.text}
                {d.confirm && <span className="ct-tag">asks first</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p>Save answers to its own tables. Nothing outside Untl.</p>
        )}
        <p className="ct-quiet">
          AI calls allowed: {(app.aiLimit ?? 200).toLocaleString()}
        </p>
      </section>
      <section className="ct-sec">
        <h3>Who signs in</h3>
        <p>{finished ? "No one. The link no longer opens." : whoUses(app)}</p>
        {app.customDomain && app.site && <p className="ct-quiet">On {app.site.host}</p>}
        {app.embedOrigin && <p className="ct-quiet">Embedded on {app.embedOrigin}</p>}
        {!finished && <p className={allRows ? "ct-warn" : ""}>{ruleText}</p>}
        {onAccess && !finished && (
          <button className="u-link" onClick={onAccess}>
            Change access
          </button>
        )}
      </section>
      <section className="ct-sec">
        <h3>{finished ? "Ended" : "Ends"}</h3>
        <UntilLine size="wide" createdAt={app.createdAt} deadline={app.deadline} closedAt={app.closedAt} />
        {finished ? (
          <p className="ct-quiet">The link no longer opens. Results stay on the map.</p>
        ) : (
          <p className="ct-quiet">After that the link stops working. Results stay on the map.</p>
        )}
      </section>
      <section className="ct-sec">
        <h3>Version</h3>
        <p>
          {version ? `Version ${version} is what people see.` : "Not published yet."}
          {versions && versions > 1 ? ` ${versions} versions in all.` : ""}
        </p>
        {onHistory && (
          <button className="u-link" onClick={onHistory}>
            See history
          </button>
        )}
      </section>
      {flowOpen && (
        <FlowView
          input={{
            title: app.title,
            finished,
            deadline: app.deadline,
            closedAt: app.closedAt ?? null,
            who: whoUses(app),
            ruleText,
            allRows,
            reads: entry?.reads ?? [],
            uses: entry?.uses ?? [],
            objects: entry?.objects ?? [],
            functions: entry?.functions ?? [],
            actions: entry?.actions ?? [],
            feeds: entry?.feeds ?? [],
            onAccess: finished ? undefined : onAccess,
            onCode,
            onPreview,
          }}
          onClose={() => setFlowOpen(false)}
        />
      )}
    </div>
  );
}

// The Contract for a draft, before it is published: the same five questions,
// answered from what the draft holds now. Nobody outside sees a draft.
export function DraftContract({
  reads,
  tables,
  functions = [],
  writeActions = [],
  server,
  steps,
  aiLimit,
  ends,
  version,
}: {
  reads: { name: string; fields: string[] }[];
  tables: string[];
  functions?: { name: string; writes: string[]; ownerOnly: boolean }[];
  writeActions?: string[];
  server: boolean;
  steps: { label: string; name: string }[];
  aiLimit: number;
  ends: number | null;
  version: number;
}) {
  const now = Date.now();
  return (
    <div className="ct" aria-label="What this app may do">
      <header className="ct-head">
        <h2>Contract</h2>
        <p>What this app will be allowed to do once you publish it.</p>
      </header>
      <section className="ct-sec">
        <h3>Reads</h3>
        {reads.length ? (
          <ul>
            {reads.map((r) => (
              <li key={r.name}>
                {cap(r.name)}: {r.fields.slice(0, 4).join(", ")}
                {r.fields.length > 4 ? ` and ${r.fields.length - 4} more` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p>No data from your map. Type @ in the prompt or use Attach data to add some.</p>
        )}
        {tables.length > 0 && (
          <p className="ct-quiet">
            Keeps its own {tables.length === 1 ? "table" : "tables"}: {list(tables)}.
          </p>
        )}
      </section>
      <section className="ct-sec">
        <h3>May do</h3>
        <ul>
          <li>Save answers to its own tables</li>
          {server && <li>Run its server action when someone saves</li>}
          {functions.map((f) => (
            <li key={f.name}>
              {cap(f.name.replace(/[-_]/g, " "))}
              {f.writes.length ? `: changes ${list(f.writes)}` : ""}
              {f.ownerOnly ? ", owner only" : ""}
            </li>
          ))}
          {writeActions.filter(Boolean).map((a) => (
            <li key={a}>
              {a}
              <span className="ct-tag">asks first</span>
            </li>
          ))}
          {steps.map((s) => (
            <li key={s.name}>AI step: {s.label || s.name}</li>
          ))}
        </ul>
        <p className="ct-quiet">AI calls allowed: {aiLimit.toLocaleString()}</p>
      </section>
      <section className="ct-sec">
        <h3>Who signs in</h3>
        <p>Only you, until you publish. Then you choose in Access.</p>
      </section>
      <section className="ct-sec">
        <h3>Ends</h3>
        {ends ? (
          <UntilLine size="wide" createdAt={now} deadline={ends} now={now} />
        ) : (
          <p>You choose the end when you publish.</p>
        )}
      </section>
      <section className="ct-sec">
        <h3>Version</h3>
        <p>{version ? `Draft, version ${version}. Nobody else sees it.` : "Building the first version."}</p>
      </section>
    </div>
  );
}
