// Writes public/search-index.json at build time: title, group, slug,
// headings and the first 200 characters of each docs page. No search service.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsTs = await readFile(path.join(root, "lib", "docs.ts"), "utf8");
const re = /\{\s*slug:\s*"([^"]+)",\s*title:\s*"([^"]+)",\s*summary:\s*"([^"]+)",\s*group:\s*"([^"]+)"\s*\}/g;
const pages = [];
for (const m of docsTs.matchAll(re)) {
  pages.push({ slug: m[1], title: m[2], summary: m[3], group: m[4] });
}

function plain(md) {
  return md
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_>#|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const index = [];
for (const p of pages) {
  const src = await readFile(path.join(root, "content", "docs", `${p.slug}.md`), "utf8");
  const headings = [...src.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => plain(m[1]));
  const body = plain(src.replace(/^#\s+.+$/m, ""));
  index.push({
    slug: p.slug,
    title: p.title,
    group: p.group,
    summary: p.summary,
    headings,
    text: body.slice(0, 200),
  });
}

const out = path.join(root, "public", "search-index.json");
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(index));
console.log(`search index: ${index.length} pages -> public/search-index.json`);
