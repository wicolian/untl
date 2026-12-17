import { useEffect, useState } from "react";
import { api } from "./api";
import "./slack.css";
import { copyText } from "./clipboard";

type Grant = { expires: number | null; drafts?: boolean; token?: string };
export default function AgentAccess() {
  const [grant, set] = useState<Grant>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [copied, confirm] = useState(false);
  const [drafts, setDrafts] = useState(false);
  useEffect(() => {
    api<Grant>("/api/agent")
      .then(set)
      .catch((e) => fail(e.message));
  }, []);
  async function change(revoke: boolean) {
    wait(true);
    fail("");
    confirm(false);
    try {
      const result = await api<Grant>(
        revoke ? "/api/agent/revoke" : "/api/agent",
        revoke ? {} : { drafts },
      );
      set(revoke ? { expires: null, drafts: false } : result);
      if (revoke) setDrafts(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="slack-panel">
      <p>
        Your agent can read and manage all stand-ins in this workspace,
        including their events. It cannot open your datasets or change your
        account.
      </p>
      {grant?.token && (
        <>
          <h3>Copy your token now</h3>
          <p>
            Store it in your agent’s secret settings as{" "}
            <code>UNTL_AGENT_TOKEN</code>. It won’t be shown again.
          </p>
          <button
            className="u-primary"
            onClick={() =>
              copyText(grant.token!).then((ok) =>
                ok
                  ? confirm(true)
                  : fail(
                      "Clipboard access is unavailable. Allow copying and retry.",
                    ),
              )
            }
          >
            {copied ? "Copied" : "Copy token"}
          </button>
        </>
      )}
      {grant?.expires ? (
        <>
          <p>
            {grant.drafts
              ? "This token can also draft apps. It cannot launch, share, change access, close or delete them."
              : "This token can manage stand-ins only. Revoke it to create a token with app drafting."}
          </p>
          <p>
            Access ends {new Date(grant.expires).toLocaleString()} or when this
            workspace expires. Revoking disconnects the agent immediately.
          </p>
          <button
            className="u-link"
            disabled={busy}
            onClick={() => change(true)}
          >
            Revoke access
          </button>
        </>
      ) : (
        grant && (
          <>
            <label className="slack-agree">
              <input
                type="checkbox"
                checked={drafts}
                disabled={busy}
                onChange={(e) => setDrafts(e.target.checked)}
              />
              <span>
                <strong>Let this agent draft apps</strong>
                <br />
                It can ask Nexus Auto for a draft, read drafts, list apps and
                read app results. It cannot launch, share, change access, close
                or delete. Drafts wait in Studio for you to preview and launch.
                Drafting uses the same Nexus Auto allowance as Studio.
              </span>
            </label>
            <button
              className="u-primary"
              disabled={busy}
              onClick={() => change(false)}
            >
              Create 24-hour token
            </button>
          </>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p>
        <a
          className="u-link"
          href="https://github.com/wicolian/untl/tree/main/agent"
          target="_blank"
          rel="noreferrer"
        >
          Set up the CLI or MCP server ↗
        </a>
      </p>
    </div>
  );
}
