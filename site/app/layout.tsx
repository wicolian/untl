import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://untl.fyi"),
  title: { default: "Untl | A working POC on your prospect's data", template: "%s | Untl" },
  description:
    "Build apps on a shared business map. Publish them on your domain, control who can change records and keep the data when the app ends.",
  icons: { icon: "/mark.svg" },
  openGraph: { images: ["/shots/preview.png"], siteName: "Untl", type: "website" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f8f7" },
    { media: "(prefers-color-scheme: dark)", color: "#121211" },
  ],
};

// Sets the mode class before paint, so a dark page never flashes light.
const themeScript = `document.documentElement.classList.add("js");try{var t=localStorage.getItem("untl-theme");var d=t?t==="dark":matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.classList.add(d?"dark":"light")}catch(e){}`;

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
