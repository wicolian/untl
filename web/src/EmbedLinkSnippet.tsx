import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "./api";
import { copyText } from "./clipboard";
import { CodeBox } from "./CodeBox";
import { MAX_EMBED_ORIGINS, originFromAddress } from "./embedOrigins";
import { EmbedAuth } from "./EmbedAuth";
import type { AppRun } from "./v2types";
import "./embedSection.css";

const runner = "https://run.untl.fyi";

// The embed section of the Access sheet: 1. allow your site, 2. copy the tag,
// 3. optional: sign your users in.
export function EmbedLinkSnippet({
  app,
  reload,
}: {
  app: AppRun;
  reload: () => Promise<void>;
}) {
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const token = app.token || "";
  const origins = app.embed?.origins ?? [];
  const inline = `<script src="${runner}/embed.js" data-app="${token}" data-mode="inline" async></script>`;
  const bubble = `<script src="${runner}/embed.js" data-app="${token}" data-mode="bubble" async></script>`;
  const exampleUrl =
    "https://untl.fyi/inside.html#app=" +
    encodeURIComponent(token) +
    (app.assistant ? "&chat=" + encodeURIComponent(token) : "");
  async function copy(name: string, text: string) {
    setError("");
    if (!(await copyText(text))) {
      setError("Could not copy. Select the code and copy it yourself.");
      return;
    }
    setCopied(name);
    window.setTimeout(() => setCopied(""), 1800);
  }
  if (!token) return null;
  return (
    <ol className="el-steps" aria-label="Embed this app">
      <EmbedSites app={app} origins={origins} reload={reload} />
      <li className="el-step">
        <h4 className="el-step-title">
          <span className="el-step-num">2</span>
          Copy the tag
        </h4>
        {origins.length === 0 && (
          <p className="el-note">
            The tag only shows the app on the sites you allow. Allow a site
            first.
          </p>
        )}
        <CodeBox
          code={inline}
          lang="html"
          label="Inline"
          note="Shows the whole app where the tag is placed."
          copied={copied}
          onCopy={copy}
        />
        {app.assistant ? (
          <CodeBox
            code={bubble}
            lang="html"
            label="Bubble"
            note="A round button that opens only the assistant."
            copied={copied}
            onCopy={copy}
          />
        ) : (
          <p className="el-note">
            A round bubble button needs the assistant. Turn it on to add it.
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
          <p className="el-error" role="alert">
            {error}
          </p>
        )}
      </li>
      <li className="el-step">
        <h4 className="el-step-title">
          <span className="el-step-num">3</span>
          Sign your users in
          <span className="el-opt">optional</span>
        </h4>
        <EmbedAuth app={app} />
      </li>
    </ol>
  );
}

function EmbedSites({
  app,
  origins,
  reload,
}: {
  app: AppRun;
  origins: string[];
  reload: () => Promise<void>;
}) {
  const hosted = !!app.guestOrigin;
  const [site, setSite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  async function save(next: string[]) {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      await api("/api/apps/" + app.id + "/embed-origins", { origins: next });
      await reload();
      setSaved(
        next.length === 0
          ? "Saved. No site may show the app."
          : next.length === 1
            ? "Saved. This site may show the app."
            : `Saved. ${next.length} sites may show the app.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function add() {
    const origin = originFromAddress(site, hosted);
    if (!origin) {
      setError(
        hosted
          ? "Use a site address like https://app.yourproduct.com."
          : "Use a site address like https://app.yourproduct.com or http://localhost:3000.",
      );
      return;
    }
    if (origins.includes(origin)) {
      setError("That site is already allowed.");
      return;
    }
    setSite("");
    void save([...origins, origin]);
  }
  return (
    <li className="el-step">
      <h4 className="el-step-title">
        <span className="el-step-num">1</span>
        Allow your site
      </h4>
      {origins.length > 0 ? (
        <ul className="el-sites">
          {origins.map((origin) => (
            <li key={origin}>
              <code>{origin}</code>
              <button
                type="button"
                className="el-remove"
                disabled={busy}
                onClick={() => void save(origins.filter((o) => o !== origin))}
                aria-label={"Remove " + origin}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="el-note">
          No sites allowed yet. Only pages on a site you add can show this app.
        </p>
      )}
      {origins.length < MAX_EMBED_ORIGINS && (
        <form
          className="el-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input
            value={site}
            placeholder="https://app.yourproduct.com"
            aria-label="Allow a site"
            onChange={(e) => {
              setSite(e.target.value);
              setError("");
            }}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={busy || !site.trim()}
          >
            {busy ? "Saving…" : "Add"}
          </Button>
        </form>
      )}
      {saved && (
        <p className="el-ok" role="status">
          {saved}
        </p>
      )}
      {error && (
        <p className="el-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
