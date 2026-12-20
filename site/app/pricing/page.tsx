import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { buttonVariants } from "@/components/ui/button";
import { DEMO, REPO, STUDIO } from "@/lib/links";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Untl pricing: Pilot free for 14 days, Design partner $500 a month, Team $1,000 a month or $12,000 a year, Enterprise from $30,000 a year. Metered on active apps and outside users, never credits or seats.",
};

const ENTERPRISE = `${REPO}/issues/new?title=Enterprise%20plan`;

const plans = [
  {
    name: "Pilot",
    price: "Free",
    per: "for 14 days",
    lead: "1 builder, 3 active POCs",
    sub: "Demo dataset",
    items: ["Business map and templates", "Published apps with share links"],
    cta: { label: "Try the demo", href: DEMO, id: "try_demo" },
  },
  {
    name: "Design partner",
    price: "$500",
    per: "a month, locked 12 months",
    lead: "5 builders, 20 active apps",
    sub: "500 outside users a month",
    items: ["Everything in Pilot", "Price locked for 12 months", "Case study in exchange"],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
  },
  {
    name: "Team",
    price: "$1,000",
    per: "a month, or $12,000 a year",
    lead: "10 builders, 50 active apps",
    sub: "2,000 outside users a month",
    items: [
      "Everything in Design partner",
      "$25 per extra active app",
      "$2 per extra outside user",
    ],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
    featured: true,
  },
  {
    name: "Enterprise",
    price: "From $30,000",
    per: "a year",
    lead: "SSO and audit export",
    sub: "Self-host licence and support terms",
    items: ["Everything in Team", "Self-host licence", "Support terms"],
    cta: { label: "Talk to us", href: ENTERPRISE, id: "enterprise" },
  },
];

const included = [
  "Business map, templates and starters",
  "Published apps with share links and your own domain",
  "Named actions, row rules and an audit log",
  "Import an app from Claude, Lovable, v0 or Codex",
  "Publish check: see what an app adds before you ship it",
  "Monthly AI spend ceiling, or bring your own model key",
];

const faq = [
  {
    q: "What counts as an active app?",
    a: "A published app that has not ended. An app that closes on its date stops counting the next month, so the bill follows the deal, not the backlog.",
  },
  {
    q: "What is an outside user?",
    a: "A distinct signed-in end user who opens a published app in a calendar month, counted across every published app in the workspace. Builders, viewers and link visitors are not outside users.",
  },
  {
    q: "What happens at the limit?",
    a: "On Design partner and Team, nothing stops working: going past the included counts adds $25 per extra active app and $2 per extra outside user a month. Publishing an app shows the overage before you ship it. Pilot runs for 14 days; to keep building after that, move to Design partner or Team.",
  },
  {
    q: "Can we self-host?",
    a: "Yes. Untl is open core: the code is public, and production self-hosting runs from one image on your own cloud with Docker Compose or Helm and a commercial licence. Enterprise includes a self-host licence and support terms. See the self-host guide.",
  },
  {
    q: "How does the AI spend ceiling work?",
    a: "Each workspace owner sets a monthly ceiling on host-paid AI. It is a safety control, not a price: every host-paid model call checks it before the model runs, and at the ceiling AI builds stop with a plain message while templates, skills and published apps keep working. Bring your own model key at any time; those calls never count against the ceiling.",
  },
];

export default function Pricing() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-[1160px] px-5 py-16">
        <p className="mb-3 font-mono text-xs tracking-wide text-quiet uppercase">Pricing</p>
        <h1 className="max-w-[24ch] text-4xl font-semibold tracking-tight text-ink">
          Pay per active app and outside user.
        </h1>
        <p className="mt-4 max-w-[64ch] text-[15px] leading-7 text-body">
          No credits, no seats. A plan covers your builders and a set number of active apps and outside users. An app
          that ends stops counting the next month.
        </p>

        <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((p) => (
            <div
              key={p.name}
              className={`flex flex-col rounded-ui border bg-panel p-5 ${p.featured ? "border-accent" : "border-line"}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold text-ink">{p.name}</h2>
                {p.featured ? (
                  <span className="font-mono text-[11px] tracking-wide text-accent uppercase">Most teams</span>
                ) : null}
              </div>
              <p className="mt-3">
                <span className="block text-3xl font-semibold tracking-tight text-ink">{p.price}</span>
                <span className="mt-1 block text-sm text-quiet">{p.per}</span>
              </p>
              <p className="mt-3 text-sm text-ink">{p.lead}</p>
              <p className="text-sm text-quiet">{p.sub}</p>
              <ul className="mt-4 flex-1 space-y-1.5 text-sm text-body">
                {p.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
              <CtaLink
                cta={p.cta.id}
                href={p.cta.href}
                className={buttonVariants({ variant: p.featured ? "default" : "outline", className: "mt-5" })}
              >
                {p.cta.label}
              </CtaLink>
            </div>
          ))}
        </div>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">What is metered</h2>
          <ul className="mt-4 max-w-[76ch] space-y-2 text-[15px] leading-7 text-body">
            <li>
              <strong className="font-medium text-ink">Active apps:</strong> published and not ended. Builds and AI
              generations are never counted or capped.
            </li>
            <li>
              <strong className="font-medium text-ink">Outside users:</strong> distinct signed-in end users in a calendar
              month, across every published app.
            </li>
          </ul>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">What every plan includes</h2>
          <ul className="mt-5 grid max-w-[84ch] gap-x-8 gap-y-2.5 border-t border-line pt-5 text-[15px] leading-7 text-body sm:grid-cols-2">
            {included.map((item) => (
              <li key={item} className="flex gap-2.5">
                <span aria-hidden="true" className="mt-[11px] size-1 shrink-0 rounded-full bg-graphite" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Questions</h2>
          <dl className="mt-5 max-w-[84ch] border-t border-line">
            {faq.map((f) => (
              <div key={f.q} className="grid gap-1 border-b border-line py-5 sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)] sm:gap-8">
                <dt className="text-[15px] font-medium text-ink">{f.q}</dt>
                <dd className="text-[15px] leading-7 text-body">{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-16 flex flex-wrap items-center gap-3 border-t border-line pt-8">
          <CtaLink cta="try_demo" href={DEMO} className={buttonVariants()}>
            Try the demo
          </CtaLink>
          <CtaLink cta="open_studio" href={STUDIO} className={buttonVariants({ variant: "outline" })}>
            Open Studio
          </CtaLink>
          <CtaLink cta="enterprise" href={ENTERPRISE} className={buttonVariants({ variant: "outline" })}>
            Talk to us
          </CtaLink>
        </section>

        <p className="mt-10 text-sm text-quiet">
          <Link href="/docs/unit-economics/" className="text-body underline underline-offset-4 hover:text-ink">
            How we price
          </Link>
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
