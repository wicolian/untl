"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Heading } from "@/lib/markdown";
import { Close, Menu, Search } from "./icons";

type Hit = {
  slug: string;
  title: string;
  group: string;
  headings: string[];
  text: string;
};

export function openDocsSearch() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("untl-open-search"));
}

/** Search trigger button, shown in the nav and the phone bar. */
export function SearchTrigger({ className = "" }: { className?: string }) {
  return (
    <button type="button" className={`docs-search-trigger ${className}`} onClick={openDocsSearch}>
      <Search />
      <span>Search docs</span>
      <kbd>Ctrl K</kbd>
    </button>
  );
}

/** Search dialog over a build-time index at /search-index.json. */
export function DocsSearch() {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState<Hit[] | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const load = useCallback(() => {
    if (index) return;
    fetch("/search-index.json")
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Hit[]) => setIndex(Array.isArray(data) ? data : []))
      .catch(() => setIndex([]));
  }, [index]);

  const show = useCallback(() => {
    setOpen(true);
    setQ("");
    setSel(0);
    load();
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => {
          if (!o) {
            setQ("");
            setSel(0);
            load();
          }
          return !o;
        });
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        show();
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    const onOpen = () => show();
    document.addEventListener("keydown", onKey);
    window.addEventListener("untl-open-search", onOpen);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("untl-open-search", onOpen);
    };
  }, [load, show]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      document.body.style.overflow = prev;
      clearTimeout(t);
    };
  }, [open]);

  const hits = useMemo(() => {
    if (!index) return [];
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return index.slice(0, 8);
    return index
      .map((h) => {
        const hay = `${h.title} ${h.group} ${h.headings.join(" ")} ${h.text}`.toLowerCase();
        const title = h.title.toLowerCase();
        let score = 0;
        for (const t of terms) {
          if (!hay.includes(t)) return null;
          if (title.includes(t)) score += 3;
          if (h.headings.some((x) => x.toLowerCase().includes(t))) score += 1;
        }
        return { h, score };
      })
      .filter((x): x is { h: Hit; score: number } => Boolean(x))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((x) => x.h);
  }, [index, q]);

  const go = (slug: string) => {
    setOpen(false);
    router.push(`/docs/${slug}/`);
  };

  return (
    <div className="search-overlay" data-open={open ? "" : undefined} onClick={(e) => e.target === e.currentTarget && setOpen(false)} aria-hidden={!open}>
      <div className="search-dialog" role="dialog" aria-modal="true" aria-label="Search docs">
        <div className="search-input-row">
          <Search />
          <input
            ref={inputRef}
            className="search-input"
            placeholder="Search docs"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(hits.length - 1, s + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === "Enter" && hits[sel]) {
                e.preventDefault();
                go(hits[sel].slug);
              }
            }}
            aria-label="Search docs"
          />
          <button type="button" className="icon-btn" aria-label="Close search" onClick={() => setOpen(false)}>
            <Close />
          </button>
        </div>
        <div className="search-results">
          {index === null ? (
            <p className="search-empty">Loading</p>
          ) : hits.length === 0 ? (
            <p className="search-empty">No page matches that.</p>
          ) : (
            hits.map((h, i) => (
              <Link
                key={h.slug}
                href={`/docs/${h.slug}/`}
                className="search-result"
                aria-selected={i === sel}
                onClick={() => setOpen(false)}
                onMouseEnter={() => setSel(i)}
              >
                <span className="t-mono block text-quiet">{h.group}</span>
                <span className="t-body-m mt-0.5 block text-ink">{h.title}</span>
                <span className="t-small mt-0.5 line-clamp-1 block text-body">{h.text}</span>
              </Link>
            ))
          )}
        </div>
        <div className="search-foot">
          <span>Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}

/** Phone nav sheet for docs: slides in from the left. */
export function DocsNavSheet({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <div className="docs-mobile-bar">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(true)} aria-expanded={open}>
          <Menu />
          Docs menu
        </button>
        <SearchTrigger className="!mb-0 w-auto flex-1" />
      </div>
      <div className="sheet-overlay" data-open={open ? "" : undefined} onClick={() => setOpen(false)} aria-hidden="true" />
      <div className="sheet-panel sheet-left" data-open={open ? "" : undefined} role="dialog" aria-modal="true" aria-label="Docs menu">
        <div className="sheet-head">
          <span className="t-body-m text-ink">Docs</span>
          <button type="button" className="icon-btn" aria-label="Close docs menu" onClick={() => setOpen(false)}>
            <Close />
          </button>
        </div>
        <div onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}>{children}</div>
      </div>
    </>
  );
}

/** Right rail: H2 and H3 headings with a scroll spy. */
export function Toc({ headings }: { headings: Heading[] }) {
  const items = useMemo(() => headings.filter((h) => h.depth === 2 || h.depth === 3), [headings]);
  const [active, setActive] = useState<string>(items[0]?.id ?? "");
  useEffect(() => {
    if (!items.length || typeof IntersectionObserver === "undefined") return;
    const els = items.map((h) => document.getElementById(h.id)).filter((el): el is HTMLElement => Boolean(el));
    if (!els.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-72px 0px -70% 0px", threshold: 0 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items]);
  if (items.length < 2) return null;
  return (
    <nav aria-label="On this page">
      <p className="docs-toc-title">On this page</p>
      <ul>
        {items.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} className={`depth-${h.depth}`} aria-current={active === h.id ? "true" : undefined}>
              {h.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
