import Link from "next/link";
import { pages, type DocPage } from "@/lib/docs";
import type { Heading } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { REPO } from "@/lib/links";
import { SiteFooter, SiteHeader } from "./site-header";
import { CopyButtons, DocsView } from "./client";
import { DocsNavSheet, DocsSearch, SearchTrigger, Toc } from "./docs-client";
import { ArrowLeft, ArrowRight } from "./icons";

function groups() {
  const out: { name: string; items: DocPage[] }[] = [];
  for (const p of pages) {
    const g = out.find((x) => x.name === p.group);
    if (g) g.items.push(p);
    else out.push({ name: p.group, items: [p] });
  }
  return out;
}

function Nav({ active }: { active?: string }) {
  return (
    <nav aria-label="Docs" className="t-body">
      <Link href="/docs/" className="docs-nav-link" aria-current={!active ? "page" : undefined}>
        Overview
      </Link>
      {groups().map((g) => (
        <div key={g.name} className="docs-group">
          <p className="docs-group-name">{g.name}</p>
          <ul>
            {g.items.map((p) => (
              <li key={p.slug}>
                <Link href={`/docs/${p.slug}/`} className="docs-nav-link" aria-current={active === p.slug ? "page" : undefined}>
                  {p.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function DocsShell({
  active,
  slug,
  headings = [],
  prev,
  next,
  children,
}: {
  active?: string;
  slug?: string;
  headings?: Heading[];
  prev?: DocPage;
  next?: DocPage;
  children: React.ReactNode;
}) {
  const nav = <Nav active={active} />;
  return (
    <>
      <SiteHeader wide active="docs" />
      <div className="docs-layout">
        <aside className="docs-nav">
          <SearchTrigger />
          {nav}
        </aside>
        <main className="docs-main">
          <DocsNavSheet>{nav}</DocsNavSheet>
          {children}
          {slug ? (
            <p className="docs-edit">
              <a href={`${REPO}/edit/main/site/content/docs/${slug}.md`} rel="noopener">
                Edit this page on GitHub
              </a>
            </p>
          ) : null}
          {prev || next ? (
            <div className="docs-prevnext">
              {prev ? (
                <Link href={`/docs/${prev.slug}/`}>
                  <span className="t-small flex items-center gap-1.5 text-quiet">
                    <ArrowLeft className="size-3.5" />
                    Previous
                  </span>
                  <span className="t-body-m mt-1 block text-ink">{prev.title}</span>
                </Link>
              ) : (
                <span />
              )}
              {next ? (
                <Link href={`/docs/${next.slug}/`} className="text-right">
                  <span className="t-small flex items-center justify-end gap-1.5 text-quiet">
                    Next
                    <ArrowRight className="size-3.5" />
                  </span>
                  <span className="t-body-m mt-1 block text-ink">{next.title}</span>
                </Link>
              ) : null}
            </div>
          ) : null}
        </main>
        <aside className="docs-toc">
          <Toc headings={headings} />
        </aside>
      </div>
      <SiteFooter />
      <DocsView />
      <DocsSearch />
      <CopyButtons />
    </>
  );
}
