import Link from "next/link";
import { pages, type DocPage } from "@/lib/docs";
import type { Heading } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { SiteFooter, SiteHeader } from "./site-header";
import { CopyButtons, DocsView } from "./client";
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
    <nav aria-label="Docs" className="text-[14px]">
      <Link
        href="/docs/"
        className={cn("mb-4 block rounded-md px-2.5 py-1.5 font-medium", !active ? "bg-hover text-ink" : "text-body hover:text-ink")}
      >
        Overview
      </Link>
      {groups().map((g) => (
        <div key={g.name} className="mb-5">
          <p className="mb-1.5 px-2.5 font-mono text-[11px] tracking-wide text-quiet uppercase">{g.name}</p>
          <ul>
            {g.items.map((p) => (
              <li key={p.slug}>
                <Link
                  href={`/docs/${p.slug}/`}
                  aria-current={active === p.slug ? "page" : undefined}
                  className={cn(
                    "block rounded-md px-2.5 py-1.5",
                    active === p.slug ? "bg-hover font-medium text-ink" : "text-body hover:bg-hover/60 hover:text-ink",
                  )}
                >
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

function Toc({ headings }: { headings: Heading[] }) {
  const items = headings.filter((h) => h.depth === 2);
  if (items.length < 2) return null;
  return (
    <nav aria-label="On this page" className="text-[13px]">
      <p className="mb-2 font-medium text-ink">On this page</p>
      <ul className="space-y-1.5 border-l border-line">
        {items.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} className="-ml-px block border-l border-transparent pl-3 leading-5 text-quiet hover:border-line-strong hover:text-ink">
              {h.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function DocsShell({
  active,
  headings = [],
  prev,
  next,
  children,
}: {
  active?: string;
  headings?: Heading[];
  prev?: DocPage;
  next?: DocPage;
  children: React.ReactNode;
}) {
  return (
    <>
      <SiteHeader wide />
      <div className="mx-auto flex max-w-[1320px] gap-10 px-5">
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-[220px] shrink-0 overflow-y-auto py-8 md:block">
          <Nav active={active} />
        </aside>
        <main className="min-w-0 flex-1 py-8 sm:py-12">
          <details className="mb-6 rounded-ui border border-line bg-panel md:hidden">
            <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-ink">Docs pages</summary>
            <div className="px-2 pb-3">
              <Nav active={active} />
            </div>
          </details>
          {children}
          {prev || next ? (
            <div className="mt-16 grid max-w-[68ch] gap-3 border-t border-line pt-6 sm:grid-cols-2">
              {prev ? (
                <Link href={`/docs/${prev.slug}/`} className="group rounded-ui border border-line bg-panel p-4 hover:border-line-strong">
                  <span className="flex items-center gap-1.5 text-xs text-quiet"><ArrowLeft className="size-3.5" />Previous</span>
                  <span className="mt-1 block font-medium text-ink">{prev.title}</span>
                </Link>
              ) : <span />}
              {next ? (
                <Link href={`/docs/${next.slug}/`} className="group rounded-ui border border-line bg-panel p-4 text-right hover:border-line-strong">
                  <span className="flex items-center justify-end gap-1.5 text-xs text-quiet">Next<ArrowRight className="size-3.5" /></span>
                  <span className="mt-1 block font-medium text-ink">{next.title}</span>
                </Link>
              ) : null}
            </div>
          ) : null}
        </main>
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-[200px] shrink-0 overflow-y-auto py-12 xl:block">
          <Toc headings={headings} />
        </aside>
      </div>
      <SiteFooter />
      <DocsView />
      <CopyButtons />
    </>
  );
}
