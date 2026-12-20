import { Lexer, Marked, type Tokens } from "marked";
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
        const t = token as Tokens.Code & { highlighted?: string; filename?: string };
        const info = (t.lang || "").trim();
        const m = /^(\S+)?(?:\s+(?:title|filename)="([^"]+)")?/.exec(info);
        const lang = (m?.[1] || "text").split(/\s/)[0];
        const file = m?.[2] || (info.split(/\s+/).slice(1).join(" ") || undefined);
        t.filename = file;
        t.highlighted = await highlight(t.text, lang, file);
      }
    },
    renderer: {
      code(token) {
        const t = token as Tokens.Code & { highlighted?: string };
        return t.highlighted ?? `<pre><code>${t.text}</code></pre>`;
      },
      blockquote(token) {
        const body = this.parser.parse(token.tokens);
        const text = token.text ?? body.replace(/<[^>]+>/g, "").trim();
        const m = /^(Note|Warning):\s*([\s\S]*)$/i.exec(text.trim());
        if (m) {
          const kind = m[1].toLowerCase();
          const inner = body.replace(/^\s*<p>/, "").replace(/<\/p>\s*$/, "");
          const rest = inner.replace(new RegExp(`^(${m[1]}):\s*`, "i"), "");
          return `<div class="callout callout-${kind}" role="note"><p><span class="callout-label">${m[1]}:</span> ${rest}</p></div>`;
        }
        return `<blockquote>${body}</blockquote>`;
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
        const route = /^(GET|POST|PUT|PATCH|DELETE) (\/\S+)(.*)$/.exec(token.text);
        if (route && token.depth === 3) {
          const [, method, path, rest] = route;
          const extra = rest ? `<span class="route-rest">${this.parser.parseInline(Lexer.lexInline(rest))}</span>` : "";
          return `<h3 id="${id}" class="route"><a class="anchor" href="#${id}"><span class="method method-${method.toLowerCase()}">${method}</span><code>${path.replace(/</g, "&lt;")}</code>${extra}</a></h3>`;
        }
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
