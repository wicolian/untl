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

function Readout({ x, label, items, format }: { x: number; label: string; items: { name: string; color: string; value: number }[]; format: (v: number) => string }) {
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 min-w-32 -translate-x-1/2 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
      style={{ left: x }}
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
        <svg width={width} height={height} className="block overflow-visible" onMouseLeave={() => setHover(null)}>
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
                      className="transition-[y,height] duration-500 ease-out"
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
        <Readout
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
        <svg width={width} height={height} className="block touch-pan-y overflow-visible" onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}>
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
          {hover !== null && (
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
        <Readout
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
                className="transition-all duration-300"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            );
            at += len;
            return seg;
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-xl font-semibold tabular-nums">{format(hover === null ? total : num(items[hover].value))}</span>
          <span className="max-w-[70%] truncate text-xs text-muted-foreground">{hover === null ? label : items[hover].label}</span>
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
