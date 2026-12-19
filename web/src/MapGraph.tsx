import { useMemo, useState } from "react";
import {
  Background,
  BaseEdge,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  AppWindow,
  Boxes,
  KeyRound,
  Link2,
  List,
  Plug,
  Radio,
  Table2,
  Zap,
} from "lucide-react";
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
};
type SourceData = {
  name: string;
  sub: string;
  kind: "connection" | "list";
  missing: boolean;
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

function objectHeight(d: ObjectData) {
  return 2 + HEAD + d.rows.length * ROW + (d.more ? ROW : 0) + (d.also.length ? ALSO_H : 0) + PAD;
}
function appHeight(d: AppData) {
  return 2 + APP_HEAD + d.actions.length * ROW + (d.reads.length ? ROW : 0) + PAD;
}

function SourceNode({ data }: NodeProps<Node<SourceData>>) {
  return (
    <div className={"mg-node mg-source" + (data.missing ? " missing" : "")}>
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
      <Handle type="source" position={Position.Right} id="out" />
      <Handle type="target" position={Position.Right} id="back" />
    </div>
  );
}

function ObjectNode({ data }: NodeProps<Node<ObjectData>>) {
  return (
    <div className={"mg-node mg-object" + (data.shared ? " shared" : "")}>
      <Handle type="target" position={Position.Left} id="in" />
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
            <code>{r.name}</code>
            {r.link && <small>{r.link}</small>}
            {r.link && (
              <Handle type="source" position={Position.Right} id={"f:" + r.name} />
            )}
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
      <Handle type="source" position={Position.Right} id="out" className="mg-out" />
    </div>
  );
}

function AppNode({ data }: NodeProps<Node<AppData>>) {
  const { app } = data;
  return (
    <div className="mg-node mg-app">
      <Handle type="target" position={Position.Left} id="in" />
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
              <Handle type="source" position={Position.Left} id={"w:" + a.id} />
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
function layout(data: BusinessMapData) {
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
  for (const l of lists)
    columns[0].push({
      id: l.id,
      type: "source",
      h: SOURCE_H,
      name: l.name,
      data: {
        name: l.name,
        sub: `${PROVIDERS[l.provider ?? ""] ?? "List"}, ${plural(l.records ?? 0, "record")}`,
        kind: "list",
        missing: false,
      } satisfies SourceData,
    });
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
  columns.forEach((c, i) => {
    let y = 0;
    for (const n of c) {
      box.set(n.id, { col: i, y, h: n.h });
      nodes.push({
        id: n.id,
        type: n.type,
        position: { x: colX[i], y },
        data: n.data,
        draggable: false,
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
      gutters: laneX.get(p) ?? [],
      channels: p.picks.map((k) => k.y),
    },
  }));
  return { nodes, edges, groups };
}

type RouteData = { kind: Kind; label: string; gutters: number[]; channels: number[]; link?: string };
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
  data,
  markerEnd,
  label,
  labelBgPadding,
  labelBgBorderRadius,
}: EdgeProps<MapEdge>) {
  const gutters = data?.gutters ?? [];
  const ys = [sourceY, ...(data?.channels ?? []), targetY];
  const pts: [number, number][] = [[sourceX, sourceY]];
  gutters.forEach((x, k) => pts.push([x, ys[k]], [x, ys[k + 1]]));
  pts.push([targetX, targetY]);
  const { d, mid } = routePath(pts);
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

export default function MapGraph({
  data,
  onPick,
  onOpenApp,
  onOpenDraft,
  onLinkList,
  onOpenLink,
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
  /** A link just made: drawn highlighted, with its label. */
  fresh?: string;
  dark: boolean;
}) {
  const base = useMemo(() => layout(data), [data]);
  const [hovered, setHovered] = useState("");
  const [hoverEdge, setHoverEdge] = useState("");
  const near = useMemo(() => {
    const set = new Set<string>();
    if (!hovered) return set;
    set.add(hovered);
    for (const e of base.edges)
      if (e.source === hovered) set.add(e.target);
      else if (e.target === hovered) set.add(e.source);
    return set;
  }, [hovered, base]);
  const nodes = base.nodes.map((n) => ({
    ...n,
    data:
      onLinkList && n.type === "source" && n.id.startsWith("list/")
        ? { ...n.data, onLink: () => onLinkList(n.id) }
        : n.data,
    className: hovered && !near.has(n.id) && n.type !== "zone" ? "dim" : "",
  }));
  const edges = base.edges.map((e) => {
    const isFresh = !!fresh && e.data!.link === fresh;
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

  return (
    <div className="mg">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={dark ? "dark" : "light"}
        fitView
        fitViewOptions={{ padding: { x: "16px", top: "14px", bottom: "14px" }, maxZoom: 1.25 }}
        minZoom={0.3}
        maxZoom={1.6}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        proOptions={{ hideAttribution: true }}
        onNodeMouseEnter={(_, n) => n.type !== "zone" && setHovered(n.id)}
        onNodeMouseLeave={() => setHovered("")}
        onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
        onEdgeMouseLeave={() => setHoverEdge("")}
        onEdgeClick={(_, e) => {
          const link = (e.data as RouteData | undefined)?.link;
          if (link && onOpenLink) onOpenLink(link, e.source);
        }}
        onNodeClick={(_, n) => {
          if (n.type === "object") {
            const d = n.data as ObjectData;
            onPick(d.members[0].id);
          } else if (n.type === "source" && n.id.startsWith("list/")) onPick(n.id);
          else if (n.type === "app") {
            const d = n.data as AppData;
            if (d.app.appId) onOpenApp(d.app.appId);
            else if (d.app.status === "draft") onOpenDraft?.(d.app.id);
          }
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </div>
  );
}
