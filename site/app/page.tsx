import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CopyButtons, CtaLink } from "@/components/client";
import { Shot } from "@/components/shot";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ArrowRight, ArrowUpRight, Github } from "@/components/icons";
import { highlight } from "@/lib/highlight";
import { DEMO, REPO, STUDIO } from "@/lib/links";

const mapParts = [
  { term: "Objects", text: "Customer, Order, Invoice, Ticket. Each one is a real record from your sources." },
  { term: "Properties", text: "The fields on each object, such as name, status and due date." },
  { term: "Links", text: "How objects connect. A customer places an order. An order is billed by an invoice." },
  { term: "Actions", text: "What people may do, such as approve an order or send an invoice." },
  { term: "Permissions", text: "Who can see each object and who can change it." },
];

const useCases = [
  {
    title: "Event and partner portals",
    who: "Devrel and partnerships at a dev-tools company running a hackathon.",
    today: "A submissions form, a judging sheet and a leaderboard take an engineer 3 to 5 days, or a tool that keeps your entries.",
    untl: "The Hackathon portal starter: teams submit, judges score, the leaderboard ranks live. Embedded in your event site, in your theme.",
    result: "Live in an hour. It retires after the event, and the entries stay on your map for your CRM.",
  },
  {
    title: "Sales POC on the prospect's data",
    who: "A sales engineer the day before the call.",
    today: "A custom demo on the prospect's data takes 2 to 5 days of engineering, so most calls run on sample data.",
    untl: "Connect their data read-only. The map suggests a Sales POC on their object: a table, a chart and call notes, on a subdomain with sign-in.",
    result: "A working app on their own data for the call. Your core product does not change.",
  },
  {
    title: "Internal admin console",
    who: "Ops and support teams that change customer records.",
    today: "Rows edited by hand in a database console, with no confirm step and no record of who changed what.",
    untl: "The Admin console starter on the object you pick: each change shows before and after, needs a reason, and is logged.",
    result: "Safe edits in minutes instead of a ticket, with an audit trail you can show.",
  },
  {
    title: "Embedded dashboards and mini apps",
    who: "Product teams with a customer who asks for what the roadmap does not have yet.",
    today: "\u201cNext quarter\u201d loses the deal, or an engineer builds a one-off that stays forever.",
    untl: "Build it on the map and embed it in your product with one script tag, in your theme.",
    result: "The customer has it this week. You learn if it belongs in the roadmap first.",
  },
];

const suggestions = [
  { when: "People and submissions or events", app: "Hackathon portal" },
  { when: "Amounts with dates or stages", app: "Sales POC" },
  { when: "A status, stage or priority field", app: "Admin console" },
];

const steps = [
  {
    n: "01",
    title: "Build",
    text: "Open a starter the map suggests, or describe the job in New app. Nexus Auto changes a proven template instead of writing from nothing. A receipt names the model, tokens and time.",
  },
  {
    n: "02",
    title: "Run",
    text: "Publish with an end time: 1 day, 3 days, 1 week, or a time you pick. People use the app for one job. Each server action runs in a fresh sandbox.",
  },
  {
    n: "03",
    title: "Retire",
    text: "Close the app or let it end. The link closes for guests. The results stay with you: use them as a source for the next app, read a results report, run it again, or save it as a skill.",
  },
];

function Section({ id, eyebrow, title, lede, children }: { id?: string; eyebrow?: string; title: string; lede?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-16 border-t border-line">
      <div className="mx-auto max-w-[1160px] px-5 py-20 sm:py-24">
        <div className="max-w-[640px]">
          {eyebrow ? <p className="mb-3 font-mono text-xs tracking-wide text-quiet uppercase">{eyebrow}</p> : null}
          <h2 className="text-[30px] leading-[1.12] font-semibold tracking-[-0.025em] text-balance text-ink sm:text-[38px]">{title}</h2>
          {lede ? <div className="mt-4 text-[17px] leading-7 text-pretty text-body">{lede}</div> : null}
        </div>
        {children}
      </div>
    </section>
  );
}

export default async function Home() {
  const embed = await highlight(
    `<script src="https://run.untl.fyi/embed.js"\n  data-app="APP_TOKEN" data-mode="inline" async></script>`,
    "html",
  );
  const selfHost = await highlight("docker compose up -d --build\nhelm install untl deploy/helm/untl -n untl", "bash");

  return (
    <>
      <SiteHeader />
      <main id="top">
        {/* Hero */}
        <section className="mx-auto max-w-[1160px] px-5 pt-16 pb-16 sm:pt-24">
          <div className="max-w-[760px]">
            <h1 className="text-[42px] leading-[1.03] font-semibold tracking-[-0.035em] text-balance text-ink sm:text-[64px]">
              Apps on your company&apos;s data. <span className="text-quiet">Without the engineering queue.</span>
            </h1>
            <p className="mt-6 max-w-[620px] text-[18px] leading-8 text-pretty text-body sm:text-[19px]">
              For B2B SaaS teams of 20 to 500 people. Connect your sources once. Untl maps them, suggests the apps
              that fit, and you ship one in an hour: inside your product, on your own subdomain, or to your agents.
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
          <Shot
            className="mt-14"
            priority
            src="/shots/03-map-light.png"
            alt="The Business map in Untl Studio: sources on the left, business objects in the middle, apps and their actions on the right."
            caption="The Business map in Studio. Sources on the left, shared objects and app tables in the middle, apps and their actions on the right."
          />
        </section>

        {/* Sources */}
        <section className="border-t border-line bg-panel">
          <div className="mx-auto flex max-w-[1160px] flex-col gap-4 px-5 py-8 sm:flex-row sm:items-center sm:gap-8">
            <p className="shrink-0 text-sm font-medium text-ink">Connect once</p>
            <ul className="flex flex-wrap gap-2 text-sm text-body">
              {["Postgres", "HTTP API", "Jira", "GitHub", "Google Sheets", "Snowflake", "Databricks Genie", "CSV"].map((s) => (
                <li key={s} className="rounded-full border border-line px-3 py-1">{s}</li>
              ))}
              {["Slack", "Call recordings"].map((s) => (
                <li key={s} className="flex items-center gap-2 rounded-full border border-dashed border-line-strong px-3 py-1 text-quiet">
                  {s} <Badge tone="quiet">Coming</Badge>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Use cases */}
        <Section
          id="use-cases"
          eyebrow="Who it is for"
          title="The teams that wait on engineering for small apps."
          lede={
            <p>
              Product, sales engineering, partnerships, devrel and ops have the data and the need. Engineering is busy
              on the core product. These are the four jobs we start with.
            </p>
          }
        >
          <ol className="mt-12 divide-y divide-line border-y border-line">
            {useCases.map((u, i) => (
              <li key={u.title} className="grid gap-4 py-8 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:gap-12">
                <div>
                  <p className="font-mono text-xs text-quiet">{String(i + 1).padStart(2, "0")}</p>
                  <h3 className="mt-2 text-[20px] leading-snug font-semibold tracking-[-0.015em] text-ink">{u.title}</h3>
                  <p className="mt-2 text-[15px] leading-6 text-body">{u.who}</p>
                </div>
                <dl className="grid gap-4 text-[15px] leading-6 sm:grid-cols-3 sm:gap-6">
                  <div>
                    <dt className="text-xs font-medium tracking-wide text-quiet uppercase">Today</dt>
                    <dd className="mt-1.5 text-body">{u.today}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium tracking-wide text-quiet uppercase">With Untl</dt>
                    <dd className="mt-1.5 text-body">{u.untl}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium tracking-wide text-accent uppercase">Result</dt>
                    <dd className="mt-1.5 font-medium text-ink">{u.result}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ol>
        </Section>

        {/* The map */}
        <Section
          id="map"
          eyebrow="The business map"
          title="The map stays. Apps retire."
          lede={
            <p>
              Sources flow into one business map. Each temporary app is built on it, keeps its own tables, then
              retires. Its results can come back as a list. Confirmed actions write back to the source.
            </p>
          }
        >
          <dl className="mt-12 grid gap-px overflow-hidden rounded-ui border border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
            {mapParts.map((p) => (
              <div key={p.term} className="bg-panel p-5">
                <dt className="text-[15px] font-semibold text-ink">{p.term}</dt>
                <dd className="mt-2 text-[14px] leading-6 text-body">{p.text}</dd>
              </div>
            ))}
          </dl>
        </Section>

        {/* Suggested apps */}
        <Section
          id="suggested"
          eyebrow="Suggested from your map"
          title="The map knows which app you need next."
          lede={
            <p>
              Untl reads the objects and fields on your map and suggests the starter that fits, shaped on that object.
              The rules are fixed and need no model call, so the same map gives the same suggestions. One click opens
              a draft. Nothing goes live until you publish.
            </p>
          }
        >
          <div className="mt-12 grid gap-8 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] lg:items-start">
            <ul className="divide-y divide-line rounded-ui border border-line bg-panel">
              {suggestions.map((x) => (
                <li key={x.app} className="flex items-center justify-between gap-4 px-5 py-4">
                  <span className="text-[15px] text-body">{x.when}</span>
                  <span className="flex shrink-0 items-center gap-1.5 text-[15px] font-medium text-ink">
                    <ArrowRight className="size-4 text-quiet" />
                    {x.app}
                  </span>
                </li>
              ))}
            </ul>
            <Shot
              src="/shots/20-suggested-light.png"
              darkSrc="/shots/21-suggested-dark.png"
              alt="The Suggested from your map strip on the Business map: a Sales POC on Orders and an Admin console on Customers, each with Open draft."
              caption="Customers and Submissions suggest a Hackathon portal. Orders has totals and dates, so it gets a Sales POC. Customers has a status field, so it gets an Admin console."
            />
          </div>
        </Section>

        {/* Shared objects */}
        <Section
          eyebrow="Shared objects"
          title="One customer list. Many apps."
          lede={
            <>
              <p>
                Connected lists are shared by every app. Turn on Shared objects on the Business map, and a table that
                names a map object, such as customer, reads and writes one shared set of records.
              </p>
              <p className="mt-3">
                Those records stay when an app closes. Each app gets access only when you grant it. Shared objects
                are off by default, so each app keeps its own tables until you choose.
              </p>
            </>
          }
        >
          <Shot
            className="mt-12"
            src="/shots/12-chat-light.png"
            alt="A Support desk app in Studio. Its Customers table shows a badge: Shared with Refunds."
            caption="Support desk reads the same Customers records as the Refunds app. Add a customer in one, and the other sees it."
          />
        </Section>

        {/* Build, run, retire */}
        <Section
          eyebrow="Temporary apps"
          title="Describe a job. Get an app for it."
          lede={
            <p>
              Untl builds a temporary app on the map in minutes. People use it for one job. When it ends, the results
              stay in the workspace and can become a source for the next app.
            </p>
          }
        >
          <ol className="mt-12 grid gap-8 md:grid-cols-3">
            {steps.map((s) => (
              <li key={s.n} className="border-t border-line-strong pt-5">
                <p className="font-mono text-xs text-quiet">{s.n}</p>
                <h3 className="mt-2 text-lg font-semibold text-ink">{s.title}</h3>
                <p className="mt-2 text-[15px] leading-7 text-body">{s.text}</p>
              </li>
            ))}
          </ol>
          <div className="mt-14 grid gap-8 lg:grid-cols-2">
            <Shot
              src="/shots/studio.png"
              alt="Untl Studio showing a generated app and its Nexus receipt."
              caption="A generated app with its Nexus receipt: the model Nexus chose, replies, tokens and wall time."
            />
            <Shot
              src="/shots/06-publish-light.png"
              alt="The Publish panel in Studio with end times of 1 day, 3 days, 1 week or Pick a time."
              caption="Publish asks when the app ends. Results stay with you after it ends."
            />
          </div>
          <div className="mt-12 max-w-[640px] rounded-ui border border-line bg-panel p-6">
            <h3 className="text-[15px] font-semibold text-ink">Apps read the map. Results return to it.</h3>
            <p className="mt-2 text-[15px] leading-7 text-body">
              Data an app creates stays in your workspace. When an app proposes a change to a source system, the owner
              sees the exact write and confirms it. Postgres, HTTP APIs, Jira and GitHub support confirmed actions.
            </p>
          </div>
        </Section>

        {/* Ship */}
        <Section
          id="ship"
          eyebrow="Ship"
          title="Ship each app where its users are."
          lede={<p>An app can live inside your own product, on its own address, or in the hands of your agents.</p>}
        >
          <div className="mt-12 grid gap-5 lg:grid-cols-3">
            <article className="flex flex-col rounded-ui border border-line bg-panel p-6">
              <div className="flex items-center gap-2">
                <h3 className="text-[17px] font-semibold text-ink">Embed in your product</h3>
                <Badge tone="positive">Available</Badge>
              </div>
              <p className="mt-2 text-[15px] leading-7 text-body">
                Put an app inside your own site with one script tag. List the sites that may show it. People use the
                app inside the page, with an inline view or a chat button.
              </p>
              <div className="code-wrap mt-auto pt-2 [&_.code-block]:mb-0" dangerouslySetInnerHTML={{ __html: embed }} />
            </article>
            <article className="flex flex-col rounded-ui border border-line bg-panel p-6">
              <div className="flex items-center gap-2">
                <h3 className="text-[17px] font-semibold text-ink">Your own subdomain</h3>
                <Badge tone="positive">Available</Badge>
              </div>
              <p className="mt-2 text-[15px] leading-7 text-body">
                Put an app on a subdomain you own, such as support.example.com. Add the DNS records Untl shows and
                Untl sets up HTTPS. Your users sign in with a code sent to their email, and you choose who may sign in.
              </p>
            </article>
            <article className="flex flex-col rounded-ui border border-line bg-panel p-6">
              <div className="flex items-center gap-2">
                <h3 className="text-[17px] font-semibold text-ink">Agents and Claude</h3>
                <Badge tone="positive">Available</Badge>
              </div>
              <p className="mt-2 text-[15px] leading-7 text-body">
                Point Claude or your own agent at the workspace with a short-lived token. An agent can draft apps,
                read results and push code versions. It cannot launch an app. You review and launch.
              </p>
            </article>
          </div>
          <Shot
            className="mt-12"
            src="/shots/07-shared-light.png"
            darkSrc="/shots/13-share-dark.png"
            alt="The Published panel in Studio with the app link, Embed in a website, Domain and sign-in, and Close app."
            caption="After publish: copy the link, embed it in a website, set up your own domain and sign-in, or close the app."
          />
        </Section>

        {/* Self-host */}
        <Section
          id="self-host"
          eyebrow="Self-host"
          title="It runs in your cloud."
          lede={
            <>
              <p>
                Run Untl on one image in your own cloud or data centre with Docker Compose or Helm. Your workspaces,
                apps and results stay on your servers.
              </p>
              <p className="mt-3">
                Or let us host it: each app runs in an isolated guest runtime that scales with traffic and stops when
                idle, and builds run in a sandbox with no network. On your own servers, the only traffic that leaves
                your network is the model call that builds or edits an app, to the provider you choose. The repository includes a free evaluation license, valid until 18 Jan
                2027. Production use needs a commercial license.
              </p>
            </>
          }
        >
          <div className="mt-8 max-w-[640px]" dangerouslySetInnerHTML={{ __html: selfHost }} />
          <Link href="/docs/self-host/" className={buttonVariants({ variant: "link", className: "mt-2 h-auto" })}>
            Read the self-host guide
            <ArrowRight />
          </Link>
        </Section>

        {/* Pricing and resilience */}
        <section className="border-t border-line">
          <div className="mx-auto grid max-w-[1160px] gap-10 px-5 py-16 md:grid-cols-2">
            <div>
              <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-ink">Pricing</h2>
              <p className="mt-2 max-w-[460px] text-[15px] leading-7 text-body">
                What each plan includes is on the pricing page. What one app costs us to build and run, line by
                line, is in the unit economics notes.
              </p>
              <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
                <Link href="/pricing/" className={buttonVariants({ variant: "link", className: "h-auto p-0" })}>
                  See pricing
                  <ArrowRight />
                </Link>
                <a href={`${REPO}/blob/main/docs/unit-economics.md`} className={buttonVariants({ variant: "link", className: "h-auto p-0 text-body" })}>
                  Unit economics
                  <ArrowUpRight />
                </a>
              </div>
            </div>
            <div>
              <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-ink">When a model fails</h2>
              <p className="mt-2 max-w-[460px] text-[15px] leading-7 text-body">
                Published apps run without a model. Starters and saved skills open with no model call. What happens
                when a model or provider is down is written down.
              </p>
              <a href={`${REPO}/blob/main/docs/resilience.md`} className={buttonVariants({ variant: "link", className: "mt-4 h-auto p-0" })}>
                Read the resilience notes
                <ArrowUpRight />
              </a>
            </div>
          </div>
        </section>

        {/* Closing CTA */}
        <section className="border-t border-line bg-panel">
          <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-5 py-16 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink">See it in two minutes.</h2>
              <p className="mt-2 text-body">Start a demo workspace, open the Business map, and publish an app.</p>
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
