import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
  plugins: [tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: { proxy: { "/api": "http://127.0.0.1:4317" } },
  build: {
    rolldownOptions: {
      // Registry packages mark files "use client" for Next.js; Vite has no
      // server components, so the directive means nothing here.
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
      output: {
        codeSplitting: {
          minSize: 20000,
          groups: [
            {
              name: "icons",
              test: /node_modules[\\/]lucide-react/,
            },
          ],
        },
      },
    },
  },
});
