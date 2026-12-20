import { useEffect, useRef, useState } from "react";

export type TouchState = {
  moveX: number;
  moveY: number;
  lookX: number;
  lookY: number;
  jump: boolean;
  breakHeld: boolean;
};

export const emptyTouch = (): TouchState => ({
  moveX: 0,
  moveY: 0,
  lookX: 0,
  lookY: 0,
  jump: false,
  breakHeld: false,
});

/** True on narrow screens where pointer lock is not used. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 820px)");
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

type Props = {
  touch: React.RefObject<TouchState>;
  onBreak: () => void;
  onPlace: () => void;
  onHotbar: (index: number) => void;
  hotbar: number;
  slots: readonly { id: string; name: string; color: string }[];
  night: boolean;
  onNight: () => void;
};

/** Compact thumb controls: joystick to walk, drag anywhere to look, jump, break, place. */
export function TouchControls({ touch, onBreak, onPlace, onHotbar, hotbar, slots, night, onNight }: Props) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const lookRef = useRef<HTMLDivElement | null>(null);
  const padId = useRef<number | null>(null);
  const lookId = useRef<number | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const lastLook = useRef({ x: 0, y: 0 });
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  const resetPad = () => {
    padId.current = null;
    if (touch.current) {
      touch.current.moveX = 0;
      touch.current.moveY = 0;
    }
    setKnob({ x: 0, y: 0 });
  };

  const onPadStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const r = padRef.current?.getBoundingClientRect();
    if (!r) return;
    padId.current = e.pointerId;
    origin.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (padId.current !== e.pointerId) return;
    e.preventDefault();
    const max = 44;
    let dx = e.clientX - origin.current.x;
    let dy = e.clientY - origin.current.y;
    const len = Math.hypot(dx, dy) || 1;
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    setKnob({ x: dx, y: dy });
    if (touch.current) {
      touch.current.moveX = dx / max;
      touch.current.moveY = dy / max;
    }
  };

  const onPadEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (padId.current === e.pointerId) resetPad();
  };

  const onLookStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookId.current !== null) return;
    lookId.current = e.pointerId;
    lastLook.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onLookMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookId.current !== e.pointerId) return;
    const dx = e.clientX - lastLook.current.x;
    const dy = e.clientY - lastLook.current.y;
    lastLook.current = { x: e.clientX, y: e.clientY };
    if (touch.current) {
      touch.current.lookX += dx * 0.005;
      touch.current.lookY += dy * 0.005;
    }
  };

  const onLookEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookId.current === e.pointerId) lookId.current = null;
  };

  useEffect(() => {
    if (touch.current) touch.current.breakHeld = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {/* Drag anywhere on the right two thirds to look around. */}
      <div
        ref={lookRef}
        className="absolute inset-y-0 right-0 z-10 w-[64%] touch-none"
        onPointerDown={onLookStart}
        onPointerMove={onLookMove}
        onPointerUp={onLookEnd}
        onPointerCancel={onLookEnd}
      />

      <div
        ref={padRef}
        className="absolute bottom-24 left-3 z-20 h-[104px] w-[104px] touch-none rounded-full border border-white/40 bg-black/35"
        onPointerDown={onPadStart}
        onPointerMove={onPadMove}
        onPointerUp={onPadEnd}
        onPointerCancel={onPadEnd}
      >
        <div
          className="pointer-events-none absolute left-1/2 top-1/2 h-11 w-11 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80"
          style={{ transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))` }}
        />
      </div>

      <div className="absolute bottom-24 right-3 z-20 flex flex-col items-end gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            className="h-12 w-12 touch-none rounded-full border border-white/40 bg-black/45 text-xs font-medium text-white active:bg-white/30"
            onPointerDown={(e) => {
              e.preventDefault();
              onNight();
            }}
          >
            {night ? "Day" : "Night"}
          </button>
          <button
            type="button"
            className="h-14 w-14 touch-none rounded-full border border-white/40 bg-black/45 text-xs font-medium text-white active:bg-white/30"
            onPointerDown={(e) => {
              e.preventDefault();
              if (touch.current) touch.current.jump = true;
            }}
            onPointerUp={() => {
              if (touch.current) touch.current.jump = false;
            }}
            onPointerCancel={() => {
              if (touch.current) touch.current.jump = false;
            }}
          >
            Jump
          </button>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="h-14 w-14 touch-none rounded-full border border-white/40 bg-black/50 text-xs font-medium text-white active:bg-white/30"
            onPointerDown={(e) => {
              e.preventDefault();
              onBreak();
            }}
          >
            Break
          </button>
          <button
            type="button"
            className="h-14 w-14 touch-none rounded-full border border-white/40 bg-black/50 text-xs font-medium text-white active:bg-white/30"
            onPointerDown={(e) => {
              e.preventDefault();
              onPlace();
            }}
          >
            Place
          </button>
        </div>
      </div>

      {/* Compact hotbar that still fits 8 slots on a phone. */}
      <div className="absolute bottom-3 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 gap-1 rounded-xl bg-black/45 p-1">
        {slots.map((b, i) => (
          <button
            key={b.id}
            type="button"
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[10px] font-medium text-black/70 ${
              i === hotbar ? "ring-2 ring-white" : ""
            }`}
            style={{ background: b.color }}
            aria-label={b.name}
            onPointerDown={(e) => {
              e.preventDefault();
              onHotbar(i);
            }}
          >
            {i + 1}
          </button>
        ))}
      </div>
    </>
  );
}

/** Pull the accumulated swipe deltas and clear them. */
export function takeLook(t: TouchState) {
  const dx = t.lookX;
  const dy = t.lookY;
  t.lookX = 0;
  t.lookY = 0;
  return { dx, dy };
}

export const useTouchRef = () => useRef<TouchState>(emptyTouch());
