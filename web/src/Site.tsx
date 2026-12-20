import { lazy, useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { BrandMark, MadeWith, PoweredBy, madeWith, pageBrand } from "./brand";
import GuestConnect from "./GuestConnect";
import "./site.css";

// An app on its owner's own subdomain. People sign in with a code sent to
// their email, then use the app. The page never says who may sign in.
const CustomApp = lazy(() =>
  import("./Studio").then((m) => ({ default: m.CustomApp })),
);

type Me = {
  title: string;
  user: { id: string; email: string } | null;
  domain?: string;
};

export function SitePage() {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState("");
  const load = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/site/me"));
      setFailed("");
    } catch (e) {
      setFailed((e as Error).message || "This app is not available.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const brand = pageBrand();
    if (me?.title) document.title = brand ? `${me.title} | ${brand.name}` : me.title;
  }, [me?.title]);
  if (failed)
    return (
      <main className="site-gate">
        <section className="site-card">
          <h1>This app is not available</h1>
          <p>{failed}</p>
        </section>
      </main>
    );
  if (!me) return <main className="zero">Opening app…</main>;
  if (!me.user) return <SignIn me={me} done={load} />;
  return (
    <>
      <header className="site-bar">
        {pageBrand() && <BrandMark brand={pageBrand()!} size={20} />}
        <span>{me.user.email}</span>
        <button
          type="button"
          className="u-link"
          onClick={async () => {
            try {
              await api("/api/site/signout", {});
            } finally {
              await load();
            }
          }}
        >
          Sign out
        </button>
      </header>
      <GuestConnect />
      <CustomApp id="site" guest site />
    </>
  );
}

function SignIn({ me, done }: { me: Me; done: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function start() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/site/signin/start", { email: email.trim() });
      setSent(true);
      setCode("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/site/signin/check", { email: email.trim(), code: code.trim() });
      await done();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const brand = pageBrand();
  return (
    <main className="site-gate">
      <section className="site-card" aria-labelledby="site-title">
        {brand && (
          <div className="site-brand">
            <BrandMark brand={brand} size={28} />
          </div>
        )}
        <p className="site-eyebrow">Sign in to</p>
        <h1 id="site-title">{me.title}</h1>
        {!sent ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <label className="site-label">
              <span>Email</span>
              <input
                type="email"
                autoComplete="email"
                required
                autoFocus
                value={email}
                placeholder={me.domain ? "you@" + me.domain : "you@example.com"}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {me.domain && <p className="site-hint">Use your {me.domain} email.</p>}
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="u-primary" disabled={busy || !email.trim()}>
              {busy ? "Sending…" : "Email me a code"}
            </button>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void check();
            }}
          >
            <p className="site-hint" role="status">
              If {email.trim()} can sign in, a 6-digit code is on its way. It
              works for 10 minutes.
            </p>
            <label className="site-label">
              <span>Code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="u-primary" disabled={busy || code.length !== 6}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <div className="site-again">
              <button type="button" className="u-link" disabled={busy} onClick={() => void start()}>
                Send a new code
              </button>
              <button
                type="button"
                className="u-link"
                disabled={busy}
                onClick={() => {
                  setSent(false);
                  setError("");
                }}
              >
                Use another email
              </button>
            </div>
          </form>
        )}
        {madeWith() === true ? (
          <MadeWith />
        ) : madeWith() === null ? (
          <PoweredBy brand={brand} />
        ) : null}
      </section>
    </main>
  );
}
