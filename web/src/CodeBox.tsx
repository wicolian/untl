import { Check, Copy } from "lucide-react";
import { HighlightedCode, type CodeLang } from "./codeHighlight";

// A code box with its label and Copy button in a header row, so the button
// stays in view while a long line scrolls inside the box.
export function CodeBox({
  code,
  lang,
  label,
  note,
  copied,
  onCopy,
}: {
  code: string;
  lang: CodeLang;
  label: string;
  note?: string;
  copied: string;
  onCopy: (name: string, text: string) => void;
}) {
  return (
    <div className="code-box">
      <div className="code-box-head">
        <strong>{label}</strong>
        {note && <span>{note}</span>}
        <button
          type="button"
          className="code-box-copy"
          onClick={() => onCopy(label, code)}
          aria-label={"Copy " + label}
        >
          {copied === label ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
          {copied === label ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>
          <HighlightedCode code={code} lang={lang} />
        </code>
      </pre>
    </div>
  );
}
