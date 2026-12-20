import type { Metadata } from "next";
import Link from "next/link";
import { DocsShell } from "@/components/docs-shell";
import { ArrowRight } from "@/components/icons";
import { pages } from "@/lib/docs";

export const metadata: Metadata = {
  title: "Docs",
  description: "Run Untl, learn the concepts and call the API.",
};

export default function DocsIndex() {
  return (
    <DocsShell>
      <div className="prose">
        <h1>Untl docs</h1>
        <p>
          Start with a shared map of your business. Build an app on it and decide who can change each record.
        </p>
      </div>
      <div className="doc-start">
        {pages
          .filter((p) => p.group === "Start")
          .map((p) => (
            <Link key={p.slug} href={"/docs/" + p.slug + "/"}>
              <strong>
                {p.title} <ArrowRight />
              </strong>
              {p.summary}
            </Link>
          ))}
      </div>
      {["Learn", "Build", "Operate"].map((group) => (
        <section key={group} className="doc-list">
          <h2 className="eyebrow">{group}</h2>
          {pages
            .filter((p) => p.group === group)
            .map((p) => (
              <Link key={p.slug} href={"/docs/" + p.slug + "/"}>
                <strong>{p.title}</strong>
                <span>{p.summary}</span>
              </Link>
            ))}
        </section>
      ))}
    </DocsShell>
  );
}
