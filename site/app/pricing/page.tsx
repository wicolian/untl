import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { buttonVariants } from "@/components/ui/button";
import { DEMO, REPO, STUDIO } from "@/lib/links";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Untl pricing: Pilot free for 14 days, Design partner $500 a month, Team $1,000 a month or $12,000 a year, Enterprise from $30,000 a year. Metered on active apps and external users, no credits or seats.",
};

const ENTERPRISE = `${REPO}/issues/new?title=Enterprise%20plan`;

const plans = [
  {
    name: "Pilot",
    price: "Free",
    per: "for 14 days",
    lead: "1 builder, 3 active POCs",
    sub: "Demo dataset",
    items: ["Business map and templates", "3 active POCs", "Published apps with share links"],
    cta: { label: "Try the demo", href: DEMO, id: "try_demo" },
  },
  {
    name: "Design partner",
    price: "$500",
    per: "a month, locked 12 months",
    lead: "5 builders, 20 active apps",
    sub: "500 external users a month",
    items: ["Everything in Pilot", "Price locked for 12 months", "Case study in exchange"],
    cta: { label: "Open Studio", href: STUDIO, id: "open_studio" },
  },
  {
    name: "Team",
    price: "$1,000",
    per: "a month, or $12,000 a year",
    lead: "10 builders, 50 active apps",
    sub: "2,000 external users a month",
    items: [
      "Everything in Design partner",
      "$25 per extra active app",
      "$2 per extra external user",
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

const comparables = [
  {
    tool: "Navattic",
    price: "$6,000 a year for 5 seats",
    note: "Base plan, read December 2026",
    source: "Prospeo",
  },
  {
    tool: "Walnut",
    price: "$9,000 to $20,000 a year",
    note: "Reported range, read December 2026",
    source: "HowdyGo, Costbench",
  },
  {
    tool: "Retool",
    price: "$8 per external user, up to 250 users",
    note: "External user pricing, read December 2026",
    source: "Retool",
  },
];

const margins = [
  ["Price", "$500.00", "$500.00", "$1,000.00", "$1,000.00"],
  ["AI builds (expected 500 / 1,000)", "$6.30", "$71.43", "$12.60", "$142.86"],
  ["Active apps (A: $0.05 each)", "$1.00", "$1.00", "$2.50", "$2.50"],
  ["External users (A: $0.005 each)", "$2.50", "$2.50", "$10.00", "$10.00"],
  ["Hosting baseline (A: $1.59)", "$1.59", "$1.59", "$1.59", "$1.59"],
  ["Stripe fees (3.6% + $0.30)", "$18.30", "$18.30", "$36.30", "$36.30"],
  ["Cost to serve", "$29.69", "$94.82", "$62.99", "$193.25"],
  ["Gross margin", "94.1%", "81.0%", "93.7%", "80.7%"],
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
          No credits, no seats: a plan covers your builders and a set number of active apps and signed-in
          external users, and publishing an app shows what it adds before you ship it. A POC that closes
          ends on its date and stops counting the next month.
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
                <span className="text-3xl font-semibold tracking-tight text-ink">{p.price}</span>{" "}
                <span className="text-sm text-quiet">{p.per}</span>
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
          <ul className="mt-4 grid max-w-[84ch] gap-3 text-[15px] leading-7 text-body sm:grid-cols-2">
            <li>
              <strong className="font-medium text-ink">Active apps:</strong> published and not ended. Builds and AI
              generations are never counted or capped.
            </li>
            <li>
              <strong className="font-medium text-ink">External users:</strong> distinct signed-in end users in a
              calendar month, across every published app.
            </li>
            <li>
              <strong className="font-medium text-ink">Before publish:</strong>{" "}
              <code className="rounded bg-well px-1 py-0.5 font-mono text-[13px]">GET /api/billing/impact?app=...</code>{" "}
              shows one active app and the outside users the app invites, and any overage it adds.
            </li>
            <li>
              <strong className="font-medium text-ink">Builders:</strong> the people who build in the workspace. Viewers
              and end users are never seats.
            </li>
          </ul>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Comparables</h2>
          <p className="mt-3 max-w-[72ch] text-[15px] leading-7 text-body">
            Sales-engineering POC tools price per seat or per external user. Untl replaces engineer-weeks per POC, so
            $12,000 a year for Team sits at the low end. Prices were read from search-result pages in December 2026;
            confirm them before quoting.
          </p>
          <div className="mt-6 overflow-x-auto rounded-ui border border-line">
            <table className="w-full min-w-[620px] text-left text-sm">
              <thead className="bg-panel text-quiet">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Tool</th>
                  <th className="px-4 py-2.5 font-medium">Published price</th>
                  <th className="px-4 py-2.5 font-medium">Note</th>
                  <th className="px-4 py-2.5 font-medium">Source</th>
                </tr>
              </thead>
              <tbody>
                {comparables.map((row) => (
                  <tr key={row.tool} className="border-t border-line text-body">
                    <td className="px-4 py-2.5 font-medium text-ink">{row.tool}</td>
                    <td className="px-4 py-2.5">{row.price}</td>
                    <td className="px-4 py-2.5 text-quiet">{row.note}</td>
                    <td className="px-4 py-2.5 text-quiet">{row.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Spend you can predict</h2>
          <ul className="mt-4 grid max-w-[84ch] gap-3 text-[15px] leading-7 text-body sm:grid-cols-2">
            <li>
              Each workspace owner sets a monthly AI spend ceiling. It is a safety control, not a price: every host-paid
              model call checks it before the model runs.
            </li>
            <li>At the ceiling, AI builds stop with a plain message. Templates, skills and live apps keep working.</li>
            <li>An account-wide daily ceiling caps host-paid AI across every workspace in the same atomic write.</li>
            <li>Bring your own model key at any time: those calls never count against the ceiling.</li>
          </ul>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Unit economics</h2>
          <p className="mt-3 max-w-[76ch] text-[15px] leading-7 text-body">
            Measured: about $0.007 per generated app and $1.59 a month of serverless hosting per workspace (Lambda,
            API Gateway, DynamoDB on demand, SES and logs). Assumed (A): an average AI build costs $0.0126 with 20%
            background builds at 5 calls; an active app adds $0.05 a month in guest traffic and storage; an external
            user adds $0.005 a month in sign-in emails and requests. Expected use is 500 AI builds for Design partner
            and 1,000 for Team; the ceiling column uses the default AI spend ceiling ($100 and $200) at the measured
            cost. Overage ($25 per active app, $2 per external user) costs about $0.05 and $0.005 to serve, above 99%
            margin. There are no customers yet: these are costs, not revenue.
          </p>
          <div className="mt-6 overflow-x-auto rounded-ui border border-line">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="bg-panel text-quiet">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Per workspace per month</th>
                  <th className="px-4 py-2.5 font-medium">Design partner, expected</th>
                  <th className="px-4 py-2.5 font-medium">Design partner, at ceiling</th>
                  <th className="px-4 py-2.5 font-medium">Team, expected</th>
                  <th className="px-4 py-2.5 font-medium">Team, at ceiling</th>
                </tr>
              </thead>
              <tbody>
                {margins.map((row, i) => (
                  <tr
                    key={row[0]}
                    className={`border-t border-line ${i >= margins.length - 2 ? "font-medium text-ink" : "text-body"}`}
                  >
                    {row.map((cell, j) => (
                      <td key={j} className="px-4 py-2.5 tabular-nums">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 max-w-[76ch] text-sm leading-6 text-quiet">
            Enterprise from $30,000 a year (self-hosted or hosted, $2,500 a month equivalent) carries about 94% margin
            at expected use and 82% at its $500 AI ceiling. Break-even at an assumed $300 a month of fixed cost is one
            Design partner or one Team workspace. Every assumption and the full math are in{" "}
            <Link href={`${REPO}/blob/main/docs/unit-economics.md`} className="text-ink underline underline-offset-4">
              docs/unit-economics.md
            </Link>
            .
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
