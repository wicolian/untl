// MIT License. Copyright (c) 2026 Hairline UI. Adapted for Untl. See NOTICE.
export interface WaffleSegment {
  id: string;
  label: string;
  value: number;
  /** Optional short descriptor (e.g. "$47.1k", "412k reqs"). */
  detail?: string;
  /** Optional index into --chart-1..5 tokens. */
  colorIndex?: number;
  /** Marks unallocated / open capacity rendered as crisp empty hairline cells. */
  empty?: boolean;
}

export interface ComputedWaffleSegment extends WaffleSegment {
  color: string;
  /** Exact integer cell count out of 100 (guaranteed to sum to 100). */
  cells: number;
  /** Exact floating-point percentage (0..100). */
  exactPct: number;
}

export interface WaffleCell {
  index: number;
  row: number;
  col: number;
  segmentId: string;
  segmentLabel: string;
  color: string;
  empty: boolean;
  /** Local index within its own segment (used for subtle staggered spotlight). */
  orderInSegment: number;
}

export interface WaffleLayout {
  segments: ComputedWaffleSegment[];
  cells: WaffleCell[];
  total: number;
}

export const WAFFLE_COLORS = [
  "var(--chart-1)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-2)",
  "var(--chart-5)",
] as const;

export function computeWaffleLayout(
  segments: readonly WaffleSegment[],
  orientation: "rows" | "columns" = "rows",
): WaffleLayout {
  const safe = segments.filter((s) => s.value > 0);
  const total = safe.reduce((acc, s) => acc + s.value, 0);

  if (total <= 0) {
    return { segments: [], cells: [], total: 0 };
  }

  // Largest-Remainder (Hamilton) method so integer cell counts ALWAYS sum to exactly 100
  const raw = safe.map((seg, idx) => {
    const exactPct = (seg.value / total) * 100;
    const floor = Math.floor(exactPct);
    const remainder = exactPct - floor;
    const colorIdx = seg.colorIndex !== undefined ? seg.colorIndex : idx;
    return {
      ...seg,
      color: seg.empty ? "transparent" : WAFFLE_COLORS[Math.abs(colorIdx) % WAFFLE_COLORS.length],
      exactPct,
      cells: floor,
      remainder,
    };
  });

  let allocated = raw.reduce((acc, r) => acc + r.cells, 0);
  const byRemainder = raw.map((r, i) => ({ i, remainder: r.remainder })).sort((a, b) => b.remainder - a.remainder);
  let cursor = 0;
  while (allocated < 100 && byRemainder.length > 0) {
    raw[byRemainder[cursor % byRemainder.length].i].cells += 1;
    allocated += 1;
    cursor += 1;
  }

  const computedSegments: ComputedWaffleSegment[] = raw.map((r) => ({
    id: r.id,
    label: r.label,
    value: r.value,
    detail: r.detail,
    colorIndex: r.colorIndex,
    empty: r.empty,
    color: r.color,
    exactPct: r.exactPct,
    cells: r.cells,
  }));

  // Build ordered 100-slot stream
  const stream: { seg: ComputedWaffleSegment; orderInSegment: number }[] = [];
  for (const seg of computedSegments) {
    for (let k = 0; k < seg.cells; k++) {
      stream.push({ seg, orderInSegment: k });
    }
  }

  // Map 100 cells into 10x10 visual grid (either row-major top-to-bottom or column-major left-to-right)
  const cells: WaffleCell[] = new Array(100);
  for (let gridPos = 0; gridPos < 100; gridPos++) {
    const row = Math.floor(gridPos / 10);
    const col = gridPos % 10;
    const streamIdx = orientation === "columns" ? col * 10 + (9 - row) : gridPos;
    const entry = stream[streamIdx] ?? stream[stream.length - 1];
    cells[gridPos] = {
      index: gridPos,
      row,
      col,
      segmentId: entry.seg.id,
      segmentLabel: entry.seg.label,
      color: entry.seg.color,
      empty: Boolean(entry.seg.empty),
      orderInSegment: entry.orderInSegment,
    };
  }

  return {
    segments: computedSegments,
    cells,
    total,
  };
}
