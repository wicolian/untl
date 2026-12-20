import { useId, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Boxes, Database, FileText, Minus, Plus, Table2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

export type GraphNode = {
  id: string;
  label: string;
  type: string;
  fields?: Record<string, unknown> | string[];
  count?: number;
};
export type GraphEdge = { from: string; to: string; label: string };

const icons = [Database, Users, Table2, Boxes, FileText];
const width = 208, height = 80, gap = 176, pitch = 124, pad = 40;

// Place a node after its predecessors. Break cycles in input order and
// keep disconnected nodes visible even when there are no edges.
function layout(nodes: GraphNode[], edges: GraphEdge[]) {
  const byId = new Map(nodes.map(n => [n.id, { ...n, x: 0, y: 0, incoming: 0, next: [] as string[] }]));
  const links = edges.flatMap(edge => {
    const a = byId.get(edge.from), b = byId.get(edge.to);
    if (!a || !b) return [];
    a.next.push(b.id);
    b.incoming++;
    return [{ a, b, label: edge.label }];
  });
  const remaining = new Set(byId.values());
  const columns = [];
  while (remaining.size) {
    const layer = [...remaining].filter(n => !n.incoming);
    if (!layer.length) layer.push(remaining.values().next().value!);
    for (const node of layer) {
      remaining.delete(node);
      for (const id of node.next) byId.get(id)!.incoming--;
    }
    columns.push(layer);
  }
  const h = columns.reduce((max, layer) => Math.max(max, layer.length), 3) * pitch + pad;
  columns.forEach((layer, i) => layer.forEach((node, j) => {
    node.x = pad + i * (width + gap);
    node.y = (h - height + (2 * j + 1 - layer.length) * pitch) / 2;
  }));
  return { items: [...byId.values()], links, h, w: columns.length * (width + gap) - gap + pad * 2 };
}

export function RelationshipGraph({ nodes, edges }: { nodes: GraphNode[]; edges: GraphEdge[] }) {
  const [selected, select] = useState<string>();
  const [scale, zoom] = useState(1);
  const view = useRef<HTMLDivElement>(null);
  const marker = useId();
  const { items, links, w, h } = layout(nodes, edges);
  const current = items.find(n => n.id === selected);
  const types = [...new Set(items.map(n => n.type))];
  const fields = current?.fields;
  const neighbours = (id: string) => links.filter(l => l.a.id === id || l.b.id === id);
  if (!items.length) return <p role="status" className="rounded-xl border p-6">No objects to map. Choose a data source to see its connections.</p>;

  function tile(node: GraphNode) {
    const index = types.indexOf(node.type) % icons.length;
    const Icon = icons[index];
    const color = `var(--chart-${index + 1})`;
    return <>
      <span className="grid size-10 shrink-0 place-items-center rounded-lg" style={{
        background: `color-mix(in oklab, ${color} 12%, var(--card))`,
        color: `color-mix(in oklab, ${color} 72%, var(--foreground))`,
      }}><Icon className="size-5" /></span>
      <span className="min-w-0">
        <span className="block truncate text-base font-semibold">{node.label}</span>
        <span className="block truncate text-sm text-muted-foreground">{node.type}{node.count != null && ` • ${node.count.toLocaleString()} ${node.count === 1 ? "row" : "rows"}`}</span>
      </span>
    </>;
  }

  return <div className="@container min-w-0">
    <div className="relative hidden overflow-hidden rounded-xl border bg-muted/40 @min-[640px]:block">
      <div className="absolute right-3 bottom-3 z-10 flex items-center rounded-lg border bg-card p-1">
        <Button type="button" size="icon" variant="ghost" aria-label="Zoom out" disabled={scale <= 0.5} onClick={() => zoom(scale - 0.25)}><Minus /></Button>
        <Button type="button" variant="ghost" className="w-16 tabular-nums" aria-label="Reset view" onClick={() => { zoom(1); view.current?.scrollTo(0, 0); }}>{scale * 100}%</Button>
        <Button type="button" size="icon" variant="ghost" aria-label="Zoom in" disabled={scale >= 2} onClick={() => zoom(scale + 0.25)}><Plus /></Button>
      </div>
      <div ref={view} aria-label="Relationship map" role="region" tabIndex={0}
        className="max-h-[64vh] cursor-grab overflow-auto overscroll-contain select-none active:cursor-grabbing"
        style={{ backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)", backgroundSize: "20px 20px" }}
        onPointerDown={e => {
          if (e.pointerType === "mouse" && e.button === 0 && !(e.target as Element).closest("button"))
            e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          if (e.pointerType === "mouse" && e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.scrollBy(-e.movementX, -e.movementY);
        }}>
        <div className="mx-auto overflow-clip" style={{ width: w * scale, height: h * scale }}>
          <div className="relative origin-top-left" style={{ width: w, height: h, transform: `scale(${scale})` }}>
            <svg width={w} height={h} aria-hidden="true" className="absolute text-muted-foreground">
              <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="currentColor" /></marker></defs>
              {links.map(({ a, b, label }, i) => {
                const forward = a.x < b.x;
                const x = a.x + (forward ? width : 0), y = a.y + height / 2;
                const end = b.x + (forward ? -3 : width + 3), bottom = b.y + height / 2;
                const mid = (x + end) / 2;
                const route = a === b
                  ? `M${x} ${y} h-20 v-64 h84 v21`
                  : `M${x} ${y} C${mid} ${y} ${mid} ${bottom} ${end} ${bottom}`;
                return <g key={i}>
                  <path d={route} stroke="currentColor" strokeWidth="1.5" fill="none" markerEnd={`url(#${marker})`} />
                  <text x={mid} y={a === b ? y - 64 : (y + bottom) / 2} textAnchor="middle" dominantBaseline="central"
                    className="fill-foreground stroke-background text-sm" strokeWidth="6" strokeLinejoin="round" paintOrder="stroke">
                    {label.length > 18 ? label.slice(0, 17) + "…" : label}
                    <title>{label}</title>
                  </text>
                </g>;
              })}
            </svg>
            {items.map(n => <button type="button" key={n.id} onClick={() => select(n.id)} title={n.label}
              className="absolute flex cursor-pointer items-center gap-3 rounded-xl border bg-card px-4 text-left hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
              style={{ left: n.x, top: n.y, width, height }}>{tile(n)}</button>)}
          </div>
        </div>
      </div>
    </div>
    <div className="divide-y rounded-xl border bg-card @min-[640px]:hidden">
      {items.map(n => <button type="button" key={n.id} className="block w-full p-4 text-left hover:bg-muted" onClick={() => select(n.id)}>
        <span className="flex items-center gap-3">{tile(n)}</span>
        {neighbours(n.id).map(({ a, b, label }, i) => <span key={i} className="mt-2 block pl-13 text-sm wrap-anywhere">
          {a === n ? `→ ${label} ${b.label}` : `← ${a.label} (${label})`}
        </span>)}
      </button>)}
    </div>
    <Sheet open={!!current} onOpenChange={open => { if (!open) select(undefined); }}>
      {current && <SheetContent className="overflow-y-auto wrap-anywhere">
        <SheetHeader>
          <SheetTitle>{current.label}</SheetTitle>
          <SheetDescription>{current.type}</SheetDescription>
        </SheetHeader>
        {fields && Object.keys(fields).length > 0 && <section className="px-4">
          <h3 className="mb-2 font-semibold">Fields</h3>
          {Array.isArray(fields) ? <ul>{fields.map((v, i) => <li key={i}>{v}</li>)}</ul> :
            <dl className="divide-y">{Object.entries(fields).map(([key, value]) => <div key={key} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <dt className="text-muted-foreground">{key}</dt><dd>{String(value ?? "Unknown")}</dd>
            </div>)}</dl>}
        </section>}
        <section className="px-4 pb-6">
          <h3 className="mb-2 font-semibold">Connections</h3>
          {!neighbours(current.id).length && <p className="text-sm text-muted-foreground">No links for this object.</p>}
          {neighbours(current.id).map(({ a, b, label }, i) => {
            const other = a === current ? b : a;
            const Arrow = a === current ? ArrowUpRight : ArrowDownLeft;
            return <button type="button" key={i} className="flex min-h-14 w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-muted" onClick={() => select(other.id)}>
              <Arrow className="size-4 shrink-0" /><span>{other.label}<span className="block text-sm text-muted-foreground">{a.label} {label} {b.label}</span></span>
            </button>;
          })}
        </section>
      </SheetContent>}
    </Sheet>
  </div>;
}
