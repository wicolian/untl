import { useState } from "react";
import { api } from "./api";

// "Sign in with SSO" under the password form on self-hosted servers. It takes
// the email typed above, asks the server where that domain signs in, and goes
// there. A failed SSO sign-in comes back as /?sso=<message>.
export default function SsoSignIn() {
  const [message, setMessage] = useState(() => new URLSearchParams(location.search).get("sso") ?? "");
  const [busy, working] = useState(false);
  if (location.hostname.endsWith("untl.fyi")) return null;

  async function start(e: React.MouseEvent<HTMLButtonElement>) {
    const form = e.currentTarget.closest("form");
    const email = String(new FormData(form ?? undefined).get("email") ?? "").trim();
    if (!email) {
      setMessage("Enter your work email above, then choose Sign in with SSO.");
      return;
    }
    working(true);
    setMessage("");
    try {
      const out = await api<{ url: string }>("/api/sso/start", { email });
      location.href = out.url;
    } catch (err) {
      setMessage((err as Error).message);
      working(false);
    }
  }

  return (
    <div className="switch">
      <button type="button" className="u-link" disabled={busy} onClick={start}>
        {busy ? "Opening your sign-in page…" : "Sign in with SSO"}
      </button>
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
