import { useEffect, useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { AlertTriangle, Check, Hash, KeyRound, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "./api";
import type { DataRow } from "./v2types";

export type Live = "fireflies" | "slack";

export type LiveSample = {
  provider: Live;
  fields: string[];
  rows: DataRow[];
  description: string;
  origin: string;
  name: string;
};

type Status = { status: "connected" | "missing"; label: string };
type Channel = { id: string; name: string; private: boolean };
type Pulled = {
  fields: string[];
  rows: DataRow[];
  description: string;
  origin: string;
};

const COPY: Record<
  Live,
  {
    title: string;
    sub: string;
    keyLabel: string;
    placeholder: string;
    steps: string[];
    scopes?: string;
    reads: string;
    name: string;
  }
> = {
  fireflies: {
    title: "Connect Fireflies call recordings",
    sub: "Each recorded meeting becomes one Call record: title, date, people, summary, action items and the start of the transcript.",
    keyLabel: "Fireflies API key",
    placeholder: "Paste the API key",
    steps: [
      "Open app.fireflies.ai and sign in.",
      "Go to Settings, then Developer settings.",
      "Copy your API key and paste it below.",
    ],
    reads: "Untl reads your 25 most recent meetings. It never changes or shares a meeting.",
    name: "calls",
  },
  slack: {
    title: "Connect Slack channels",
    sub: "Each message in the channels you choose becomes one record: channel, author, text, thread and a link back to Slack.",
    keyLabel: "Bot User OAuth Token",
    placeholder: "xoxb-…",
    steps: [
      "Go to api.slack.com/apps and create an app for your workspace (From scratch).",
      "Under OAuth and Permissions, add the Bot Token Scopes listed below, then Install to Workspace.",
      "Copy the Bot User OAuth Token (it starts with xoxb-) and paste it below.",
      "In each channel Untl should read, type /invite @your-app.",
    ],
    scopes:
      "channels:read, channels:history, users:read. For private channels also groups:read and groups:history.",
    reads: "Untl reads only channels the bot was invited to, and never posts.",
    name: "slack_messages",
  },
};

export default function LiveConnect({
  provider,
  onBack,
  onFetched,
  head,
}: {
  provider: Live;
  onBack: () => void;
  onFetched: (s: LiveSample) => void;
  head: (title: string, sub: string, onBack: () => void) => ReactNode;
}) {
  const uid = useId();
  const copy = COPY[provider];
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Pulled | null>(null);

  useEffect(() => {
    api<Record<Live, Status>>("/api/connected")
      .then((all) => setStatus(all[provider]))
      .catch(() => setStatus({ status: "missing", label: "" }));
    return () => setToken("");
  }, [provider]);

  const connected = status?.status === "connected";

  useEffect(() => {
    if (!connected || provider !== "slack") return;
    api<{ channels: Channel[] }>("/api/connected/slack/channels")
      .then((r) => setChannels(r.channels))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [connected, provider]);

  async function work(tag: string, fn: () => Promise<void>) {
    setBusy(tag);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy("");
    }
  }

  const test = (ev: FormEvent) => {
    ev.preventDefault();
    const secret = token.trim();
    if (!secret) return;
    setToken("");
    void work("test", async () => {
      const out = await api<{ label: string }>(
        `/api/connected/${provider}`,
        { token: secret },
      );
      setStatus({ status: "connected", label: out.label });
    });
  };

  const forget = () =>
    work("forget", async () => {
      await api(`/api/connected/${provider}`, { remove: true });
      setStatus({ status: "missing", label: "" });
      setChannels(null);
      setPicked([]);
      setPreview(null);
    });

  const pull = () =>
    work("pull", async () => {
      const out = await api<Pulled>(
        `/api/connected/${provider}/pull`,
        provider === "slack" ? { channels: picked } : {},
      );
      setPreview(out);
    });

  const ready = provider === "fireflies" || picked.length > 0;

  return (
    <div className="cx-step">
      {head(copy.title, copy.sub, onBack)}
      {!connected ? (
        <form onSubmit={test} autoComplete="off" className="cx-live">
          <ol className="cx-live-steps">
            {copy.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {copy.scopes && (
            <p className="cx-hint">
              <strong>Minimum scopes:</strong> {copy.scopes}
            </p>
          )}
          <div className="cx-field">
            <Label htmlFor={`${uid}-key`}>{copy.keyLabel}</Label>
            <div className="cx-secret">
              <KeyRound size={15} className="cx-quiet-icon" />
              <Input
                id={`${uid}-key`}
                className="cx-secret-input border-0 shadow-none focus-visible:ring-0"
                type="password"
                value={token}
                placeholder={copy.placeholder}
                spellCheck={false}
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                aria-describedby={`${uid}-key-hint`}
                onChange={(e) => setToken(e.target.value)}
              />
            </div>
            <p id={`${uid}-key-hint`} className="cx-hint">
              Untl tests the key, then keeps it encrypted on this server so the
              list can be refreshed. It is never shown again or sent to apps.
            </p>
          </div>
          <footer className="cx-dialog-foot">
            <span className="cx-quiet">{copy.reads}</span>
            <Button type="submit" disabled={!token.trim() || busy !== ""}>
              {busy === "test" ? "Testing…" : "Test connection"}
            </Button>
          </footer>
        </form>
      ) : (
        <div className="cx-live">
          <p className="cx-live-ok">
            <Check size={15} /> Connected{status?.label ? ` to ${status.label}` : ""}.{" "}
            <button
              type="button"
              className="u-link"
              onClick={forget}
              disabled={busy !== ""}
            >
              Forget key
            </button>
          </p>
          {provider === "slack" && (
            <fieldset className="cx-live-channels">
              <legend className="cx-label">Channels to read (up to 10)</legend>
              {channels === null ? (
                <p className="cx-quiet">Loading channels…</p>
              ) : channels.length === 0 ? (
                <p className="cx-quiet">
                  The bot is in no channels yet. In Slack, type /invite
                  @your-app in a channel, then come back.
                </p>
              ) : (
                channels.map((c) => {
                  const on = picked.includes(c.id);
                  return (
                    <label key={c.id} className="cx-live-channel">
                      <Checkbox
                        checked={on}
                        disabled={!on && picked.length >= 10}
                        onCheckedChange={(v) =>
                          setPicked(
                            v
                              ? [...picked, c.id]
                              : picked.filter((p) => p !== c.id),
                          )
                        }
                      />
                      {c.private ? <Lock size={13} /> : <Hash size={13} />}
                      {c.name}
                    </label>
                  );
                })
              )}
            </fieldset>
          )}
          {preview && (
            <div className="cx-live-preview" aria-label="First records">
              <p className="cx-quiet">
                {preview.rows.length} records. First{" "}
                {Math.min(3, preview.rows.length)}:
              </p>
              <ul>
                {preview.rows.slice(0, 3).map((r, i) => (
                  <li key={i}>
                    <strong>
                      {String(
                        provider === "fireflies"
                          ? (r.title ?? "")
                          : `${r.channel ?? ""} ${r.author ?? ""}`,
                      )}
                    </strong>{" "}
                    <span className="cx-quiet">
                      {String(
                        provider === "fireflies"
                          ? (r.date ?? "")
                          : (r.text ?? ""),
                      ).slice(0, 120)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <footer className="cx-dialog-foot">
            <span className="cx-quiet">{copy.reads}</span>
            {preview ? (
              <Button
                onClick={() =>
                  onFetched({ provider, ...preview, name: copy.name })
                }
              >
                Review fields
              </Button>
            ) : (
              <Button onClick={pull} disabled={!ready || busy !== ""}>
                {busy === "pull" ? "Reading…" : "Preview first records"}
              </Button>
            )}
          </footer>
        </div>
      )}
      {error && (
        <p className="cx-error" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
    </div>
  );
}
