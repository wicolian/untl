// Locked: the agent may not change this file.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = fileURLToPath(new URL(".", import.meta.url));
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
// A build may read only the app's own files and the installed packages, so an import such
// as "/proc/self/environ?raw" cannot copy anything from the machine into the page.
const extraAllowed: string[] = JSON.parse(process.env.UNTL_SANDBOX_ALLOWED || "[]");
const allowed = [
  root + "src/",
  root + "index.html",
  root + "node_modules/",
  real(root + "node_modules") + "/",
  ...extraAllowed.flatMap((p) => [p.endsWith("/") ? p : p + "/", real(p) + "/"]),
];
function boundary(): Plugin {
  return {
    name: "untl-boundary",
    enforce: "pre",
    load(id) {
      if (id.startsWith("\0") || id.startsWith("virtual:")) return null;
      const path = id.split("?")[0];
      if (!path.startsWith("/")) return null;
      const target = real(path);
      if (!allowed.some((a) => path.startsWith(a) || target.startsWith(a)))
        this.error(`Only files under src/ and the installed packages can be imported, not ${path}.`);
      return null;
    },
  };
}

// Vetted packages and heavy kit libraries (three.js) are not inlined into the page:
// the sandbox builds them once into a content-addressed vendor file served from the
// same origin as the app frame, and this plugin rewrites imports of those packages to
// the global that vendor file sets. The page holds only the app's own code.
const externals: string[] = JSON.parse(process.env.UNTL_SANDBOX_EXTERNALS || "[]");
const isExternal = (spec: string) => externals.some((p) => spec === p || spec.startsWith(p + "/"));
function vendorShim(): Plugin {
  let n = 0;
  return {
    name: "untl-vendor-shim",
    enforce: "pre",
    transform(code, id) {
      if (!externals.length) return null;
      const path = id.split("?")[0];
      if (!/\.[cm]?[jt]sx?$/.test(path) || !path.includes("/src/")) return null;
      let changed = false;
      const out = code.replace(/(^|\n)([ \t]*)import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?/g, (whole, lead, _indent, clause, spec) => {
        if (!isExternal(spec)) return whole;
        if (/^\s*type\s/.test(clause)) return whole;
        const g = `(window.__untlVendor||{})[${JSON.stringify(spec)}]`;
        const rest = clause.trim();
        const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(rest);
        if (ns) {
          changed = true;
          return `${lead}const ${ns[1]} = ${g};`;
        }
        const named = /\{([\s\S]*)\}/.exec(rest);
        if (named) {
          const before = rest.slice(0, named.index).replace(/,\s*$/, "").trim();
          const items = named[1]
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s && !s.startsWith("type "));
          const v = `__untlV${n++}`;
          const lines = [`const ${v} = ${g};`];
          if (before) lines.push(`const ${before} = ${v}.default;`);
          if (items.length) {
            const bind = items
              .map((s) => {
                const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s);
                return m ? (m[2] ? `${m[1]}: ${m[2]}` : m[1]) : s;
              })
              .join(", ");
            lines.push(`const { ${bind} } = ${v};`);
          }
          changed = true;
          return lead + lines.join(" ");
        }
        if (/^[A-Za-z_$][\w$]*$/.test(rest)) {
          changed = true;
          return `${lead}const ${rest} = ${g}.default;`;
        }
        return whole;
      });
      const out2 = out.replace(/(^|\n)([ \t]*)import\s+["']([^"']+)["'];?/g, (whole, lead, _indent, spec) => {
        if (!isExternal(spec)) return whole;
        changed = true;
        return lead;
      });
      return changed ? out2 : null;
    },
  };
}

// The sandbox copies only src/ per build and links node_modules read-only, so caches go to
// a writable folder it names. Without vendored packages the output is one HTML file with
// every script and style inline; with them, the page holds only app code and the vendor
// files are separate immutable scripts loaded from the app's own origin.
export default defineConfig({
  base: "./",
  cacheDir: process.env.UNTL_SANDBOX_CACHE || "node_modules/.vite",
  logLevel: "warn",
  plugins: [
    boundary(),
    react(),
    tailwindcss(),
    vendorShim(),
    ...(externals.length ? [] : [viteSingleFile({ removeViteModuleLoader: true })]),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: process.env.UNTL_SANDBOX_OUT || "dist",
    emptyOutDir: true,
    reportCompressedSize: false,
    sourcemap: false,
    target: "es2022",
    modulePreload: false,
    manifest: externals.length > 0,
    chunkSizeWarningLimit: 4096,
    rollupOptions: externals.length ? { external: (id) => isExternal(id) } : undefined,
  },
});
