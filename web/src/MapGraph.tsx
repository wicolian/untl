import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  Background,
  BaseEdge,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  getBezierPath,
  type ConnectionLineComponentProps,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type OnConnectEnd,
  type OnConnectStartParams,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import {
  AppWindow,
  ArrowRight,
  Boxes,
  KeyRound,
  LayoutGrid,
  Eye,
  EyeOff,
  Link2,
  List,
  Maximize2,
  Pencil,
  Plug,
  Plus,
  Radio,
  Table2,
  X,
  Zap,
} from "lucide-react";
import { MapFields } from "./MapFields";
import { api } from "./api";
import { addLink, isLinked, matchLine, removeLink } from "./links";
import type { ContextData, Edge as LinkEdge } from "./v2types";
import type { BusinessMapData } from "./BusinessMap";

type MapObject = BusinessMapData["objects"][number];
type MapApp = BusinessMapData["apps"][number];
type MapLinkRow = BusinessMapData["links"][number];

const PROVIDERS: Record<string, string> = {
  fireflies: "Calls (Fireflies)",
  slack: "Slack messages",
  csv: "CSV file",
  json: "JSON",
  sheets: "Google Sheets",
  snowflake: "Snowflake",
  genie: "Genie",
  result: "Saved results",
  product: "Product snapshot",
};
const WRITES = new Set([
  "postgres.write",
  "http.send",
  "jira.create",
  "jira.comment",
  "jira.transition",
  "github.review",
  "github.comment",
  "slack.post",
]);

/** Lowercase and singular, so `customers` and `customer` read as the same name. */
export function baseName(name: string) {
  const n = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (n.length > 4 && n.endsWith("ies")) return n.slice(0, -3) + "y";
  if (n.length > 3 && n.endsWith("s") && !n.endsWith("ss")) return n.slice(0, -1);
  return n;
}

/* ---------- words people use ---------- */

const human = (s: string) => s.replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** One of a thing, in plain words: `registrations` reads as `registration`. */
export function oneOf(name: string) {
  const w = human(name).toLowerCase();
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (/[^s]s$/.test(w)) return w.slice(0, -1);
  return w;
}
/** What a link means, as one sentence: "Each decision belongs to one request". */
export function linkSentence(from: string, to: string, label?: string) {
  const l = (label ?? "").trim();
  const a = oneOf(from);
  const b = oneOf(to);
  const plain = `Each ${a} belongs to one ${b}`;
  if (!l || /^belongs to$/i.test(l)) return plain;
  if (l.toLowerCase() === `${from} belongs to ${to}`.toLowerCase()) return plain;
  if (l.toLowerCase().startsWith(from.toLowerCase() + " ")) return cap(l);
  if (l.toLowerCase().includes(to.toLowerCase())) return `Each ${a} ${l[0].toLowerCase()}${l.slice(1)}`;
  return `Each ${a} ${l} one ${b}`;
}
/** "Decision → Request", the short name of a link. */
const pairName = (from: string, to: string) => `${cap(oneOf(from))} → ${cap(oneOf(to))}`;

const plural = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;
const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
function statusText(app: MapApp) {
  if (app.status === "live")
    return app.until ? "Live until " + day(app.until) : "Live";
  if (app.status === "closed")
    return app.until ? "Closed " + day(app.until) : "Closed";
  return "Draft";
}

/** One short name per app. Copies with the same title say which copy. */
function appLabels(apps: MapApp[]) {
  const out = new Map<string, string>();
  const byTitle = new Map<string, MapApp[]>();
  for (const a of apps) byTitle.set(a.title, [...(byTitle.get(a.title) ?? []), a]);
  for (const [title, list] of byTitle) {
    if (list.length === 1) {
      out.set(list[0].id, title);
      continue;
    }
    const seen = new Map<string, number>();
    for (const a of list) {
      const n = (seen.get(a.status) ?? 0) + 1;
      seen.set(a.status, n);
      const same = list.filter((x) => x.status === a.status).length;
      out.set(a.id, `${title} (${a.status}${same > 1 ? " " + n : ""})`);
    }
  }
  return out;
}

type Row = { name: string; key?: boolean; link?: string; required?: boolean };
type ObjectData = {
  name: string;
  members: MapObject[];
  /** The app that keeps this table, or "" for a shared map object. */
  app: string;
  /** Set on a map object: one set of records the listed apps share. */
  shared?: { apps: number; waiting: number };
  rows: Row[];
  more: number;
  total: number;
  editable?: boolean;
};
/** While a link is drawn: what this card is for the line. */
type DropRole = "origin" | "valid" | "invalid" | undefined;
type SourceData = {
  name: string;
  sub: string;
  kind: "connection" | "list";
  missing: boolean;
  /** Fields of a connected list, so the owner can drag from one to another. */
  rows?: Row[];
  more?: number;
  editable?: boolean;
  role?: DropRole;
  over?: boolean;
};
type ActionData = { id: string; name: string; kind: string; write: boolean; source?: string };
type AppData = { app: MapApp; label: string; actions: ActionData[]; reads: string[] };
type ZoneData = { step: string; title: string; sub: string };
/** The title of one band: the app whose tables sit in it. */
type LaneData = { title: string; status: string };
type AddData = { lists: number; onAdd?: () => void };

const ROW = 26;
const HEAD = 52;
const APP_HEAD = 56;
const PAD = 8;
const SOURCE_W = 216;
const SOURCE_H = 56;
const OBJECT_W = 216;
const APP_W = 224;
const ZONE_GAP = 64;
const OBJ_GAP = 56;
const GAP = 20;
const BAND_GAP = 56;
const LANE_Y = 26;
const ZONE_Y = -92;
const BAND = -30;
const LIST_ROWS = 3;
const motion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 240;
type VisibleFields = Record<string, string[]>;
const ADD_H = 76;
const MIN_ZOOM = 0.2;

function objectHeight(d: ObjectData) {
  return (
    2 +
    HEAD +
    d.rows.length * ROW +
    (d.more ? ROW : 0) +
    (d.shared && d.shared.waiting > 0 ? ROW : 0) +
    PAD
  );
}
// A list card stacks its head, field rows and "+ N fields" with the source
// card's 10px flex gap, so the layout leaves the gap the real card draws.
function sourceHeight(d: SourceData) {
  const rows = d.rows?.length ?? 0;
  if (!rows) return SOURCE_H;
  return 2 + SOURCE_H + rows * ROW + (d.more ? ROW + 10 : 0) + 10 + 6;
}
function appHeight(d: AppData) {
  return 2 + APP_HEAD + d.actions.length * ROW + (d.reads.length ? ROW : 0) + PAD;
}

function SourceNode({ data }: NodeProps<Node<SourceData>>) {
  const hasRows = data.kind === "list" && (data.rows?.length ?? 0) > 0;
  const head = (
    <>
      <span className="mg-glyph">
        {data.kind === "list" ? <List size={14} /> : <Plug size={14} />}
      </span>
      <span className="mg-text">
        <strong title={data.name}>{data.name}</strong>
        <small>{data.sub}</small>
      </span>
    </>
  );
  return (
    <div
      className={
        "mg-node mg-source" +
        (data.missing ? " missing" : "") +
        (hasRows ? " has-rows" : "") +
        (data.role ? " is-" + data.role : "") +
        (data.over ? " is-over" : "")
      }
    >
      {hasRows ? <div className="mg-shead">{head}</div> : head}
      {hasRows && (
        <ul>
          {data.rows!.map((r) => (
            <li
              key={r.name}
              className={
                "mg-field-row" +
                (r.key ? " is-key" : "") +
                (r.key && data.role === "valid" ? " is-target" : "")
              }
              title={
                data.editable && data.role === undefined
                  ? `Drag from ${r.name} to another source to link them`
                  : undefined
              }
            >
              {r.key ? <KeyRound size={12} className="mg-key" aria-label="Key" /> : <i />}
              {r.key && (
                <Handle
                  type="target"
                  position={Position.Left}
                  id={"t:" + r.name}
                  isConnectable={!!data.editable}
                  className="mg-drop-dot"
                />
              )}
              {r.key && (
                <Handle type="target" position={Position.Right} id={"r:" + r.name} isConnectable={false} />
              )}
              <code>{r.name}</code>
              {r.key && data.role === "valid" && <small className="mg-drop-tag">Drop here</small>}
              <Handle
                type="source"
                position={Position.Right}
                id={"f:" + r.name}
                isConnectable={!!data.editable}
                className="mg-drag-dot"
                aria-label={`Drag to link ${r.name}`}
              />
            </li>
          ))}
        </ul>
      )}
      {hasRows && data.more ? <div className="mg-more">+ {plural(data.more, "field")}</div> : null}
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="back" isConnectable={false} />
    </div>
  );
}

function ObjectNode({ data }: NodeProps<Node<ObjectData>>) {
  const sub = data.shared
    ? data.shared.apps
      ? "Shared, in " + plural(data.shared.apps, "app")
      : "Shared, no app yet"
    : plural(data.total, "field");
  return (
    <div className={"mg-node mg-object" + (data.shared ? " shared" : "")}>
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
      <div className="mg-head">
        <span className="mg-glyph">
          {data.shared ? <Boxes size={14} /> : <Table2 size={14} />}
        </span>
        <span className="mg-text">
          <strong title={data.name}>{data.name}</strong>
          <span className="mg-sub">
            <small title={sub}>{sub}</small>
          </span>
        </span>
      </div>
      <ul>
        {data.rows.map((r) => (
          <li key={r.name}>
            {r.key ? (
              <KeyRound size={12} className="mg-key" />
            ) : r.link ? (
              <Link2 size={12} className="mg-link" />
            ) : (
              <i />
            )}
            <Handle type="target" position={Position.Left} id={"t:" + r.name} isConnectable={false} />
            <code>{r.name}</code>
            {r.link && <small>to {r.link}</small>}
            <Handle type="source" position={Position.Right} id={"f:" + r.name} isConnectable={false} />
          </li>
        ))}
      </ul>
      {data.more > 0 && <div className="mg-more">+ {plural(data.more, "field")}</div>}
      {data.shared && data.shared.waiting > 0 && (
        <div className="mg-more mg-waiting">
          {plural(data.shared.waiting, "app")} waiting for access
        </div>
      )}
      <Handle type="source" position={Position.Right} id="out" className="mg-out" isConnectable={false} />
    </div>
  );
}

function AppNode({ data }: NodeProps<Node<AppData>>) {
  const { app } = data;
  return (
    <div className="mg-node mg-app">
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
      <div className="mg-head">
        <span className="mg-glyph">
          <AppWindow size={14} />
        </span>
        <span className="mg-text">
          <strong title={data.label}>{data.label}</strong>
          <small className={app.status}>{statusText(app)}</small>
        </span>
      </div>
      <ul>
        {data.actions.map((a) => (
          <li key={a.id}>
            {a.kind === "feed" ? (
              <Radio size={12} className="mg-act" />
            ) : (
              <Zap size={12} className="mg-act" />
            )}
            <span>{a.name}</span>
            {a.write && <small>writes back</small>}
            {a.write && (
              <Handle type="source" position={Position.Left} id={"w:" + a.id} isConnectable={false} />
            )}
          </li>
        ))}
      </ul>
      {data.reads.length > 0 && (
        <div className="mg-more">Reads {data.reads.join(", ")}</div>
      )}
    </div>
  );
}

function ZoneNode({ data }: NodeProps<Node<ZoneData>>) {
  return (
    <div className="mg-zone">
      <span>{data.step}</span>
      <div>
        <strong>{data.title}</strong>
        <small>{data.sub}</small>
      </div>
    </div>
  );
}

function LaneNode({ data }: NodeProps<Node<LaneData>>) {
  return (
    <div className="mg-lane">
      <strong title={data.title}>{data.title}</strong>
      {data.status && <small>{data.status}</small>}
    </div>
  );
}

/** The inline "+" in the sources column. */
function AddNode({ data }: NodeProps<Node<AddData>>) {
  return (
    <button
      type="button"
      className="mg-node mg-add nodrag"
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        data.onAdd?.();
      }}
    >
      <span className="mg-add-plus" aria-hidden="true">
        <Plus size={15} />
      </span>
      <span className="mg-text">
        <strong>Add a source</strong>
        <small>{data.lists === 0 ? "A CSV, a sheet or a warehouse" : "A second one to link to"}</small>
      </span>
    </button>
  );
}

const nodeTypes = {
  source: SourceNode,
  object: ObjectNode,
  app: AppNode,
  zone: ZoneNode,
  add: AddNode,
  lane: LaneNode,
};

type Kind = "reads" | "links" | "used" | "writes";
/** A field link shared by the line and link picker. */
type Pair = {
  from: string;
  field: string;
  to: string;
  toField: string;
  /** Set on links between two sources: the edge id the owner can change. */
  id?: string;
  label?: string;
  /** The app whose file declares this link, for app tables. */
  app?: string;
  appId?: string;
};

/** The key that ties a map link to its line on the canvas. */
export const linkKey = (l: MapLinkRow) => l.id ?? `ref:${l.from}:${l.field}:${l.to}`;

/** Turn the map into positioned nodes and typed edges. Same input, same layout. */
function layout(
  data: BusinessMapData,
  saved: Record<string, { x: number; y: number }>,
  opts: { showClosed: boolean; addCard: boolean; fields: VisibleFields },
) {
  const visibleApps = data.apps.filter((a) => opts.showClosed || a.status !== "closed");
  const appOf = new Map(visibleApps.map((a) => [a.id, a]));
  const labels = appLabels(data.apps);
  const lists = data.objects.filter((o) => o.kind === "list");
  // App tables of shown apps, and shared map objects.
  const tables = data.objects.filter(
    (o) => o.kind === "object" || (o.kind === "table" && (!o.app || appOf.has(o.app))),
  );
  const usersOf = (o: MapObject) => {
    const ids = new Set((o.usedBy ?? []).map((u) => u.app));
    for (const a of visibleApps) if ((a.uses ?? []).some((u) => u.object === o.id)) ids.add(a.id);
    return [...ids].filter((id) => appOf.has(id));
  };
  const byId = new Map(tables.map((t) => [t.id, t]));
  const targets = new Map<string, Set<string>>();
  const linked = new Set<string>();
  for (const t of tables) {
    const set = new Set<string>();
    for (const f of t.fields)
      if (f.target && byId.has(f.target) && f.target !== t.id) {
        set.add(f.target);
        linked.add(t.id);
        linked.add(f.target);
      }
    targets.set(t.id, set);
  }
  const depthMemo = new Map<string, number>();
  const depth = (key: string, seen: Set<string> = new Set()): number => {
    if (depthMemo.has(key)) return depthMemo.get(key)!;
    if (seen.has(key)) return 0;
    seen.add(key);
    let d = 0;
    for (const t of targets.get(key) ?? []) d = Math.max(d, 1 + depth(t, seen));
    depthMemo.set(key, d);
    return d;
  };
  const maxDepth = Math.min(2, Math.max(0, ...tables.map((t) => depth(t.id))));
  const tableCount = new Map<string, number>();
  for (const t of tables) tableCount.set(t.app ?? "", (tableCount.get(t.app ?? "") ?? 0) + 1);
  const objCols = Math.max(maxDepth + 1, Math.min(2, Math.max(1, ...tableCount.values())));

  const objectData = new Map<string, ObjectData>();
  for (const t of tables) {
    const rank = (r: Row) => (r.link ? 0 : r.key ? 1 : r.required ? 2 : 3);
    const all: Row[] = t.fields.map((f) => ({
      name: f.name,
      link: f.target && byId.has(f.target) ? byId.get(f.target)!.name : undefined,
      required: f.required,
      key: f.unique,
    }));
    const sorted = [...all].sort((a, b) => rank(a) - rank(b));
    const visible = opts.fields[t.id];
    const shown = visible ? sorted.filter((f) => visible.includes(f.name)) : sorted.slice(0, 3);
    const rows: Row[] = [{ name: "id", key: true }, ...shown];
    objectData.set(t.id, {
      name: t.name,
      members: [t],
      app: labels.get(t.app ?? "") ?? "",
      shared:
        t.kind === "object"
          ? {
              apps: usersOf(t).length,
              waiting: (t.usedBy ?? []).filter((u) => u.open && u.granted === false && u.mode === "none")
                .length,
            }
          : undefined,
      rows,
      more: sorted.length - shown.length,
      total: all.length + 1,
    });
  }

  const sources = data.sources.filter(
    (s) => s.status === "connected" || s.usedBy.length > 0,
  );
  const appData = visibleApps.map<AppData>((app) => ({
    app,
    label: labels.get(app.id) ?? app.title,
    actions: [
      ...app.functions.map((f) => ({
        id: "fn:" + f.name,
        name: f.name,
        kind: "function",
        write: false,
      })),
      ...app.actions.map((a) => ({
        id: "act:" + a.name,
        name: a.label,
        kind: "action",
        write: WRITES.has(a.tool),
        source: a.source,
      })),
      ...app.feeds.map((f) => ({
        id: "feed:" + f.name,
        name: f.label,
        kind: "feed",
        write: false,
        source: f.source,
      })),
    ],
    reads: app.reads.map((r) => r.name + " list"),
  }));

  // Columns: sources, one to three object columns, apps. Rows: one band per
  // app, so each app's tables sit beside the app card that uses them.
  const sourceCols = lists.length > 3 ? 2 : 1;
  const appCol = objCols + sourceCols;
  const colX: number[] = [0];
  const colW: number[] = [SOURCE_W];
  if (sourceCols > 1) { colX.push(SOURCE_W + 88); colW.push(SOURCE_W); }
  for (let i = 0; i < objCols; i++) {
    colX.push(colX[sourceCols - 1] + SOURCE_W + ZONE_GAP + i * (OBJECT_W + OBJ_GAP));
    colW.push(OBJECT_W);
  }
  colX.push(colX[appCol - 1] + OBJECT_W + ZONE_GAP);
  colW.push(APP_W);

  type Card = { id: string; type: string; h: number; y: number; data: Record<string, unknown>; name: string };
  const columns: Card[][] = colX.map(() => []);

  // Sources column: connected lists first, then connections, then the "+".
  const sy = Array<number>(sourceCols).fill(0);
  const pushSource = (c: Omit<Card, "y">, col = sy.indexOf(Math.min(...sy))) => {
    columns[col].push({ ...c, y: sy[col] });
    sy[col] += c.h + GAP;
  };
  // Put referring lists before their targets so links run left to right.
  // Keep column membership stable as the owner reveals more fields.
  const outgoing = new Set(data.links.map((l) => l.from));
  const orderedLists = [...lists].sort((a, b) =>
    Number(outgoing.has(b.id)) - Number(outgoing.has(a.id)) || a.name.localeCompare(b.name));
  const perColumn = Math.ceil(lists.length / sourceCols);
  for (const [index, l] of orderedLists.entries()) {
    const fields = l.fields
      .map((f) => ({ name: f.name, key: f.unique }))
      .sort((a, b) => Number(b.key) - Number(a.key));
    const visible = opts.fields[l.id];
    const shown = visible ? fields.filter((f) => visible.includes(f.name)) : fields.slice(0, LIST_ROWS);
    const d: SourceData = {
      name: l.name,
      sub: `${PROVIDERS[l.provider ?? ""] ?? "List"}, ${plural(l.records ?? 0, "record")}`,
      kind: "list",
      missing: false,
      rows: shown,
      more: Math.max(0, fields.length - shown.length),
    };
    pushSource({ id: l.id, type: "source", h: sourceHeight(d), data: d, name: l.name }, Math.floor(index / perColumn));
  }
  for (const s of sources)
    pushSource({
      id: "src:" + s.kind,
      type: "source",
      h: SOURCE_H,
      name: s.name,
      data: {
        name: s.name,
        sub: s.status === "connected" ? s.label || "Connected" : "Not connected",
        kind: "connection",
        missing: s.status !== "connected",
      } satisfies SourceData,
    });
  if (opts.addCard)
    pushSource({
      id: "add:source",
      type: "add",
      h: ADD_H,
      name: "",
      data: { lists: lists.length } satisfies AddData,
    });

  // Bands: shared objects, then live, draft and closed apps.
  const rankOf = (a: MapApp) => (a.status === "live" ? 0 : a.status === "draft" ? 1 : 2);
  const bands: { app?: AppData; tables: MapObject[] }[] = [
    { tables: tables.filter((t) => !t.app || !appOf.has(t.app)) },
    ...[...appData]
      .sort((a, b) => rankOf(a.app) - rankOf(b.app) || a.label.localeCompare(b.label))
      .map((d) => ({ app: d, tables: tables.filter((t) => t.app === d.app.id) })),
  ];
  const lanes: { y: number; data: LaneData }[] = [];
  let y = 0;
  for (const band of bands) {
    const colH = new Array(objCols).fill(0) as number[];
    const placed: { t: MapObject; col: number; rel: number; h: number }[] = [];
    const ordered = [...band.tables].sort(
      (a, b) =>
        Number(linked.has(b.id)) - Number(linked.has(a.id)) ||
        depth(b.id) - depth(a.id) ||
        a.name.localeCompare(b.name),
    );
    for (const t of ordered) {
      const d = objectData.get(t.id)!;
      const h = objectHeight(d);
      let col: number;
      if (linked.has(t.id)) col = Math.max(0, objCols - 1 - Math.min(maxDepth, depth(t.id)));
      else col = colH.indexOf(Math.min(...colH));
      placed.push({ t, col, rel: colH[col], h });
      colH[col] += h + GAP;
    }
    const appH = band.app ? appHeight(band.app) : 0;
    const bandH = Math.max(appH, ...colH.map((h) => h - GAP), 0);
    if (bandH <= 0) continue;
    for (const p of placed)
      columns[sourceCols + p.col].push({
        id: "obj:" + p.t.id,
        type: "object",
        h: p.h,
        y: y + p.rel,
        data: objectData.get(p.t.id)!,
        name: p.t.name,
      });
    if (band.app || band.tables.length)
      lanes.push({
        y: y - LANE_Y,
        data: band.app
          ? { title: band.app.app.title, status: statusText(band.app.app) }
          : { title: "Shared objects", status: "One set of records for every app" },
      });
    if (band.app)
      columns[appCol].push({
        id: "app:" + band.app.app.id,
        type: "app",
        h: appH,
        y,
        data: band.app,
        name: band.app.label,
      });
    y += bandH + BAND_GAP;
  }
  for (const c of columns) c.sort((a, b) => a.y - b.y);

  // Edges, each with its kind, a name to show on hover, and its two handles.
  type Raw = {
    kind: Kind;
    source: string;
    target: string;
    label: string;
    sh: string;
    th: string;
    link?: string;
    pair?: Pair;
  };
  const raw: Raw[] = [];
  const add = (r: Omit<Raw, "sh" | "th"> & { sh?: string; th?: string }) => {
    const e = { sh: "out", th: "in", ...r };
    if (!raw.some((x) => x.kind === e.kind && x.source === e.source && x.target === e.target && x.sh === e.sh && x.link === e.link))
      raw.push(e);
  };
  const shown = new Set(columns.flat().map((c) => c.id));
  for (const l of lists)
    for (const r of l.readBy ?? [])
      if (appOf.has(r.app))
        add({ kind: "reads", source: l.id, target: "app:" + r.app, label: "reads " + r.fields.join(", ") });
  for (const d of appData)
    for (const a of d.actions)
      if (a.kind === "feed" && a.source && sources.some((s) => s.kind === a.source))
        add({ kind: "reads", source: "src:" + a.source, target: "app:" + d.app.id, label: a.name });
  for (const t of tables) {
    for (const f of t.fields)
      if (f.target && byId.has(f.target) && f.target !== t.id) {
        const to = byId.get(f.target)!;
        add({
          kind: "links",
          source: "obj:" + t.id,
          target: "obj:" + f.target,
          label: "by " + f.name,
          sh: objectData.get(t.id)!.rows.some((r) => r.name === f.name) ? "f:" + f.name : "out",
          th: "t:id",
          link: `ref:${t.id}:${f.name}:${f.target}`,
          pair: {
            from: t.name,
            field: f.name,
            to: to.name,
            toField: "id",
            app: labels.get(t.app ?? ""),
            appId: t.app ?? undefined,
          },
        });
      }
    // A table sits in its app's band, so its "used by" line would only
    // repeat the band. Shared objects keep theirs: they cross bands.
    if (t.kind === "object")
      for (const app of usersOf(t))
        add({ kind: "used", source: "obj:" + t.id, target: "app:" + app, label: "used by " + labels.get(app) });
  }
  // Links the owner made between two sources: from the field row of one,
  // into the key row of the other.
  const listOf = new Map(lists.map((l) => [l.id, l]));
  for (const l of data.links)
    if (l.kind === "list" && l.id && listOf.has(l.from) && listOf.has(l.to)) {
      const from = listOf.get(l.from)!;
      const to = listOf.get(l.to)!;
      const rowsOf = (id: string) =>
        ((columns.slice(0, sourceCols).flat().find((c) => c.id === id)?.data as SourceData | undefined)?.rows ?? []).map((r) => r.name);
      const sh = rowsOf(l.from).includes(l.field) ? "f:" + l.field : "out";
      const fromLeft = columns[0].some((c) => c.id === l.from) && !columns[0].some((c) => c.id === l.to);
      const th = l.toField && rowsOf(l.to).includes(l.toField) ? (fromLeft ? "t:" : "r:") + l.toField : "back";
      add({
        kind: "links",
        source: l.from,
        target: l.to,
        label: "by " + l.field,
        sh,
        th,
        link: l.id,
        pair: {
          from: from.name,
          field: l.field,
          to: to.name,
          toField: l.toField ?? "",
          id: l.id,
          label: l.label,
        },
      });
    }
  for (const d of appData)
    for (const a of d.actions)
      if (a.write && a.source && sources.some((s) => s.kind === a.source))
        add({
          kind: "writes",
          source: "app:" + d.app.id,
          target: "src:" + a.source,
          label: a.name,
          sh: "w:" + a.id,
          th: "back",
        });
  const edgesRaw = raw.filter((e) => shown.has(e.source) && shown.has(e.target));

  type Box = { col: number; y: number; h: number };
  const box = new Map<string, Box>();
  const nodes: Node[] = [];
  const defaults: Record<string, { x: number; y: number }> = {};
  columns.forEach((c, i) => {
    for (const n of c) {
      box.set(n.id, { col: i, y: n.y, h: n.h });
      defaults[n.id] = { x: colX[i], y: n.y };
      nodes.push({
        id: n.id,
        type: n.type,
        position: { x: colX[i], y: n.y },
        data: n.data,
        ariaLabel: n.name,
        ...(n.type === "add" ? { draggable: false, ariaLabel: "Add a source" } : {}),
      });
    }
  });
  const zones: [number, ZoneData][] = [
    [0, { step: "1", title: "Sources", sub: "Shared by every app" }],
    [
      sourceCols,
      {
        step: "2",
        title: "Business objects",
        sub: data.objects.some((o) => o.kind === "object")
          ? "Shared, then by app"
          : "Tables, grouped by app",
      },
    ],
    [appCol, { step: "3", title: "Apps", sub: "Temporary. Built on the map." }],
  ];
  lanes.forEach((l, i) =>
    nodes.push({
      id: "lane:" + i,
      type: "lane",
      position: { x: colX[sourceCols], y: l.y },
      style: { width: colX[appCol] + APP_W - colX[sourceCols] },
      data: l.data,
      draggable: false,
      selectable: false,
      focusable: false,
    }),
  );
  for (const [col, z] of zones)
    nodes.push({
      id: "zone:" + z.step,
      type: "zone",
      position: { x: colX[col], y: ZONE_Y },
      style: { width: colW[col] },
      data: z,
      draggable: false,
      selectable: false,
      focusable: false,
    });

  // Saved positions from the workspace replace the default ones. An edge
  // with a moved end routes straight between its handles; the rest keep the
  // column lanes.
  const moved = new Set<string>();
  for (const n of nodes) {
    const pos = saved[n.id];
    if (n.type !== "zone" && n.type !== "add" && n.type !== "lane" && pos) {
      n.position = { x: pos.x, y: pos.y };
      moved.add(n.id);
    }
  }
  const widthOf = (n: Node) =>
    n.type === "source" || n.type === "add"
      ? SOURCE_W
      : n.type === "app"
        ? APP_W
        : n.type === "zone" || n.type === "lane"
          ? 200
          : OBJECT_W;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const n of nodes) {
    const h = n.type === "zone" || n.type === "lane" ? 24 : (box.get(n.id)?.h ?? 60);
    bounds.minX = Math.min(bounds.minX, n.position.x);
    bounds.minY = Math.min(bounds.minY, n.position.y);
    bounds.maxX = Math.max(bounds.maxX, n.position.x + widthOf(n));
    bounds.maxY = Math.max(bounds.maxY, n.position.y + h);
  }

  // Route every line through the gaps: vertical runs sit in the gutters
  // between columns, and a line crosses a column only through free space
  // between cards. So no line runs under a card.
  const handleY = (id: string, handle: string) => {
    const b = box.get(id)!;
    const n = nodes.find((x) => x.id === id)!;
    const m = /^(f|t|r):(.*)$/.exec(handle);
    if (m) {
      const rows = (n.data as { rows?: Row[] }).rows ?? [];
      const i = rows.findIndex((r) => r.name === m[2]);
      const top = n.type === "source" ? 11 + SOURCE_H : 1 + HEAD;
      if (i >= 0) return b.y + top + i * ROW + ROW / 2;
    }
    if (handle.startsWith("w:")) {
      const i = (n.data as AppData).actions.findIndex((a) => a.id === handle.slice(2));
      if (i >= 0) return b.y + 1 + APP_HEAD + i * ROW + ROW / 2;
    }
    return b.y + b.h / 2;
  };
  const free = (col: number) => {
    const cards = columns[col].map((n) => box.get(n.id)!);
    const gaps: [number, number][] = [];
    let top = BAND;
    for (const c of cards) {
      if (c.y - top >= 12) gaps.push([top, c.y]);
      top = Math.max(top, c.y + c.h);
    }
    gaps.push([top, Infinity]);
    return gaps;
  };
  const gapsOf = colX.map((_, i) => free(i));
  type Plan = { e: Raw; sy: number; ty: number; bounds: number[]; picks: { key: string; pref: number; y: number }[] };
  const plans: Plan[] = edgesRaw.map((e) => {
    const s = box.get(e.source)!;
    const t = box.get(e.target)!;
    const exitRight = !e.sh.startsWith("w:");
    const enterLeft = !(e.th === "back" || e.th.startsWith("r:"));
    const bs = s.col + (exitRight ? 1 : 0);
    const bt = t.col + (enterLeft ? 0 : 1);
    const bnds: number[] = [];
    if (bs <= bt) for (let b = bs; b <= bt; b++) bnds.push(b);
    else for (let b = bs; b >= bt; b--) bnds.push(b);
    const sy2 = handleY(e.source, e.sh);
    const ty = handleY(e.target, e.th);
    let cur = sy2;
    const picks: Plan["picks"] = [];
    for (let k = 0; k + 1 < bnds.length; k++) {
      const col = Math.min(bnds[k], bnds[k + 1]);
      let best = { key: "", pref: 0, y: 0, cost: Infinity };
      gapsOf[col].forEach(([lo, hi], gi) => {
        const yy = hi === Infinity ? Math.max(cur, lo + 14) : Math.min(Math.max(cur, lo + 6), hi - 6);
        const cost = Math.abs(yy - cur) + Math.abs(yy - ty);
        if (cost < best.cost) best = { key: `${col}:${gi}`, pref: yy, y: yy, cost };
      });
      picks.push({ key: best.key, pref: best.pref, y: best.y });
      cur = best.y;
    }
    return { e, sy: sy2, ty, bounds: bnds, picks };
  });
  // Spread lines that share a gap so they run side by side, not on top of each other.
  const byGap = new Map<string, Plan["picks"][number][]>();
  for (const p of plans) for (const k of p.picks) byGap.set(k.key, [...(byGap.get(k.key) ?? []), k]);
  for (const [key, list] of byGap) {
    const [col, gi] = key.split(":").map(Number);
    const [lo, hi] = gapsOf[col][gi];
    list.sort((a, b) => a.pref - b.pref);
    const step = 8;
    if (hi !== Infinity && hi - lo - 12 < (list.length - 1) * step) {
      list.forEach((k, i) => (k.y = lo + ((i + 1) * (hi - lo)) / (list.length + 1)));
      continue;
    }
    let prev = -Infinity;
    for (const k of list) prev = k.y = Math.max(k.pref, prev + step);
    if (hi !== Infinity) {
      let next = Infinity;
      for (let i = list.length - 1; i >= 0; i--) next = list[i].y = Math.min(list[i].y, next - step, hi - 6);
    }
  }
  // Give each vertical run its own lane inside its gutter.
  const gutter = (b: number): [number, number] => {
    const left = b === 0 ? -40 : colX[b - 1] + colW[b - 1];
    const right = b === colX.length ? left + 40 : colX[b];
    return [left, right];
  };
  const runs = new Map<number, { p: Plan; k: number; lo: number; hi: number }[]>();
  for (const p of plans) {
    const ys = [p.sy, ...p.picks.map((k) => k.y), p.ty];
    p.bounds.forEach((b, k) => {
      const lo = Math.min(ys[k], ys[k + 1]);
      const hi = Math.max(ys[k], ys[k + 1]);
      runs.set(b, [...(runs.get(b) ?? []), { p, k, lo, hi }]);
    });
  }
  const laneX = new Map<Plan, number[]>();
  for (const [b, list] of runs) {
    const [left, right] = gutter(b);
    list.sort((a, c) => a.lo - c.lo || a.hi - c.hi || a.p.e.label.localeCompare(c.p.e.label));
    list.forEach((r, i) => {
      const xs = laneX.get(r.p) ?? [];
      xs[r.k] = left + ((i + 1) * (right - left)) / (list.length + 1);
      laneX.set(r.p, xs);
    });
  }
  const edges: MapEdge[] = plans.map((p) => ({
    id: `${p.e.kind}:${p.e.source}:${p.e.sh}:${p.e.target}${p.e.link ? ":" + p.e.link : ""}`,
    type: "route",
    source: p.e.source,
    target: p.e.target,
    sourceHandle: p.e.sh,
    targetHandle: p.e.th,
    data: {
      kind: p.e.kind,
      label: p.e.label,
      link: p.e.link,
      pair: p.e.pair,
      free: moved.has(p.e.source) || moved.has(p.e.target),
      gutters: laneX.get(p) ?? [],
      channels: p.picks.map((k) => k.y),
    },
  }));
  const closed = data.apps.filter((a) => a.status === "closed").length;
  return { nodes, edges, defaults, bounds, closed };
}

type RouteData = {
  kind: Kind;
  label: string;
  free?: boolean;
  gutters: number[];
  channels: number[];
  /** The link key: a source link's edge id, or `ref:...` for an app table link. */
  link?: string;
  pair?: Pair;
};
type MapEdge = Edge<RouteData, "route">;

/** An orthogonal line with round corners through the planned lanes. */
function routePath(pts: [number, number][], r = 24) {
  const p = pts.filter(
    (q, i) => i === 0 || Math.abs(q[0] - pts[i - 1][0]) + Math.abs(q[1] - pts[i - 1][1]) > 0.5,
  );
  let d = `M ${p[0][0]} ${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [ax, ay] = p[i - 1];
    const [bx, by] = p[i];
    const [cx, cy] = p[i + 1];
    const l1 = Math.hypot(bx - ax, by - ay);
    const l2 = Math.hypot(cx - bx, cy - by);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const x1 = bx - ((bx - ax) / l1) * rr;
    const y1 = by - ((by - ay) / l1) * rr;
    const x2 = bx + ((cx - bx) / l2) * rr;
    const y2 = by + ((cy - by) / l2) * rr;
    d += ` L ${x1} ${y1} Q ${bx} ${by} ${x2} ${y2}`;
  }
  const last = p[p.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  // Label at the middle of the line's length.
  const seg = p.slice(1).map((q, i) => Math.hypot(q[0] - p[i][0], q[1] - p[i][1]));
  let half = seg.reduce((a, b) => a + b, 0) / 2;
  let mid: [number, number] = p[0];
  for (let i = 0; i < seg.length; i++) {
    if (half <= seg[i]) {
      const t = seg[i] ? half / seg[i] : 0;
      mid = [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t];
      break;
    }
    half -= seg[i];
  }
  return { d, mid };
}

function RouteEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  label,
  labelBgPadding,
  labelBgBorderRadius,
}: EdgeProps<MapEdge>) {
  let d: string;
  let mid: [number, number];
  if (data?.free) {
    const [path, lx, ly] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      curvature: 0.4,
    });
    d = path;
    mid = [lx, ly];
  } else {
    const gutters = data?.gutters ?? [];
    const ys = [sourceY, ...(data?.channels ?? []), targetY];
    const pts: [number, number][] = [[sourceX, sourceY]];
    gutters.forEach((x, k) => pts.push([x, ys[k]], [x, ys[k + 1]]));
    pts.push([targetX, targetY]);
    const routed = routePath(pts);
    d = routed.d;
    mid = routed.mid;
  }
  return (
    <BaseEdge
      id={id}
      path={d}
      markerEnd={markerEnd}
      label={label}
      labelX={mid[0]}
      labelY={mid[1]}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
      interactionWidth={16}
    />
  );
}

const edgeTypes = { route: RouteEdge };

/** The live line while a field is dragged to another source. */
function LinkLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const [d] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    sourcePosition: fromPosition,
    targetX: toX,
    targetY: toY,
    targetPosition: toPosition,
  });
  return (
    <g className={"mg-conn" + (connectionStatus === "valid" ? " is-valid" : "")}>
      <path d={d} className="mg-conn-path" fill="none" />
      <circle cx={toX} cy={toY} r={4} className="mg-conn-end" />
    </g>
  );
}

const LEGEND: { kind: Kind; label: string }[] = [
  { kind: "reads", label: "reads from" },
  { kind: "links", label: "links to" },
  { kind: "used", label: "used by" },
  { kind: "writes", label: "writes back" },
];

/** The colour and line key. It sits in the page head, outside the canvas. */
export function MapLegend() {
  return (
    <div className="mg-legend" aria-label="Legend">
      <div>
        <span className="mg-sw src" /> Source
        <span className="mg-sw obj" /> Business object
        <span className="mg-sw app" /> App
      </div>
      <div>
        {LEGEND.map((l) => (
          <span key={l.kind} className="mg-line-key">
            <svg width="22" height="8" aria-hidden="true">
              <line x1="1" y1="4" x2="21" y2="4" className={"mg-edge-key " + l.kind} />
            </svg>
            {l.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The node under a screen point, by React Flow's own data-id attribute. */
function nodeAt(x: number, y: number): string {
  if (typeof document === "undefined") return "";
  for (const el of document.elementsFromPoint(x, y)) {
    const node = (el as HTMLElement).closest?.(".react-flow__node") as HTMLElement | null;
    if (node?.dataset.id) return node.dataset.id;
  }
  return "";
}

type PreviewReq = { fromId: string; fromField: string; toId: string; toField: string };

/** The live match count from the server, the same count the edges API links. */
function useLinkPreview(req: PreviewReq | null) {
  const key = req ? JSON.stringify(req) : "";
  const [state, setState] = useState<{ key: string; line?: string; error?: string } | null>(null);
  const cache = useRef(new Map<string, string>());
  useEffect(() => {
    if (!req) {
      setState(null);
      return;
    }
    const hit = cache.current.get(key);
    if (hit !== undefined) {
      setState({ key, line: hit });
      return;
    }
    let alive = true;
    setState({ key });
    api<{ line: string }>("/api/map/link/preview", req)
      .then((r) => {
        cache.current.set(key, r.line);
        if (alive) setState({ key, line: r.line });
      })
      .catch((e: Error) => {
        if (alive)
          setState({
            key,
            error: e instanceof Error ? e.message : "Could not check this link.",
          });
      });
    return () => {
      alive = false;
    };
    // The key carries every field of req.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state && state.key === key ? state : null;
}

/** A link waiting for the owner's yes, after a drop. */
type Pending = {
  req: PreviewReq;
  from: string;
  to: string;
  label: string;
  fromNode: string;
  toNode: string;
  at: { x: number; y: number };
};
/** The edge card: which line, and where on the map it opens (map units). */
type Card = { edge: string; at: { x: number; y: number } };

const bare = (id: string) => id.replace(/^list\//, "");

export default function MapGraph({
  data,
  onInspect,
  onLink,
  onCreated,
  onOpenApp,
  onOpenDraft,
  onAdd,
  onChanged,
  fresh,
  focus,
  onFocused,
  dark,
}: {
  data: BusinessMapData;
  onInspect: (id: string, records: boolean) => void;
  onLink: (id: string) => void;
  onCreated: (id: string) => void;
  onOpenApp: (appId: string) => void;
  /** A draft has no launched app yet: open its project in Studio. */
  onOpenDraft?: (projectId: string) => void;
  /** Open the add-a-source sheet. */
  onAdd?: () => void;
  /** Reload the map after an edit and announce it. */
  onChanged?: (message: string) => void;
  /** A link just made elsewhere: drawn highlighted. */
  fresh?: string;
  /** A node to focus once it is on the map, such as a source just added. */
  focus?: string;
  onFocused?: () => void;
  dark: boolean;
}) {
  const rf = useRef<ReactFlowInstance | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  // Who is looking: owner and builder edit the map, viewer reads it.
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ role?: string }>("/api/members")
      .then((r) => alive && setRole(r.role ?? "viewer"))
      .catch(() => alive && setRole("viewer"));
    return () => {
      alive = false;
    };
  }, []);
  const editable = role === "owner" || role === "builder";
  const [ctx, setCtx] = useState<ContextData | null>(null);
  const loadCtx = useCallback(() => {
    api<ContextData>("/api/context")
      .then(setCtx)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (editable) loadCtx();
  }, [editable, loadCtx, data]);
  const [saved, setSaved] = useState<Record<string, { x: number; y: number }>>(
    () => data.layout ?? {},
  );
  const [showClosed, setShowClosed] = useState(() => {
    try {
      return localStorage.getItem("untl-map-closed") === "show";
    } catch {
      return false;
    }
  });
  const [ready, setReady] = useState(false);
  const [visibleFields, setVisibleFields] = useState<VisibleFields>({});
  const [copying, setCopying] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [hovered, setHovered] = useState("");
  const [hoverEdge, setHoverEdge] = useState("");
  const [busy, setBusy] = useState("");
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ nodeId: string; handleId: string } | null>(null);
  const dragRef = useRef<{ nodeId: string; handleId: string } | null>(null);
  const [dropTarget, setDropTarget] = useState("");
  const dropRef = useRef("");
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [cardMode, setCardMode] = useState<"view" | "remove" | "change">("view");
  const [change, setChange] = useState({ field: "", label: "" });
  const cardOpener = useRef<HTMLElement | null>(null);
  const [made, setMade] = useState("");

  const [vp, setVp] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [form, setForm] = useState({ fromId: "", fromField: "", toId: "", label: "" });

  const objectsById = useMemo(
    () => new Map(data.objects.map((o) => [o.id, o])),
    [data.objects],
  );
  const listObjects = useMemo(
    () => data.objects.filter((o) => o.kind === "list"),
    [data.objects],
  );
  const listLinks = data.links.filter((l) => l.kind === "list" && l.id);
  const dsById = useMemo(
    () => new Map((ctx?.datasets ?? []).map((d) => [d.id, d])),
    [ctx],
  );
  const edgeList: LinkEdge[] = useMemo(
    () =>
      data.links
        .filter((l) => l.kind === "list" && l.id)
        .map((l) => ({
          id: l.id!,
          fromId: bare(l.from),
          fromField: l.field,
          toId: bare(l.to),
          toField: l.toField ?? "",
          label: l.label ?? "",
        })),
    [data.links],
  );
  const keyOf = useCallback(
    (id: string) => objectsById.get(id)?.fields.find((f) => f.unique)?.name,
    [objectsById],
  );

  const addCard = editable && !!onAdd && listObjects.length < 2;
  const base = useMemo(
    () => layout(data, saved, { showClosed, addCard, fields: visibleFields }),
    [data, saved, showClosed, addCard, visibleFields],
  );
  const edgeByLink = useMemo(() => {
    const m = new Map<string, MapEdge>();
    for (const e of base.edges) if (e.data?.link) m.set(e.data.link, e);
    return m;
  }, [base]);
  const near = useMemo(() => {
    const set = new Set<string>();
    if (!hovered) return set;
    set.add(hovered);
    for (const e of base.edges)
      if (e.source === hovered) set.add(e.target);
      else if (e.target === hovered) set.add(e.source);
    return set;
  }, [hovered, base]);

  // While a field is dragged: which cards can take the link.
  const roleOf = useCallback(
    (id: string): DropRole => {
      if (!drag) return undefined;
      if (id === drag.nodeId) return "origin";
      const o = objectsById.get(id);
      return o?.kind === "list" && keyOf(id) ? "valid" : "invalid";
    },
    [drag, objectsById, keyOf],
  );

  const displayNodes = useMemo(
    () =>
      base.nodes.map((n) => {
        const isZone = n.type === "zone" || n.type === "lane";
        const r = isZone ? undefined : roleOf(n.id);
        // With a link waiting for a yes, only its two sources stay bright.
        const dim = pending
          ? !isZone && n.id !== pending.fromNode && n.id !== pending.toNode
          : !drag && !card && !selected && hovered && !near.has(n.id) && !isZone;
        let cls = dim ? "dim" : "";
        if (selected === n.id) cls += " mg-selected";

        if (r === "invalid") cls += " mg-not-target";
        if (r === "valid" && dropTarget === n.id) cls += " mg-drop";
        let dataWith = n.data;
        if (n.type === "source") dataWith = { ...n.data, editable, role: r, over: dropTarget === n.id };
        else if (n.type === "object") dataWith = { ...n.data, editable };
        else if (n.type === "add") dataWith = { ...n.data, onAdd };
        return {
          ...n,
          data: dataWith,
          draggable: !isZone && n.type !== "add" && editable && busy !== "layout",
          className: cls.trim(),
        };
      }),
    [base, hovered, near, selected, dropTarget, drag, editable, roleOf, onAdd, pending, card, busy],
  );
  const [flowNodes, setFlowNodes] = useState<Node[]>(displayNodes);
  const movingRef = useRef(false);
  useEffect(() => {
    // While a node is being dragged, React Flow owns its position. Keep the
    // measured size and selection React Flow already recorded, or the node
    // goes hidden until it is measured again.
    if (movingRef.current) return;
    setFlowNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return displayNodes.map((n) => {
        const was = old.get(n.id);
        return was
          ? { ...n, measured: was.measured, selected: was.selected, dragging: was.dragging }
          : n;
      });
    });
  }, [displayNodes]);
  const onNodesChange = useCallback(
    (changes: NodeChangeset<Node>) => setFlowNodes((nds) => changes.applyTo(nds)),
    [],
  );

  /** Open the map showing every card: fit width and height, down to minZoom. */
  const fitTop = useCallback(
    (inst: ReactFlowInstance | null, duration = 0) => {
      const el = canvasRef.current;
      if (!inst || !el) return;
      const W = el.clientWidth;
      // Keep the last row above the zoom and layout controls.
      const H = el.clientHeight - Math.max(64, (el.querySelector(".mg-tools")?.clientHeight ?? 0) + 24);
      const { minX, maxX, minY, maxY } = base.bounds;
      const w = Math.max(1, maxX - minX);
      const h = Math.max(1, maxY - minY);
      const pad = 24;
      const zoom = Math.max(
        MIN_ZOOM,
        Math.min(1, (W - pad * 2) / w, (H - pad * 2) / h),
      );
      const x = Math.max(pad, (W - w * zoom) / 2) - minX * zoom;
      const y = Math.max(pad, (H - h * zoom) / 2) - minY * zoom;
      void inst.setViewport({ x, y, zoom }, duration ? { duration } : undefined);
      setVp({ x, y, zoom });
    },
    [base.bounds],
  );
  const fittedFor = useRef("");
  useEffect(() => {
    const k = `${showClosed}`;
    if (!rf.current || fittedFor.current === k) return;
    fittedFor.current = k;
    fitTop(rf.current, motion());
  }, [showClosed, fitTop]);

  function dismiss() {
    setSelected("");
    setRenameDraft(null);
    setCopying(false);
    setLinksOpen(false);
    setPending(null);
    closeCard();
  }
  function inspect(id: string) {
    dismiss();
    setNotice("");
    setSelected(id);
  }

  // Bookmarks, list selections and newly saved sources all land here.
  useEffect(() => {
    if (!focus || !ready || !rf.current) return;
    const id = focus.startsWith("list/") ? focus : "obj:" + focus;
    const n = base.nodes.find((x) => x.id === id);
    if (!n) {
      if (objectsById.has(focus)) setShowClosed(true);
      return;
    }
    inspect(id);
    const offset = (canvasRef.current?.clientWidth ?? 0) > 640 ? 160 : 0;
    void rf.current.setCenter(n.position.x + SOURCE_W / 2 + offset, n.position.y + 90, { zoom: 1, duration: motion() });
    onFocused?.();
  }, [ready, focus, base.nodes, objectsById, onFocused]);

  // While a link is being drawn, follow the pointer to the card under it.
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      setPointer({ x: e.clientX, y: e.clientY });
      const t = nodeAt(e.clientX, e.clientY);
      if (t !== dropRef.current) {
        dropRef.current = t;
        setDropTarget(t);
      }
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [drag]);

  const reqFor = useCallback(
    (fromNode: string, handle: string, toNode: string): PreviewReq | null => {
      if (!toNode || toNode === fromNode || !handle.startsWith("f:")) return null;
      const from = objectsById.get(fromNode);
      const to = objectsById.get(toNode);
      if (!from || !to || from.kind !== "list" || to.kind !== "list") return null;
      const toKey = keyOf(toNode);
      if (!toKey) return null;
      return { fromId: bare(from.id), fromField: handle.slice(2), toId: bare(to.id), toField: toKey };
    },
    [objectsById, keyOf],
  );
  const dragReq = useMemo(
    () => (drag ? reqFor(drag.nodeId, drag.handleId, dropTarget) : null),
    [drag, dropTarget, reqFor],
  );
  const dragPreview = useLinkPreview(dragReq);
  const pendingPreview = useLinkPreview(pending?.req ?? null);

  const formFrom = dsById.get(form.fromId);
  const formTo = dsById.get(form.toId);
  const formToKey = formTo?.key ?? "";
  const formReq = useMemo<PreviewReq | null>(() => {
    if (!form.fromId || !form.fromField || !form.toId || !formToKey) return null;
    if (form.fromId === form.toId) return null;
    return { fromId: form.fromId, fromField: form.fromField, toId: form.toId, toField: formToKey };
  }, [form.fromId, form.fromField, form.toId, formToKey]);
  const formPreview = useLinkPreview(formReq);

  function openNode(id: string) {
    if (id === "add:source") onAdd?.();
    else inspect(id);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      if (dragRef.current) {
        dragRef.current = null;
        setDrag(null);
        setDropTarget("");
      }
      if (card || selected || pending || linksOpen) {
        e.preventDefault();
        const target = selected && wrapRef.current?.querySelector<HTMLElement>(
          `.react-flow__node[data-id="${CSS.escape(selected)}"]`);
        dismiss();
        if (target) target.focus({ preventScroll: true });
        else canvasRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === "Delete" && editable && cardPair?.id && cardMode === "view" && !busy) {
      e.preventDefault();
      setCardMode("remove");
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const nodeEl = active?.closest?.(".react-flow__node") as HTMLElement | null;
    const id = nodeEl?.dataset.id ?? "";
    if (!id || active !== nodeEl) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openNode(id);
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const dy = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const nodesNow = rf.current?.getNodes() ?? [];
    const center = (n: Node) => ({
      x: n.position.x + ((n as { measured?: { width?: number } }).measured?.width ?? 120) / 2,
      y: n.position.y + ((n as { measured?: { height?: number } }).measured?.height ?? 60) / 2,
    });
    const me = nodesNow.find((n) => n.id === id);
    if (!me) return;
    const c = center(me);
    let best: { id: string; score: number } | null = null;
    for (const n of nodesNow) {
      if (n.id === id || n.type === "zone" || n.type === "lane") continue;
      const p = center(n);
      const ax = p.x - c.x;
      const ay = p.y - c.y;
      const along = ax * dx + ay * dy;
      if (along <= 4) continue;
      const perp = Math.abs(ax * dy) + Math.abs(ay * dx);
      const score = along + perp * 2;
      if (!best || score < best.score) best = { id: n.id, score };
    }
    if (best) {
      e.preventDefault();
      const el = wrapRef.current?.querySelector(
        `.react-flow__node[data-id="${CSS.escape(best.id)}"]`,
      ) as HTMLElement | null;
      el?.focus({ preventScroll: true });
      const target = nodesNow.find((n) => n.id === best.id);
      const bounds = canvasRef.current?.getBoundingClientRect();
      const rect = el?.getBoundingClientRect();
      if (target && bounds && rect && (rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom)) {
        const p = center(target);
        void rf.current?.setCenter(p.x, p.y, {zoom: vp.zoom});
      }
      dismiss();
    }
  }

  function startConnect(_: MouseEvent | TouchEvent, params: OnConnectStartParams) {
    if (!editable || !params.nodeId || !params.handleId?.startsWith("f:")) return;
    const o = objectsById.get(params.nodeId);
    if (!o || o.kind !== "list") return;
    dismiss();
    const d = { nodeId: params.nodeId, handleId: params.handleId };
    dragRef.current = d;
    dropRef.current = "";
    setDropTarget("");
    setPointer(null);
    setDrag(d);
  }

  const endConnect: OnConnectEnd = (event, state) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    setDropTarget("");
    dropRef.current = "";
    setPointer(null);
    if (!d || !editable) return;
    const pt = "changedTouches" in event ? event.changedTouches[0] : event;
    const x = pt && "clientX" in pt ? pt.clientX : 0;
    const y = pt && "clientY" in pt ? pt.clientY : 0;
    const targetId = nodeAt(x, y) || state.toNode?.id;
    if (!targetId || targetId === d.nodeId) return;
    const to = objectsById.get(targetId);
    if (!to || to.kind !== "list") {
      setNotice("Links join two sources. Drop on the key of another source, marked with a key.");
      return;
    }
    const req = reqFor(d.nodeId, d.handleId, targetId);
    if (!req) {
      setNotice(`${to.name} has no unique key, so nothing can point to it.`);
      return;
    }
    setNotice("");
    setPending({
      req,
      from: objectsById.get(d.nodeId)!.name,
      to: to.name,
      label: "belongs to",
      fromNode: d.nodeId,
      toNode: targetId,
      at: rf.current!.screenToFlowPosition({ x, y }),
    });
  };

  async function confirmPending() {
    if (!pending || busy) return;
    if (isLinked(edgeList, pending.req)) {
      setPending(null);
      return;
    }
    setBusy("link");
    try {
      const out = await addLink({ ...pending.req, label: pending.label.trim() || "belongs to" });
      setPending(null);
      setMade(out.id);
      onChanged?.(`Linked. ${linkSentence(pending.from, pending.to, pending.label)}.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not add the link.");
    } finally {
      setBusy("");
    }
  }
  // The new line glows for a moment, then stays marked until the next pick.
  useEffect(() => {
    if (!made) return;
    const t = window.setTimeout(() => setMade(""), 4000);
    return () => window.clearTimeout(t);
  }, [made]);

  const [resetting, setResetting] = useState(false);
  // Layout writes replace all positions. Serialize them so a late drag
  // cannot put the old positions back after Auto-layout.
  const layoutQueue = useRef(Promise.resolve());
  function savePositions(positions: typeof saved) {
    const request = layoutQueue.current.then(() => api("/api/map/layout", { positions }));
    layoutQueue.current = request.then(() => {}, () => {});
    return request;
  }
  useEffect(() => {
    if (resetting && !Object.keys(saved).length) {
      fitTop(rf.current, motion());
      setResetting(false);
    }
  }, [resetting, saved, fitTop]);
  async function arrange() {
    dismiss();
    setBusy("layout");
    try {
      await savePositions({});
      setSaved({});
      setResetting(true);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not save the layout.");
    } finally {
      setBusy("");
    }
  }
  const onNodeDragStop = (_: unknown, node: Node) => {
    movingRef.current = false;
    if (!editable || node.type === "zone") return;
    const current = rf.current?.getNodes() ?? [];
    const next: Record<string, { x: number; y: number }> = { ...saved };
    for (const n of current) {
      if (n.type === "zone" || n.type === "add" || n.type === "lane") continue;
      if (n.id !== node.id && !n.selected) continue;
      const def = base.defaults[n.id];
      if (def && Math.abs(n.position.x - def.x) < 0.5 && Math.abs(n.position.y - def.y) < 0.5)
        delete next[n.id];
      else next[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    }
    setSaved(next);
    savePositions(next).catch((e: Error) =>
      setNotice(e.message || "Could not save the layout."),
    );
  };

  async function addMapping(e: FormEvent) {
    e.preventDefault();
    if (!formReq || !formFrom || !formTo || busy) return;
    if (isLinked(edgeList, formReq)) {
      setNotice("This link already exists.");
      return;
    }
    const label = form.label.trim() || "belongs to";
    setBusy("mapping");
    setNotice("");
    try {
      const out = await addLink({ ...formReq, label });
      setLinksOpen(false);
      setForm({ fromId: "", fromField: "", toId: "", label: "" });
      setMade(out.id);
      onChanged?.(`Linked. ${linkSentence(formFrom.name, formTo.name, label)}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not add the link.");
    } finally {
      setBusy("");
    }
  }

  /* ---------- the edge card ---------- */

  function closeCard(restore = false) {
    setCard(null);
    setCardMode("view");
    if (restore) (cardOpener.current ?? canvasRef.current)?.focus({ preventScroll: true });
  }
  /** Open the card on a line, at its middle, and bring it into view. */
  function openCardFor(edgeId: string) {
    const path = wrapRef.current?.querySelector(
      `.react-flow__edge[data-id="${CSS.escape(edgeId)}"] path.react-flow__edge-path`,
    ) as SVGPathElement | null;
    let at = { x: 0, y: 0 };
    if (path) {
      const p = path.getPointAtLength(path.getTotalLength() / 2);
      at = { x: p.x, y: p.y };
    }
    dismiss();
    cardOpener.current = wrapRef.current?.querySelector(".mg-tools button") ?? null;
    setCard({ edge: edgeId, at });
    setCardMode("view");
    if (rf.current && path) {
      const el = canvasRef.current!;
      const sx = at.x * vp.zoom + vp.x;
      const sy = at.y * vp.zoom + vp.y;
      if (sx < 40 || sy < 40 || sx > el.clientWidth - 340 || sy > el.clientHeight - 220)
        void rf.current.setCenter(at.x + 120, at.y + 60, { zoom: vp.zoom, duration: motion() });
    }
  }
  const cardEdge = card ? base.edges.find((e) => e.id === card.edge) : undefined;
  const cardPair = cardEdge?.data?.pair;

  async function removeCardLink() {
    if (!cardPair?.id || busy) return;
    setBusy("rm");
    try {
      await removeLink(cardPair.id);
      closeCard();
      onChanged?.("Link removed. Both sources stay.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not remove the link.");
    } finally {
      setBusy("");
    }
  }
  async function saveChange(e: FormEvent) {
    e.preventDefault();
    const link = cardPair?.id ? listLinks.find((l) => l.id === cardPair.id) : undefined;
    if (!link || !cardPair || busy) return;
    const field = change.field || link.field;
    const label = change.label.trim() || "belongs to";
    if (field === link.field && label === (link.label || "belongs to")) {
      closeCard(true);
      return;
    }
    setBusy("change");
    try {
      // There is no edit call, so a change is a new link plus removing the
      // old one. A new field: add first, so a failure leaves the old link.
      // Same field, new meaning: remove first, and put the old one back if
      // the new one is refused.
      const req = { fromId: bare(link.from), fromField: field, toId: bare(link.to), toField: link.toField ?? "" };
      let out: LinkEdge | null = null;
      if (field === link.field) {
        await removeLink(link.id!);
        try {
          out = await addLink({ ...req, label });
        } catch (err) {
          await addLink({ ...req, label: link.label || "belongs to" }).then(
            () => onChanged?.("The original link was restored."),
            () => { onChanged?.("The link could not be restored."); throw new Error("The original link could not be restored. Reconnect the fields."); },
          );
          closeCard();
          throw err;
        }
      } else {
        if (isLinked(edgeList, req)) throw new Error("These fields are already linked.");
        out = await addLink({ ...req, label });
        try {
          await removeLink(link.id!);
        } catch (err) {
          await removeLink(out.id).catch(() => onChanged?.("Check both links before trying again."));
          throw err;
        }
      }
      if (out) setMade(out.id);
      closeCard();
      onChanged?.(`Link changed. ${linkSentence(cardPair.from, cardPair.to, label)}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not change the link.");
    } finally {
      setBusy("");
    }
  }

  const edges = base.edges.map((e) => {
    const link = e.data!.link;
    const isMade = (!!made && link === made) || (!!fresh && link === fresh);
    const isCard = !!card && card.edge === e.id;
    const on =
      isMade ||
      isCard ||
      e.id === hoverEdge ||
      (!!hovered && (e.source === hovered || e.target === hovered));
    const kind = e.data!.kind;
    const pick = !!e.data!.pair;
    return {
      ...e,
      className:
        `mg-edge ${kind}${on ? " on" : ""}${pick ? " pick" : ""}${isMade ? " made" : ""}${isCard ? " picked" : ""}` +
        `${(hovered || hoverEdge || card || drag) && !on ? " dim" : ""}`,
      animated: kind === "writes",
      // A label only for the line under the pointer or a link just made, so
      // labels never pile up.
      label: (e.id === hoverEdge || isMade) && !isCard ? (e.data!.pair?.label || e.data!.label) : undefined,
      ariaLabel: e.data!.pair ? pairName(e.data!.pair.from, e.data!.pair.to) : e.data!.label,
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 6,
      markerEnd:
        kind === "used" || kind === "links"
          ? { type: MarkerType.ArrowClosed, width: 14, height: 14 }
          : undefined,
      zIndex: on ? 1 : 0,
    };
  });

  const selObj = selected.startsWith("obj:")
    ? objectsById.get(selected.slice(4))
    : selected.startsWith("list/")
      ? objectsById.get(selected)
      : undefined;
  const selApp = selected.startsWith("app:")
    ? data.apps.find((a) => a.id === selected.slice(4))
    : undefined;
  const labels = useMemo(() => appLabels(data.apps), [data.apps]);
  const kindWord = (o: MapObject) =>
    o.kind === "object"
      ? "Shared map object"
      : o.kind === "list"
        ? `Source, ${PROVIDERS[o.provider ?? ""] ?? "connected list"}`
        : `Table in ${labels.get(o.app ?? "") ?? "an app"}`;
  // The link picker shows only links whose line is on the map now.
  const shownLinks = data.links.filter((l) => edgeByLink.has(linkKey(l)));
  const hiddenLinks = data.links.length - shownLinks.length;

  // Where a card opens on screen, from its point in map units.
  const toScreen = (p: { x: number; y: number }) => ({ x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y });
  const place = (p: { x: number; y: number }, w = 320, h = 230) => {
    const el = canvasRef.current;
    const W = el?.clientWidth ?? 800;
    const H = el?.clientHeight ?? 600;
    const top = Math.max(12, Math.min(p.y + 14, H - h - 12));
    return {
      left: Math.max(12, Math.min(p.x + 14, W - w - 12)),
      top,
      maxHeight: H - top - 12,
    };
  };
  const node = base.nodes.find((n) => n.id === selected);
  const connection = data.sources.find((s) => "src:" + s.kind === selected);
  const dataset = selObj?.kind === "list" ? dsById.get(bare(selObj.id)) : undefined;
  const shownFields = ((node?.data.rows as Row[] | undefined) ?? [])
    .slice(selObj?.kind === "list" ? 0 : 1).map((f) => f.name);
  const point = toScreen(node?.position ?? {x: 0, y: 0});
  const leftSide = point.x + SOURCE_W * vp.zoom + 356 > (canvasRef.current?.clientWidth ?? 0) && point.x > 356;
  const anchor = {
    ...place({ x: point.x + (leftSide ? -368 : SOURCE_W * vp.zoom), y: point.y - 16 }, 340, 430),
    transformOrigin: leftSide ? "right top" : "left top",
  };
  const fromList = cardPair?.id ? listLinks.find((l) => l.id === cardPair.id) : undefined;
  const fromDs = fromList ? dsById.get(bare(fromList.from)) : undefined;
  const toDs = fromList ? dsById.get(bare(fromList.to)) : undefined;

  return (
    <div className="mg-editor" ref={wrapRef} onKeyDown={onKeyDown}>
      <div
        className={"mg" + (editable ? " is-editing" : "") + (drag ? " is-linking" : "")}
        ref={canvasRef}
        tabIndex={-1}
      >
        <ReactFlow
          nodes={flowNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onInit={(inst) => {
            rf.current = inst as unknown as ReactFlowInstance;
            fittedFor.current = `${showClosed}`;
            fitTop(rf.current);
            setReady(true);
          }}
          onMove={(_, v) => setVp(v)}
          forceColorMode={dark ? "dark" : "light"}
          minZoom={MIN_ZOOM}
          maxZoom={1.6}
          snapToGrid
          snapGrid={[16, 16]}
          disableKeyboardA11y
          deleteKeyCode={null}
          panOnScroll
          nodesDraggable={editable}
          nodesConnectable={editable}
          nodesFocusable
          elementsSelectable
          edgesFocusable={false}
          connectionRadius={36}
          connectionLineComponent={LinkLine}
          isValidConnection={(c) =>
            !!c.source &&
            !!c.target &&
            c.source !== c.target &&
            objectsById.get(c.target)?.kind === "list" &&
            c.targetHandle === "t:" + keyOf(c.target)
          }
          proOptions={{ hideAttribution: true }}
          onNodeMouseEnter={(_, n) => n.type !== "zone" && n.type !== "lane" && n.type !== "add" && setHovered(n.id)}
          onNodeMouseLeave={() => setHovered("")}
          onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
          onEdgeMouseLeave={() => setHoverEdge("")}
          onNodeDragStart={() => {
            dismiss();
            movingRef.current = true;
          }}
          onNodeDragStop={onNodeDragStop}
          onConnectStart={startConnect}
          onConnectEnd={endConnect}
          onPaneClick={dismiss}
          onEdgeClick={(ev, e) => {
            const pair = (e.data as RouteData | undefined)?.pair;
            if (!pair || !rf.current) return;
            dismiss();
            cardOpener.current = null;
            setCard({ edge: e.id, at: rf.current.screenToFlowPosition({ x: ev.clientX, y: ev.clientY }) });
            setCardMode("view");
            setPending(null);
          }}
          onNodeClick={(_, n) => {
            if (n.type === "zone" || n.type === "lane") return;
            openNode(n.id);
          }}
        >
          <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
          <Controls showInteractive={false} showFitView={false} position="bottom-left">
            <button
              type="button"
              className="react-flow__controls-button"
              aria-label="Fit view"
              title="Fit view"
              onClick={() => { dismiss(); fitTop(rf.current, motion()); }}
            >
              <Maximize2 size={12} aria-hidden="true" />
            </button>
          </Controls>
          <Panel position="bottom-right" className="mg-tools">
            <button type="button" className="mg-btn" aria-expanded={linksOpen} onClick={() => { dismiss(); setLinksOpen(!linksOpen); }}>
              <Link2 size={14} /> Links ({shownLinks.length})
            </button>
            {editable && <button type="button" className="mg-btn" title="Reset saved positions for this workspace" disabled={!!busy} onClick={arrange}>
              <LayoutGrid size={14} /> Auto-layout
            </button>}
            {base.closed > 0 && (
              <button
                type="button"
                className="mg-btn"
                aria-pressed={showClosed}
                onClick={() => {
                  const next = !showClosed;
                  setShowClosed(next);
                  dismiss();
                  try {
                    localStorage.setItem("untl-map-closed", next ? "show" : "hide");
                  } catch {
                    // The choice lasts for this visit only.
                  }
                }}
              >
                {showClosed ? "Hide closed apps" : `Show ${plural(base.closed, "closed app")}`}
              </button>
            )}
          </Panel>
          {editable && !drag && !pending && !selected && listLinks.length === 0 && listObjects.length >= 2 && (
            <Panel position="bottom-center" className="mg-hint" role="note">
              <svg width="58" height="22" viewBox="0 0 58 22" aria-hidden="true">
                <rect x="1" y="4" width="16" height="14" rx="3" className="mg-hint-card" />
                <rect x="41" y="4" width="16" height="14" rx="3" className="mg-hint-card" />
                <circle cx="17" cy="11" r="2.5" className="mg-hint-dot" />
                <path d="M 20 11 C 28 11, 32 11, 39 11" className="mg-hint-line" />
                <circle cx="41" cy="11" r="2.5" className="mg-hint-dot" />
              </svg>
              Drag from a field to another field to link them.
            </Panel>
          )}
          {editable && !drag && !selected && listObjects.length < 2 && !!onAdd && (
            <Panel position="bottom-center" className="mg-hint" role="note">
              {listObjects.length === 0
                ? "No sources yet. Add one, such as a CSV of customers, to see its fields here."
                : "Add a second source, then drag a field onto its key to link them."}
            </Panel>
          )}
        </ReactFlow>

        {drag && pointer && (
          <div className="mg-preview-pill" style={{ left: pointer.x + 14, top: pointer.y + 14 }} role="status">
            {dragReq
              ? dragPreview
                ? dragPreview.error ??
                  `${linkSentence(objectsById.get(drag.nodeId)!.name, objectsById.get(dropTarget)!.name)}. ${dragPreview.line ?? ""}`
                : "Checking matches…"
              : dropTarget && dropTarget !== drag.nodeId
                ? "Drop on a source with a key"
                : `Link ${drag.handleId.slice(2)} to another source`}
          </div>
        )}

        {pending && (
          <div
            className="mg-pop"
            role="dialog"
            aria-label="Confirm the link"
            style={place(toScreen(pending.at), 320, 350)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setPending(null);
              }
            }}
          >
            <p className="mg-pop-title">{linkSentence(pending.from, pending.to, pending.label)}</p>
            <label className="mg-field">
              <span>{pending.from} field pointing to {pending.to}.{pending.req.toField}</span>
              <select value={pending.req.fromField} disabled={!!busy}
                onChange={(e) => setPending({ ...pending, req: { ...pending.req, fromField: e.target.value } })}>
                {objectsById.get(pending.fromNode)?.fields.map((f) =>
                  <option key={f.name} value={f.name}>{f.name} ({f.unique ? "one to one" : "many to one"})</option>
                )}
              </select>
            </label>
            <label className="mg-field">
              <span>Relationship</span>
              <select autoFocus disabled={!!busy} value={pending.label} onChange={(e) => setPending({...pending, label: e.target.value})}>
                {["belongs to", "references", "is managed by", "is assigned to"].map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            <p className="mg-quiet" aria-live="polite">
              {isLinked(edgeList, pending.req)
                ? "These two fields are linked already."
                : pendingPreview?.error ?? (pendingPreview?.line
                  ? `${pendingPreview.line}. Records without a match stay unlinked.`
                  : "Checking matches…")}
            </p>
            <div className="mg-pop-btns">
              <button type="button" className="mg-btn" onClick={() => setPending(null)} disabled={busy === "link"}>
                Cancel
              </button>
              {!isLinked(edgeList, pending.req) && (
                <button
                  type="button"
                  className="mg-btn primary"
                  onClick={() => void confirmPending()}
                  disabled={busy === "link" || !!pendingPreview?.error || !pendingPreview?.line}
                >
                  {busy === "link" ? "Linking…" : "Link"}
                </button>
              )}
            </div>
          </div>
        )}

        {card && cardPair && (
          <div
            className="mg-pop mg-edgecard"
            role="dialog"
            aria-label={pairName(cardPair.from, cardPair.to)}
            style={place(toScreen(card.at), 320, cardMode === "change" ? 356 : 260)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                closeCard(true);
              }
            }}
          >
            <button
              type="button"
              className="mg-icon mg-pop-close"
              autoFocus={cardMode === "view"}
              aria-label="Close"
              onClick={() => closeCard(true)}
            >
              <X size={14} />
            </button>
            <p className="mg-pop-title">{linkSentence(cardPair.from, cardPair.to, cardPair.label)}</p>
            <p className="mg-pop-pair">
              <code>
                {cardPair.from}.{cardPair.field}
              </code>
              <span>
                <ArrowRight size={12} aria-label="points to" />
                <code>
                  {cardPair.to}.{cardPair.toField}
                </code>
              </span>
            </p>
            {cardPair.id ? (
              <>
                {fromDs && toDs && fromList && cardMode === "view" && (
                  <p className="mg-quiet">
                    {matchLine(fromDs, fromList.field, toDs, fromList.toField ?? "")}
                  </p>
                )}
                {!editable ? null : cardMode === "view" ? (
                  <div className="mg-pop-btns">
                    <button
                      type="button"
                      className="mg-btn"
                      onClick={() => {
                        setChange({ field: fromList?.field ?? "", label: cardPair.label ?? "" });
                        setCardMode("change");
                      }}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      Change
                    </button>
                    <button type="button" className="mg-btn" onClick={() => setCardMode("remove")}>
                      Remove
                    </button>
                  </div>
                ) : cardMode === "remove" ? (
                  <div className="mg-pop-ask">
                    <p>
                      Remove this link? Apps stop knowing which {oneOf(cardPair.to)} each{" "}
                      {oneOf(cardPair.from)} belongs to. Both sources stay.
                    </p>
                    <div className="mg-pop-btns">
                      <button type="button" className="mg-btn" autoFocus onClick={() => setCardMode("view")} disabled={busy === "rm"}>
                        Keep
                      </button>
                      <button type="button" className="mg-btn danger" onClick={() => void removeCardLink()} disabled={busy === "rm"}>
                        {busy === "rm" ? "Removing…" : "Remove link"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <form className="mg-pop-form" onSubmit={saveChange}>
                    <label className="mg-field">
                      <span>Field in {cardPair.from}</span>
                      <select
                        autoFocus
                        value={change.field}
                        onChange={(e) => setChange((c) => ({ ...c, field: e.target.value }))}
                      >
                        {(fromDs?.fields ?? [cardPair.field]).map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="mg-field">
                      <span>
                        What it means <small>Each {oneOf(cardPair.from)} … one {oneOf(cardPair.to)}</small>
                      </span>
                      <input
                        value={change.label}
                        maxLength={256}
                        placeholder="belongs to"
                        onChange={(e) => setChange((c) => ({ ...c, label: e.target.value }))}
                      />
                    </label>
                    <div className="mg-pop-btns">
                      <button type="button" className="mg-btn" onClick={() => setCardMode("view")} disabled={busy === "change"}>
                        Cancel
                      </button>
                      <button type="submit" className="mg-btn primary" disabled={busy === "change"}>
                        {busy === "change" ? "Saving…" : "Save link"}
                      </button>
                    </div>
                  </form>
                )}
              </>
            ) : (
              <p className="mg-quiet">
                Set in the app file of {cardPair.app ?? "its app"}. Change it in Studio.
              </p>
            )}
          </div>
        )}
        {notice && (
          <div className="mg-notice" role="status">
            {notice}
            <button className="mg-icon" aria-label="Dismiss message" onClick={() => setNotice("")}><X size={14} /></button>
          </div>
        )}

        {node && (
          <section key={selected} role="dialog" className="mg-pop mg-inspector" style={anchor}
            aria-label={selObj?.name ?? selApp?.title ?? connection?.name}>
            <button type="button" className="mg-icon mg-pop-close" autoFocus aria-label="Close card" onClick={dismiss}><X size={16} /></button>
            {selObj ? copying && dataset ? (
              <MapFields source={dataset} onCancel={() => setCopying(false)}
                onCreated={(id) => {
                  dismiss();
                  onCreated(id);
                  onChanged?.("New list saved. The original is unchanged.");
                }} />
            ) : (
              <>
                <span className="mg-eyebrow">{kindWord(selObj)}</span>
                {renameDraft === null ? (
                  <div className="mg-inline">
                    <h3>{selObj.name}</h3>
                    {editable && selObj.kind === "list" &&
                      <button className="mg-icon" aria-label="Rename" onClick={() => setRenameDraft(selObj.name)}><Pencil size={14}/></button>}
                  </div>
                ) : (
                  <form className="mg-inline" onSubmit={(e) => {
                    e.preventDefault();
                    if (renameDraft.trim() && !busy) void saveRename(selObj.id, renameDraft.trim());
                  }}>
                    <input aria-label="Name" autoFocus required maxLength={80} value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)} />
                    <button type="button" className="mg-icon" aria-label="Cancel rename" disabled={!!busy} onClick={() => setRenameDraft(null)}><X size={14}/></button>
                    <button className="mg-btn primary" disabled={!renameDraft.trim() || !!busy}>{busy === "rename" ? "Saving…" : "Save name"}</button>
                  </form>
                )}
                <div className="mg-inline">
                  <button className="mg-btn primary" onClick={() => onInspect(selObj.id, true)}>
                    {typeof selObj.records === "number" ? plural(selObj.records, "record") : "View records"} <ArrowRight size={14}/>
                  </button>
                  <button className="mg-btn" onClick={() => onInspect(selObj.id, false)}>Apps &amp; access</button>
                </div>
                <div className="mg-field-head">
                  <strong>{plural(selObj.fields.length, "field")}</strong>
                  <small>Show on card</small>
                </div>
                <ul className="mg-properties">
                  {selObj.fields.map((f) => {
                    const visible = shownFields.includes(f.name);
                    return (
                      <li key={f.name}>
                        <code>{f.name}</code>
                        <small>{f.unique ? "Key" : f.type === "field" ? "" : f.type}</small>
                        <button className="mg-icon" aria-pressed={visible}
                          disabled={visible && (f.unique || (selObj.kind === "list" && shownFields.length === 1))}
                          aria-label={(visible ? "Hide " : "Show ") + f.name + " on card"}
                          onClick={() => setVisibleFields({ ...visibleFields, [selObj.id]: visible ?
                            shownFields.filter((name) => name !== f.name) : [...shownFields, f.name] })}>
                          {visible ? <Eye size={15}/> : <EyeOff size={15}/>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {editable && selObj.kind === "list" ? (
                  <div className="mg-inline">
                    <button type="button" className="mg-btn" onClick={() => onLink(selObj.id)}><Link2 size={14}/> Link source</button>
                    {dataset && ["csv", "json"].includes(dataset.provider) &&
                      <button type="button" className="mg-btn" onClick={() => setCopying(true)}>Edit fields in copy</button>}
                  </div>
                ) : <p className="mg-quiet">{editable ? "The app file defines the name and fields." : "Only owners and builders can edit this map."}</p>}
              </>
            ) : selApp ? (
              <>
                <span className="mg-eyebrow">{statusText(selApp)}</span>
                <h3>{labels.get(selApp.id)}</h3>
                <p className="mg-quiet">{plural(selApp.objects.length, "table")}, {plural(selApp.reads.length, "source")}</p>
                {(selApp.appId || selApp.status === "draft") && (
                  <button type="button" className="mg-btn primary" onClick={() => selApp.appId ? onOpenApp(selApp.appId) : onOpenDraft?.(selApp.id)}>
                    {selApp.appId ? "Open app" : "Open draft"} <ArrowRight size={13} />
                  </button>
                )}
              </>
            ) : connection && (
              <>
                <span className="mg-eyebrow">Connection</span>
                <h3>{connection.name}</h3>
                <p>{connection.label || connection.status}</p>
                <p className="mg-quiet">Used by {plural(connection.usedBy.length, "app")}</p>
              </>
            )}
          </section>
        )}

        {linksOpen && (
          <div className="mg-pop mg-link-picker" role="dialog" aria-label="Map links">
            <button className="mg-icon mg-pop-close" autoFocus aria-label="Close links" onClick={dismiss}><X size={16}/></button>
        <section className="mg-panel-sec" aria-labelledby="mg-links-title">
          <h3 id="mg-links-title">
            Links <span className="mg-count">{shownLinks.length}</span>
          </h3>
          {shownLinks.length === 0 ? (
            <p className="mg-quiet">
              {editable
                ? listObjects.length >= 2
                  ? "No links yet. Drag from a field on one source onto the key of another."
                  : "No links yet. Links join two sources, so add a second one first."
                : "No links yet."}
            </p>
          ) : (
            <ul className="mg-links">
              {shownLinks.map((l) => {
                const from = objectsById.get(l.from);
                const to = objectsById.get(l.to);
                const edge = edgeByLink.get(linkKey(l))!;
                const isList = l.kind === "list";
                const where = isList ? "" : labels.get(from?.app ?? "");
                const on = card?.edge === edge.id || (!!made && l.id === made);
                return (
                  <li key={linkKey(l)} className={on ? "on" : ""}>
                    <button
                      type="button"
                      className="mg-link-row"
                      aria-pressed={card?.edge === edge.id}
                      onClick={() => openCardFor(edge.id)}
                      onMouseEnter={() => setHoverEdge(edge.id)}
                      onMouseLeave={() => setHoverEdge("")}
                    >
                      <span className="mg-link-name">{pairName(from?.name ?? l.from, to?.name ?? l.to)}</span>
                      <small>
                        by {human(l.field)}
                        {where ? `, in ${where}` : isList ? ", between two sources" : ""}
                      </small>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {hiddenLinks > 0 && (
            <p className="mg-quiet">{plural(hiddenLinks, "more link")} in closed apps.</p>
          )}
        </section>

        {editable && listObjects.length >= 2 && (
          <details className="mg-panel-sec mg-keylink">
            <summary>Add a link</summary>
            <form className="mg-mapform" onSubmit={addMapping}>
              <label className="mg-field">
                <span>Records in</span>
                <select
                  value={form.fromId}
                  onChange={(e) => setForm((f) => ({ ...f, fromId: e.target.value, fromField: "" }))}
                >
                  <option value="">Choose a source</option>
                  {listObjects.map((o) => (
                    <option key={o.id} value={bare(o.id)}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="mg-field">
                <span>use the field</span>
                <select
                  value={form.fromField}
                  disabled={!formFrom}
                  onChange={(e) => setForm((f) => ({ ...f, fromField: e.target.value }))}
                >
                  <option value="">Choose a field</option>
                  {formFrom?.fields.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label className="mg-field">
                <span>to point to one record in</span>
                <select value={form.toId} onChange={(e) => setForm((f) => ({ ...f, toId: e.target.value }))}>
                  <option value="">Choose a source</option>
                  {listObjects
                    .filter((o) => bare(o.id) !== form.fromId)
                    .map((o) => {
                      const key = o.fields.find((f) => f.unique)?.name;
                      return (
                        <option key={o.id} value={bare(o.id)} disabled={!key}>
                          {o.name}
                          {key ? "" : " (no key)"}
                        </option>
                      );
                    })}
                </select>
              </label>
              <label className="mg-field">
                <span>Relationship</span>
                <input value={form.label} placeholder="belongs to" maxLength={256} onChange={(e) => setForm({...form, label:e.target.value})} />
              </label>
              <p className="mg-preview" aria-live="polite">
                {formReq && formFrom && formTo
                  ? `${linkSentence(formFrom.name, formTo.name, form.label)}. ${
                      formPreview ? (formPreview.error ?? formPreview.line ?? "Checking matches…") : "Checking matches…"
                    }`
                  : "Choose a field and the source it points to."}
              </p>
              {formReq && isLinked(edgeList, formReq) && (
                <p className="mg-warn">This link already exists.</p>
              )}
              <button
                type="submit"
                className="mg-btn primary"
                disabled={!formReq || !!busy || (!!formReq && isLinked(edgeList, formReq))}
              >
                {busy === "mapping" ? "Linking…" : "Link"}
              </button>
            </form>
          </details>
        )}
          </div>
        )}
      </div>
    </div>
  );

  async function saveRename(id: string, name: string) {
    setBusy("rename");
    setNotice("");
    try {
      await api("/api/map/rename", { id, name });
      setRenameDraft(null);
      onChanged?.(`Renamed to ${name}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not rename this object.");
    } finally {
      setBusy("");
    }
  }
}
