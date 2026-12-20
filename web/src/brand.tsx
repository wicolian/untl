import "./brand.css";

import { readBrand, type PageBrand } from "./brandRead";

export type { PageBrand };

let cached: PageBrand | null | undefined;
export function pageBrand(): PageBrand | null {
  if (cached === undefined) {
    cached = readBrand(
      document
        .querySelector('meta[name="untl-brand"]')
        ?.getAttribute("content"),
    );
  }
  return cached;
}

/** The light or dark choice the brand asks for, or null to keep the page's own. */
export function brandMode(brand: PageBrand | null): "light" | "dark" | null {
  if (!brand) return null;
  if (brand.mode === "auto")
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  return brand.mode;
}

export function BrandMark({
  brand,
  size = 24,
}: {
  brand: PageBrand;
  size?: number;
}) {
  return (
    <span className="brand-mark">
      {brand.logo ? (
        <img
          src={brand.logo}
          alt=""
          height={size}
          referrerPolicy="no-referrer"
          style={{ maxHeight: size }}
        />
      ) : (
        <span
          className="brand-initial"
          aria-hidden="true"
          style={{ width: size, height: size }}
        >
          {[...brand.name.trim()][0]?.toUpperCase()}
        </span>
      )}
      <span className="brand-name">{brand.name}</span>
    </span>
  );
}

/** The footer flag the server wrote: true on free plans, false on paid. */
export function madeWith(): boolean | null {
  const value = document
    .querySelector('meta[name="untl-made-with"]')
    ?.getAttribute("content");
  return value === "1" ? true : value === "0" ? false : null;
}

/** The quiet footer link on free-plan end-user pages. */
export function MadeWith() {
  return (
    <p className="brand-powered made-with">
      <a href="https://untl.fyi?ref=app" target="_blank" rel="noreferrer">
        Made with Untl
      </a>
    </p>
  );
}

export function PoweredBy({ brand }: { brand: PageBrand | null }) {
  if (!brand?.powered) return null;
  return (
    <p className="brand-powered">
      Powered by{" "}
      <a href="https://untl.fyi" target="_blank" rel="noreferrer">
        Untl
      </a>
    </p>
  );
}
