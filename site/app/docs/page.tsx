import type { Metadata } from "next";
import Link from "next/link";
import { DocsShell } from "@/components/docs-shell";
import { pages } from "@/lib/docs";

export const metadata: Metadata = { title: "Docs", description: "Run Untl, learn the concepts, and call the API." };

export default function DocsIndex() {
  return (
    <DocsShell next={pages[0]}>
      <div className="prose">
        <h1>Untl docs</h1>
        <p>
          Untl is the governed runtime for disposable software on company data. These pages show how the three layers
          work, how the sales engineering POC loop runs, how to import an app built elsewhere, and how to call the
          API. Every API detail here comes from the server code.
        </p>
      </div>
      <ul className="mt-8 grid max-w-[68ch] gap-3 sm:grid-cols-2">
        {pages.map((p) => (
          <li key={p.slug}>
            <Link href={`/docs/${p.slug}/`} className="block h-full rounded-ui border border-line bg-panel p-4 hover:border-line-strong">
              <span className="font-mono text-[11px] tracking-wide text-quiet uppercase">{p.group}</span>
              <span className="mt-1 block font-medium text-ink">{p.title}</span>
              <span className="mt-1 block text-[14px] leading-6 text-body">{p.summary}</span>
            </Link>
          </li>
        ))}
      </ul>
    </DocsShell>
  );
}
