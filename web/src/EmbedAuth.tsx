import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, KeyRound } from "lucide-react";
import { api, ApiError, setEmbedSession } from "./api";
import { copyText } from "./clipboard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CodeBox } from "./CodeBox";
import type { AppRun } from "./v2types";
import "./embedAuth.css";

const runner = "https://run.untl.fyi";

type Status = {
  appId: string;
  configured: boolean;
  mode: "hs256" | "rs256" | null;
  jwksUrl: string | null;
  createdAt: number | null;
  rotatedAt: number | null;
  revoked: boolean;
};
type Created = Status & { secret: string };

function when(ms: number | null) {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const date = (ms: number | null) => when(ms);

function mintSnippets(appId: string, mode: "hs256" | "rs256") {
  const algorithm = mode === "rs256" ? "RS256" : "HS256";
  const keyName =
    mode === "rs256" ? "UNTL_EMBED_PRIVATE_KEY" : "UNTL_EMBED_SECRET";
  const nodeKey =
    mode === "rs256"
      ? `process.env.${keyName}?.replace(/\\\\n/g, "\\n")`
      : `process.env.${keyName}`;
  const nodeExtra =
    mode === "rs256" ? `, keyid: process.env.UNTL_EMBED_KEY_ID` : "";
  const pythonKey =
    mode === "rs256"
      ? `os.environ["${keyName}"].replace("\\\\n", "\\n")`
      : `os.environ["${keyName}"]`;
  const pythonExtra =
    mode === "rs256"
      ? `, headers={"kid": os.environ["UNTL_EMBED_KEY_ID"]}`
      : "";
  const goKey =
    mode === "rs256"
      ? `jwt.ParseRSAPrivateKeyFromPEM([]byte(os.Getenv("${keyName}")))`
      : `[]byte(os.Getenv("${keyName}"))`;
  return {
    node: `const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const now = Math.floor(Date.now() / 1000);
const token = jwt.sign(
  { sub: user.id, email: user.email, company: user.company },
  ${nodeKey},
  {
    algorithm: "${algorithm}",
    audience: "${appId}",
    issuedAt: now,
    expiresIn: 900,
    jwtid: crypto.randomUUID()${nodeExtra}
  }
);`,
    python: `import os, time, uuid, jwt

now = int(time.time())
token = jwt.encode(
    {
        "sub": user_id,
        "email": email,
        "company": company,
        "aud": "${appId}",
        "iat": now,
        "exp": now + 900,
        "jti": str(uuid.uuid4()),
    },
    ${pythonKey},
    algorithm="${algorithm}"${pythonExtra}
)`,
    go: `claims := jwt.MapClaims{
    "sub": userID, "email": email, "company": company,
    "aud": appID, "iat": time.Now().Unix(),
    "exp": time.Now().Add(15 * time.Minute).Unix(),
    "jti": uuid.NewString(),
}
token := jwt.NewWithClaims(jwt.SigningMethod${algorithm}, claims)${
      mode === "rs256"
        ? `
token.Header["kid"] = os.Getenv("UNTL_EMBED_KEY_ID")
key, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(os.Getenv("UNTL_EMBED_PRIVATE_KEY")))`
        : ""
    }
signed, err := token.SignedString(${goKey})`,
  };
}

function CopyButton({
  text,
  label,
  copied,
  onCopy,
}: {
  text: string;
  label: string;
  copied: string;
  onCopy: (name: string, text: string) => void;
}) {
  return (
    <button
      type="button"
      className="ea-copy"
      onClick={() => void onCopy(label, text)}
      aria-label={"Copy " + label}
    >
      {copied === label ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      {copied === label ? "Copied" : "Copy"}
    </button>
  );
}

export function EmbedAuth({ app }: { app: AppRun }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [tab, setTab] = useState<"node" | "python" | "go">("node");
  const [jwksOpen, setJwksOpen] = useState(false);
  const [jwksUrl, setJwksUrl] = useState("");
  const [jwksNote, setJwksNote] = useState("");

  useEffect(() => {
    let live = true;
    api<Status>("/api/apps/" + app.id + "/embed-auth")
      .then((s) => {
        if (!live) return;
        setStatus(s);
        setJwksUrl(s.jwksUrl || "");
      })
      .catch((e) => {
        if (live)
          setError((e as Error).message || "Could not load embed sign-in.");
      });
    return () => {
      live = false;
    };
  }, [app.id]);

  async function copy(name: string, text: string) {
    setError("");
    if (!(await copyText(text))) {
      setError("Could not copy. Select the code and copy it yourself.");
      return;
    }
    setCopied(name);
    window.setTimeout(() => setCopied(""), 1800);
  }

  async function createSecret() {
    if (busy) return;
    setBusy("secret");
    setError("");
    try {
      const out = await api<Created>(
        "/api/apps/" + app.id + "/embed-auth/secret",
        {},
      );
      setStatus(out);
      setSecret(out.secret);
      setJwksOpen(false);
    } catch (e) {
      setError((e as Error).message || "Could not create the secret.");
    } finally {
      setBusy("");
    }
  }

  async function revoke() {
    if (busy) return;
    setBusy("revoke");
    setError("");
    try {
      const out = await api<Status>(
        "/api/apps/" + app.id + "/embed-auth/revoke",
        {},
      );
      setStatus(out);
      setSecret("");
    } catch (e) {
      setError((e as Error).message || "Could not turn off embed sign-in.");
    } finally {
      setBusy("");
    }
  }

  async function saveJwks() {
    if (busy) return;
    setBusy("jwks");
    setError("");
    setJwksNote("");
    try {
      const out = await api<Status>(
        "/api/apps/" + app.id + "/embed-auth/jwks",
        {
          url: jwksUrl.trim() || null,
        },
      );
      setStatus(out);
      setSecret("");
      setJwksOpen(false);
      setJwksNote(
        out.configured
          ? "Saved. Tokens now verify against your key address."
          : "Saved.",
      );
    } catch (e) {
      setError((e as Error).message || "Could not save the key address.");
    } finally {
      setBusy("");
    }
  }

  const mode = status?.configured ? (status.mode as "hs256" | "rs256") : null;
  const snippets = mode ? mintSnippets(app.id, mode) : null;
  const embedTag =
    '<script src="' +
    runner +
    '/embed.js" data-app="' +
    (app.token || "") +
    '" data-token="<JWT>" async></script>';
  const snippetLang = tab === "python" ? "py" : tab === "node" ? "js" : "go";

  return (
    <section className="ea" aria-label="Embed with your users">
      <p className="ea-lead">
        Each end user arrives already signed in: your backend mints a
        short-lived token, Untl checks it and this app's row rule applies.
      </p>

      {status === null ? (
        <p className="ea-note" role="status">
          Loading…
        </p>
      ) : !status.configured ? (
        <div className="ea-start">
          {status.revoked && (
            <p className="ea-note">
              Embed sign-in was turned off {date(status.rotatedAt)}. Tokens and
              sessions already issued no longer work.
            </p>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!!busy}
            onClick={() => void createSecret()}
          >
            <KeyRound size={14} aria-hidden="true" />
            {busy === "secret" ? "Creating…" : "Create embed secret"}
          </Button>
          <button
            type="button"
            className="ea-link"
            onClick={() => setJwksOpen((v) => !v)}
          >
            Use my own keys (RS256)
          </button>
          {jwksOpen && (
            <div className="ea-jwks">
              <label className="ea-field">
                <span>Public key address (JWKS)</span>
                <Input
                  value={jwksUrl}
                  placeholder="https://api.yourproduct.com/.well-known/jwks.json"
                  onChange={(e) => setJwksUrl(e.target.value)}
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void saveJwks()}
              >
                {busy === "jwks" ? "Saving…" : "Save key address"}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="ea-state">
            <div>
              <strong>
                {status.mode === "rs256"
                  ? "Signing with your keys (RS256)"
                  : "Signing with an embed secret (HS256)"}
              </strong>
              <span>
                {status.mode === "rs256"
                  ? status.jwksUrl
                  : "Secret created " + date(status.rotatedAt)}
              </span>
            </div>
            <div className="ea-actions">
              {status.mode === "hs256" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void createSecret()}
                >
                  {busy === "secret" ? "Rotating…" : "Rotate secret"}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void createSecret()}
                >
                  {busy === "secret" ? "Saving…" : "Use a secret instead"}
                </Button>
              )}
              <button
                type="button"
                className="ea-link"
                onClick={() => setJwksOpen((v) => !v)}
              >
                {status.mode === "rs256"
                  ? "Change key address"
                  : "Use my own keys"}
              </button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ea-off"
                disabled={!!busy}
                onClick={() => void revoke()}
              >
                {busy === "revoke" ? "Turning off…" : "Turn off"}
              </Button>
            </div>
          </div>
          {jwksOpen && (
            <div className="ea-jwks">
              <label className="ea-field">
                <span>Public key address (JWKS)</span>
                <Input
                  value={jwksUrl}
                  placeholder="https://api.yourproduct.com/.well-known/jwks.json"
                  onChange={(e) => setJwksUrl(e.target.value)}
                />
              </label>
              <div className="ea-jwks-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void saveJwks()}
                >
                  {busy === "jwks" ? "Saving…" : "Save key address"}
                </Button>
                <button
                  type="button"
                  className="ea-link"
                  onClick={() => setJwksOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {jwksNote && (
            <p className="ea-note" role="status">
              {jwksNote}
            </p>
          )}
          {secret && (
            <div className="ea-secret" role="status">
              <p>
                <strong>Copy this secret now.</strong> Untl will not show it
                again. Rotating it stops every token signed with the old one.
              </p>
              <div className="ea-code">
                <code>{secret}</code>
                <CopyButton
                  text={secret}
                  label="secret"
                  copied={copied}
                  onCopy={copy}
                />
              </div>
            </div>
          )}
          <div className="ea-block">
            <CodeBox
              code={embedTag}
              lang="html"
              label="Signed-in tag"
              note="Replace <JWT> with the token from your backend for the signed-in user."
              copied={copied}
              onCopy={copy}
            />
          </div>
          <div className="ea-block">
            <div className="ea-block-head">
              <strong>Mint the token in your backend</strong>
              <div className="ea-tabs" role="tablist" aria-label="Language">
                {(["node", "python", "go"] as const).map((name) => (
                  <button
                    key={name}
                    type="button"
                    role="tab"
                    aria-selected={tab === name}
                    className={"ea-tab" + (tab === name ? " is-on" : "")}
                    onClick={() => setTab(name)}
                  >
                    {name === "node"
                      ? "Node"
                      : name === "python"
                        ? "Python"
                        : "Go"}
                  </button>
                ))}
              </div>
            </div>
            {snippets && (
              <>
                <CodeBox
                  code={snippets[tab]}
                  lang={snippetLang}
                  label={
                    tab === "node" ? "Node" : tab === "python" ? "Python" : "Go"
                  }
                  copied={copied}
                  onCopy={copy}
                />
                <p className="ea-note">
                  Claims: <code>sub</code>, <code>email</code>, optional{" "}
                  <code>company</code> (or <code>tenant</code>),{" "}
                  <code>aud</code> = this app's id, <code>jti</code>, and{" "}
                  <code>exp</code> at most one hour after <code>iat</code>. Each
                  token works once.
                  {mode === "hs256"
                    ? " Set UNTL_EMBED_SECRET to the secret above."
                    : " Set UNTL_EMBED_PRIVATE_KEY and UNTL_EMBED_KEY_ID."}
                </p>
              </>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="ea-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function hashToken() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash) return "";
  for (const part of hash.split("&")) {
    const [key, value] = part.split("=");
    if (key === "untl-embed" && value) {
      try {
        return decodeURIComponent(value);
      } catch {
        return "";
      }
    }
  }
  return "";
}

// The share page waits for the embed token exchange before it loads the app,
// so every call after it runs as the signed-in end user.
export function SharedEmbed({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const [state, setState] = useState<"loading" | "ready" | "error">(() =>
    hashToken() ? "loading" : "ready",
  );
  const [error, setError] = useState("");
  useEffect(() => {
    const jwt = hashToken();
    if (!jwt) return;
    // Keep the token out of history and out of the address bar.
    history.replaceState(null, "", location.pathname + location.search);
    let live = true;
    api<{ session: string }>("/api/share/" + id + "/embed/session", {
      token: jwt,
    })
      .then((out) => {
        if (!live) return;
        setEmbedSession(out.session);
        setState("ready");
      })
      .catch((e) => {
        if (!live) return;
        setError(
          e instanceof ApiError && e.status === 401
            ? "This sign-in link is not valid or was already used. Reload the page from the product you came from."
            : (e as Error).message ||
                "Could not sign in. Reload the page from the product you came from.",
        );
        setState("error");
      });
    return () => {
      live = false;
    };
  }, [id]);
  if (state === "loading")
    return (
      <main className="zero" role="status">
        Opening app…
      </main>
    );
  if (state === "error")
    return (
      <main className="embed-gate">
        <section>
          <h1>Open the app from the product</h1>
          <p role="alert">{error}</p>
        </section>
      </main>
    );
  return <>{children}</>;
}
