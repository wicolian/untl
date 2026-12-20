// Turns the one-file Vite build into a smaller one-file page.
//
// React, Radix and Tailwind make even a small app about 350 KB, and Untl keeps an app file
// under 345 KB together with its data. So the script and the styles travel gzipped and
// base64-encoded in two data blocks, and a short inline loader unpacks them with the
// browser's DecompressionStream and adds them back as an inline <style> and an inline
// module <script>. The frame's CSP allows inline code; it needs no eval, blob: or network.
//
// Kept readable on purpose: the <title>, the theme variables (Studio reads
// var(--untl-accent, ...) from the page) and the words untl.records when the app uses live
// records (the host looks for them to know the app keeps records).
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

// CSS minifiers may retain only the first licence. Preserve the full MIT
// notice in the page even when the app also imports the offline fonts.
const notice = readFileSync(new URL("./template/NOTICE", import.meta.url), "utf8");
const licenseStart = notice.indexOf("MIT License\n");
if (licenseStart < 0) throw new Error("Missing MIT terms in template/NOTICE");
const kitLicense = notice.slice(licenseStart).trim();

const MODULE_SCRIPT = /<script\b[^>]*\btype="module"[^>]*>([\s\S]*?)<\/script>/g;
const STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/g;
const ROOT_RULE = /:root\{[^{}]*--untl-[^{}]*\}/g;

const LOADER = `(async()=>{const d=id=>{const b=atob(document.getElementById(id).textContent.trim()),a=new Uint8Array(b.length);for(let i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return new Response(new Blob([a]).stream().pipeThrough(new DecompressionStream("gzip"))).text()};try{const[c,j]=await Promise.all([d("untl-css"),d("untl-js")]);const s=document.createElement("style");s.textContent=c;document.head.appendChild(s);const m=document.createElement("script");m.type="module";m.textContent=j;document.head.appendChild(m)}catch(e){document.body.textContent="This app could not start in this browser.";throw e}})()`;

const b64 = (text) => gzipSync(Buffer.from(text, "utf8"), { level: 9 }).toString("base64");

export function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

export function appModule(html) {
  const scripts = [...html.matchAll(MODULE_SCRIPT)];
  if (scripts.length !== 1) throw new Error(`Expected one inline module script, found ${scripts.length}.`);
  return scripts[0][1];
}

/**
 * @param {string} html the vite-plugin-singlefile output
 * @param {{ title?: string, vendor?: { url: string, integrity: string }[] }} [options]
 * @returns {string} the packed page
 */
export function pack(html, options = {}) {
  const js = appModule(html);
  const css = [...html.matchAll(STYLE)].map((m) => m[1]).join("\n");
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(html);
  const title = options.title !== undefined ? escapeHtml(options.title) : titleMatch ? titleMatch[1] : "Untl app";
  const lang = /<html\b[^>]*\blang="([^"]*)"/i.exec(html)?.[1] || "en";
  const theme = [...new Set(css.match(ROOT_RULE) || [])].join("");
  const marks = js.includes("untl.records") ? "<!-- uses untl.records -->\n" : "";
  // Vendor files are immutable, content-addressed scripts from the app's own origin.
  // They run first and set window.__untlVendor; SRI checks each one before it runs.
  const vendor = (options.vendor || [])
    .map((v) => `<script src="${escapeHtml(v.url)}" integrity="${escapeHtml(v.integrity)}" crossorigin="anonymous"></script>\n`)
    .join("");
  return (
    `<!doctype html>\n<html lang="${lang}">\n<head>\n<meta charset="UTF-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1.0">\n` +
    `<meta name="generator" content="untl-sandbox-v1">\n<title>${title}</title>\n` +
    `<!-- ${kitLicense} -->\n` +
    (theme ? `<style>${theme}</style>\n` : "") +
    marks +
    `</head>\n<body>\n<div id="root"></div>\n` +
    vendor +
    `<script type="application/gzip;base64" id="untl-css">${b64(css)}</script>\n` +
    `<script type="application/gzip;base64" id="untl-js">${b64(js)}</script>\n` +
    `<script>${LOADER}</script>\n</body>\n</html>\n`
  );
}
