import { createHighlighter, type Highlighter } from "shiki";

/**
 * Build-time syntax highlighting. Shiki writes both themes as CSS variables
 * (--shiki-light, --shiki-dark); globals.css picks one by mode.
 */
const langs = ["bash", "sh", "shell", "json", "js", "javascript", "ts", "typescript", "html", "http", "yaml", "toml", "rust", "text", "sql", "diff"] as const;

let highlighter: Promise<Highlighter> | null = null;

function get() {
  highlighter ??= createHighlighter({
    themes: ["github-light", "github-dark"],
    langs: langs.filter((l) => l !== "text") as string[],
  });
  return highlighter;
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Returns a code block: file name or language tag, highlighted pre, and a copy button. */
export async function highlight(code: string, lang = "text", filename?: string): Promise<string> {
  const h = await get();
  const known = h.getLoadedLanguages().includes(lang);
  const pre = h.codeToHtml(code, {
    lang: known ? lang : "text",
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
  });
  const label = !filename && lang && lang !== "text" && lang !== "mermaid" ? escapeHtml(lang) : "";
  const name = filename ? `<span class="code-name">${escapeHtml(filename)}</span>` : "";
  return `<div class="code-block" data-code><div class="code-head"><span class="code-head-left">${name}<span class="code-lang">${label}</span></span><button type="button" class="copy" aria-label="Copy code">Copy</button></div>${pre}</div>`;
}
