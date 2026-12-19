"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { track } from "@/lib/analytics";
import { Moon, Sun } from "./icons";

/** A link that records cta_clicked { cta } when analytics is on. */
export function CtaLink({ cta, ...props }: React.ComponentProps<"a"> & { cta: string }) {
  return <a {...props} onClick={(e) => { track("cta_clicked", { cta }); props.onClick?.(e); }} />;
}

/** Records docs_viewed { path } once per docs page. */
export function DocsView() {
  const path = usePathname();
  useEffect(() => {
    track("docs_viewed", { path });
  }, [path]);
  return null;
}

/** Adds copy behaviour to every server-rendered code block on the page. */
export function CopyButtons() {
  const path = usePathname();
  useEffect(() => {
    const onClick = async (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-code] .copy");
      if (!btn) return;
      const code = btn.parentElement?.querySelector("pre")?.innerText ?? "";
      try {
        await navigator.clipboard.writeText(code.replace(/\n$/, ""));
        btn.textContent = "Copied";
      } catch {
        btn.textContent = "Press Ctrl+C";
      }
      setTimeout(() => (btn.textContent = "Copy"), 1600);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [path]);
  return null;
}

/** Light and dark switch. The choice is kept in localStorage on this device. */
export function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  const flip = () => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    document.documentElement.classList.toggle("light", !next);
    try {
      localStorage.setItem("untl-theme", next ? "dark" : "light");
    } catch {}
    setDark(next);
  };
  return (
    <button
      type="button"
      onClick={flip}
      aria-label={dark ? "Use light mode" : "Use dark mode"}
      className="inline-flex size-9 items-center justify-center rounded-[9px] text-quiet hover:bg-hover hover:text-ink"
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
