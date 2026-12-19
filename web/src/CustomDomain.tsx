import { useEffect, useState } from "react";
import { Clipboard, ExternalLink, Globe2 } from "lucide-react";
import { api } from "./api";
import { hostOrigin } from "./Embed";
import type { AppRun } from "./v2types";
import "./domain.css";
import { copyText } from "./clipboard";
import { track } from "./analytics";
import { GuestDataSetting } from "./GuestDataSetting";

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

// An owner's own subdomain for a link app, with end-user sign-in. The same
// /domain path as the reviewed address above; the body names a hostname.
export type SitePlan =
  | { mode: "open" }
  | { mode: "emails"; emails: string[] }
  | { mode: "domain"; domain: string };
type SiteRecord = {
  type: "TXT" | "CNAME";
  name: string;
  value: string;
  purpose?: "certificate" | "traffic";
  found?: boolean;
};
type SiteView = {
  host: string;
  plan?: SitePlan;
  status?: "dns" | "issuing" | "live" | "failed" | "error" | "lost";
  records?: SiteRecord[];
  local?: boolean;
  message?: string;
  removed?: boolean;
  cleanup?: "pending";
};
const STATUS: Record<string, string> = {
  dns: "Waiting for DNS",
  issuing: "Issuing certificate",
  live: "Live",
  failed: "Certificate failed",
  error: "Check again",
};
const PURPOSE: Record<string, string> = {
  certificate: "Proves the certificate",
  traffic: "Sends visitors to this app",
};

function PlanPicker({
  plan,
  change,
}: {
  plan: SitePlan;
  change: (plan: SitePlan) => void;
}) {
  const [emails, setEmails] = useState(
    plan.mode === "emails" ? plan.emails.join("\n") : "",
  );
  const [domain, setDomain] = useState(
    plan.mode === "domain" ? plan.domain : "",
  );
  const modes: [SitePlan["mode"], string][] = [
    ["open", "Anyone"],
    ["emails", "Listed emails"],
    ["domain", "One domain"],
  ];
  return (
    <fieldset className="site-plan">
      <legend>Who can sign in</legend>
      <div className="site-modes" role="group" aria-label="Who can sign in">
        {modes.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={plan.mode === mode}
            onClick={() =>
              change(
                mode === "open"
                  ? { mode }
                  : mode === "emails"
                    ? { mode, emails: lines(emails) }
                    : { mode, domain },
              )
            }
          >
            {label}
          </button>
        ))}
      </div>
      {plan.mode === "open" && (
        <p className="site-plan-note">Anyone who can read the code sent to their email.</p>
      )}
      {plan.mode === "emails" && (
        <label className="site-field">
          <span>Emails, one per line</span>
          <textarea
            rows={3}
            value={emails}
            placeholder={"pat@example.com\nsam@example.com"}
            onChange={(e) => {
              setEmails(e.target.value);
              change({ mode: "emails", emails: lines(e.target.value) });
            }}
          />
        </label>
      )}
      {plan.mode === "domain" && (
        <label className="site-field">
          <span>Email domain</span>
          <input
            value={domain}
            placeholder="example.com"
            onChange={(e) => {
              setDomain(e.target.value);
              change({ mode: "domain", domain: e.target.value.trim() });
            }}
          />
        </label>
      )}
    </fieldset>
  );
}
function lines(text: string) {
  return text
    .split(/[\n,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
function samePlan(a?: SitePlan, b?: SitePlan) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function SiteDomain({
  app,
  reload,
}: {
  app: AppRun;
  reload: () => Promise<void>;
}) {
  const saved = app.site;
  const [view, setView] = useState<SiteView | null>(
    saved ? { host: saved.host, plan: saved.plan } : null,
  );
  const [hostname, setHostname] = useState("");
  const [plan, setPlan] = useState<SitePlan>(saved?.plan || { mode: "open" });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  async function send(
    method: "attach" | "signin" | "status" | "detach",
    host: string,
  ) {
    if (busy) return;
    setBusy(
      { attach: "Connecting…", signin: "Saving…", status: "Checking…", detach: "Removing…" }[method],
    );
    setError("");
    setNote("");
    try {
      const body: Record<string, unknown> = { method, hostname: host };
      if (method === "attach" || method === "signin") body.signIn = plan;
      const reply = await api<{ site: SiteView }>(
        "/api/apps/" + app.id + "/domain",
        body,
      );
      if (method !== "detach") track("domain_attached", { method });
      if (method === "detach") {
        setView(null);
        setConfirm(false);
        setNote(
          reply.site.cleanup === "pending"
            ? "Address removed. It stopped serving at once. Untl finishes removing its certificate on your next change. You can delete its DNS records."
            : "Address removed. It stopped serving at once. You can delete its DNS records.",
        );
      } else if (reply.site.status === "lost") {
        setView(null);
        setNote(
          "Another app proved " + reply.site.host + " in DNS, so it no longer serves this app.",
        );
      } else {
        setView(reply.site);
        if (reply.site.plan) setPlan(reply.site.plan);
        if (method === "signin") setNote("Sign-in rule saved. It applies to the next request.");
      }
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const host = view?.host || "";
  useEffect(() => {
    if (host) void send("status", host);
    // Check once when the panel opens for a saved address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!view) {
    const origin = siteOrigin(hostname);
    return (
      <section className="site-panel site-own" aria-label="Domain and sign-in">
        <p>
          Put this app on a subdomain you own. People on it sign in with a
          code sent to their email. Your Untl link keeps working.
        </p>
        <label className="site-field">
          <span>Subdomain</span>
          <input
            value={hostname}
            placeholder="support.example.com"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setHostname(e.target.value)}
          />
        </label>
        <PlanPicker plan={plan} change={setPlan} />
        {error && <p role="alert">{error}</p>}
        {note && <p role="status">{note}</p>}
        <div className="site-buttons">
          <button
            type="button"
            className="u-primary"
            disabled={!!busy || !origin}
            onClick={() => void send("attach", new URL(origin).hostname)}
          >
            {busy || "Connect address"}
          </button>
          {hostname && !origin && (
            <small>Use a subdomain such as support.example.com.</small>
          )}
        </div>
      </section>
    );
  }
  const status = view.status;
  const live = status === "live";
  return (
    <section className="site-panel site-own" aria-label="Domain and sign-in">
      <div className="site-head">
        <Globe2 size={16} aria-hidden="true" />
        <strong>{host}</strong>
        <span className={"site-state" + (live ? " is-live" : "")}>
          {busy === "Checking…" ? "Checking…" : status ? STATUS[status] : "Not checked"}
        </span>
      </div>
      {view.local ? (
        <p>
          {live
            ? "This server answers for this address. Keep the TXT record: the server checks it every few minutes."
            : "Add this record at your DNS provider, then select Check status. Point the name at this server through your own proxy, with HTTPS."}
        </p>
      ) : (
        !live &&
        !!view.records?.length && (
          <p>
            Add these records at your DNS provider, then select Check status.
            DNS changes can take up to an hour.
          </p>
        )
      )}
      {!!view.records?.length && (
        <div className="site-records">
          {view.records.map((record) => (
            <div
              className="site-rec"
              role="group"
              aria-label={record.type + " record"}
              key={record.type + record.name}
            >
              <div className="site-rec-top">
                <strong>{record.type}</strong>
                <span>
                  {record.purpose ? PURPOSE[record.purpose] : "Proves you own the name"}
                </span>
                <span className={record.found ? "site-found" : "site-missing"}>
                  {record.found ? "Found" : "Not found yet"}
                </span>
              </div>
              <RecordLine label="Name" value={record.name} />
              <RecordLine label="Value" value={record.value} />
            </div>
          ))}
        </div>
      )}
      {view.message && <p role="alert">{view.message}</p>}
      {status === "failed" && !view.message && (
        <p role="alert">
          The certificate could not be issued. Check the records, then select
          Check status to request a new one.
        </p>
      )}
      <PlanPicker plan={plan} change={setPlan} />
      {error && <p role="alert">{error}</p>}
      {note && <p role="status">{note}</p>}
      {confirm ? (
        <>
          <p>
            Removing stops this address at once and signs everyone out of it.
            Your Untl link keeps working.
          </p>
          <div className="site-buttons">
            <button
              type="button"
              className="studio-tool"
              disabled={!!busy}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="u-primary"
              disabled={!!busy}
              onClick={() => void send("detach", host)}
            >
              {busy === "Removing…" ? busy : "Remove address"}
            </button>
          </div>
        </>
      ) : (
        <div className="site-buttons">
          {!samePlan(plan, view.plan) ? (
            <button
              type="button"
              className="u-primary"
              disabled={!!busy}
              onClick={() => void send("signin", host)}
            >
              {busy === "Saving…" ? busy : "Save sign-in rule"}
            </button>
          ) : live ? (
            <a
              className="studio-tool"
              href={"https://" + host}
              target="_blank"
              rel="noreferrer"
            >
              Open site
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          ) : (
            <button
              type="button"
              className="u-primary"
              disabled={!!busy}
              onClick={() => void send("status", host)}
            >
              {busy === "Checking…" ? busy : "Check status"}
            </button>
          )}
          <button
            type="button"
            className="u-link"
            disabled={!!busy}
            onClick={() => setConfirm(true)}
          >
            Remove address
          </button>
        </div>
      )}
      <GuestDataSetting app={app} />
    </section>
  );
}
