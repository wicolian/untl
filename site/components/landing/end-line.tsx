"use client";

import { useEffect, useRef, useState } from "react";

/** Fixed example apps on a 6-week track from Dec 21. Not live dates. */
const TRACK_DAYS = 42;
const APPS = [
  { name: "Sales POC", days: 10, date: "Dec 31" },
  { name: "Integration preview", days: 19, date: "Jan 9" },
  { name: "Approval flow", days: 26, date: "Jan 16" },
  { name: "Buildathon portal", days: 33, date: "Jan 23" },
  { name: "Sales POC", days: 40, date: "Jan 30" },
  { name: "Partner portal", days: 42, date: "Feb 1" },
];

export function EndLine() {
  const ref = useRef<HTMLDivElement>(null);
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
          io.disconnect();
        }
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className="endline" data-in={inView ? "" : undefined}>
      <div className="endline-head">
        <span className="t-body-m text-ink">Six example apps</span>
        <span className="t-mono text-quiet">Today is Dec 21</span>
      </div>
      <div className="endline-axis t-mono" aria-hidden="true">
        <span />
        <span className="endline-axis-track">
          <span>Dec 21</span>
          <span>Jan 4</span>
          <span>Jan 18</span>
          <span>Feb 1</span>
        </span>
        <span />
      </div>
      <div role="list" aria-label="Example apps and their end dates">
        {APPS.map((a, i) => {
          const pct = Math.min(100, (a.days / TRACK_DAYS) * 100);
          return (
            <div key={`${a.name}-${a.date}`} className="endline-row" role="listitem">
              <span className="endline-name t-body-m">{a.name}</span>
              <span className="endline-track" aria-hidden="true">
                <span className="endline-stub" style={{ width: `${pct}%`, ["--i" as string]: i }} />
                <span className="endline-diamond" style={{ left: `${pct}%`, ["--i" as string]: i }} />
              </span>
              <span className="endline-date t-mono" style={{ ["--i" as string]: i }}>
                {a.date}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
