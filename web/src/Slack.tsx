import { useEffect, useState } from "react";
import { Check, Clipboard, RefreshCw } from "lucide-react";
import { api } from "./api";
import Scope from "./Scope";
import type { Selection, SlackPairing, WorkspaceData } from "./v2types";
import "./slack.css";
import manifest from "../../slack/manifest.json?raw";
import { copyText } from "./clipboard";

const setupLink =
  "https://api.slack.com/apps?new_app=1&manifest_json=" +
  encodeURIComponent(JSON.stringify(JSON.parse(manifest)));

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

// Owner-only panel. Pairing makes a one-time code; the Slack side redeems it.
export default function Slack({
  context,
  refresh,
  connect,
}: {
  context: WorkspaceData;
  refresh: () => Promise<void>;
  connect: () => void;
}) {
  const status = context.slack;
  const [selection, select] = useState<Selection[]>([]);
  const [agreed, agree] = useState(false);
  const [pairing, setPairing] = useState<SlackPairing | null>(null);
  const [busy, work] = useState(""),
    [error, fail] = useState("");
  const [copied, copy] = useState(false);
  const [now, tick] = useState(Date.now());
  const [unlinking, confirmUnlink] = useState(false);
  const chosen = selection.filter((s) => s.fields.length);
  const fields = chosen.reduce((n, s) => n + s.fields.length, 0);
  const expired = !!pairing && pairing.expiresAt <= now;
  const linked = !!status?.linked;

  // While a code is waiting, check now and then whether Slack used it.
  useEffect(() => {
    if (!pairing || expired) return;
    const timer = setInterval(() => {
      tick(Date.now());
      if (!document.hidden) void refresh().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [pairing, expired, refresh]);
  useEffect(() => {
    if (linked) setPairing(null);
  }, [linked]);

  if (!status?.available)
    return (
      <div className="slack-panel">
        <div className="slack-state">
          <div>
            <strong>Slack isn’t connected yet</strong>
            <p>
              Ask for an app in a thread, check the plan and approve it to share
              a live link.
            </p>
          </div>
        </div>
        <h3>For workspace admins</h3>
        <p>
          Review the Untl app in Slack. It needs mentions, commands and
          permission to reply. It doesn’t read your channel history.
        </p>
        <a className="u-link" href={setupLink} target="_blank" rel="noreferrer">
          Review app in Slack ↗
        </a>
        <h3>After installation</h3>
        <p>
          Have the Untl host start the Slack connection in Socket Mode. Then
          reopen this panel to get your private pairing code.
        </p>
      </div>
    );

  async function pair() {
    work("Making a code…");
    fail("");
    try {
      const r = await api<SlackPairing>("/api/slack/pair", {
        selection: chosen,
      });
      setPairing(r);
      tick(Date.now());
      copy(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  async function unlink() {
    work("Unlinking…");
    fail("");
    try {
      await api("/api/slack/unlink", {});
      confirmUnlink(false);
      setPairing(null);
      await refresh();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      work("");
    }
  }
  const command = pairing ? "/untl link " + pairing.code : "";
  return (
    <div className="slack-panel">
      {linked ? (
        <div className="slack-state">
          <span className="slack-dot" aria-hidden />
          <div>
            <strong>Linked to Slack</strong>
            <p>
              {status.private ? (
                <>
                  In your self-DM, try{" "}
                  <code>/untl seat booking for 20 minutes</code>. Only you see
                  the plan and link in Slack.
                </>
              ) : (
                <>
                  Try <code>@Untl create seat booking for 2 hours</code>. Review
                  the plan before sharing the link with your channel.
                </>
              )}
            </p>
          </div>
        </div>
      ) : (
        <p>
          {status.private
            ? "Private pilot. Only the authorized Slack owner can pair in their self-DM. Each app needs approval. Anyone with a shared link can use it."
            : "Link your Slack account to request apps in a channel. Only you can approve your requests."}
        </p>
      )}

      {pairing && !expired ? (
        <section className="slack-code">
          <h3>
            {status.private
              ? "Run this in your Slack self-DM"
              : "Run this in Slack"}
          </h3>
          <div className="slack-command">
            <code>{command}</code>
            <button
              className="studio-tool"
              onClick={() =>
                copyText(command).then((ok) => {
                  if (!ok) {
                    fail("Select the command and copy it by hand.");
                    return;
                  }
                  copy(true);
                  setTimeout(() => copy(false), 1800);
                })
              }
            >
              {copied ? <Check /> : <Clipboard />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="studio-note">
            Works once, until {time(pairing.expiresAt)}. Keep it private: anyone
            who runs it links their Slack to this workspace.
          </p>
          <button
            className="u-link"
            disabled={!!busy}
            onClick={() => void refresh().catch(() => {})}
          >
            <RefreshCw size={13} />I ran it, check again
          </button>
        </section>
      ) : (
        <section>
          <h3>{linked ? "Link again" : "Get a link code"}</h3>
          {linked && (
            <p className="studio-note">
              A new code replaces the current link and its data choice.
            </p>
          )}
          {expired && (
            <p className="studio-warning" role="status">
              That code expired before it was used. Make a new one.
            </p>
          )}
          <p className="studio-note">
            Data is optional. Apps made from Slack start with none.
          </p>
          <Scope
            context={context}
            value={selection}
            onChange={(v) => {
              select(v);
              agree(false);
            }}
            onConnect={connect}
          />
          {fields > 0 && (
            <label className="slack-agree">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => agree(e.target.checked)}
              />
              <span>
                Every guest of an app made from Slack can see these {fields}{" "}
                {fields === 1 ? "field" : "fields"}. Nothing sensitive is in
                them.
              </span>
            </label>
          )}
          <div className="studio-footer">
            <button
              className="u-primary"
              disabled={!!busy || (fields > 0 && !agreed)}
              onClick={pair}
            >
              {busy ||
                (fields > 0
                  ? "Make code with " + fields + " fields"
                  : "Make code")}
            </button>
          </div>
        </section>
      )}

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {linked && (
        <section className="slack-unlink">
          {unlinking ? (
            <>
              <p>
                Slack can no longer ask for apps. Apps you already launched keep
                running until they close.
              </p>
              <div className="studio-footer">
                <button className="u-link" onClick={() => confirmUnlink(false)}>
                  Cancel
                </button>
                <button
                  className="u-primary"
                  disabled={!!busy}
                  onClick={unlink}
                >
                  {busy || "Unlink Slack"}
                </button>
              </div>
            </>
          ) : (
            <button className="u-link" onClick={() => confirmUnlink(true)}>
              Unlink Slack
            </button>
          )}
        </section>
      )}
    </div>
  );
}
