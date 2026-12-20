"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/** Hero entrance: fades in from 8px below once on first paint. */
export function HeroIn({
  children,
  className,
  delay = 0,
  window: isWindow = false,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  window?: boolean;
}) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setInView(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div
      data-in={inView ? "" : undefined}
      className={cn(isWindow ? "hero-window-in" : "hero-in", className)}
      style={!isWindow && delay ? ({ animationDelay: `${delay}ms` } as React.CSSProperties) : undefined}
    >
      {children}
    </div>
  );
}
