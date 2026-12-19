import { Marked, type Tokens } from "marked";
import { highlight } from "./highlight";

export type Heading = { depth: number; text: string; id: string };

export function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9\s/-]/g, "")
    .trim()
    .replace(/[\s/]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Markdown to HTML at build time, with Shiki code blocks and heading ids. */
export async function renderMarkdown(src: string): Promise<{ html: string; headings: Heading[]; title: string }> {
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  let title = "";

  const marked = new Marked({ gfm: true, async: true });
  marked.use({
    async: true,
    async walkTokens(token) {
      if (token.type === "code") {
        const t = token as Tokens.Code & { highlighted?: string };
        t.highlighted = await highlight(t.text, (t.lang || "text").split(/\s/)[0]);
      }
    },
    renderer: {
      code(token) {
        const t = token as Tokens.Code & { highlighted?: string };
        return t.highlighted ?? `<pre><code>${t.text}</code></pre>`;
      },
      heading(token) {
        const text = this.parser.parseInline(token.tokens);
        if (token.depth === 1) {
          title ||= token.text;
          return `<h1>${text}</h1>`;
        }
        let id = slugify(token.text) || "section";
        const n = used.get(id) ?? 0;
        used.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        headings.push({ depth: token.depth, text: token.text.replace(/`/g, ""), id });
        return `<h${token.depth} id="${id}"><a class="anchor" href="#${id}">${text}</a></h${token.depth}>`;
      },
      link(token) {
        const text = this.parser.parseInline(token.tokens);
        const external = /^https?:\/\//.test(token.href);
        const attrs = external ? ` rel="noopener"` : "";
        return `<a href="${token.href}"${attrs}>${text}</a>`;
      },
    },
  });
  const html = await marked.parse(src);
  return { html, headings, title };
}
