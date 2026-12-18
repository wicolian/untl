import { useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AppWindow,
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

/** Lowercase and singular, so `customers` and `customer` are one object. */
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
  apps: number;
  rows: Row[];
  more: number;
  total: number;
};
type SourceData = {
  name: string;
  sub: string;
  kind: "connection" | "list";
  missing: boolean;
};
type ActionData = { id: string; name: string; kind: string; write: boolean; source?: string };
type AppData = { app: MapApp; actions: ActionData[]; reads: string[] };
type ZoneData = { step: string; title: string; sub: string };

const ROW = 24;
const OBJECT_W = 224;
const SOURCE_W = 212;

function objectHeight(d: ObjectData) {
  return 46 + d.rows.length * ROW + (d.more ? 24 : 0) + 8;
}
function appHeight(d: AppData) {
  return 54 + d.actions.length * ROW + (d.reads.length ? 24 : 0) + 8;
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
      <Handle type="source" position={Position.Right} id="out" />
      <Handle type="target" position={Position.Right} id="back" />
    </div>
  );
}

function ObjectNode({ data }: NodeProps<Node<ObjectData>>) {
  return (
    <div className="mg-node mg-object">
      <Handle type="target" position={Position.Left} id="in" />
      <div className="mg-head">
        <span className="mg-glyph">
          <Table2 size={14} />
        </span>
        <span className="mg-text">
          <strong>{data.name}</strong>
          <small>{plural(data.total, "property", "properties")}</small>
        </span>
        {data.apps > 1 && <span className="mg-badge">in {data.apps} apps</span>}
      </div>
      <ul>
        {data.rows.map((r) => (
          <li key={r.name}>
            {r.key ? (
              <KeyRound size={11} className="mg-key" />
            ) : r.link ? (
              <Link2 size={11} className="mg-link" />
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
              <Radio size={11} className="mg-act" />
            ) : (
              <Zap size={11} className="mg-act" />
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
  const tables = data.objects.filter((o) => o.kind === "table");
  const appOf = new Map(data.apps.map((a) => [a.id, a]));

  // One business object per name, however many apps declare it.
  const groups = new Map<string, MapObject[]>();
  for (const t of tables) {
    const key = baseName(t.name);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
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
    const named = members.find((m) => m.name.endsWith("s")) ?? members[0];
    objectData.set(key, {
      name: named.name,
      members,
      apps: new Set(members.map((m) => m.app)).size,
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
    const members = groups.get(key) ?? [];
    return (members.find((m) => m.name.endsWith("s")) ?? members[0])?.name ?? key;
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

  // Columns: sources, up to three object columns by link depth, apps.
  const GAP = 18;
  const ZONE_GAP = 84;
  const OBJ_GAP = 36;
  const objCols = maxDepth + 1;
  const xSources = 0;
  const xObjects = SOURCE_W + ZONE_GAP;
  const xApps = xObjects + objCols * OBJECT_W + (objCols - 1) * OBJ_GAP + ZONE_GAP;

  type Placed = Node & { height: number };
  const columns: Placed[][] = [[], ...Array.from({ length: objCols }, () => []), []];
  for (const s of sources)
    columns[0].push({
      id: "src:" + s.kind,
      type: "source",
      position: { x: xSources, y: 0 },
      height: 52,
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
      position: { x: xSources, y: 0 },
      height: 52,
      data: {
        name: l.name,
        sub: `${PROVIDERS[l.provider ?? ""] ?? "List"}, ${plural(l.records ?? 0, "record")}`,
        kind: "list",
        missing: false,
      } satisfies SourceData,
    });
  const ordered = [...groups.keys()].sort(
    (a, b) => depth(b) - depth(a) || a.localeCompare(b),
  );
  for (const key of ordered) {
    const d = objectData.get(key)!;
    const col = 1 + (maxDepth - Math.min(maxDepth, depth(key)));
    columns[col].push({
      id: "obj:" + key,
      type: "object",
      position: { x: xObjects + (col - 1) * (OBJECT_W + OBJ_GAP), y: 0 },
      height: objectHeight(d),
      data: d,
    });
  }
  for (const d of appData)
    columns[columns.length - 1].push({
      id: "app:" + d.app.id,
      type: "app",
      position: { x: xApps, y: 0 },
      height: appHeight(d),
      data: d,
    });
  const heights = columns.map(
    (c) => c.reduce((h, n) => h + n.height, 0) + Math.max(0, c.length - 1) * GAP,
  );
  const tallest = Math.max(...heights);
  const nodes: Node[] = [];
  columns.forEach((c, i) => {
    let y = (tallest - heights[i]) / 2;
    for (const n of c) {
      const { height, ...rest } = n;
      nodes.push({ ...rest, position: { x: n.position.x, y }, draggable: true });
      y += height + GAP;
    }
  });
  const zones: [number, ZoneData][] = [
    [xSources, { step: "1", title: "Sources", sub: "Connect data once" }],
    [xObjects, { step: "2", title: "Business objects", sub: "The map. It stays." }],
    [xApps, { step: "3", title: "Apps and actions", sub: "Temporary. Built on the map." }],
  ];
  for (const [x, z] of zones)
    nodes.push({
      id: "zone:" + z.step,
      type: "zone",
      position: { x, y: -72 },
      data: z,
      draggable: false,
      selectable: false,
      focusable: false,
    });

  // Edges, each with its kind and a name to show on hover.
  const edges: (Edge & { data: { kind: Kind; label: string } })[] = [];
  const add = (
    kind: Kind,
    source: string,
    target: string,
    label: string,
    sourceHandle = "out",
    targetHandle = "in",
  ) => {
    const id = `${kind}:${source}:${sourceHandle}:${target}`;
    if (edges.some((e) => e.id === id)) return;
    edges.push({ id, source, target, sourceHandle, targetHandle, data: { kind, label } });
  };
  for (const l of lists) {
    const key = baseName(l.name);
    if (groups.has(key)) add("reads", l.id, "obj:" + key, `${l.name} list`);
    for (const r of l.readBy ?? [])
      if (!groups.has(key) || !groups.get(key)!.some((m) => m.app === r.app))
        add("reads", l.id, "app:" + r.app, "reads " + r.fields.join(", "));
  }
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
  }
  for (const d of appData)
    for (const a of d.actions)
      if (a.write && a.source && sources.some((s) => s.kind === a.source))
        add("writes", "app:" + d.app.id, "src:" + a.source, a.name, "w:" + a.id, "back");
  return { nodes, edges, groups };
}

const LEGEND: { kind: Kind; label: string }[] = [
  { kind: "reads", label: "reads from" },
  { kind: "links", label: "links to" },
  { kind: "used", label: "used by" },
  { kind: "writes", label: "writes back" },
];

export default function MapGraph({
  data,
  onPick,
  onOpenApp,
  dark,
}: {
  data: BusinessMapData;
  onPick: (id: string) => void;
  onOpenApp: (appId: string) => void;
  dark: boolean;
}) {
  const base = useMemo(() => layout(data), [data]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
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
    position: positions[n.id] ?? n.position,
    className: hovered && !near.has(n.id) && n.type !== "zone" ? "dim" : "",
  }));
  const edges = base.edges.map((e) => {
    const on =
      e.id === hoverEdge || (!!hovered && (e.source === hovered || e.target === hovered));
    const kind = e.data.kind;
    return {
      ...e,
      className: `mg-edge ${kind}${on ? " on" : ""}${(hovered || hoverEdge) && !on ? " dim" : ""}`,
      animated: kind === "writes",
      label: on ? e.data.label : undefined,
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
        forceColorMode={dark ? "dark" : "light"}
        fitView
        fitViewOptions={{ padding: { x: "32px", top: "20px", bottom: "40px" } }}
        minZoom={0.3}
        maxZoom={1.6}
        nodesConnectable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        proOptions={{ hideAttribution: true }}
        onNodesChange={(changes) => {
          const moved: Record<string, { x: number; y: number }> = {};
          for (const c of changes)
            if (c.type === "position" && c.position) moved[c.id] = c.position;
          if (Object.keys(moved).length) setPositions((p) => ({ ...p, ...moved }));
        }}
        onNodeMouseEnter={(_, n) => n.type !== "zone" && setHovered(n.id)}
        onNodeMouseLeave={() => setHovered("")}
        onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
        onEdgeMouseLeave={() => setHoverEdge("")}
        onNodeClick={(_, n) => {
          if (n.type === "object") {
            const d = n.data as ObjectData;
            onPick(d.members[0].id);
          } else if (n.type === "source" && n.id.startsWith("list/")) onPick(n.id);
          else if (n.type === "app") {
            const d = n.data as AppData;
            if (d.app.appId) onOpenApp(d.app.appId);
          }
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
        <Panel position="top-right" className="mg-legend">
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
        </Panel>
      </ReactFlow>
    </div>
  );
}
