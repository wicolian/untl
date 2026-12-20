// Untl kit: small SVG charts with no chart library, so a dashboard stays well under the page
// size limit. They take numbers you computed from real rows, follow the theme (chart-1 to
// chart-5) and dark mode, show a readout on hover or tap, and say so when there is no data.
import * as React from "react";
import { cn } from "@/lib/utils";

export type ChartPoint = { label: string; value: number };
export type ChartSeries = { key: string; label: string; color?: string };
export type ChartRow = { label: string } & Record<string, number | string>;

const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const colorAt = (i: number, given?: string) => given ?? COLORS[i % COLORS.length];
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

/** Width of the element, kept up to date. */
function useWidth<T extends HTMLElement>() {
  const ref = React.useRef<T>(null);
  const [width, setWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A round upper bound and 4 even ticks for an axis. */
function niceTicks(max: number) {
  if (max <= 0) return [0, 1, 2, 3, 4];
  const step0 = max / 4;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  return [0, 1, 2, 3, 4].map((i) => i * step);
}

function NoData({ height, text }: { height: number; text: string }) {
  return (
    <div
      className="flex items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground"
      style={{ height }}
    >
      {text}
    </div>
  );
}

type Common = {
  height?: number;
  /** Formats values in the axis and readout, e.g. (v) => `$${v}`. */
  format?: (value: number) => string;
  emptyText?: string;
  className?: string;
};

// Adapted from shadcn ChartTooltipContent (MIT, see NOTICE).
export function ChartTooltip({ x, label, items, format = plain.format }: { x?: number; label: string; items: { name: string; color: string; value: number }[]; format?: (v: number) => string }) {
  return (
    <div
      role="tooltip" aria-live="polite"
      className="pointer-events-none absolute top-0 z-10 grid w-40 max-w-full -translate-x-1/2 gap-1.5 break-words rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
      style={{ left: x == null ? "50%" : `clamp(min(50%, 5rem), ${x}px, max(50%, 100% - 5rem))` }}
    >
      <div className="mb-1 font-medium">{label}</div>
      {items.map((it) => (
        <div key={it.name} className="flex items-center gap-2">
          <span className="size-2 rounded-[2px]" style={{ background: it.color }} />
          <span className="text-muted-foreground">{it.name}</span>
          <span className="ml-auto font-medium tabular-nums">{format(it.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ series }: { series: ChartSeries[] }) {
  if (series.length < 2) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((s, i) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-[2px]" style={{ background: colorAt(i, s.color) }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

// A chart is a single tab stop, regardless of the number of points.
function keyboardReadout(count: number, active: number | null, select: (index: number | null) => void) {
  return {
    tabIndex: 0,
    role: "group",
    "aria-label": "Use the left and right arrow keys to inspect values",
    onFocus: () => select(0),
    onBlur: () => select(null),
    onKeyDown(e: React.KeyboardEvent) {
      if (e.key === "Escape") select(null);
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const next = active === null ? 0 : active + (e.key === "ArrowRight" ? 1 : -1);
      select(Math.max(0, Math.min(next, count - 1)));
    },
  };
}

const PAD = { top: 8, right: 8, bottom: 24, left: 40 };

/**
 * Bars by category. One series: data=[{label, value}]. Several (grouped or stacked): rows and series.
 */
export function BarChart({
  data,
  rows,
  series,
  stacked = false,
  height = 240,
  format = (v) => plain.format(v),
  emptyText = "No data yet",
  className,
}: Common & { data?: ChartPoint[]; rows?: ChartRow[]; series?: ChartSeries[]; stacked?: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = React.useState<number | null>(null);
  const s: ChartSeries[] = series ?? [{ key: "value", label: "Value" }];
  const r: ChartRow[] = rows ?? (data ?? []).map((d) => ({ label: d.label, value: d.value }));
  if (!r.length)
    return (
      <div ref={ref} className={cn("relative w-full", className)}>
        <NoData height={height} text={emptyText} />
      </div>
    );
  const totals = r.map((row) => (stacked ? s.reduce((a, k) => a + Math.max(0, num(row[k.key])), 0) : Math.max(0, ...s.map((k) => num(row[k.key])))));
  const ticks = niceTicks(Math.max(...totals));
  const top = ticks[4] || 1;
  const w = Math.max(0, width - PAD.left - PAD.right);
  const h = height - PAD.top - PAD.bottom;
  const band = w / r.length;
  const gap = Math.min(12, band * 0.25);
  const groupW = band - gap;
  const barW = stacked ? groupW : groupW / s.length;
  const y = (v: number) => PAD.top + h - (v / top) * h;
  const every = Math.ceil(r.length / Math.max(1, Math.floor(w / 56)));
  return (
    <div ref={ref} className={cn("relative w-full", className)}>
      {width > 0 && (
        <svg width={width} height={height} {...keyboardReadout(r.length, hover, setHover)} className="block overflow-visible" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="stroke-border" strokeDasharray={t ? "2 3" : undefined} />
              <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {compact.format(t)}
              </text>
            </g>
          ))}
          {r.map((row, i) => {
            const x0 = PAD.left + i * band + gap / 2;
            let base = 0;
            return (
              <g key={i} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
                <rect x={PAD.left + i * band} y={PAD.top} width={band} height={h} fill="transparent" />
                {hover === i && <rect x={PAD.left + i * band} y={PAD.top} width={band} height={h} className="fill-muted" />}
                {s.map((k, j) => {
                  const v = Math.max(0, num(row[k.key]));
                  const yTop = y(base + v);
                  const rect = (
                    <rect
                      key={k.key}
                      x={stacked ? x0 : x0 + j * barW}
                      y={yTop}
                      width={Math.max(1, barW - (stacked ? 0 : 2))}
                      height={Math.max(0, y(base) - yTop)}
                      rx={Math.min(4, barW / 4)}
                      fill={colorAt(j, k.color)}
                      className="motion-safe:transition-[y,height] duration-500 ease-out"
                    />
                  );
                  if (stacked) base += v;
                  return rect;
                })}
                {i % every === 0 && (
                  <text x={x0 + groupW / 2} y={height - 6} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                    {row.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {hover !== null && r[hover] && (
        <ChartTooltip
          x={Math.min(Math.max(PAD.left + (hover + 0.5) * band, 70), width - 70)}
          label={String(r[hover].label)}
          items={s.map((k, j) => ({ name: k.label, color: colorAt(j, k.color), value: num(r[hover][k.key]) }))}
          format={format}
        />
      )}
      <Legend series={s} />
    </div>
  );
}

/** A line (or filled area) over time or order. One series: data. Several: rows and series. */
export function LineChart({
  data,
  rows,
  series,
  area = true,
  height = 240,
  format = (v) => plain.format(v),
  emptyText = "No data yet",
  className,
}: Common & { data?: ChartPoint[]; rows?: ChartRow[]; series?: ChartSeries[]; area?: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = React.useState<number | null>(null);
  const uid = React.useId().replace(/:/g, "");
  const s: ChartSeries[] = series ?? [{ key: "value", label: "Value" }];
  const r: ChartRow[] = rows ?? (data ?? []).map((d) => ({ label: d.label, value: d.value }));
  if (!r.length)
    return (
      <div ref={ref} className={cn("relative w-full", className)}>
        <NoData height={height} text={emptyText} />
      </div>
    );
  const ticks = niceTicks(Math.max(...r.flatMap((row) => s.map((k) => num(row[k.key])))));
  const top = ticks[4] || 1;
  const w = Math.max(0, width - PAD.left - PAD.right);
  const h = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (r.length === 1 ? w / 2 : (i / (r.length - 1)) * w);
  const y = (v: number) => PAD.top + h - (Math.max(0, v) / top) * h;
  const every = Math.ceil(r.length / Math.max(1, Math.floor(w / 56)));
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - box.left - PAD.left) / Math.max(1, w)) * (r.length - 1));
    setHover(Math.min(r.length - 1, Math.max(0, i)));
  };
  return (
    <div ref={ref} className={cn("relative w-full", className)}>
      {width > 0 && (
        <svg width={width} height={height} {...keyboardReadout(r.length, hover, setHover)} className="block touch-pan-y overflow-visible" onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}>
          <defs>
            {s.map((k, j) => (
              <linearGradient key={k.key} id={`${uid}-${j}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={colorAt(j, k.color)} stopOpacity={0.22} />
                <stop offset="100%" stopColor={colorAt(j, k.color)} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="stroke-border" strokeDasharray={t ? "2 3" : undefined} />
              <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {compact.format(t)}
              </text>
            </g>
          ))}
          {r.map((row, i) =>
            i % every === 0 ? (
              <text key={i} x={x(i)} y={height - 6} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                {row.label}
              </text>
            ) : null,
          )}
          {s.map((k, j) => {
            const pts = r.map((row, i) => `${x(i)},${y(num(row[k.key]))}`);
            const line = "M" + pts.join("L");
            return (
              <g key={k.key}>
                {area && <path d={`${line}L${x(r.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={`url(#${uid}-${j})`} />}
                <path d={line} fill="none" stroke={colorAt(j, k.color)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            );
          })}
          {hover !== null && r[hover] && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + h} className="stroke-foreground/30" />
              {s.map((k, j) => (
                <circle key={k.key} cx={x(hover)} cy={y(num(r[hover][k.key]))} r={4} fill={colorAt(j, k.color)} className="stroke-background" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
      )}
      {hover !== null && r[hover] && (
        <ChartTooltip
          x={Math.min(Math.max(x(hover), 70), width - 70)}
          label={String(r[hover].label)}
          items={s.map((k, j) => ({ name: k.label, color: colorAt(j, k.color), value: num(r[hover][k.key]) }))}
          format={format}
        />
      )}
      <Legend series={s} />
    </div>
  );
}

/** Parts of a whole as a ring, with the total in the middle and a legend with shares. */
export function DonutChart({
  data,
  size = 180,
  label = "Total",
  format = (v) => plain.format(v),
  emptyText = "No data yet",
  className,
}: { data: (ChartPoint & { color?: string })[]; size?: number; label?: string; format?: (v: number) => string; emptyText?: string; className?: string }) {
  const [hover, setHover] = React.useState<number | null>(null);
  const items = data.filter((d) => num(d.value) > 0);
  const total = items.reduce((a, d) => a + num(d.value), 0);
  if (!total) return <NoData height={size} text={emptyText} />;
  const r = size / 2 - 10;
  const c = 2 * Math.PI * r;
  let at = 0;
  return (
    <div className={cn("flex flex-wrap items-center gap-6", className)}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" className="stroke-muted" strokeWidth={14} />
          {items.map((d, i) => {
            const len = (num(d.value) / total) * c;
            const seg = (
              <circle
                key={d.label}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={colorAt(i, d.color)}
                strokeWidth={hover === i ? 18 : 14}
                strokeDasharray={`${Math.max(0, len - 2)} ${c}`}
                strokeDashoffset={-at}
                opacity={hover === null || hover === i ? 1 : 0.35}
                className="motion-safe:transition-[opacity,stroke-width] duration-200"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            );
            at += len;
            return seg;
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-xl font-semibold tabular-nums">{format(hover === null || !items[hover] ? total : num(items[hover].value))}</span>
          <span className="max-w-[70%] truncate text-xs text-muted-foreground">{hover === null || !items[hover] ? label : items[hover].label}</span>
        </div>
      </div>
      <ul className="flex min-w-40 flex-1 flex-col gap-1.5 text-sm">
        {items.map((d, i) => (
          <li key={d.label} className="flex items-center gap-2" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: colorAt(i, d.color) }} />
            <span className="min-w-0 truncate">{d.label}</span>
            <span className="ml-auto tabular-nums text-muted-foreground">{Math.round((num(d.value) / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Adapted from the shadcn chart examples (MIT, Copyright (c) 2023 shadcn).
// Keep the circle grid, label and tooltip patterns with offline SVG primitives.
type Slice = ChartPoint & { color?: string };
type RoundProps = Omit<Common, "height"> & { data: Slice[]; size?: number };

function inspect(index: number, select: (value: number | null) => void) {
  return {
    onPointerEnter: () => select(index),
    onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === "mouse") select(null); },
    onClick: () => select(index),
    onFocus: () => select(index),
    onBlur: () => select(null),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Escape") select(null); },
  };
}

export function PieChart({ data, size = 200, format = plain.format, className, emptyText = "No data yet" }: RoundProps) {
  const [active, select] = React.useState<number | null>(null);
  const slices = data.filter(d => num(d.value) > 0);
  const total = slices.reduce((sum, d) => sum + d.value, 0);
  if (!total) return <NoData height={size} text={emptyText} />;
  const selected = active === null ? undefined : slices[active];
  const share = (d: Slice) => 100 * d.value / total;
  const showShare = !/[%٪％]/.test(format(slices[0].value));
  let offset = 0;
  return (
    <div className={cn("flex flex-wrap items-center justify-center gap-6", className)}>
      <div className="relative max-w-full" style={{ width: size }}>
        <svg viewBox="0 0 200 200" aria-hidden className="block w-full -rotate-90">
          {slices.map((d, i) => {
            const start = offset;
            offset += share(d);
            return <circle key={i} cx={100} cy={100} r={49} pathLength={100}
              fill="none" strokeWidth={98} stroke={colorAt(i, d.color)}
              strokeDasharray={`${share(d)} 100`} strokeDashoffset={-start}
              opacity={!selected || active === i ? 1 : 0.45} {...inspect(i, select)} />;
          })}
        </svg>
        {selected && active !== null && <ChartTooltip label={selected.label} format={format}
          items={[{ name: "Value", color: colorAt(active, selected.color), value: selected.value }]} />}
      </div>
      <ul className="min-w-0 grow basis-40">
        {slices.map((d, i) => (
          <li key={i}>
            <button type="button" className={cn("flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm", active === i && "bg-muted")}
              {...inspect(i, select)}>
              <span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorAt(i, d.color) }} />
              <span className="min-w-0 break-words">{d.label}</span>
              <span className="ml-auto tabular-nums">{format(d.value)}</span>
              {showShare && <span className="min-w-12 text-right tabular-nums text-muted-foreground">{plain.format(share(d))}%</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RadarChart({ data, max, size = 300, format = plain.format, className, emptyText = "Add at least three measures" }: RoundProps & { max?: number }) {
  const [active, select] = React.useState<number | null>(null);
  if (data.length < 3) return <NoData height={size} text={emptyText} />;
  if (data.some(d => !Number.isFinite(d.value) || d.value < 0))
    return <NoData height={size} text="Use non-negative values on the same scale" />;
  const upper = Math.max(num(max), ...data.map(d => d.value)) || 1;
  const point = (i: number, radius: number) => {
    const angle = 2 * Math.PI * i / data.length;
    return { x: 160 + Math.sin(angle) * radius, y: 160 - Math.cos(angle) * radius };
  };
  const points = data.map((d, i) => point(i, d.value / upper * 108));
  const selected = active === null ? undefined : data[active];
  return (
    <div className={cn("relative mx-auto max-w-full", className)} style={{ width: size }}>
      <svg viewBox="0 0 320 320" className="block w-full" role="group" aria-label={`Radar, scale 0 to ${format(upper)}`}>
        {[27,54,81,108].map(r => <circle key={r} cx={160} cy={160} r={r} fill="none" className="stroke-border" />)}
        {data.map((_, i) => {
          const end = point(i, 108);
          return <line key={i} x1={160} y1={160} x2={end.x} y2={end.y} className="stroke-border" />;
        })}
        <polygon points={points.map(p => `${p.x},${p.y}`).join(" ")} fill={COLORS[0]} fillOpacity={0.22} stroke={COLORS[0]} strokeWidth={2} />
        {data.map((d, i) => {
          const pos = points[i];
          const label = point(i, 126);
          const chars = Array.from(d.label);
          return (
            <g key={i} role="img" tabIndex={0} aria-label={`${d.label}: ${format(d.value)}`} {...inspect(i, select)}>
              <circle cx={pos.x} cy={pos.y} r={active === i ? 6 : 4} fill={COLORS[0]} className="stroke-card" strokeWidth={2} />
              <circle cx={pos.x} cy={pos.y} r={14} fill="transparent" />
              <text {...label} textAnchor="middle" dy=".35em" fontSize={12} className="fill-foreground">
                {chars.length > 8 ? chars.slice(0, 7).join("") + "…" : d.label}
              </text>
            </g>
          );
        })}
      </svg>
      {selected && <ChartTooltip label={selected.label} format={format}
        items={[{name: "Value", color: COLORS[0], value: selected.value}]} />}
    </div>
  );
}

export function RadialChart({ value, max, label, size = 180, format = plain.format, className, emptyText = "Set a positive goal" }:
  Omit<Common, "height"> & { value: number; max: number; label: string; size?: number }) {
  const [active, select] = React.useState<number | null>(null);
  if (num(max) <= 0 || !Number.isFinite(value) || value < 0) return <NoData height={size} text={emptyText} />;
  const progress = Math.min(100, 100 * value / max);
  return (
    <div className={cn("relative mx-auto max-w-full", className)} style={{width:size}}
      tabIndex={0} role="img" aria-label={`${label}: ${format(value)} of ${format(max)}`} {...inspect(0, select)}>
      <svg viewBox="0 0 200 200" aria-hidden className="block w-full -rotate-90">
        <circle cx={100} cy={100} r={86} fill="none" className="stroke-muted" strokeWidth={16} />
        {progress > 0 && <circle cx={100} cy={100} r={86} fill="none" stroke={COLORS[0]} strokeWidth={16}
          pathLength={100} strokeDasharray={`${progress} 100`} strokeLinecap="round" />}
      </svg>
      <div className="absolute inset-[17%] flex flex-col items-center justify-center text-center text-xs text-muted-foreground">
        <strong className="max-w-full truncate text-2xl font-semibold tracking-tight text-foreground tabular-nums">{format(value)}</strong>
        <span className="max-w-full truncate">{label}</span>
        <span className="max-w-full truncate">of {format(max)}</span>
      </div>
      {active !== null && <ChartTooltip label={label} items={[{name:"Progress", color:COLORS[0], value:100 * value / max}]}
        format={v => plain.format(v) + "%"} />}
    </div>
  );
}

/** A tiny trend line for a stat card or a table cell. */
export function Sparkline({ values, width = 96, height = 28, color = "var(--chart-1)", className }: { values: number[]; width?: number; height?: number; color?: string; className?: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / span) * (height - 4)}`);
  return (
    <svg width={width} height={height} className={cn("block overflow-visible", className)} aria-hidden>
      <path d={"M" + pts.join("L")} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
