import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { buttonVariants } from "@/components/ui/button";
import { DEMO, REPO } from "@/lib/links";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Untl pricing per workspace: Pilot free for 14 days, Team $29 a month, Scale $199 a month. Measured AI cost, AWS cost per workspace and gross margin per plan.",
};

const plans = [
  {
    name: "Pilot",
    price: "Free",
    per: "for 14 days",
    builds: "50 AI builds",
    ceiling: "$1 AI spend ceiling",
    items: ["Business map from your data", "Templates and saved skills", "Published apps with share links"],
    cta: { label: "Try the demo", href: DEMO, id: "try_demo" },
  },
  {
    name: "Team",
    price: "$29",
    per: "per workspace / month",
    builds: "500 AI builds a month",
    ceiling: "$10 default AI spend ceiling",
    items: ["Everything in Pilot", "Own subdomain and embeds", "Shared objects across apps"],
    cta: { label: "Open Studio", href: "https://app.untl.fyi/", id: "open_studio" },
    featured: true,
  },
  {
    name: "Scale",
    price: "$199",
    per: "per workspace / month",
    builds: "2,000 AI builds a month",
    ceiling: "$40 default AI spend ceiling",
    items: ["Everything in Team", "Self-host license", "SSO (coming)"],
    cta: { label: "Read self-host", href: "/docs/self-host/", id: "self_host" },
  },
];

const margins = [
  ["Price", "$29.00", "$29.00", "$199.00", "$199.00"],
  ["AI builds ($0.0126 each)", "$2.52", "$6.30", "$10.08", "$25.20"],
  ["AI steps in apps", "$0.22", "$0.22", "$0.88", "$0.88"],
  ["AWS (serverless, us-east-1)", "$1.59", "$1.59", "$6.40", "$6.40"],
  ["Stripe fees", "$1.34", "$1.34", "$7.46", "$7.46"],
  ["Cost to serve", "$5.67", "$9.45", "$24.82", "$39.94"],
  ["Gross margin", "80.4%", "67.4%", "87.5%", "79.9%"],
];

export default function Pricing() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-[1160px] px-5 py-16">
        <p className="mb-3 font-mono text-xs tracking-wide text-quiet uppercase">Pricing</p>
        <h1 className="max-w-[22ch] text-4xl font-semibold tracking-tight text-ink">
          Pay per workspace. The map stays, apps come and go.
        </h1>
        <p className="mt-4 max-w-[62ch] text-[15px] leading-7 text-body">
          One workspace is one Business map. Guests who fill in your apps never need a seat. An AI build is one model
          call that plans, guides or builds an app; templates, saved skills and published apps are never counted.
        </p>

        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {plans.map((p) => (
            <div
              key={p.name}
              className={`flex flex-col rounded-ui border bg-panel p-5 ${p.featured ? "border-accent" : "border-line"}`}
            >
              <div className="flex items-baseline justify-between">
                <h2 className="text-lg font-semibold text-ink">{p.name}</h2>
                {p.featured ? <span className="font-mono text-[11px] tracking-wide text-accent uppercase">Most teams</span> : null}
              </div>
              <p className="mt-3">
                <span className="text-3xl font-semibold tracking-tight text-ink">{p.price}</span>{" "}
                <span className="text-sm text-quiet">{p.per}</span>
              </p>
              <p className="mt-3 text-sm text-ink">{p.builds}</p>
              <p className="text-sm text-quiet">{p.ceiling}</p>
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
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Spend you can predict</h2>
          <ul className="mt-4 grid max-w-[80ch] gap-3 text-[15px] leading-7 text-body sm:grid-cols-2">
            <li>Each workspace owner sets a monthly AI spend ceiling. Every AI build checks it before the model is called.</li>
            <li>At the ceiling, AI builds stop with a plain message. Templates, skills and live apps keep working.</li>
            <li>An account-wide daily ceiling caps host-paid AI across every workspace in the same atomic write.</li>
            <li>Bring your own model key at any time: those calls never count against a plan.</li>
          </ul>
        </section>

        <section className="mt-16">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Unit economics</h2>
          <p className="mt-3 max-w-[72ch] text-[15px] leading-7 text-body">
            One generated app costs about $0.007 in model calls (measured, 10 runs). A background build is assumed to be
            5 calls. Expected use is 40% of the included builds; full use is all of them. AWS is estimated from the real
            serverless stack: Lambda, API Gateway, DynamoDB on demand, SES and logs. There are no customers yet; these are
            costs, not revenue.
          </p>
          <div className="mt-6 overflow-x-auto rounded-ui border border-line">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-panel text-quiet">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Per workspace per month</th>
                  <th className="px-4 py-2.5 font-medium">Team, expected</th>
                  <th className="px-4 py-2.5 font-medium">Team, full use</th>
                  <th className="px-4 py-2.5 font-medium">Scale, expected</th>
                  <th className="px-4 py-2.5 font-medium">Scale, full use</th>
                </tr>
              </thead>
              <tbody>
                {margins.map((row, i) => (
                  <tr key={row[0]} className={`border-t border-line ${i >= margins.length - 2 ? "font-medium text-ink" : "text-body"}`}>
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
          <p className="mt-4 max-w-[72ch] text-sm leading-6 text-quiet">
            Break-even at an assumed $300 a month of fixed cost: 13 Team workspaces or 2 Scale workspaces. A 14-day Pilot
            costs at most about $1.43. Every assumption and the full math are in{" "}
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
