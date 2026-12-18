import { Fragment, useMemo, type ReactNode } from "react";

// A small, safe markdown reader for chat answers. No raw HTML is ever parsed.
export type Block =
  | { kind: "p"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "quote"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] };

const heading = /^(#{1,6})\s+(.*)$/;
const listItem = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
const rule = /^\s*(\*\*\*|---|___)\s*$/;
const tableRule = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((c) => c.trim());
}

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", lang: fence[1] || "", text: body.join("\n") });
      continue;
    }
    const head = line.match(heading);
    if (head) {
      blocks.push({
        kind: "heading",
        level: head[1].length,
        text: head[2].trim(),
      });
      i += 1;
      continue;
    }
    if (rule.test(line)) {
      i += 1;
      continue;
    }
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      tableRule.test(lines[i + 1])
    ) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    const item = line.match(listItem);
    if (item) {
      const ordered = /\d/.test(item[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(listItem);
        if (!m || /\d/.test(m[1]) !== ordered) break;
        items.push(m[2].trim());
        i += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", text: quoted.join(" ") });
      continue;
    }
    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (
        !next.trim() ||
        heading.test(next) ||
        listItem.test(next) ||
        rule.test(next) ||
        /^\s*```/.test(next) ||
        /^\s*>\s?/.test(next) ||
        (next.includes("|") &&
          i + 1 < lines.length &&
          tableRule.test(lines[i + 1]))
      ) {
        break;
      }
      para.push(next.trim());
      i += 1;
    }
    blocks.push({ kind: "p", text: para.join(" ") });
  }
  return blocks;
}

const inlinePattern =
  /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/;

function safeUrl(url: string) {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

export function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest) {
    const m = rest.match(inlinePattern);
    if (!m || m.index === undefined) {
      parts.push(rest);
      break;
    }
    if (m.index > 0) parts.push(rest.slice(0, m.index));
    const token = m[0];
    if (token.startsWith("`")) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      parts.push(<strong key={key++}>{inline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith("[")) {
      const at = token.indexOf("](");
      const label = token.slice(1, at);
      const href = safeUrl(token.slice(at + 2, -1));
      parts.push(
        href ? (
          <a key={key++} href={href} target="_blank" rel="noreferrer">
            {inline(label)}
          </a>
        ) : (
          <Fragment key={key++}>{label}</Fragment>
        ),
      );
    } else {
      parts.push(<em key={key++}>{inline(token.slice(1, -1))}</em>);
    }
    rest = rest.slice(m.index + token.length);
  }
  return parts;
}

export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    <div className="ed-markdown">
      {blocks.map((block, i) => {
        if (block.kind === "heading") {
          const Tag = block.level <= 2 ? "h3" : "h4";
          return <Tag key={i}>{inline(block.text)}</Tag>;
        }
        if (block.kind === "code") {
          return (
            <pre key={i} data-lang={block.lang || undefined}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag key={i}>
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </Tag>
          );
        }
        if (block.kind === "quote") {
          return <blockquote key={i}>{inline(block.text)}</blockquote>;
        }
        if (block.kind === "table") {
          return (
            <div className="ed-md-table" key={i}>
              <table>
                <thead>
                  <tr>
                    {block.head.map((cell, j) => (
                      <th key={j}>{inline(cell)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, j) => (
                    <tr key={j}>
                      {block.head.map((_, k) => (
                        <td key={k}>{inline(row[k] ?? "")}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <p key={i}>{inline(block.text)}</p>;
      })}
    </div>
  );
}
