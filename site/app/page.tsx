import { SiteFooter, SiteHeader } from "@/components/site-header";
import { CtaLink } from "@/components/client";
import { ArrowRight, ArrowUpRight } from "@/components/icons";
import { Story } from "@/components/landing/story";
import { DEMO, REPO } from "@/lib/links";

const examples = [
  {
    id: "use-cases",
    title: "Show a prospect a working feature",
    copy: "Give them a private app that closes when the deal does.",
    url: "/docs/deal-loop/",
  },
  {
    id: "trust",
    title: "Give each person their own view",
    copy: "Set which rows they see and which changes they can make.",
    url: "/docs/actions-and-rows/",
  },
  {
    id: "agents",
    title: "Hand a build to an agent",
    copy: "Use AG-UI to start a build and follow it through to the saved version.",
    url: REPO + "/blob/main/docs/ag-ui.md",
  },
];

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main id="top" className="container-1200">
        <section className="intro">
          <h1>
            Your business map is permanent.
            <br />
            The apps on it are temporary.
          </h1>
          <p>
            <strong>Build a working app on your real data in about a minute.</strong> Each person sees only their rows. When the job is done, the app ends and the result is written back to the map. First use: a sales team runs proofs of concept on prospect data, live before lunch ends.
          </p>
          <div className="actions">
            <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary">
              Try the demo <ArrowUpRight />
            </CtaLink>
            <CtaLink cta="read_docs" href="/docs/" className="text-link">
              Read the docs <ArrowRight />
            </CtaLink>
          </div>
        </section>
        <Story />
        <section className="examples">
          <h2 className="rule">Use cases</h2>
          {examples.map((item) => (
            <a className="example" id={item.id} key={item.id} href={item.url}>
              <h3>{item.title}</h3>
              <p>{item.copy}</p>
              <ArrowUpRight />
            </a>
          ))}
        </section>
        <section id="pricing" className="closing">
          <h2>Start with the demo map.</h2>
          <div className="actions">
            <CtaLink cta="try_demo" href={DEMO} className="btn btn-primary">
              Try the demo <ArrowUpRight />
            </CtaLink>
            <a href="/pricing/" className="text-link">
              See pricing <ArrowRight />
            </a>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
