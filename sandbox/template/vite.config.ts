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
const allowed = [root + "src/", root + "index.html", root + "node_modules/", real(root + "node_modules") + "/"];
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

// The sandbox copies only src/ per build and links node_modules read-only, so caches go to
// a writable folder it names. The output is one HTML file with every script and style inline,
// because the Untl frame allows inline code only.
export default defineConfig({
  base: "./",
  cacheDir: process.env.UNTL_SANDBOX_CACHE || "node_modules/.vite",
  logLevel: "warn",
  plugins: [boundary(), react(), tailwindcss(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: process.env.UNTL_SANDBOX_OUT || "dist",
    emptyOutDir: true,
    reportCompressedSize: false,
    sourcemap: false,
    target: "es2022",
    modulePreload: false,
    chunkSizeWarningLimit: 4096,
  },
});
