import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Boxes,
  Calendar,
  CircleCheck,
  Database,
  Eye,
  Hash,
  KeyRound,
  Link2,
  List,
  Lock,
  Network,
  Plus,
  PenLine,
  Radio,
  Table2,
  Type,
  Zap,
} from "lucide-react";
import { api } from "./api";
import MapGraph, { MapLegend } from "./MapGraph";
import MatchReview from "./MatchReview";
import MapLink from "./MapLink";
import MapConnect from "./MapConnect";
import "./map.css";
import { track } from "./analytics";
import { suggestApps, type Suggestion } from "./suggest";
import { MapList, MapListLoading } from "./MapList";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type FieldType = "text" | "number" | "yesno" | "date" | "ref" | "field";
type MapField = {
  name: string;
  type: FieldType;
  required: boolean;
  unique: boolean;
  target: string | null;
};
type MapObject = {
  id: string;
  app: string | null;
  name: string;
  kind: "table" | "list" | "object";
  fields: MapField[];
  provider?: string;
  records?: number;
  readBy?: { app: string; fields: string[] }[];
  /** On a map object: each app table bound to it and what it may do. */
  usedBy?: MapUse[];
};
export type MapUse = {
  /** The launched app id, used to change its access. */
  appId: string;
  /** The map's app id (its project, or the app when it has none). */
  app: string;
  table: string;
  /** What the app really has now: its file's ask, lowered by the owner. */
  mode: "none" | "read" | "write";
  /** What the app file asks for. */
  asked?: "none" | "read" | "write";
  open: boolean;
  /** False until the owner first sets a level for this app and object. */
  granted?: boolean;
  /** Who opens the app: anyone with its link, or the people it is assigned to. */
  audience?: "link" | "people";
};
type MapTool = {
  name: string;
  label: string;
  tool: string;
  source: string;
  confirm?: boolean;
};
type MapFunction = {
  name: string;
  ownerOnly: boolean;
  reads: string[];
  writes: string[];
};
type MapApp = {
  id: string;
  title: string;
  status: "draft" | "live" | "closed";
  until: number | null;
  appId: string | null;
  objects: string[];
  functions: MapFunction[];
  feeds: MapTool[];
  actions: MapTool[];
  reads: { list: string; name: string; fields: string[] }[];
  /** Tables of this app that use a shared map object instead of own records. */
  uses?: { object: string; table: string; access: "none" | "read" | "write"; asked?: "read" | "write" }[];
};
type MapLink = {
  /** Set on links between two lists: the edge id the owner can remove. */
  id?: string;
  from: string;
  field: string;
  to: string;
  kind: "ref" | "list";
  toField?: string;
  label?: string;
};
type MapSource = {
  kind: string;
  name: string;
  status: "connected" | "missing";
  label: string;
  usedBy: string[];
};
export type BusinessMapData = {
  apps: MapApp[];
  objects: MapObject[];
  links: MapLink[];
  shared: { name: string; objects: string[] }[];
  sources: MapSource[];
  otherApps: number;
  /** True when the workspace holds the seeded sample company (demo only). */
  sample?: boolean;
  /** The shared map store: off until the owner turns it on. */
  store?: { on: boolean };
  /** Saved node positions of the graph view, per workspace. */
  layout?: Record<string, { x: number; y: number }>;
};

const SOURCE_NAMES: Record<string, string> = {
  postgres: "Postgres",
  http: "HTTP API",
  jira: "Jira",
  github: "GitHub",
  slack: "Slack",
  notes: "Notes",
  list: "Lists",
};
const TYPE_WORDS: Record<FieldType, string> = {
  text: "Text",
  number: "Number",
  yesno: "Yes or no",
  date: "Date",
  ref: "Link",
  field: "Field",
};
const PROVIDERS: Record<string, string> = {
  fireflies: "Calls (Fireflies)",
  slack: "Slack messages",
  csv: "CSV file",
  json: "JSON",
  sheets: "Google Sheets",
  snowflake: "Snowflake",
  genie: "Genie",
  result: "Saved results",
};

const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
const plural = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;
const words = (list: string[]) =>
  list.length <= 1
    ? list.join("")
    : list.slice(0, -1).join(", ") + " and " + list[list.length - 1];

function statusText(app: MapApp) {
  if (app.status === "live")
    return app.until ? "Live until " + day(app.until) : "Live";
  if (app.status === "closed")
    return app.until ? "Closed " + day(app.until) : "Closed";
  return "Draft";
}

function TypeIcon({ type }: { type: FieldType }) {
  const size = 13;
  if (type === "number") return <Hash size={size} />;
  if (type === "date") return <Calendar size={size} />;
  if (type === "yesno") return <CircleCheck size={size} />;
  if (type === "ref") return <Link2 size={size} />;
  return <Type size={size} />;
}

/** The actions an app has, one row each, in the order the graph shows them. */
type ActionRow = {
  id: string;
  app: MapApp;
  name: string;
  kind: string;
  source?: string;
  reads: string[];
  writes: string[];
  ownerOnly: boolean;
  confirm?: boolean;
};
function actionsOf(app: MapApp): ActionRow[] {
  return [
    ...app.functions.map((f) => ({
      id: `act:${app.id}:fn:${f.name}`,
      app,
      name: f.name,
      kind: f.ownerOnly ? "Function, only you" : "Function",
      reads: f.reads,
      writes: f.writes,
      ownerOnly: f.ownerOnly,
    })),
    ...app.actions.map((a) => ({
      id: `act:${app.id}:act:${a.name}`,
      app,
      name: a.label,
      kind: `${SOURCE_NAMES[a.source] ?? a.source} action`,
      source: a.source,
      reads: [],
      writes: [],
      ownerOnly: false,
      confirm: a.confirm,
    })),
    ...app.feeds.map((f) => ({
      id: `act:${app.id}:feed:${f.name}`,
      app,
      name: f.label,
      kind: `${SOURCE_NAMES[f.source] ?? f.source} feed`,
      source: f.source,
      reads: [],
      writes: [],
      ownerOnly: false,
    })),
  ];
}

/** Plain rules about who can see and change one object, as role and rule. */
function access(
  object: MapObject,
  app: MapApp | undefined,
  apps: MapApp[],
): { who: string; icon: "eye" | "pen" | "lock"; rule: string }[] {
  const out: { who: string; icon: "eye" | "pen" | "lock"; rule: string }[] =
    [];
  if (object.kind === "list") {
    out.push({ who: "Owner", icon: "pen", rule: "Can view and change the list." });
    const readers = (object.readBy ?? [])
      .map((r) => ({ r, a: apps.find((a) => a.id === r.app) }))
      .filter((x): x is { r: { app: string; fields: string[] }; a: MapApp } => !!x.a);
    for (const { r, a } of readers)
      out.push({
        who: a.status === "live" ? `${a.title} link guests` : a.title,
        icon: "eye",
        rule: `Can view only ${words(r.fields)}. Cannot change the list.`,
      });
    const read = new Set(readers.flatMap((x) => x.r.fields));
    const unread = object.fields.map((f) => f.name).filter((f) => !read.has(f));
    out.push({
      who: "Every app",
      icon: "lock",
      rule: readers.length
        ? `Cannot see ${words(unread)}.`
        : "No app reads this list yet.",
    });
    return out;
  }
  if (!app) return out;
  out.push({ who: "Owner", icon: "pen", rule: "Can view and change every record." });
  const writers = app.functions.filter((f) => f.writes.includes(object.name));
  const guestWriters = writers.filter((f) => !f.ownerOnly);
  const ownerWriters = writers.filter((f) => f.ownerOnly);
  if (app.status === "draft") {
    out.push({
      who: "Share-link guests",
      icon: "lock",
      rule: "None yet. The app is a draft with no link.",
    });
  } else if (app.status === "closed") {
    out.push({
      who: "Share-link guests",
      icon: "lock",
      rule: "None. The link is closed and only the owner sees the saved records.",
    });
  } else {
    out.push({
      who: "Share-link guests",
      icon: guestWriters.length ? "pen" : "eye",
      rule:
        `Can view until ${app.until ? day(app.until) : "the link closes"}. ` +
        (guestWriters.length
          ? `Can change only through ${words(guestWriters.map((f) => f.name))}.`
          : "Cannot change it."),
    });
  }
  if (ownerWriters.length)
    out.push({
      who: "Owner only",
      icon: "lock",
      rule: `Runs ${words(ownerWriters.map((f) => f.name))}. Guests cannot.`,
    });
  out.push({
    who: "Guests",
    icon: "lock",
    rule: "Cannot run database or API reads. Only the owner and the server run them.",
  });
  const confirmed = app.actions.filter((a) => a.confirm);
  if (confirmed.length)
    out.push({
      who: "Connector writes",
      icon: "lock",
      rule: `${words(confirmed.map((a) => a.label))} ${confirmed.length === 1 ? "waits" : "wait"} for the owner's confirm.`,
    });
  return out;
}

type Edge = {
  d: string;
  from: string;
  to: string;
  tone: "src" | "obj" | "act" | "hint";
};
type Box = { l: number; r: number; t: number; h: number; col: number };

/** Draws edges between registered nodes, measured after layout. */
function useEdges(
  root: React.RefObject<HTMLDivElement | null>,
  pairs: { from: string; to: string; tone: Edge["tone"] }[],
) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const [edges, setEdges] = useState<Edge[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const measure = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const base = el.getBoundingClientRect();
    const box = (id: string): Box | null => {
      const n = nodes.current.get(id);
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return {
        l: r.left - base.left + el.scrollLeft,
        r: r.right - base.left + el.scrollLeft,
        t: r.top - base.top + el.scrollTop,
        h: r.height,
        col: Number(n.dataset.col ?? 0),
      };
    };
    const out: Edge[] = [];
    for (const p of pairs) {
      const a = box(p.from);
      const b = box(p.to);
      if (!a || !b) continue;
      const ay = a.t + a.h / 2;
      const by = b.t + b.h / 2;
      let d: string;
      if (a.col === b.col) {
        const x = Math.min(a.l, b.l);
        const bend = 22 + Math.min(Math.abs(by - ay) / 5, 26);
        d = `M ${x} ${ay} C ${x - bend} ${ay}, ${x - bend} ${by}, ${x} ${by}`;
      } else if (a.r <= b.l) {
        const mid = (a.r + b.l) / 2;
        d = `M ${a.r} ${ay} C ${mid} ${ay}, ${mid} ${by}, ${b.l} ${by}`;
      } else {
        const mid = (b.r + a.l) / 2;
        d = `M ${a.l} ${ay} C ${mid} ${ay}, ${mid} ${by}, ${b.r} ${by}`;
      }
      out.push({ d, from: p.from, to: p.to, tone: p.tone });
    }
    setEdges(out);
    setSize({ w: el.scrollWidth, h: el.scrollHeight });
  }, [root, pairs]);
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const watch = new ResizeObserver(() => measure());
    watch.observe(el);
    return () => watch.disconnect();
  }, [root, measure]);
  const register = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) nodes.current.set(id, el);
      else nodes.current.delete(id);
    },
    [],
  );
  return { edges, size, register };
}

function Edges({
  edges,
  size,
  focus,
}: {
  edges: Edge[];
  size: { w: number; h: number };
  focus: string;
}) {
  return (
    <svg
      className="bm-edges"
      width={size.w}
      height={size.h}
      aria-hidden="true"
    >
      {edges.map((e, i) => {
        const on = !!focus && (e.from === focus || e.to === focus);
        return (
          <path
            key={i}
            d={e.d}
            className={
              "bm-edge " +
              e.tone +
              (on ? " on" : "") +
              (focus && !on ? " dim" : "")
            }
          />
        );
      })}
    </svg>
  );
}

export default function BusinessMap({
  object,
  onPick,
  onOpenApp,
  onOpenDraft,
  onBuild,
  onAddData,
}: {
  object: string;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  onOpenDraft?: (projectId: string) => void;
  onBuild: () => void;
  /** Go to Settings > Connections, for product views and other sources. */
  onAddData?: () => void;
}) {
  const [data, setData] = useState<BusinessMapData | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    api<BusinessMapData>("/api/map")
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // The link dialog: the list it started from, and the line chosen, if any.
  const [linking, setLinking] = useState<{ from: string; edge?: string } | null>(null);
  const [fresh, setFresh] = useState("");
  const [said, say] = useState("");
  // The add-a-source sheet, and the source to focus once it is on the map.
  const [adding, setAdding] = useState(false);
  const [focus, setFocus] = useState("");
  const connect = adding && (
    <MapConnect
      onClose={() => setAdding(false)}
      onMore={
        onAddData &&
        (() => {
          setAdding(false);
          onAddData();
        })
      }
      onSaved={(d) => {
        setAdding(false);
        setFocus("list/" + d.id);
        load();
        say(`${d.name} added. It is on the map now.`);
      }}
    />
  );
  const openLink = useCallback(
    (listId: string, edge?: string) =>
      setLinking({ from: listId.replace(/^list\//, ""), edge }),
    [],
  );
  const linkDialog = linking && (
    <MapLink
      key={linking.from + (linking.edge ?? "")}
      fromId={linking.from}
      edgeId={linking.edge}
      onClose={() => setLinking(null)}
      onAddData={onAddData}
      onChanged={(made) => {
        load();
        if (made) {
          setLinking(null);
          setFresh(made);
          say("Link added. It is on the map now.");
        } else say("Link removed. Both lists stay.");
      }}
    />
  );
  const live = (
    <p className="bm-live" role="status">
      {said}
    </p>
  );

  if (error)
    return (
      <section className="bm">
        <div className="error" role="alert">
          {error}
          <button className="u-link" onClick={load}>
            Try again
          </button>
        </div>
      </section>
    );
  if (!data)
    return (
      <section className="bm" aria-busy="true">
        <header className="bm-head is-list">
          <div>
            <h1>Business map</h1>
          </div>
        </header>
        <MapListLoading />
      </section>
    );
  if (data.objects.length === 0 && data.apps.length === 0)
    return (
      <section className="bm">
        <div className="bm-empty">
          <span className="bm-empty-mark" aria-hidden="true">
            <Network size={22} />
          </span>
          <h1>Business map</h1>
          <p>
            Nothing is on your map yet. Add a source, such as a CSV of
            customers, and every app you build can use its records.
          </p>
          <button className="u-primary" onClick={() => setAdding(true)}>
            <Plus size={15} />
            Add a source
          </button>
          <button className="u-link bm-empty-alt" onClick={onBuild}>
            Or build an app first
          </button>
          <StoreSwitch
            on={!!data.store?.on}
            shared={0}
            onChanged={(message) => {
              load();
              say(message);
            }}
          />
        </div>
        {connect}
        {live}
      </section>
    );
  const picked = data.objects.find((o) => o.id === object);
  const changed = (message: string) => {
    load();
    say(message);
  };
  if (picked?.kind === "object")
    return (
      <>
        <SharedObjectPage
          key={picked.id}
          object={picked}
          data={data}
          onPick={onPick}
          onOpenApp={onOpenApp}
          onChanged={changed}
        />
        {live}
      </>
    );
  if (picked)
    return (
      <>
        <ObjectPage
          key={picked.id}
          object={picked}
          data={data}
          onPick={onPick}
          onOpenApp={onOpenApp}
          onLink={openLink}
          fresh={fresh}
        />
        {linkDialog}
        {live}
      </>
    );
  return (
    <>
      <Workspace
        data={data}
        onPick={onPick}
        onOpenApp={onOpenApp}
        onOpenDraft={onOpenDraft}
        onLink={openLink}
        onChanged={changed}
        fresh={fresh}
        onAdd={() => setAdding(true)}
        focus={focus}
        onFocused={() => setFocus("")}
      />
      {linkDialog}
      {connect}
      {live}
    </>
  );
}

function useNarrow() {
  const query = "(max-width: 720px)";
  const read = () =>
    typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

function useDark() {
  const read = () => document.documentElement.dataset.mode === "dark";
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const watch = new MutationObserver(() => setDark(read()));
    watch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-mode"],
    });
    return () => watch.disconnect();
  }, []);
  return dark;
}

function Workspace({
  data,
  onPick,
  onOpenApp,
  onOpenDraft,
  onChanged,
  fresh,
  onAdd,
  focus,
  onFocused,
}: {
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  onOpenDraft?: (projectId: string) => void;
  onLink: (listId: string, edge?: string) => void;
  onChanged: (message: string) => void;
  fresh: string;
  onAdd: () => void;
  focus: string;
  onFocused: () => void;
}) {
  const dark = useDark();
  const narrow = useNarrow();
  const shared = data.objects.filter((o) => o.kind === "object").length;
  // The map opens as a list; the node graph is one click away and remembered.
  const [view, setView] = useState<"list" | "graph">(() => {
    try {
      return localStorage.getItem("untl-map-view") === "graph" ? "graph" : "list";
    } catch {
      return "list";
    }
  });
  const pickView = (v: string) => {
    if (v !== "list" && v !== "graph") return;
    setView(v);
    try {
      localStorage.setItem("untl-map-view", v);
    } catch {
      // The choice lasts for this visit only.
    }
  };
  // Under 720px the graph has no room: the map reads as a list.
  const shown = narrow ? "list" : view;
  return (
    <section className="bm">
      <header className={"bm-head" + (shown === "list" ? " is-list" : "")}>
        <div>
          <h1>Business map</h1>
          <p>
            Sources are shared by every app. Each app keeps its own tables.
            Apps close; the sources and results stay.
          </p>
          {data.sample && (
            <p className="bm-sample">
              <span className="bm-chip keep">Sample company</span>
              Juniper Data is a made-up vendor: its customers, accounts, deals,
              tickets and product usage, linked here. Apps that name a map
              object share its records. You control each app&apos;s access on
              the map.
            </p>
          )}
          <StoreSwitch
            on={!!data.store?.on}
            shared={shared}
            onChanged={onChanged}
          />
        </div>
        <div className="bm-view">
          {!narrow && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={view}
            onValueChange={pickView}
            aria-label="Show the map as"
          >
            <ToggleGroupItem value="list">
              <List size={15} /> List
            </ToggleGroupItem>
            <ToggleGroupItem value="graph">
              <Network size={15} /> Graph
            </ToggleGroupItem>
          </ToggleGroup>
          )}
          {shown === "list" && (
            <button type="button" className="bm-add" onClick={onAdd}>
              <Plus size={15} aria-hidden="true" />
              Add a source
            </button>
          )}
          {shown === "graph" && <MapLegend />}
        </div>
      </header>
      {shown === "list" ? (
        <MapList
          data={data}
          onPick={onPick}
          onOpenApp={onOpenApp}
          suggested={onOpenDraft && <Suggested data={data} onOpenDraft={onOpenDraft} limit={3} />}
        />
      ) : (
        <>
          <MapGraph
            data={data}
            onPick={onPick}
            onOpenApp={onOpenApp}
            onOpenDraft={onOpenDraft}
            onAdd={onAdd}
            onChanged={onChanged}
            fresh={fresh}
            focus={focus}
            onFocused={onFocused}
            dark={dark}
          />
          {onOpenDraft && <Suggested data={data} onOpenDraft={onOpenDraft} />}
          <MatchReview onChanged={onChanged} />
        </>
      )}
    </section>
  );
}

/** Suggested apps: fixed rules on the map's objects and fields, no model
 * call. One click opens a starter app as a draft shaped on that object. */
function Suggested({
  data,
  onOpenDraft,
  limit,
}: {
  data: BusinessMapData;
  onOpenDraft: (projectId: string) => void;
  limit?: number;
}) {
  const list = useMemo(
    () => suggestApps(data.objects).slice(0, limit ?? Infinity),
    [data.objects, limit],
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  if (list.length === 0) return null;
  const open = (s: Suggestion) => {
    setBusy(s.starter);
    setError("");
    track("map_suggestion_opened", { starter: s.starter });
    api<{ project: string }>("/api/templates/starter", {
      id: s.starter,
      ...(s.object
        ? { object: { name: s.object.name, fields: s.object.fields } }
        : {}),
    })
      .then((r) => onOpenDraft(r.project))
      .catch((e: Error) => {
        setError(e.message);
        setBusy("");
      });
  };
  return (
    <section className="bm-suggest" aria-labelledby="bm-suggest-title">
      <div className="bm-suggest-head">
        <h2 id="bm-suggest-title">Suggested from your map</h2>
        <p>
          Read from your objects and fields by fixed rules. Each opens a proven
          starter as a draft. Nothing is published until you choose to.
        </p>
      </div>
      <ul>
        {list.map((s) => (
          <li key={s.starter}>
            <div>
              <strong>
                {s.title}
                {s.object && <span className="bm-chip keep">{s.object.name}</span>}
              </strong>
              <p>{s.why}</p>
            </div>
            <button
              className="bm-suggest-open"
              disabled={!!busy}
              aria-busy={busy === s.starter}
              aria-label={`Open draft: ${s.title}`}
              onClick={() => open(s)}
            >
              {busy === s.starter ? "Opening…" : "Open draft"}
              <ArrowRight size={14} />
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const SECTIONS = [
  "Overview",
  "Properties",
  "Links",
  "Actions",
  "Permissions",
  "Sources",
] as const;

function ObjectPage({
  object,
  data,
  onPick,
  onOpenApp,
  onLink,
  fresh,
}: {
  object: MapObject;
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  onLink: (listId: string, edge?: string) => void;
  fresh: string;
}) {
  const byId = new Map(data.objects.map((o) => [o.id, o]));
  const appOf = new Map(data.apps.map((a) => [a.id, a]));
  const app = object.app ? appOf.get(object.app) : undefined;
  const isList = object.kind === "list";
  const sharedWith =
    data.shared
      .find((s) => s.objects.includes(object.id))
      ?.objects.filter((id) => id !== object.id) ?? [];
  const out = data.links.filter((l) => l.from === object.id);
  const into = data.links.filter(
    (l) => l.to === object.id && l.from !== object.id,
  );
  const actions = app
    ? actionsOf(app).filter(
        (a) =>
          a.reads.includes(object.name) ||
          a.writes.includes(object.name) ||
          !!a.source,
      )
    : [];
  const readers = isList
    ? (object.readBy ?? [])
        .map((r) => ({ r, a: appOf.get(r.app) }))
        .filter((x): x is { r: { app: string; fields: string[] }; a: MapApp } => !!x.a)
    : [];
  // Only apps that really use this object: a table belongs to its own app,
  // a list to the apps launched with it. A same-name table elsewhere is a
  // separate copy, so its app is not listed here.
  const usedBy = isList ? readers.map((x) => x.a) : app ? [app] : [];
  const rules = access(object, app, data.apps);
  const name = (id: string) => byId.get(id)?.name ?? "an object";
  const where = (id: string) => {
    const o = byId.get(id);
    if (!o) return "";
    return o.app ? (appOf.get(o.app)?.title ?? "") : "Workspace list";
  };
  const linkCount = out.length + into.length;
  const counts: Partial<Record<(typeof SECTIONS)[number], number>> = {
    Properties: object.fields.length + (isList ? 0 : 1),
    Links: linkCount,
    Actions: isList ? readers.length : actions.length,
  };
  const [active, setActive] = useState<(typeof SECTIONS)[number]>("Overview");
  const go = (s: (typeof SECTIONS)[number]) => {
    setActive(s);
    document
      .getElementById("bm-" + s.toLowerCase())
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  // Other places that keep a table or list with this name: separate records.
  const alsoIn = words([
    ...new Set(
      sharedWith.map((id) =>
        name(id) === object.name ? where(id) : `${where(id)} (as ${name(id)})`,
      ),
    ),
  ]);
  const primary = isList
    ? object.fields.find((f) => f.unique)?.name
    : "id";

  return (
    <section className="bm bm-object">
      <aside className="bm-rail">
        <button className="bm-back" onClick={() => onPick("")}>
          <ArrowLeft size={14} />
          Business map
        </button>
        <div className="bm-rail-id">
          <span className={"bm-tile " + (isList ? "src" : "obj")}>
            {isList ? <List size={18} /> : <Table2 size={18} />}
          </span>
          <div>
            <strong>{object.name}</strong>
            <small>
              {isList
                ? `List, ${plural(object.records ?? 0, "record")}`
                : `Table in ${app?.title ?? "an app"}`}
            </small>
          </div>
        </div>
        <nav aria-label="Object sections">
          {SECTIONS.map((s) => (
            <button
              key={s}
              className={active === s ? "active" : ""}
              onClick={() => go(s)}
            >
              {s}
              {counts[s] !== undefined && <small>{counts[s]}</small>}
            </button>
          ))}
        </nav>
        {usedBy.length > 0 && (
          <div className="bm-rail-apps">
            <small>Used by</small>
            {usedBy.map((a) =>
              a.appId ? (
                <button key={a.id} onClick={() => onOpenApp(a.appId!)}>
                  <AppWindow size={13} />
                  <span>{a.title}</span>
                </button>
              ) : (
                <span key={a.id} className="bm-rail-app">
                  <AppWindow size={13} />
                  <span>{a.title}</span>
                </span>
              ),
            )}
          </div>
        )}
      </aside>

      <div className="bm-main">
        <div className="bm-title" id="bm-overview">
          <span className={"bm-tile " + (isList ? "src" : "obj")}>
            {isList ? <List size={20} /> : <Table2 size={20} />}
          </span>
          <div>
            <h1>{object.name}</h1>
            <p>
              {isList
                ? "Workspace list, shared by every app. Apps read only the fields you give them."
                : `A table in ${app?.title ?? "one app"}. Only that app keeps its records, and reads and changes them inside the rules below.`}
            </p>
          </div>
        </div>

        <dl className="bm-meta">
          <div>
            <dt>Kind</dt>
            <dd>{isList ? "Workspace list" : "App table"}</dd>
          </div>
          <div>
            <dt>{isList ? "Read by" : "App"}</dt>
            <dd>
              {isList
                ? readers.length
                  ? words(readers.map((x) => x.a.title))
                  : "No app yet"
                : app?.title}
            </dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              {isList ? (
                <span className="bm-chip keep">Stays when apps close</span>
              ) : (
                app && (
                  <span className={"bm-chip " + app.status}>
                    {statusText(app)}
                  </span>
                )
              )}
            </dd>
          </div>
          <div>
            <dt>Primary key</dt>
            <dd>
              {primary ? <code>{primary}</code> : "None set"}
            </dd>
          </div>
          <div>
            <dt>Name in code</dt>
            <dd>
              <code>{object.name}</code>
            </dd>
          </div>
          {sharedWith.length > 0 && (
            <div>
              <dt>Same name in</dt>
              <dd>{alsoIn}. Separate records, not shared.</dd>
            </div>
          )}
        </dl>

        <div className="bm-pair">
          <Card id="bm-properties" title="Properties" count={counts.Properties}>
            <ul className="bm-props">
              {!isList && (
                <li>
                  <span className="bm-type-glyph">
                    <KeyRound size={13} />
                  </span>
                  <code>id</code>
                  <span className="bm-badge key">Primary key</span>
                </li>
              )}
              {object.fields.map((f) => (
                <li key={f.name}>
                  <span className="bm-type-glyph" title={TYPE_WORDS[f.type]}>
                    <TypeIcon type={f.type} />
                  </span>
                  <code>{f.name}</code>
                  {f.target ? (
                    <button
                      className="bm-badge link"
                      onClick={() => onPick(f.target!)}
                    >
                      Link to {name(f.target)}
                    </button>
                  ) : (
                    f.type !== "field" && (
                      <span className="bm-badge">{TYPE_WORDS[f.type]}</span>
                    )
                  )}
                  {f.required && <span className="bm-badge">Required</span>}
                  {f.unique && (
                    <span className="bm-badge key">
                      {isList ? "Primary key" : "Unique"}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Card>

          <Card
            id="bm-actions"
            title={isList ? "Read by" : "Actions"}
            count={counts.Actions}
          >
            {isList ? (
              readers.length ? (
                <ul className="bm-rows">
                  {readers.map(({ r, a }) => (
                    <li key={a.id}>
                      <AppWindow size={14} />
                      <span>
                        <strong>{a.title}</strong>
                        <small>Reads {words(r.fields)}</small>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="bm-quiet">No app reads this list yet.</p>
              )
            ) : actions.length ? (
              <ul className="bm-rows">
                {actions.map((a) => (
                  <li key={a.id}>
                    {a.source ? <Radio size={14} /> : <Zap size={14} />}
                    <span>
                      <strong>{a.name}</strong>
                      <small>
                        {a.writes.includes(object.name)
                          ? "Changes records"
                          : a.reads.includes(object.name)
                            ? "Reads records"
                            : a.kind}
                      </small>
                    </span>
                    {a.ownerOnly && <span className="bm-badge">Only you</span>}
                    {a.confirm && <span className="bm-badge">Asks first</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="bm-quiet">No action reads or changes it.</p>
            )}
          </Card>
        </div>

        <Card
          id="bm-links"
          title="Links"
          count={linkCount}
          action={
            isList ? (
              <button className="bm-card-action" onClick={() => onLink(object.id)}>
                <Plus size={14} />
                Link a field
              </button>
            ) : undefined
          }
        >
          {!isList && (
            <p className="bm-quiet bm-links-note">
              App tables are linked inside their app. Change those links in
              Studio.
            </p>
          )}
          {isList && (
            <ListLinks
              links={[...out, ...into].filter((l) => l.kind === "list" && l.id)}
              name={name}
              fresh={fresh}
              onOpen={(edge) => onLink(object.id, edge)}
            />
          )}
          {linkCount === 0 ? (
            isList ? (
              <p className="bm-quiet">
                No links yet. Use Link a field to point a field here to one
                record in another list.
              </p>
            ) : (
              <p className="bm-quiet">No links to other objects yet.</p>
            )
          ) : (
            <LinkGraph
              object={object}
              into={into.map((l) => ({ id: l.from, label: l.field }))}
              out={out.map((l) => ({ id: l.to, label: l.field }))}
              name={name}
              onPick={onPick}
            />
          )}
        </Card>

        <Card id="bm-permissions" title="Permissions">
          <ul className="bm-rules">
            {rules.map((r, i) => (
              <li key={i}>
                <span className="bm-who">
                  {r.icon === "eye" ? (
                    <Eye size={13} />
                  ) : r.icon === "pen" ? (
                    <PenLine size={13} />
                  ) : (
                    <Lock size={13} />
                  )}
                  {r.who}
                </span>
                <span>{r.rule}</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card id="bm-sources" title="Sources">
          {isList ? (
            <FieldMap object={object} readers={readers} />
          ) : (
            <ul className="bm-rows">
              <li>
                <AppWindow size={14} />
                <span>
                  <strong>People using {app?.title}</strong>
                  <small>
                    {(() => {
                      const writers =
                        app?.functions.filter((f) =>
                          f.writes.includes(object.name),
                        ) ?? [];
                      return writers.length
                        ? `Add and change records through ${words(writers.map((f) => f.name))}.`
                        : "Add records in the app.";
                    })()}
                  </small>
                </span>
              </li>
              {app?.reads.map((r) => (
                <li key={r.list}>
                  <List size={14} />
                  <span>
                    <button className="u-link" onClick={() => onPick(r.list)}>
                      {r.name}
                    </button>
                    <small>
                      {app.title} also reads this list: {words(r.fields)}
                    </small>
                  </span>
                </li>
              ))}
              {[...new Set(actions.filter((a) => a.source).map((a) => a.source!))].map(
                (s) => {
                  const src = data.sources.find((x) => x.kind === s);
                  return (
                    <li key={s}>
                      <Database size={14} />
                      <span>
                        <strong>{SOURCE_NAMES[s] ?? s}</strong>
                        <small>
                          {src?.status === "connected"
                            ? `Connected${src.label ? " to " + src.label : ""}`
                            : "Not connected. Connect it in Settings."}
                        </small>
                      </span>
                    </li>
                  );
                },
              )}
            </ul>
          )}
        </Card>
      </div>
    </section>
  );
}

/** Who will see the records once the owner grants access, in plain words. */
const guestLine = (u: MapUse, app: string) =>
  (u.audience === "people"
    ? `People who can open ${app} will see these records, only the fields it declares`
    : `Anyone with ${app}'s link will see these records, only the fields it declares`) +
  (allowed(u, "write")
    ? ", and with Read and write can change them through the app's actions."
    : ".");

/** An open app whose binding the owner has not granted yet. */
const waiting = (u: MapUse) => u.open && u.granted === false && u.mode === "none";
/** The file's ask is a ceiling: an app that asks to read never writes. */
const allowed = (u: MapUse, mode: MapUse["mode"]) => !(mode === "write" && u.asked === "read");

const MODES: { mode: MapUse["mode"]; label: string }[] = [
  { mode: "none", label: "No access" },
  { mode: "read", label: "Read" },
  { mode: "write", label: "Read and write" },
];

/** The workspace switch for the shared map store, one quiet line in the head. */
function StoreSwitch({
  on,
  shared,
  onChanged,
}: {
  on: boolean;
  shared: number;
  onChanged: (message: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (next: boolean) => {
    setBusy(true);
    setError("");
    api<{ on: boolean }>("/api/map/store", { on: next })
      .then(() => {
        setAsking(false);
        onChanged(
          next
            ? "Shared objects are on. Apps can now use one set of records."
            : "Shared objects are off. The records stay.",
        );
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className={"bm-store" + (on ? " on" : "")}>
      <Boxes size={14} aria-hidden="true" />
      {asking ? (
        <>
          <span>
            Apps that use a shared object stop until you turn it back on. The
            records stay.
          </span>
          <button className="u-link" disabled={busy} onClick={() => set(false)}>
            Turn off
          </button>
          <button className="u-link" disabled={busy} onClick={() => setAsking(false)}>
            Keep on
          </button>
        </>
      ) : on ? (
        <>
          <span>
            Shared objects are on. An app that names a map object, such as
            customer, reads and writes one set of records here.{" "}
            <button
              className="u-link"
              disabled={busy}
              onClick={() => (shared ? setAsking(true) : set(false))}
            >
              Turn off
            </button>
          </span>
        </>
      ) : (
        <>
          <span>
            Shared objects are off. Turn them on so apps can share one set of
            records, such as customers, that stays when apps close.{" "}
            <button className="u-link" disabled={busy} onClick={() => set(true)}>
              Turn on
            </button>
          </span>
        </>
      )}
      {error && (
        <span className="bm-store-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

const SHARED_SECTIONS = [
  "Overview",
  "Properties",
  "Apps",
  "Links",
  "Permissions",
] as const;

/** A map object: one set of records owned by the workspace, used by apps. */
function SharedObjectPage({
  object,
  data,
  onPick,
  onOpenApp,
  onChanged,
}: {
  object: MapObject;
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  onChanged: (message: string) => void;
}) {
  const byId = new Map(data.objects.map((o) => [o.id, o]));
  const appOf = new Map(data.apps.map((a) => [a.id, a]));
  const uses = object.usedBy ?? [];
  const title = (u: MapUse) => appOf.get(u.app)?.title ?? u.app;
  const titles = [...new Set(uses.map(title))];
  const on = !!data.store?.on;
  const into = data.links.filter((l) => l.to === object.id);
  const name = (id: string) => byId.get(id)?.name ?? "an object";
  const records = object.records ?? 0;
  const counts: Partial<Record<(typeof SHARED_SECTIONS)[number], number>> = {
    Properties: object.fields.length + 1,
    Apps: titles.length,
    Links: into.length,
  };
  const [active, setActive] = useState<(typeof SHARED_SECTIONS)[number]>("Overview");
  const go = (s: (typeof SHARED_SECTIONS)[number]) => {
    setActive(s);
    document
      .getElementById("bm-" + s.toLowerCase())
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const change = (u: MapUse, mode: MapUse["mode"]) => {
    if (mode === u.mode) return;
    const key = u.appId + ":" + u.table;
    setSaving(key);
    setError("");
    api("/api/map/bindings", { app: u.appId, table: u.table, mode })
      .then(() => {
        track("access_granted", { mode });
        onChanged(
          `${title(u)} now has ${MODES.find((m) => m.mode === mode)!.label.toLowerCase()} on ${object.name}.`,
        );
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setSaving(""));
  };
  const rules: { who: string; icon: "eye" | "pen" | "lock"; rule: string }[] = [
    { who: "Owner", icon: "pen", rule: "Can view and change every record." },
    ...uses.map((u) => ({
      who: u.open ? `${title(u)} guests` : title(u),
      icon: (!u.open
        ? "lock"
        : u.mode === "write"
          ? "pen"
          : u.mode === "read"
            ? "eye"
            : "lock") as
        | "eye"
        | "pen"
        | "lock",
      rule: !u.open
        ? "The app is closed. Its link reads nothing."
        : waiting(u)
          ? "Waiting for you to grant access. They see nothing until then."
          : u.mode === "write"
          ? "Can view and change records, only the fields this app declares."
          : u.mode === "read"
            ? "Can view records, only the fields this app declares. Cannot change them."
            : "Cannot see or change the records.",
    })),
    {
      who: "Other apps",
      icon: "lock",
      rule: "Cannot see the records until their app file names this object and you allow it.",
    },
  ];

  return (
    <section className="bm bm-object">
      <aside className="bm-rail">
        <button className="bm-back" onClick={() => onPick("")}>
          <ArrowLeft size={14} />
          Business map
        </button>
        <div className="bm-rail-id">
          <span className="bm-tile obj shared">
            <Boxes size={18} />
          </span>
          <div>
            <strong>{object.name}</strong>
            <small>Shared object, {plural(records, "record")}</small>
          </div>
        </div>
        <nav aria-label="Object sections">
          {SHARED_SECTIONS.map((s) => (
            <button
              key={s}
              className={active === s ? "active" : ""}
              onClick={() => go(s)}
            >
              {s}
              {counts[s] !== undefined && <small>{counts[s]}</small>}
            </button>
          ))}
        </nav>
      </aside>

      <div className="bm-main">
        <div className="bm-title" id="bm-overview">
          <span className="bm-tile obj shared">
            <Boxes size={20} />
          </span>
          <div>
            <h1>{object.name}</h1>
            <p>
              Shared by the workspace. Every app below reads the same records.
              Close or delete an app and the records stay.
            </p>
          </div>
        </div>

        {!on && (
          <p className="bm-store-note" role="note">
            Shared objects are off for this workspace, so apps below cannot read
            or change these records. Turn them on from the Business map. The
            records are kept.
          </p>
        )}

        <dl className="bm-meta">
          <div>
            <dt>Kind</dt>
            <dd>Shared map object</dd>
          </div>
          <div>
            <dt>Used by</dt>
            <dd>{titles.length ? words(titles) : "No app yet"}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              <span className="bm-chip keep">Stays when apps close</span>
            </dd>
          </div>
          <div>
            <dt>Records</dt>
            <dd>{records}</dd>
          </div>
          <div>
            <dt>Name in code</dt>
            <dd>
              <code>{object.name}</code>
            </dd>
          </div>
        </dl>

        <div className="bm-pair">
          <Card id="bm-properties" title="Properties" count={counts.Properties}>
            <ul className="bm-props">
              <li>
                <span className="bm-type-glyph">
                  <KeyRound size={13} />
                </span>
                <code>id</code>
                <span className="bm-badge key">Primary key</span>
              </li>
              {object.fields.map((f) => (
                <li key={f.name}>
                  <span className="bm-type-glyph" title={TYPE_WORDS[f.type]}>
                    <TypeIcon type={f.type} />
                  </span>
                  <code>{f.name}</code>
                  <span className="bm-badge">{TYPE_WORDS[f.type]}</span>
                  {f.unique && <span className="bm-badge key">Unique</span>}
                </li>
              ))}
            </ul>
            <p className="bm-quiet bm-links-note">
              Fields come from the apps that use it. Each app sees only the
              fields it declares.
            </p>
          </Card>

          <Card id="bm-apps" title="Apps" count={counts.Apps}>
            {uses.length ? (
              <ul className="bm-rows bm-uses">
                {uses.map((u) => {
                  const key = u.appId + ":" + u.table;
                  return (
                    <li key={key}>
                      <AppWindow size={14} />
                      <span>
                        {u.open ? (
                          <button
                            className="u-link"
                            onClick={() => onOpenApp(u.appId)}
                          >
                            {title(u)}
                          </button>
                        ) : (
                          <strong>{title(u)}</strong>
                        )}
                        <small>
                          {u.table === object.name
                            ? "Table " + u.table
                            : `Table ${u.table}, as ${object.name}`}
                          {u.open ? "" : ". Closed, the records stay"}
                        </small>
                      </span>
                      {waiting(u) ? (
                        <div className="bm-grant">
                          <span className="bm-grant-ask">Grant access</span>
                          <div className="bm-grant-actions">
                            {MODES.filter((m) => m.mode !== "none" && allowed(u, m.mode)).map((m) => (
                              <button
                                key={m.mode}
                                className="bm-grant-btn"
                                disabled={saving === key}
                                onClick={() => change(u, m.mode)}
                              >
                                {m.label}
                              </button>
                            ))}
                          </div>
                          <small>{guestLine(u, title(u))}</small>
                        </div>
                      ) : (
                        <div
                          className="bm-seg"
                          role="radiogroup"
                          aria-label={`What ${title(u)} may do`}
                        >
                          {MODES.map((m) => (
                            <button
                              key={m.mode}
                              role="radio"
                              aria-checked={u.mode === m.mode}
                              className={u.mode === m.mode ? "on" : ""}
                              disabled={saving === key || !allowed(u, m.mode)}
                              title={
                                allowed(u, m.mode)
                                  ? undefined
                                  : "The app file asks only to read."
                              }
                              onClick={() => change(u, m.mode)}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="bm-quiet">
                No app uses it now. Add <code>"object": "{object.name}"</code>{" "}
                to a table in an app file to use these records.
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </Card>
        </div>

        <Card id="bm-links" title="Links" count={into.length}>
          {into.length === 0 ? (
            <p className="bm-quiet">No app table links here yet.</p>
          ) : (
            <LinkGraph
              object={object}
              into={into.map((l) => ({ id: l.from, label: l.field }))}
              out={[]}
              name={name}
              onPick={onPick}
            />
          )}
        </Card>

        <Card id="bm-permissions" title="Permissions">
          <ul className="bm-rules">
            {rules.map((r, i) => (
              <li key={i}>
                <span className="bm-who">
                  {r.icon === "eye" ? (
                    <Eye size={13} />
                  ) : r.icon === "pen" ? (
                    <PenLine size={13} />
                  ) : (
                    <Lock size={13} />
                  )}
                  {r.who}
                </span>
                <span>{r.rule}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </section>
  );
}

function Card({
  id,
  title,
  count,
  action,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="bm-card" id={id}>
      <div className="bm-card-head">
        <h2>
          {title}
          {count !== undefined && <small>{count}</small>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Owner-made links between lists, each one opens the link dialog on it. */
function ListLinks({
  links,
  name,
  fresh,
  onOpen,
}: {
  links: MapLink[];
  name: (id: string) => string;
  fresh: string;
  onOpen: (edge: string) => void;
}) {
  if (links.length === 0) return null;
  return (
    <ul className="bm-listlinks">
      {links.map((l) => (
        <li key={l.id} className={l.id === fresh ? "fresh" : ""}>
          <Link2 size={14} />
          <span className="bm-listlinks-path">
            <code>
              {name(l.from)}.{l.field}
            </code>
            <ArrowRight size={12} aria-label="points to" />
            <code>
              {name(l.to)}.{l.toField}
            </code>
          </span>
          {l.label && <span className="bm-quiet">{l.label}</span>}
          <button className="u-link" onClick={() => onOpen(l.id!)}>
            Remove
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The object in the centre, objects that point to it on the left, objects it points to on the right. */
function LinkGraph({
  object,
  into,
  out,
  name,
  onPick,
}: {
  object: MapObject;
  into: { id: string; label: string }[];
  out: { id: string; label: string }[];
  name: (id: string) => string;
  onPick: (id: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pairs = useMemo(
    () => [
      ...into.map((l) => ({ from: "in:" + l.id + l.label, to: "me", tone: "obj" as const })),
      ...out.map((l) => ({ from: "me", to: "out:" + l.id + l.label, tone: "obj" as const })),
    ],
    [into, out],
  );
  const { edges, size, register } = useEdges(root, pairs);
  const chip = (key: string, id: string, label: string, col: number) => (
    <button
      key={key}
      ref={register(key)}
      data-col={col}
      className={"bm-chipnode" + (byKind(id) === "list" ? " src" : " obj")}
      onClick={() => onPick(id)}
    >
      {byKind(id) === "list" ? (
        <List size={12} />
      ) : byKind(id) === "object" ? (
        <Boxes size={12} />
      ) : (
        <Table2 size={12} />
      )}
      <span>
        {name(id)}
        <small>{label}</small>
      </span>
    </button>
  );
  function byKind(id: string) {
    if (id.startsWith("list/")) return "list";
    return id.startsWith("map/") ? "object" : "table";
  }
  return (
    <div className="bm-links" ref={root}>
      <Edges edges={edges} size={size} focus="" />
      <div className="bm-links-col">
        {into.map((l) => chip("in:" + l.id + l.label, l.id, "by " + l.label, 0))}
      </div>
      <div className="bm-links-col centre">
        <div
          ref={register("me")}
          data-col={1}
          className={"bm-chipnode me " + (object.kind === "list" ? "src" : "obj")}
        >
          {object.kind === "list" ? (
            <List size={13} />
          ) : object.kind === "object" ? (
            <Boxes size={13} />
          ) : (
            <Table2 size={13} />
          )}
          <span>{object.name}</span>
        </div>
      </div>
      <div className="bm-links-col">
        {out.map((l) => chip("out:" + l.id + l.label, l.id, "by " + l.label, 2))}
      </div>
    </div>
  );
}

/** List fields on the left, the fields each app reads on the right. */
function FieldMap({
  object,
  readers,
}: {
  object: MapObject;
  readers: { r: { app: string; fields: string[] }; a: MapApp }[];
}) {
  const root = useRef<HTMLDivElement>(null);
  // One row per list field. Each app column keeps the same rows, so a line
  // runs straight along its row from one reader to the next and never
  // passes under another field.
  const pairs = useMemo(
    () =>
      object.fields.flatMap((f) => {
        const stops = [
          "f:" + f.name,
          ...readers
            .filter(({ r }) => r.fields.includes(f.name))
            .map(({ a }) => `r:${a.id}:${f.name}`),
        ];
        return stops.slice(1).map((to, i) => ({ from: stops[i], to, tone: "src" as const }));
      }),
    [object, readers],
  );
  const { edges, size, register } = useEdges(root, pairs);
  const read = new Set(readers.flatMap((x) => x.r.fields));
  return (
    <>
      <p className="bm-quiet bm-map-lede">
        {PROVIDERS[object.provider ?? ""] ?? "Imported list"},{" "}
        {plural(object.records ?? 0, "record")}. Lines show which fields each
        app reads.
      </p>
      <div className="bm-fieldmap" ref={root}>
        <Edges edges={edges} size={size} focus="" />
        <div className="bm-fm-col">
          <small>{object.name}</small>
          {object.fields.map((f) => (
            <span
              key={f.name}
              ref={register("f:" + f.name)}
              data-col={0}
              className={"bm-fm-field" + (read.has(f.name) ? "" : " unread")}
            >
              <code>{f.name}</code>
              {!read.has(f.name) && <small>Not shared</small>}
            </span>
          ))}
        </div>
        {readers.map(({ r, a }, i) => (
          <div className="bm-fm-col" key={a.id}>
            <small>{a.title}</small>
            {object.fields.map(({ name: f }) =>
              r.fields.includes(f) ? (
                <span
                  key={f}
                  ref={register(`r:${a.id}:${f}`)}
                  data-col={i + 1}
                  className="bm-fm-field read"
                >
                  <code>{f}</code>
                </span>
              ) : (
                <span key={f} className="bm-fm-field gap" aria-hidden="true">
                  <code>{f}</code>
                </span>
              ),
            )}
          </div>
        ))}
        {readers.length === 0 && (
          <p className="bm-quiet">No app reads this list yet.</p>
        )}
      </div>
    </>
  );
}
