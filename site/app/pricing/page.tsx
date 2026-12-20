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
    lead: "1 builder, 3 active POCs",
    sub: "Demo dataset",
    items: ["Business map and templates", "Published apps with share links"],
    cta: { label: "Try the demo", href: DEMO, id: "try_demo" },
  },
  {
    name: "Design partner",
    price: "$500",
    per: "a month",
    lead: "5 builders, 20 active apps",
    sub: "500 outside users a month",
    items: ["For the first 10 teams", "Price locked for 12 months", "Requires a written case study"],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
  },
  {
    name: "Team",
    price: "$1,000",
    per: "a month, or $12,000 a year",
    lead: "10 builders, 50 active apps",
    sub: "2,000 outside users a month",
    items: ["Annual billing available", "$25 per extra active app", "$2 per extra outside user"],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
    featured: true,
  },
  {
    name: "Enterprise",
    price: "From $30,000",
    per: "a year",
    lead: "Custom app and user limits",
    sub: "Single sign-on",
    items: ["Audit export", "Self-host licence", "Support terms"],
    cta: { label: "Talk to us", href: ENTERPRISE, id: "enterprise" },
  },
];

const included = [
  "Business map and starters",
  "Published apps with share links and your own domain",
  "Row rules and an audit log",
  "Import an existing app",
  "Review the price before publishing",
  "Monthly AI spend ceiling, or bring your own model key",
];

const faq = [
  {
    q: "What counts as an active app?",
    a: "A published app that has not ended. Once it closes, it stops counting the next month.",
  },
  {
    q: "What is an outside user?",
    a: "A distinct signed-in end user who opens a published app in a calendar month, counted across every published app in the workspace. Builders, viewers and link visitors are not outside users.",
  },
  {
    q: "What happens at the limit?",
    a: "On Design partner and Team, extra usage costs $25 per extra active app and $2 per extra outside user a month. Publishing an app shows the overage before you ship it. After the 14-day pilot, choose a paid plan to keep building.",
  },
  {
    q: "Can we self-host?",
    a: "Yes. Run Untl in your cloud with Docker Compose or Helm. Enterprise includes a commercial self-host licence and support terms.",
  },
  {
    q: "How does the AI spend ceiling work?",
    a: "Each workspace owner sets a monthly ceiling on host-paid AI. At the ceiling, AI builds pause. Templates and published apps keep working. Calls with your own model key do not count toward the ceiling.",
  },
];

export default function Pricing() {
  return (
    <>
      <SiteHeader active="pricing" />
      <main className="container-1200 pb-24">
        <div className="intro plans-intro">
          <h1>Pricing</h1>
          <p>
            <strong>Pay for active apps and outside users.</strong> When an app ends, it stops counting the
            next month.
          </p>
        </div>
        <div className="pricing-cards">
          {plans.map((p) => (
            <section key={p.name} className={p.featured ? "pricing-card featured" : "pricing-card"}>
              <h2>{p.name}</h2>
              <p className="price">{p.price}</p>
              <p className="text-quiet text-sm">{p.per}</p>
              <CtaLink
                cta={p.cta.id}
                href={p.cta.href}
                className={p.featured ? "btn btn-primary" : "btn btn-outline"}
              >
                {p.cta.label}
              </CtaLink>
              <ul>
                {[p.lead, p.sub, ...p.items].map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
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
                <strong className="font-medium text-ink">Active apps:</strong> published and not ended.
                Building a draft does not count.
              </li>
              <li>
                <strong className="font-medium text-ink">Outside users:</strong> distinct signed-in end users
                in a calendar month, across every published app.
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
