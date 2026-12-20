import { Fragment, useMemo, type ReactNode } from "react";

// Small, dependency-free highlighting for the short code boxes in the embed
// section: script tags, minting snippets and the embed secret. Each token is
// one span class; the colours are the --code-* tokens in theme.css, so light
// and dark follow the app's palette.

export type CodeLang = "html" | "js" | "py" | "go" | "text";

type Token = { text: string; cls?: string };

const KEYWORDS: Record<string, Set<string>> = {
  js: new Set([
    "const",
    "let",
    "var",
    "function",
    "return",
    "async",
    "await",
    "new",
    "if",
    "else",
    "for",
    "of",
    "in",
    "import",
    "from",
    "export",
    "true",
    "false",
    "null",
    "undefined",
    "typeof",
    "require",
  ]),
  py: new Set([
    "import",
    "from",
    "as",
    "def",
    "return",
    "if",
    "else",
    "for",
    "in",
    "True",
    "False",
    "None",
    "with",
    "class",
    "lambda",
    "and",
    "or",
    "not",
  ]),
  go: new Set([
    "package",
    "import",
    "func",
    "var",
    "const",
    "type",
    "struct",
    "map",
    "return",
    "if",
    "else",
    "for",
    "range",
    "nil",
    "true",
    "false",
    "string",
    "byte",
  ]),
};

const HTML_RE =
  /(<\/?)([a-zA-Z][\w:-]*)|(\/?>)|([a-zA-Z_:@][\w:.-]*)(?=\s*=)|(=)|("[^"]*"|'[^']*')/g;
const JS_RE =
  /(\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;
const PY_RE =
  /(#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;

function plain(tokens: Token[], text: string) {
  if (text) tokens.push({ text });
}

function tokenizeHtml(code: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  HTML_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HTML_RE.exec(code))) {
    plain(tokens, code.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) tokens.push({ text: m[0], cls: "tk-tag" });
    else if (m[3] !== undefined) tokens.push({ text: m[0], cls: "tk-punct" });
    else if (m[4] !== undefined) tokens.push({ text: m[0], cls: "tk-attr" });
    else if (m[5] !== undefined) tokens.push({ text: m[0], cls: "tk-punct" });
    else tokens.push({ text: m[0], cls: "tk-string" });
  }
  plain(tokens, code.slice(last));
  return tokens;
}

function tokenizeScript(code: string, lang: "js" | "py" | "go"): Token[] {
  const re = lang === "py" ? PY_RE : JS_RE;
  const words = KEYWORDS[lang];
  const tokens: Token[] = [];
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    plain(tokens, code.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) tokens.push({ text: m[0], cls: "tk-comment" });
    else if (m[2] !== undefined) tokens.push({ text: m[0], cls: "tk-string" });
    else if (m[3] !== undefined) tokens.push({ text: m[0], cls: "tk-num" });
    else if (words.has(m[4])) tokens.push({ text: m[0], cls: "tk-keyword" });
    else if (code[re.lastIndex] === "(")
      tokens.push({ text: m[0], cls: "tk-fn" });
    else plain(tokens, m[0]);
  }
  plain(tokens, code.slice(last));
  return tokens;
}

export function tokenize(code: string, lang: CodeLang): Token[] {
  if (lang === "html") return tokenizeHtml(code);
  if (lang === "js" || lang === "py" || lang === "go")
    return tokenizeScript(code, lang);
  return [{ text: code }];
}

export function HighlightedCode({
  code,
  lang,
}: {
  code: string;
  lang: CodeLang;
}) {
  const tokens = useMemo(() => tokenize(code, lang), [code, lang]);
  return (
    <>
      {tokens.map((t, i): ReactNode =>
        t.cls ? (
          <span key={i} className={t.cls}>
            {t.text}
          </span>
        ) : (
          <Fragment key={i}>{t.text}</Fragment>
        ),
      )}
    </>
  );
}
