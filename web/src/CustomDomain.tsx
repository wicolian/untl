import { useState } from "react";
import { Clipboard, ExternalLink, Globe2 } from "lucide-react";
import { api } from "./api";
import { hostOrigin } from "./Embed";
import type { AppRun } from "./v2types";
import "./domain.css";
import { copyText } from "./clipboard";

export function siteOrigin(raw: string) {
  const value = raw.trim().toLowerCase();
  const origin = hostOrigin(
    value.startsWith("https://") ? value : "https://" + value,
  );
  if (!origin) return "";
  const { hostname, port } = new URL(origin);
  if (
    port ||
    hostname.length > 245 ||
    hostname.includes(".execute-api.") ||
    (hostname.endsWith(".untl.fyi") && hostname !== "review.untl.fyi")
  )
    return "";
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,}$/.test(hostname)
    ? origin
    : "";
}
function RecordLine({ label, value }: { label: string; value: string }) {
  const [notice, show] = useState("");
  return (
    <div className="site-row">
      <span>{label}</span>
      <code>{value}</code>
      <button
        type="button"
        className="u-icon"
        aria-label={"Copy " + label}
        onClick={async () => {
          try {
            if (!(await copyText(value))) throw new Error("copy failed");
            show("Copied");
          } catch {
            show("Select and copy the value.");
          }
        }}
      >
        <Clipboard size={15} />
      </button>
      {notice && <small role="status">{notice}</small>}
    </div>
  );
}

export function CustomDomain({
  app,
  reload,
}: {
  app: AppRun;
  reload: () => Promise<void>;
}) {
  const [busy, mark] = useState(false);
  const [confirm, ask] = useState(false);
  const [message, tell] = useState("");
  const [error, fail] = useState("");
  const domain = app.state.domain as
    { nonce: string; active: boolean } | undefined;
  const origin = siteOrigin(app.embedOrigin || "");
  if (!domain || !origin)
    return (
      <p role="alert">
        Domain settings unavailable. Reopen the app to check this address.
      </p>
    );
  const host = new URL(origin).hostname;
  const active = domain.active;
  async function change(method: "verify" | "detach") {
    if (!domain || busy) return;
    mark(true);
    fail("");
    tell("");
    try {
      await api("/api/apps/" + app.id + "/domain", {
        method,
        nonce: domain.nonce,
      });
      await reload();
      tell(
        method === "detach"
          ? "Disconnected. Remove the old DNS record."
          : "Ownership confirmed. Open the site to check HTTPS.",
      );
      ask(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      mark(false);
    }
  }
  return (
    <section className="site-panel" aria-label="Custom domain">
      <div className="site-head">
        <Globe2 size={18} />
        <strong>{host}</strong>
        <span>{active ? "Connected" : "Awaiting DNS"}</span>
      </div>
      {!active && (
        <p>
          Ask your DNS administrator to add this TXT record. Keep it in place
          while this app is available.
        </p>
      )}
      <details open={!active}>
        <summary>DNS verification</summary>
        <RecordLine label="Name" value={"_untl." + host} />
        <RecordLine
          key={domain.nonce}
          label="Value"
          value={"untl-site-v1=" + app.id + "." + domain.nonce}
        />
        <p>
          Use a dedicated subdomain. The Untl operator must also configure its
          certificate and routing.{" "}
          <a
            href="https://github.com/wicolian/untl/tree/main/infra/site"
            target="_blank"
            rel="noreferrer"
          >
            Setup guide
          </a>
        </p>
      </details>
      {confirm ? (
        <>
          <p>
            Disconnecting ends active sessions on this site and replaces the
            verification value. Assigned people can still use their Untl links.
            DNS and the certificate stay in place.
          </p>
          <div className="site-buttons">
            <button
              disabled={busy}
              className="studio-tool"
              onClick={() => ask(false)}
            >
              Cancel
            </button>
            <button
              disabled={busy}
              className="u-primary"
              onClick={() => change("detach")}
            >
              Disconnect site
            </button>
          </div>
        </>
      ) : (
        <div className="site-buttons">
          {active && (
            <a
              href={origin}
              target="_blank"
              rel="noreferrer"
              className="studio-tool"
            >
              Open site <ExternalLink size={14} />
            </a>
          )}
          <button
            className={active ? "studio-tool" : "u-primary"}
            disabled={busy}
            onClick={() => change("verify")}
          >
            {busy ? "Checking…" : active ? "Check DNS" : "Verify ownership"}
          </button>
          {active && (
            <button
              className="u-link"
              disabled={busy}
              onClick={() => ask(true)}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
