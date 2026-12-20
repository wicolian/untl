import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderMarkdown } from "./markdown";

export type DocPage = { slug: string; title: string; summary: string; group: string };

/** Docs order. The left nav, prev and next all follow this list. */
export const pages: DocPage[] = [
  { slug: "getting-started", title: "Getting started", summary: "Run Untl on your own machine with the evaluation license.", group: "Start" },
  { slug: "tour", title: "The 2-minute tour", summary: "The judge tour on the hosted demo, step by step.", group: "Start" },
  { slug: "concepts", title: "Concepts", summary: "The three layers: Business map, scoped actions and the runtime with rows and an end condition.", group: "Learn" },
  { slug: "use-cases", title: "Use cases and starters", summary: "The sales engineering POC loop, the other uses, and every starter.", group: "Learn" },
  { slug: "deal-loop", title: "The deal loop", summary: "POC starters, CRM connections, end on the deal stage, usage feed, push to CRM and promote to spec.", group: "Learn" },
  { slug: "actions-and-rows", title: "Actions and row scoping", summary: "Named actions with roles and an audit log, and one row rule per app checked on the server.", group: "Learn" },
  { slug: "import", title: "Import and the manifest", summary: "Bring an app from Claude, Lovable, v0 or Codex through untl.json.", group: "Learn" },
  { slug: "api-reference", title: "API reference", summary: "Every HTTP route, from the server code.", group: "Build" },
  { slug: "api-recommendations", title: "API recommendations", summary: "Auth, limits, errors, embed, own domain and agent handoff.", group: "Build" },
  { slug: "templates-and-standins", title: "Templates, gallery and stand-ins", summary: "Save an app as a template, publish it to the gallery, and cover a broken tool with a stand-in.", group: "Operate" },
  { slug: "recall", title: "Voice and recall", summary: "Hold to talk in Studio, and search over Fireflies calls and Slack messages.", group: "Operate" },
  { slug: "self-host", title: "Self-host", summary: "One image in your own cloud, with the evaluation license.", group: "Operate" },
  { slug: "leaving-untl", title: "Leaving Untl", summary: "Export an app, run it on its own, move to self-host, and what you lose without the hosted service.", group: "Operate" },
  { slug: "nexus", title: "Nexus and models", summary: "How Nexus Auto picks a model and what each receipt shows.", group: "Operate" },
  { slug: "security", title: "Security and analytics", summary: "The security model, limits, and what analytics sends.", group: "Operate" },
  { slug: "sandbox", title: "Why apps run in a sandbox", summary: "How an AI-built app is boxed in, from the build sandbox to row rules, actions and the end date.", group: "Operate" },
  { slug: "unit-economics", title: "Unit economics", summary: "Plans, cost to serve, gross margin per plan, assumptions and comparables.", group: "Operate" },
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
