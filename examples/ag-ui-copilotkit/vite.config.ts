import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// UNTL_URL is where the Untl server listens. The dev server proxies /api to it
// so the browser stays on one origin and the session cookie is not blocked by
// CORS. Set UNTL_COOKIE (untl_session=...) to have the proxy add a hosted
// sign-in cookie from the server environment instead of signing in in the page.
const url = process.env.UNTL_URL || "http://127.0.0.1:4317";
const cookie = process.env.UNTL_COOKIE || "";
const origin = new URL(url).origin;

export default defineConfig({
  plugins: [react()],
  define: {
    __UNTL_HAS_COOKIE__: JSON.stringify(Boolean(cookie)),
    __UNTL_URL__: JSON.stringify(url),
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT || 5173),
    proxy: {
      "/api": {
        target: url,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (req) => {
            req.setHeader("Origin", origin);
            if (cookie) {
              req.setHeader("Cookie", cookie.includes("=") ? cookie : `untl_session=${cookie}`);
            }
          });
        },
      },
    },
  },
});
