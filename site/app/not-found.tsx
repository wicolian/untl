import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-header";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-[1160px] px-5 py-24">
        <h1 className="text-3xl font-semibold tracking-tight">This page does not exist.</h1>
        <p className="mt-3 text-body">
          Go to the <Link href="/" className="text-accent underline underline-offset-4">home page</Link> or the{" "}
          <Link href="/docs/" className="text-accent underline underline-offset-4">docs</Link>.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
