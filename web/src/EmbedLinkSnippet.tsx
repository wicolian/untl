import { useState } from "react";
import { Check, Code, Copy } from "lucide-react";
import type { AppRun } from "./v2types";
import "./assistant.css";
import { copyText } from "./clipboard";

const runner = "https://run.untl.fyi";

export function EmbedLinkSnippet({
  app,
  bare,
}: {
  app: AppRun;
  // Inside a closed section of the Share panel: no toggle of its own.
  bare?: boolean;
}) {
  const [open, setOpen] = useState(!!bare);
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const token = app.token || "";
  const origins = app.embed?.origins || [];
  const inline =
    `<script src="${runner}/embed.js" data-app="${token}" data-mode="inline" async></script>`;
  const bubble =
    `<script src="${runner}/embed.js" data-app="${token}" data-mode="bubble" async></script>`;
  const exampleUrl =
    "https://untl.fyi/inside.html#app=" +
    encodeURIComponent(token) +
    (app.assistant ? "&chat=" + encodeURIComponent(token) : "");
  async function copy(name: string, text: string) {
    setError("");
    try {
      if (!(await copyText(text))) throw new Error("copy failed");
      setCopied(name);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setError("Could not copy. Select the code and copy it yourself.");
    }
  }
  if (!token) return null;
  return (
    <section className="el-wrap" aria-label="Embed this app">
      {!bare && (
        <button
          type="button"
          className="studio-tool"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Code size={15} aria-hidden="true" />
          {open ? "Hide embed" : "Embed"}
        </button>
      )}
      {open && (
        <div className="el-panel">
          <p className="el-lead">
            Put this app in another product. Sites allowed to show it:
          </p>
          {origins.length > 0 ? (
            <ul className="el-origins">
              {origins.map((origin) => (
                <li key={origin}>{origin}</li>
              ))}
            </ul>
          ) : (
            <p className="el-note">
              No sites allowed yet. Add <code>embed.origins</code> to this app
              to allow a site to frame it.
            </p>
          )}
          {(
            [
              ["Inline", "Shows the whole app where the tag is placed.", inline],
              ...(app.assistant
                ? [
                    [
                      "Bubble",
                      "A round button that opens only the assistant.",
                      bubble,
                    ] as const,
                  ]
                : []),
            ] as const
          ).map(([name, detail, code]) => (
            <div className="el-block" key={name}>
              <div className="el-block-head">
                <strong>{name}</strong>
                <span>{detail}</span>
                <button
                  type="button"
                  className="el-copy"
                  onClick={() => void copy(name, code)}
                  aria-label={"Copy " + name + " embed code"}
                >
                  {copied === name ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                  {copied === name ? "Copied" : "Copy"}
                </button>
              </div>
              <pre>
                <code>{code}</code>
              </pre>
            </div>
          ))}
          {!app.assistant && (
            <p className="el-note">
              Bubble mode needs the assistant. Turn it on to add a round button
              that opens only the assistant.
            </p>
          )}
          {origins.includes("https://untl.fyi") && (
            <p className="el-note">
              <a
                href={exampleUrl}
                target="_blank"
                rel="noreferrer"
                className="u-link"
              >
                Try it on an example page
              </a>
            </p>
          )}
          {error && (
            <p className="el-note" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
