"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** True while the element is on screen. With `once`, stays true after the first time. */
export function useInView<T extends Element>(once = false, margin = "0px 0px -15% 0px") {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [once, margin]);
  return [ref, inView] as const;
}

/** True when the visitor asked the system for less motion. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Fades and lifts its children in the first time they come on screen. */
export function Reveal({
  children,
  className,
  delay = 0,
  as: Tag = "div",
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  as?: "div" | "li" | "section" | "figure";
}) {
  const [ref, inView] = useInView<HTMLDivElement>(true);
  return (
    <Tag
      ref={ref as never}
      data-in={inView ? "" : undefined}
      className={cn("reveal", className)}
      style={delay ? ({ transitionDelay: `${delay}ms` } as React.CSSProperties) : undefined}
    >
      {children}
    </Tag>
  );
}

/**
 * Steps through `count` phases while on screen, one every `ms[i]` milliseconds,
 * and loops. Paused off screen. With reduced motion it holds `still`.
 */
export function usePhases(count: number, ms: number[], still: number) {
  const [ref, inView] = useInView<HTMLDivElement>();
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState(0);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (reduced) {
      setPhase(still);
      return;
    }
    if (!inView || manual) return;
    const t = setTimeout(() => setPhase((p) => (p + 1) % count), ms[phase] ?? ms[0]);
    return () => clearTimeout(t);
  }, [phase, inView, reduced, manual, count, ms, still]);
  const pick = (p: number) => {
    setManual(true);
    setPhase(p);
  };
  return { ref, phase, pick, inView, reduced, manual, resume: () => setManual(false) };
}
