// MIT License. Copyright (c) 2026 Crucible (crucibleui.com). Adapted for Untl. See NOTICE.
import * as React from "react";

import { cn } from "@/lib/utils";

export interface IngotGridProps extends React.ComponentPropsWithoutRef<"div"> {
  /** IngotCell children (or any content). */
  children: React.ReactNode;
  /** Columns at the desktop (`lg`) breakpoint. Mobile is always 1 column, `sm` is 2. @default 4 */
  columns?: 2 | 3 | 4 | 5 | 6;
  /** Height of an implicit row in px - controls how tall a `rowSpan` step is. @default 140 */
  rowHeight?: number;
  /** Gap between cells, any CSS length or a number of px. @default 16 */
  gap?: number | string;
}

const COLUMN_CLASSES: Record<number, string> = {
  2: "lg:grid-cols-2",
  3: "lg:grid-cols-3",
  4: "lg:grid-cols-4",
  5: "lg:grid-cols-5",
  6: "lg:grid-cols-6",
};

/**
 * IngotGrid - a responsive bento layout primitive. Compose it with
 * `IngotCell` children that declare `colSpan`/`rowSpan` to build
 * magazine-style tile layouts. Base component for future marketing
 * sections - keep consumers to the `columns`/`gap` knobs and cell spans,
 * nothing structural.
 */
export function IngotGrid({
  children,
  className,
  style,
  columns = 4,
  rowHeight = 140,
  gap = 16,
  ...props
}: IngotGridProps) {
  return (
    <div
      data-crucible="ingot-grid"
      className={cn(
        "grid grid-cols-1 sm:grid-cols-2",
        COLUMN_CLASSES[columns] ?? COLUMN_CLASSES[4],
        className
      )}
      style={{
        gap: typeof gap === "number" ? `${gap}px` : gap,
        gridAutoRows: typeof rowHeight === "number" ? `minmax(${rowHeight}px, auto)` : rowHeight,
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}

export interface IngotCellProps extends React.ComponentPropsWithoutRef<"div"> {
  /** Cell content - any header/icon/title/description markup. */
  children?: React.ReactNode;
  /** Columns this cell spans at `lg` (clamped to 1 on mobile and 2 at `sm`). @default 1 */
  colSpan?: 1 | 2 | 3 | 4;
  /** Rows this cell spans. @default 1 */
  rowSpan?: 1 | 2 | 3;
}

// Spans collapse with the breakpoints so a wide cell never forces implicit
// overflow columns: 1 column on mobile, at most 2 at `sm`, the full span at `lg`.
const COL_SPAN_CLASSES: Record<number, string> = {
  1: "col-span-1",
  2: "col-span-1 sm:col-span-2",
  3: "col-span-1 sm:col-span-2 lg:col-span-3",
  4: "col-span-1 sm:col-span-2 lg:col-span-4",
};

const ROW_SPAN_CLASSES: Record<number, string> = {
  1: "row-span-1",
  2: "row-span-2",
  3: "row-span-3",
};

/** A single tile. Grow to fit the content even when two rows share a column. */
export function IngotCell({
  children,
  className,
  colSpan = 1,
  rowSpan = 1,
  ...props
}: IngotCellProps) {
  return (
    <div
      className={cn(
        "ingot-cell",
        "relative min-w-0 overflow-auto rounded-xl border bg-card p-5 text-card-foreground",
        COL_SPAN_CLASSES[colSpan] ?? COL_SPAN_CLASSES[1],
        ROW_SPAN_CLASSES[rowSpan] ?? ROW_SPAN_CLASSES[1],
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}
