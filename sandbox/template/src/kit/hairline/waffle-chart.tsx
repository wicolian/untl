// MIT License. Copyright (c) 2026 Hairline UI. Adapted for Untl. See NOTICE.
"use client";

import * as React from "react";
import { NumberRoll } from "./number-roll";
import { TextMorph } from "./text-morph";
import {
  computeWaffleLayout,
  type WaffleSegment,
} from "./waffle-chart-layout";
import { INTERACTION_FOCUS, useInteractionReducedMotion } from "./ui-interaction-motion";

export { computeWaffleLayout, WAFFLE_COLORS } from "./waffle-chart-layout";
export type {
  ComputedWaffleSegment,
  WaffleCell,
  WaffleLayout,
  WaffleSegment,
} from "./waffle-chart-layout";

/* ─────────────────────────────────────────────────────────
 * WAFFLE CHART: tactile 10x10 hairline unit-share matrix
 *
 *   form       editorial horizontal split: crisp 10x10 square
 *              100-cell matrix on the left paired with a rolling
 *              focal percentage readout & breakdown rows on right
 *   signature  every cell equals exactly 1% (Hamilton rounding to
 *              100); hovering or pinning any cell or segment row
 *              triggers a subtle staggered scale spotlight across
 *              its exact cells while dimming sibling segments
 *   palette    vivid --chart-1..5 tokens for filled segments and
 *              crisp 1px empty hairline cells for open capacity
 * ───────────────────────────────────────────────────────── */

export interface WaffleChartProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  title: string;
  subtitle?: string;
  segments: readonly WaffleSegment[];
  /** Unit label for exact totals (e.g. "$", "seats", "reqs"). */
  prefix?: string;
  suffix?: string;
  /** Initial fill orientation ("rows" | "columns"). */
  defaultOrientation?: "rows" | "columns";
}

const INT_FMT: Intl.NumberFormatOptions = { maximumFractionDigits: 0 };

function fmtUnit(v: number, prefix: string, suffix: string): string {
  const abs = Math.abs(v);
  if (abs >= 1000 && prefix === "$") {
    const k = abs / 1000;
    return `${prefix}${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `${prefix}${Math.round(abs).toLocaleString("en-US")}${suffix ? ` ${suffix}` : ""}`;
}

export function WaffleChart({
  title,
  subtitle,
  segments,
  prefix = "",
  suffix = "",
  defaultOrientation = "rows",
  className = "",
  ...rest
}: WaffleChartProps) {
  const reduced = useInteractionReducedMotion();
  const [orientation, setOrientation] = React.useState<"rows" | "columns">(defaultOrientation);
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);
  const [pinnedId, setPinnedId] = React.useState<string | null>(null);

  const layout = React.useMemo(
    () => computeWaffleLayout(segments, orientation),
    [segments, orientation],
  );

  const activeId = hoveredId ?? pinnedId;
  const activeSegment =
    (activeId ? layout.segments.find((s) => s.id === activeId) : null) ??
    layout.segments.find((s) => !s.empty) ??
    layout.segments[0] ??
    null;

  function togglePin(id: string) {
    setPinnedId((prev) => (prev === id ? null : id));
  }

  return (
    <div className={`w-full max-w-[600px] ${className}`} {...rest}>
      <div data-natural-width="" className="grid grid-cols-[minmax(0,600px)]">
        <div />
      </div>
      <div className="@container w-full">
        <div className="rounded-xl border border-border bg-card p-4 text-card-foreground @[26rem]:p-5">
          {/* Minimal top bar: title on left, subtle Rows/Cols orientation switch on right */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13.5px] font-medium text-foreground">
              <span>{title}</span>
              {subtitle ? (
                <span className="text-xs font-normal text-muted-foreground">/ {subtitle}</span>
              ) : null}
            </div>

            <div
              role="tablist"
              aria-label="Waffle fill direction"
              className="inline-flex shrink-0 items-center rounded-full bg-muted/65 p-0.5 text-[11px]"
            >
              {(["rows", "columns"] as const).map((dir) => {
                const selected = orientation === dir;
                return (
                  <button
                    key={dir}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setOrientation(dir)}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                      selected ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"
                    } ${INTERACTION_FOCUS}`}
                  >
                    {dir === "rows" ? "Rows" : "Cols"}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Editorial split: 10x10 square matrix + focal percentage & breakdown rows */}
          <div className="mt-4 flex flex-col gap-5 @[30rem]:flex-row @[30rem]:items-center @[30rem]:gap-7">
            {/* 10x10 Waffle Matrix (1 cell = 1%) */}
            <div
              className="mx-auto w-full max-w-[236px] shrink-0 @[30rem]:mx-0 @[30rem]:w-[228px]"
              onPointerLeave={() => setHoveredId(null)}
            >
              <div
                role="group"
                aria-label={`${title} 10 by 10 unit grid`}
                className="grid aspect-square w-full grid-cols-10 gap-[4px]"
              >
                {layout.cells.map((cell) => {
                  const isFocusedSeg = activeId !== null && activeId === cell.segmentId;
                  const dimmed = activeId !== null && !isFocusedSeg;
                  const delayMs = reduced ? 0 : Math.min(180, cell.orderInSegment * 5);

                  return (
                    <button
                      key={cell.index}
                      type="button"
                      tabIndex={-1}
                      aria-label={`${cell.segmentLabel}: 1%`}
                      onPointerEnter={(e) => {
                        if (e.pointerType === "mouse") setHoveredId(cell.segmentId);
                      }}
                      onClick={() => togglePin(cell.segmentId)}
                      style={{
                        backgroundColor: cell.empty ? "transparent" : cell.color,
                        opacity: dimmed ? (cell.empty ? 0.25 : 0.2) : 1,
                        transform: isFocusedSeg ? "scale(1.1)" : "scale(1)",
                        transition: reduced
                          ? "none"
                          : `transform 260ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms, opacity 200ms ease, background-color 220ms ease`,
                      }}
                      className={`cursor-pointer rounded-[4px] ${
                        cell.empty ? "border border-foreground/20 bg-muted/20" : ""
                      }`}
                    />
                  );
                })}
              </div>

              <div className="mt-2 flex items-center justify-between text-[10.5px] text-muted-foreground/80">
                <span>1 square = 1%</span>
                <span className="font-mono tabular-nums">
                  {fmtUnit(layout.total, prefix, suffix)} total
                </span>
              </div>
            </div>

            {/* Right column: Focal percentage readout + clickable segment breakdown */}
            <div className="min-w-0 flex-1">
              {activeSegment ? (
                <div className="mb-3.5">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span
                      aria-hidden="true"
                      style={{
                        backgroundColor: activeSegment.empty ? "transparent" : activeSegment.color,
                      }}
                      className={`size-2 shrink-0 rounded-[2px] ${
                        activeSegment.empty ? "border border-foreground/35" : ""
                      }`}
                    />
                    <span className="font-medium text-foreground">
                      <TextMorph>{activeSegment.label}</TextMorph>
                    </span>
                    {pinnedId === activeSegment.id ? (
                      <button
                        type="button"
                        onClick={() => setPinnedId(null)}
                        className={`ml-auto cursor-pointer rounded-full bg-muted px-2 py-0.5 text-[10.5px] text-foreground hover:bg-accent ${INTERACTION_FOCUS}`}
                      >
                        Reset
                      </button>
                    ) : null}
                  </div>

                  <div className="mt-1.5 flex items-baseline gap-2.5">
                    <div className="flex items-baseline text-[34px] font-medium leading-none tracking-[-0.04em] text-foreground">
                      <NumberRoll value={activeSegment.cells} duration={280} format={INT_FMT} />
                      <span className="ml-0.5 text-[20px] font-normal text-muted-foreground">%</span>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {activeSegment.detail ?? fmtUnit(activeSegment.value, prefix, suffix)}
                    </span>
                  </div>
                </div>
              ) : null}

              {/* Segment rows */}
              <div className="space-y-1" role="group" aria-label="Segments">
                {layout.segments.map((seg) => {
                  const isActive = activeId === seg.id;
                  const isPinned = pinnedId === seg.id;
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      aria-pressed={isPinned}
                      onPointerEnter={(e) => {
                        if (e.pointerType === "mouse") setHoveredId(seg.id);
                      }}
                      onPointerLeave={() => setHoveredId(null)}
                      onClick={() => togglePin(seg.id)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                        isActive ? "bg-muted/65" : "hover:bg-muted/35"
                      } ${INTERACTION_FOCUS}`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: seg.empty ? "transparent" : seg.color }}
                          className={`size-2.5 shrink-0 rounded-[3px] ${
                            seg.empty ? "border border-foreground/35" : ""
                          }`}
                        />
                        <span className="truncate font-medium text-foreground">{seg.label}</span>
                      </div>

                      <div className="flex shrink-0 items-baseline gap-2.5 font-mono text-[11px] tabular-nums">
                        <span className="text-muted-foreground">
                          {seg.detail ?? fmtUnit(seg.value, prefix, suffix)}
                        </span>
                        <span className="w-8 text-right font-medium text-foreground">{seg.cells}%</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
