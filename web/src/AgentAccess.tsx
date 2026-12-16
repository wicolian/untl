import { useEffect, useState } from "react";
import { api } from "./api";

type Grant = { expires: number | null; token?: string };
export default function AgentAccess() {
  const [grant, set] = useState<Grant>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [copied, confirm] = useState(false);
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
        {},
      );
      set(revoke ? { expires: null } : result);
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
              navigator.clipboard
                .writeText(grant.token!)
                .then(() => confirm(true))
                .catch(() =>
                  fail(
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
          <button
            className="u-primary"
            disabled={busy}
            onClick={() => change(false)}
          >
            Create 24-hour token
          </button>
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
