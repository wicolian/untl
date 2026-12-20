"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Close, Menu } from "./icons";

type Item = { label: string; href: string };

/** Phone menu: a right sheet that slides in over the page. */
export function HeaderMenu({ items, demo }: { items: Item[]; demo: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);
  return (
    <>
      <span className="inline-flex md:hidden">
        <button type="button" className="icon-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu />
        </button>
      </span>
      <div className="sheet-overlay md:hidden" data-open={open ? "" : undefined} onClick={() => setOpen(false)} aria-hidden="true" />
      <div className="sheet-panel md:hidden" data-open={open ? "" : undefined} role="dialog" aria-modal="true" aria-label="Menu">
        <div className="sheet-head">
          <span className="t-body-m text-ink">Menu</span>
          <button type="button" className="icon-btn" aria-label="Close menu" onClick={() => setOpen(false)}>
            <Close />
          </button>
        </div>
        {items.map((l) => (
          <Link key={l.href} href={l.href} className="docs-nav-link" onClick={() => setOpen(false)}>
            {l.label}
          </Link>
        ))}
        <a href={demo} className="btn btn-primary mt-4">
          Try the demo
        </a>
      </div>
    </>
  );
}
