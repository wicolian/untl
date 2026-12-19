import type { CSSProperties, ReactNode } from "react";
import { LOGOS, logoContrast } from "./logos";
import "./connect.css";

/** Swap the first viewBox for the brand-symbol crop, and drop fixed sizes so
 *  the mark fills its square tile. */
function cropped(svg: string, box?: string): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) => {
    const bare = tag.replace(/\s(width|height)="[^"]*"/g, "");
    return box ? bare.replace(/viewBox="[^"]*"/, `viewBox="${box}"`) : bare;
  });
}

/** One source's official logo, coloured with its brand colour. Monochrome on
 *  the panel where that colour would have poor contrast. */
export default function SourceLogo({
  id,
  fallback,
}: {
  id: string;
  fallback?: ReactNode;
}) {
  const logo = LOGOS[id];
  if (!logo) {
    return fallback ? <span className="sl-logo sl-fallback">{fallback}</span> : null;
  }
  if (logo.img) {
    return (
      <span className="sl-logo">
        <img src={logo.img} alt="" className="sl-img" />
      </span>
    );
  }
  const { lightMono, darkMono } = logoContrast(logo);
  const style = logo.color
    ? ({ "--sl-color": `#${logo.color}` } as CSSProperties)
    : undefined;
  return (
    <span
      className={"sl-logo" + (logo.wide ? " sl-logo--wide" : "")}
      style={style}
      data-fill={logo.mono ? "true" : "false"}
      data-light-mono={lightMono ? "true" : "false"}
      data-dark-mono={darkMono ? "true" : "false"}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: cropped(logo.svg ?? "", logo.box) }}
    />
  );
}
