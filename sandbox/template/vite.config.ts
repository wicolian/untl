// Locked: the agent may not change this file.
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// The sandbox copies only src/ per build and links node_modules read-only, so caches go to
// a writable folder it names. The output is one HTML file with every script and style inline,
// because the Untl frame allows inline code only.
export default defineConfig({
  base: "./",
  cacheDir: process.env.UNTL_SANDBOX_CACHE || "node_modules/.vite",
  logLevel: "warn",
  plugins: [react(), tailwindcss(), viteSingleFile({ removeViteModuleLoader: true })],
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
