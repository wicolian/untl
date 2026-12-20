import { three } from "../../sandbox/hosted-vendor.json";

// The hosted file is a classic script with a namespace per supported specifier,
// not an ES module. Adapt one-page scripts at the shared preview/guest boundary
// so existing drafts work too. Never take a URL or executable text from a CDN.
function namespace(spec: string) {
  const path = spec.replace(
    /^https:\/\/(?:cdn\.jsdelivr\.net\/npm\/|unpkg\.com\/|esm\.sh\/)three(?:@[\w.-]+)?(?=\/|[?#]|$)/,
    "three",
  ).split(/[?#]/)[0];
  const key = /^three\/(?:build\/three(?:\.module)?(?:\.min)?\.js|\+esm)$/.test(path) ? "three" : path;
  return three.specs.includes(key) ? `window.__untlVendor[${JSON.stringify(key)}]` : "";
}

export function threePage(html: string) {
  if (!/three/i.test(html) || html.includes('<meta name="untl-project" content="react">')) return html;
  let needed = false;
  const page = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (tag, attrs: string, js: string) => {
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src) {
      if (!namespace(src)) return tag;
      needed = true;
      return "";
    }
    if (/\btype\s*=/.test(attrs) && !/\btype\s*=\s*["'](?:module|(?:text|application)\/javascript)["']/i.test(attrs)) return tag;
    if (/\bTHREE\b/.test(js)) needed = true;
    const code = js.replace(
      /\bimport\s*(\*\s+as\s+[\w$]+|\{[\w$,\s]*\}|[\w$]+)\s*from\s*["']([^"']+)["']/g,
      (original, names: string, spec: string) => {
        const source = namespace(spec);
        if (!source) return original;
        needed = true;
        const binding = names.replace(/^\*\s+as\s+/, "").replace(/\s+as\s+/g, ": ");
        return `const ${binding} = ${source}`;
      },
    ).replace(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, (original, spec: string) => {
      const source = namespace(spec);
      if (!source) return original;
      needed = true;
      return `Promise.resolve(${source})`;
    });
    return `<script${attrs}>${code}</script>`;
  });
  if (!needed) return html;
  return `<script src="${three.url}" integrity="${three.integrity}" crossorigin="anonymous"></script>` +
    `<script>window.THREE=window.__untlVendor.three</script>` + page;
}
