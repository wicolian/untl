import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { call, useTable, type TableRow } from "@/lib/untl";
import { toast } from "sonner";
import {
  BLOCKS, BY_ID, EYE, HALF, SPAWN_Y, SPAWN_Z,
  buildTerrain, groundTop, isSolid, key, type Grid, type Edit,
} from "@/game/terrain";
import { createEngine, type Engine } from "@/game/engine";
import { TouchControls, takeLook, useNarrow, useTouchRef } from "@/game/TouchControls";

type Row = TableRow & { x?: number; y?: number; z?: number; block?: string; change?: string; saved_at?: string };

/** Daylight for the first 90 seconds, then a gentle automatic day/night cycle. */
const DAY_HOLD = 90;

function nightAt(elapsed: number, forced: number | null) {
  if (forced !== null) return forced;
  if (elapsed < DAY_HOLD) return 0;
  const cycle = ((elapsed - DAY_HOLD) % 150) / 150;
  const n = 0.5 - 0.5 * Math.cos(cycle * Math.PI * 2);
  return Math.max(0, Math.min(1, (n - 0.18) / 0.55));
}

function orderEdits(rows: readonly Row[]): Edit[] {
  return rows
    .map((r) => ({
      x: Number(r.x), y: Number(r.y), z: Number(r.z),
      block: String(r.block ?? "grass"),
      change: String(r.change ?? "place"),
      saved_at: String(r.saved_at ?? ""),
      id: r.id,
      at: Number((r as { at?: number }).at ?? 0),
    }))
    .filter((e) => isFinite(e.x) && isFinite(e.y) && isFinite(e.z))
    .sort((a, b) => (a.saved_at < b.saved_at ? -1 : a.saved_at > b.saved_at ? 1 : 0));
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const gridRef = useRef<Grid | null>(null);
  const pos = useRef(new THREE.Vector3(0.5, SPAWN_Y, SPAWN_Z + 0.5));
  const vel = useRef(new THREE.Vector3());
  const yaw = useRef(0);
  const pitch = useRef(-0.24);
  const keys = useRef<Record<string, boolean>>({});
  const locked = useRef(false);
  const targetRef = useRef<ReturnType<Engine["target"]>>(null);
  const hotbar = useRef(0);
  const forced = useRef<number | null>(null);
  const nightRef = useRef(0);
  const started = useRef(performance.now());

  const [hot, setHot] = useState(0);
  const [lockedUi, setLockedUi] = useState(false);
  const [nightUi, setNightUi] = useState(false);
  const [xyz, setXyz] = useState({ x: 0.5, y: SPAWN_Y, z: SPAWN_Z + 0.5 });
  const [saving, setSaving] = useState(false);
  const touch = useTouchRef();
  const narrow = useNarrow();
  const narrowRef = useRef(false);
  narrowRef.current = narrow;

  const { rows, ready, refresh } = useTable<Row>("block_edits");

  useEffect(() => {
    if (gridRef.current) return;
    const { grid, spawn } = buildTerrain();
    gridRef.current = grid;
    pos.current.set(spawn.x, spawn.y, spawn.z);
    if (!canvasRef.current) return;
    const engine = createEngine(canvasRef.current, grid);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Replay saved edits oldest first, each exactly once.
  const applied = useRef(new Map<string, string>());
  useEffect(() => {
    if (!ready) return;
    const g = gridRef.current;
    const e = engineRef.current;
    if (!g || !e) return;
    for (const edit of orderEdits(rows)) {
      const id = edit.id ?? `${edit.x},${edit.y},${edit.z}`;
      const stamp = `${edit.saved_at}|${edit.change}|${edit.block}`;
      if (applied.current.get(id) === stamp) continue;
      applied.current.set(id, stamp);
      const b = edit.change === "break" ? "air" : edit.block;
      g.set(key(edit.x, edit.y, edit.z), b);
      e.setBlock(edit.x, edit.y, edit.z, b);
    }
  }, [ready, rows]);

  const save = useCallback(
    async (x: number, y: number, z: number, block: string, change: "break" | "place") => {
      const g = gridRef.current;
      const e = engineRef.current;
      if (!g || !e) return;
      const b = change === "break" ? "air" : block;
      g.set(key(x, y, z), b);
      e.setBlock(x, y, z, b);
      if (change === "break") {
        const def = BY_ID[String(g.get(key(x, y, z)) ?? "stone")] ?? BY_ID.stone;
        e.burst(x, y, z, new THREE.Color(def.color).getHex());
      }
      setSaving(true);
      try {
        await call(change === "break" ? "break_block" : "place_block", {
          x, y, z, block, saved_at: new Date().toISOString(),
        });
        await refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not save that edit.");
      } finally {
        setSaving(false);
      }
    },
    [refresh],
  );

  // Touch actions reuse the same save path as the mouse.
  const touchTarget = useCallback(() => targetRef.current, []);
  const doBreak = useCallback(() => {
    const t = touchTarget();
    if (!t) return;
    const cur = gridRef.current?.get(key(t.x, t.y, t.z)) ?? "stone";
    void save(t.x, t.y, t.z, (BY_ID[cur] ?? BY_ID.stone).id, "break");
  }, [save, touchTarget]);

  const doPlace = useCallback(() => {
    const t = touchTarget();
    if (!t) return;
    const px = t.x + t.nx, py = t.y + t.ny, pz = t.z + t.nz;
    const p = pos.current;
    const feet = p.y - EYE;
    const blocked =
      Math.abs(px + 0.5 - p.x) < 0.45 && Math.abs(pz + 0.5 - p.z) < 0.45 && py + 1 > feet && py < feet + 1.8;
    if (blocked) return;
    if (Math.abs(px) >= HALF || Math.abs(pz) >= HALF) return;
    void save(px, py, pz, BLOCKS[hotbar.current].id, "place");
  }, [save, touchTarget]);

  const toggleNight = useCallback(() => {
    const next = nightRef.current > 0.5 ? 0 : 1;
    forced.current = next;
    nightRef.current = next;
    setNightUi(next > 0.5);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const setKey = (e: KeyboardEvent, down: boolean) => {
      if (e.key) keys.current[e.key.toLowerCase()] = down;
      if (e.code) keys.current[e.code.toLowerCase()] = down;
      if (e.code === "Space") keys.current[" "] = down;
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.type === "keydown") {
        if (e.repeat) return;
        setKey(e, true);
        if (e.code === "KeyN") {
          const next = nightRef.current > 0.5 ? 0 : 1;
          forced.current = next;
          nightRef.current = next;
          setNightUi(next > 0.5);
        }
        const n = /^Digit(\d)$/.exec(e.code);
        if (n) {
          const i = (Number(n[1]) - 1) % BLOCKS.length;
          hotbar.current = i;
          setHot(i);
        }
      } else setKey(e, false);
    };
    const onLock = () => {
      locked.current = document.pointerLockElement === canvas;
      setLockedUi(locked.current);
      if (!locked.current) keys.current = {};
    };
    const onMove = (e: MouseEvent) => {
      if (!locked.current) return;
      yaw.current -= e.movementX * 0.0024;
      pitch.current = Math.max(-1.4, Math.min(1.4, pitch.current - e.movementY * 0.0024));
    };
    const onDown = (e: MouseEvent) => {
      if (!locked.current) return;
      const t = targetRef.current;
      if (!t) return;
      if (e.button === 0) {
        const cur = gridRef.current?.get(key(t.x, t.y, t.z)) ?? "stone";
        void save(t.x, t.y, t.z, (BY_ID[cur] ?? BY_ID.stone).id, "break");
      }
      if (e.button === 2) {
        // Place against the aimed face, not always above the block.
        const px = t.x + t.nx, py = t.y + t.ny, pz = t.z + t.nz;
        const p = pos.current;
        const feet = p.y - EYE;
        const blocked =
          Math.abs(px + 0.5 - p.x) < 0.45 && Math.abs(pz + 0.5 - p.z) < 0.45 && py + 1 > feet && py < feet + 1.8;
        if (blocked) return;
        if (Math.abs(px) >= HALF || Math.abs(pz) >= HALF) return;
        void save(px, py, pz, BLOCKS[hotbar.current].id, "place");
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!locked.current) return;
      e.preventDefault();
      hotbar.current = (hotbar.current + (e.deltaY > 0 ? 1 : BLOCKS.length - 1)) % BLOCKS.length;
      setHot(hotbar.current);
    };
    const onCtx = (e: Event) => e.preventDefault();
    const onResize = () => engineRef.current?.resize();

    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    document.addEventListener("pointerlockchange", onLock);
    document.addEventListener("mousemove", onMove);
    canvas.addEventListener("mousedown", onDown);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", onCtx);
    window.addEventListener("resize", onResize);

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const engine = engineRef.current;
      const g = gridRef.current;
      if (engine && g) {
        const elapsed = (now - started.current) / 1000;
        nightRef.current = nightAt(elapsed, forced.current);
        const k = keys.current;
        const t = touch.current;
        const onTouch = narrowRef.current;
        // Touch look drags yaw and pitch, same clamp as the mouse.
        if (onTouch) {
          const look = takeLook(t);
          yaw.current -= look.dx;
          pitch.current = Math.max(-1.4, Math.min(1.4, pitch.current - look.dy));
        }
        const fwd = (k["w"] ? 1 : 0) - (k["s"] ? 1 : 0) + (onTouch ? -t.moveY : 0);
        const strafe = (k["d"] ? 1 : 0) - (k["a"] ? 1 : 0) + (onTouch ? t.moveX : 0);
        const sprint = !!k["shift"] || !!k["shiftleft"] || !!k["shiftright"];
        const jump = !!k[" "] || !!k["space"] || !!k["spacebar"] || (onTouch && t.jump);
        const speed = sprint ? 8.5 : 4.8;
        const sy = Math.sin(yaw.current), cy = Math.cos(yaw.current);
        const dx = (-sy * fwd + cy * strafe) * speed * dt;
        const dz = (-cy * fwd - sy * strafe) * speed * dt;
        const p = pos.current;

        const nx = p.x + dx;
        if (!isSolid(g, Math.floor(nx + Math.sign(dx) * 0.3), Math.floor(p.y), Math.floor(p.z)) &&
            !isSolid(g, Math.floor(nx + Math.sign(dx) * 0.3), Math.floor(p.y - 1.2), Math.floor(p.z))) p.x = nx;
        const nz = p.z + dz;
        if (!isSolid(g, Math.floor(p.x), Math.floor(p.y), Math.floor(nz + Math.sign(dz) * 0.3)) &&
            !isSolid(g, Math.floor(p.x), Math.floor(p.y - 1.2), Math.floor(nz + Math.sign(dz) * 0.3))) p.z = nz;
        p.x = Math.max(-HALF + 1.5, Math.min(HALF - 1.5, p.x));
        p.z = Math.max(-HALF + 1.5, Math.min(HALF - 1.5, p.z));

        const feetY = p.y - EYE;
        const floor = groundTop(g, p.x, p.z, feetY + 0.1);
        const onGround = floor !== null && Math.abs(feetY - floor) < 0.08;
        if (jump && onGround) vel.current.y = 7.0;
        vel.current.y -= 20 * dt;
        let feet = feetY + vel.current.y * dt;
        if (vel.current.y <= 0 && floor !== null && feet <= floor) {
          feet = floor;
          vel.current.y = 0;
        }
        if (vel.current.y > 0 && floor !== null && feet < floor) {
          feet = floor;
          vel.current.y = 0;
        }
        if (floor === null && feet < 0) {
          feet = SPAWN_Y - EYE;
          vel.current.y = 0;
          p.set(0.5, SPAWN_Y, SPAWN_Z + 0.5);
        } else p.y = feet + EYE;

        const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch.current, yaw.current, 0, "YXZ"));
        targetRef.current = engine.target(p, dir);
        const t2 = targetRef.current;
        const showOutline = onTouch ? !!t2 : locked.current;
        if (t2 && engine.outline) {
          engine.outline.position.set(t2.x + 0.5, t2.y + 0.5, t2.z + 0.5);
          engine.outline.visible = showOutline;
        } else if (engine.outline) engine.outline.visible = false;

        engine.render(dt, p, yaw.current, pitch.current, nightRef.current, elapsed);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const tick = setInterval(() => setXyz({ x: pos.current.x, y: pos.current.y, z: pos.current.z }), 120);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(tick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      document.removeEventListener("pointerlockchange", onLock);
      document.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", onDown);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("resize", onResize);
    };
  }, [save]);

  const lock = () => {
    if (narrowRef.current) return;
    canvasRef.current?.requestPointerLock?.();
  };

  return (
    <div className="relative h-svh w-full overflow-hidden bg-[#0e1520] text-[#eaf2f8] select-none">
      <canvas ref={canvasRef} className="block h-full w-full touch-none" onClick={lock} />
      {/* High contrast crosshair: dark ring with a bright core. */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative h-5 w-5">
          <div className="absolute left-1/2 top-1/2 h-5 w-[2px] -translate-x-1/2 -translate-y-1/2 bg-black/70" />
          <div className="absolute left-1/2 top-1/2 h-[2px] w-5 -translate-x-1/2 -translate-y-1/2 bg-black/70" />
          <div className="absolute left-1/2 top-1/2 h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 bg-white" />
          <div className="absolute left-1/2 top-1/2 h-[2px] w-3.5 -translate-x-1/2 -translate-y-1/2 bg-white" />
          <div className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.85)]" />
        </div>
      </div>
      <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-black/40 px-2.5 py-1.5 text-[11px] leading-tight tabular-nums">
        <div className="font-medium">Auroral Basin</div>
        <div>X {xyz.x.toFixed(2)} · Y {xyz.y.toFixed(2)} · Z {xyz.z.toFixed(2)}</div>
        <div className="opacity-70">
          {narrow ? "Drag to look" : lockedUi ? "Mouse locked" : "Click to look"}
          {saving ? " · saving" : ""}
          {nightUi ? " · night" : " · day"}
        </div>
      </div>

      {narrow ? (
        <TouchControls
          touch={touch}
          onBreak={doBreak}
          onPlace={doPlace}
          onHotbar={(i) => {
            hotbar.current = i;
            setHot(i);
          }}
          hotbar={hot}
          slots={BLOCKS}
          night={nightUi}
          onNight={toggleNight}
        />
      ) : (
        <>
          <div className="pointer-events-none absolute bottom-3 left-1/2 flex max-w-[94vw] -translate-x-1/2 gap-1 overflow-hidden rounded-xl bg-black/40 p-1">
            {BLOCKS.map((b, i) => (
              <div
                key={b.id}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[10px] sm:h-10 sm:w-10 ${i === hot ? "ring-2 ring-white" : ""}`}
                style={{ background: b.color }}
                title={b.name}
              >
                <span className="text-black/60">{i + 1}</span>
              </div>
            ))}
          </div>
          {!lockedUi && (
            <div className="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 rounded-full bg-black/45 px-3 py-1 text-[11px] opacity-80">
              Click to look · WASD walk · Shift sprint · Space jump · N day/night
            </div>
          )}
        </>
      )}
    </div>
  );
}
