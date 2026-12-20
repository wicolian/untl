import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { ArrowUpRight, Check, Github } from "@/components/icons";
import { HeroIn } from "@/components/landing/hero-in";
import { EndLine } from "@/components/landing/end-line";
import { UseCases } from "@/components/landing/use-cases";
import { highlight } from "@/lib/highlight";
import { DEMO, REPO } from "@/lib/links";

const trust = [
  { term: "Row scoping", line: "Checked on the server, every read and write.", href: "/docs/actions-and-rows/" },
  { term: "Audit log", line: "Every action: who, why, before and after.", href: "/docs/actions-and-rows/" },
  { term: "Sign-in", line: "An email code on your domain. SSO is coming.", href: "/docs/security/" },
  { term: "Sandbox", line: "AI-built code runs in a box that ends with the job.", href: "/docs/sandbox/" },
  { term: "Self-host", line: "One image in your own cloud, Docker Compose or Helm.", href: "/docs/self-host/" },
  { term: "Open core", line: "Public code, commercial self-host licence.", href: REPO, external: true },
];

/* No lock-in. Verified in the repository:
   src/builder/project_files.rs (zip export with package.json and untl.json, zip and manifest import),
   sandbox/template/package.json and vite.config.ts (npm ci, npm run build),
   docs/self-host.md and deploy/ (Docker image, Compose, Helm, Postgres with UNTL_DATABASE_URL),
   licensing/README.md (source-available, signed licence, evaluation licence until 18 Jan 2027),
   docs/concepts.md (apps read through the Business map and never copy it). */
const exitFacts = [
  { term: "Export", line: "Every app downloads as a zip that builds on its own with npm run build, plus untl.json." },
  { term: "Self-host", line: "Docker image, Compose, Helm, or several servers on Postgres." },
  { term: "Open core", line: "Public code, source-available. Self-host needs a signed licence; a free evaluation licence runs until 18 Jan 2027." },
  { term: "Your data", line: "Stays on your Business map, connected to your own sources. Apps never hold the only copy. Import back with untl.json." },
];

const plans = [
  { name: "Pilot", price: "Free", per: "for 14 days" },
  { name: "Design partner", price: "$500", per: "a month" },
  { name: "Team", price: "$1,000", per: "a month" },
  { name: "Enterprise", price: "From $30,000", per: "a year" },
];

function SectionHead({ title, line }: { title: React.ReactNode; line?: React.ReactNode }) {
  return (
    <div className="max-w-[640px]">
      <h2 className="t-section text-ink">{title}</h2>
      {line ? <p className="t-lead mt-4 text-body">{line}</p> : null}
    </div>
  );
}

export default async function Home() {
  const manifest = await highlight(
    `{
  "name": "Sales POC: Northwind",
  "data": [{ "object": "account", "access": "read" }],
  "actions": [{ "name": "log_call" }],
  "roles": { "signIn": { "mode": "domain" } },
  "rowRule": { "mode": "match", "field": "email" },
  "until": { "kind": "deal" }
}`,
    "json",
    "untl.json",
  );

  return (
    <>
      <SiteHeader />
      <main id="top">
        {/* 1. Hero */}
        <section className="container-1200 pt-20 sm:pt-28">
          <HeroIn>
            <h1 className="hero-h1 t-display">Apps on your company data that end when the job does.</h1>
          </HeroIn>
          <HeroIn delay={60}>
            <p className="hero-lead t-lead">
              Untl is the governed runtime for disposable software on company data. Every app gets sign-in on your
              domain, rows scoped to each person, and an end.
            </p>
          </HeroIn>
          <HeroIn delay={120}>
            <div className="hero-actions">
              <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary">
                Try the demo
                <ArrowUpRight />
              </CtaLink>
              <CtaLink cta="read_docs" href="/docs/" className="btn btn-outline">
                Read the docs
              </CtaLink>
              <span className="hero-note t-small">No signup. The demo workspace lasts 24 hours.</span>
            </div>
          </HeroIn>
          <HeroIn window className="hero-window">
            <div className="window hero-desktop">
              <div className="window-bar">Studio / Published app</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/shots/app-page-light.webp"
                alt="A published Sales POC app in Untl Studio, with its data rows and end date"
                width={1200}
                height={750}
                fetchPriority="high"
                decoding="async"
                className="only-light"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/shots/app-page-dark.webp"
                alt="A published Sales POC app in Untl Studio, in dark mode"
                width={1200}
                height={750}
                decoding="async"
                className="only-dark"
              />
            </div>
            <div className="window hero-phone">
              <div className="window-bar">Studio / Published app</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/shots/app-page-phone-light.webp"
                alt="A published Sales POC app in Untl Studio on a phone"
                width={390}
                height={844}
                decoding="async"
              />
            </div>
          </HeroIn>
        </section>

        {/* 2. End line */}
        <section className="container-1200 section-pad">
          <SectionHead
            title="Every app carries its own end date."
            line="Six example apps on a six-week track. The stub stops at the day the app closes itself."
          />
          <div className="mt-12">
            <EndLine />
          </div>
        </section>

        {/* 3. Use cases */}
        <section id="use-cases" className="container-1200 section-pad scroll-mt-20">
          <SectionHead
            title="One runtime, every temporary app."
            line="Start from a template or bring your own. Each app opens on company data and closes when its job is done."
          />
          <div className="mt-12">
            <UseCases />
          </div>
        </section>

        {/* 4. How it works */}
        <section id="how" className="container-1200 section-pad scroll-mt-20">
          <SectionHead
            title="Map, write the rules, share the link."
            line="Three steps from a data source to an app that ends on its own."
          />
          <div className="steps mt-14">
            <div className="step">
              <div className="step-text">
                <p className="step-index t-mono">Step 1</p>
                <h3 className="t-title text-ink">Map the company</h3>
                <p className="t-body mt-3 max-w-[440px] text-body">
                  Connect the sources the app needs. Untl keeps each one as a connected list on the Business map, with
                  the fields apps may read.
                </p>
                <p className="step-proof t-mono">
                  <Check />
                  30 sources connect today
                </p>
              </div>
              <div className="window step-shot">
                <div className="window-bar">Business map</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/shots/map-graph-light.webp"
                  alt="The Business map in Untl Studio, with connected objects and their relations"
                  width={720}
                  height={450}
                  loading="lazy"
                  decoding="async"
                  className="only-light"
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/shots/map-graph-dark.webp"
                  alt="The Business map in Untl Studio, in dark mode"
                  width={720}
                  height={450}
                  loading="lazy"
                  decoding="async"
                  className="only-dark"
                />
              </div>
            </div>

            <div className="step">
              <div className="step-text">
                <p className="step-index t-mono">Step 2</p>
                <h3 className="t-title text-ink">Write the rules</h3>
                <p className="t-body mt-3 max-w-[440px] text-body">
                  One untl.json names the data, the actions, who signs in, which rows each person sees and when the app
                  ends.
                </p>
                <p className="step-proof t-mono">
                  <Check />
                  12 of 12 builder test prompts pass
                </p>
              </div>
              <div className="step-code" dangerouslySetInnerHTML={{ __html: manifest }} />
            </div>

            <div className="step">
              <div className="step-text">
                <p className="step-index t-mono">Step 3</p>
                <h3 className="t-title text-ink">Share it, then it ends</h3>
                <p className="t-body mt-3 max-w-[440px] text-body">
                  Send the link. When the end date or the deal stage arrives, the app closes itself and the map stays.
                </p>
                <p className="step-proof t-mono">
                  <Check />
                  The demo workspace lasts 24 hours
                </p>
              </div>
              <div className="window step-shot">
                <div className="window-bar">Studio / Closed app</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/shots/app-page-closed-light.webp"
                  alt="A closed app in Untl Studio, showing its end date and the data it left behind"
                  width={720}
                  height={450}
                  loading="lazy"
                  decoding="async"
                />
              </div>
            </div>
          </div>
        </section>

        {/* 5. Trust */}
        <section id="trust" className="container-1200 section-pad scroll-mt-20">
          <div className="trust-grid">
            <div>
              <SectionHead
                title="Safe to hand to someone outside the company."
                line="Access is checked on the server, every action is logged, and the code is public."
              />
              <div className="trust-rows mt-8">
                {trust.map((t) => (
                  <div key={t.term} className="trust-row">
                    <span className="t-body-m text-ink">{t.term}</span>
                    <span className="t-body text-body">
                      {"external" in t && t.external ? (
                        <a href={t.href} rel="noopener" className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                          {t.line}
                        </a>
                      ) : (
                        <Link href={t.href} className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                          {t.line}
                        </Link>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <p className="t-small mt-4 text-quiet">
                SSO is not built yet. Sign-in today is an email code on your domain.{" "}
                <Link href="/docs/security/" className="underline decoration-line-strong underline-offset-4 hover:text-ink">
                  Read the security page
                </Link>
                .
              </p>
            </div>
            <div className="window">
              <div className="window-bar">Studio / Access</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/shots/view-as-ana-access.webp"
                alt="The Access sheet in Untl Studio showing who can open an app and what each person sees"
                width={480}
                height={540}
                loading="lazy"
                decoding="async"
              />
            </div>
          </div>
          {/* No lock-in block. Facts and file citations are in exitFacts above and in docs/leaving-untl.md. */}
          <div className="exit-block">
            <div>
              <h3 className="t-title text-ink">If we disappear, your apps don&apos;t.</h3>
              <p className="t-body mt-3 max-w-[340px] text-body">
                No lock-in. Everything here is in the public repository today.
              </p>
              <Link href="/docs/leaving-untl/" className="btn-link mt-4">
                Read the exit guide
                <ArrowUpRight />
              </Link>
            </div>
            <div className="exit-rows">
              {exitFacts.map((f) => (
                <div key={f.term} className="exit-row">
                  <span className="t-body-m text-ink">{f.term}</span>
                  <span className="t-body text-body">{f.line}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6. Proof strip */}
        <section className="container-1200 section-pad">
          <SectionHead title="Measured, not promised." />
          <div className="proof-strip mt-10">
            <div className="proof-cell">
              <p className="proof-num">12 of 12</p>
              <p className="proof-line t-small">builder test prompts pass</p>
            </div>
            <div className="proof-cell">
              <p className="proof-num">17.6 s</p>
              <p className="proof-line t-small">median build time</p>
            </div>
            <div className="proof-cell">
              <p className="proof-num">30</p>
              <p className="proof-line t-small">sources connect today</p>
            </div>
          </div>
          <div className="proof-foot t-small">
            <span>One run of 12 prompts on 17 Dec 2026 with Nexus Auto.</span>
            <a href={`${REPO}/blob/main/docs/eval/README.md`} rel="noopener" className="btn-link">
              Read the method
              <ArrowUpRight />
            </a>
          </div>
        </section>

        {/* 7. Pricing teaser */}
        <section id="pricing" className="container-1200 section-pad scroll-mt-20">
          <div className="teaser">
            <div>
              <h2 className="t-section text-ink">Priced on active apps.</h2>
              <p className="t-lead mt-4 max-w-[420px] text-body">
                Members are always free. No credits, no seats. An app that ends stops counting the next month.
              </p>
            </div>
            <div>
              <dl className="teaser-plans">
                {plans.map((p) => (
                  <div key={p.name} className="teaser-plan">
                    <dt className="t-small text-quiet">{p.name}</dt>
                    <dd className="mt-2">
                      <span className="block text-[20px] leading-7 font-medium tracking-[-0.015em] whitespace-nowrap text-ink">{p.price}</span>
                      <span className="t-mono mt-1 block text-quiet">{p.per}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <Link href="/pricing/" className="btn-link mt-4">
                See what each plan includes
                <ArrowUpRight />
              </Link>
            </div>
          </div>
        </section>

        {/* 8. Closing band */}
        <section className="container-1200 pt-[clamp(72px,12vw,160px)] pb-24">
          <div className="closing">
            <div className="closing-body">
              <div>
                <h2 className="t-section max-w-[16ch] text-ink">Open the demo. It ends in 24 hours.</h2>
                <p className="t-lead mt-3 max-w-[460px] text-body">
                  No signup. Pick a starter, share the link, and watch it close on its end date.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary">
                  Try the demo
                  <ArrowUpRight />
                </CtaLink>
                <CtaLink cta="github" href={REPO} className="btn btn-outline">
                  <Github />
                  GitHub
                </CtaLink>
              </div>
            </div>
            <div aria-hidden="true" className="closing-line">
              <span className="t-mono text-quiet">Today</span>
              <span className="relative h-px flex-1 bg-line-strong">
                <span className="absolute -top-px left-0 h-[3px] w-[38%] rounded-full bg-until-line" />
              </span>
              <span className="size-[7px] rotate-45 border border-until-line bg-panel" />
              <span className="t-mono text-until">Until the job is done</span>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
