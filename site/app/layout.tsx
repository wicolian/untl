import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://untl.fyi"),
  title: { default: "Untl | Permanent intelligence. Temporary software.", template: "%s | Untl" },
  description:
    "Connect your data once. Untl turns it into one business map of your customers, orders, invoices and tickets. Then build temporary apps on that map in minutes.",
  icons: { icon: "/mark.svg" },
  openGraph: { images: ["/shots/preview.png"], siteName: "Untl", type: "website" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1116" },
  ],
};

// Sets the mode class before paint, so a dark page never flashes light.
const themeScript = `try{var t=localStorage.getItem("untl-theme");var d=t?t==="dark":matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.classList.add(d?"dark":"light")}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossOrigin="" />
      </head>
      <body className="min-h-dvh bg-paper text-ink">{children}</body>
    </html>
  );
}
