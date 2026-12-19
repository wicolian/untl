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
          <Link href="/#builders" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Builders</Link>
          <Link href="/#trust" className="rounded-md px-2.5 py-1.5 hover:bg-hover hover:text-ink">Trust</Link>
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

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-5 py-10 text-sm text-quiet sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-center gap-2 text-ink">
          <Mark className="size-4 text-accent" />
          <span className="font-semibold">Untl</span>
          <span className="text-quiet">Permanent intelligence, temporary software.</span>
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Footer">
          <Link href="/pricing/" className="hover:text-ink">Pricing</Link>
          <Link href="/docs/" className="hover:text-ink">Docs</Link>
          <Link href="/docs/api-reference/" className="hover:text-ink">API</Link>
          <Link href="/docs/self-host/" className="hover:text-ink">Self-host</Link>
          <Link href="/docs/security/" className="hover:text-ink">Security</Link>
          <CtaLink cta="try_demo" href={DEMO} className="hover:text-ink">Demo</CtaLink>
          <CtaLink cta="open_studio" href="https://app.untl.fyi/" className="hover:text-ink">Studio</CtaLink>
          <CtaLink cta="github" href={REPO} className="hover:text-ink">GitHub</CtaLink>
        </nav>
      </div>
    </footer>
  );
}
