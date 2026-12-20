import { useEffect, useState } from "react";
import { ArrowUpRight, PanelsTopLeft } from "lucide-react";
import { api } from "./api";
import { statusFailure } from "./mobbinState";
import "./mobbin.css";

type Status = { connected: boolean; manage: boolean };
export type Inspiration = {
  ticket: string;
  cards: { name: string; kind: string; url: string }[];
};

export function MobbinConnection() {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("oauth") === "mobbin") {
      if (params.get("result") !== "connected")
        setError("Mobbin did not connect. Sign in again and approve access.");
      params.delete("oauth");
      params.delete("result");
      history.replaceState(null, "", location.pathname + (params.size ? "?" + params : "") + location.hash);
    }
    void api<Status>("/api/oauth/mobbin/status").then(setStatus).catch((e) => {
      const failure = statusFailure(e);
      if (failure.locked) setLocked(true);
      else setError(failure.message);
    });
  }, []);

  async function change() {
    setBusy(true);
    setError("");
    try {
      if (status?.connected) {
        await api("/api/oauth/mobbin/disconnect", {});
        setStatus({ ...status, connected: false });
      } else {
        const { url } = await api<{ url: string }>("/api/oauth/mobbin/start", {});
        location.assign(url);
        return;
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <section className="cx-set cx-set-main mobbin-connect" aria-label="Mobbin">
      <span className="cx-set-icon"><PanelsTopLeft size={18} aria-hidden /></span>
      <div className="cx-set-text">
        <div className="cx-set-name">
          <strong>Mobbin</strong>
          <span className="cx-quiet" role="status">{status?.connected ? "Connected" : "Design references"}</span>
        </div>
        {locked ? (
          <>
            <p className="cx-meta">Sign up to connect Mobbin.</p>
            <p className="cx-quiet">Create a free account to use your Mobbin Pro account for design references.</p>
          </>
        ) : (
          <>
            <p className="cx-meta">Uses your own Mobbin Pro account. Untl only searches references; nothing is saved to your Mobbin account.</p>
            <p className="cx-quiet">This is a workspace connection: plans and builds by anyone who can build in this workspace search Mobbin with it. Untl uses Mobbin standard search, which uses no AI credits. Team and Enterprise plans work too.</p>
          </>
        )}
        {status && !status.manage && <p className="cx-quiet">The workspace owner manages this connection.</p>}
        {error && <p className="cx-error" role="alert">{error}</p>}
      </div>
      {status?.manage && (
        <button className="cx-btn" type="button" disabled={busy} onClick={change}>
          {status.connected ? busy ? "Disconnecting…" : "Disconnect" : busy ? "Opening…" : "Connect Mobbin"}
        </button>
      )}
    </section>
  );
}

export function Reference({ url, name, kind }: { url?: string; name?: string; kind?: string }) {
  if (!url?.startsWith("https://mobbin.com/")) return null;
  return (
    <a className="mobbin-ref" href={url} target="_blank" rel="noopener noreferrer">
      <span>{name}{kind && <small>{kind}</small>}</span>
      <ArrowUpRight size={14} aria-hidden />
    </a>
  );
}
