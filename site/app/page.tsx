import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CopyButtons, CtaLink } from "@/components/client";
import { Shot } from "@/components/shot";
import { UntilLine } from "@/components/until-line";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ArrowRight, ArrowUpRight, Github } from "@/components/icons";
import { highlight } from "@/lib/highlight";
import { DEMO, REPO, STUDIO } from "@/lib/links";

const layers = [
  {
    name: "Business map",
    what: "Connected sources become shared objects such as Account, Deal and Ticket. Apps read through the map instead of copying it.",
    why: "Apps that copy data make silos and stale numbers. On the map, deleting an app leaves its data behind for the next one.",
  },
  {
    name: "Scoped actions",
    what: "Every write is a named action with a role check, an optional confirm, a required reason and a log entry.",
    why: "Generated code has no other way to change rows. A write to a table the action did not declare is refused and undone.",
  },
  {
    name: "Runtime",
    what: "A hosted sandbox, end-user sign-in on your subdomain or share link, per-user row scoping checked on the server, and an end condition.",
    why: "Lovable and Claude output has no auth, tenancy or retirement. Untl adds all three before anyone outside opens it.",
  },
];

const loop = [
  {
    n: "01",
    title: "Connect",
    text: "Connect your demo dataset or product database read-only. Connect HubSpot or Salesforce for the deal and its contacts.",
  },
  {
    n: "02",
    title: "Build",
    text: "Open a POC starter: a custom dashboard, an approval flow or an integration preview. Shape it on the prospect and a map object, or describe the change in plain words.",
  },
  {
    n: "03",
    title: "Share",
    text: "Put it on your subdomain. The prospect signs in with an email code and sees only their rows. View as shows you exactly what they will see before you send it.",
  },
  {
    n: "04",
    title: "Watch",
    text: "The usage feed shows who opened it, what they did and when: opens, saves and actions, per person.",
  },
  {
    n: "05",
    title: "Close",
    text: "The app ends on its date or when the deal turns Closed Won or Closed Lost. Push the result and usage to the deal. Promote to spec hands engineering the manifest, the spec and a working reference.",
  },
];

const otherUses = [
  {
    title: "Partner and event portals",
    text: "The Hackathon portal starter: teams submit, judges score, the leaderboard ranks live. Entries stay on the map for your CRM and the next event.",
  },
  {
    title: "Ops consoles",
    text: "The Admin console starter: each change shows before and after, needs a reason and goes in the audit log. Confirmed writes to Postgres, HTTP APIs, Jira and GitHub exist today.",
    coming: "Action-level write-back to source systems",
  },
  {
    title: "Customer mini apps",
    text: "Embed an app in your product with one script tag, inline or as a chat button, in your brand.",
    coming: "Pre-authenticated embed for signed-in outside users",
  },
  {
    title: "Stand-ins",
    text: "Cover a broken or missing tool with a gap, a slot, an end condition and a scorecard. The Gallery includes a Code review stand-in.",
  },
];

const trust = [
  {
    term: "Row scoping",
    text: "One rule per app, written as a sentence: each person sees rows where a field matches their email, their email domain, their company from a CRM contact, or a list you assign. The server applies it to every read and write. With no rule, outside people see no rows. Publishing Everyone sees all rows for a sensitive shared object is blocked until the owner confirms.",
  },
  {
    term: "Actions and audit",
    text: "Each action names who may run it, which tables it may change, and whether it needs a confirm or a reason. Every call is logged with the caller, the changes before and after, and whether it succeeded. A refused call is undone. Per-record history shows every action that changed one shared record.",
  },
  {
    term: "Sign-in",
    text: "Email one-time-code sign-in on your own subdomain. Choose anyone with an email code, one email domain, named emails, or contacts on a CRM deal. End users never see Studio.",
  },
  {
    term: "Self-host and open core",
    text: "One image with Docker Compose or Helm, workspaces and data stay on your servers. The code is public, with a commercial self-host licence. The repository includes an evaluation licence valid until 18 Jan 2027.",
  },
];

const coming = [
  "One-click OAuth for data sources",
  "SSO",
  "Identity matching across sources",
  "Action-level write-back to source systems",
  "Agents calling actions through MCP",
  "Pre-authenticated embed for signed-in outside users",
  "A wider catalogue of 25 connectors",
];

const today = [
  "CSV",
  "Google Sheets",
  "Postgres",
  "Snowflake",
  "Databricks Genie",
  "HTTP API",
  "Jira",
  "GitHub",
  "Slack",
  "Call recordings (Fireflies)",
];

function Section({
  id,
  title,
  lede,
  children,
}: {
  id?: string;
  title: string;
  lede?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-16 border-t border-line">
      <div className="mx-auto max-w-[1160px] px-5 py-20 sm:py-24">
        <div className="max-w-[680px]">
          <h2 className="text-[30px] leading-[1.12] font-semibold tracking-[-0.025em] text-balance text-ink sm:text-[38px]">{title}</h2>
          {lede ? <div className="mt-4 text-[17px] leading-7 text-pretty text-body">{lede}</div> : null}
        </div>
        {children}
      </div>
    </section>
  );
}

export default async function Home() {
  const manifest = await highlight(
    `{
  "version": 1,
  "name": "Usage dashboard: Northwind",
  "data": [{ "object": "account", "fields": ["name", "seats", "weekly_active"], "access": "read" }],
  "actions": [{ "name": "log_call", "label": "Log a call", "ownerOnly": false }],
  "roles": { "signIn": { "mode": "domain", "domain": "northwind.example" } },
  "rowRule": { "mode": "match", "field": "email" },
  "until": { "kind": "date", "at": 1798761600000 }
}`,
    "json",
  );
  const selfHost = await highlight("docker compose up -d --build\nhelm install untl deploy/helm/untl -n untl", "bash");

  return (
    <>
      <SiteHeader />
      <main id="top">
        {/* Hero */}
        <section className="mx-auto max-w-[1160px] px-5 pt-16 pb-16 sm:pt-24">
          <div className="max-w-[820px]">
            <h1 className="text-[40px] leading-[1.04] font-semibold tracking-[-0.035em] text-balance text-ink sm:text-[62px]">
              Anyone can generate an app. <span className="block text-body">Untl decides what it may touch, who may use it, and when it ends.</span>
            </h1>
            <p className="mt-7 max-w-[620px] text-[18px] leading-8 text-pretty text-body sm:text-[19px]">
              Untl is the governed runtime for disposable software on company data. Sales engineers ship a working proof
              of concept of a missing feature by the next call: on the prospect&apos;s own subdomain, seeing only their
              rows, open until the deal closes.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "lg" })}>
                Try the demo
                <ArrowUpRight />
              </CtaLink>
              <CtaLink cta="read_docs" href="/docs/" className={buttonVariants({ variant: "outline", size: "lg" })}>
                Read the docs
              </CtaLink>
              <CtaLink cta="open_studio" href={STUDIO} className={buttonVariants({ variant: "ghost", size: "lg", className: "text-body" })}>
                Open Studio
                <ArrowRight />
              </CtaLink>
            </div>
            <p className="mt-4 text-sm text-quiet">The demo needs no signup. The workspace and its data expire after 24 hours.</p>
          </div>

          {/* Sample contract strip */}
          <div className="mt-14 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)] lg:items-end">
            <Shot
              priority
              src="/shots/ledger-light.png"
              darkSrc="/shots/ledger-dark.png"
              alt="The app ledger in Untl Studio: four apps with who uses them, their status and an Until line for each end date."
              caption="The app ledger in Studio. Each app carries its Until line: who uses it, its status and when it ends."
            />
            <div className="rounded-ui border border-line bg-panel p-5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[15px] font-semibold text-ink">POC: usage dashboard, Northwind</p>
                <Badge tone="positive">Live</Badge>
              </div>
              <p className="mt-1 text-[13px] text-quiet">The Contract panel in plain words.</p>
              <dl className="mt-4 divide-y divide-line text-[14px] leading-6">
                <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 py-2.5">
                  <dt className="text-quiet">Reads</dt>
                  <dd className="text-body">Account, Deal. Read only.</dd>
                </div>
                <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 py-2.5">
                  <dt className="text-quiet">May do</dt>
                  <dd className="text-body">Log a call. Needs a reason.</dd>
                </div>
                <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 py-2.5">
                  <dt className="text-quiet">Signs in</dt>
                  <dd className="text-body">People at northwind.example, by email code.</dd>
                </div>
                <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 py-2.5">
                  <dt className="text-quiet">Rows</dt>
                  <dd className="text-body">Each person sees rows where email matches their email.</dd>
                </div>
                <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 py-2.5">
                  <dt className="text-quiet">Ends</dt>
                  <dd className="text-body">When the deal stage is Closed Won or Closed Lost.</dd>
                </div>
              </dl>
              <UntilLine className="mt-4" created="Dec 18" ends="Ends when the deal closes" />
            </div>
          </div>
        </section>

        {/* Three layers */}
        <Section
          id="layers"
          title="Every app runs on three layers. The builder is only one way in."
          lede={
            <p>
              However the app was made, in Untl&apos;s template-first builder or in Claude, Lovable, v0 or Codex, it gets
              the same three things before anyone outside opens it.
            </p>
          }
        >
          <ol className="mt-12 divide-y divide-line border-y border-line">
            {layers.map((l, i) => (
              <li key={l.name} className="grid gap-4 py-8 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)_minmax(0,1fr)] lg:gap-10">
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-xs text-quiet">{String(i + 1).padStart(2, "0")}</span>
                  <h3 className="text-[21px] leading-snug font-semibold tracking-[-0.015em] text-ink">{l.name}</h3>
                </div>
                <p className="text-[15px] leading-7 text-body">{l.what}</p>
                <p className="text-[15px] leading-7 text-quiet">{l.why}</p>
              </li>
            ))}
          </ol>
          <div className="mt-12 grid gap-8 lg:grid-cols-2 lg:items-start">
            <Shot
              src="/shots/contract-light.png"
              darkSrc="/shots/contract-dark.png"
              alt="Untl Studio with a Sales POC draft in the middle and the Contract panel on the right: what it reads, what it may do, who signs in, and when it ends."
              caption="The Contract panel sits beside every preview. It is the app manifest made visible."
            />
            <Shot
              src="/shots/map-light.png"
              darkSrc="/shots/map-dark.png"
              alt="The Business map in Studio: sources with health, shared objects with record and field counts, and links written as sentences such as Customer has many Orders."
              caption="The Business map lists objects and writes links as sentences. The graph is a toggle."
            />
          </div>
        </Section>

        {/* Any builder in */}
        <Section
          id="builders"
          title="Start from a template, or bring what another builder made."
          lede={
            <p>
              Untl&apos;s builder is the fastest way to a POC on your map. Import is the way in for everything built
              somewhere else.
            </p>
          }
        >
          <div className="mt-12 grid gap-10 lg:grid-cols-2 lg:gap-14">
            <div>
              <h3 className="text-[20px] leading-snug font-semibold tracking-[-0.015em] text-ink">Untl&apos;s template-first builder</h3>
              <p className="mt-3 text-[15px] leading-7 text-body">
                Open a proven starter with no model call, then change it in plain words. Nexus Auto edits the template
                instead of writing from nothing, and every call has a receipt. POC starters cover a custom dashboard, an
                approval flow and an integration preview, shaped on the prospect and a map object.
              </p>
              <ul className="mt-5 space-y-2.5 text-[15px] leading-7 text-body">
                <li className="border-t border-line pt-3">Hold to talk voice input in the prompt box, with your browser&apos;s own speech recognition when no voice service is configured.</li>
                <li className="border-t border-line pt-3">Recall over your Fireflies calls and Slack messages, cited in the build chat with a link to each record.</li>
                <li className="border-t border-line pt-3">Own subdomain, embed, or share link, each with an end time you pick.</li>
              </ul>
            </div>
            <div>
              <h3 className="text-[20px] leading-snug font-semibold tracking-[-0.015em] text-ink">Import from Claude, Lovable, v0 or Codex</h3>
              <p className="mt-3 text-[15px] leading-7 text-body">
                Paste a single HTML page or Claude artifact, upload a Lovable or v0 zip export, or point at a public
                GitHub repository from Codex. Untl reads it, proposes bindings to your map objects and shows them for
                confirmation. Confirmed, it runs with the same sign-in, rows, actions and end time as any other app.
              </p>
              <p className="mt-3 text-[15px] leading-7 text-quiet">
                External scripts and requests to outside hosts are left out and listed as warnings. Server code is not
                imported. The only server code an imported app can run is a named Untl action. The contract is one
                file, <code className="rounded-[5px] border border-line bg-well px-1 py-0.5 font-mono text-[13px] text-ink">untl.json</code>.
              </p>
            </div>
          </div>
          <div className="mt-8 max-w-[760px]">
            <div className="code-wrap [&_.code-block]:mb-0" dangerouslySetInnerHTML={{ __html: manifest }} />
            <p className="mt-3 text-[13px] leading-5 text-quiet">
              The app manifest names the map objects and fields the app reads, the actions it may call, who may sign in,
              the row rule and the end condition. Any existing app exports the same file.
            </p>
          </div>
          <Link href="/docs/import/" className={buttonVariants({ variant: "link", className: "mt-4 h-auto" })}>
            How import works
            <ArrowRight />
          </Link>
        </Section>

        {/* The deal loop */}
        <Section
          id="deal"
          title="A working POC by the next call, open until the deal closes."
          lede={
            <p>
              Built for sales engineers at B2B data and dev-tool companies. One loop, run once for every active deal, on
              the same connected product data.
            </p>
          }
        >
          <ol className="mt-12 divide-y divide-line border-y border-line">
            {loop.map((s) => (
              <li key={s.n} className="grid gap-3 py-7 md:grid-cols-[80px_minmax(0,240px)_minmax(0,1fr)] md:gap-8">
                <p className="font-mono text-xs text-quiet md:pt-1.5">{s.n}</p>
                <h3 className="text-[19px] leading-snug font-semibold tracking-[-0.015em] text-ink">{s.title}</h3>
                <p className="text-[15px] leading-7 text-body">{s.text}</p>
              </li>
            ))}
          </ol>
          <div className="mt-12 grid gap-8 lg:grid-cols-2 lg:items-start">
            <Shot
              src="/shots/access-light.png"
              darkSrc="/shots/access-dark.png"
              alt="The Access sheet in Studio: the row rule as one sentence, View as for an email, and the rows that person sees."
              caption="View as shows exactly the rows a prospect gets, before you copy the link."
            />
            <Shot
              src="/shots/close-light.png"
              darkSrc="/shots/close-dark.png"
              alt="The outcome page of an ended app: how long it ran, records saved, and buttons to run it again, push the result to the CRM, save as a template and promote to a spec."
              caption="When the deal closes, the app ends. The result stays on the map, goes to the CRM, or becomes a spec for engineering."
            />
          </div>
          <p className="mt-8 max-w-[720px] text-[14px] leading-6 text-quiet">
            The deal check runs every five minutes on a private server. On the hosted service it also runs when someone
            opens the app after the stage changes. HubSpot connects with a private app token. Salesforce connects with
            an access token or OAuth client credentials, and refreshes its token by itself.
          </p>
        </Section>

        {/* Other uses */}
        <Section
          id="uses"
          title="The same runtime covers the other temporary jobs."
          lede={<p>Partner portals, ops consoles, customer mini apps and stand-ins use the same sign-in, rows and end condition.</p>}
        >
          <div className="mt-12 grid gap-px overflow-hidden rounded-ui border border-line bg-line sm:grid-cols-2">
            {otherUses.map((u) => (
              <article key={u.title} className="bg-panel p-6">
                <div className="flex items-center gap-2">
                  <h3 className="text-[17px] font-semibold text-ink">{u.title}</h3>
                  <Badge tone="positive">Available</Badge>
                </div>
                <p className="mt-2 text-[15px] leading-7 text-body">{u.text}</p>
                {u.coming ? (
                  <p className="mt-2 flex items-center gap-2 text-[14px] leading-6 text-quiet">
                    <Badge tone="quiet">Coming</Badge>
                    <span>{u.coming}</span>
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </Section>

        {/* Governance and trust */}
        <Section
          id="trust"
          title="Safe to hand to someone outside the company."
          lede={<p>Governance is the product, not a settings page. These rules are enforced on the server.</p>}
        >
          <dl className="mt-12 divide-y divide-line border-y border-line">
            {trust.map((t) => (
              <div key={t.term} className="grid gap-3 py-7 md:grid-cols-[240px_minmax(0,1fr)] md:gap-10">
                <dt className="text-[17px] font-semibold text-ink">{t.term}</dt>
                <dd className="text-[15px] leading-7 text-body">{t.text}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-12 grid gap-10 lg:grid-cols-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Connected sources today</h3>
              <ul className="mt-3 flex flex-wrap gap-2 text-sm text-body">
                {today.map((s) => (
                  <li key={s} className="rounded-full border border-line px-3 py-1">{s}</li>
                ))}
              </ul>
              <div className="mt-8 max-w-[560px]" dangerouslySetInnerHTML={{ __html: selfHost }} />
              <Link href="/docs/self-host/" className={buttonVariants({ variant: "link", className: "mt-2 h-auto" })}>
                Read the self-host guide
                <ArrowRight />
              </Link>
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Coming</h3>
              <ul className="mt-3 space-y-2 text-[15px] leading-7 text-body">
                {coming.map((c) => (
                  <li key={c} className="flex items-center gap-2.5">
                    <Badge tone="quiet">Coming</Badge>
                    <span>{c}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[13px] leading-5 text-quiet">
                Everything marked Coming is on the roadmap and is not shipped today. The docs say what each part does.
              </p>
            </div>
          </div>
        </Section>

        {/* Pricing teaser */}
        <Section
          id="pricing"
          title="Pricing on active apps and outside users."
          lede={
            <p>
              No credits, no seats. A plan covers your builders and a set number of active apps and signed-in external
              users. A POC that closes ends on its date and stops counting the next month.
            </p>
          }
        >
          <div className="mt-10 grid gap-px overflow-hidden rounded-ui border border-line bg-line sm:grid-cols-2">
            <div className="bg-panel p-6">
              <p className="text-[15px] font-semibold text-ink">Design partner</p>
              <p className="mt-2 text-[28px] leading-none font-semibold tracking-tight text-ink">$500 <span className="text-[15px] font-normal text-quiet">a month, locked 12 months</span></p>
              <p className="mt-3 text-[15px] leading-7 text-body">5 builders, 20 active apps, 500 external users a month. For the first 10 teams, in exchange for a case study.</p>
            </div>
            <div className="bg-panel p-6">
              <p className="text-[15px] font-semibold text-ink">Team</p>
              <p className="mt-2 text-[28px] leading-none font-semibold tracking-tight text-ink">$1,000 <span className="text-[15px] font-normal text-quiet">a month, or $12,000 a year</span></p>
              <p className="mt-3 text-[15px] leading-7 text-body">10 builders, 50 active apps, 2,000 external users a month. Overage per active app and per external user.</p>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/pricing/" className={buttonVariants({ variant: "link", className: "h-auto p-0" })}>
              See pricing
              <ArrowRight />
            </Link>
            <a href={`${REPO}/blob/main/docs/unit-economics.md`} className={buttonVariants({ variant: "link", className: "h-auto p-0 text-body" })}>
              Unit economics
              <ArrowUpRight />
            </a>
          </div>
        </Section>

        {/* Closing CTA */}
        <section className="border-t border-line bg-panel">
          <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-5 py-16 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink">See it in two minutes.</h2>
              <p className="mt-2 text-body">Start a demo workspace, open a Sales POC starter, share it and close it.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <CtaLink cta="try_demo" href={DEMO} className={buttonVariants({ size: "lg" })}>
                Try the demo
                <ArrowUpRight />
              </CtaLink>
              <CtaLink cta="read_docs" href="/docs/tour/" className={buttonVariants({ variant: "outline", size: "lg" })}>
                Take the tour
              </CtaLink>
              <CtaLink cta="github" href={REPO} className={buttonVariants({ variant: "ghost", size: "lg" })}>
                <Github />
                GitHub
              </CtaLink>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
      <CopyButtons />
    </>
  );
}
