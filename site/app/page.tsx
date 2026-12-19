import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CopyButtons, CtaLink } from "@/components/client";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ArrowRight, ArrowUpRight, Code, Github, Key, Log, Rows, Server } from "@/components/icons";
import { HeroLedger } from "@/components/landing/hero-ledger";
import { Layers } from "@/components/landing/layers";
import { DealLoop } from "@/components/landing/deal-loop";
import { ViewAs } from "@/components/landing/view-as";
import { Builders } from "@/components/landing/builders";
import { Heading } from "@/components/landing/frame";
import { Reveal } from "@/components/landing/motion";
import { highlight } from "@/lib/highlight";
import { DEMO, REPO } from "@/lib/links";

const trust = [
  { icon: Rows, term: "Row scoping", line: "Checked on the server, every read and write.", href: "/docs/actions-and-rows/" },
  { icon: Log, term: "Audit log", line: "Every action: who, why, before and after.", href: "/docs/actions-and-rows/" },
  { icon: Key, term: "SSO", line: "Email-code sign-in on your domain today.", coming: true, href: "/docs/security/" },
  { icon: Server, term: "Self-host", line: "One image. Docker Compose or Helm.", href: "/docs/self-host/" },
  { icon: Code, term: "Open core", line: "Public code, commercial self-host licence.", href: REPO },
];

const plans = [
  { name: "Pilot", price: "Free", per: "14 days" },
  { name: "Design partner", price: "$500", per: "a month" },
  { name: "Team", price: "$1,000", per: "a month" },
  { name: "Enterprise", price: "$30,000", per: "a year, from" },
];

/** One section: a short heading, then the visual. Space between sections is one token. */
function Section({ id, title, line, children, after }: { id: string; title: React.ReactNode; line?: React.ReactNode; children: React.ReactNode; after?: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mx-auto max-w-[1160px] px-5 pt-[clamp(96px,12vw,160px)]">
        <Reveal>
          <Heading title={title} line={line} />
        </Reveal>
        <div className="mt-12 sm:mt-14">{children}</div>
        {after}
      </div>
    </section>
  );
}

export default async function Home() {
  const manifest = await highlight(
    `{
  "name": "Usage dashboard: Northwind",
  "data": [{ "object": "account", "access": "read" }],
  "actions": [{ "name": "log_call" }],
  "roles": { "signIn": { "mode": "domain" } },
  "rowRule": { "mode": "match", "field": "email" },
  "until": { "kind": "deal" }
}`,
    "json",
  );

  return (
    <>
      <SiteHeader />
      <main id="top">
        {/* Hero: one line, one sentence, the product moving. */}
        <section className="mx-auto max-w-[1160px] px-5 pt-14 sm:pt-20">
          <h1 className="arrive text-[clamp(40px,5.2vw,66px)] leading-[1.03] font-semibold tracking-[-0.045em] text-balance text-ink">
            <span className="block">A working POC by the next call.</span>
            <span className="block text-quiet">Gone when the deal closes.</span>
          </h1>
          <p className="arrive arrive-2 mt-6 max-w-[560px] text-[clamp(17px,1.5vw,19px)] leading-[1.55] text-pretty text-body">
            Untl is the governed runtime for disposable software on company data. Every app gets sign-in on your
            domain, rows scoped to each person, and an end.
          </p>
          <div className="arrive arrive-3 mt-8 flex flex-wrap items-center gap-3">
            <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "lg", className: "active:scale-[0.97]" })}>
              Try the demo
              <ArrowUpRight />
            </CtaLink>
            <CtaLink cta="read_docs" href="/docs/" className={buttonVariants({ variant: "outline", size: "lg", className: "active:scale-[0.97]" })}>
              Read the docs
            </CtaLink>
            <span className="text-[13px] text-quiet">No signup. The demo expires after 24 hours.</span>
          </div>
          <div className="arrive-4 mt-12 sm:mt-14">
            <HeroLedger />
          </div>
        </section>

        <Section
          id="layers"
          title="Three layers under every app."
          line="However the app was made, it runs on the same map, the same actions and the same runtime."
        >
          <Layers />
        </Section>

        <Section
          id="deal"
          title="Built for the deal, not the backlog."
          line="The sales engineer ships the missing feature by the next call. It stays open until the deal closes."
          after={
            <Link href="/docs/deal-loop/" className={buttonVariants({ variant: "link", className: "mt-6 h-auto" })}>
              How the deal loop works
              <ArrowRight />
            </Link>
          }
        >
          <DealLoop />
        </Section>

        <Section
          id="rows"
          title="Each person sees only their rows."
          line="One rule per app, checked on the server. Another person's row answers like a row that does not exist."
          after={
            <Link href="/docs/actions-and-rows/" className={buttonVariants({ variant: "link", className: "mt-8 h-auto" })}>
              How row scoping works
              <ArrowRight />
            </Link>
          }
        >
          <ViewAs />
        </Section>

        <Section
          id="builders"
          title="Bring an app from any builder."
          line="Untl reads it, proposes bindings to your map, and runs it once you confirm."
          after={
            <Link href="/docs/import/" className={buttonVariants({ variant: "link", className: "mt-8 h-auto" })}>
              How import works
              <ArrowRight />
            </Link>
          }
        >
          <Reveal>
            <Builders manifest={manifest} />
          </Reveal>
        </Section>

        {/* Trust strip */}
        <section id="trust" className="scroll-mt-20">
          <div className="mx-auto max-w-[1160px] px-5 pt-[clamp(96px,12vw,160px)]">
            <Reveal>
              <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-ink sm:text-[26px]">Safe to hand to someone outside the company.</h2>
            </Reveal>
            <Reveal delay={80}>
              <ul className="mt-8 grid grid-cols-2 gap-x-6 border-t border-line sm:grid-cols-3 lg:grid-cols-5 lg:gap-x-0 lg:divide-x lg:divide-line lg:border-b">
                {trust.map((t) => {
                  const Icon = t.icon;
                  return (
                    <li key={t.term} className="border-b border-line py-6 lg:border-b-0 lg:px-5 lg:first:pl-0">
                      <a href={t.href} className="group block">
                        <Icon className="size-[18px] text-quiet transition-colors group-hover:text-ink" />
                        <p className="mt-4 flex items-center gap-2 text-[15px] font-semibold text-ink">
                          {t.term}
                          {t.coming ? <Badge tone="quiet">Coming</Badge> : null}
                        </p>
                        <p className="mt-1 text-[13.5px] leading-5 text-body">{t.line}</p>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </Reveal>
          </div>
        </section>

        {/* Pricing teaser: one line and the four prices. */}
        <section id="pricing" className="scroll-mt-20">
          <div className="mx-auto max-w-[1160px] px-5 pt-[clamp(96px,12vw,160px)]">
            <Reveal className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:items-end">
              <div>
                <h2 className="text-[32px] leading-[1.08] font-semibold tracking-[-0.035em] text-ink sm:text-[44px]">Priced on active apps.</h2>
                <p className="mt-4 max-w-[420px] text-[17px] leading-7 text-body">No credits, no seats. An app that ends stops counting the next month.</p>
              </div>
              <div>
                <dl className="grid grid-cols-2 overflow-hidden rounded-[14px] border border-line bg-panel sm:grid-cols-4">
                  {plans.map((p, i) => (
                    <div key={p.name} className={`p-4 sm:p-5 ${i % 2 ? "border-l border-line" : ""} ${i > 1 ? "border-t border-line sm:border-t-0" : ""} ${i === 2 ? "sm:border-l" : ""}`}>
                      <dt className="text-[13px] text-quiet">{p.name}</dt>
                      <dd className="mt-2">
                        <span className="text-[24px] leading-none font-semibold tracking-[-0.02em] text-ink">{p.price}</span>
                        <span className="mt-1 block font-mono text-[11px] text-quiet">{p.per}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
                <Link href="/pricing/" className={buttonVariants({ variant: "link", className: "mt-4 h-auto" })}>
                  See what each plan includes
                  <ArrowRight />
                </Link>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Closing band */}
        <section className="px-5 pt-[clamp(96px,12vw,160px)] pb-24">
          <Reveal className="mx-auto max-w-[1120px] overflow-hidden rounded-[20px] border border-line bg-panel">
            <div className="flex flex-col gap-8 px-6 py-12 sm:px-12 sm:py-16 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h2 className="max-w-[16ch] text-[32px] leading-[1.06] font-semibold tracking-[-0.035em] text-ink sm:text-[44px]">See it in two minutes.</h2>
                <p className="mt-3 max-w-[440px] text-[16px] leading-7 text-body">Open a POC starter, share it, watch it get used, close it.</p>
              </div>
              <div className="flex flex-wrap gap-3">
                <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "lg", className: "active:scale-[0.97]" })}>
                  Try the demo
                  <ArrowUpRight />
                </CtaLink>
                <CtaLink cta="github" href={REPO} className={buttonVariants({ variant: "outline", size: "lg", className: "active:scale-[0.97]" })}>
                  <Github />
                  GitHub
                </CtaLink>
              </div>
            </div>
            <div aria-hidden="true" className="flex items-center gap-3 border-t border-line px-6 py-4 sm:px-12">
              <span className="font-mono text-[11px] text-quiet">Today</span>
              <span className="relative h-px flex-1 bg-line-strong">
                <span className="absolute -top-px left-0 h-[3px] w-[38%] rounded-full bg-until-line" />
              </span>
              <span className="size-[7px] rotate-45 border border-until-line bg-panel" />
              <span className="font-mono text-[11px] text-until">Until the deal closes</span>
            </div>
          </Reveal>
        </section>
      </main>
      <SiteFooter />
      <CopyButtons />
    </>
  );
}
