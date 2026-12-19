import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderMarkdown } from "./markdown";

export type DocPage = { slug: string; title: string; summary: string; group: string };

/** Docs order. The left nav, prev and next all follow this list. */
export const pages: DocPage[] = [
  { slug: "getting-started", title: "Getting started", summary: "Run Untl on your own machine with the evaluation license.", group: "Start" },
  { slug: "tour", title: "The 2-minute tour", summary: "The judge tour on the hosted demo, step by step.", group: "Start" },
  { slug: "use-cases", title: "Use cases and starters", summary: "Who Untl is for, the four lead use cases, the starters and how the map suggests them.", group: "Learn" },
  { slug: "concepts", title: "Concepts", summary: "Business map, lists, links, apps, grants, publish and retire, versions.", group: "Learn" },
  { slug: "api-reference", title: "API reference", summary: "Every HTTP route, from the server code.", group: "Build" },
  { slug: "api-recommendations", title: "API recommendations", summary: "Auth, limits, errors, embed, own domain and agent handoff.", group: "Build" },
  { slug: "self-host", title: "Self-host", summary: "One image in your own cloud, with the evaluation license.", group: "Operate" },
  { slug: "nexus", title: "Nexus and models", summary: "How Nexus Auto picks a model and what each receipt shows.", group: "Operate" },
  { slug: "security", title: "Security and analytics", summary: "The security model, limits, and what analytics sends.", group: "Operate" },
];

export function findPage(slug: string) {
  const i = pages.findIndex((p) => p.slug === slug);
  return { page: pages[i], prev: pages[i - 1], next: pages[i + 1] };
}

export async function loadDoc(slug: string) {
  const file = path.join(process.cwd(), "content", "docs", `${slug}.md`);
  const src = await readFile(file, "utf8");
  return renderMarkdown(src);
}
