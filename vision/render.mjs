// Render one preview HTML page at the given viewports and return the same
// contract the local agent-browser path gives the Rust side: a JPEG screenshot
// (base64), the measured page facts (metrics) and the pixel summary (pixels).
import { chromium as playwright } from "playwright-core";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

// Flags from @sparticuz/chromium v158.0.1 (Lambda arm64 pack). Lambda runs as
// root, so the sandbox flags are required; SwiftShader gives WebGL canvases.
const CHROMIUM_ARGS = [
  "--ash-no-nudges",
  "--disable-domain-reliability",
  "--disable-print-preview",
  "--disk-cache-size=33554432",
  "--no-default-browser-check",
  "--no-pings",
  "--font-render-hinting=none",
  "--disable-features=AudioServiceOutOfProcess,IsolateOrigins,site-per-process",
  "--enable-features=SharedArrayBuffer",
  "--ignore-gpu-blocklist",
  "--in-process-gpu",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--allow-running-insecure-content",
  "--disable-setuid-sandbox",
  "--disable-site-isolation-trials",
  "--disable-web-security",
  "--no-sandbox",
  "--no-zygote",
];

// The Chromium binary and its AL2023 libraries are extracted into the image at
// build time (Dockerfile), so a cold start launches the browser directly.
const EXECUTABLE = process.env.UNTL_CHROMIUM_PATH || "/opt/chromium/chromium";
const LIB_PATH = process.env.UNTL_CHROMIUM_LIBS || "/opt/chromium/al2023/lib:/opt/chromium";
const FONTS = process.env.UNTL_CHROMIUM_FONTS || "/opt/chromium/fonts";

function setupEnvironment() {
  process.env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH
    ? `${LIB_PATH}:${process.env.LD_LIBRARY_PATH}`
    : LIB_PATH;
  process.env.FONTCONFIG_PATH ??= FONTS;
  process.env.HOME ??= tmpdir();
}

async function evaluateJson(page, script) {
  const out = await page.evaluate(script);
  const inner = typeof out === "string" ? out : JSON.stringify(out);
  return JSON.parse(inner);
}

export async function renderPage(request) {
  const { html, viewports, metricsScript, pixelsScript } = request || {};
  if (typeof html !== "string" || !Array.isArray(viewports) || !viewports.length)
    throw Error("render request needs html and viewports");
  if (typeof metricsScript !== "string" || typeof pixelsScript !== "string")
    throw Error("render request needs metricsScript and pixelsScript");
  setupEnvironment();
  const dir = await mkdtemp(join(tmpdir(), "untl-vision-"));
  const page_file = join(dir, `preview-${randomBytes(4).toString("hex")}.html`);
  await writeFile(page_file, html, { mode: 0o600 });
  const url = `file://${page_file}`;
  let browser;
  try {
    browser = await playwright.launch({
      executablePath: EXECUTABLE,
      args: CHROMIUM_ARGS,
      headless: true,
    });
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 12000 });
    const shots = [];
    for (const viewport of viewports) {
      const width = Number(viewport.width);
      const height = Number(viewport.height);
      const label = String(viewport.label || "");
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(Number(viewport.settleMs) || 0);
      // A script may navigate the tab away (for example to another local
      // file); never screenshot anything but the preview itself.
      if ((await page.evaluate("location.href")) !== url) throw Error("the page left its preview");
      const metrics = await evaluateJson(page, metricsScript);
      const jpeg = await page.screenshot({ type: "jpeg", quality: 65, fullPage: false });
      if ((await page.evaluate("location.href")) !== url) throw Error("the page left its preview");
      const b64 = jpeg.toString("base64");
      const pixels = await evaluateJson(page, pixelsScript.replace("__B64__", b64));
      const thumb = typeof pixels?.thumb === "string" ? pixels.thumb : "";
      shots.push({ label, width, jpeg: b64, metrics, pixels, thumb });
    }
    return { shots };
  } finally {
    if (browser) await browser.close().catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
