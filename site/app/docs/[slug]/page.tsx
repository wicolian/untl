import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsShell } from "@/components/docs-shell";
import { findPage, loadDoc, pages } from "@/lib/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return pages.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const { page } = findPage(slug);
  return page ? { title: page.title, description: page.summary } : {};
}

export default async function DocPageRoute({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { page, prev, next } = findPage(slug);
  if (!page) notFound();
  const doc = await loadDoc(slug);
  return (
    <DocsShell active={slug} slug={slug} headings={doc.headings} prev={prev} next={next}>
      <article className="prose" dangerouslySetInnerHTML={{ __html: doc.html }} />
    </DocsShell>
  );
}
