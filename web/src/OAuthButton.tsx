import { useEffect, useState } from "react";
import { api, ApiError } from "./api";

export type OAuthProvider = "hubspot" | "salesforce" | "google";

type ProviderStatus = {
  id: string;
  name: string;
  configured: boolean;
  status: "connected" | "expired" | "missing" | string;
  label: string;
  message?: string;
};

type StatusReply = { providers: Record<string, ProviderStatus> };

const NAMES: Record<OAuthProvider, string> = {
  hubspot: "HubSpot",
  salesforce: "Salesforce",
  google: "Google Sheets",
};

const RESULT_COPY: Record<string, string> = {
  connected: "Connected. Apps can read this source.",
  expired: "That sign-in link expired. Try again.",
  refused: "The sign-in did not finish. Try again.",
  unconfigured: "This provider is not set up on this server yet.",
  error: "The connection did not finish. Try again.",
  signin: "Sign in again, then connect.",
};

/**
 * One-click OAuth connect for a SaaS source. Untl holds the tokens; the page
 * only sees connected, expired or missing. Mount beside the provider row on
 * the Connections page.
 */
export default function OAuthButton({
  provider,
  onChanged,
}: {
  provider: OAuthProvider;
  onChanged?: (status: string) => void;
}) {
  const [state, setState] = useState<ProviderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const name = NAMES[provider];

  async function load() {
    try {
      const reply = await api<StatusReply>("/api/oauth/status");
      setState(reply.providers[provider] ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load this connection.");
    }
  }

  useEffect(() => {
    void load();
    const params = new URLSearchParams(location.search);
    if (params.get("oauth") === provider) {
      const result = params.get("result") || "error";
      setNotice(RESULT_COPY[result] || RESULT_COPY.error);
      params.delete("oauth");
      params.delete("result");
      const rest = params.toString();
      history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
    }
  }, [provider]);

  async function connect() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const reply = await api<{ url: string }>(`/api/oauth/${provider}/start`, {});
      window.location.assign(reply.url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start the connection. Try again.");
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/oauth/${provider}/disconnect`, {});
      await load();
      onChanged?.("missing");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not disconnect. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!state || !state.configured) {
    const message = state?.message || `Ask your admin to set up ${name}.`;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <p className="cx-quiet">{message}</p>
        {error && (
          <p className="cx-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  const connected = state.status === "connected";
  const expired = state.status === "expired";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          aria-hidden="true"
          style={{
            width: 8,
            height: 8,
            borderRadius: 999,
            display: "inline-block",
            background: connected ? "var(--green)" : expired ? "var(--danger)" : "var(--line-strong)",
          }}
        />
        <span>
          {connected
            ? `Connected${state.label ? ` to ${state.label}` : ""}`
            : expired
              ? "Expired. Reconnect to keep apps working."
              : "Not connected"}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="cx-btn" type="button" onClick={connect} disabled={busy}>
          {busy ? `Opening ${name}…` : connected ? `Reconnect with ${name}` : `Connect with ${name}`}
        </button>
        {connected && (
          <button className="cx-btn" type="button" onClick={disconnect} disabled={busy}>
            Disconnect
          </button>
        )}
      </div>
      {notice && (
        <p className="cx-hint" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="cx-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
