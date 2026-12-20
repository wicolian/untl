import { useLayoutEffect, useState } from "react";

// The canvas renderers interpolate hex channels. Use the browser to resolve
// color-mix, oklch and workspace overrides, only when the root theme changes.
function palette() {
  const style = getComputedStyle(document.documentElement);
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  function hex(token: string) {
    if (!ctx) return style.getPropertyValue(token);
    ctx.fillStyle = style.getPropertyValue(token);
    ctx.fillRect(0, 0, 1, 1);
    return "#" + Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
      .map(channel => channel.toString(16).padStart(2, "0")).join("");
  }
  return { ink: hex("--foreground"), paper: hex("--background"), muted: hex("--muted-foreground"), accent: hex("--primary") };
}

export function useCanvasPalette() {
  const [colors, setColors] = useState(palette);
  useLayoutEffect(() => {
    const observer = new MutationObserver(() => setColors(palette()));
    observer.observe(document.documentElement, { attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, []);
  return colors;
}
