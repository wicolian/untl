import { useEffect, useRef, useState } from "react";
import { Check, Clipboard, ExternalLink, LockKeyhole } from "lucide-react";
import { api, ApiError } from "./api";
import type { AppRun } from "./v2types";
import "./embed.css";

const studio = "https://app.untl.fyi";
const runner = "https://run.untl.fyi";
export const approvalRoute = /^#authorize-embed\/([a-f0-9]{64})$/;
export function hostOrigin(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !url.hostname.includes(".") ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      /^[0-9.]+$/.test(url.hostname) ||
      ![url.origin, url.origin + "/"].includes(value)
    )
      return "";
    return url.origin;
  } catch {
    return "";
  }
}
export function EmbedSnippet({ app }: { app: AppRun }) {
  const [feedback, set] = useState("");
  const snippet =
    '<script defer src="' +
    runner +
    '/untl.js"></script>\n<untl-app app-id="' +
    app.id +
    '"></untl-app>';
  return (
    <details className="embed-snippet">
      <summary>Embed in {app.embedOrigin}</summary>
      <p>
        Add both lines where the app belongs. Each participant signs in to Untl
        and confirms a ten-minute session. Revoking the assignment ends access.
      </p>
      <textarea
        aria-label="Embed code"
        readOnly
        rows={4}
        value={snippet}
        onFocus={(e) => e.currentTarget.select()}
      />
      <button
        className="studio-tool"
        onClick={() =>
          navigator.clipboard
            .writeText(snippet)
            .then(() => set("Copied"))
            .catch(() => set("Select the code and copy manually."))
        }
      >
        {feedback === "Copied" ? <Check /> : <Clipboard />}
        {feedback || "Copy embed code"}
      </button>
    </details>
  );
}
export function AuthorizeEmbed({ id, name }: { id: string; name: string }) {
  const [app, set] = useState<AppRun>();
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    if (!window.opener || location.origin !== studio) {
      fail("Open the app from the approved website.");
      return;
    }
    api<AppRun>("/api/participate/" + id)
      .then((a) => {
        if (!live) return;
        if (!a.embedOrigin)
          fail("This app is not available on other websites.");
        else set(a);
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [id]);
  async function approve() {
    if (!app || busy) return;
    working(true);
    try {
      const { ticket } = await api<{ ticket: string }>(
        "/api/participate/" + id + "/embed",
        { view: app.view, version: app.version, origin: app.embedOrigin },
      );
      if (!window.opener || window.opener.closed)
        throw Error("Reopen the app to connect.");
      window.opener.postMessage(
        { kind: "untl.authorized", id, ticket },
        runner,
      );
      window.close();
    } catch (e) {
      working(false);
      fail(
        e instanceof ApiError && e.status === 410
          ? "The site or assignment is unavailable. Check the address with your organizer before trying again."
          : (e as Error).message,
      );
    }
  }
  return (
    <main className="embed-gate">
      <section>
        <img src="/mark.svg" width="28" alt="Untl" />
        <h1>{app?.title || "Open assigned work"}</h1>
        {app && (
          <>
            <p>
              Signed in as <strong>{name}</strong>. Open your assigned records
              and submit changes within Untl on this site?
            </p>
            <strong className="embed-domain">{app.embedOrigin}</strong>
            <p>
              The connection lasts up to ten minutes. Close the embedded view to
              disconnect earlier.
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div>
          <button className="u-link" onClick={() => window.close()}>
            Cancel
          </button>
          <button
            disabled={!app || busy}
            className="u-primary"
            onClick={approve}
          >
            {busy ? "Connecting…" : "Allow access"}
          </button>
        </div>
      </section>
    </main>
  );
}
export type EmbedRequest = <T>(path: string, body?: unknown) => Promise<T>;
export function EmbedGate({
  id,
  children,
}: {
  id: string;
  children: (send: EmbedRequest) => React.ReactNode;
}) {
  const [ticket, accept] = useState("");
  const [error, fail] = useState("");
  const popup = useRef<Window | null>(null);
  const host = document.querySelector<HTMLMetaElement>(
    'meta[name="untl-parent"]',
  )?.content;
  const supported =
    !!host && window.parent !== window && location.origin === runner;
  useEffect(() => {
    function receive(e: MessageEvent) {
      if (
        !supported ||
        !popup.current ||
        e.origin !== studio ||
        e.source !== popup.current ||
        e.data?.kind !== "untl.authorized" ||
        e.data.id !== id ||
        typeof e.data.ticket !== "string"
      )
        return;
      accept(e.data.ticket);
      fail("");
      popup.current = null;
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      popup.current?.close();
    };
  }, [id, supported]);
  useEffect(() => {
    if (!ticket) return;
    const delay = Math.max(
      0,
      Math.min(Number(ticket.split(".")[1]) - Date.now(), 600000),
    );
    const timer = setTimeout(() => {
      accept("");
      fail("Session ended. Connect again to continue.");
    }, delay);
    return () => clearTimeout(timer);
  }, [ticket]);
  function connect() {
    popup.current?.close();
    popup.current = window.open(
      studio + "/#authorize-embed/" + id,
      "_blank",
      "popup,width=500,height=640",
    );
    fail(
      popup.current
        ? "Confirm access in the Untl window."
        : "Allow pop-ups from Untl, then try again.",
    );
  }
  const send: EmbedRequest = async (path, body) => {
    const op = path.endsWith("/status")
      ? "status"
      : path.endsWith("/action")
        ? "action"
        : body
          ? "save"
          : "read";
    const r = await fetch("/embed/" + id + "/" + op, {
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + ticket,
      },
      body: JSON.stringify(body ?? {}),
    }).catch(() => {
      throw new ApiError(
        "Connection lost. Reconnect and check the latest decision before retrying.",
        0,
      );
    });
    const data = await r.json().catch(() => null);
    if (r.status === 503) {
      // A temporary failure still requires a fresh authorization.
      accept((previous) => (previous === ticket ? "" : previous));
      fail(
        "Unable to verify the site. Reconnect and check your last change before submitting again.",
      );
    }
    if (!r.ok || !data)
      throw new ApiError(
        data?.error || "Could not load assigned work.",
        r.status,
      );
    return data;
  };
  if (ticket)
    return (
      <div className="embed-live">
        <button className="u-link" onClick={() => accept("")}>
          Disconnect
        </button>
        {children(send)}
      </div>
    );
  return (
    <main className="embed-gate">
      <section>
        <LockKeyhole size={22} />
        <h1>Open your assignment</h1>
        <p>
          {supported
            ? "Sign in to Untl to view your records on " + host + "."
            : "Open the app on the website your organizer approved."}
        </p>
        {supported && (
          <button className="u-primary" onClick={connect}>
            Connect with Untl <ExternalLink size={15} />
          </button>
        )}
        {error && <p role="status">{error}</p>}
      </section>
    </main>
  );
}
