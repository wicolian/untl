// MIT License. Copyright (c) 2026 Hairline UI. Adapted for Untl. See NOTICE.
"use client";

import * as React from "react";
import { useReducedMotion } from "../crucible/use-reduced-motion";
import { WaitlistField } from "./waitlist-field";
import { TextMorph } from "./text-morph";

export interface FooterLink {
  label: string;
  href?: string;
  onClick?: () => void;
  /** A small tag beside the link, e.g. "New" or "Hiring". */
  badge?: string;
}

export interface FooterColumn {
  title: string;
  links: FooterLink[];
}

export interface FooterSocial {
  label: string;
  href: string;
  icon: React.ReactNode;
}

export interface FooterNewsletter {
  title?: string;
  description?: string;
  placeholder?: string;
  buttonLabel?: string;
  /** Resolve after saving the address. Reject to let the visitor retry. */
  onSubscribe: (email: string) => Promise<unknown> | unknown;
}

export interface NewsletterFooterProps extends React.HTMLAttributes<HTMLElement> {
  brand: { name: string; logo?: React.ReactNode; href?: string; tagline?: string };
  columns?: FooterColumn[];
  newsletter?: FooterNewsletter;
  socials?: FooterSocial[];
  /** Small links in the bottom row: privacy, terms, cookie settings. */
  legal?: FooterLink[];
  copyright?: React.ReactNode;
  /** A link to your status page, with a live dot. */
  status?: { state: "operational" | "degraded" | "outage"; label?: string; href?: string };
  /** The name in outline across the full width; a string to use other words. */
  wordmark?: boolean | string;
}

const EASE = "cubic-bezier(0.2,0,0,1)";
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const LINK = `rounded-sm text-muted-foreground transition-[color,background-size] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] [background:linear-gradient(currentColor,currentColor)_no-repeat_100%_100%/0%_1px] hover:text-foreground hover:[background-position:0_100%] hover:[background-size:100%_1px] motion-reduce:transition-none ${FOCUS}`;
const STATUS = {
  operational: { label: "All systems normal", dot: "bg-success" },
  degraded: { label: "Some systems slow", dot: "bg-warning" },
  outage: { label: "Outage in progress", dot: "bg-destructive" },
};

function FooterAnchor({ link, className = "" }: { link: FooterLink; className?: string }) {
  const content = (
    <>
      {link.label}
      {link.badge && <span className="ml-2 rounded-full px-1.5 py-px text-[10.5px] font-medium text-foreground shadow-[inset_0_0_0_1px_var(--border)]">{link.badge}</span>}
    </>
  );
  // The badge sits outside the drawn underline.
  return link.href ? (
    <a href={link.href} onClick={link.onClick} className={`${LINK} ${className}`}>
      {content}
    </a>
  ) : (
    <button type="button" onClick={link.onClick} className={`cursor-pointer ${LINK} ${className}`}>
      {content}
    </button>
  );
}

// Reuse one submission flow. The app may only store the address, so the
// receipt must not promise a confirmation email or offer to send another.
function Signup({ title = "Get updates by email", description, placeholder, buttonLabel, onSubscribe }: FooterNewsletter) {
  return (
    <div className="max-w-sm space-y-2">
      <p className="text-sm font-medium">{title}</p>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      <WaitlistField
        placeholder={placeholder}
        labels={{ idle: buttonLabel ?? "Subscribe", pending: "Subscribing", success: "Subscribed" }}
        onSubmit={async address => { await onSubscribe(address); }}
      />
    </div>
  );
}

/**
 * Your name across the full width in 1px outline, sitting on the footer's bottom edge so
 * descenders sink into it; letters rise out of that edge and fill where the pointer passes.
 */
function Wordmark({ text, reduced }: { text: string; reduced: boolean }) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const wordRef = React.useRef<HTMLSpanElement>(null);
  const probeRef = React.useRef<HTMLSpanElement>(null);
  const [size, setSize] = React.useState(120);
  const [baseline, setBaseline] = React.useState(0.86);
  const [shown, setShown] = React.useState(false);

  // Sized so the word spans the footer exactly, at any width and in any font.
  React.useLayoutEffect(() => {
    const box = boxRef.current;
    const word = wordRef.current;
    if (!box || !word) return;
    const fit = () => {
      const current = parseFloat(getComputedStyle(word).fontSize);
      if (!box.clientWidth || !word.offsetWidth || !current) return;
      const next = (current * box.clientWidth) / word.offsetWidth;
      setSize((s) => (Math.abs(s - next) < 0.5 ? s : next));
      // Where the baseline falls, as a share of the font size, so the box can end just below it.
      const probe = probeRef.current;
      if (probe) setBaseline((probe.getBoundingClientRect().top - word.getBoundingClientRect().top) / current);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, [text]);

  React.useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setShown(true);
        observer.disconnect();
      },
      { threshold: 0.3 },
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={boxRef} aria-hidden="true" className="mt-10 select-none overflow-hidden" style={{ fontSize: size, height: "0.83em" }}>
      {/* The right padding gives back the last letter's negative tracking, so it isn't clipped. */}
      <span ref={wordRef} className="block w-max whitespace-nowrap pr-[0.06em] font-medium leading-none tracking-[-0.055em]" style={{ marginTop: `${0.8 - baseline}em` }}>
        {[...text].map((ch, i) => (
          <span
            key={i}
            className="inline-block"
            style={{ transform: shown || reduced ? "none" : "translateY(115%)", transition: reduced ? "none" : `transform 1000ms ${EASE} ${i * 60}ms` }}
          >
            <span className="inline-block text-transparent transition-colors duration-[1600ms] ease-out [-webkit-text-stroke:1px_color-mix(in_oklab,var(--foreground)_30%,transparent)] hover:text-foreground hover:duration-0">
              {ch === " " ? " " : ch}
            </span>
          </span>
        ))}
        <span ref={probeRef} className="inline-block h-0 w-0" />
      </span>
    </div>
  );
}

export function NewsletterFooter({ brand, columns = [], newsletter, socials = [], legal = [], copyright, status, wordmark = true, className = "", ...props }: NewsletterFooterProps) {
  const reduced = useReducedMotion();
  const word = wordmark === true ? brand.name : wordmark || null;
  const live = status ? STATUS[status.state] : null;
  const year = new Date().getFullYear();

  return (
    // Laid out by its own width, not the screen's, so it reads right in a narrow column too.
    <div className="w-full">
      {/* Its natural width where the parent sizes to its content, without forcing it on narrow screens. */}
      <div aria-hidden="true" data-natural-width className="grid h-0" style={{ gridTemplateColumns: "minmax(0, 1040px)" }} />
      <div className="@container w-full">
        <footer className={`w-full border-t border-border bg-background text-foreground ${className}`} {...props}>
          <div className="mx-auto w-full max-w-6xl px-6 pt-14 @[30rem]:pt-16">
            <div className="grid gap-12 @[36rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
              <div>
                <a href={brand.href} className={`inline-flex items-center gap-2.5 rounded-md text-[15px] font-medium tracking-[-0.01em] ${FOCUS}`}>
                  {brand.logo}
                  {brand.name}
                </a>
                {brand.tagline && <p className="mt-2 max-w-[36ch] text-[13px] leading-relaxed text-muted-foreground">{brand.tagline}</p>}
                {newsletter && (
                  <div className="mt-8">
                    <Signup {...newsletter} />
                  </div>
                )}
              </div>
              {columns.length > 0 && (
                <nav aria-label="Footer" className="grid grid-cols-2 gap-x-8 gap-y-10 @[30rem]:grid-cols-3">
                  {columns.map((column) => (
                    <div key={column.title}>
                      <p className="text-[12.5px] font-medium text-foreground">{column.title}</p>
                      <ul className="mt-4 space-y-2.5 text-[13px]">
                        {column.links.map((link) => (
                          <li key={link.label}>
                            <FooterAnchor link={link} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </nav>
              )}
            </div>

            <div className="mt-14 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-border pt-6 text-[12.5px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <span>{copyright ?? `© ${year} ${brand.name}`}</span>
                {legal.map((link) => (
                  <FooterAnchor key={link.label} link={link} />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {live && status && (
                  <a
                    href={status.href}
                    className={`inline-flex h-7 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 text-foreground shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-accent ${FOCUS}`}
                  >
                    <span aria-hidden="true" className={`size-2 rounded-full transition-colors duration-500 motion-safe:animate-[ui-breathe_2.4s_ease-in-out_infinite] ${live.dot}`} />
                    <TextMorph>{status.label ?? live.label}</TextMorph>
                  </a>
                )}
                {socials.length > 0 && (
                  <ul className="flex items-center gap-0.5">
                    {socials.map((social) => (
                      <li key={social.label}>
                        <a
                          href={social.href}
                          aria-label={social.label}
                          className={`group grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${FOCUS} [&_svg]:size-4`}
                        >
                          <span className="transition-transform duration-300 ease-[cubic-bezier(0.34,1.36,0.64,1)] group-hover:-translate-y-0.5 motion-reduce:transition-none">{social.icon}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {word ? <Wordmark text={word} reduced={reduced} /> : <div className="h-8" />}
          </div>
        </footer>
      </div>
    </div>
  );
}
