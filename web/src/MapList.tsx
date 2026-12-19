import { useMemo, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { BusinessMapData } from "./BusinessMap";
import { pluralName } from "./connectData";
import "./maplist.css";

// The map, read as a list. Objects with their counts first, then how they
// link, said as sentences, then where each source stands. Apps come and go;
// this list is what stays.

type Obj = BusinessMapData["objects"][number];

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// "Orders has many Refunds" reads better as "Order has many Refunds".
const one = (s: string) => (/[^s]s$/i.test(s) ? s.slice(0, -1) : s);
// "Account has many Contacts": plural names read as a group, not a single row.
const many = (s: string) => (/[^s]s$/i.test(s) ? s : pluralName(s));
const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;
const PROVIDER: Record<string, string> = {
  csv: "Uploaded file",
  sheets: "Google Sheets",
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  postgres: "Postgres",
  snowflake: "Snowflake",
  http: "HTTP API",
};

function kindWord(o: Obj) {
  if (o.kind === "object") return "Shared object";
  if (o.kind === "list") return PROVIDER[o.provider ?? ""] ?? "Connected list";
  return "App table";
}

export type SourceHealth = "ok" | "broken" | "scanning";
export function sourceHealth(status: string): SourceHealth {
  if (status === "connected") return "ok";
  if (status === "missing" || status === "error" || status === "broken") return "broken";
  return "scanning";
}

export function MapList({
  data,
  onPick,
  onOpenApp,
  suggested,
}: {
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  suggested?: ReactNode;
}) {
  const byId = useMemo(() => new Map(data.objects.map((o) => [o.id, o])), [data.objects]);
  const appTitle = useMemo(
    () => new Map(data.apps.map((a) => [a.id, a.title])),
    [data.apps],
  );
  const core = data.objects.filter((o) => o.kind !== "table");
  const tables = data.objects.filter((o) => o.kind === "table");
  const nameOf = (id: string) => {
    const o = byId.get(id);
    return o ? cap(o.name) : id;
  };
  // "Customer has many Orders", once per pair of names, with the apps it holds in.
  const sentences = useMemo(() => {
    const seen = new Map<string, { one: string; many: string; field: string; apps: Set<string>; to: string }>();
    for (const l of data.links) {
      const from = byId.get(l.from);
      const to = byId.get(l.to);
      if (!from || !to) continue;
      const key = to.name.toLowerCase() + "|" + from.name.toLowerCase() + "|" + l.field;
      const row = seen.get(key) ?? {
        one: cap(one(to.name)),
        many: cap(many(from.name)),
        field: l.field,
        apps: new Set<string>(),
        to: to.id,
      };
      if (from.app) row.apps.add(from.app);
      seen.set(key, row);
    }
    return [...seen.values()].sort((a, b) => b.apps.size - a.apps.size);
  }, [data.links, byId]);
  // The same business thing kept in more than one place: each app that keeps
  // its own copy does not see the others' rows.
  const conflicts = data.shared
    .map((s) => {
      const copies = s.objects.filter((id) => byId.get(id)?.kind !== "object");
      const home = s.objects.find((id) => byId.get(id)?.kind !== "table") ?? s.objects[0];
      return { name: s.name, copies, home };
    })
    .filter((c) => c.copies.length > 2);
  const usedSources = data.sources.filter(
    (s) => s.status === "connected" || s.usedBy.length > 0 || sourceHealth(s.status) === "scanning",
  );
  const uploads = core.filter((o) => o.kind === "list" && o.provider === "csv").length;
  const byApp = new Map<string, Obj[]>();
  for (const t of tables) {
    const k = t.app ?? "";
    byApp.set(k, [...(byApp.get(k) ?? []), t]);
  }
  return (
    <div className="ml">
      {(usedSources.length > 0 || uploads > 0) && (
        <section className="ml-block" aria-labelledby="ml-sources">
          <h2 id="ml-sources">Sources</h2>
          <ul className="ml-sources">
            {uploads > 0 && (
              <li>
                <span className="ml-dot is-ok" aria-hidden="true" />
                <strong>Uploaded files</strong>
                <span>{plural(uploads, "list")}, up to date</span>
              </li>
            )}
            {usedSources.map((s) => {
              const h = sourceHealth(s.status);
              const users = s.usedBy.map((id) => appTitle.get(id) ?? "an app");
              return (
                <li key={s.kind} className={"is-" + h}>
                  <span className={"ml-dot is-" + h} aria-hidden="true" />
                  <strong>{s.name}</strong>
                  <span>
                    {h === "ok"
                      ? s.label || "Connected"
                      : h === "scanning"
                        ? "Reading tables and fields…"
                        : users.length
                          ? `Not connected. ${users.join(", ")} ${users.length === 1 ? "reads" : "read"} it.`
                          : "Not connected"}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section className="ml-block" aria-labelledby="ml-objects">
        <h2 id="ml-objects">
          Objects <span className="ml-n">{core.length}</span>
        </h2>
        {core.length === 0 ? (
          <p className="ml-quiet">
            No shared objects yet. Connect a source or upload a list, and its tables show here.
          </p>
        ) : (
          <div className="ml-table" role="table">
            <div className="ml-row ml-cols" role="row">
              <span role="columnheader">Object</span>
              <span role="columnheader">From</span>
              <span role="columnheader" className="num">
                Records
              </span>
              <span role="columnheader" className="num">
                Fields
              </span>
              <span role="columnheader">Used by</span>
            </div>
            {core.map((o) => {
              const uses = o.usedBy?.length ?? o.readBy?.length ?? 0;
              return (
                <button key={o.id} role="row" className="ml-row" onClick={() => onPick(o.id)}>
                  <span role="cell" className="ml-name">
                    {cap(o.name)}
                  </span>
                  <span role="cell">{kindWord(o)}</span>
                  <span role="cell" className="num">
                    {o.records != null ? o.records.toLocaleString() : ""}
                  </span>
                  <span role="cell" className="num">
                    {o.fields.length}
                  </span>
                  <span role="cell" className="ml-uses">
                    {uses ? plural(uses, "app") : <span className="ml-quiet">No app yet</span>}
                    <ArrowRight size={14} className="ml-go" aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
      {sentences.length > 0 && (
        <section className="ml-block" aria-labelledby="ml-links">
          <h2 id="ml-links">How they link</h2>
          <ul className="ml-sentences">
            {sentences.map((s) => (
              <li key={s.one + s.many + s.field}>
                <button className="ml-sentence" onClick={() => onPick(s.to)}>
                  <strong>{s.one}</strong> has many <strong>{s.many}</strong>
                </button>
                <span className="ml-quiet">
                  by {s.field}
                  {s.apps.size > 1 ? `, in ${s.apps.size} apps` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {conflicts.length > 0 && (
        <section className="ml-block" aria-labelledby="ml-conflicts">
          <h2 id="ml-conflicts">Kept in more than one place</h2>
          {conflicts.map((c) => (
            <div className="ml-conflict" key={c.name}>
              <span className="ml-dot is-until" aria-hidden="true" />
              <p>
                <strong>{cap(c.name)}</strong> is kept in {c.copies.length} places. Each app with
                its own copy does not see the rows in the others.
              </p>
              <button className="u-link" onClick={() => onPick(c.home)}>
                Open {nameOf(c.home)}
              </button>
            </div>
          ))}
        </section>
      )}
      {suggested}
      {byApp.size > 0 && (
        <section className="ml-block" aria-labelledby="ml-apps">
          <h2 id="ml-apps">
            App tables <span className="ml-n">{tables.length}</span>
          </h2>
          <p className="ml-quiet ml-lede">Tables that belong to one app. They end with the app unless you keep them.</p>
          <ul className="ml-apps">
            {[...byApp.entries()].map(([app, list]) => {
              const a = data.apps.find((x) => x.id === app);
              return (
                <li key={app}>
                  <button
                    className="ml-app"
                    disabled={!a?.appId}
                    onClick={() => a?.appId && onOpenApp(a.appId)}
                  >
                    {a?.title ?? "An app"}
                  </button>
                  <span className={"ml-state is-" + (a?.status ?? "draft")}>
                    {a?.status === "live" ? "Live" : a?.status === "closed" ? "Ended" : "Draft"}
                  </span>
                  <span className="ml-tables">
                    {list.map((t, i) => (
                      <span key={t.id}>
                        {i > 0 && ", "}
                        <button className="ml-table-link" onClick={() => onPick(t.id)}>
                          {t.name}
                        </button>
                      </span>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

// While /api/map loads: the shape of the list, so the page does not jump.
export function MapListLoading() {
  return (
    <div className="ml" aria-busy="true">
      <section className="ml-block">
        <h2>Reading your map</h2>
        <div className="ml-table">
          {[0, 1, 2].map((i) => (
            <div className="ml-row ml-ghost" key={i}>
              <span />
              <span />
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
