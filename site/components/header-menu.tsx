"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Close, Menu } from "./icons";
import { Preview, steps } from "./landing/story";
import { DEMO, REPO, STUDIO } from "@/lib/links";

export function Products() {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (trigger.current?.parentElement?.contains(document.activeElement)) trigger.current.focus();
      setOpen(false);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);

  return (
    <div
      className="products"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse" && !e.currentTarget.querySelector("a:focus-visible")) setOpen(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        className="nav-link"
        aria-expanded={open}
        aria-controls={open ? "products" : undefined}
        onClick={(e) => setOpen(e.detail && matchMedia("(hover: hover)").matches ? true : !open)}
      >
        Product
      </button>
      {open && (
        <div className="mega" id="products">
          <div>
            {steps.map((step, i) => (
              <Link
                href={"/#" + step.id}
                key={step.id}
                data-active={index === i}
                onPointerEnter={() => setIndex(i)}
                onFocus={() => setIndex(i)}
                onClick={() => setOpen(false)}
              >
                <span className="eyebrow">{step.title}</span>
                {step.detail}
              </Link>
            ))}
          </div>
          <div className="preview" aria-hidden="true">
            <Preview index={index} />
          </div>
          <Link href="/docs/tour/" className="tour" onClick={() => setOpen(false)}>
            Take the 2-minute tour <ArrowRight />
          </Link>
        </div>
      )}
    </div>
  );
}

export function HeaderMenu({ items }: { items: { label: string; href: string }[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div className="md:hidden">
      <button
        type="button"
        className="icon-btn"
        aria-label="Open menu"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <Menu />
      </button>
      <dialog
        className="mobile-menu"
        ref={dialog}
        aria-label="Menu"
        onClick={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).closest("a")) dialog.current?.close();
        }}
      >
        <div>
          <div className="sheet-head">
            <span className="eyebrow">Product</span>
            <button className="icon-btn" aria-label="Close menu" onClick={() => dialog.current?.close()}>
              <Close />
            </button>
          </div>
          {steps.map((step) => (
            <Link href={"/#" + step.id} key={step.id}>
              {step.title}
            </Link>
          ))}
          <hr className="my-3 border-line" />
          {items.map((l) => (
            <Link key={l.href} href={l.href}>
              {l.label}
            </Link>
          ))}
          <a href={REPO}>GitHub</a>
          <a href={STUDIO}>Open Studio</a>
          <a href={DEMO} className="btn btn-primary mt-4">
            Try the demo
          </a>
        </div>
      </dialog>
    </div>
  );
}
