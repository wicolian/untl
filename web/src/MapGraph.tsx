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
  Position,
  ReactFlow,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type OnConnectEnd,
  type OnConnectStartParams,
} from "@xyflow/react";
import {
  AppWindow,
  ArrowRight,
  Boxes,
  KeyRound,
  Link2,
  List,
  Pencil,
  Plug,
  Radio,
  Table2,
  Trash,
  Zap,
} from "lucide-react";
import { api } from "./api";
import { addLink, isLinked, matchLine, removeLink } from "./links";
import type { ContextData, Edge as LinkEdge } from "./v2types";
import type { BusinessMapData } from "./BusinessMap";

type MapObject = BusinessMapData["objects"][number];
type MapApp = BusinessMapData["apps"][number];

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

type Row = { name: string; key?: boolean; link?: string; required?: boolean };
type ObjectData = {
  name: string;
  members: MapObject[];
  /** The app that keeps this table, or "" for a shared map object. */
  app: string;
  /** Set on a map object: one set of records the listed apps share. */
  shared?: { apps: number; waiting: number };
  /** Other places with a table or list of the same name: separate records. */
  also: string[];
  rows: Row[];
  more: number;
  total: number;
  /** True when the viewer may edit the map (owner or builder). */
  editable?: boolean;
};
type SourceData = {
  name: string;
  sub: string;
  kind: "connection" | "list";
  missing: boolean;
  /** Fields of a connected list, so the owner can drag from one to another. */
  rows?: Row[];
  more?: number;
  editable?: boolean;
  /** Set on connected lists: opens the link dialog for this list. */
  onLink?: () => void;
};
type ActionData = { id: string; name: string; kind: string; write: boolean; source?: string };
type AppData = { app: MapApp; actions: ActionData[]; reads: string[] };
type ZoneData = { step: string; title: string; sub: string };

const ROW = 26;
const HEAD = 52;
const APP_HEAD = 56;
const PAD = 8;
const ALSO_H = 40;
const SOURCE_W = 200;
const SOURCE_H = 56;
const OBJECT_W = 188;
const APP_W = 196;
const ZONE_GAP = 52;
const OBJ_GAP = 44;
const GAP = 28;
const ZONE_Y = -84;
const BAND = -30;
const LIST_ROWS = 5;

function objectHeight(d: ObjectData) {
  return 2 + HEAD + d.rows.length * ROW + (d.more ? ROW : 0) + (d.also.length ? ALSO_H : 0) + PAD;
}
function sourceHeight(d: SourceData) {
  const rows = d.rows?.length ?? 0;
  if (!rows) return SOURCE_H;
  return SOURCE_H + rows * ROW + (d.more ? ROW : 0) + PAD;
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
        <strong>{data.name}</strong>
        <small>{data.sub}</small>
      </span>
      {data.onLink && (
        <button
          type="button"
          className="mg-linkbtn nodrag nopan"
          aria-label={`Link ${data.name} to another list`}
          title="Link to another list"
          onClick={(e) => {
            e.stopPropagation();
            data.onLink!();
          }}
        >
          <Link2 size={14} />
        </button>
      )}
    </>
  );
  return (
    <div
      className={
        "mg-node mg-source" +
        (data.missing ? " missing" : "") +
        (hasRows ? " has-rows" : "")
      }
    >
      {hasRows ? <div className="mg-shead">{head}</div> : head}
      {hasRows && (
        <ul>
          {data.rows!.map((r) => (
            <li key={r.name}>
              {r.key ? <KeyRound size={12} className="mg-key" /> : <i />}
              {r.key && (
                <Handle
                  type="target"
                  position={Position.Left}
                  id={"t:" + r.name}
                  isConnectable={!!data.editable}
                />
              )}
              <code>{r.name}</code>
              <Handle
                type="source"
                position={Position.Right}
                id={"f:" + r.name}
                isConnectable={!!data.editable}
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
  return (
    <div className={"mg-node mg-object" + (data.shared ? " shared" : "")}>
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
      <div className="mg-head">
        <span className="mg-glyph">
          {data.shared ? <Boxes size={14} /> : <Table2 size={14} />}
        </span>
        <span className="mg-text">
          <strong>{data.name}</strong>
          <span className="mg-sub">
            <small title={plural(data.total, "field")}>
              {data.shared
                ? data.shared.apps
                  ? "Shared, in " + plural(data.shared.apps, "app")
                  : "Shared, no app yet"
                : data.app
                  ? "in " + data.app
                  : plural(data.total, "field")}
            </small>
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
            {r.link && <small>{r.link}</small>}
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
      {data.also.length > 0 && (
        <div className="mg-more mg-also" title="A separate table or list with the same name. Not the same records.">
          Same name in {data.also.join(", ")}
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
          <strong>{app.title}</strong>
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

const nodeTypes = {
  source: SourceNode,
  object: ObjectNode,
  app: AppNode,
  zone: ZoneNode,
};

type Kind = "reads" | "links" | "used" | "writes";

/** Turn the map into positioned nodes and typed edges. Same input, same layout. */
function layout(data: BusinessMapData, saved: Record<string, { x: number; y: number }>) {
  const lists = data.objects.filter((o) => o.kind === "list");
  // App tables and map objects share the objects column. A map object is one
  // card however many apps use it.
  const tables = data.objects.filter((o) => o.kind === "table" || o.kind === "object");
  const appOf = new Map(data.apps.map((a) => [a.id, a]));

  // One object per app table. Two apps with a table of the same name keep
  // two separate copies today, so they are two cards, never one merged card.
  const groups = new Map<string, MapObject[]>();
  for (const t of tables) groups.set(t.id, [t]);
  const placeOf = (o: MapObject) =>
    o.kind === "list"
      ? `${o.name} list`
      : o.kind === "object"
        ? "the shared map"
        : (appOf.get(o.app ?? "")?.title ?? "another app");
  // Apps that use a map object: bound when launched, or declared in a draft.
  const usersOf = (o: MapObject) => {
    const ids = new Set((o.usedBy ?? []).map((u) => u.app));
    for (const a of data.apps) if ((a.uses ?? []).some((u) => u.object === o.id)) ids.add(a.id);
    return [...ids].filter((id) => appOf.has(id));
  };
  const groupOf = new Map<string, string>();
  for (const [key, members] of groups)
    for (const m of members) groupOf.set(m.id, key);
  const targets = new Map<string, Set<string>>();
  for (const [key, members] of groups) {
    const set = new Set<string>();
    for (const m of members)
      for (const f of m.fields)
        if (f.target) {
          const t = groupOf.get(f.target);
          if (t && t !== key) set.add(t);
        }
    targets.set(key, set);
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
  const maxDepth = Math.min(
    2,
    Math.max(0, ...[...groups.keys()].map((k) => depth(k))),
  );

  const objectData = new Map<string, ObjectData>();
  for (const [key, members] of groups) {
    const seen = new Map<string, Row>();
    for (const m of members)
      for (const f of m.fields)
        if (!seen.has(f.name))
          seen.set(f.name, {
            name: f.name,
            link: f.target ? (groupOf.get(f.target) ?? undefined) : undefined,
            required: f.required,
            key: f.unique,
          });
    const all = [...seen.values()];
    const rank = (r: Row) => (r.link ? 0 : r.key ? 1 : r.required ? 2 : 3);
    const sorted = [...all].sort((a, b) => rank(a) - rank(b));
    const rows: Row[] = [{ name: "id", key: true }, ...sorted.slice(0, 4)];
    const named = members[0];
    const base = baseName(named.name);
    objectData.set(key, {
      name: named.name,
      members,
      app: appOf.get(named.app ?? "")?.title ?? "",
      shared:
        named.kind === "object"
          ? {
              apps: usersOf(named).length,
              waiting: (named.usedBy ?? []).filter((u) => u.open && u.granted === false && u.mode === "none")
                .length,
            }
          : undefined,
      also: [
        ...new Set(
          data.objects
            .filter((o) => o.id !== named.id && baseName(o.name) === base)
            .map(placeOf),
        ),
      ],
      rows: rows.map((r) =>
        r.link
          ? { ...r, link: objectNameOf(r.link) }
          : r,
      ),
      more: Math.max(0, sorted.length - 4),
      total: all.length + 1,
    });
  }
  function objectNameOf(key: string) {
    return groups.get(key)?.[0]?.name ?? key;
  }

  const sources = data.sources.filter(
    (s) => s.status === "connected" || s.usedBy.length > 0,
  );
  const appData = data.apps.map<AppData>((app) => ({
    app,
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

  // Columns: sources, one to three object columns by link depth, apps.
  // Every column starts at the top, so cards never stagger or overlap.
  const objCols = maxDepth + 1;
  const appCol = objCols + 1;
  const colX: number[] = [0];
  const colW: number[] = [SOURCE_W];
  for (let i = 0; i < objCols; i++) {
    colX.push(SOURCE_W + ZONE_GAP + i * (OBJECT_W + OBJ_GAP));
    colW.push(OBJECT_W);
  }
  colX.push(colX[objCols] + OBJECT_W + ZONE_GAP);
  colW.push(APP_W);

  type Card = { id: string; type: string; h: number; data: Record<string, unknown>; name: string };
  const columns: Card[][] = colX.map(() => []);
  for (const s of sources)
    columns[0].push({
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
  for (const l of lists) {
    const fields = l.fields
      .map((f) => ({ name: f.name, key: f.unique }))
      .sort((a, b) => Number(b.key) - Number(a.key));
    const shown = fields.slice(0, LIST_ROWS);
    const more = Math.max(0, fields.length - shown.length);
    const d: SourceData = {
      name: l.name,
      sub: `${PROVIDERS[l.provider ?? ""] ?? "List"}, ${plural(l.records ?? 0, "record")}`,
      kind: "list",
      missing: false,
      rows: shown,
      more,
    };
    columns[0].push({ id: l.id, type: "source", h: sourceHeight(d), data: d, name: l.name });
  }
  const order = (k: string) => `${baseName(groups.get(k)![0].name)} ${objectData.get(k)!.app}`;
  for (const key of [...groups.keys()].sort((a, b) => order(a).localeCompare(order(b)))) {
    const d = objectData.get(key)!;
    const col = 1 + (maxDepth - Math.min(maxDepth, depth(key)));
    columns[col].push({ id: "obj:" + key, type: "object", h: objectHeight(d), data: d, name: d.name });
  }
  for (const d of appData)
    columns[appCol].push({ id: "app:" + d.app.id, type: "app", h: appHeight(d), data: d, name: "" });

  // Edges, each with its kind, a name to show on hover, and its two handles.
  // `link` is the id of an owner-made link between two lists; the owner can
  // choose that line to see or remove it.
  type Raw = { kind: Kind; source: string; target: string; label: string; sh: string; th: string; link?: string };
  const raw: Raw[] = [];
  const add = (kind: Kind, source: string, target: string, label: string, sh = "out", th = "in", link?: string) => {
    if (!raw.some((e) => e.kind === kind && e.source === source && e.target === target && e.sh === sh && e.link === link))
      raw.push({ kind, source, target, label, sh, th, link });
  };
  // A list feeds only the apps that were launched with it, never a table
  // that merely has the same name.
  for (const l of lists)
    for (const r of l.readBy ?? [])
      if (appOf.has(r.app)) add("reads", l.id, "app:" + r.app, "reads " + r.fields.join(", "));
  for (const d of appData)
    for (const a of d.actions)
      if (a.kind === "feed" && a.source && sources.some((s) => s.kind === a.source))
        add("reads", "src:" + a.source, "app:" + d.app.id, a.name);
  for (const [key, members] of groups) {
    for (const m of members)
      for (const f of m.fields)
        if (f.target) {
          const t = groupOf.get(f.target);
          if (t && t !== key) add("links", "obj:" + key, "obj:" + t, f.name, "f:" + f.name);
        }
    for (const app of new Set(members.map((m) => m.app)))
      if (app && appOf.has(app))
        add("used", "obj:" + key, "app:" + app, "used by " + appOf.get(app)!.title);
    for (const m of members)
      if (m.kind === "object")
        for (const app of usersOf(m))
          add("used", "obj:" + key, "app:" + app, "used by " + appOf.get(app)!.title);
  }
  // Links the owner made between two connected lists: out of the right side
  // of one list card, into the right side of the other.
  const listName = new Map(lists.map((l) => [l.id, l.name]));
  for (const l of data.links)
    if (l.kind === "list" && l.id && listName.has(l.from) && listName.has(l.to))
      add(
        "links",
        l.from,
        l.to,
        `${l.field} → ${listName.get(l.to)}.${l.toField ?? ""}`,
        "out",
        "back",
        l.id,
      );
  for (const d of appData)
    for (const a of d.actions)
      if (a.write && a.source && sources.some((s) => s.kind === a.source))
        add("writes", "app:" + d.app.id, "src:" + a.source, a.name, "w:" + a.id, "back");

  // Order each column by where its neighbours sit (one barycentre pass), so
  // lines cross as little as possible. Ties keep name order.
  const rankOf = new Map<string, number>();
  const setRanks = (c: Card[]) => c.forEach((n, i) => rankOf.set(n.id, (i + 0.5) / c.length));
  const neighbours = (id: string) =>
    raw.flatMap((e) => (e.source === id ? [e.target] : e.target === id ? [e.source] : []));
  const sortBy = (c: Card[], fallback: (n: Card) => number) => {
    const score = new Map(
      c.map((n) => {
        const r = neighbours(n.id).filter((x) => rankOf.has(x)).map((x) => rankOf.get(x)!);
        return [n.id, r.length ? r.reduce((a, b) => a + b, 0) / r.length : fallback(n)];
      }),
    );
    c.sort((a, b) => score.get(a.id)! - score.get(b.id)! || a.name.localeCompare(b.name));
    setRanks(c);
  };
  columns[objCols].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.data as ObjectData).app.localeCompare((b.data as ObjectData).app),
  );
  setRanks(columns[objCols]);
  for (let c = objCols - 1; c >= 1; c--) sortBy(columns[c], () => 1);
  sortBy(columns[appCol], () => 1);
  sortBy(columns[0], () => 1);

  // Place cards top down with a fixed gap.
  type Box = { col: number; y: number; h: number };
  const box = new Map<string, Box>();
  const nodes: Node[] = [];
  const defaults: Record<string, { x: number; y: number }> = {};
  columns.forEach((c, i) => {
    let y = 0;
    for (const n of c) {
      box.set(n.id, { col: i, y, h: n.h });
      defaults[n.id] = { x: colX[i], y };
      nodes.push({
        id: n.id,
        type: n.type,
        position: { x: colX[i], y },
        data: n.data,
      });
      y += n.h + GAP;
    }
  });
  const zones: [number, ZoneData][] = [
    [0, { step: "1", title: "Sources", sub: "Connected lists are shared" }],
    [
      1,
      {
        step: "2",
        title: "Business objects",
        sub: data.objects.some((o) => o.kind === "object")
          ? "Shared objects and app tables"
          : "Tables each app keeps",
      },
    ],
    [appCol, { step: "3", title: "Apps and actions", sub: "Temporary. Built on the map." }],
  ];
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
    if (n.type !== "zone" && pos) {
      n.position = { x: pos.x, y: pos.y };
      moved.add(n.id);
    }
  }

  // Route every line through the gaps: vertical runs sit in the gutters
  // between columns, and a line crosses a column only through free space
  // between cards. So no line runs under a card.
  const handleY = (id: string, handle: string) => {
    const b = box.get(id)!;
    const n = nodes.find((x) => x.id === id)!;
    if (handle.startsWith("f:")) {
      const i = (n.data as ObjectData).rows.findIndex((r) => r.name === handle.slice(2));
      if (i >= 0) return b.y + 1 + HEAD + i * ROW + ROW / 2;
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
      top = c.y + c.h;
    }
    gaps.push([top, Infinity]);
    return gaps;
  };
  const gapsOf = colX.map((_, i) => free(i));
  type Plan = { e: Raw; sy: number; ty: number; bounds: number[]; picks: { key: string; pref: number; y: number }[] };
  const plans: Plan[] = raw.map((e) => {
    const s = box.get(e.source)!;
    const t = box.get(e.target)!;
    const exitRight = !e.sh.startsWith("w:");
    const enterLeft = e.th !== "back";
    const bs = s.col + (exitRight ? 1 : 0);
    const bt = t.col + (enterLeft ? 0 : 1);
    const bounds: number[] = [];
    if (bs <= bt) for (let b = bs; b <= bt; b++) bounds.push(b);
    else for (let b = bs; b >= bt; b--) bounds.push(b);
    const sy = handleY(e.source, e.sh);
    const ty = handleY(e.target, e.th);
    let cur = sy;
    const picks: Plan["picks"] = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const col = Math.min(bounds[k], bounds[k + 1]);
      let best = { key: "", pref: 0, y: 0, cost: Infinity };
      gapsOf[col].forEach(([lo, hi], gi) => {
        const y = hi === Infinity ? Math.max(cur, lo + 14) : Math.min(Math.max(cur, lo + 6), hi - 6);
        const cost = Math.abs(y - cur) + Math.abs(y - ty);
        if (cost < best.cost) best = { key: `${col}:${gi}`, pref: y, y, cost };
      });
      picks.push({ key: best.key, pref: best.pref, y: best.y });
      cur = best.y;
    }
    return { e, sy, ty, bounds, picks };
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
      free: moved.has(p.e.source) || moved.has(p.e.target),
      gutters: laneX.get(p) ?? [],
      channels: p.picks.map((k) => k.y),
    },
  }));
  return { nodes, edges, groups, defaults };
}

type RouteData = {
  kind: Kind;
  label: string;
  free?: boolean;
  gutters: number[];
  channels: number[];
  link?: string;
};
type MapEdge = Edge<RouteData, "route">;

/** An orthogonal line with round corners through the planned lanes. */
function routePath(pts: [number, number][], r = 8) {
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
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 8,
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
      interactionWidth={14}
    />
  );
}

const edgeTypes = { route: RouteEdge };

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
  const key = req ? `${req.fromId}|${req.fromField}|${req.toId}|${req.toField}` : "";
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

export default function MapGraph({
  data,
  onPick,
  onOpenApp,
  onOpenDraft,
  onLinkList,
  onOpenLink,
  onChanged,
  fresh,
  dark,
}: {
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  /** A draft has no launched app yet: open its project in Studio. */
  onOpenDraft?: (projectId: string) => void;
  /** Open the link dialog for a connected list (its map id, `list/...`). */
  onLinkList?: (listId: string) => void;
  /** The owner chose a link line between two lists. */
  onOpenLink?: (linkId: string, fromListId: string) => void;
  /** Reload the map after an edit and announce it. */
  onChanged?: (message: string) => void;
  /** A link just made: drawn highlighted, with its label. */
  fresh?: string;
  dark: boolean;
}) {
  const rf = useRef<{ getNodes: () => Node[] } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Who is looking: owner and builder edit the map, viewer reads it.
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ role?: string }>("/api/members")
      .then((r) => alive && setRole(r.role ?? "owner"))
      .catch(() => alive && setRole("owner"));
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
  }, [editable, loadCtx]);
  const [saved, setSaved] = useState<Record<string, { x: number; y: number }>>(
    () => data.layout ?? {},
  );
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [hovered, setHovered] = useState("");
  const [hoverEdge, setHoverEdge] = useState("");
  const [linkPick, setLinkPick] = useState("");
  const [confirmRm, setConfirmRm] = useState("");
  const [busy, setBusy] = useState("");
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ nodeId: string; handleId: string } | null>(null);
  const dragRef = useRef<{ nodeId: string; handleId: string } | null>(null);
  const [dropTarget, setDropTarget] = useState("");
  const dropRef = useRef("");
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [form, setForm] = useState({ fromId: "", fromField: "", toId: "", label: "" });

  const objectsById = useMemo(
    () => new Map(data.objects.map((o) => [o.id, o])),
    [data.objects],
  );
  const listObjects = useMemo(
    () => data.objects.filter((o) => o.kind === "list"),
    [data.objects],
  );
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
          fromId: l.from.replace(/^list\//, ""),
          fromField: l.field,
          toId: l.to.replace(/^list\//, ""),
          toField: l.toField ?? "",
          label: l.label ?? "",
        })),
    [data.links],
  );

  const base = useMemo(() => layout(data, saved), [data, saved]);
  const near = useMemo(() => {
    const set = new Set<string>();
    if (!hovered) return set;
    set.add(hovered);
    for (const e of base.edges)
      if (e.source === hovered) set.add(e.target);
      else if (e.target === hovered) set.add(e.source);
    return set;
  }, [hovered, base]);

  const displayNodes = useMemo(
    () =>
      base.nodes.map((n) => {
        const isZone = n.type === "zone";
        const dim = hovered && !near.has(n.id) && !isZone;
        const selectedCls = selected === n.id ? " mg-selected" : "";
        const dropCls = drag && dropTarget === n.id && dropTarget !== drag.nodeId ? " mg-drop" : "";
        let dataWith = n.data;
        if (n.type === "source") {
          dataWith = {
            ...n.data,
            editable,
            ...(onLinkList && n.id.startsWith("list/")
              ? { onLink: () => onLinkList(n.id) }
              : {}),
          };
        } else if (n.type === "object") {
          dataWith = { ...n.data, editable };
        }
        return {
          ...n,
          data: dataWith,
          draggable: !isZone && editable,
          className: (dim ? "dim" : "") + selectedCls + dropCls,
        };
      }),
    [base, hovered, near, selected, dropTarget, drag, editable, onLinkList],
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

  // While a link is being drawn, follow the pointer to the list under it.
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

  const dragReq = useMemo<PreviewReq | null>(() => {
    if (!drag || !dropTarget || dropTarget === drag.nodeId || !drag.handleId.startsWith("f:"))
      return null;
    const from = objectsById.get(drag.nodeId);
    const to = objectsById.get(dropTarget);
    if (!from || !to || from.kind !== "list" || to.kind !== "list") return null;
    const toKey = to.fields.find((f) => f.unique)?.name;
    if (!toKey) return null;
    return {
      fromId: from.id.replace(/^list\//, ""),
      fromField: drag.handleId.slice(2),
      toId: to.id.replace(/^list\//, ""),
      toField: toKey,
    };
  }, [drag, dropTarget, objectsById]);
  const dragPreview = useLinkPreview(dragReq);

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
    if (id.startsWith("obj:")) {
      const key = id.slice(4);
      const o = objectsById.get(key);
      if (o) onPick(o.id);
    } else if (id.startsWith("list/")) onPick(id);
    else if (id.startsWith("app:")) {
      const app = data.apps.find((a) => a.id === id.slice(4));
      if (app?.appId) onOpenApp(app.appId);
      else if (app?.status === "draft") onOpenDraft?.(app.id);
    }
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const active = document.activeElement as HTMLElement | null;
    const nodeEl = active?.closest?.(".react-flow__node") as HTMLElement | null;
    const id = nodeEl?.dataset.id ?? "";
    if (!id) return;
    if (e.key === "Enter") {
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
      if (n.id === id || n.type === "zone") continue;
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
      el?.focus();
      setSelected(best.id);
    }
  }

  async function finishDrag(d: { nodeId: string; handleId: string }, targetId: string) {
    const from = objectsById.get(d.nodeId);
    const to = objectsById.get(targetId);
    if (!from || !to || from.kind !== "list" || to.kind !== "list" || targetId === d.nodeId) return;
    const fromField = d.handleId.slice(2);
    const toKey = to.fields.find((f) => f.unique)?.name;
    if (!toKey) {
      setNotice(`${to.name} has no unique key to link to.`);
      return;
    }
    const req: PreviewReq = {
      fromId: from.id.replace(/^list\//, ""),
      fromField,
      toId: to.id.replace(/^list\//, ""),
      toField: toKey,
    };
    if (isLinked(edgeList, req)) {
      setNotice("This link already exists.");
      return;
    }
    setBusy("link");
    setNotice("");
    try {
      const made = await addLink({ ...req, label: `${from.name} belongs to ${to.name}` });
      setLinkPick(made.id);
      onChanged?.("Link added. It is on the map now.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not add the link.");
    } finally {
      setBusy("");
    }
  }

  function startConnect(_: MouseEvent | TouchEvent, params: OnConnectStartParams) {
    if (!editable || !params.nodeId || !params.handleId?.startsWith("f:")) return;
    const o = objectsById.get(params.nodeId);
    if (!o || o.kind !== "list") return;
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
    const targetId = state.toNode?.id ?? nodeAt(x, y);
    void finishDrag(d, targetId);
  };

  const onNodeDragStop = (_: unknown, node: Node) => {
    movingRef.current = false;
    if (!editable || node.type === "zone") return;
    const current = rf.current?.getNodes() ?? [];
    const next: Record<string, { x: number; y: number }> = { ...saved };
    for (const n of current) {
      if (n.type === "zone") continue;
      const def = base.defaults[n.id];
      if (def && Math.abs(n.position.x - def.x) < 0.5 && Math.abs(n.position.y - def.y) < 0.5)
        delete next[n.id];
      else next[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    }
    setSaved(next);
    api("/api/map/layout", { positions: next }).catch((e: Error) =>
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
    const label = form.label.trim() || `${formFrom.name} belongs to ${formTo.name}`;
    setBusy("mapping");
    setNotice("");
    try {
      const made = await addLink({ ...formReq, label });
      setForm({ fromId: "", fromField: "", toId: "", label: "" });
      setLinkPick(made.id);
      onChanged?.("Link added. It is on the map now.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not add the link.");
    } finally {
      setBusy("");
    }
  }

  async function removeSelectedLink(id: string) {
    setBusy("rm:" + id);
    setNotice("");
    try {
      await removeLink(id);
      setConfirmRm("");
      setLinkPick("");
      onChanged?.("Link removed. Both lists stay.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not remove the link.");
    } finally {
      setBusy("");
    }
  }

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

  const edges = base.edges.map((e) => {
    const isFresh = (!!fresh && e.data!.link === fresh) || (!!linkPick && e.data!.link === linkPick);
    const on =
      isFresh ||
      e.id === hoverEdge ||
      (!!hovered && (e.source === hovered || e.target === hovered));
    const kind = e.data!.kind;
    const pick = !!e.data!.link && !!onOpenLink;
    return {
      ...e,
      className: `mg-edge ${kind}${on ? " on" : ""}${pick ? " pick" : ""}${(hovered || hoverEdge) && !on ? " dim" : ""}`,
      animated: kind === "writes",
      // A label only for the line under the pointer or a link just made, so
      // labels never pile up.
      label: e.id === hoverEdge || isFresh ? e.data!.label : undefined,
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
  const kindWord = (o: MapObject) =>
    o.kind === "object"
      ? "Shared map object"
      : o.kind === "list"
        ? `${PROVIDERS[o.provider ?? ""] ?? "Connected"} list`
        : "App table";

  return (
    <div
      className="mg-editor"
      ref={wrapRef}
      onKeyDown={onKeyDown}
      onFocusCapture={(e) => {
        const el = (e.target as HTMLElement).closest?.(".react-flow__node") as HTMLElement | null;
        if (el?.dataset.id) setSelected(el.dataset.id);
      }}
    >
      <div className={"mg" + (editableClass(editable))}>
        <ReactFlow
          nodes={flowNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onInit={(inst) => {
            rf.current = inst;
          }}
          forceColorMode={dark ? "dark" : "light"}
          fitView
          fitViewOptions={{ padding: { x: "16px", top: "14px", bottom: "14px" }, maxZoom: 1.25 }}
          minZoom={0.3}
          maxZoom={1.6}
          nodesDraggable={editable}
          nodesConnectable={editable}
          nodesFocusable
          elementsSelectable
          edgesFocusable={false}
          connectionRadius={24}
          proOptions={{ hideAttribution: true }}
          onNodeMouseEnter={(_, n) => n.type !== "zone" && setHovered(n.id)}
          onNodeMouseLeave={() => setHovered("")}
          onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
          onEdgeMouseLeave={() => setHoverEdge("")}
          onNodeDragStart={() => {
            movingRef.current = true;
          }}
          onNodeDragStop={onNodeDragStop}
          onConnectStart={startConnect}
          onConnectEnd={endConnect}
          onEdgeClick={(_, e) => {
            const link = (e.data as RouteData | undefined)?.link;
            if (!link) return;
            if (editable) setLinkPick(link);
            else if (onOpenLink) onOpenLink(link, e.source);
          }}
          onNodeClick={(_, n) => {
            if (n.type === "zone") return;
            setSelected(n.id);
            setRenameDraft(null);
            setNotice("");
            if (!editable) openNode(n.id);
          }}
          onNodeDoubleClick={(_, n) => {
            if (n.type !== "zone") openNode(n.id);
          }}
        >
          <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
        {drag && pointer && (
          <div
            className="mg-preview-pill"
            style={{ left: pointer.x + 14, top: pointer.y + 14 }}
            role="status"
          >
            {dragPreview
              ? dragPreview.error ?? dragPreview.line ?? "Checking matches…"
              : dropTarget && dropTarget !== drag.nodeId
                ? "Link two connected lists."
                : "Drop on another connected list."}
          </div>
        )}
      </div>

      <aside className="mg-side" aria-label="Map editor">
        {notice && (
          <p className="mg-notice" role="status">
            {notice}
          </p>
        )}
        {role !== null && !editable && (
          <p className="mg-quiet mg-role-note">
            You can view the map. Ask a workspace owner to change it.
          </p>
        )}

        {selObj ? (
          <section className="mg-panel-sec" aria-labelledby="mg-selected-title">
            <h3 id="mg-selected-title">Selected</h3>
            <strong className="mg-sel-name">{selObj.name}</strong>
            <span className="mg-sel-kind">{kindWord(selObj)}</span>
            <span className="mg-quiet">
              {plural(selObj.fields.length, "field")}
              {typeof selObj.records === "number" ? `, ${plural(selObj.records, "record")}` : ""}
            </span>
            <button type="button" className="mg-btn" onClick={() => openNode(selected)}>
              Open {selObj.name}
              <ArrowRight size={13} aria-hidden="true" />
            </button>
            {editable && (
              <div className="mg-rename">
                {selObj.kind === "list" ? (
                  renameDraft === null ? (
                    <button
                      type="button"
                      className="mg-btn"
                      onClick={() => setRenameDraft(selObj.name)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      Rename object
                    </button>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (renameDraft.trim()) void saveRename(selObj.id, renameDraft);
                      }}
                    >
                      <label className="mg-field" htmlFor="mg-rename-input">
                        <span>Name</span>
                        <input
                          id="mg-rename-input"
                          value={renameDraft}
                          maxLength={80}
                          autoFocus
                          onChange={(e) => setRenameDraft(e.target.value)}
                        />
                      </label>
                      <div className="mg-row-btns">
                        <button
                          type="button"
                          className="mg-btn"
                          onClick={() => setRenameDraft(null)}
                          disabled={!!busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="mg-btn primary"
                          disabled={!renameDraft.trim() || !!busy}
                        >
                          {busy === "rename" ? "Saving…" : "Save name"}
                        </button>
                      </div>
                    </form>
                  )
                ) : (
                  <p className="mg-quiet">
                    This name comes from the app that declares it. Rename it in the app file.
                  </p>
                )}
              </div>
            )}
          </section>
        ) : selApp ? (
          <section className="mg-panel-sec" aria-labelledby="mg-selected-title">
            <h3 id="mg-selected-title">Selected</h3>
            <strong className="mg-sel-name">{selApp.title}</strong>
            <span className="mg-sel-kind">{statusText(selApp)}</span>
            <button type="button" className="mg-btn" onClick={() => openNode(selected)}>
              Open {selApp.title}
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </section>
        ) : (
          <section className="mg-panel-sec">
            <h3>Map</h3>
            <p className="mg-quiet">
              {editable
                ? "Choose an object or an app to edit it. Drag an object to move it. Drag from a field on one connected list to another list to link them. Press Enter on a focused object to open it."
                : "Choose an object or an app to see it. Press Enter on a focused object to open it."}
            </p>
          </section>
        )}

        <section className="mg-panel-sec" aria-labelledby="mg-links-title">
          <h3 id="mg-links-title">
            Links <span className="mg-count">{data.links.length}</span>
          </h3>
          {data.links.length === 0 ? (
            <p className="mg-quiet">
              {editable
                ? "No links yet. Drag from a field on one connected list to another list, or add a mapping below."
                : "No links yet."}
            </p>
          ) : (
            <ul className="mg-links">
              {data.links.map((l, i) => {
                const from = objectsById.get(l.from);
                const to = objectsById.get(l.to);
                const key = l.id ?? `ref:${l.from}:${l.field}:${l.to}:${i}`;
                const fds = l.kind === "list" ? dsById.get(l.from.replace(/^list\//, "")) : undefined;
                const tds = l.kind === "list" ? dsById.get(l.to.replace(/^list\//, "")) : undefined;
                const pickable = l.kind === "list" && !!l.id;
                const asking = pickable && confirmRm === l.id;
                const match = fds && tds ? matchLine(fds, l.field, tds, l.toField ?? "") : "";
                return (
                  <li
                    key={key}
                    className={(linkPick && l.id === linkPick ? "on " : "") + (asking ? "asking" : "")}
                  >
                    <div className="mg-link-line">
                      <button
                        type="button"
                        className="mg-link-row"
                        onClick={() => pickable && setLinkPick(l.id!)}
                        aria-pressed={pickable ? linkPick === l.id : undefined}
                        disabled={!pickable}
                      >
                        <span className="mg-link-path">
                          <code>
                            {from?.name ?? l.from}.{l.field}
                          </code>
                          <ArrowRight size={11} aria-hidden="true" />
                          <code>
                            {to?.name ?? l.to}
                            {l.toField ? "." + l.toField : ""}
                          </code>
                        </span>
                        <small>
                          {l.label || (l.kind === "list" ? "linked" : "from the app file")}
                          {match ? ` · ${match}` : ""}
                        </small>
                      </button>
                      {pickable && editable && !asking && (
                        <button
                          type="button"
                          className="mg-icon"
                          aria-label={`Remove link ${from?.name ?? ""}.${l.field} to ${to?.name ?? ""}`}
                          onClick={() => setConfirmRm(l.id!)}
                        >
                          <Trash size={14} />
                        </button>
                      )}
                    </div>
                    {asking && (
                      <div className="mg-confirm" role="group" aria-label="Remove this link">
                        <p>
                          Apps will no longer know that {from?.name ?? "this list"}{" "}
                          {l.label || "links to"} {to?.name ?? "the other list"}. Both lists
                          stay.
                        </p>
                        <div>
                          <button
                            type="button"
                            className="mg-btn"
                            onClick={() => setConfirmRm("")}
                            disabled={!!busy}
                            autoFocus
                          >
                            Keep
                          </button>
                          <button
                            type="button"
                            className="mg-btn danger"
                            onClick={() => void removeSelectedLink(l.id!)}
                            disabled={!!busy}
                          >
                            {busy === "rm:" + l.id ? "Removing…" : "Remove link"}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {editable && (
          <section className="mg-panel-sec" aria-labelledby="mg-mapform-title">
            <h3 id="mg-mapform-title">Add a field mapping</h3>
            {listObjects.length < 2 ? (
              <p className="mg-quiet">Connect a second list to link two of them.</p>
            ) : (
              <form className="mg-mapform" onSubmit={addMapping}>
                <label className="mg-field">
                  <span>From list</span>
                  <select
                    value={form.fromId}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, fromId: e.target.value, fromField: "" }))
                    }
                  >
                    <option value="">Choose a list</option>
                    {listObjects.map((o) => (
                      <option key={o.id} value={o.id.replace(/^list\//, "")}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="mg-field">
                  <span>Field</span>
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
                  <span>Points to</span>
                  <select
                    value={form.toId}
                    onChange={(e) => setForm((f) => ({ ...f, toId: e.target.value }))}
                  >
                    <option value="">Choose a list</option>
                    {listObjects
                      .filter((o) => o.id.replace(/^list\//, "") !== form.fromId)
                      .map((o) => {
                        const key = o.fields.find((f) => f.unique)?.name;
                        return (
                          <option key={o.id} value={o.id.replace(/^list\//, "")} disabled={!key}>
                            {o.name}
                            {key ? "" : " (no key)"}
                          </option>
                        );
                      })}
                  </select>
                </label>
                <label className="mg-field">
                  <span>
                    What it means <small>Optional</small>
                  </span>
                  <input
                    value={form.label}
                    maxLength={60}
                    placeholder={
                      formFrom && formTo
                        ? `${formFrom.name} belongs to ${formTo.name}`
                        : "For example, placed by"
                    }
                    onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                  />
                </label>
                <p className="mg-preview" aria-live="polite">
                  {formReq
                    ? formPreview
                      ? formPreview.error ?? formPreview.line ?? "Checking matches…"
                      : "Checking matches…"
                    : "Choose a field and the list it points to."}
                </p>
                {formReq && formPreview?.line && formFrom && formTo && (
                  <p className="mg-quiet">
                    Records in {formFrom.name} whose {form.fromField} is found in {formTo.name}.
                    {formToKey}.
                  </p>
                )}
                {formReq && isLinked(edgeList, formReq) && (
                  <p className="mg-warn">This link already exists.</p>
                )}
                <button
                  type="submit"
                  className="mg-btn primary"
                  disabled={!formReq || !!busy || (!!formReq && isLinked(edgeList, formReq))}
                >
                  {busy === "mapping" ? "Linking…" : "Add link"}
                </button>
              </form>
            )}
          </section>
        )}
      </aside>
    </div>
  );
}

function editableClass(editable: boolean) {
  return editable ? " is-editing" : "";
}
