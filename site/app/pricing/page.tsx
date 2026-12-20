import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { Plus } from "@/components/icons";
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
    lead: "Unlimited members, 3 active POCs",
    sub: "Demo dataset",
    items: ["Business map and templates", "Published apps with share links"],
    cta: { label: "Try the demo", href: DEMO, id: "try_demo" },
  },
  {
    name: "Design partner",
    price: "$500",
    per: "a month, locked 12 months",
    lead: "Unlimited members, 20 active apps",
    sub: "500 outside users a month",
    items: ["Everything in Pilot", "Price locked for 12 months", "Case study in exchange"],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
  },
  {
    name: "Team",
    price: "$1,000",
    per: "a month, or $12,000 a year",
    lead: "Unlimited members, 50 active apps",
    sub: "2,000 outside users a month",
    items: ["Everything in Design partner", "$25 per extra active app", "$2 per extra outside user"],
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
      <SiteHeader active="pricing" />
      <main className="container-1200 pt-20 pb-24 sm:pt-24">
        <div className="max-w-[720px]">
          <h1 className="t-display">Pay per active app and outside user.</h1>
          <p className="t-lead mt-6 text-body">
            Members are always free. No credits, no seats. A plan covers a set number of active apps and outside users.
            An app that ends stops counting the next month.
          </p>
        </div>

        <div className="pricing-cards mt-14">
          {plans.map((p) => (
            <div key={p.name} className={`pricing-card${p.featured ? " featured" : ""}`}>
              <h2 className="t-body-m text-ink">{p.name}</h2>
              <p className="mt-4">
                <span className="block text-[36px] leading-10 font-medium tracking-[-0.025em] text-ink">{p.price}</span>
                <span className="t-mono mt-1 block text-quiet">{p.per}</span>
              </p>
              <p className="t-body mt-5 text-ink">{p.lead}</p>
              <p className="t-small text-quiet">{p.sub}</p>
              <ul className="t-small mt-5 flex-1 space-y-1.5 text-body">
                {p.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
              <CtaLink cta={p.cta.id} href={p.cta.href} className={`btn ${p.featured ? "btn-primary" : "btn-outline"}`}>
                {p.cta.label}
              </CtaLink>
            </div>
          ))}
        </div>

        <section className="mt-20">
          <h2 className="t-section text-ink">Every plan includes</h2>
          <ul className="pricing-included mt-6 max-w-[860px]">
            {included.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>

        <section className="mt-20 grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <div>
            <h2 className="t-section text-ink">What is metered</h2>
            <ul className="t-body mt-5 max-w-[460px] space-y-3 text-body">
              <li>
                <strong className="font-medium text-ink">Active apps:</strong> published and not ended. Builds and AI
                generations are never counted or capped.
              </li>
              <li>
                <strong className="font-medium text-ink">Outside users:</strong> distinct signed-in end users in a
                calendar month, across every published app.
              </li>
            </ul>
          </div>
          <div>
            <h2 className="t-section text-ink">Questions</h2>
            <div className="faq mt-5">
              {faq.map((f) => (
                <details key={f.q}>
                  <summary>
                    <span>{f.q}</span>
                    <Plus />
                  </summary>
                  <p className="faq-answer">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="mt-20 flex flex-wrap items-center gap-3 border-t border-line pt-10">
          <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary">
            Try the demo
          </CtaLink>
          <CtaLink cta="open_studio" href={STUDIO} className="btn btn-outline">
            Open Studio
          </CtaLink>
          <CtaLink cta="enterprise" href={ENTERPRISE} className="btn btn-outline">
            Talk to us
          </CtaLink>
          <Link href="/docs/unit-economics/" className="btn-link ml-auto">
            How we price
          </Link>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
