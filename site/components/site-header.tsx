import Link from "next/link";
import { CtaLink, ThemeToggle } from "./client";
import { HeaderMenu } from "./header-menu";
import { Github, Mark } from "./icons";
import { DEMO, REPO, STUDIO } from "@/lib/links";

export const NAV = [
  { label: "Use cases", href: "/#use-cases" },
  { label: "How it works", href: "/#how" },
  { label: "Docs", href: "/docs/" },
  { label: "Pricing", href: "/pricing/" },
];

export function SiteHeader({ wide = false, active }: { wide?: boolean; active?: "docs" | "pricing" }) {
  return (
    <header className="site-header">
      <div className={`site-header-inner${wide ? " wide" : ""}`}>
        <Link href="/" className="flex items-center gap-2 text-ink" aria-label="Untl home">
          <Mark className="size-[18px] text-mark" />
          <span className="text-[17px] leading-6 font-medium tracking-tight">Untl</span>
        </Link>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
          {NAV.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="nav-link"
              aria-current={active === "docs" && l.href === "/docs/" ? "page" : active === "pricing" && l.href === "/pricing/" ? "page" : undefined}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <span className="hidden sm:inline-flex">
            <CtaLink cta="github" href={REPO} className="icon-btn" aria-label="GitHub">
              <Github />
            </CtaLink>
          </span>
          <ThemeToggle />
          <span className="hidden md:inline-flex">
            <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary btn-sm">
              Try the demo
            </CtaLink>
          </span>
          <HeaderMenu items={NAV} demo={DEMO} />
        </div>
      </div>
    </header>
  );
}

const footer = [
  {
    head: "Product",
    links: [
      { label: "Use cases", href: "/#use-cases" },
      { label: "How it works", href: "/#how" },
      { label: "Pricing", href: "/pricing/" },
      { label: "Try the demo", href: DEMO, external: true },
    ],
  },
  {
    head: "Docs",
    links: [
      { label: "Overview", href: "/docs/" },
      { label: "Getting started", href: "/docs/getting-started/" },
      { label: "Concepts", href: "/docs/concepts/" },
      { label: "Use cases and starters", href: "/docs/use-cases/" },
      { label: "API reference", href: "/docs/api-reference/" },
    ],
  },
  {
    head: "Build",
    links: [
      { label: "The 2-minute tour", href: "/docs/tour/" },
      { label: "Import and the manifest", href: "/docs/import/" },
      { label: "Self-host", href: "/docs/self-host/" },
      { label: "Security", href: "/docs/security/" },
      { label: "Unit economics", href: "/docs/unit-economics/" },
    ],
  },
  {
    head: "Code",
    links: [
      { label: "GitHub", href: REPO, external: true },
      { label: "Issues", href: `${REPO}/issues`, external: true },
      { label: "Open Studio", href: STUDIO, external: true },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <Link href="/" className="inline-flex items-center gap-2 text-ink">
            <Mark className="size-4 text-mark" />
            <span className="text-[15px] leading-6 font-medium">Untl</span>
          </Link>
          <p className="t-small mt-3 max-w-[240px] text-quiet">Permanent intelligence, temporary software.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary btn-sm">
              Try the demo
            </CtaLink>
            <CtaLink cta="open_studio" href={STUDIO} className="btn btn-outline btn-sm">
              Open Studio
            </CtaLink>
          </div>
        </div>
        <nav className="site-footer-cols" aria-label="Footer">
          {footer.map((col) => (
            <div key={col.head} className="site-footer-col">
              <h2>{col.head}</h2>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    {"external" in l && l.external ? (
                      <a href={l.href} rel="noopener">
                        {l.label}
                      </a>
                    ) : (
                      <Link href={l.href}>{l.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="site-footer-legal t-mono">
        <span>Open core. Commercial self-host licence.</span>
        <span>untl.fyi</span>
      </div>
    </footer>
  );
}
