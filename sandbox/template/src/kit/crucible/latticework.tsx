// MIT License. Copyright (c) 2026 Crucible (crucibleui.com). Adapted for Untl. See NOTICE.
"use client";

import { useCanvasPalette } from "./palette";
import * as React from "react";

import { cn } from "@/lib/utils";
import { useReducedMotion } from "./use-reduced-motion";
import { useVisibilityPause } from "./use-visibility-pause";

export type LatticeworkFalloff = "linear" | "exponential" | "gaussian";

/** Imperative verbs exposed through the `ref` prop. */
export interface LatticeworkHandle {
  /**
   * Land a hammer-strike at `(x, y)` - fractions of the element, `0,0`
   * top-left. Defaults to the center. Calls stack (up to six rings in flight).
   * No-op while paused, under reduced motion, or when `strikeStrength` is 0.
   */
  strike: (x?: number, y?: number) => void;
}

export interface LatticeworkProps extends React.ComponentPropsWithoutRef<"div"> {
  /** Imperative handle - see {@link LatticeworkHandle}. */
  ref?: React.Ref<LatticeworkHandle>;
  /** Spacing between dots in px. Default 34. */
  spacing?: number;
  /** Resting dot radius in px. Default 1.4. */
  dotRadius?: number;
  /** Proximity radius in px within which dots warm up. Default 180. */
  radius?: number;
  /** Shape of the heat falloff curve across the proximity radius. Default "gaussian". */
  falloff?: LatticeworkFalloff;
  /** Cold → mid → hot color ramp. Defaults to muted → accent → ink. */
  colors?: [string, string, string];
  /** How quickly dots ease toward their target heat, 0-1 per frame at 60fps. Default 0.12. */
  responsiveness?: number;
  /** devicePixelRatio ceiling. Default 2. */
  dpr?: number;
  /**
   * Pointer-down "hammer-strike" strength: an expanding ring of displacement
   * and temporary heat radiates from the strike point. 0 disables strikes.
   * On coarse pointers a tap lands one strike. Default 1.
   */
  strikeStrength?: number;
  /**
   * Freeze the field - pointer heat and strikes stop and it settles on the
   * same static, gently lit resting frame used under reduced motion.
   */
  paused?: boolean;
  /**
   * Idle autoplay: after ~1.5s with no real pointer, a seeded ghost pointer
   * drifts over the grid on a slow Lissajous path, warming the dots it passes
   * and landing an occasional strike, so the field never looks dead in
   * thumbnails and heroes. The real pointer takes over instantly. Never runs
   * under reduced motion. Default true.
   */
  idle?: boolean;
}

interface Strike {
  x: number;
  y: number;
  born: number;
}

/** Lifetime of one strike ring, seconds. */
const STRIKE_LIFE = 1.3;
/** Most strike rings in flight at once. */
const MAX_STRIKES = 6;
/** Ghost takes over this long (ms) after the last real pointer activity. */
const GHOST_DELAY_MS = 1500;
/** Ghost heat relative to a real pointer - present, but deliberate. */
const GHOST_PRESENCE = 0.75;

interface Internals {
  ctx: CanvasRenderingContext2D;
  cols: number;
  rows: number;
  heat: Float32Array;
  pointer: [number, number] | null;
  /** Idle ghost pointer (device px), used only while `pointer` is null. */
  ghost: [number, number];
  /** Eased 0-1 ghost presence. */
  ghostAmt: number;
  nextGhostStrike: number;
  strikes: Strike[];
  time: number;
  width: number;
  height: number;
  spacing: number;
  dotRadius: number;
  radius: number;
  falloff: LatticeworkFalloff;
  cold: [number, number, number];
  mid: [number, number, number];
  hot: [number, number, number];
  responsiveness: number;
  strikeStrength: number;
}

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace("#", "").trim();
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const int = parseInt(h, 16);
  if (Number.isNaN(int) || h.length !== 6) return [82, 82, 91];
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

function falloffCurve(t: number, kind: LatticeworkFalloff): number {
  // t is normalized distance, 0 = on top of the dot, 1 = at the radius edge.
  const c = Math.min(Math.max(1 - t, 0), 1);
  switch (kind) {
    case "linear":
      return c;
    case "exponential":
      return c * c;
    case "gaussian":
    default:
      return Math.exp(-(t * t) * 4);
  }
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function rampColor(
  heat: number,
  cold: [number, number, number],
  mid: [number, number, number],
  hot: [number, number, number]
): [number, number, number] {
  if (heat <= 0.5) return mixRgb(cold, mid, heat * 2);
  return mixRgb(mid, hot, (heat - 0.5) * 2);
}

function layoutGrid(it: Internals, width: number, height: number, spacing: number) {
  it.width = width;
  it.height = height;
  it.spacing = spacing;
  it.cols = Math.max(1, Math.floor(width / spacing) + 1);
  it.rows = Math.max(1, Math.floor(height / spacing) + 1);
  it.heat = new Float32Array(it.cols * it.rows);
}

/** Baseline diagonal lift so the resting field never reads as a black void. */
function restingGradient(rx: number, ry: number, cols: number, rows: number): number {
  return Math.max(0, 1 - (Math.abs(rx / cols - 0.5) + Math.abs(ry / rows - 0.5)) * 1.1);
}

function draw(it: Internals, staticFrame: boolean, dt: number) {
  const { ctx, cols, rows, spacing, dotRadius, radius, pointer, strikes } = it;
  ctx.clearRect(0, 0, it.width, it.height);

  // Prune spent strike rings before the dot pass.
  if (strikes.length > 0) {
    for (let i = strikes.length - 1; i >= 0; i--) {
      if (it.time - strikes[i].born > STRIKE_LIFE) strikes.splice(i, 1);
    }
  }
  const ringSpeed = radius * 3.2; // px/s - the hammer wave front
  const ringWidth = Math.max(radius * 0.32, spacing * 1.4);

  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const idx = ry * cols + rx;
      const x = rx * spacing;
      const y = ry * spacing;

      let target = 0;
      if (staticFrame) {
        // Aesthetic resting frame: a gentle diagonal silver-to-white gradient
        // across the field instead of a flat, lifeless grid of identical dots.
        target = restingGradient(rx, ry, cols, rows) * 0.35;
      } else {
        // Live idle floor: a fainter version of the same gradient, so the
        // stage never reads empty before the pointer arrives.
        target = restingGradient(rx, ry, cols, rows) * 0.16;
        const src = pointer ?? (it.ghostAmt > 0.01 ? it.ghost : null);
        if (src) {
          const gain = pointer ? 1 : it.ghostAmt * GHOST_PRESENCE;
          const dx = x - src[0];
          const dy = y - src[1];
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist <= radius) {
            target = Math.max(target, falloffCurve(dist / radius, it.falloff) * gain);
          }
        }
      }

      const prev = it.heat[idx];
      const ease = staticFrame ? 1 : 1 - Math.pow(1 - it.responsiveness, Math.max(dt, 1) / 16.7);
      let next = prev + (target - prev) * ease;

      // Hammer-strike rings: an expanding wave front displaces each dot
      // radially as it passes and leaves temporary heat behind (which then
      // cools through the same easing as pointer warmth).
      let ox = 0;
      let oy = 0;
      if (!staticFrame && strikes.length > 0 && it.strikeStrength > 0) {
        for (let si = 0; si < strikes.length; si++) {
          const s = strikes[si];
          const age = it.time - s.born;
          if (age < 0) continue;
          const decay = Math.max(1 - age / STRIKE_LIFE, 0);
          const ringR = age * ringSpeed;
          const dx = x - s.x;
          const dy = y - s.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const rel = (dist - ringR) / ringWidth;
          const band = Math.exp(-rel * rel);
          if (band < 0.01) continue;
          const amt = band * decay * it.strikeStrength;
          next = Math.min(next + amt * 0.85, 1);
          ox += (dx / dist) * amt * spacing * 0.45;
          oy += (dy / dist) * amt * spacing * 0.45;
        }
      }
      it.heat[idx] = next;

      const [r, g, b] = rampColor(next, it.cold, it.mid, it.hot);
      const radiusPx = dotRadius + next * dotRadius * 1.8;
      const alpha = 0.5 + next * 0.5;

      if (next > 0.03) {
        ctx.save();
        ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${Math.min(next, 1)})`;
        ctx.shadowBlur = 10 * next;
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(x + ox, y + oy, radiusPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.5)`;
        ctx.beginPath();
        ctx.arc(x + ox, y + oy, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/**
 * Latticework - a cool-steel dot grid, flat at rest, whose neutral silver
 * dots heat toward white and then cyan as the cursor approaches, with a
 * configurable falloff curve for how sharply the glow drops off with
 * distance. Pointer-down strikes the field: an expanding ring of
 * displacement and temporary glow radiates from the strike point (several
 * strikes can coexist). Under reduced motion / paused it renders one static,
 * gently lit diagonal frame instead of a flat, lifeless grid - and takes
 * no strikes.
 */
export function Latticework({
  spacing = 34,
  dotRadius = 1.4,
  radius = 180,
  falloff = "gaussian",
  colors: customColors,
  responsiveness = 0.12,
  dpr = 2,
  strikeStrength = 1,
  paused = false,
  idle = true,
  ref,
  className,
  ...props
}: LatticeworkProps) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const internalsRef = React.useRef<Internals | null>(null);
  const { muted, accent, ink } = useCanvasPalette();
  const colors = customColors?.length ? customColors : [muted, accent, ink];
  const reducedMotion = useReducedMotion();
  const staticFrame = paused || reducedMotion;
  const staticFrameRef = React.useRef(staticFrame);
  staticFrameRef.current = staticFrame;
  const lastElapsedRef = React.useRef(0);
  const idleRef = React.useRef(idle);
  idleRef.current = idle;
  // performance.now() of the last real pointer activity; -Infinity = never.
  const lastRealPointerRef = React.useRef(-Infinity);

  const tick = React.useCallback(
    (elapsed: number) => {
      const it = internalsRef.current;
      if (!it) return;
      // useVisibilityPause restarts `elapsed` at 0 whenever its `paused` option
      // flips; re-seat so the first frame after a resume steps by 0, not backwards.
      if (elapsed < lastElapsedRef.current) lastElapsedRef.current = elapsed;
      const dt = (elapsed - lastElapsedRef.current) * 1000;
      lastElapsedRef.current = elapsed;
      it.time = elapsed;
      // Idle ghost: slow seeded Lissajous drift + an occasional strike.
      const ghostOn =
        idleRef.current &&
        !it.pointer &&
        performance.now() - lastRealPointerRef.current > GHOST_DELAY_MS;
      it.ghostAmt += ((ghostOn ? 1 : 0) - it.ghostAmt) * Math.min(1, dt / 600);
      if (ghostOn) {
        const t = elapsed;
        it.ghost[0] = it.width * (0.5 + 0.36 * Math.sin(t * 0.37) * Math.cos(t * 0.113));
        it.ghost[1] = it.height * (0.5 + 0.3 * Math.sin(t * 0.29 + 1.3));
        if (elapsed >= it.nextGhostStrike) {
          if (it.strikeStrength > 0 && it.ghostAmt > 0.5) {
            it.strikes.push({ x: it.ghost[0], y: it.ghost[1], born: elapsed });
            if (it.strikes.length > MAX_STRIKES) it.strikes.shift();
          }
          // Deterministic, slightly irregular cadence (~4.5-6.5s).
          it.nextGhostStrike = elapsed + 4.5 + 2 * (0.5 + 0.5 * Math.sin(elapsed * 12.9898));
        }
      } else if (it.nextGhostStrike < elapsed + 1.2) {
        // Ghost's first strike after it takes over lands a beat later.
        it.nextGhostStrike = elapsed + 1.2;
      }
      draw(it, false, dt);
    },
    []
  );

  const containerRef = useVisibilityPause<HTMLDivElement>(tick, { paused: staticFrame });

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const effectiveDpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, dpr);

    const it: Internals = {
      ctx,
      cols: 0,
      rows: 0,
      heat: new Float32Array(0),
      pointer: null,
      ghost: [0, 0],
      ghostAmt: 0,
      nextGhostStrike: 0,
      strikes: [],
      time: lastElapsedRef.current,
      width: 0,
      height: 0,
      spacing: spacing * effectiveDpr,
      dotRadius: dotRadius * effectiveDpr,
      radius: radius * effectiveDpr,
      falloff,
      cold: hexToRgb(colors[0]),
      mid: hexToRgb(colors[1]),
      hot: hexToRgb(colors[2]),
      responsiveness,
      strikeStrength: Math.max(strikeStrength, 0),
    };
    internalsRef.current = it;

    const resize = () => {
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      canvas.width = Math.round(w * effectiveDpr);
      canvas.height = Math.round(h * effectiveDpr);
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      layoutGrid(it, canvas.width, canvas.height, spacing * effectiveDpr);
      draw(it, staticFrameRef.current, 0);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    const onPointerMove = (e: PointerEvent) => {
      const r = container.getBoundingClientRect();
      it.pointer = [(e.clientX - r.left) * effectiveDpr, (e.clientY - r.top) * effectiveDpr];
      lastRealPointerRef.current = performance.now();
    };
    const onPointerLeave = () => {
      it.pointer = null;
      // The ghost resumes after the usual delay rather than snapping in.
      lastRealPointerRef.current = performance.now();
    };
    const onPointerDown = (e: PointerEvent) => {
      // Hammer-strike: one expanding ring per pointer-down (a tap on coarse
      // pointers counts). No rings under reduced motion / paused.
      if (staticFrameRef.current || it.strikeStrength <= 0) return;
      lastRealPointerRef.current = performance.now();
      const r = container.getBoundingClientRect();
      it.strikes.push({
        x: (e.clientX - r.left) * effectiveDpr,
        y: (e.clientY - r.top) * effectiveDpr,
        born: it.time,
      });
      if (it.strikes.length > MAX_STRIKES) it.strikes.shift();
    };
    container.addEventListener("pointermove", onPointerMove);
    container.addEventListener("pointerleave", onPointerLeave);
    container.addEventListener("pointerdown", onPointerDown);

    return () => {
      ro.disconnect();
      container.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerleave", onPointerLeave);
      container.removeEventListener("pointerdown", onPointerDown);
      internalsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dpr, spacing, dotRadius, radius, falloff, colors.join(","), responsiveness, strikeStrength]);

  React.useImperativeHandle(
    ref,
    () => ({
      strike: (x = 0.5, y = 0.5) => {
        const it = internalsRef.current;
        if (!it || staticFrameRef.current || it.strikeStrength <= 0) return;
        it.strikes.push({
          x: Math.min(Math.max(x, 0), 1) * it.width,
          y: Math.min(Math.max(y, 0), 1) * it.height,
          born: it.time,
        });
        if (it.strikes.length > MAX_STRIKES) it.strikes.shift();
      },
    }),
    []
  );

  // Re-render the frozen frame whenever paused/reduced-motion state changes.
  React.useEffect(() => {
    const it = internalsRef.current;
    if (!it) return;
    it.pointer = null;
    it.strikes.length = 0;
    draw(it, staticFrame, 0);
  }, [staticFrame]);

  return (
    <div
      ref={containerRef}
      aria-hidden
      data-crucible="latticework"
      className={cn("absolute inset-0 -z-10 overflow-hidden", className)}
      {...props}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
