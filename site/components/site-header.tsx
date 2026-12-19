import Link from "next/link";
import { buttonVariants } from "./ui/button";
import { CtaLink, ThemeToggle } from "./client";
import { Github, Mark } from "./icons";
import { DEMO, REPO } from "@/lib/links";

export function SiteHeader({ wide = false }: { wide?: boolean }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper">
      <div className={`mx-auto flex h-14 items-center gap-6 px-5 ${wide ? "max-w-[1320px]" : "max-w-[1160px]"}`}>
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-ink">
          <Mark className="size-[18px] text-accent" />
          <span className="text-[17px]">Untl</span>
        </Link>
        <nav className="hidden items-center gap-1 text-sm text-body sm:flex" aria-label="Main">
          <Link href="/#layers" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Layers</Link>
          <Link href="/#deal" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Deal loop</Link>
          <Link href="/#rows" className="hidden rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink md:inline">Rows</Link>
          <Link href="/#builders" className="hidden rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink md:inline">Import</Link>
          <Link href="/pricing/" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Pricing</Link>
          <Link href="/docs/" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Docs</Link>
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <CtaLink cta="github" href={REPO} className={buttonVariants({ variant: "ghost", size: "sm", className: "hidden sm:inline-flex" })}>
            <Github />
            GitHub
          </CtaLink>
          <ThemeToggle />
          <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "sm" })}>
            Try the demo
          </CtaLink>
        </div>
      </div>
    </header>
  );
}

const footer = [
  {
    head: "Product",
    links: [
      { label: "Deal loop", href: "/#deal" },
      { label: "Row scoping", href: "/#rows" },
      { label: "Import", href: "/#builders" },
      { label: "Pricing", href: "/pricing/" },
    ],
  },
  {
    head: "Build",
    links: [
      { label: "Docs", href: "/docs/" },
      { label: "Tour", href: "/docs/tour/" },
      { label: "API", href: "/docs/api-reference/" },
      { label: "Import guide", href: "/docs/import/" },
    ],
  },
  {
    head: "Run",
    links: [
      { label: "Self-host", href: "/docs/self-host/" },
      { label: "Security", href: "/docs/security/" },
      { label: "Actions and rows", href: "/docs/actions-and-rows/" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-[1160px] gap-10 px-5 pt-14 pb-10 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)]">
        <div>
          <Link href="/" className="inline-flex items-center gap-2 text-ink">
            <Mark className="size-4 text-accent" />
            <span className="font-semibold">Untl</span>
          </Link>
          <p className="mt-3 max-w-[240px] text-quiet">Permanent intelligence, temporary software.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "sm" })}>Try the demo</CtaLink>
            <CtaLink cta="open_studio" href="https://app.untl.fyi/" className={buttonVariants({ variant: "outline", size: "sm" })}>Open Studio</CtaLink>
          </div>
        </div>
        <nav className="grid grid-cols-2 gap-8 sm:grid-cols-4" aria-label="Footer">
          {footer.map((col) => (
            <div key={col.head}>
              <p className="font-mono text-[11px] tracking-wide text-quiet uppercase">{col.head}</p>
              <ul className="mt-3 space-y-2">
                {col.links.map((l) => (
                  <li key={l.label}>
                    <Link href={l.href} className="text-body hover:text-ink">{l.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div>
            <p className="font-mono text-[11px] tracking-wide text-quiet uppercase">Code</p>
            <ul className="mt-3 space-y-2">
              <li><CtaLink cta="github" href={REPO} className="text-body hover:text-ink">GitHub</CtaLink></li>
              <li><a href={`${REPO}/issues`} className="text-body hover:text-ink">Issues</a></li>
            </ul>
          </div>
        </nav>
      </div>
      <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-5 font-mono text-[11px] text-quiet">
        <span>Open core. Commercial self-host licence.</span>
        <span>untl.fyi</span>
      </div>
    </footer>
  );
}
